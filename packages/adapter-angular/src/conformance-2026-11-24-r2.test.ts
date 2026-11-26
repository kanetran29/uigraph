import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

const IMPORTS = `import { Component, Injectable, inject } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`

/** The graph of an in-memory application at full attribution, with `opts` added. */
function graphOf(files: Record<string, string>, opts: { controls?: boolean } = {}) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true, ...opts }).graph
}

/** The edges of an in-memory application as `from -> to modality`, sorted. */
function edgesOf(files: Record<string, string>): string[] {
  return graphOf(files).edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()
}

/** A standalone component `n` with the given template, class body and `imports` list. */
const leaf = (n: string, tpl = `<p>${n}</p>`, body = '', imports = 'RouterLink') => `${IMPORTS}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [${imports}], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const IMP = `import { A } from './a'\nimport { B } from './b'\nimport { C } from './c'\nimport { D } from './d'\n`
const ROUTES = `${IMP}export const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
const REST = { '/app/b.ts': leaf('B'), '/app/c.ts': leaf('C'), '/app/d.ts': leaf('D') }
const ROOT = `${IMPORTS}@Component({ selector: 'x-root', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Root {}`
const MAIN = (prov: string, imports: string) => `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { Root } from './root'\nimport { routes } from './app.routes'\n${imports}\nbootstrapApplication(Root, { providers: [provideRouter(routes), ${prov}] })`
const LINK = '<a routerLink="/b">b</a>'
const DECLARED_A = `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: false, template: '${LINK}' })\nexport class A {}`
const S = `${IMPORTS}@Injectable({ providedIn: 'root' }) export class S { r = inject(Router); go() { this.r.navigate(['/c']) } }`
/** Routes with `a` guarded by `ga` and `b` by `gb`, both imported from `./g`. */
const guarded = (ga: string, gb: string) => `${IMP}import { ${[...new Set([ga, gb])].join(', ')} } from './g'\nexport const routes = [ { path: 'a', component: A, canActivate: [${ga}] }, { path: 'b', component: B, canActivate: [${gb}] }, { path: 'c', component: C }, { path: 'd', component: D } ]`

describe('r2 item 1: the link scope rule holds on the control path', () => {
  /** The modalities of the control edges into `n_b`. */
  const controlLinks = (imports: string) => graphOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', LINK, '', imports) }, { controls: true }).edges.filter((e) => e.from.startsWith('c_n_a') && e.to === 'n_b').map((e) => e.modality)
  it('holds a control link without the directive in scope at may', () => {
    expect(controlLinks('')).toEqual(['may'])
  })
  it('control: with RouterLink imported the control link is must', () => {
    expect(controlLinks('RouterLink')).toEqual(['must'])
  })
  it('holds the control link of a declared component whose module imports nothing at may', () => {
    const mod = `import { NgModule } from '@angular/core'\nimport { A } from './a'\n@NgModule({ declarations: [A], imports: [] })\nexport class AModule {}`
    const es = graphOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': DECLARED_A, '/app/amod.ts': mod }, { controls: true }).edges
    expect(es.filter((e) => e.from.startsWith('c_n_a') && e.to === 'n_b').map((e) => e.modality)).toEqual(['may'])
  })
})

describe('r2 item 2: a constructed class whose constructor navigates is code that may navigate', () => {
  const H = (body: string) => `\nclass H { constructor(r: Router) { ${body} } }`
  /** The modality of `n_a -> n_b` for component body `body` beside the class `h`. */
  const toB = (body: string, h: string) => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', body) + h }).filter((e) => e.startsWith('n_a -> n_b'))
  it('supersedes a field initialiser by a later `new` whose constructor navigates', () => {
    expect(toB(`r = inject(Router); x = this.r.navigate(['/b']); h = new H(this.r)`, H(`r.navigate(['/c'])`))).toEqual(['n_a -> n_b may'])
  })
  it('supersedes a constructor navigation by a later `new` whose constructor navigates', () => {
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new H(this.r) }`, H(`r.navigate(['/c'])`))).toEqual(['n_a -> n_b may'])
  })
  it('follows what the constructor calls', () => {
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new H(this.r) }`, `\nfunction leave(r: Router) { r.navigate(['/c']) }${H('leave(r)')}`)).toEqual(['n_a -> n_b may'])
  })
  it('counts the field initialisers the `new` runs', () => {
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new H() }`, `\nclass H { r = inject(Router); x = this.r.navigate(['/c']) }`)).toEqual(['n_a -> n_b may'])
  })
  it('counts the constructor a base class declares', () => {
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new K(this.r) }`, `${H(`r.navigate(['/c'])`)}\nclass K extends H {}`)).toEqual(['n_a -> n_b may'])
  })
  it('control: a function-valued field or a static one is not run by the `new`', () => {
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new H() }`, `\nclass H { go = (r: Router) => r.navigate(['/c']); static s = (r: Router) => r.navigate(['/c']) }`)).toEqual(['n_a -> n_b must'])
  })
  it('control: a static initialiser ran when the class was defined, not at the `new`', () => {
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new H() }`, `\ndeclare const R: Router\nfunction leave(r: Router) { return r.navigate(['/c']) }\nclass H { static s = leave(R) }`)).toEqual(['n_a -> n_b must'])
  })
  it('control: a `new` whose constructor does not navigate supersedes nothing', () => {
    expect(toB(`r = inject(Router); x = this.r.navigate(['/b']); h = new H(this.r)`, H('void r'))).toEqual(['n_a -> n_b must'])
    expect(toB(`r = inject(Router); constructor() { this.r.navigate(['/b']); new H(this.r) }`, H('void r'))).toEqual(['n_a -> n_b must'])
  })
})

describe('r2 item 3: a module-level function is a callee, placed by the join of its callers', () => {
  const base = { '/app/a.ts': leaf('A'), ...REST }
  it('gives a helper a guard calls that guard\'s screens', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': guarded('g1', 'g2'),
      '/app/g.ts': `${IMPORTS}function goLogin() { inject(Router).navigate(['/d']) }\nexport const g1 = () => { goLogin(); return false }\nexport const g2 = () => false` })).toEqual(['n_a -> n_d may'])
  })
  it('gives a service a guard\'s helper calls that guard\'s screens', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/s.ts': S,
      '/app/g.ts': `${IMPORTS}import { S } from './s'\nfunction out() { inject(S).go() }\nexport const g1 = () => { out(); return false }\nexport const g2 = () => false` })).toEqual(['n_a -> n_c may'])
  })
  it('keeps the edge of a class guard that calls a module function', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': guarded('G', 'g2'),
      '/app/g.ts': `${IMPORTS}function toLogin(r: Router) { r.navigate(['/d']) }\n@Injectable({ providedIn: 'root' }) export class G { r = inject(Router); canActivate() { toLogin(this.r); return false } }\nexport const g2 = () => false` })).toEqual(['n_a -> n_d may'])
  })
  it('keeps the edge of a guard class whose canActivate a base class of the file declares', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': guarded('G', 'g2'),
      '/app/g.ts': `${IMPORTS}class Base { r = inject(Router); canActivate() { this.r.navigate(['/d']); return false } }\n@Injectable({ providedIn: 'root' }) export class G extends Base {}\nexport const g2 = () => false` })).toEqual(['n_a -> n_d may'])
  })
  it('keeps the screens of a guard that another guard also calls', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/s.ts': S,
      '/app/g.ts': `${IMPORTS}import { S } from './s'\nexport const g2 = () => { inject(S).go(); return false }\nexport const g1 = () => g2()` })).toEqual(['n_a -> n_c may', 'n_b -> n_c may'])
  })
  it('does not widen a helper\'s callee to its own class join', () => {
    const caller = leaf('B', '<p>b</p>', 's = inject(S); ngOnInit() { this.s.go() }').replace('\n@Component', `\nimport { S } from './s'\n@Component`)
    const holder = leaf('D', '<p>d</p>', 's = inject(S)').replace('\n@Component', `\nimport { S } from './s'\n@Component`)
    expect(edgesOf({ ...base, '/app/b.ts': caller, '/app/d.ts': holder, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/s.ts': S,
      '/app/g.ts': `${IMPORTS}import { S } from './s'\nfunction out() { inject(S).go() }\nexport const g1 = () => { out(); return false }\nexport const g2 = () => false` })).toEqual(['n_a -> n_c may', 'n_b -> n_c may'])
  })
  it('keeps the screens of a guard a component also calls', () => {
    const caller = leaf('B', '<p>b</p>', 'ngOnInit() { g1() }').replace('\n@Component', `\nimport { g1 } from './g'\n@Component`)
    expect(edgesOf({ ...base, '/app/b.ts': caller, '/app/app.routes.ts': guarded('g1', 'g1').replace(`component: B, canActivate: [g1]`, 'component: B'),
      '/app/g.ts': `${IMPORTS}export const g1 = () => { inject(Router).navigate(['/d']); return false }` })).toEqual(['n_a -> n_d may', 'n_b -> n_d may'])
  })
  it('control: a helper no guard calls takes no screens', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': guarded('g1', 'g2'),
      '/app/g.ts': `${IMPORTS}function goLogin() { inject(Router).navigate(['/d']) }\nexport const g1 = () => false\nexport const g2 = () => false` })).toEqual([])
  })
})

describe('r2 item 5: the interceptor seed is the registered declaration, not its file', () => {
  const base = { '/app/root.ts': ROOT, '/app/a.ts': leaf('A'), ...REST, '/app/s.ts': S,
    '/app/app.routes.ts': `${IMP}import { g1 } from './icp'\nexport const routes = [ { path: 'a', component: A, canActivate: [g1] }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`,
    '/app/main.ts': MAIN('provideHttpClient(withInterceptors([icp]))', `import { icp } from './icp'`) }
  it('gives a service a guard of the interceptor\'s file calls the guard\'s screens', () => {
    expect(edgesOf({ ...base, '/app/icp.ts': `${IMPORTS}import { S } from './s'\nexport const icp = (req: any, next: any) => next(req)\nexport const g1 = () => { inject(S).go(); return false }` })).toEqual(['n_a -> n_c may'])
  })
  it('gives a router call in a guard of the interceptor\'s file the guard\'s screens', () => {
    expect(edgesOf({ ...base, '/app/icp.ts': `${IMPORTS}export const icp = (req: any, next: any) => next(req)\nexport const g1 = () => { inject(Router).navigate(['/c']); return false }` })).toEqual(['n_a -> n_c may'])
  })
  it('places what an interceptor class inherits at the shell', () => {
    expect(edgesOf({ ...base, '/app/app.routes.ts': ROUTES,
      '/app/icp.ts': `${IMPORTS}class Base { r = inject(Router); intercept(req: any, next: any) { this.r.navigate(['/d']); return next.handle(req) } }\n@Injectable() export class Icp extends Base {}`,
      '/app/main.ts': MAIN('{ provide: HTTP_INTERCEPTORS, useClass: Icp, multi: true }', `import { HTTP_INTERCEPTORS } from '@angular/common/http'\nimport { Icp } from './icp'`) })).toEqual(['n_scope_shell -> n_d may'])
  })
  it('control: the interceptor\'s own call beside the guard is at the shell', () => {
    expect(edgesOf({ ...base, '/app/icp.ts': `${IMPORTS}export const icp = (req: any, next: any) => { inject(Router).navigate(['/d']); return next(req) }\nexport const g1 = () => { inject(Router).navigate(['/c']); return false }` })).toEqual(['n_a -> n_c may', 'n_scope_shell -> n_d may'])
  })
})

describe('r2 item 6: two guards of one variable statement are two guards', () => {
  it('keeps their screens apart', () => {
    expect(edgesOf({ '/app/a.ts': leaf('A'), ...REST, '/app/app.routes.ts': guarded('g1', 'g2'),
      '/app/g.ts': `${IMPORTS}export const g1 = () => { inject(Router).navigate(['/d']); return false }, g2 = () => { inject(Router).navigate(['/c']); return false }` })).toEqual(['n_a -> n_d may', 'n_b -> n_c may'])
  })
  it('control: one guard named by both routes takes both screens', () => {
    expect(edgesOf({ '/app/a.ts': leaf('A'), ...REST, '/app/app.routes.ts': guarded('g1', 'g1'),
      '/app/g.ts': `${IMPORTS}export const g1 = () => { inject(Router).navigate(['/d']); return false }, g2 = () => false` })).toEqual(['n_a -> n_d may', 'n_b -> n_d may'])
  })
})

describe('r2 item 8: forms of the link directive the scope reader reads', () => {
  const NG = `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n`
  it('reads a const bound to RouterModule.forChild used in imports', () => {
    const mod = `${NG}import { routes } from './app.routes'\nimport { A } from './a'\nconst routing = RouterModule.forChild(routes)\n@NgModule({ declarations: [A], imports: [routing] })\nexport class AModule {}`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': DECLARED_A, '/app/amod.ts': mod })).toEqual(['n_a -> n_b must'])
  })
  const shared = (exports: string) => `${NG}@NgModule({ imports: [RouterModule], exports: [${exports}] })\nexport class SharedModule { static forRoot() { return { ngModule: SharedModule, providers: [] } } }`
  const viaShared = `${NG}import { SharedModule } from './shared'\nimport { A } from './a'\n@NgModule({ declarations: [A], imports: [SharedModule.forRoot()] })\nexport class AModule {}`
  it('reads X.forRoot() of a module that exports RouterModule', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': DECLARED_A, '/app/shared.ts': shared('RouterModule'), '/app/amod.ts': viaShared })).toEqual(['n_a -> n_b must'])
  })
  it('control: X.forRoot() of a module that does not export it holds the link at may', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': DECLARED_A, '/app/shared.ts': shared(''), '/app/amod.ts': viaShared })).toEqual(['n_a -> n_b may'])
  })
  it('control: a forRoot() that returns another module is not read as X', () => {
    const other = shared('RouterModule').replace('ngModule: SharedModule', 'ngModule: Other') + `\n@NgModule({}) export class Other {}`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': DECLARED_A, '/app/shared.ts': other, '/app/amod.ts': viaShared })).toEqual(['n_a -> n_b may'])
  })
  it('reads `[RouterLink] as const`', () => {
    const consts = `import { RouterLink } from '@angular/router'\nexport const SHARED = [RouterLink] as const`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/shared.ts': consts, '/app/a.ts': leaf('A', LINK, '', '...SHARED').replace('\n@Component', `\nimport { SHARED } from './shared'\n@Component`) })).toEqual(['n_a -> n_b must'])
  })
  it('reads an `imports` list written in place under `as const`', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', LINK).replace('imports: [RouterLink]', 'imports: [RouterLink] as const') })).toEqual(['n_a -> n_b must'])
  })
  it('control: an `as const` list without the directive holds the link at may', () => {
    const consts = `export const SHARED = [] as const`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/shared.ts': consts, '/app/a.ts': leaf('A', LINK, '', '...SHARED').replace('\n@Component', `\nimport { SHARED } from './shared'\n@Component`) })).toEqual(['n_a -> n_b may'])
  })
})

describe('r2 item 9: the scope reason does not hide an unreadable link', () => {
  /** The may reasons of the edge `n_a -> n_b` for a link written with a character reference, under `imports`. */
  const reasons = (imports: string) => {
    process.env.UIGRAPH_MAY_REASONS = '1'
    try {
      const e = graphOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<a routerLink="/&#98;">b</a>', '', imports) }).edges.find((x) => x.from === 'n_a' && x.to === 'n_b')
      return (e?.witness as { reasons?: string[] } | undefined)?.reasons
    } finally {
      delete process.env.UIGRAPH_MAY_REASONS
    }
  }
  it('lists both reasons', () => {
    expect(reasons('')).toEqual(['link directive not in the template scope', 'unreadable template link'])
  })
  it('control: with the directive in scope only the unreadable link is listed', () => {
    expect(reasons('RouterLink')).toEqual(['unreadable template link'])
  })
})

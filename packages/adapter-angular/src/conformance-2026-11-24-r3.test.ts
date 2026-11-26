import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

const IMPORTS = `import { Component, Injectable, inject, NgModule } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet, RouterModule } from '@angular/router'\n`

/** The graph of an in-memory application at full attribution, with the may reasons recorded. */
function graphOf(files: Record<string, string>) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  process.env.UIGRAPH_MAY_REASONS = '1'
  try {
    return extractGraph(p, '/app', { attribution: true }).graph
  } finally {
    delete process.env.UIGRAPH_MAY_REASONS
  }
}

/** The edges of an in-memory application as `from -> to modality`, sorted. */
const edgesOf = (files: Record<string, string>): string[] => graphOf(files).edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()

/** A standalone component `n` with the given template, class body, `imports` list and text before the decorator. */
const leaf = (n: string, tpl = `<p>${n}</p>`, body = '', imports = 'RouterLink', pre = '') => `${IMPORTS}${pre}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [${imports}], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const IMP = `import { A } from './a'\nimport { B } from './b'\nimport { C } from './c'\nimport { D } from './d'\n`
const ROUTES = `${IMP}export const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
const REST = { '/app/b.ts': leaf('B'), '/app/c.ts': leaf('C'), '/app/d.ts': leaf('D') }
const BASE = { '/app/a.ts': leaf('A'), ...REST }
const ROOT = `${IMPORTS}@Component({ selector: 'x-root', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Root {}`
const MAIN = (prov: string, imports: string) => `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { Root } from './root'\nimport { routes } from './app.routes'\n${imports}\nbootstrapApplication(Root, { providers: [provideRouter(routes), ${prov}] })`
/** Routes with `a` guarded by `ga` and `b` by `gb`, both imported from `./g`. */
const guarded = (ga: string, gb: string) => `${IMP}import { ${[...new Set([ga, gb])].join(', ')} } from './g'\nexport const routes = [ { path: 'a', component: A, canActivate: [${ga}] }, { path: 'b', component: B, canActivate: [${gb}] }, { path: 'c', component: C }, { path: 'd', component: D } ]`
const LINK = '<a routerLink="/b">b</a>'
const DECLARED_A = `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: false, template: '${LINK}' })\nexport class A {}`

describe('r3 group 2: construction follows the class chain', () => {
  /** The edge `n_a -> n_b` of a component A whose constructor navigates to /b and then runs `then`, beside `extra`. */
  const toB = (then: string, extra: string) => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); constructor() { this.r.navigate(['/b']); ${then} }`) + extra }).filter((e) => e.startsWith('n_a -> n_b'))
  const H = `\nclass H { constructor(r: Router) { r.navigate(['/c']) } }`
  const FIELD_H = `\nclass H { r = inject(Router); x = this.r.navigate(['/c']) }`
  it('N2: super(...) runs the base constructor', () => {
    expect(toB('new K(this.r)', `${H}\nclass K extends H { constructor(r: Router) { super(r) } }`)).toEqual(['n_a -> n_b may'])
  })
  it('N3: a base field initialiser runs, with no constructor', () => {
    expect(toB('new K()', `${FIELD_H}\nclass K extends H {}`)).toEqual(['n_a -> n_b may'])
  })
  it('N3b: a base field initialiser runs before the derived constructor body', () => {
    expect(toB('new K()', `${FIELD_H}\nclass K extends H { constructor() { super() } }`)).toEqual(['n_a -> n_b may'])
  })
  it('N7: this.m() in a constructor resolves along the class chain', () => {
    expect(toB('new K(this.r)', `\nclass H { leave(r: Router) { r.navigate(['/c']) } }\nclass K extends H { constructor(r: Router) { super(); this.leave(r) } }`)).toEqual(['n_a -> n_b may'])
  })
  it('N5: a class expression bound to a const is read', () => {
    expect(toB('new H(this.r)', `\nconst H = class { constructor(r: Router) { r.navigate(['/c']) } }`)).toEqual(['n_a -> n_b may'])
  })
  it('N9: a component constructor that calls an inherited method that navigates', () => {
    const a = `${IMPORTS}class Base { r = inject(Router); leave() { this.r.navigate(['/c']) } }\n@Component({ selector: 'x-a', standalone: true, imports: [RouterLink], template: '<p>a</p>' })\nexport class A extends Base { constructor() { super(); this.r.navigate(['/b']); this.leave() } }`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': a }).filter((e) => e.startsWith('n_a -> n_b'))).toEqual(['n_a -> n_b may'])
  })
  it('control: a class chain in which nothing navigates supersedes nothing', () => {
    expect(toB('new K(this.r)', `\nclass H { x = 1; constructor(r: Router) { void r } leave(r: Router) { void r } }\nclass K extends H { constructor(r: Router) { super(r); this.leave(r) } }`)).toEqual(['n_a -> n_b must'])
    expect(toB('new H(this.r)', `\nconst H = class { constructor(r: Router) { void r } }`)).toEqual(['n_a -> n_b must'])
  })
  it('control: a member the derived class overrides hides the base one that navigates', () => {
    expect(toB('new K(this.r)', `\nclass H { leave(r: Router) { r.navigate(['/c']) } }\nclass K extends H { constructor(r: Router) { super(); this.leave(r) } leave(r: Router) { void r } }`)).toEqual(['n_a -> n_b must'])
  })
})

describe('r3 group 3: a module-level function referenced as a value, and the other callees the graph follows', () => {
  const shell = { '/app/root.ts': ROOT, ...BASE, '/app/app.routes.ts': ROUTES }
  const onErr = `function onErr(e: unknown) { inject(Router).navigate(['/d']); return e }\n`
  it('CG8a: a helper an interceptor passes by value runs at the shell', () => {
    expect(edgesOf({ ...shell, '/app/icp.ts': `${IMPORTS}${onErr}export const icp = (req: any, next: any) => { [0].forEach(onErr); return next(req) }`,
      '/app/main.ts': MAIN('provideHttpClient(withInterceptors([icp]))', `import { icp } from './icp'`) })).toEqual(['n_scope_shell -> n_d may'])
  })
  it('CG15: a helper an interceptor class passes by value runs at the shell', () => {
    expect(edgesOf({ ...shell, '/app/icp.ts': `${IMPORTS}${onErr}@Injectable() export class Icp { intercept(req: any, next: any) { [0].forEach(onErr); return next.handle(req) } }`,
      '/app/main.ts': MAIN('{ provide: HTTP_INTERCEPTORS, useClass: Icp, multi: true }', `import { HTTP_INTERCEPTORS } from '@angular/common/http'\nimport { Icp } from './icp'`) })).toEqual(['n_scope_shell -> n_d may'])
  })
  const goLogin = `function goLogin() { inject(Router).navigate(['/d']) }\n`
  const guards = (g1: string) => ({ ...BASE, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': `${IMPORTS}${g1}\nexport const g2 = () => false` })
  it('CG3a: a helper a guard passes as an argument takes the guard\'s screens', () => {
    expect(edgesOf(guards(`${goLogin}export const g1 = () => { [1].forEach(goLogin); return false }`))).toEqual(['n_a -> n_d may'])
  })
  it('a helper a guard assigns or returns takes the guard\'s screens', () => {
    expect(edgesOf(guards(`${goLogin}export const g1 = () => { const f = goLogin; f(); return false }`))).toEqual(['n_a -> n_d may'])
    expect(edgesOf(guards(`${goLogin}let f: () => void\nexport const g1 = () => { f = goLogin; return false }`))).toEqual(['n_a -> n_d may'])
    expect(edgesOf(guards(`${goLogin}export const g1 = () => { return goLogin }`))).toEqual(['n_a -> n_d may'])
    expect(edgesOf(guards(`${goLogin}export const g1 = () => goLogin`))).toEqual(['n_a -> n_d may'])
  })
  it('control: a helper only listed as data by a declaration nothing runs takes no screens', () => {
    expect(edgesOf(guards(`${goLogin}export const TABLE = [goLogin]\nexport const g1 = () => false`))).toEqual([])
  })
  it('CG16, CG17: a method of a module-level object literal is a callee', () => {
    expect(edgesOf({ ...guards(`import { nav } from './helpers'\nexport const g1 = () => { nav.goLogin(); return false }`), '/app/helpers.ts': `${IMPORTS}export const nav = { goLogin() { inject(Router).navigate(['/d']) } }` })).toEqual(['n_a -> n_d may'])
    expect(edgesOf(guards(`const nav = { goLogin() { inject(Router).navigate(['/d']) }, later: () => { inject(Router).navigate(['/c']) } }\nexport const g1 = () => { nav.goLogin(); return false }`)).filter((e) => e.endsWith('n_d may'))).toEqual(['n_a -> n_d may'])
  })
  it('control: an object literal whose method nothing calls takes no screens', () => {
    expect(edgesOf(guards(`const nav = { goLogin() { inject(Router).navigate(['/d']) } }\nexport const g1 = () => false`))).toEqual([])
  })
  it('CG6b: a default-exported arrow is a module function', () => {
    expect(edgesOf({ ...guards(`import goLogin from './helpers'\nexport const g1 = () => { goLogin(); return false }`), '/app/helpers.ts': `${IMPORTS}export default () => { inject(Router).navigate(['/d']) }` })).toEqual(['n_a -> n_d may'])
  })
  const inA = (body = '') => leaf('A', '<p>A</p>', body) + `\nexport function goLogin() { inject(Router).navigate(['/d']) }`
  const g2calls = `${IMPORTS}import { goLogin } from './a'\nexport const g2 = () => { goLogin(); return false }\nexport const g1 = () => false`
  it('CG10: a helper of a component file is placed through its callers, not on the component', () => {
    expect(edgesOf({ ...BASE, '/app/a.ts': inA(), '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': g2calls })).toEqual(['n_b -> n_d may'])
  })
  it('control: the component that calls the helper of its own file keeps it', () => {
    expect(edgesOf({ ...BASE, '/app/a.ts': inA('ngOnInit() { goLogin() }'), '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': g2calls })).toEqual(['n_a -> n_d may', 'n_b -> n_d may'])
  })
  it('control: a helper its own component calls stays that component\'s own site, beside its other callers', () => {
    const a = leaf('A', '<button (click)="go()">x</button>', 'r = inject(Router); go() { leave(this.r) }') + `\nexport function leave(r: Router) { r.navigate(['/d']) }`
    const g = `${IMPORTS}import { leave } from './a'\nexport const g2 = () => { leave(inject(Router)); return false }\nexport const g1 = () => false`
    const es = graphOf({ ...BASE, '/app/a.ts': a, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': g }).edges
    expect(es.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()).toEqual(['n_a -> n_d may', 'n_b -> n_d may'])
    // The component's own site is not one the call graph placed, so it does not carry the graph's reason.
    expect((es.find((e) => e.from === 'n_a')?.witness as { reasons?: string[] }).reasons).not.toContain('attribution scope uncertain')
  })
  it('control: a helper of a component file that nothing names stays on the component, at may', () => {
    expect(edgesOf({ ...BASE, '/app/a.ts': inA(), '/app/app.routes.ts': ROUTES })).toEqual(['n_a -> n_d may'])
  })
  it('control: without the call graph the helper stays on the component of its file', () => {
    const p = new Project({ useInMemoryFileSystem: true })
    for (const [k, v] of Object.entries({ ...BASE, '/app/a.ts': inA(), '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': g2calls })) p.createSourceFile(k, v)
    expect(extractGraph(p, '/app').graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`)).toEqual(['n_a -> n_d may'])
  })
  it('N1: a class another file declares, constructed by a component, runs on its screens', () => {
    const es = edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/h.ts': `${IMPORTS}export class H { constructor(r: Router) { r.navigate(['/c']) } }`,
      '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); constructor() { this.r.navigate(['/b']); new H(this.r) }`, 'RouterLink', `import { H } from './h'\n`) })
    expect(es).toEqual(['n_a -> n_b may', 'n_a -> n_c may'])
  })
  it('N1: the field initialisers of a constructed class and of its base run there too, and the base constructor', () => {
    const h = `${IMPORTS}class HB { r2 = inject(Router); y = this.r2.navigate(['/b']); constructor(r: Router) { r.navigate(['/d']) } }\nexport class H extends HB { x = this.r2.navigate(['/c']) }`
    const es = edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/h.ts': h,
      '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); ngOnInit() { new H(this.r) }`, 'RouterLink', `import { H } from './h'\n`) })
    expect(es).toEqual(['n_a -> n_b may', 'n_a -> n_c may', 'n_a -> n_d may'])
  })
  it('a class a guard builds runs on the guard\'s screens', () => {
    expect(edgesOf({ ...guards(`import { H } from './h'\nexport const g1 = () => { new H(inject(Router)); return false }`), '/app/h.ts': `${IMPORTS}export class H { constructor(r: Router) { r.navigate(['/c']) } }` })).toEqual(['n_a -> n_c may'])
  })
  it('a class a component builds in a member the reader finds no caller of runs on the component\'s screens all the same (G36)', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/h.ts': `${IMPORTS}export class H { constructor(r: Router) { r.navigate(['/c']) } }`,
      '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); never() { return new H(this.r) }`, 'RouterLink', `import { H } from './h'\n`) })).toEqual(['n_a -> n_c may'])
  })
  it('control: a class nothing constructs has no screens', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/h.ts': `${IMPORTS}export class H { constructor(r: Router) { r.navigate(['/c']) } }`, '/app/a.ts': leaf('A') })).toEqual([])
  })
})

describe('r3 group 4: a module function the call graph reaches takes no file-wide class join', () => {
  const s3 = (cls = '') => `${IMPORTS}export function goLogin() { inject(Router).navigate(['/c']) }\n@Injectable({ providedIn: 'root' }) export class S3 { ${cls} }`
  const d = leaf('D', '<p>d</p>', 's = inject(S3)', 'RouterLink', `import { S3 } from './s3'\n`)
  it('CG9: a helper beside a service takes its caller\'s screen, not the screens of the service\'s injectors', () => {
    expect(edgesOf({ ...BASE, '/app/b.ts': leaf('B', '<p>b</p>', 'ngOnInit() { goLogin() }', 'RouterLink', `import { goLogin } from './s3'\n`), '/app/d.ts': d, '/app/s3.ts': s3(), '/app/app.routes.ts': ROUTES })).toEqual(['n_b -> n_c may'])
  })
  it('the same for a helper only a guard reaches', () => {
    expect(edgesOf({ ...BASE, '/app/d.ts': d, '/app/s3.ts': s3(), '/app/app.routes.ts': guarded('g1', 'g2'),
      '/app/g.ts': `${IMPORTS}import { goLogin } from './s3'\nexport const g1 = () => { goLogin(); return false }\nexport const g2 = () => false` })).toEqual(['n_a -> n_c may'])
  })
  it('the same where the shell injects the service: the helper is not at the shell', () => {
    const root = ROOT.replace('export class Root {}', 'export class Root { s = inject(S3) }').replace('\n@Component', `\nimport { S3 } from './s3'\n@Component`)
    expect(edgesOf({ ...BASE, '/app/root.ts': root, '/app/main.ts': MAIN('', ''), '/app/s3.ts': s3(), '/app/app.routes.ts': guarded('g1', 'g2'),
      '/app/g.ts': `${IMPORTS}import { goLogin } from './s3'\nexport const g1 = () => { goLogin(); return false }\nexport const g2 = () => false` })).toEqual(['n_a -> n_c may'])
  })
  it('control: a method of the service, and a helper, that nothing calls keep the class join', () => {
    expect(edgesOf({ ...BASE, '/app/d.ts': d, '/app/s3.ts': s3(`r = inject(Router); go() { this.r.navigate(['/b']) }`), '/app/app.routes.ts': ROUTES })).toEqual(['n_d -> n_b may', 'n_d -> n_c may'])
  })
})

describe('r3 group 5: a library NgModule the reader does not read leaves the link scope unread', () => {
  /** The may reasons of `n_a -> n_b` for a declared A whose module imports the declaration-file class `lib`. */
  const reasons = (lib: string) => {
    const e = graphOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': DECLARED_A, '/app/lib.d.ts': lib,
      '/app/amod.ts': `import { NgModule } from '@angular/core'\nimport { Lib } from './lib'\nimport { A } from './a'\n@NgModule({ declarations: [A], imports: [Lib] })\nexport class AModule {}` }).edges.find((x) => x.from === 'n_a' && x.to === 'n_b')
    return [e?.modality, (e?.witness as { reasons?: string[] } | undefined)?.reasons]
  }
  it('M4: a declaration-file module may export the directive', () => {
    expect(reasons(`export declare class Lib { static ɵmod: unknown }`)).toEqual(['may', ['link directive scope not read']])
  })
  it('control: a declaration-file component, directive or pipe brings nothing with it', () => {
    for (const kind of ['ɵcmp', 'ɵdir', 'ɵpipe']) expect(reasons(`export declare class Lib { static ${kind}: unknown }`)).toEqual(['may', ['link directive not in the template scope']])
  })
})

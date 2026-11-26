import { describe, it, expect } from 'vitest'
import { Project, SyntaxKind } from 'ts-morph'
import type { Node } from 'ts-morph'
import { extractGraph } from './extract'
import { memberScopes } from './callgraph'

const IMPORTS = `import { Component, Injectable, inject, NgModule, Input } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet, RouterModule } from '@angular/router'\n`

/** The graph and notes of an in-memory application at full attribution. */
function read(files: Record<string, string>) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true })
}

/** The edges of an in-memory application as `from -> to modality`, sorted. */
const edgesOf = (files: Record<string, string>): string[] => read(files).graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()

/** A standalone component `n` with the given template, class body, `imports` list and text before the decorator. */
const leaf = (n: string, tpl = `<p>${n}</p>`, body = '', imports = 'RouterLink', pre = '') => `${IMPORTS}${pre}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [${imports}], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const IMP = `import { A } from './a'\nimport { B } from './b'\nimport { C } from './c'\nimport { D } from './d'\n`
const ROUTES = `${IMP}export const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
const REST = { '/app/b.ts': leaf('B'), '/app/c.ts': leaf('C'), '/app/d.ts': leaf('D') }
const BASE = { '/app/a.ts': leaf('A'), ...REST }
const ROOT = `${IMPORTS}@Component({ selector: 'x-root', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Root {}`
const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nbootstrapApplication(Root, { providers: [provideRouter(routes)] })`
/** Routes with `a` guarded by `ga` and `b` by `gb`, both imported from `./g`. */
const guarded = (ga: string, gb: string) => `${IMP}import { ${[...new Set([ga, gb])].join(', ')} } from './g'\nexport const routes = [ { path: 'a', component: A, canActivate: [${ga}] }, { path: 'b', component: B, canActivate: [${gb}] }, { path: 'c', component: C }, { path: 'd', component: D } ]`
/** An application whose guard file starts with `g1`, with g2 a guard that does nothing. */
const guards = (g1: string, extra: Record<string, string> = {}) => ({ ...BASE, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': `${IMPORTS}${g1}\nexport const g2 = () => false`, ...extra })
const HELPERS = { '/app/helpers.ts': `${IMPORTS}export function goLogin() { inject(Router).navigate(['/d']) }\nexport function goHome() { inject(Router).navigate(['/c']) }` }
const HIMP = `import { goLogin, goHome } from './helpers'\n`
const TO_D = ['n_a -> n_d may']

describe('r4 G35: a reference to a module-level function is a possible call', () => {
  it.each([
    ['B6 a conditional handed on', `export const g1 = (r: any) => { [1].forEach(r.x ? goLogin : String); return false }`],
    ['B7 a ?? value', `export const g1 = (r: any) => { const f = r.x ?? goLogin; f(); return false }`],
    ['a || value', `export const g1 = (r: any) => { (r.x || goLogin)(); return false }`],
    ['B8 a parameter default', `function run(f = goLogin) { f() }\nexport const g1 = () => { run(); return false }`],
    ['B9 a member of an object literal argument', `export const g1 = (r: any) => { r.obs.subscribe({ error: goLogin }); return false }`],
    ['an element of an array literal', `export const g1 = () => { for (const f of [goLogin]) f(); return false }`],
    ['B16 .call', `export const g1 = () => { goLogin.call(null); return false }`],
    ['.bind', `export const g1 = () => { goLogin.bind(null)(); return false }`],
    ['a namespace access', `import * as h from './helpers'\nexport const g1 = () => { h.goLogin(); return false }`],
    ['B11 a shorthand member of a module-level object', `const nav = { goLogin }\nexport const g1 = () => { nav.goLogin(); return false }`],
    ['a member of a module-level object that names it', `const TABLE = { login: goLogin }\nexport const g1 = () => { TABLE.login(); return false }`],
  ])('%s', (_name, g1) => {
    expect(edgesOf(guards(`${HIMP}${g1}`, HELPERS))).toEqual(TO_D)
  })
  it('B6: both arms of a conditional are possible calls', () => {
    expect(edgesOf(guards(`${HIMP}export const g1 = (r: any) => { [1].forEach(r.x ? goLogin : goHome); return false }`, HELPERS))).toEqual(['n_a -> n_c may', 'n_a -> n_d may'])
  })
  const nav = (rest = '') => `const nav = { goLogin() { inject(Router).navigate(['/d']) }, later() { inject(Router).navigate(['/c']) } }${rest}\n`
  it('B10, B12: a method of a module-level object, by value or under `as const`', () => {
    expect(edgesOf(guards(`${nav()}export const g1 = () => { [1].forEach(nav.goLogin); return false }`))).toEqual(TO_D)
    expect(edgesOf(guards(`${nav(' as const')}export const g1 = () => { nav.goLogin(); return false }`))).toEqual(TO_D)
  })
  it('B13: calling one method of an object does not place the others', () => {
    expect(edgesOf(guards(`${nav()}export const g1 = () => { nav.goLogin(); return false }`))).toEqual(TO_D)
  })
  it('a reference to the whole object is a possible call of every method', () => {
    expect(edgesOf(guards(`${nav()}declare function use(o: object): void\nexport const g1 = () => { use(nav); return false }`))).toEqual(['n_a -> n_c may', 'n_a -> n_d may'])
  })
  it('control: a name a local or a parameter shadows is no reference', () => {
    const own = `function goLogin() { inject(Router).navigate(['/d']) }\n`
    expect(edgesOf(guards(`${own}export const g1 = () => { const goLogin = () => 0; [1].forEach(goLogin); return false }`))).toEqual([])
    expect(edgesOf(guards(`${own}function run(goLogin: () => void) { [1].forEach(goLogin) }\nexport const g1 = () => { run(() => 0); return false }`))).toEqual([])
  })
  it('control: an import, an export and a type query are no references', () => {
    expect(edgesOf(guards(`${HIMP}export { goLogin }\nexport type T = typeof goLogin\nexport const g1 = () => false`, HELPERS))).toEqual([])
  })
  it('exception: a function a route names as its guard is placed by the guard stand-in, not from the route table', () => {
    const s = `${IMPORTS}@Injectable({ providedIn: 'root' }) export class S { r = inject(Router); go() { this.r.navigate(['/c']) } }`
    const d = leaf('D', '<p>d</p>', 's = inject(S)', 'RouterLink', `import { S } from './s'\n`)
    const b = leaf('B', '<p>b</p>', 's = inject(S); ngOnInit() { this.s.go() }', 'RouterLink', `import { S } from './s'\n`)
    expect(edgesOf({ ...guards(`import { S } from './s'\nexport const g1 = () => { inject(S).go(); return false }`), '/app/s.ts': s, '/app/b.ts': b, '/app/d.ts': d })).toEqual(['n_a -> n_c may', 'n_b -> n_c may'])
  })
  it('control: a helper an inline guard of the route table calls is still called by the table\'s code', () => {
    const routes = `${IMP}${HIMP}export const routes = [ { path: 'a', component: A, canActivate: [() => { goLogin(); return false }, goHome] }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
    const p = new Project({ useInMemoryFileSystem: true })
    for (const [k, v] of Object.entries({ ...BASE, ...HELPERS, '/app/app.routes.ts': routes })) p.createSourceFile(k, v)
    const routeObjects = new Set<Node>(p.getSourceFileOrThrow('/app/app.routes.ts').getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression).filter((o) => o.getProperty('path') !== undefined))
    const called = [...memberScopes(p.getSourceFiles(), new Map(), undefined, routeObjects).callers.keys()].map((k) => p.getSourceFileOrThrow('/app/helpers.ts').getFunctions().find((fn) => k.endsWith(`#${fn.getStart()}`))?.getName())
    expect(called).toEqual(['goLogin'])
  })
  it('a function the decorator of a component names runs with the component', () => {
    const a = leaf('A', '<p>a</p>', 'x = 1').replace(`standalone: true,`, `standalone: true, providers: [{ provide: 'x', useFactory: goLogin }],`).replace('\n@Component', `\n${HIMP}@Component`)
    expect(edgesOf({ ...BASE, ...HELPERS, '/app/a.ts': a, '/app/app.routes.ts': ROUTES })).toEqual(TO_D)
  })
  const s3 = (body: string) => `${IMPORTS}export function goLogin() { inject(Router).navigate(['/c']) }\n@Injectable({ providedIn: 'root' }) export class S3 { ${body} }`
  const viaService = (body: string, withB = true) => ({ ...BASE, ...(withB ? { '/app/b.ts': leaf('B', '<p>b</p>', 'ngOnInit() { goLogin() }', 'RouterLink', `import { goLogin } from './s3'\n`) } : {}),
    '/app/d.ts': leaf('D', '<p>d</p>', 's = inject(S3); ngOnInit() { this.s.go() }', 'RouterLink', `import { S3 } from './s3'\n`), '/app/s3.ts': s3(body), '/app/app.routes.ts': ROUTES })
  it.each([
    ['C1 .call', 'go() { goLogin.call(this) }'],
    ['C2 an object table of a field', 'handlers = { login: goLogin }; go() { this.handlers.login() }'],
    ['C3 an object literal argument', 'go() { ({} as any).subscribe({ error: goLogin }) }'],
    ['C4 a conditional value', 'go() { [1].forEach(Math.random() ? goLogin : String) }'],
  ])('%s: a second caller adds an edge and removes none', (_name, body) => {
    expect(edgesOf(viaService(body, false))).toEqual(['n_d -> n_c may'])
    expect(edgesOf(viaService(body))).toEqual(['n_b -> n_c may', 'n_d -> n_c may'])
  })
})

describe('r4: a helper of a component file is withheld from its component only on a call-graph edge from elsewhere', () => {
  const inA = leaf('A') + `\nexport function goLogin() { inject(Router).navigate(['/d']) }`
  const app = (g: string) => ({ ...BASE, '/app/a.ts': inA, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': `${IMPORTS}${g}\nexport const g1 = () => false` })
  it('B17: a namespace call from a guard places it on the guard\'s screen', () => {
    expect(edgesOf(app(`import * as fromA from './a'\nexport const g2 = () => { fromA.goLogin(); return false }`))).toEqual(['n_b -> n_d may'])
  })
  it('B18: an object table of another file that a guard calls places it on the guard\'s screen', () => {
    expect(edgesOf(app(`import { goLogin } from './a'\nexport const TABLE = { login: goLogin }\nexport const g2 = () => { TABLE.login(); return false }`))).toEqual(['n_b -> n_d may'])
  })
  it('control: a file that only imports it, exports it again or names it in a type leaves it on its component', () => {
    expect(edgesOf(app(`import { goLogin } from './a'\nexport { goLogin }\nexport type T = typeof goLogin\nexport const g2 = () => false`))).toEqual(['n_a -> n_d may'])
  })
  it('the note of a function nothing places names a function', () => {
    const notes = read({ ...BASE, ...HELPERS, '/app/app.routes.ts': ROUTES }).soundiness.filter((n) => n.kind === 'unattributed-non-component').map((n) => n.detail)
    expect(notes).toEqual(['2 navigation call(s) in a function nothing the call graph reads calls or names; its scope is empty'])
  })
  it('control: the note of a class nothing injects still names a class', () => {
    const s = `${IMPORTS}@Injectable({ providedIn: 'root' }) export class S { r = inject(Router); go() { this.r.navigate(['/c']) } }`
    expect(read({ ...BASE, '/app/s.ts': s, '/app/app.routes.ts': ROUTES }).soundiness.filter((n) => n.kind === 'unattributed-non-component').map((n) => n.detail)).toEqual(['1 navigation call(s) in a class nothing in the application injects; its scope is empty'])
  })
})

describe('r4 G36: construction the reader does not read', () => {
  /** The edge `n_a -> n_b` of a component A whose constructor navigates to /b and then builds K, beside `extra`. */
  const toB = (extra: string, files: Record<string, string> = {}) => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); constructor() { this.r.navigate(['/b']); new K(this.r) }`) + extra, ...files }).filter((e) => e.startsWith('n_a -> n_b'))
  const H = `\nclass H { constructor(r: Router) { r.navigate(['/c']) } }`
  it('a base the reader cannot resolve to a class may navigate: a mixin call', () => {
    expect(toB(`${H}\nfunction Mix<T extends new (...a: any[]) => object>(Base: T) { return class extends Base {} }\nclass K extends Mix(H) { constructor(r: Router) { super(r) } }`)).toEqual(['n_a -> n_b may'])
    expect(toB(`${H}\nfunction Mix<T extends new (...a: any[]) => object>(Base: T) { return class extends Base {} }\nclass K extends Mix(H) {}`)).toEqual(['n_a -> n_b may'])
  })
  it('an unread construction a navigation is an argument of may navigate after it', () => {
    const a = leaf('A', '<p>a</p>', `r = inject(Router); constructor() { new K(this.r.navigate(['/b'])) }`) + `\nfunction Mix<T extends new (...a: any[]) => object>(Base: T) { return class extends Base {} }\nclass K extends Mix(Object) { constructor(x: unknown) { super(); void x } }`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': a })).toEqual(['n_a -> n_b may'])
  })
  it('control: a base that is a library class is read as a call into a library', () => {
    expect(toB(`\nimport { Lib } from './lib'\nclass K extends Lib { constructor(r: Router) { super(); void r } }`, { '/app/lib.d.ts': `export declare class Lib {}` })).toEqual(['n_a -> n_b must'])
  })
  const HFILE = { '/app/h.ts': `${IMPORTS}export class H { constructor(r: Router) { r.navigate(['/c']) } }` }
  const builds = (body: string, h: Record<string, string> = HFILE) => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, ...h, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); ${body}`, 'RouterLink', `import { H } from './h'\n`) })
  it('B14: a class expression a component constructs runs on its screens', () => {
    expect(builds('ngOnInit() { new H(this.r) }', { '/app/h.ts': `${IMPORTS}export const H = class { constructor(r: Router) { r.navigate(['/c']) } }` })).toEqual(['n_a -> n_c may'])
  })
  it('B15: a `new` in any component member is an edge, whatever the reader knows of the member\'s callers', () => {
    expect(builds('constructor() { this.r.events.subscribe(this.onNav) } onNav = () => { new H(this.r) }')).toEqual(['n_a -> n_c may'])
    expect(builds('@Input() set id(v: string) { new H(this.r) }')).toEqual(['n_a -> n_c may'])
    expect(builds('never() { return new H(this.r) }')).toEqual(['n_a -> n_c may'])
  })
  it('control: a class nothing constructs has no screens', () => {
    expect(builds('x?: H')).toEqual([])
  })
})

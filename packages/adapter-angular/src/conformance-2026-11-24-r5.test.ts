import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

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

const NAVOBJ = `{ goLogin() { inject(Router).navigate(['/d']) }, later() { inject(Router).navigate(['/c']) } }`
const BOTH = ['n_a -> n_c may', 'n_a -> n_d may']

describe('r5 G38: one graph over module-level declarations', () => {
  it('P1, P1b: a renamed export and a renamed re-export are the function they name', () => {
    expect(edgesOf(guards(`import { goLogin } from './helpers'\nexport const g1 = () => { goLogin(); return false }`, { '/app/helpers.ts': `${IMPORTS}function a() { inject(Router).navigate(['/d']) }\nexport { a as goLogin }` }))).toEqual(TO_D)
    expect(edgesOf(guards(`import { login } from './h2'\nexport const g1 = () => { login(); return false }`, { ...HELPERS, '/app/h2.ts': `export { goLogin as login } from './helpers'` }))).toEqual(TO_D)
  })
  it.each([
    ['P2 a const that names the function', `export const login = goLogin\nexport const g1 = () => { login(); return false }`],
    ['a let that names the function', `let login = goLogin\nexport const g1 = () => { login(); return false }`],
    ['P2b a const bound to a call that is handed the function', `const wrap = (f: () => void) => f\nconst go = wrap(goLogin)\nexport const g1 = () => { go(); return false }`],
    ['P13 a const array that lists the function', `const STEPS = [goLogin]\nexport const g1 = () => { STEPS.forEach((f) => f()); return false }`],
    ['a chain of two consts', `const one = goLogin\nconst two = one\nexport const g1 = () => { two(); return false }`],
    ['a default export that names the function, imported by another name', `import viaDefault from './d2'\nexport const g1 = () => { viaDefault(); return false }`],
  ])('%s is a node the reference passes through', (_name, g1) => {
    expect(edgesOf(guards(`${HIMP}${g1}`, { ...HELPERS, '/app/d2.ts': `import { goLogin } from './helpers'\nexport default goLogin` }))).toEqual(TO_D)
  })
  it('P12, P15: a spread of a module-level object and a destructuring of it reach its members', () => {
    expect(edgesOf(guards(`const nav = ${NAVOBJ}\nconst nav2 = { ...nav }\ndeclare function use(o: object): void\nexport const g1 = () => { use(nav2); return false }`))).toEqual(BOTH)
    expect(edgesOf(guards(`const nav = ${NAVOBJ}\nconst { goLogin: go } = nav\nexport const g1 = () => { go(); return false }`))).toEqual(BOTH)
  })
  it('P14, P14b: a member of a type-annotated object literal is the literal\'s member of that name', () => {
    expect(edgesOf(guards(`interface Nav { goLogin(): void; later(): void }\nconst nav: Nav = ${NAVOBJ}\nexport const g1 = () => { nav.goLogin(); return false }`))).toEqual(TO_D)
    expect(edgesOf(guards(`const nav: Record<string, () => void> = ${NAVOBJ}\nexport const g1 = () => { nav.goLogin(); return false }`))).toEqual(TO_D)
  })
  it('a member the literal does not show is a reference to the whole object', () => {
    expect(edgesOf(guards(`const base = ${NAVOBJ}\nconst nav: Record<string, () => void> = { ...base }\nexport const g1 = () => { nav.goLogin(); return false }`))).toEqual(BOTH)
    expect(edgesOf(guards(`declare function make(): Record<string, () => void>\nconst nav = make()\nexport const g1 = () => { nav.goLogin(); return false }`))).toEqual([])
  })
  it('control: a module-level const nothing refers to takes no screens, and a local of the same name is no reference', () => {
    expect(edgesOf(guards(`${HIMP}export const login = goLogin\nexport const g1 = () => false`, HELPERS))).toEqual([])
    expect(edgesOf(guards(`${HIMP}export const login = goLogin\nexport const g1 = () => { const login = () => 0; login(); return false }`, HELPERS))).toEqual([])
  })
})

describe('r5 G39: the names of a route table', () => {
  it('P16: a guard-named property of an object that is no route is an ordinary reference', () => {
    expect(edgesOf(guards(`${HIMP}const POLICY = { canActivate: goLogin }\nexport const g1 = () => { POLICY.canActivate(); return false }`, HELPERS))).toEqual(TO_D)
  })
  const R = `${IMPORTS}export const userResolver = () => { inject(Router).navigate(['/d']); return null }`
  const routesR = (extra = '') => `${IMP}import { userResolver } from './r'\nexport const routes = [ { path: 'a', component: A, resolve: { u: userResolver }${extra} }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
  it('P3: a resolver takes the screens of the routes that name it', () => {
    expect(edgesOf({ ...BASE, '/app/r.ts': R, '/app/app.routes.ts': routesR() })).toEqual(TO_D)
  })
  it('a resolver a componentless parent names takes the screens below it', () => {
    const routes = `${IMP}import { userResolver } from './r'\nexport const routes = [ { path: 'a', component: A }, { path: 'p', resolve: { u: userResolver }, children: [{ path: 'b', component: B }, { path: 'c', component: C }] }, { path: 'd', component: D } ]`
    expect(edgesOf({ ...BASE, '/app/r.ts': R, '/app/app.routes.ts': routes })).toEqual(['n_p_b -> n_d may', 'n_p_c -> n_d may'])
  })
  it('P3b: a resolver also handed on as a value runs there too', () => {
    expect(edgesOf({ ...BASE, '/app/r.ts': R, '/app/app.routes.ts': routesR(), '/app/b.ts': leaf('B', '<p>b</p>', 'ngOnInit() { [1].forEach(userResolver) }', 'RouterLink', `import { userResolver } from './r'\n`) })).toEqual(['n_a -> n_d may', 'n_b -> n_d may'])
  })
  it('a title that is a resolver function is placed the same way', () => {
    const routes = `${IMP}import { userResolver } from './r'\nexport const routes = [ { path: 'a', component: A, title: userResolver }, { path: 'b', component: B, title: 'b' }, { path: 'c', component: C }, { path: 'd', component: D } ]`
    expect(edgesOf({ ...BASE, '/app/r.ts': R, '/app/app.routes.ts': routes })).toEqual(TO_D)
  })
  it('control: a function no route names as a resolver takes no screens', () => {
    expect(edgesOf({ ...BASE, '/app/r.ts': R, '/app/app.routes.ts': ROUTES })).toEqual([])
  })
  const inA = `${leaf('A')}\nexport const ga = () => { inject(Router).navigate(['/d']); return false }`
  const r = (route: string, from = './a') => `${IMP}import { ga } from '${from}'\nexport const routes = [ { path: 'a', component: A }, ${route}, { path: 'd', component: D } ]`
  it('P4b, P4c: a guard written in a component\'s file takes the screens of the routes that name it, not the component\'s', () => {
    expect(edgesOf({ ...BASE, '/app/a.ts': inA, '/app/app.routes.ts': r(`{ path: 'b', component: B, canActivate: [ga] }, { path: 'c', component: C }`) })).toEqual(['n_b -> n_d may'])
    expect(edgesOf({ ...BASE, '/app/a.ts': inA, '/app/app.routes.ts': r(`{ path: 'b', component: B, canDeactivate: [ga] }, { path: 'c', component: C }`) })).toEqual(['n_b -> n_d may'])
  })
  it('P4d: on a componentless parent, the screens below it', () => {
    expect(edgesOf({ ...BASE, '/app/a.ts': inA, '/app/app.routes.ts': r(`{ path: 'p', canActivate: [ga], children: [{ path: 'b', component: B }, { path: 'c', component: C }] }`) })).toEqual(['n_p_b -> n_d may', 'n_p_c -> n_d may'])
  })
  it('a resolver written in a component\'s file is placed the same way', () => {
    expect(edgesOf({ ...BASE, '/app/a.ts': inA, '/app/app.routes.ts': r(`{ path: 'b', component: B, resolve: { x: ga } }, { path: 'c', component: C }`) })).toEqual(['n_b -> n_d may'])
  })
  it('control: the same guard in a file of its own, and a guard its own component also calls', () => {
    expect(edgesOf({ ...BASE, '/app/gg.ts': `${IMPORTS}export const ga = () => { inject(Router).navigate(['/d']); return false }`, '/app/app.routes.ts': r(`{ path: 'b', component: B, canDeactivate: [ga] }, { path: 'c', component: C }`, './gg') })).toEqual(['n_b -> n_d may'])
    const called = `${leaf('A', '<p>a</p>', 'ngOnInit() { ga() }')}\nexport const ga = () => { inject(Router).navigate(['/d']); return false }`
    expect(edgesOf({ ...BASE, '/app/a.ts': called, '/app/app.routes.ts': r(`{ path: 'b', component: B, canActivate: [ga] }, { path: 'c', component: C }`) })).toEqual(['n_a -> n_d may', 'n_b -> n_d may'])
  })
})

describe('r5 G40: a class whose base the reader cannot name', () => {
  const MIX = `function Mix<T extends new (...a: any[]) => object>(B: T) { return class extends B {} }\n`
  const comp = (heritage: string, body: string, pre = '') => `${IMPORTS}${pre}@Component({ selector: 'x-a', standalone: true, imports: [RouterLink], template: '<button (click)="go()">x</button>' })\nexport class A ${heritage}{ ${body} }`
  const from = (a: string, opts: { controls?: boolean } = {}) => {
    const p = new Project({ useInMemoryFileSystem: true })
    for (const [k, v] of Object.entries({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': a })) p.createSourceFile(k, v)
    return extractGraph(p, '/app', { attribution: !opts.controls, ...opts }).graph.edges.filter((e) => e.to === 'n_b').map((e) => e.modality).filter((m, i, all) => all.indexOf(m) === i)
  }
  it.each([
    ['P7 its constructor', `constructor(private r: Router) { super(); this.r.navigate(['/b']) }`],
    ['P7b a hook', `r = inject(Router); ngOnInit() { this.r.navigate(['/b']) }`],
    ['a handler', `r = inject(Router); go() { this.r.navigate(['/b']) }`],
  ])('a navigation in %s of a component that extends a mixin is at most may', (_name, body) => {
    expect(from(comp('extends Mix(Object) ', body, MIX))).toEqual(['may'])
  })
  it('the same on the control path', () => {
    expect(from(comp('extends Mix(Object) ', `r = inject(Router); go() { this.r.navigate(['/b']) }`, MIX), { controls: true })).toEqual(['may'])
  })
  it('control: with a base the reader names, or none, the same navigations are must', () => {
    for (const body of [`r = inject(Router); ngOnInit() { this.r.navigate(['/b']) }`, `r = inject(Router); go() { this.r.navigate(['/b']) }`]) {
      expect(from(comp('extends Plain ', body, 'class Plain {}\n'))).toEqual(['must'])
      expect(from(comp('', body))).toEqual(['must'])
    }
    expect(from(comp('extends Plain ', `r = inject(Router); go() { this.r.navigate(['/b']) }`, 'class Plain {}\n'), { controls: true })).toEqual(['must'])
  })
  const builds = (h: string, imp = 'H') => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/h.ts': `${IMPORTS}${h}`, '/app/a.ts': leaf('A', '<p>a</p>', `ngOnInit() { new ${imp}() }`, 'RouterLink', `import { ${imp} } from './h'\n`) })
  const BASE_C = `class Base { constructor() { inject(Router).navigate(['/c']) } }\n`
  it('P9: constructing a class expression runs the constructor of the class it extends', () => {
    expect(builds(`${BASE_C}export const H = class extends Base {}`)).toEqual(['n_a -> n_c may'])
  })
  it('a class that extends a class expression runs that expression\'s constructor', () => {
    expect(builds(`const Base = class { constructor() { inject(Router).navigate(['/c']) } }\nexport class H extends Base {}`)).toEqual(['n_a -> n_c may'])
  })
  it('P11: constructing a class that extends a mixin call runs what the call names', () => {
    expect(builds(`${BASE_C}${MIX}export class K extends Mix(Base) {}`, 'K')).toEqual(['n_a -> n_c may'])
    expect(builds(`function Mix2<T extends new (...a: any[]) => object>(B: T) { return class extends B { constructor(...a: any[]) { super(...a); inject(Router).navigate(['/d']) } } }\nexport class K extends Mix2(Object) {}`, 'K')).toEqual(['n_a -> n_d may'])
  })
  it('control: a class that only names another in a type runs nothing of it', () => {
    expect(builds(`${BASE_C}export class H { x: Base | null = null }`)).toEqual([])
  })
})

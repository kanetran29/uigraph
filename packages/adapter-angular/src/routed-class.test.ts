import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/*
 * The router creates only components, so the navigation sites of the class a route or a layout
 * names earn must only when the reader shows THAT class is a @Component. A directive, an
 * undecorated class or a class the reader cannot resolve gives at most may, and another class of
 * the same file is never taken in its place. Every input here holds the routed class `A` (which
 * navigates to /y) beside `Helper`, a component nothing renders, which navigates to /x.
 */

const IMPORTS = `import { Component, Directive } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`
const HELPER = `@Component({ selector: 'x-helper', standalone: true, imports: [RouterLink], template: '<a routerLink="/x">x</a>' })\nexport class Helper { constructor(r: Router) { r.navigate(['/x']) } }`
const BODY = `{ constructor(r: Router) { r.navigate(['/y']) } }`
const COMPONENT = `@Component({ selector: 'x-a', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })`
const DIRECTIVE = `@Directive({ selector: '[a]', standalone: true })`
const leaf = (name: string) => `${IMPORTS}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, template: '<p>${name}</p>' })\nexport class ${name} {}`
const H = `${IMPORTS}@Component({ selector: 'x-h', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class H {}`
const LEAVES = `{ path: 'x', component: X }, { path: 'y', component: Y }`
const LAZY_A = `() => import('./a').then((m) => m.A)`

/** The graph of the application whose route table holds `route` (and /x, /y) and whose a.ts is `a`. */
function graphOf(route: string, a: string, opts: { controls?: boolean } = {}, extraImports = '', more: Record<string, string> = {}) {
  const p = new Project({ useInMemoryFileSystem: true })
  const files: Record<string, string> = {
    '/app/app.routes.ts': `import { X } from './x'\nimport { Y } from './y'\nimport { C } from './c'\nimport { H } from './h'\n${extraImports}export const routes = [ ${route}, ${LEAVES} ]`,
    '/app/a.ts': `${IMPORTS}${a}`, '/app/x.ts': leaf('X'), '/app/y.ts': leaf('Y'), '/app/c.ts': leaf('C'), '/app/h.ts': H, ...more,
  }
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true, ...opts }).graph
}

type Graph = ReturnType<typeof graphOf>
/** `from -> to modality` lines of the edges into `to` that do not start at an unplaced origin. */
const into = (g: Graph, to: string) => g.edges.filter((e) => e.to === to && !e.from.startsWith('o_')).map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()
const musts = (g: Graph) => g.edges.filter((e) => e.modality === 'must' && (e.to === 'n_x' || e.to === 'n_y')).map((e) => `${e.from} -> ${e.to}`)

/** A routed class that is no component gives its own sites at may and none of Helper's. */
function expectNoMustNoHelper(g: Graph): void {
  expect(musts(g)).toEqual([])
  expect(into(g, 'n_x')).toEqual([])
  expect(into(g, 'n_y').length).toBeGreaterThan(0)
}

const IMPORT_A = `import { A } from './a'\n`

describe('(controls) a routed component beside Helper keeps its must and lends Helper nothing', () => {
  const A = `${COMPONENT}\nexport class A ${BODY}\n${HELPER}`
  it('named by component:', () => {
    const g = graphOf(`{ path: 'a', component: A }`, A, {}, IMPORT_A)
    expect(into(g, 'n_y')).toContain('n_a -> n_y must')
    expect(into(g, 'n_x')).toEqual([])
  })
  it('loaded with loadComponent', () => {
    const g = graphOf(`{ path: 'a', loadComponent: ${LAZY_A} }`, A)
    expect(into(g, 'n_y')).toContain('n_a -> n_y must')
    expect(into(g, 'n_x')).toEqual([])
  })
  it('default-exported and loaded with a bare import()', () => {
    const g = graphOf(`{ path: 'a', loadComponent: () => import('./a') }`, `${COMPONENT}\nexport default class A ${BODY}\n${HELPER}`)
    expect(into(g, 'n_y')).toContain('n_a -> n_y must')
    expect(into(g, 'n_x')).toEqual([])
  })
  it('with children: its subtree keeps the must', () => {
    const g = graphOf(`{ path: 'a', component: A, children: [ { path: 'k', component: C } ] }`, A, {}, IMPORT_A)
    expect(musts(g).some((e) => e.endsWith('-> n_y'))).toBe(true)
    expect(into(g, 'n_x')).toEqual([])
  })
  it('as the lazy empty-path child of a layout: the layout screen has its sites and none of Helper\'s', () => {
    const g = graphOf(`{ path: 'h', component: H, children: [ { path: '', loadComponent: ${LAZY_A} } ] }`, A)
    expect(into(g, 'n_y')).toContain('n_h -> n_y must')
    expect(into(g, 'n_x')).toEqual([])
  })
  it('in controls mode its link control keeps the must', () => {
    const g = graphOf(`{ path: 'a', component: A }`, A, { controls: true }, IMPORT_A)
    expect(into(g, 'n_y').some((e) => e.startsWith('c_n_a__') && e.endsWith(' must'))).toBe(true)
    expect(into(g, 'n_x')).toEqual([])
  })
})

describe('1. loadComponent of a class that is not a component', () => {
  const A = `${DIRECTIVE}\nexport class A ${BODY}\n${HELPER}`
  it('a named directive', () => expectNoMustNoHelper(graphOf(`{ path: 'a', loadComponent: ${LAZY_A} }`, A)))
  it('a named directive, in controls mode', () => expectNoMustNoHelper(graphOf(`{ path: 'a', loadComponent: ${LAZY_A} }`, A, { controls: true })))
  it('a default-exported directive', () => expectNoMustNoHelper(graphOf(`{ path: 'a', loadComponent: () => import('./a') }`, `${DIRECTIVE}\nexport default class A ${BODY}\n${HELPER}`)))
  it('a named undecorated class', () => expectNoMustNoHelper(graphOf(`{ path: 'a', loadComponent: ${LAZY_A} }`, `export class A ${BODY}\n${HELPER}`)))
  it('a directive named by component:, in controls mode', () => expectNoMustNoHelper(graphOf(`{ path: 'a', component: A }`, A, { controls: true }, IMPORT_A)))
})

describe('2. an undecorated routed class does not take the key of the file\'s component', () => {
  const A = `export class A ${BODY}\n${HELPER}`
  it('alone on its route', () => expectNoMustNoHelper(graphOf(`{ path: 'a', component: A }`, A, {}, IMPORT_A)))
  it('with a child route (subtree anchor)', () => expectNoMustNoHelper(graphOf(`{ path: 'a', component: A, children: [ { path: 'k', component: C } ] }`, A, {}, IMPORT_A)))
  it('as the empty-path child of a layout', () => expectNoMustNoHelper(graphOf(`{ path: 'h', component: H, children: [ { path: '', component: A } ] }`, A, {}, IMPORT_A)))
})

describe('3. a layout\'s empty-path child loaded with loadComponent names one class', () => {
  it('a directive', () => expectNoMustNoHelper(graphOf(`{ path: 'h', component: H, children: [ { path: '', loadComponent: ${LAZY_A} } ] }`, `${DIRECTIVE}\nexport class A ${BODY}\n${HELPER}`)))
  it('an undecorated class', () => expectNoMustNoHelper(graphOf(`{ path: 'h', component: H, children: [ { path: '', loadComponent: ${LAZY_A} } ] }`, `export class A ${BODY}\n${HELPER}`)))
})

describe('4. a name that is not a class is followed to the class it stands for', () => {
  const IMPORT_ALIAS = `import { Alias } from './a'\n`
  it('an alias of a directive', () => expectNoMustNoHelper(graphOf(`{ path: 'a', component: Alias }`, `${DIRECTIVE}\nexport class A ${BODY}\n${HELPER}\nexport const Alias = A`, {}, IMPORT_ALIAS)))
  it('an alias of a directive, loaded with loadComponent', () => expectNoMustNoHelper(graphOf(`{ path: 'a', loadComponent: () => import('./a').then((m) => m.Alias) }`, `${DIRECTIVE}\nexport class A ${BODY}\n${HELPER}\nexport const Alias = A`)))
  it('a name the reader cannot follow to a class gives no must', () => {
    const g = graphOf(`{ path: 'a', component: Made }`, `${HELPER}\nexport const Made = make()\ndeclare function make(): any`, {}, `import { Made } from './a'\n`)
    expect(musts(g)).toEqual([])
  })
  it('a loader member the reader cannot follow to a class gives no must', () => {
    const g = graphOf(`{ path: 'a', loadComponent: () => import('./a').then((m) => m.Made) }`, `${HELPER}\nexport const Made = make()\ndeclare function make(): any`)
    expect(musts(g)).toEqual([])
  })
})

describe('the named class is followed to where it is declared', () => {
  const A = `${COMPONENT}\nexport class A ${BODY}\n${HELPER}`
  it('a component loaded through a barrel keeps its must and lends Helper nothing', () => {
    const g = graphOf(`{ path: 'a', loadComponent: () => import('./barrel').then((m) => m.A) }`, A, {}, '', { '/app/barrel.ts': `export * from './a'` })
    expect(into(g, 'n_y')).toContain('n_a -> n_y must')
    expect(into(g, 'n_x')).toEqual([])
  })
  it('a loader whose result is not read does not take the default export', () => {
    const g = graphOf(`{ path: 'a', loadComponent: () => import('./a').then((m) => pick(m)) }`, `${COMPONENT}\nexport default class A ${BODY}`)
    expect(into(g, 'n_y').length).toBeGreaterThan(0)
    expect(musts(g)).toEqual([])
  })
})

describe('a name the checker binds to nothing is unread, and no class is guessed by its text', () => {
  it('gives every component of the imported file may at most, as any of them may be the routed one', () => {
    const g = graphOf(`{ path: 'a', component: A }`, `${COMPONENT}\nclass A ${BODY}\n${HELPER}`, {}, IMPORT_A)
    expect(musts(g)).toEqual([])
    expect(into(g, 'n_y').length).toBeGreaterThan(0)
  })
})

describe('a component under a test directory that a route names is the routed class all the same', () => {
  const T = `${IMPORTS}${COMPONENT}\nexport class T ${BODY}`
  it('as the empty-path child of a layout it keeps its must on the layout screen', () => {
    const g = graphOf(`{ path: 'h', component: H, children: [ { path: '', component: T } ] }`, HELPER, {}, `import { T } from './testing/t'\n`, { '/app/testing/t.ts': T })
    expect(into(g, 'n_y')).toContain('n_h -> n_y must')
  })
})

describe('a later empty-path sibling in the file of the one that renders', () => {
  it('is not rendered on the layout screen with it', () => {
    const A = `${COMPONENT}\nexport class A ${BODY}\n@Component({ selector: 'x-b', standalone: true, template: '<p>b</p>' })\nexport class B { constructor(r: Router) { r.navigate(['/x']) } }`
    const g = graphOf(`{ path: 'h', component: H, children: [ { path: '', component: A }, { path: '', component: B } ] }`, A, {}, `import { A, B } from './a'\n`)
    expect(into(g, 'n_y')).toContain('n_h -> n_y must')
    expect(into(g, 'n_x')).toEqual([])
  })
})

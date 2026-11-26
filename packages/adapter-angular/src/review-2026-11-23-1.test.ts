import { afterEach, describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/*
 * Review of ec3973a and 897372a (23 Nov): the shell node keeps its place when the all-screens level
 * is off; a routed class that is not a component earns no must; a #ref on a nested element hides a
 * field of that name in the whole view, as Angular's binder scopes it; at the all-screens level a
 * relative link in a component no route renders is resolved per screen, never against the root.
 */

const IMPORTS = `import { Component, Directive, Injectable } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`

/** The graph of the in-memory application `files` rooted at /app, with attribution. */
function graphOf(files: Record<string, string>) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true })
}

/** `from -> to modality` lines of the edges into `to`. */
const into = (g: ReturnType<typeof graphOf>['graph'], to: string) => g.edges.filter((e) => e.to === to).map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()

/*
 * Review of 56855a2 (23 Nov): a route whose class the reader does not follow may render any
 * component of its file, so none of them is elected the shell; a name the checker binds to nothing
 * is unread, never guessed by its text; a route object written in another file is read with that
 * file's imports.
 */
const leafOf = (name: string) => `${IMPORTS}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, template: '<p>${name}</p>' })\nexport class ${name} {}`

/*
 * Review of c277f3a (23 Nov): a shell is firm only where a bootstrapped root the reader reads places
 * it. Without one, the shell is inferred from what no route renders, which an unread route table
 * cannot rule out, so its links are may. A component the root places firmly renders on every
 * screen, so a route that also names it, or points at its file, does not demote it.
 */
const MAIN = (cls: string, file: string) => `import { bootstrapApplication } from '@angular/platform-browser'\nimport { ${cls} } from './${file}'\nbootstrapApplication(${cls})`
const HOLDER = (name: string, extra = '') => `${IMPORTS}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, imports: [RouterLink, RouterOutlet], template: '<a routerLink="/y">y</a><router-outlet></router-outlet>' })\nexport class ${name} {}${extra}`
const LINK_Y = (name: string) => `${IMPORTS}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })\nexport class ${name} {}`
const ROOT = (tpl: string, name = 'Root', extra = '') => `${IMPORTS}${extra}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, imports: [RouterOutlet, RouterLink], template: '${tpl}' })\nexport class ${name} { c = location.hash === '' }`
const XY = `import { X } from './x'\nimport { Y } from './y'\n`
const XY_ROUTES = `{ path: 'x', component: X }, { path: 'y', component: Y }`

describe('the shell node keeps its place in the node list when the all-screens level is off', () => {
  afterEach(() => { delete process.env.UIGRAPH_SCOPE_LAYERS })
  it('lists the shell node before the origin of an unplaced component', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `import { A } from './a'\nimport { X } from './x'\nexport const routes = [ { path: 'a', component: A }, { path: 'x', component: X } ]`,
      '/app/app.component.ts': `${IMPORTS}@Component({ selector: 'app-root', standalone: true, imports: [RouterLink, RouterOutlet], template: '<a [routerLink]="dyn">d</a><router-outlet></router-outlet>' })\nexport class AppComponent { dyn = location.hash }`,
      '/app/a.ts': `${IMPORTS}@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })\nexport class A {}`,
      '/app/x.ts': `${IMPORTS}@Component({ selector: 'x-x', standalone: true, template: '<p>x</p>' })\nexport class X {}`,
      '/app/stray.ts': `${IMPORTS}@Component({ selector: 'x-stray', standalone: true, imports: [RouterLink], template: '<a routerLink="/x">s</a>' })\nexport class Stray {}`,
    })
    const ids = graph.nodes.map((n) => n.id)
    expect(ids).toContain('n_scope_shell')
    expect(ids).toContain('o_Stray')
    expect(ids.indexOf('n_scope_shell')).toBeLessThan(ids.indexOf('o_Stray'))
  })
})

describe('a routed class that is not a component earns no must', () => {
  const files = (decorator: string) => ({
    '/app/app.routes.ts': `import { A } from './a'\nimport { X } from './x'\nexport const routes = [ { path: 'a', component: A }, { path: 'x', component: X } ]`,
    '/app/a.ts': `${IMPORTS}${decorator}\nexport class A { constructor(r: Router) { r.navigate(['/x']) } }`,
    '/app/x.ts': `${IMPORTS}@Component({ selector: 'x-x', standalone: true, template: '<p>x</p>' })\nexport class X {}`,
  })
  it('(control) a routed component navigating in its constructor earns must', () => {
    expect(into(graphOf(files(`@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })`)).graph, 'n_x')).toContain('n_a -> n_x must')
  })
  it('a routed directive gives may', () => {
    const es = into(graphOf(files(`@Directive({ selector: '[a]', standalone: true })`)).graph, 'n_x')
    expect(es.length).toBeGreaterThan(0)
    expect(es.some((e) => e.endsWith(' must'))).toBe(false)
  })
})

describe('a routed directive earns no must on any route path', () => {
  const DIR = `${IMPORTS}@Directive({ selector: '[a]', standalone: true })\nexport class A { constructor(r: Router) { r.navigate(['/x']) } }`
  const X = `${IMPORTS}@Component({ selector: 'x-x', standalone: true, template: '<p>x</p>' })\nexport class X {}`
  const mustTo = (g: ReturnType<typeof graphOf>['graph']) => into(g, 'n_x').filter((e) => e.endsWith(' must'))
  it('loaded with loadComponent (named export)', () => {
    const { graph } = graphOf({ '/app/app.routes.ts': `import { X } from './x'\nexport const routes = [ { path: 'a', loadComponent: () => import('./a').then((m) => m.A) }, { path: 'x', component: X } ]`, '/app/a.ts': DIR, '/app/x.ts': X })
    expect(into(graph, 'n_x').length).toBeGreaterThan(0)
    expect(mustTo(graph)).toEqual([])
  })
  it('used as a layout with a child route', () => {
    const C = `${IMPORTS}@Component({ selector: 'x-c', standalone: true, template: '<p>c</p>' })\nexport class C {}`
    const { graph } = graphOf({ '/app/app.routes.ts': `import { A } from './a'\nimport { C } from './c'\nimport { X } from './x'\nexport const routes = [ { path: 'h', component: A, children: [ { path: '', component: C } ] }, { path: 'x', component: X } ]`, '/app/a.ts': DIR, '/app/c.ts': C, '/app/x.ts': X })
    expect(into(graph, 'n_x').length).toBeGreaterThan(0)
    expect(mustTo(graph)).toEqual([])
  })
  it('as the empty-path child of a component layout', () => {
    const H = `${IMPORTS}@Component({ selector: 'x-h', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class H {}`
    const { graph } = graphOf({ '/app/app.routes.ts': `import { A } from './a'\nimport { H } from './h'\nimport { X } from './x'\nexport const routes = [ { path: 'h', component: H, children: [ { path: '', component: A } ] }, { path: 'x', component: X } ]`, '/app/a.ts': DIR, '/app/h.ts': H, '/app/x.ts': X })
    expect(into(graph, 'n_x').length).toBeGreaterThan(0)
    expect(mustTo(graph)).toEqual([])
  })
})

describe('a #ref on a nested element hides a field of that name in the whole view', () => {
  const files = (tpl: string) => ({
    '/app/app.routes.ts': `import { A } from './a'\nimport { B } from './b'\nimport { X } from './x'\nexport const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'x', component: X } ]`,
    '/app/nav.service.ts': `${IMPORTS}@Injectable({ providedIn: 'root' })\nexport class NavService { constructor(private r: Router) {} go() { this.r.navigate(['/x']) } }`,
    '/app/w.ts': `${IMPORTS}@Component({ selector: 'x-w', standalone: true, template: '<p>w</p>' })\nexport class W { go() {} }`,
    '/app/a.ts': `${IMPORTS}import { NavService } from './nav.service'\nimport { W } from './w'\n@Component({ selector: 'x-a', standalone: true, imports: [W], template: '${tpl}' })\nexport class A { constructor(public nav: NavService) {} }`,
    '/app/b.ts': `${IMPORTS}import { NavService } from './nav.service'\n@Component({ selector: 'x-b', standalone: true, template: '<p>b</p>' })\nexport class B { constructor(private nav: NavService) {} ngOnInit() { this.nav.go() } }`,
    '/app/x.ts': `${IMPORTS}@Component({ selector: 'x-x', standalone: true, template: '<p>x</p>' })\nexport class X {}`,
  })
  it('(control) with no ref the click calls the field, so /a reaches /x', () => {
    expect(into(graphOf(files('<button (click)="nav.go()">go</button>')).graph, 'n_x').some((e) => e.startsWith('n_a '))).toBe(true)
  })
  it('a ref on a top-level element hides the field', () => {
    expect(into(graphOf(files('<x-w #nav></x-w><button (click)="nav.go()">go</button>')).graph, 'n_x').some((e) => e.startsWith('n_a '))).toBe(false)
  })
  it('a ref on a nested element hides the field too', () => {
    expect(into(graphOf(files('<div><x-w #nav></x-w></div><button (click)="nav.go()">go</button>')).graph, 'n_x').some((e) => e.startsWith('n_a '))).toBe(false)
  })
})

describe('at the all-screens level an unplaced holder in a routed component\'s file has no known base', () => {
  afterEach(() => { delete process.env.UIGRAPH_SCOPE_LAYERS })
  it('resolves its relative link against each screen with the base unknown, and claims no rejection', () => {
    process.env.UIGRAPH_SCOPE_LAYERS = 'all'
    const I = `${IMPORTS}@Component({ selector: 'x-i', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class I {}\n@Component({ selector: 'x-stray', standalone: true, imports: [RouterLink], template: '<a routerLink="edit">e</a><a routerLink="../../../x">u</a>' })\nexport class Stray {}`
    const T = `${IMPORTS}@Component({ selector: 'x-t', standalone: true, template: '<p>t</p>' })\nexport class T {}`
    const { graph, soundiness } = graphOf({
      '/app/app.routes.ts': `import { I } from './i'\nimport { T } from './t'\nexport const routes = [ { path: 'items/:id', component: I, children: [ { path: 'tab', component: T }, { path: 'tab/edit', component: T } ] }, { path: 'x', component: T } ]`,
      '/app/i.ts': I, '/app/t.ts': T,
    })
    expect(into(graph, 'n_items_id_edit')).toEqual([])
    expect(soundiness.filter((n) => /NG04005|above the root/i.test(n.detail ?? '') && n.file === 'i.ts')).toEqual([])
  })
})

describe('at the all-screens level a relative link of an unplaced component is resolved per screen', () => {
  afterEach(() => { delete process.env.UIGRAPH_SCOPE_LAYERS })
  it('reaches the edit screen from the item screen and claims no unmatched root target', () => {
    process.env.UIGRAPH_SCOPE_LAYERS = 'all'
    const { graph, soundiness } = graphOf({
      '/app/app.routes.ts': `import { I } from './i'\nexport const routes = [ { path: 'items/:id', component: I }, { path: 'items/:id/edit', component: I } ]`,
      '/app/i.ts': `${IMPORTS}@Component({ selector: 'x-i', standalone: true, template: '<p>i</p>' })\nexport class I {}`,
      '/app/stray.ts': `${IMPORTS}@Component({ selector: 'x-stray', standalone: true, imports: [RouterLink], template: '<a routerLink="edit">e</a>' })\nexport class Stray {}`,
    })
    expect(into(graph, 'n_items_id_edit')).toContain('n_items_id -> n_items_id_edit may')
    expect(soundiness.filter((n) => n.kind === 'unresolved-target' && /"\/edit"/.test(n.detail ?? ''))).toEqual([])
  })
})

describe('a route whose class is unread leaves every component of its file route-named, so none is the shell', () => {
  const A = `${IMPORTS}@Component({ selector: 'x-a', standalone: true, imports: [RouterLink, RouterOutlet], template: '<a routerLink="/y">y</a><router-outlet></router-outlet>' })\nexport class A {}`
  const files = (loader: string) => ({
    '/app/app.routes.ts': `import { X } from './x'\nimport { Y } from './y'\nexport const routes = [ { path: 'a', loadComponent: ${loader} }, { path: 'x', component: X }, { path: 'y', component: Y } ]`,
    '/app/a.ts': A, '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
  })
  it('(control) a loader read exactly gives the routed outlet holder its must on its own screen only', () => {
    expect(into(graphOf(files(`() => import('./a').then((m) => m.A)`)).graph, 'n_y')).toEqual(['n_a -> n_y must'])
  })
  it('an unread member gives no screen but its own an edge, and no must', () => {
    const es = into(graphOf(files(`() => import('./a').then((m) => m.A ?? m.B)`)).graph, 'n_y')
    expect(es.filter((e) => e.endsWith(' must'))).toEqual([])
    expect(es.filter((e) => e.startsWith('n_x '))).toEqual([])
  })
  it('a block-body loader gives no screen but its own an edge, and no must', () => {
    const es = into(graphOf(files(`async () => { const m = await import('./a'); const c = m.A; return c }`)).graph, 'n_y')
    expect(es.filter((e) => e.endsWith(' must'))).toEqual([])
    expect(es.filter((e) => e.startsWith('n_x '))).toEqual([])
  })
})

describe('a name the checker binds to nothing is unread, and no class is guessed by its text', () => {
  const B = `${IMPORTS}@Component({ selector: 'x-alias', standalone: true, imports: [RouterLink], template: '<a routerLink="/x">x</a>' })\nclass Alias {}\n@Component({ selector: 'x-real', standalone: true, template: '<p>r</p>' })\nexport class Real {}`
  const files = (imp: string, name: string) => ({
    '/app/app.routes.ts': `${imp}\nimport { X } from './x'\nexport const routes = [ { path: 'b', component: ${name} }, { path: 'x', component: X } ]`,
    '/app/b.ts': B, '/app/x.ts': leafOf('X'),
  })
  it('an alias of a name the file does not export earns no must', () => {
    expect(into(graphOf(files(`import { Missing as Alias } from './b'`, 'Alias')).graph, 'n_x').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

describe('a route object written in another file is read with that file\'s imports', () => {
  const A = `${IMPORTS}@Component({ selector: 'x-a', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })\nexport class A {}`
  it('its component is found, and its link earns must on its screen', () => {
    const { graph } = graphOf({
      '/app/err.ts': `import { A } from './a'\nexport const A_ROUTE = { path: 'a', component: A }`,
      '/app/app.routes.ts': `import { A_ROUTE } from './err'\nimport { Y } from './y'\nexport const routes = [ A_ROUTE, { path: 'y', component: Y } ]`,
      '/app/a.ts': A, '/app/y.ts': leafOf('Y'),
    })
    expect(into(graph, 'n_y')).toContain('n_a -> n_y must')
  })
})

/*
 * Review of e1ea525 (23 Nov): which classes a route names is read off the route objects
 * themselves, not off the route walk, so a route the walk drops (an unread loader into a file of
 * several components, a route on a named outlet) still keeps its file's outlet holders from being
 * elected the shell; a loader that returns a name resolves it where the loader is written.
 */
describe('a route the walk drops still keeps the outlet holders it may render from being the shell', () => {
  const A = `${IMPORTS}@Component({ selector: 'x-a', standalone: true, imports: [RouterLink, RouterOutlet], template: '<a routerLink="/y">y</a><router-outlet></router-outlet>' })\nexport class A {}\n@Component({ selector: 'x-b', standalone: true, template: '<p>b</p>' })\nexport class B {}`
  const files = (route: string) => ({
    '/app/app.routes.ts': `import { X } from './x'\nimport { Y } from './y'\nexport const routes = [ ${route}, { path: 'x', component: X }, { path: 'y', component: Y } ]`,
    '/app/a.ts': A, '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
  })
  const mustInto = (route: string) => into(graphOf(files(route)).graph, 'n_y').filter((e) => e.endsWith(' must'))
  it('an unread member into a file of several components gives no must', () => {
    expect(mustInto(`{ path: 'a', loadComponent: () => import('./a').then((m) => m.A ?? m.B) }`)).toEqual([])
  })
  it('a block-body loader into a file of several components gives no must', () => {
    expect(mustInto(`{ path: 'a', loadComponent: async () => { const m = await import('./a'); const c = m.A; return c } }`)).toEqual([])
  })
  it('a route on a named outlet gives its component no must on the primary screens', () => {
    expect(mustInto(`{ path: 'a', outlet: 'side', loadComponent: () => import('./a').then((m) => m.A) }`).filter((e) => e.startsWith('n_x '))).toEqual([])
  })
})

describe('a loader that returns a name resolves it in the file the loader is written in', () => {
  const mod = (path: string, comp: string) => `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { ${comp} } from './${comp.toLowerCase()}'\n@NgModule({ imports: [RouterModule.forChild([{ path: '${path}', component: ${comp} }])] })\nexport class M {}`
  it('mounts the module that file imports, not one of the same name the route array imports', () => {
    const { graph } = graphOf({
      '/app/main.ts': `import { provideRouter } from '@angular/router'\nimport { routes } from './app.routes'\nexport const p = [provideRouter(routes)]`,
      '/app/m.ts': mod('good', 'G'), '/app/other.ts': mod('bad', 'B'), '/app/g.ts': leafOf('G'), '/app/b.ts': leafOf('B'),
      '/app/r.ts': `import { M } from './m'\nexport const R = { path: 'v', loadChildren: () => M }`,
      '/app/app.routes.ts': `import { M } from './other'\nimport { R } from './r'\nimport { X } from './x'\nexport const routes = [ R, { path: 'x', component: X } ]\nexport const u = M`,
      '/app/x.ts': leafOf('X'),
    })
    const ids = graph.nodes.map((n) => n.id)
    expect(ids).toContain('n_v_good')
    expect(ids).not.toContain('n_v_bad')
  })
})

describe('without a bootstrapped root the reader reads, the shell is inferred and its links are may', () => {
  const files = (expr: string, main?: string) => ({
    '/app/app.routes.ts': `import { A } from './a'\nimport { B } from './b'\nimport { X } from './x'\nimport { Y } from './y'\nconst f = location.hash === ''\nexport const routes = [ { path: 'a', component: ${expr} }, { path: 'x', component: X }, { path: 'y', component: Y } ]`,
    '/app/a.ts': HOLDER('A'), '/app/b.ts': leafOf('B'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/h.ts': HOLDER('H'),
    ...(main ? { '/app/main.ts': main } : {}),
  })
  const mustInto = (expr: string, main?: string) => into(graphOf(files(expr, main)).graph, 'n_y').filter((e) => e.endsWith(' must'))
  it('(control) a bootstrapped root that holds the outlet keeps its link must on the screens', () => {
    expect(mustInto('B', MAIN('H', 'h'))).toContain('n_x -> n_y must')
  })
  it('an outlet holder no read root renders is counted as an indirect shell, and with the root it is not', () => {
    const indirect = (main?: string) => graphOf(files('B', main)).soundiness.filter((n) => n.kind === 'indirect-shell').length
    expect(indirect()).toBeGreaterThan(0)
    expect(indirect(MAIN('H', 'h'))).toBe(0)
  })
  for (const expr of ['f ? A : B', 'A as any', '[A][0]']) {
    it(`a route component written ${expr} leaves no outlet holder a firm shell`, () => {
      expect(mustInto(expr)).toEqual([])
    })
  }
})

describe('a component the bootstrapped root places firmly stays the shell whatever routes name it', () => {
  it('a route on a named outlet that also names it does not demote it', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `import { X } from './x'\nimport { Y } from './y'\nexport const routes = [ { path: 'a', outlet: 'side', loadComponent: () => import('./a').then((m) => m.A) }, { path: 'x', component: X }, { path: 'y', component: Y } ]`,
      '/app/root.ts': `${IMPORTS}import { A } from './a'\n@Component({ selector: 'x-root', standalone: true, imports: [A], template: '<x-a></x-a>' })\nexport class Root {}`,
      '/app/a.ts': HOLDER('A'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y')).toContain('n_x -> n_y must')
  })
  it('an unread loader into the root\'s own file does not demote the root', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `import { X } from './x'\nimport { Y } from './y'\nexport const routes = [ { path: 'nf', loadComponent: () => import('./app.component').then((m) => m.NF ?? m.NF) }, { path: 'x', component: X }, { path: 'y', component: Y } ]`,
      '/app/app.component.ts': HOLDER('AppComponent', `\n@Component({ selector: 'x-nf', standalone: true, template: '<p>nf</p>' })\nexport class NF {}`),
      '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/main.ts': MAIN('AppComponent', 'app.component'),
    })
    expect(into(graph, 'n_y')).toContain('n_x -> n_y must')
  })
})

describe('a root that renders the outlet only under a condition holds the screens below it at may', () => {
  const g = (tpl: string) => graphOf({
    '/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
    '/app/x.ts': LINK_Y('X'), '/app/y.ts': leafOf('Y'), '/app/root.ts': ROOT(tpl), '/app/main.ts': MAIN('Root', 'root'),
  }).graph
  it('(control) an outlet outside every condition keeps the screen\'s own link must', () => {
    expect(into(g('<router-outlet></router-outlet>'), 'n_y')).toContain('n_x -> n_y must')
  })
  it('an outlet under @if gives the screen\'s own link may', () => {
    expect(into(g('@if (c) { <router-outlet></router-outlet> }'), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

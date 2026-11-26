import { describe, it, expect } from 'vitest'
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

/*
 * Fable review of 636f889..08afe6f (23 Nov): a root that renders the outlet only under a condition
 * holds every screen below it at may; only a bootstrap the reader reads names a root, and roots
 * that rival sites name differently leave the root unknown; a loader read past its first `then`
 * is unread; a component the root places firmly is on every screen even where a route renders it
 * too; a route whose address a later route may answer, after a canMatch on its chain refuses it,
 * holds its sites at may.
 */
const NGM = `import { NgModule } from '@angular/core'\nimport { platformBrowserDynamic } from '@angular/platform-browser-dynamic'\n`
const LINK_Y = (name: string) => `${IMPORTS}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })\nexport class ${name} {}`
const ROOT = (tpl: string, name = 'Root', extra = '') => `${IMPORTS}${extra}@Component({ selector: 'x-${name.toLowerCase()}', standalone: true, imports: [RouterOutlet, RouterLink], template: '${tpl}' })\nexport class ${name} { c = location.hash === '' }`
const XY = `import { X } from './x'\nimport { Y } from './y'\n`
const XY_ROUTES = `{ path: 'x', component: X }, { path: 'y', component: Y }`

/*
 * Fable review of 08afe6f..01f1a96 (23 Nov): what a lazy loader yields is read as one of three
 * answers, a member, the module, or unread, and "no member named" needs proof; an unread subtree
 * still claims the module's tables so the root scan does not mint them; a member that names
 * neither a table nor a class is unread; a bootstrap site whose root the reader cannot follow is
 * an unread root, not an absent one.
 */
const MAIN_ROUTER = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nbootstrapApplication(Root, { providers: [provideRouter(routes)] })`
const lazyApp = (loader: string, feat: Record<string, string>) => graphOf({
  '/app/app.routes.ts': `${XY}const wrap = <T>(p: T): T => p\nconst pick = (m: any) => m.Y_ROUTES\nexport const routes = [ { path: 'f', loadChildren: ${loader} }, ${XY_ROUTES} ]`,
  '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/px.ts': leafOf('PX'), '/app/py.ts': leafOf('PY'),
  '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN_ROUTER, ...feat,
}).graph.nodes.map((n) => n.id)

describe('only a bootstrap the reader reads names a root, and rival roots leave it unknown', () => {
  const H = ROOT('<a routerLink="/y">y</a><router-outlet></router-outlet>', 'H')
  const files = (more: Record<string, string>) => ({
    '/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
    '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/h.ts': H, ...more,
  })
  const mustFromShell = (more: Record<string, string>) => into(graphOf(files(more)).graph, 'n_y').filter((e) => e.endsWith(' must'))
  it('(control) bootstrapApplication of the holder in main.ts and main.server.ts keeps it the firm shell', () => {
    expect(mustFromShell({ '/app/main.ts': MAIN('H', 'h'), '/app/main.server.ts': MAIN('H', 'h') })).toContain('n_x -> n_y must')
  })
  it('(control) an NgModule bootstrap list the module passes to bootstrapModule names the root', () => {
    expect(mustFromShell({ '/app/app.module.ts': `${NGM}import { H } from './h'\n@NgModule({ imports: [H], bootstrap: [H] })\nexport class AppModule {}\nplatformBrowserDynamic().bootstrapModule(AppModule)` })).toContain('n_x -> n_y must')
  })
  it('a bootstrap property of a plain object names no root', () => {
    expect(mustFromShell({ '/app/cfg.ts': `import { H } from './h'\nexport const cfg = { bootstrap: [H] }` })).toEqual([])
  })
  it('two bootstrap calls naming different classes leave the root unknown', () => {
    expect(mustFromShell({ '/app/other.ts': ROOT('<router-outlet></router-outlet>', 'Other'), '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { H } from './h'\nimport { Other } from './other'\nif (location.hash) bootstrapApplication(H)\nelse bootstrapApplication(Other)` })).toEqual([])
  })
  it('an NgModule bootstrap beside a bootstrapApplication of another class leaves the root unknown', () => {
    expect(mustFromShell({ '/app/other.ts': ROOT('<router-outlet></router-outlet>', 'Other'), '/app/main.ts': MAIN('Other', 'other'), '/app/old.module.ts': `${NGM}import { H } from './h'\n@NgModule({ imports: [H], bootstrap: [H] })\nexport class OldModule {}` })).toEqual([])
  })
})

describe('a loader read past its first then is unread', () => {
  const g = (loader: string) => graphOf({
    '/app/app.routes.ts': `${XY}import { B } from './b'\nexport const routes = [ { path: 'a', loadComponent: ${loader} }, ${XY_ROUTES} ]`,
    '/app/a.ts': LINK_Y('A'), '/app/b.ts': leafOf('B'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
  }).graph
  it('(control) one then with one callback reads the member', () => {
    expect(into(g(`() => import('./a').then((m) => m.A)`), 'n_y')).toContain('n_a -> n_y must')
  })
  for (const loader of [`() => import('./a').then((m) => m.A).then(() => B)`, `() => import('./a').then((m) => m.A).catch(() => B)`, `() => import('./a').then((m) => m.A, () => B)`]) {
    it(`${loader} gives no must`, () => {
      expect(into(g(loader), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
    })
  }
})

describe('a component the root places firmly is on every screen, even where a route renders it too', () => {
  it('its link is must from another screen', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}import { H } from './h'\nexport const routes = [ { path: 'h', component: H }, ${XY_ROUTES} ]`,
      '/app/h.ts': LINK_Y('H'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
      '/app/root.ts': ROOT('<x-h></x-h><router-outlet></router-outlet>', 'Root', `import { H } from './h'\n`).replace('imports: [RouterOutlet, RouterLink]', 'imports: [RouterOutlet, RouterLink, H]'),
      '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y')).toContain('n_x -> n_y must')
  })
})

describe('a route a later route at its address may answer, after a canMatch refuses it, holds its sites at may', () => {
  const g = (routes: string) => graphOf({
    '/app/app.routes.ts': `${XY}import { A } from './a'\nimport { B } from './b'\nconst isAdmin = () => location.hash === '#admin'\nexport const routes = [ ${routes}, ${XY_ROUTES} ]`,
    '/app/a.ts': leafOf('A'), '/app/b.ts': LINK_Y('B'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
  }).graph
  it('(control) with no later route at the address the canMatch route keeps must', () => {
    expect(into(g(`{ path: 'a', canMatch: [isAdmin], component: B }`), 'n_y')).toContain('n_a -> n_y must')
  })
  it('with a later route at the address its link is may', () => {
    expect(into(g(`{ path: 'a', canMatch: [isAdmin], component: B }, { path: 'a', component: A }`), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

/*
 * Review of 7c534ba (23 Nov): only bootstrap sites in files the application loads name its root (a
 * sibling application or a library demo that an alias brings in is not mounted); a canMatch rival
 * holds only the components below the level where the two routes part, and the earlier route's own
 * empty-path children are no rivals of it; `finally` keeps the loader's value; a route component
 * the root places under a condition is on every screen at may.
 */
describe('a bootstrap site counts wherever it is in the project (G45, which replaces the loaded-files rule of 7c534ba)', () => {
  it('a library demo module nothing imports is a rival site: no root is firm', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
      '/app/x.ts': LINK_Y('X'), '/app/y.ts': leafOf('Y'),
      '/app/root.ts': ROOT('<a routerLink="/x">x</a><router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
      '/libs/demo/app.module.ts': `${NGM}${IMPORTS}@Component({ selector: 'x-demo', standalone: true, template: '' })\nexport class Demo {}\n@NgModule({ imports: [Demo], bootstrap: [Demo] })\nexport class DemoModule {}`,
    })
    expect(into(graph, 'n_y').filter((e) => e.endsWith('must'))).toEqual([])
    expect(into(graph, 'n_x').filter((e) => e.endsWith('must'))).toEqual([])
  })
})

describe('a canMatch rival holds only what lies below the level where the two routes part', () => {
  const g = (routes: string) => graphOf({
    '/app/app.routes.ts': `${XY}import { A } from './a'\nimport { C } from './c'\nimport { D } from './d'\nconst can = () => location.hash === '#c'\nexport const routes = [ ${routes}, ${XY_ROUTES} ]`,
    '/app/a.ts': HOLDER('A'), '/app/c.ts': leafOf('C'), '/app/d.ts': leafOf('D'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
  }).graph
  it('the route\'s own empty-path children are no rivals of it', () => {
    expect(into(g(`{ path: 'a', component: A, children: [ { path: '', canMatch: [can], component: C }, { path: '', component: D } ] }`), 'n_y')).toContain('n_a -> n_y must')
  })
  it('a parent both rivals share keeps its sites must', () => {
    const es = into(g(`{ path: 'p', component: A, children: [ { path: 'a', canMatch: [can], component: C }, { path: 'a', component: D } ] }`), 'n_y')
    expect(es).toContain('n_scope_subtree__n_p -> n_y must')
    expect(es.filter((e) => e.startsWith('n_p_a '))).toEqual([])
  })
})

describe('finally keeps the value the loader returns', () => {
  it('a member read before a finally is read', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}export const routes = [ { path: 'a', loadComponent: () => import('./a').then((m) => m.A).finally(() => undefined) }, ${XY_ROUTES} ]`,
      '/app/a.ts': LINK_Y('A'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y')).toContain('n_a -> n_y must')
  })
})

describe('a route component the root places under a condition is on every screen at may', () => {
  it('its link reaches the destination from every screen at may', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}import { H } from './h'\nexport const routes = [ { path: 'h', component: H }, ${XY_ROUTES} ]`,
      '/app/h.ts': LINK_Y('H'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
      '/app/root.ts': ROOT('@if (c) { <x-h></x-h> }<router-outlet></router-outlet>', 'Root', `import { H } from './h'\n`).replace('imports: [RouterOutlet, RouterLink]', 'imports: [RouterOutlet, RouterLink, H]'),
      '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y')).toContain('n_scope_shell -> n_y may')
  })
})

/*
 * Review of 9d23570 and e883f24 (23 Nov): a class that is both a shared layout and the refusable
 * route's own leaf is judged at its deepest level; bootstrap sites that lie only outside the files
 * the application loads still name a root, as an ambiguous one; a `finally` passed as an argument
 * is no step of the loader's chain.
 */
describe('a class at two levels of a refusable route is judged at its deepest', () => {
  it('the leaf instance\'s relative link is may', () => {
    const L = `${IMPORTS}@Component({ selector: 'x-l', standalone: true, imports: [RouterLink, RouterOutlet], template: '<a routerLink="../z">z</a><router-outlet></router-outlet>' })\nexport class L {}`
    const { graph } = graphOf({
      '/app/app.routes.ts': `import { L } from './l'\nimport { B } from './b'\nimport { Z } from './z'\nconst g = () => location.hash === ''\nexport const routes = [ { path: 'p', component: L, children: [ { path: 'a', canMatch: [g], component: L }, { path: 'a', component: B }, { path: 'z', component: Z } ] } ]`,
      '/app/l.ts': L, '/app/b.ts': leafOf('B'), '/app/z.ts': leafOf('Z'),
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_p_z').filter((e) => e.startsWith('n_p_a ') && e.endsWith(' must'))).toEqual([])
  })
})

describe('bootstrap sites only outside the loaded files still name a root, as an ambiguous one', () => {
  it('a conditional root outlet in a main.ts above the project directory keeps the screens at may', () => {
    const p = new Project({ useInMemoryFileSystem: true })
    const files: Record<string, string> = {
      '/app/src/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
      '/app/src/app/x.ts': LINK_Y('X'), '/app/src/app/y.ts': leafOf('Y'),
      '/app/src/app/root.ts': ROOT('@if (c) { <router-outlet></router-outlet> }'),
      '/app/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './app/root'\nbootstrapApplication(Root)`,
    }
    for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
    const { graph } = extractGraph(p, '/app/src/app', { attribution: true })
    expect(into(graph, 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

describe('a finally passed as an argument is no step of the loader', () => {
  it('the member before it is unread', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}const wrap = (f: unknown) => f as never\nexport const routes = [ { path: 'a', loadComponent: () => wrap(import('./a').then((m) => m.A).finally) }, ${XY_ROUTES} ]`,
      '/app/a.ts': LINK_Y('A'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

/*
 * Review of 110cd7b (23 Nov): a loader's member is read only when the then is the loader's whole
 * result (its expression body or its block's return, through `await` and type assertions), never
 * through a call or an operator the reader does not follow; the root sites outside the loaded files
 * are taken only from an entry point that imports the application.
 */
describe('a loader whose then is wrapped is unread', () => {
  const g = (loader: string) => graphOf({
    '/app/app.routes.ts': `${XY}const wrap = <T>(p: T): T => p\nexport const routes = [ { path: 'a', loadComponent: ${loader} }, ${XY_ROUTES} ]`,
    '/app/a.ts': LINK_Y('A'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
  }).graph
  for (const loader of [`async () => await import('./a').then((m) => m.A)`, `() => { return import('./a').then((m) => m.A) }`, `() => import('./a').then((m) => m.A) as never`]) {
    it(`(control) ${loader} reads the member`, () => {
      expect(into(g(loader), 'n_y')).toContain('n_a -> n_y must')
    })
  }
  it('a call around the then gives no must', () => {
    expect(into(g(`() => wrap(import('./a').then((m) => m.A))`), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

describe('a root site outside the application directory counts as one inside it (G45)', () => {
  it('a library demo entry point beside the application\'s is a rival site: no root is firm', () => {
    const p = new Project({ useInMemoryFileSystem: true })
    const files: Record<string, string> = {
      '/app/src/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
      '/app/src/app/x.ts': LINK_Y('X'), '/app/src/app/y.ts': leafOf('Y'),
      '/app/src/app/root.ts': ROOT('<router-outlet></router-outlet>'),
      '/app/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './app/root'\nbootstrapApplication(Root)`,
      '/libs/demo/d.ts': `${IMPORTS}@Component({ selector: 'x-d', standalone: true, template: '<p>d</p>' })\nexport class DRoot {}`,
      '/libs/demo/main.ts': MAIN('DRoot', 'd'),
    }
    for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
    const { graph } = extractGraph(p, '/app/src/app', { attribution: true })
    expect(into(graph, 'n_y').filter((e) => e.endsWith('must'))).toEqual([])
  })
})

/*
 * Review of 03c9935 (23 Nov): an entry point above the project directory names the root through
 * any form that reaches a class the application loads (a dynamic import, a barrel); a loader that
 * names a member the reader cannot show it returns leaves a lazy subtree unread, never mounts the
 * module's own tables in its place.
 */
describe('an entry point above the project directory names the root however it reaches the class', () => {
  const g = (main: Record<string, string>) => {
    const p = new Project({ useInMemoryFileSystem: true })
    const files: Record<string, string> = {
      '/app/src/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
      '/app/src/app/x.ts': LINK_Y('X'), '/app/src/app/y.ts': leafOf('Y'),
      '/app/src/app/root.ts': ROOT('@if (c) { <router-outlet></router-outlet> }'), ...main,
    }
    for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
    return extractGraph(p, '/app/src/app', { attribution: true }).graph
  }
  it('through a dynamic import the conditional root outlet keeps the screens at may', () => {
    expect(into(g({ '/app/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport('./app/root').then((m) => bootstrapApplication(m.Root))` }), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
  it('through a barrel above the project directory it does too', () => {
    expect(into(g({ '/app/src/index.ts': `export * from './app/root'`, '/app/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './index'\nbootstrapApplication(Root)` }), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

describe('a loadChildren member the reader cannot show the loader returns leaves the subtree unread', () => {
  const FEAT = `${NGM}import { RouterModule, Routes } from '@angular/router'\nimport { P } from './p'\nimport { Q } from './q'\nconst T1: Routes = [ { path: 'p', component: P } ]\nexport const T2: Routes = [ { path: 'q', component: Q } ]\n@NgModule({ imports: [RouterModule.forChild(T1)] })\nexport class FeatModule {}`
  const ids = (loader: string) => graphOf({
    '/app/app.routes.ts': `${XY}const wrap = <T>(p: T): T => p\nexport const routes = [ { path: 'f', loadChildren: ${loader} }, ${XY_ROUTES} ]`,
    '/app/feat.ts': FEAT, '/app/p.ts': leafOf('P'), '/app/q.ts': leafOf('Q'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'),
    '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nbootstrapApplication(Root, { providers: [provideRouter(routes)] })`,
  }).graph.nodes.map((n) => n.id)
  it('(control) the member read exactly mounts the table it names', () => {
    expect(ids(`() => import('./feat').then((m) => m.T2)`)).toContain('n_f_q')
  })
  for (const loader of [`() => <any>import('./feat').then((m) => m.T2)`, `() => { const p = import('./feat').then((m) => m.T2); return p }`, `() => wrap(import('./feat').then((m) => m.T2))`]) {
    it(`${loader} mounts not the module's own table`, () => {
      expect(ids(loader)).not.toContain('n_f_p')
    })
  }
})

describe('an unread lazy subtree still claims the module\'s tables', () => {
  const feat = {
    '/app/feat.routes.ts': `import { Routes } from '@angular/router'\nimport { PX } from './px'\nexport const X_ROUTES: Routes = [ { path: 'px', component: PX } ]`,
    '/app/feat.module.ts': `${NGM}import { RouterModule } from '@angular/router'\nimport { X_ROUTES } from './feat.routes'\n@NgModule({ imports: [RouterModule.forChild(X_ROUTES)] })\nexport class FeatModule {}`,
  }
  it('(control) the module read exactly mounts its table under the prefix', () => {
    expect(lazyApp(`() => import('./feat.module').then((m) => m.FeatModule)`, feat)).toContain('n_f_px')
  })
  for (const loader of [`() => import('./feat.module').then((m) => m.FeatModule).catch(() => [])`, `() => wrap(import('./feat.module').then((m) => m.FeatModule))`]) {
    it(`${loader} mints the table nowhere`, () => {
      const ids = lazyApp(loader, feat)
      expect(ids).not.toContain('n_px')
      expect(ids).not.toContain('n_f_px')
    })
  }
})

describe('a loadChildren member is read from the then callback\'s whole result, and otherwise unread', () => {
  const feat = (y = `[ { path: 'py', component: PY } ]`) => ({
    '/app/feat.ts': `${NGM}import { RouterModule, Routes } from '@angular/router'\nimport { PX } from './px'\nimport { PY } from './py'\nconst make = (r: Routes): Routes => r\nconst X_ROUTES: Routes = [ { path: 'px', component: PX } ]\nexport const Y_ROUTES: Routes = ${y}\n@NgModule({ imports: [RouterModule.forChild(X_ROUTES)] })\nexport class FeatModule {}`,
  })
  for (const loader of [`() => import('./feat').then((m) => { return m.Y_ROUTES })`, `() => import('./feat').then(function (m) { return m.Y_ROUTES })`, `() => import('./feat').then((m) => m.Y_ROUTES as never)`, `() => import('./feat').then((m) => (m.Y_ROUTES))`]) {
    it(`${loader} mounts the table it names`, () => {
      const ids = lazyApp(loader, feat())
      expect(ids).toContain('n_f_py')
      expect(ids).not.toContain('n_f_px')
    })
  }
  for (const loader of [`async () => { const { Y_ROUTES } = await import('./feat'); return Y_ROUTES }`, `() => import('./feat').then((m) => m.Y_ROUTES ?? m.FeatModule)`, `() => import('./feat').then(pick)`]) {
    it(`${loader} does not mount the module's own table`, () => {
      expect(lazyApp(loader, feat())).not.toContain('n_f_px')
    })
  }
  it('a member that names neither a table nor a class does not mount the module\'s own table', () => {
    expect(lazyApp(`() => import('./feat').then((m) => m.Y_ROUTES)`, feat(`make([ { path: 'py', component: PY } ])`))).not.toContain('n_f_px')
  })
})

describe('a loadComponent read past a second then is unread', () => {
  it('gives no must', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}export const routes = [ { path: 'a', loadComponent: () => import('./a').then((m) => m.A).then((c: any) => c.B) }, ${XY_ROUTES} ]`,
      '/app/a.ts': `${LINK_Y('B')}\n@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })\nexport class A {}`,
      '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

describe('a bootstrap site whose root the reader cannot follow is an unread root', () => {
  const g = (main: string) => graphOf({
    '/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
    '/app/x.ts': LINK_Y('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('@if (c) { <router-outlet></router-outlet> }'), '/app/other.ts': ROOT('<router-outlet></router-outlet>', 'Other'), '/app/main.ts': main,
  }).graph
  const BA = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './root'\nimport { Other } from './other'\n`
  for (const main of [`${BA}const R = Root\nbootstrapApplication(R)`, `${BA}bootstrapApplication(location.hash ? Root : Other)`, `${NGM}import { Root } from './root'\nconst pick = () => [Root]\n@NgModule({ bootstrap: pick() })\nexport class AppModule {}`]) {
    it(`${main.split('\n').pop()} keeps the screens at may`, () => {
      expect(into(g(main), 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
    })
  }
})

describe('kill tests for the typed loader and bootstrap rules', () => {
  const app = (main: string, root = ROOT('<a routerLink="/x">x</a><router-outlet></router-outlet>')) => graphOf({
    '/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
    '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/root.ts': root, '/app/other.ts': ROOT('<router-outlet></router-outlet>', 'Other'), '/app/main.ts': main,
  }).graph
  const BA = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './root'\nimport { Other } from './other'\n`
  it('a fixed alias of the root class is followed: its firm shell link stays must', () => {
    expect(into(app(`${BA}const R = Root\nbootstrapApplication(R)`), 'n_x')).toContain('n_y -> n_x must')
  })
  it('a root read beside a site the reader cannot follow places nothing firmly', () => {
    expect(into(app(`${BA}bootstrapApplication(Root)\nif (location.hash) bootstrapApplication(location.search ? Root : Other)`), 'n_x').filter((e) => e.endsWith(' must'))).toEqual([])
  })
  it('a destructuring callback that returns something else is unread, not the module', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}export const routes = [ { path: 'a', loadComponent: () => import('./a').then(({ A }: any) => A.inner) }, ${XY_ROUTES} ]`,
      '/app/a.ts': `${IMPORTS}@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })\nexport class A {}\n@Component({ selector: 'x-d', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })\nexport default class D {}`,
      '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
    })
    expect(into(graph, 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

/*
 * Review of 97290ce (23 Nov): a named member is looked up by the name the module exports it under
 * (an alias, a re-export, `default`); an identifier loader names the export its import binds; a
 * quoted key in a destructured callback is its text; a module that holds several tables still
 * claims what its imports register, so the root scan does not mint it; an NgModule that bootstraps
 * in ngDoBootstrap is a site whose root is unread.
 */
describe('a named member is looked up by the name the module exports it under', () => {
  const XR = `import { Routes } from '@angular/router'\nimport { PX } from './px'\nexport const X_ROUTES: Routes = [ { path: 'px', component: PX } ]`
  for (const [label, loader, feat] of [
    ['an export alias', `() => import('./feat').then((m) => m.ROUTES)`, { '/app/feat.ts': `import { Routes } from '@angular/router'\nimport { PX } from './px'\nconst R: Routes = [ { path: 'px', component: PX } ]\nexport { R as ROUTES }` }],
    ['a re-export under another name', `() => import('./feat').then((m) => m.ROUTES)`, { '/app/x.routes.ts': XR, '/app/feat.ts': `export { X_ROUTES as ROUTES } from './x.routes'` }],
    ['the default export', `() => import('./feat').then((m) => m.default)`, { '/app/x.routes.ts': XR, '/app/feat.ts': `import { X_ROUTES } from './x.routes'\nexport default X_ROUTES` }],
  ] as const) {
    it(`mounts the table behind ${label}`, () => {
      expect(lazyApp(loader, feat)).toContain('n_f_px')
    })
  }
  const MOD = `${NGM}import { RouterModule, Routes } from '@angular/router'\nimport { PX } from './px'\nconst X_ROUTES: Routes = [ { path: 'px', component: PX } ]\n@NgModule({ imports: [RouterModule.forChild(X_ROUTES)] })\nexport class FeatModule {}`
  it('an identifier loader names the export its import binds, through an alias', () => {
    const ids = graphOf({
      '/app/app.routes.ts': `${XY}import { FeatModule as V } from './feat'\nexport const routes = [ { path: 'f', loadChildren: () => V }, ${XY_ROUTES} ]`,
      '/app/feat.ts': MOD, '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/px.ts': leafOf('PX'),
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN_ROUTER,
    }).graph.nodes.map((n) => n.id)
    expect(ids).toContain('n_f_px')
  })
})

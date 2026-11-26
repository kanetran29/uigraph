// Tests for batch B2 (routes and matching order): the first matching route in declaration order
// (R1, M1, M2, G4/G5/G6), route paths built from constants (R4), tables wrapped in a cast or
// exported by default (R5), a function-reference loader (R6), unregistered tables (R8) and the
// catch-alls a target prefix reaches (G16). Each test pins the exact [destination, modality] list.
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

/** The bootstrapped root a fixture's main.ts names, holding the primary outlet outside every condition, as an application's does. */
const APP_COMPONENT = `import { Component } from '@angular/core'\nimport { RouterOutlet } from '@angular/router'\n@Component({ selector: 'app-root', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class AppComponent {}\n`

/** An in-memory project of `files` under /app; a main.ts that bootstraps './app.component' gets that root when the fixture gives none. */
function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(`/app/${path}`, content)
  if (files['main.ts']?.includes(`from './app.component'`) && !('app.component.ts' in files)) p.createSourceFile('/app/app.component.ts', APP_COMPONENT)
  return p
}

const HDR = `import { Routes } from '@angular/router'\nimport { SrcComponent } from './src.component'\nimport { HomeComponent, AboutComponent, LoginComponent, SettingsComponent, UserComponent, HistoryComponent, NotFoundComponent } from './pages'\n`
const table = (rows: string[], pre = '', imp = '') => `${HDR}${imp}${pre}export const routes: Routes = [\n  ${rows.join(',\n  ')},\n]\n`
const SRC_ROW = `{ path: 'src', component: SrcComponent }`
const comp = (tpl: string, body = '') =>
  `import { Component, inject } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n@Component({ selector: 'x-src', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class SrcComponent { private router = inject(Router); go() { ${body} } }\n`
const links = (...to: string[]) => comp(to.map((t) => `<a routerLink="${t}">x</a>`).join(''))

/** Run the extractor over in-memory files; the edges from the screen at /src as sorted `[destination, modality]` pairs, the screens, and the note kinds. */
function run(files: Record<string, string>) {
  const { graph, soundiness } = extractGraph(inMemory(files), '/app')
  const label = new Map(graph.nodes.map((n) => [n.id, n.route ?? `unknown:${n.kind}`]))
  const edges = graph.edges.filter((e) => e.from === routeId('/src')).map((e) => [label.get(e.to), e.modality])
  return { screens: graph.nodes.map((n) => n.route).sort(), edges: edges.sort((a, b) => String(a[0]).localeCompare(String(b[0]))), notes: soundiness.map((s) => s.kind) }
}
const withLinks = (rows: string[], ...to: string[]) => run({ 'app.routes.ts': table([SRC_ROW, ...rows]), 'src.component.ts': links(...to) })
const withCall = (rows: string[], body: string, pre = '') => run({ 'app.routes.ts': table([SRC_ROW, ...rows]), 'src.component.ts': comp('<button (click)="go()">x</button>', body).replace('export class', `${pre}\nexport class`) })

describe('B2 matching order: the first route in declaration order answers (R1, M1, G4, G6)', { timeout: 60_000 }, () => {
  it('R1: a parameter sibling declared first answers a literal declared after it', () => {
    expect(withLinks([`{ path: 'u/:id', component: UserComponent }`, `{ path: 'u/new', component: AboutComponent }`], '/u/new').edges).toEqual([['/u/:id', 'must']])
  })

  it('R1: a root parameter route declared first answers a later literal', () => {
    expect(run({ 'app.routes.ts': table([SRC_ROW, `{ path: ':id', component: UserComponent }`, `{ path: 'about', component: AboutComponent }`]), 'src.component.ts': links('/about') }).edges).toEqual([['/:id', 'must']])
  })

  it('R1: lands through the empty-path redirect child of a parameter route declared first', () => {
    const rows = [`{ path: ':id', component: UserComponent, children: [{ path: '', redirectTo: 'general', pathMatch: 'full' }, { path: 'general', component: HistoryComponent }] }`, `{ path: 'edit', component: AboutComponent }`]
    expect(withLinks(rows, '/edit').edges).toEqual([['/:id/general', 'must']])
  })

  it('R1: a command answers the same way', () => {
    expect(withCall([`{ path: 'u/:id', component: UserComponent }`, `{ path: 'u/new', component: AboutComponent }`], `this.router.navigate(['/u/new'])`).edges).toEqual([['/u/:id', 'must']])
  })

  it('M1: a literal declared before its parameter sibling is not ambiguous', () => {
    expect(withLinks([`{ path: 'clients/new', component: AboutComponent }`, `{ path: 'clients/:id', component: UserComponent }`], '/clients/new').edges).toEqual([['/clients/new', 'must']])
  })

  it('M1/G6: a parameter route declared first answers the literal and the later route is no rival', () => {
    expect(withLinks([`{ path: 'clients/:id', component: UserComponent }`, `{ path: 'clients/new', component: AboutComponent }`], '/clients/new').edges).toEqual([['/clients/:id', 'must']])
  })

  it('M1/G6/G17: a canMatch on the route that answers holds the edge at may, and the later matching route is a may target', () => {
    const pre = `function auth() { return true }\n`
    const files = { 'app.routes.ts': table([SRC_ROW, `{ path: 'clients/new', canMatch: [auth], component: AboutComponent }`, `{ path: 'clients/:id', component: UserComponent }`], pre), 'src.component.ts': links('/clients/new') }
    expect(run(files).edges).toEqual([['/clients/:id', 'may'], ['/clients/new', 'may']])
  })

  it('G4: a hole target keeps the literal declared before the parameter and drops the shadowed one', () => {
    const calls = (rows: string[]) => withLinks(rows, '/u/{{id}}').edges
    expect(calls([`{ path: 'u/:id', component: UserComponent }`, `{ path: 'u/new', component: AboutComponent }`])).toEqual([['/u/:id', 'may']])
    expect(calls([`{ path: 'u/new', component: AboutComponent }`, `{ path: 'u/:id', component: UserComponent }`])).toEqual([['/u/:id', 'may'], ['/u/new', 'may']])
  })
})

describe('B2 M2: a screen an earlier parameter route answers is never displayed at its own address', () => {
  const hidden = (rows: string[]) => run({ 'app.routes.ts': table(rows), 'src.component.ts': links('/a/b') }).edges
  const ROWS = [SRC_ROW, `{ path: 'a/b', component: AboutComponent }`]
  it('holds the edge at may when a parameter route is declared before the source', () => {
    expect(hidden([`{ path: ':x', component: HomeComponent }`, ...ROWS])).toEqual([['/a/b', 'may']])
  })
  it('keeps must when the parameter route is declared after the source', () => {
    expect(hidden([...ROWS.slice(0, 1), `{ path: ':x', component: HomeComponent }`, ...ROWS.slice(1)])).toEqual([['/a/b', 'must']])
  })
  it('keeps must when the earlier parameter route has a different length', () => {
    expect(hidden([`{ path: ':x/:y/:z', component: HomeComponent }`, ...ROWS])).toEqual([['/a/b', 'must']])
  })
})

describe('B2 R4: route paths built from constants', () => {
  const ONE = (path: string, pre = '', imp = '', extra: Record<string, string> = {}) => ({ 'app.routes.ts': table([SRC_ROW, `{ path: ${path}, component: SettingsComponent }`], pre, imp), ...extra })
  const hasScreen = (files: Record<string, string>, route: string, to: string) => {
    const r = run({ ...files, 'src.component.ts': links(to) })
    return { screen: r.screens.includes(route), edges: r.edges }
  }
  it("reads a path joined with '+'", () => {
    expect(hasScreen(ONE(`'x/' + ABOUT`, `const ABOUT = 'about2'\n`), '/x/about2', '/x/about2')).toEqual({ screen: true, edges: [['/x/about2', 'must']] })
  })
  it('reads two constants joined with a slash', () => {
    expect(hasScreen(ONE(`A + '/' + B`, `const A = 'a'; const B = 'b'\n`), '/a/b', '/a/b')).toEqual({ screen: true, edges: [['/a/b', 'must']] })
  })
  it('reads a static readonly class field', () => {
    expect(hasScreen(ONE('Paths.A', `class Paths { static readonly A = 'aa' }\n`), '/aa', '/aa')).toEqual({ screen: true, edges: [['/aa', 'must']] })
  })
  it('reads a member of a namespace import', () => {
    const files = ONE('C.ROUTE_ABOUT', '', `import * as C from './consts'\n`, { 'consts.ts': `export const ROUTE_ABOUT = 'impns'\n` })
    expect(hasScreen(files, '/impns', '/impns')).toEqual({ screen: true, edges: [['/impns', 'must']] })
  })
  it('reads a static field that is not readonly, as a path is read as declared (H4)', () => {
    expect(hasScreen(ONE('Paths.A', `class Paths { static A = 'aa' }\n`), '/aa', '/aa').screen).toBe(true)
  })
  it('does not read a static field the program writes', () => {
    expect(hasScreen(ONE('Paths.A', `class Paths { static A = 'aa' }\nPaths.A = 'bb'\n`), '/aa', '/aa').screen).toBe(false)
  })
})

describe('B2 R5: a route table wrapped in a cast, satisfies, or exported by default', () => {
  const rows = `[ { path: 'src', component: SrcComponent }, { path: 'about', component: AboutComponent } ]`
  const hdr = `import { Routes } from '@angular/router'\nimport { SrcComponent } from './src.component'\nimport { AboutComponent } from './pages'\n`
  it.each([
    ['as Routes', `${hdr}export const routes = ${rows} as Routes\n`],
    ['satisfies Routes', `${hdr}export const routes = ${rows} satisfies Routes\n`],
  ])('reads a table written %s', (_n, text) => {
    expect(run({ 'app.routes.ts': text, 'src.component.ts': links('/about') })).toMatchObject({ screens: ['/about', '/src'], edges: [['/about', 'must']] })
  })
  it('reads a table exported by default and registered through provideRouter', () => {
    const files = {
      'app.routes.ts': `${hdr}export default ${rows}\n`,
      'main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { AppComponent } from './app.component'\nimport routes from './app.routes'\nbootstrapApplication(AppComponent, { providers: [provideRouter(routes)] })\n`,
      'src.component.ts': links('/about'),
    }
    expect(run(files)).toMatchObject({ screens: ['/about', '/src'], edges: [['/about', 'must']] })
  })
})

describe('B2 R5: a cast that is not the router type leaves an array unread', () => {
  const reg = (text: string, rows = `{ path: 'src', component: SrcComponent }`) => ({
    'app.routes.ts': `${HDR}export const routes: Routes = [${rows}]\n`,
    'menu.ts': text,
    'main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { AppComponent } from './app.component'\nimport { routes } from './app.routes'\nbootstrapApplication(AppComponent, { providers: [provideRouter(routes)] })\n`,
    'side.component.ts': `import { MENU } from './menu'\nexport class SideComponent { items = MENU }\n`,
    'src.component.ts': links('/about'),
  })
  const imp = `import { AboutComponent } from './pages'\n`
  it('does not mint an as const menu', () => {
    const r = run(reg(`${imp}export const MENU = [{ path: 'about', component: AboutComponent }] as const\n`))
    expect(r.edges).toEqual([])
    expect(r.screens).toEqual(['/src'])
    expect(r.notes).toContain('unresolved-target')
  })
  it('keeps the real parameter route when an as const menu would shadow it', () => {
    const r = run(reg(`${imp}export const MENU = [{ path: 'about', component: AboutComponent }] as const\n`, `{ path: 'src', component: SrcComponent }, { path: ':id', component: UserComponent }`))
    expect(r.edges).toEqual([['/:id', 'must']])
  })
  it('does not mint a menu cast to its own type', () => {
    const r = run(reg(`${imp}import { Type } from '@angular/core'\ninterface Menu { path: string; component: Type<unknown> }\nexport const MENU = [{ path: 'about', component: AboutComponent }] as Menu[]\n`))
    expect(r.edges).toEqual([])
  })
})

describe('B2 R6: a loadChildren given as a function reference', () => {
  it('mounts the routes it loads under the route that names it', () => {
    const files = {
      'app.routes.ts': table([SRC_ROW, `{ path: 'feat', loadChildren: loadFeat }`], `function loadFeat() { return import('./feat.routes').then((m) => m.FEAT) }\n`),
      'feat.routes.ts': `import { Routes } from '@angular/router'\nimport { AboutComponent } from './pages'\nexport const FEAT: Routes = [{ path: 'a', component: AboutComponent }]\n`,
      'src.component.ts': links('/a', '/feat/a'),
    }
    const r = run(files)
    expect(r.screens).toEqual(['/feat/a', '/src'])
    expect(r.edges).toEqual([['/feat/a', 'must']])
  })
  it('reads a function reference declared as a const arrow', () => {
    const files = {
      'app.routes.ts': table([SRC_ROW, `{ path: 'feat', loadChildren: loadFeat }`], `const loadFeat = () => import('./feat.routes').then((m) => m.FEAT)\n`),
      'feat.routes.ts': `import { Routes } from '@angular/router'\nimport { AboutComponent } from './pages'\nexport const FEAT: Routes = [{ path: 'a', component: AboutComponent }]\n`,
      'src.component.ts': links('/feat/a'),
    }
    expect(run(files).edges).toEqual([['/feat/a', 'must']])
  })
})

describe('B2 R8: a table nothing registers', () => {
  const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { AppComponent } from './app.component'\nimport { routes } from './app.routes'\nbootstrapApplication(AppComponent, { providers: [provideRouter(routes)] })\n`
  const spare = `export const SPARE: Routes = [ { path: 'spare', component: LoginComponent } ]\n`
  const app = table([SRC_ROW, `{ path: 'about', component: AboutComponent }`]) + spare
  it('mints no screen from a Routes array that no router call, loader or provider reaches', () => {
    const r = run({ 'app.routes.ts': app, 'main.ts': MAIN, 'src.component.ts': links('/spare') })
    expect(r.screens).toEqual(['/about', '/src'])
    expect(r.edges).toEqual([])
    expect(r.notes).toContain('unresolved-target')
  })
  it('mints a table that something outside a spec refers to', () => {
    const used = `import { SPARE } from './app.routes'\nimport { RouterModule } from '@angular/router'\nexport const MORE = RouterModule.forChild(SPARE)\n`
    expect(run({ 'app.routes.ts': app, 'main.ts': MAIN, 'more.ts': used, 'src.component.ts': links('/spare') }).screens).toEqual(['/about', '/spare', '/src'])
  })
  it('does not count a reference from a spec', () => {
    const spec = `import { SPARE } from './app.routes'\nexport const T = SPARE\n`
    expect(run({ 'app.routes.ts': app, 'main.ts': MAIN, 'app.spec.ts': spec, 'src.component.ts': links('/spare') }).screens).toEqual(['/about', '/src'])
  })
  it('keeps a table of a file another file re-exports, which a shell outside the project can register', () => {
    const barrel = `export * from './app.routes'\n`
    expect(run({ 'app.routes.ts': app, 'main.ts': MAIN, 'public-api.ts': barrel, 'src.component.ts': links('/spare') }).screens).toEqual(['/about', '/spare', '/src'])
  })
  it('takes every table when no file registers one', () => {
    expect(run({ 'app.routes.ts': app, 'src.component.ts': links('/spare') }).screens).toEqual(['/about', '/spare', '/src'])
  })
})

describe('B2 G16: a target prefix reaches the catch-alls some extension of it falls to', () => {
  const call = (rows: string[]) => withCall(rows, `this.router.navigateByUrl('/zzz/' + this.id)`)
  const pageRow = `{ path: 'about', component: AboutComponent }`
  it('reaches a route whose path holds a question mark from a command prefix, which the router matches as written (G16)', () => {
    const r = withCall([`{ path: 'p?tag/:id', component: UserComponent }`], `this.router.navigate(['/p?tag/' + this.id])`)
    expect(r.edges).toEqual([['/p?tag/:id', 'may']])
  })
  it('reaches a ** component route, at may, when no route extends the prefix', () => {
    expect(call([pageRow, `{ path: '**', component: NotFoundComponent }`]).edges).toEqual([['*', 'may']])
  })
  it('reaches a ** component route as well as the routes that extend the prefix', () => {
    const r = withCall([`{ path: 'zzz/:id', component: UserComponent }`, `{ path: '**', component: NotFoundComponent }`], `this.router.navigateByUrl('/zzz/' + this.id)`)
    expect(r.edges).toEqual([['*', 'may'], ['/zzz/:id', 'may']])
  })
  it('reaches where a ** redirect sends the extension', () => {
    expect(call([pageRow, `{ path: '**', redirectTo: '/about' }`]).edges).toEqual([['/about', 'may']])
  })
  it('does not reach a ** declared after a ** that answers every extension', () => {
    expect(call([pageRow, `{ path: '**', component: HomeComponent }`, `{ path: 'zzz', children: [{ path: '**', component: NotFoundComponent }] }`]).edges).toEqual([['*', 'may']])
  })
  it('does not reach a root ** that a ** declared before it under the prefix parent answers', () => {
    const r = call([pageRow, `{ path: 'zzz', children: [{ path: 'k', component: UserComponent }, { path: '**', component: HistoryComponent }] }`, `{ path: '**', component: NotFoundComponent }`])
    expect(r.edges).toEqual([['/zzz/*', 'may'], ['/zzz/k', 'may']])
  })
  it('does not reach a ** under a parent the prefix cannot extend', () => {
    const r = call([pageRow, `{ path: 'other', children: [{ path: '**', component: HistoryComponent }] }`, `{ path: '**', component: NotFoundComponent }`])
    expect(r.edges).toEqual([['*', 'may']])
  })
})

describe('B2 final gate: conditional loaders, redirects declared first, a parameter layout parent', { timeout: 60_000 }, () => {
  const asRoutes = (path: string) => `import { Routes } from '@angular/router'\nimport { AboutComponent } from './pages'\nexport default [{ path: '${path}', component: AboutComponent }] as Routes\n`
  const NOTES = ['incomplete-route-set']
  it('reads no subtree from a function-declaration loader that can import either of two files', () => {
    const app = table([SRC_ROW, `{ path: 'f', loadChildren: load }`], `function load() { return Math.random() > .5 ? import('./a') : import('./b') }\n`)
    const r = run({ 'app.routes.ts': app, 'a.ts': asRoutes('p'), 'b.ts': asRoutes('q'), 'src.component.ts': links('/f/p') })
    expect(r.edges).toEqual([])
    expect(r.screens).toEqual(['/src'])
    expect(r.notes).toEqual(expect.arrayContaining(NOTES))
  })
  it('reads no subtree from an inline arrow loader that can import either of two files', () => {
    const app = table([SRC_ROW, `{ path: 'f', loadChildren: () => Math.random() > .5 ? import('./a') : import('./b') }`])
    const r = run({ 'app.routes.ts': app, 'a.ts': asRoutes('p'), 'b.ts': asRoutes('q'), 'src.component.ts': links('/f/p') })
    expect(r.edges).toEqual([])
    expect(r.screens).toEqual(['/src'])
    expect(r.notes).toEqual(expect.arrayContaining(NOTES))
  })
  it('reads no subtree from a conditional arrow loader with named exports', () => {
    const named = (n: string, path: string) => `import { Routes } from '@angular/router'\nimport { AboutComponent } from './pages'\nexport const ${n}: Routes = [{ path: '${path}', component: AboutComponent }]\n`
    const app = table([SRC_ROW, `{ path: 'f', loadChildren: () => Math.random() > .5 ? import('./a').then((m) => m.A) : import('./b').then((m) => m.B) }`])
    const r = run({ 'app.routes.ts': app, 'a.ts': named('A', 'p'), 'b.ts': named('B', 'q'), 'src.component.ts': links('/f/p') })
    expect(r.edges).toEqual([])
    expect(r.screens).toEqual(['/src'])
    expect(r.notes).toEqual(expect.arrayContaining(NOTES))
  })

  it('R1: a parameter redirect declared before the screen that matches lands where it redirects', () => {
    expect(withLinks([`{ path: 'home', component: HomeComponent }`, `{ path: ':id', redirectTo: '/home' }`, `{ path: 'about', component: AboutComponent }`], '/about').edges).toEqual([['/home', 'must']])
  })
  // Angular 18.2 development builds count absolute redirects, never reset the count and throw
  // INFINITE_REDIRECT past 31 (router.mjs:3908-3913), so nothing is displayed: only production lands on the screen.
  it('holds at may a landing whose redirect sends the address back to itself (INFINITE_REDIRECT in development builds)', () => {
    expect(withLinks([`{ path: ':id', redirectTo: '/home' }`, `{ path: 'home', component: HomeComponent }`, `{ path: 'about', component: AboutComponent }`], '/about').edges).toEqual([['/home', 'may']])
    expect(withLinks([`{ path: ':id', redirectTo: '/home' }`, `{ path: 'home', component: HomeComponent }`], '/home').edges).toEqual([['/home', 'may']])
    expect(withLinks([`{ path: 'x/:id', redirectTo: '/x/b' }`, `{ path: 'x/b', component: HomeComponent }`, `{ path: 'x/new', component: AboutComponent }`], '/x/new').edges).toEqual([['/x/b', 'may']])
  })
  it('R1: a nested parameter redirect declared before the literal lands where it redirects', () => {
    expect(withLinks([`{ path: 'x/:id', redirectTo: '/b' }`, `{ path: 'x/new', component: AboutComponent }`, `{ path: 'b', component: HomeComponent }`], '/x/new').edges).toEqual([['/b', 'must']])
  })
  it('R1: a command lands where the redirect declared first sends it', () => {
    expect(withCall([`{ path: 'x/:id', redirectTo: '/b' }`, `{ path: 'x/new', component: AboutComponent }`, `{ path: 'b', component: HomeComponent }`], `this.router.navigate(['/x/new'])`).edges).toEqual([['/b', 'must']])
  })
  it('R1: a parameter redirect declared after the screen leaves the screen answering', () => {
    expect(withLinks([`{ path: 'home', component: HomeComponent }`, `{ path: 'about', component: AboutComponent }`, `{ path: ':id', redirectTo: '/home' }`], '/about').edges).toEqual([['/about', 'must']])
  })

  const layoutRows = [`{ path: ':id', component: UserComponent, children: [{ path: 'general', component: HistoryComponent }] }`, `{ path: 'new', component: AboutComponent }`]
  it('a parameter parent with children and no empty-path child answers an address no child matches (NoLeftoversInUrl)', () => {
    expect(withLinks(layoutRows, '/new').edges).toEqual([['/:id', 'must']])
  })
  it('a command reaches the same parameter parent', () => {
    expect(withCall(layoutRows, `this.router.navigate(['/new'])`).edges).toEqual([['/:id', 'must']])
  })
})

describe('B2 final gate round 2: loaders, cross-directory loaders, canMatch and order', { timeout: 60_000 }, () => {
  const A_ROUTES = `import { Routes } from '@angular/router'\nimport { AboutComponent } from './pages'\nexport const A: Routes = [{ path: 'q', component: AboutComponent }]\n`
  const ld = (fn: string, inline = 'load', to = '/f/q') =>
    run({ 'app.routes.ts': table([SRC_ROW, `{ path: 'f', loadChildren: ${inline} }`], `declare const flag: boolean\nconst nm = './a' + String(Math.random())\n${fn}\n`), 'a.routes.ts': A_ROUTES, 'src.component.ts': links(to) })
  const unread = { edges: [], screens: ['/src'] }
  const pin = (r: ReturnType<typeof run>) => ({ edges: r.edges, screens: r.screens })
  it('reads a loader that finishes only through its one import, also awaited', () => {
    expect(ld(`function load() { return import('./a.routes').then((m) => m.A) }`).edges).toEqual([['/f/q', 'must']])
    expect(ld(`const load = async () => { const m = await import('./a.routes'); return m.A }`).edges).toEqual([['/f/q', 'must']])
  })
  it.each([
    ['a conditional with a dynamic arm', `function load() { return flag ? import('./a.routes').then((m) => m.A) : import(nm + '.routes').then((m) => m.A) }`, 'load'],
    ['a conditional with an empty arm', `function load() { return flag ? import('./a.routes').then((m) => m.A) : Promise.resolve([] as Routes) }`, 'load'],
    ['an early return', `function load() { if (!flag) { return Promise.resolve([] as Routes) } return import('./a.routes').then((m) => m.A) }`, 'load'],
    ['a const arrow conditional', `const load = () => (flag ? import('./a.routes').then((m) => m.A) : Promise.resolve([] as Routes))`, 'load'],
    ['an inline arrow conditional', '', `() => (flag ? import('./a.routes').then((m) => m.A) : Promise.resolve([] as Routes))`],
  ])('reads no file from a loader that can finish without its import: %s', (_n, fn, inline) => {
    const r = ld(fn, inline)
    expect(pin(r)).toEqual(unread)
    expect(r.notes).toContain('incomplete-route-set')
  })

  const LOADER = `export function load() { return import('./a.routes').then((m) => m.A) }\n`
  const xdir = (extra: Record<string, string> = {}, to = '/f/q') =>
    run({ 'app.routes.ts': table([SRC_ROW, `{ path: 'f', loadChildren: load }`], '', `import { load } from './sub/loaders'\n`), 'sub/loaders.ts': LOADER, 'sub/a.routes.ts': A_ROUTES.replace("'./pages'", "'../pages'"), 'src.component.ts': links(to), ...extra })
  it('resolves the import of a loader given by name against the file that holds it', () => {
    const r = xdir()
    expect(r.screens).toEqual(['/f/q', '/src'])
    expect(r.edges).toEqual([['/f/q', 'must']])
  })
  it('does not take a same-named file next to the route table for a loader in another directory', () => {
    const decoy = { 'a.routes.ts': `import { Routes } from '@angular/router'\nimport { AboutComponent } from './pages'\nexport const A: Routes = [{ path: 'decoy', component: AboutComponent }]\n` }
    const r = run({ 'app.routes.ts': table([SRC_ROW, `{ path: 'f', loadChildren: load }`], '', `import { load } from './sub/loaders'\n`), 'sub/loaders.ts': LOADER, 'sub/a.routes.ts': A_ROUTES.replace("'./pages'", "'../pages'"), ...decoy, 'src.component.ts': links('/f/q', '/f/decoy') })
    expect(r.screens).not.toContain('/f/decoy')
    expect(r.edges).toEqual([['/f/q', 'must']])
    expect(r.notes).toContain('unresolved-target')
  })

  const CM = `canMatch: [() => Math.random() > .5]`
  const wild = (rows: string[]) => withCall(rows, `this.router.navigateByUrl('/k/' + this.id)`)
  const nf = `{ path: 'nf', component: HomeComponent }`
  const root = `{ path: '**', component: NotFoundComponent }`
  it('G16: a ** redirect with canMatch does not cover a later **', () => {
    expect(wild([`{ path: '**', redirectTo: '/nf', ${CM} }`, nf, root]).edges).toEqual([['*', 'may'], ['/nf', 'may']])
  })
  it('G16: a ** under a parent with canMatch does not cover a later **', () => {
    expect(wild([`{ path: 'k', ${CM}, children: [{ path: '**', component: UserComponent }] }`, root]).edges).toEqual([['*', 'may'], ['/k/*', 'may']])
    expect(wild([`{ path: 'k', children: [{ path: '**', component: UserComponent }] }`, root]).edges).toEqual([['/k/*', 'may']])
  })
  it('G16: a prefix redirect with canMatch does not cover a later **', () => {
    expect(wild([`{ path: 'k', redirectTo: '/nf', ${CM} }`, nf, root]).edges).toEqual([['*', 'may'], ['/nf', 'may'], ['unknown:unknown', 'unknown']])
  })

  // Finding H (G16): a route every extension of the prefix hands to an earlier route is shadowed and gets no edge.
  it('G16: a prefix target does not reach a literal route shadowed by an earlier parameter route', () => {
    const r = withCall([`{ path: 'p/:id', component: UserComponent }`, `{ path: 'p/fixed', component: AboutComponent }`], `this.router.navigateByUrl('/p/' + this.id)`)
    expect(r.edges).toEqual([['/p/:id', 'may']])
  })
  // Review G17: the fall-through must not reselect the route its own canMatch rejected.
  it('G16: a prefix target does not reach a route a ** declared before it answers first (review)', () => {
    const r = withCall([`{ path: '**', component: UserComponent }`, `{ path: 'p/x', component: AboutComponent }`], `this.router.navigateByUrl('/p/' + this.id)`)
    expect(r.edges.map(([d]) => d)).not.toContain('/p/x')
  })
  // Sweep 221: the witness for a route keeps the literal the prefix fixes where the route has a parameter.
  it('G16: a prefix fixes its literal in the witness, so a parameter route a literal route shadows is dropped', () => {
    const r = withCall([`{ path: 'a/y', component: AboutComponent }`, `{ path: ':k/y', component: UserComponent }`], `this.router.navigateByUrl('/a/' + this.id)`)
    expect(r.edges).toEqual([['/a/y', 'may']])
  })
  // Sweep 222: a route that answers only after an earlier canMatch rejects is still reached by a prefix.
  it('G16/G17: a prefix reaches a route that answers only after an earlier canMatch rejects', () => {
    const r = withCall([`{ path: 'p/:id', ${CM}, component: UserComponent }`, `{ path: 'p/fixed', component: AboutComponent }`], `this.router.navigateByUrl('/p/' + this.id)`)
    expect(r.edges).toEqual([['/p/:id', 'may'], ['/p/fixed', 'may']])
  })
  it('G17: a hole target reaches a literal route that answers only after an earlier canMatch rejects', () => {
    expect(withLinks([`{ path: 'p/:id', ${CM}, component: UserComponent }`, `{ path: 'p/fixed', component: AboutComponent }`], '/p/{{id}}').edges).toEqual([['/p/:id', 'may'], ['/p/fixed', 'may']])
  })
  it('G17: a rejecting canMatch route falls through to a ** route, not back to itself', () => {
    expect(withLinks([`{ path: 'x', ${CM}, component: AboutComponent }`, `{ path: '**', component: UserComponent }`], '/x').edges).toEqual([['*', 'may'], ['/x', 'may']])
  })
  it('M1: a later route with canMatch is never tried once the literal answers', () => {
    expect(withLinks([`{ path: 'new', component: AboutComponent }`, `{ path: ':id', ${CM}, component: UserComponent }`], '/new').edges).toEqual([['/new', 'must']])
  })
  it('M1: a canMatch on a route declared after the parameter route that answers does not hold the edge', () => {
    expect(withLinks([`{ path: ':id', component: UserComponent }`, `{ path: 'new', ${CM}, component: AboutComponent }`], '/new').edges).toEqual([['/:id', 'must']])
  })
  // Finding G (G17): when the guard rejects, the router goes on to the next matching route, so it is a may target too.
  it('M1/G17: a canMatch on the route that answers holds the edge at may, and the route after it is a may target', () => {
    expect(withLinks([`{ path: 'new', ${CM}, component: AboutComponent }`, `{ path: ':id', component: UserComponent }`], '/new').edges).toEqual([['/:id', 'may'], ['/new', 'may']])
  })

  it('R1/G5: a ** declared before the literal in the same table answers it', () => {
    expect(withLinks([`{ path: '**', component: LoginComponent }`, `{ path: 'about', component: AboutComponent }`], '/about').edges).toEqual([['*', 'may']])
  })
  it('R1/G5: a ** inside an empty-path lazy table declared before the literal answers it', () => {
    const wildTable = `import { Routes } from '@angular/router'\nimport { LoginComponent } from './pages'\nexport default [{ path: '**', component: LoginComponent }] as Routes\n`
    const r = run({ 'app.routes.ts': table([SRC_ROW, `{ path: '', loadChildren: () => import('./wild.routes') }`, `{ path: 'about', component: AboutComponent }`]), 'wild.routes.ts': wildTable, 'src.component.ts': links('/about') })
    expect(r.edges).toEqual([['*', 'may']])
  })
  it('R1/G5: a ** declared last leaves the literal answering', () => {
    expect(withLinks([`{ path: 'about', component: AboutComponent }`, `{ path: '**', component: LoginComponent }`], '/about').edges).toEqual([['/about', 'must']])
  })
})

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

/*
 * Review of 97290ce (23 Nov): a named member is looked up by the name the module exports it under
 * (an alias, a re-export, `default`); an identifier loader names the export its import binds; a
 * quoted key in a destructured callback is its text; a module that holds several tables still
 * claims what its imports register, so the root scan does not mint it; an NgModule that bootstraps
 * in ngDoBootstrap is a site whose root is unread.
 */
describe('a named member is looked up by the name the module exports it under', () => {
  const XR = `import { Routes } from '@angular/router'\nimport { PX } from './px'\nexport const X_ROUTES: Routes = [ { path: 'px', component: PX } ]`
  const MOD = `${NGM}import { RouterModule, Routes } from '@angular/router'\nimport { PX } from './px'\nconst X_ROUTES: Routes = [ { path: 'px', component: PX } ]\n@NgModule({ imports: [RouterModule.forChild(X_ROUTES)] })\nexport class FeatModule {}`
  it('a quoted key in a destructured callback is its text', () => {
    expect(lazyApp(`() => import('./feat').then(({ 'FeatModule': M }) => M)`, { '/app/feat.ts': MOD })).toContain('n_f_px')
  })
})

describe('a module that holds several tables still claims what its imports register', () => {
  it('the routing module\'s table is minted at no root address', () => {
    const ids = lazyApp(`() => import('./feat.module').then((m) => m.FeatModule)`, {
      '/app/feat-routing.module.ts': `${NGM}import { RouterModule } from '@angular/router'\nimport { PX } from './px'\n@NgModule({ imports: [RouterModule.forChild([ { path: 'px', component: PX } ])] })\nexport class FeatRoutingModule {}`,
      '/app/feat.module.ts': `${NGM}import { Routes } from '@angular/router'\nimport { PY } from './py'\nimport { FeatRoutingModule } from './feat-routing.module'\nconst A: Routes = [ { path: 'a1', component: PY } ]\nconst B: Routes = [ { path: 'b1', component: PY } ]\n@NgModule({ imports: [FeatRoutingModule] })\nexport class FeatModule { a = A; b = B }`,
    })
    expect(ids).not.toContain('n_px')
  })
})

describe('an NgModule that bootstraps in ngDoBootstrap is a site whose root is unread', () => {
  it('keeps the screens at may', () => {
    const { graph } = graphOf({
      '/app/app.routes.ts': `${XY}export const routes = [ ${XY_ROUTES} ]`,
      '/app/x.ts': LINK_Y('X'), '/app/y.ts': leafOf('Y'), '/app/root.ts': ROOT('@if (c) { <router-outlet></router-outlet> }'),
      '/app/app.module.ts': `${NGM}import { Root } from './root'\n@NgModule({ imports: [Root], bootstrap: [] })\nexport class AppModule { ngDoBootstrap(app: any) { app.bootstrap(Root) } }\nplatformBrowserDynamic().bootstrapModule(AppModule)`,
    })
    expect(into(graph, 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
})

/*
 * Review of cd5fa92 (23 Nov): an import is matched by the name it binds locally, never by the name
 * it imports; a lazy module of several tables claims every table its imports hand to forChild,
 * wherever that table is written, so the root scan does not mint it.
 */
describe('an import is matched by its local name only', () => {
  it('a loader naming a local alias reaches the file that alias imports', () => {
    const mod = (path: string, comp: string, name: string) => `${NGM}import { RouterModule, Routes } from '@angular/router'\nimport { ${comp} } from './${comp.toLowerCase()}'\nconst T: Routes = [ { path: '${path}', component: ${comp} } ]\n@NgModule({ imports: [RouterModule.forChild(T)] })\nexport class ${name} {}`
    const ids = graphOf({
      '/app/app.routes.ts': `${XY}import { FeatModule as Other } from './a'\nimport { BModule as FeatModule } from './b'\nexport const routes = [ { path: 'f', loadChildren: () => FeatModule }, { path: 'o', loadChildren: () => Other }, ${XY_ROUTES} ]`,
      '/app/a.ts': mod('pa', 'PX', 'FeatModule'), '/app/b.ts': mod('pb', 'PY', 'BModule'),
      '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'), '/app/px.ts': leafOf('PX'), '/app/py.ts': leafOf('PY'),
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN_ROUTER,
    }).graph.nodes.map((n) => n.id)
    expect(ids).toContain('n_f_pb')
    expect(ids).not.toContain('n_f_pa')
  })
})

describe('a lazy module of several tables claims every table its imports hand to forChild', () => {
  const ROUTING = `${NGM}import { RouterModule } from '@angular/router'\nimport { FEAT_ROUTES } from './feat.routes'\n@NgModule({ imports: [RouterModule.forChild(FEAT_ROUTES)] })\nexport class FeatRoutingModule {}`
  const TABLE = `import { Routes } from '@angular/router'\nimport { PX } from './px'\nexport const FEAT_ROUTES: Routes = [ { path: 'px', component: PX } ]`
  const LAZY = (more = '') => `${NGM}import { Routes } from '@angular/router'\nimport { PY } from './py'\nimport { FeatRoutingModule } from './feat-routing.module'\n${more}const A: Routes = [ { path: 'a1', component: PY } ]\nconst B: Routes = [ { path: 'b1', component: PY } ]\n@NgModule({ imports: [FeatRoutingModule] })\nexport class FeatModule { a = A; b = B }`
  it('a table written in a third file', () => {
    expect(lazyApp(`() => import('./feat.module').then((m) => m.FeatModule)`, { '/app/feat.routes.ts': TABLE, '/app/feat-routing.module.ts': ROUTING, '/app/feat.module.ts': LAZY() })).not.toContain('n_px')
  })
  it('beside another module that holds a typed table', () => {
    const SHARED = `import { Routes } from '@angular/router'\nimport { PY } from './py'\nexport const SH: Routes = [ { path: 'sh', component: PY } ]`
    expect(lazyApp(`() => import('./feat.module').then((m) => m.FeatModule)`, { '/app/feat.routes.ts': TABLE, '/app/feat-routing.module.ts': ROUTING, '/app/shared.ts': SHARED, '/app/feat.module.ts': LAZY(`import { SH } from './shared'\nexport const used = SH\n`) })).not.toContain('n_px')
  })
})

/*
 * Review of 4f1d5f2 (23 Nov): a routing module some file outside the lazy chain imports as well
 * (an eagerly imported module) may be mounted there, so the lazy module does not claim it, and the
 * root scan still mints its table where the eager import mounts it.
 */
describe('a routing module another file imports as well is not claimed by the lazy module', () => {
  it('a link to its address does not fall through to a root parameter route as must', () => {
    const { graph } = graphOf({
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { importProvidersFrom } from '@angular/core'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nimport { EagerModule } from './eager.module'\nbootstrapApplication(Root, { providers: [importProvidersFrom(EagerModule), provideRouter(routes)] })`,
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'),
      '/app/app.routes.ts': `import { Routes } from '@angular/router'\nimport { X } from './x'\nimport { Y } from './y'\nexport const routes: Routes = [ { path: 'x', component: X }, { path: 'f', loadChildren: () => import('./feat.module').then((m) => m.FeatModule) }, { path: ':id', component: Y } ]`,
      '/app/x.ts': `${IMPORTS}@Component({ selector: 'x-x', standalone: true, imports: [RouterLink], template: '<a routerLink="/px">px</a>' })\nexport class X {}`,
      '/app/y.ts': leafOf('Y'), '/app/px.ts': leafOf('PX'), '/app/py.ts': leafOf('PY'),
      '/app/eager.module.ts': `${NGM}import { FeatRoutingModule } from './feat-routing.module'\n@NgModule({ imports: [FeatRoutingModule] })\nexport class EagerModule {}`,
      '/app/feat-routing.module.ts': `${NGM}import { RouterModule } from '@angular/router'\nimport { FEAT_ROUTES } from './feat.routes'\n@NgModule({ imports: [RouterModule.forChild(FEAT_ROUTES)] })\nexport class FeatRoutingModule {}`,
      '/app/feat.routes.ts': `import { Routes } from '@angular/router'\nimport { PX } from './px'\nexport const FEAT_ROUTES: Routes = [ { path: 'px', component: PX } ]`,
      '/app/feat.module.ts': `${NGM}import { Routes } from '@angular/router'\nimport { PY } from './py'\nimport { FeatRoutingModule } from './feat-routing.module'\nconst A: Routes = [ { path: 'a1', component: PY } ]\nconst B: Routes = [ { path: 'b1', component: PY } ]\n@NgModule({ imports: [FeatRoutingModule] })\nexport class FeatModule { a = A; b = B }`,
    })
    expect(graph.edges.filter((e) => e.from === 'n_x' && e.to === 'n_id' && e.modality === 'must')).toEqual([])
  })
})

/*
 * G28 (23 Nov): an interpolation whose value the reader shows is one of a few constants (a name
 * bound once to a conditional of string literals) is substituted by each, every alternative a
 * target at may; a name bound once to one string literal is that constant. A value the reader
 * cannot fix stays a hole, which matches any one segment.
 */
describe('an interpolation that is one of a few constants is substituted by each', () => {
  const routes = `import { A } from './a'\nimport { C } from './c'\nimport { G } from './g'\nimport { O } from './o'\nexport const routes = [ { path: 'a', component: A }, { path: 'clients/:id/loans', component: C }, { path: 'groups/:id/loans', component: G }, { path: 'organization/:x/:y', component: O } ]`
  const A = (body: string) => `${IMPORTS}@Component({ selector: 'x-a', standalone: true, template: '<button (click)="go()">go</button>' })\nexport class A { constructor(private router: Router) {} go(account: any) { ${body} } }`
  const g = (body: string) => graphOf({ '/app/app.routes.ts': routes, '/app/a.ts': A(body), '/app/c.ts': leafOf('C'), '/app/g.ts': leafOf('G'), '/app/o.ts': leafOf('O'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root') }).graph
  const from = (body: string) => g(body).edges.filter((e) => e.from === 'n_a').map((e) => `${e.to} ${e.modality}`).sort()
  it('(control) a value the reader cannot fix is a hole and matches any segment', () => {
    expect(from('this.router.navigate([`/${account.kind}/${account.id}/loans`])')).toContain('n_organization_x_y may')
  })
  it('a conditional of two constants reaches only the routes those constants name, at may', () => {
    expect(from(`const t = account.clientId ? 'clients' : 'groups'\n    this.router.navigate([\`/\${t}/\${account.id}/loans\`])`)).toEqual(['n_clients_id_loans may', 'n_groups_id_loans may'])
  })
  it('a name bound once to one constant is that constant', () => {
    expect(from(`const t = 'clients'\n    this.router.navigate([\`/\${t}/\${account.id}/loans\`])`).map((e) => e.split(' ')[0])).toEqual(['n_clients_id_loans'])
  })
  it('each constant of a conditional is a reading at may, even with no hole left', () => {
    expect(from(`const t = account.clientId ? 'clients' : 'groups'\n    this.router.navigate([\`/\${t}/1/loans\`])`)).toEqual(['n_clients_id_loans may', 'n_groups_id_loans may'])
  })
  it('a conditional with an arm the reader cannot fix is a hole', () => {
    expect(from(`const t = account.clientId ? 'clients' : account.kind\n    this.router.navigate([\`/\${t}/\${account.id}/loans\`])`)).toContain('n_organization_x_y may')
  })
  it('a name written again is no constant', () => {
    expect(from(`let t = 'clients'\n    if (account.g) t = 'groups'\n    this.router.navigate([\`/\${t}/\${account.id}/loans\`])`)).toContain('n_organization_x_y may')
  })
})

/* Review of G28 (23 Nov): a whole command that is one of a few constants is substituted like an interpolation; one name is one value in every place it is used; a value with a brace is no constant the command text can hold. */
describe('G28 review: whole commands, repeated names, braces', () => {
  const routes = `import { A } from './a'\nimport { Q } from './q'\nimport { X } from './x'\nimport { O } from './o'\nexport const routes = [ { path: 'a', component: A }, { path: 'p/q', component: Q }, { path: 'p/:x', component: X }, { path: 'clients/clients', component: Q }, { path: 'clients/groups', component: X }, { path: 'groups/groups', component: Q }, { path: 'organization/:x/:y', component: O } ]`
  const A = (body: string) => `${IMPORTS}@Component({ selector: 'x-a', standalone: true, template: '<button (click)="go()">go</button>' })\nexport class A { constructor(private router: Router) {} go(account: any) { ${body} } }`
  const from = (body: string) => graphOf({ '/app/app.routes.ts': routes, '/app/a.ts': A(body), '/app/q.ts': leafOf('Q'), '/app/x.ts': leafOf('X'), '/app/o.ts': leafOf('O'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root') }).graph.edges.filter((e) => e.from === 'n_a').map((e) => e.to).sort()
  it('a whole command bound once to a constant is that constant', () => {
    expect(from(`const t = 'q'\n    this.router.navigate(['/p', t])`)).toEqual(['n_p_q'])
  })
  it('a whole command that is a conditional of constants reaches only those', () => {
    expect(from(`this.router.navigate([account.c ? '/clients/clients' : '/groups/groups'])`)).toEqual(['n_clients_clients', 'n_groups_groups'])
  })
  it('one name is one value in every place it is used', () => {
    expect(from(`const t = account.c ? 'clients' : 'groups'\n    this.router.navigate([\`/\${t}/\${t}\`])`)).toEqual(['n_clients_clients', 'n_groups_groups'])
  })
  it('a constant holding a brace is no constant, so the interpolation stays a hole and the target is no dynamic one', () => {
    const to = from(`const t = account.c ? 'a{b' : 'groups'\n    this.router.navigate([\`/\${t}/x/\${account.k}\`])`)
    expect(to).toContain('n_organization_x_y')
    expect(to.filter((t) => t.startsWith('u_'))).toEqual([])
  })
})

/*
 * G29 (23 Nov): a URL that starts with the router's current address, or a leading slice of it,
 * holds several segments, not one: its rest is resolved against every prefix of the firing
 * screen's address, each target at may. As one segment it reached unrelated routes and missed the
 * real one.
 */
describe('a URL that starts with the current address is resolved against its prefixes', () => {
  const routes = `import { V } from './v'\nimport { S } from './s'\nimport { L } from './l'\nimport { O } from './o'\nexport const routes = [ { path: 'clients/:clientId/savings/:sid/transactions/:tid', component: V }, { path: 'clients/:clientId/savings/:sid/actions/:name', component: S }, { path: 'loans/:loanId/actions', component: L }, { path: 'other/:x/actions/:y', component: O } ]`
  const V = (body: string) => `${IMPORTS}@Component({ selector: 'x-v', standalone: true, template: '<button (click)="go(n)">go</button>' })\nexport class V { n = 'a'; constructor(private router: Router) {} go(name: string) { ${body} } }`
  const from = (body: string) => graphOf({ '/app/app.routes.ts': routes, '/app/v.ts': V(body), '/app/s.ts': leafOf('S'), '/app/l.ts': leafOf('L'), '/app/o.ts': leafOf('O'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root') }).graph.edges.filter((e) => e.from === 'n_clients_clientId_savings_sid_transactions_tid').map((e) => `${e.to} ${e.modality}`).sort()
  const BODY = `const i = this.router.url.indexOf('/transactions')\n    const accountUrl = i > -1 ? this.router.url.slice(0, i) : this.router.url\n    this.router.navigateByUrl(\`\${accountUrl}/actions/\${name}\`)`
  it('a slice that may end inside a segment is no prefix the reader can enumerate, so it stays a hole', () => {
    expect(from(`const u = this.router.url.slice(0, 4)\n    this.router.navigateByUrl(\`\${u}/actions/\${name}\`)`)).toContain('n_loans_loanId_actions may')
  })
  it('reaches the action route under the screen\'s own account, at may, and no unrelated route', () => {
    const es = from(BODY)
    expect(es).toContain('n_clients_clientId_savings_sid_actions_name may')
    expect(es.filter((e) => e.startsWith('n_other_') || e.startsWith('n_loans_'))).toEqual([])
  })
})

/*
 * 23 Nov: the component a wrapper function's route names (`Route.withShell(routes)` returning
 * `{ path: '', component: ShellComponent, children: routes }`) is the layout of the routes it wraps,
 * so what it places renders on those screens only, not on a screen outside the wrapper.
 */
describe('the component a wrapper route names is the layout of the routes it wraps', () => {
  it('its toolbar\'s link is on the wrapped screens and not on the login screen', () => {
    const { graph } = graphOf({
      '/app/route.ts': `import { Routes } from '@angular/router'\nimport { ShellComponent } from './shell'\nexport class Route { static withShell(routes: Routes) { return { path: '', component: ShellComponent, children: routes } } }`,
      '/app/shell.ts': `${IMPORTS}import { Toolbar } from './toolbar'\n@Component({ selector: 'x-shell', standalone: true, imports: [RouterOutlet, Toolbar], template: '<x-tb></x-tb><router-outlet></router-outlet>' })\nexport class ShellComponent {}`,
      '/app/toolbar.ts': `${IMPORTS}@Component({ selector: 'x-tb', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })\nexport class Toolbar {}`,
      '/app/app.routes.ts': `${XY}import { Route } from './route'\nimport { L } from './l'\nexport const routes = [ { path: 'login', component: L }, Route.withShell([ ${XY_ROUTES} ]) ]`,
      '/app/l.ts': leafOf('L'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
      '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
    })
    const es = into(graph, 'n_y')
    expect(es.filter((e) => e.startsWith('n_scope_shell '))).toEqual([])
    expect(es).toContain('n_x -> n_y must')
  })
})

/* Review of 84bc762 and 6ad9957 (23 Nov). */
describe('review of G29 and the wrapper layout', () => {
  const SHELL = `${IMPORTS}import { Toolbar } from './toolbar'\n@Component({ selector: 'x-shell', standalone: true, imports: [RouterOutlet, Toolbar], template: '<x-tb></x-tb><router-outlet></router-outlet>' })\nexport class ShellComponent {}`
  const TB = `${IMPORTS}@Component({ selector: 'x-tb', standalone: true, imports: [RouterLink], template: '<a routerLink="/y">y</a>' })\nexport class Toolbar {}`
  const wrap = (route: string, routes: string, more: Record<string, string> = {}) => graphOf({
    '/app/route.ts': `import { Routes } from '@angular/router'\nimport { ShellComponent } from './shell'\nexport function withShell(routes: Routes) { return ${route} }`,
    '/app/shell.ts': SHELL, '/app/toolbar.ts': TB, '/app/app.routes.ts': `${XY}import { withShell } from './route'\nimport { A } from './a'\nimport { H } from './h'\nexport const routes = ${routes}`,
    '/app/a.ts': HOLDER('A').replace('routerLink="/y"', 'routerLink="/a"'), '/app/h.ts': leafOf('H'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'), ...more,
  }).graph
  it('a wrapper route on a named outlet mints no primary screen', () => {
    const g = wrap(`{ path: '', component: ShellComponent, outlet: 'side', children: routes }`, `[ { path: 'y', component: Y }, withShell([ { path: 'x', component: X } ]) ]`)
    expect(g.nodes.map((n) => n.id)).not.toContain('n_x')
  })
  it('a wrapper at the empty path under a screen renders its layout on that screen', () => {
    const g = wrap(`{ path: '', component: ShellComponent, children: routes }`, `[ { path: 'y', component: Y }, { path: 'a', component: A, children: [ withShell([ { path: '', component: H }, { path: 'x', component: X } ]) ] } ]`)
    expect(into(g, 'n_y').some((e) => e.startsWith('n_a ') || e.startsWith('n_scope_subtree__n_a '))).toBe(true)
  })
  const routes2 = `import { V } from './v'\nimport { E } from './e'\nimport { P } from './p'\nimport { Q } from './q'\nexport const routes = [ { path: 'a/b', component: V }, { path: 'a/b/:p/x', component: P }, { path: 'a/x', component: Q }, { path: 'a/b/edit', component: E } ]`
  const V = (body: string) => `${IMPORTS}@Component({ selector: 'x-v', standalone: true, template: '<button (click)="go()">go</button>' })\nexport class V { constructor(private router: Router) {} go() { ${body} } }`
  const from2 = (body: string) => graphOf({ '/app/app.routes.ts': routes2, '/app/v.ts': V(body), '/app/e.ts': leafOf('E'), '/app/p.ts': leafOf('P'), '/app/q.ts': leafOf('Q'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root') }).graph.edges.filter((e) => e.from === 'n_a_b').map((e) => e.to).sort()
  it('a URL from the current address also reaches the address itself (a fragment, or a slash the parser stops at)', () => {
    expect(from2('this.router.navigateByUrl(`${this.router.url}/edit`)')).toContain('n_a_b')
  })
  it('a URL from the current address keeps . and .. as segments, as navigateByUrl does', () => {
    const to = from2('this.router.navigateByUrl(`${this.router.url}/../x`)')
    expect(to).toContain('n_a_b_p_x')
    expect(to).not.toContain('n_a_x')
  })
})

/* Review of 0312749 (23 Nov). */
describe('review of 0312749', () => {
  const SHELL = `${IMPORTS}@Component({ selector: 'x-shell', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class ShellComponent {}`
  const B = `${IMPORTS}@Component({ selector: 'x-b', standalone: true, template: '<p>b</p>' })\nexport class B { constructor(r: Router) { r.navigate(['/y']) } }`
  const g = (ret: string, routes: string) => graphOf({
    '/app/route.ts': `import { Routes, UrlSegment } from '@angular/router'\nimport { ShellComponent } from './shell'\nconst m = (s: UrlSegment[]) => s.length ? { consumed: s } : null\nconst extra = {}\nexport function withShell(r: Routes) { return ${ret} }`,
    '/app/shell.ts': SHELL, '/app/b.ts': B, '/app/h.ts': ROOT('<router-outlet></router-outlet>', 'H'), '/app/x.ts': leafOf('X'), '/app/y.ts': leafOf('Y'),
    '/app/app.routes.ts': `${XY}import { withShell } from './route'\nimport { B } from './b'\nimport { H } from './h'\nexport const routes = ${routes}`,
    '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root'),
  })
  it('a wrapper route with a matcher is no empty-path level', () => {
    const { graph } = g(`{ matcher: m, component: ShellComponent, children: r }`, `[ { path: 'h', component: H, children: [ withShell([ { path: '', component: B } ]) ] }, ${XY_ROUTES} ]`)
    expect(into(graph, 'n_y').filter((e) => e.endsWith(' must'))).toEqual([])
  })
  it('a wrapper route with an empty path and a matcher is read by its path, as Angular matches it', () => {
    const { graph } = g(`{ path: '', matcher: m, component: ShellComponent, children: r }`, `[ { path: 'h', component: H, children: [ withShell([ { path: 'x', component: X } ]) ] }, ${XY_ROUTES} ]`)
    expect(graph.nodes.map((n) => n.id)).toContain('n_h_x')
  })
  it('a wrapper route whose outlet is unread is declared so', () => {
    const { soundiness } = g(`{ ...Object.assign({}, extra), path: '', component: ShellComponent, children: r }`, `[ { path: 'h', component: H, children: [ withShell([ { path: 'x', component: X } ]) ] }, ${XY_ROUTES} ]`)
    expect(soundiness.some((s) => s.kind === 'incomplete-route-set')).toBe(true)
  })
  it('a wrapper route that spreads a constant object has its outlet read, and nothing is declared (H2)', () => {
    const { soundiness } = g(`{ ...extra, path: '', component: ShellComponent, children: r }`, `[ { path: 'h', component: H, children: [ withShell([ { path: 'x', component: X } ]) ] }, ${XY_ROUTES} ]`)
    expect(soundiness.some((s) => s.kind === 'incomplete-route-set')).toBe(false)
  })
  it('a URL on the current address of a screen below the root never lands on the root', () => {
    const V = `${IMPORTS}@Component({ selector: 'x-v', standalone: true, template: '<button (click)="go()">go</button>' })\nexport class V { constructor(private router: Router) {} go() { this.router.navigateByUrl(\`\${this.router.url}/edit\`) } }`
    const { graph } = graphOf({ '/app/app.routes.ts': `import { V } from './v'\nimport { Y } from './y'\nexport const routes = [ { path: '', component: Y }, { path: 'a/b', component: V } ]`, '/app/v.ts': V, '/app/y.ts': leafOf('Y'), '/app/root.ts': ROOT('<router-outlet></router-outlet>'), '/app/main.ts': MAIN('Root', 'root') })
    expect(graph.edges.filter((e) => e.from === 'n_a_b').map((e) => e.to)).not.toContain('n_root')
  })
})

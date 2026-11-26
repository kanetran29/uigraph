import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
}

/**
 * A project whose root table is registered with the router, as every application's is: a file
 * beside `app.routes.ts` hands its `routes` to `provideRouter`. The root scan mints only a table
 * the application registers or refers to (R8), and these fixtures leave the root table unreferenced.
 */
function inMemoryRegistered(files: Record<string, string>): Project {
  const root = Object.keys(files).find((f) => f.endsWith('/app.routes.ts'))
  const dir = root ? root.slice(0, -'app.routes.ts'.length) : '/'
  return inMemory({ ...files, [`${dir}zz-register.ts`]: `import { provideRouter } from '@angular/router'\nimport { routes } from './app.routes'\nexport const registered = provideRouter(routes)\n` })
}

const C = (tpl: string, extra = '') =>
  `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], standalone: true, template: '${tpl}' })\nexport class X { ${extra} }`
const app = (shell: string, call: string) =>
  inMemory({
    '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { MAIN, AUX } from './feature.routes'
import { withShell } from './shell'
export const routes: Routes = [{ path: 'home', component: A }, ${call}]`,
    '/app/feature.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const MAIN: Routes = [{ path: 'main', component: A }]\nexport const AUX: Routes = [{ path: 'aux', component: A }]`,
    '/app/shell.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\n${shell}`,
    '/app/a.component.ts': C('<p>a</p>'),
  })

describe('a table behind a module that holds none', () => {
  it('reaches it, because a tableless module is a waypoint and not a dead end', () => {
    // The ownership tests are about adopting a table. Asking them of a module that holds none
    // refused it as transit, and the route lost the subtree BEHIND it. A fixture with the table
    // beside the tableless module instead of behind it does not pin this, because the table is
    // then elected at the first hop and the refusal never matters.
    const { graph, soundiness } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'q', loadChildren: () => import('./q/q.module').then((m) => m.QModule) }]`,
        '/app/q/q.module.ts': `import { SharedModule } from './shared.module'\n@NgModule({ imports: [SharedModule] })\nexport class QModule {}`,
        '/app/q/shared.module.ts': `import { QRoutingModule } from './q-routing.module'\n@NgModule({ imports: [QRoutingModule] })\nexport class SharedModule {}`,
        '/app/q/q-routing.module.ts': `import type { Routes } from '@angular/router'
import { RouterModule } from '@angular/router'
import { A } from '../a.component'
export const routes: Routes = [{ path: 'list', component: A }]
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class QRoutingModule {}`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/q/list'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('refuses it to both routes when two reach it through the same waypoint, and declares the loss', () => {
    const { graph, soundiness } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'p', loadChildren: () => import('./q/p.module').then((m) => m.PModule) },
  { path: 'q', loadChildren: () => import('./q/q.module').then((m) => m.QModule) },
]`,
        '/app/q/p.module.ts': `import { SharedModule } from './shared.module'\n@NgModule({ imports: [SharedModule] })\nexport class PModule {}`,
        '/app/q/q.module.ts': `import { SharedModule } from './shared.module'\n@NgModule({ imports: [SharedModule] })\nexport class QModule {}`,
        '/app/q/shared.module.ts': `import { QRoutingModule } from './q-routing.module'\n@NgModule({ imports: [QRoutingModule] })\nexport class SharedModule {}`,
        '/app/q/q-routing.module.ts': `import type { Routes } from '@angular/router'
import { RouterModule } from '@angular/router'
import { A } from '../a.component'
export const routes: Routes = [{ path: 'list', component: A }]
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class QRoutingModule {}`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })
})

describe('what the fourth panel found in the mounting rule', () => {
  it('does not elect a menu config in the lazy target file by its shape', () => {
    // The file the route names was given a weaker test than a file reached by a hop: any
    // route-SHAPED array in it was mounted. A menu carrying `path` was elected, the real routing
    // module was left to the root scan, and the graph held /daily instead of /reports/daily with
    // no note at all.
    const { graph, soundiness } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'reports', loadChildren: () => import('./reports/reports.module').then((m) => m.ReportsModule) },
]`,
        '/app/reports/reports.module.ts': `import { ReportsRoutingModule } from './reports-routing.module'\nexport const MENU = [{ path: 'tiles', label: 'Tiles' }]\n@NgModule({ imports: [ReportsRoutingModule] })\nexport class ReportsModule {}`,
        '/app/reports/reports-routing.module.ts': `import type { Routes } from '@angular/router'
import { RouterModule } from '@angular/router'
import { A } from '../a.component'
const routes: Routes = [{ path: 'daily', component: A }]
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class ReportsRoutingModule {}`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/reports/daily'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('declares no loss when forChild is given a table from another file', () => {
    // The ordinary NgModule shape in Angular's own documentation. The walk read the table and
    // placed its routes, and the per-file comparison then reported the file as never reached,
    // which is a lower-bound note where nothing was lost --- and a false note of that kind
    // suppresses every dead-link finding the application carries.
    const { graph, soundiness } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'users', loadChildren: () => import('./users/users.module').then((m) => m.UsersModule) },
]`,
        '/app/users/users.module.ts': `import { RouterModule } from '@angular/router'\nimport { USERS } from './users.routes'\n@NgModule({ imports: [RouterModule.forChild(USERS)] })\nexport class UsersModule {}`,
        '/app/users/users.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from '../a.component'\nexport const USERS: Routes = [{ path: 'list', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/users/list'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('claims both arms of a conditional handed to a registration call', () => {
    // The arms were claimed at a spread and at a named `children` and nowhere else, so an arm
    // the build does not take, selected inside `forChild`, was left to the root scan and minted
    // unprefixed --- the very address the rule was written to prevent.
    const { graph, soundiness } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'users', loadChildren: () => import('./users/users.module').then((m) => m.UsersModule) },
]`,
        '/app/flags.ts': `export const flags = { modern: true }`,
        '/app/users/users.module.ts': `import { RouterModule } from '@angular/router'
import { flags } from '../flags'
import { MODERN } from './modern.routes'
import { LEGACY } from './legacy.routes'
const selected = flags.modern ? MODERN : LEGACY
@NgModule({ imports: [RouterModule.forChild(selected)] })
export class UsersModule {}`,
        '/app/users/modern.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from '../a.component'\nexport const MODERN: Routes = [{ path: 'modern', component: A }]`,
        '/app/users/legacy.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from '../a.component'\nexport const LEGACY: Routes = [{ path: 'legacy', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/users/modern'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('keeps the root mount of a table a spread elsewhere also carries', () => {
    // A root-registered array is mounted at the empty path whatever else carries it. The root
    // rescue was tested after the spread test rather than before it, so an application that
    // embeds its own shell table under a prefix lost both of its real root addresses, silently.
    // The embedding module has to be REACHABLE, or the four addresses this asserts are not the
    // four Angular mounts: an earlier spelling of this fixture loaded it from nowhere and
    // asserted the two embedded addresses all the same, which pinned an invented pair as the
    // expected output of a test written to forbid inventing.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { SHELL } from './shell.routes'\n@NgModule({ imports: [RouterModule.forRoot(SHELL)] })\nexport class AppModule {}`,
        '/app/shell.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const SHELL: Routes = [{ path: 'home', component: A }, { path: 'about', component: A }, { path: 'x', loadChildren: () => import('./embed/embed.module').then((m) => m.EmbedModule) }]`,
        '/app/embed/embed.module.ts': `import { RouterModule } from '@angular/router'\nimport { EMBED } from './embed.routes'\n@NgModule({ imports: [RouterModule.forChild(EMBED)] })\nexport class EmbedModule {}`,
        '/app/embed/embed.routes.ts': `import type { Routes } from '@angular/router'\nimport { SHELL } from '../shell.routes'\nexport const EMBED: Routes = [{ path: 'embed', children: [...SHELL] }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    // What the root rescue has to deliver is the pair at the root: /home and /about survive the
    // spread claim over their file. The embedded pair is NOT asserted, because this application's
    // route set is infinite --- the table spread under /x/embed carries the lazy route that loads
    // the embedding module again --- so a reader of it must cut somewhere, and the cut is a loss
    // this one declares rather than a set it pretends to have read.
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/about', '/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('does not move a subtree a helper call places under a segment it cannot read', () => {
    // The arguments of a call were mounted at the CALL's prefix, on the reading that a wrapper
    // adds no segment. mifos's wrapper adds none, so the corpus never showed the cost: a wrapper
    // that takes its path as a parameter moved its whole subtree to /dash, an address the
    // application mounts nothing at, and said nothing.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { withPrefix } from './helpers'
import { V2 } from './v2.routes'
export const routes: Routes = [withPrefix('v2', V2)]`,
        '/app/helpers.ts': `import type { Route, Routes } from '@angular/router'\nexport function withPrefix(p: string, children: Routes): Route { return { path: p, children } }`,
        '/app/v2.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const V2: Routes = [{ path: 'dash', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual([])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })
})

describe('when the member a route names and a forChild in the same file disagree', () => {
  it('mounts the member, because that is what the route asked for', () => {
    // A library file can export a route table AND declare an NgModule that registers a different
    // one. A `loadChildren` that names the table names the table: the module is not what it
    // loaded. Reversing the two rules kept every fixture green, which is why this one exists ---
    // the precedence is the first rule the mounting repair rests on and nothing pinned it.
    const { graph } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'nodes', loadChildren: () => import('./rules/rules.module').then((m) => m.RULES) },
]`,
        '/app/rules/rules.module.ts': `import type { Routes } from '@angular/router'
import { RouterModule } from '@angular/router'
import { A } from '../a.component'
export const RULES: Routes = [{ path: 'rules', component: A }]
const standalone: Routes = [{ path: 'other', component: A }]
@NgModule({ imports: [RouterModule.forChild(standalone)] })
export class RulesModule {}`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/nodes/rules'])
  })
})

describe('what the fifth panel found in the repairs of the fourth', () => {
  it('declares the route set unread when a registration call chooses between tables by a condition it cannot read', () => {
    // Claiming both arms kept the arm the build does not take out of the root scan. With the
    // condition unreadable neither arm is selected, so BOTH were claimed and the application's
    // whole route table left the graph: zero nodes, zero notes, and every dead-link verdict over
    // it reading "the application declares no such route".
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.config.ts': `import { provideRouter } from '@angular/router'\nimport { routes } from './app.routes'\nimport { remoteRoutes } from './remote.routes'\nimport { isRemote } from './flags'\nexport const config = { providers: [provideRouter(isRemote() ? remoteRoutes : routes)] }`,
        '/app/flags.ts': `export const isRemote = () => Math.random() > 0.5`,
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'home', component: A }]`,
        '/app/remote.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const remoteRoutes: Routes = [{ path: 'remote', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
    expect(graph.nodes.map((n) => n.route)).toEqual([])
  })

  it('does not mint a spread-carried table at the root on a registration no call reaches', () => {
    // The root rescue was made unconditional, so a table a spread carries under a prefix was
    // minted at the root as well, on a `provideRouter` sitting in an exported factory nothing
    // calls. alfresco's factory IS called, one file over, which is what tells the two apart.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { A } from './a.component'\nimport { RULES } from './rules/rules.module'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }, { path: 'nodes', children: [...RULES] }])] })\nexport class AppModule {}`,
        '/app/rules/rules.module.ts': `import type { Routes } from '@angular/router'\nimport { provideRouter } from '@angular/router'\nimport { A } from '../a.component'\nexport const RULES: Routes = [{ path: 'rules', component: A }]\nexport function provideRules() { return [provideRouter(RULES)] }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/nodes/rules'])
  })

  it('mounts a named children handed to a helper under the segment that helper declares', () => {
    // `callPathSegment` was wired into the element branch and not into `children:`, so the
    // construct the chapter names is still read at the parent prefix: /admin/dash for an
    // application that mounts /admin/v2/dash.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { V2 } from './v2.routes'
import { section } from './helpers'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'admin', children: section(V2) }]`,
        '/app/helpers.ts': `import type { Routes } from '@angular/router'\nexport function section(children: Routes) { return { path: 'v2', children } }`,
        '/app/v2.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const V2: Routes = [{ path: 'dash', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin/v2/dash', '/home'])
  })

  it('declares the subtree unread when a helper does not put its argument in children', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { V2 } from './v2.routes'
import { guarded } from './helpers'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'admin', children: guarded(V2) }]`,
        '/app/helpers.ts': `import type { Routes } from '@angular/router'\nexport function guarded(table: Routes) { return { path: 'v2', component: null, data: { table } } }`,
        '/app/v2.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const V2: Routes = [{ path: 'dash', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('mints no screen when the outlet of a route is not a readable string', () => {
    // The outlet test reads a string literal. An outlet carried in by an object spread, or named
    // by a constant, fell through to "primary" and the whole subtree was minted at an address the
    // framework answers with its catch-all.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
declare function make(): { outlet?: string }
const common = make()
export const routes: Routes = [
  { path: 'home', component: A },
  { ...common, path: 'view/:nodeId', component: A, children: [{ path: 'pane', component: A }] },
]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set').map((n) => n.detail)).toEqual([
      '1 route(s) whose outlet could not be read, so the declared route set is a lower bound and no claim that a path is undeclared holds',
    ])
  })

  it('reads the outlet a constant spread carries (H2): no screen on the named outlet, and nothing declared unread', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
const common = { outlet: 'viewer' }
export const routes: Routes = [
  { path: 'home', component: A },
  { ...common, path: 'view/:nodeId', component: A, children: [{ path: 'pane', component: A }] },
]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })
})

describe('a spread of a call, and a provideRouter inside a lazy module', () => {
  it('mints nothing at the root for a table a spread of a call carries', () => {
    // `[...section(V2)]` is the same construct as `section(V2)` written as an element, and the
    // spread branch read only the resolvable array: the named table was left to the root scan,
    // which minted /dash at an address the application mounts nothing at while /v2/dash was lost.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { V2 } from './v2.routes'
import { section } from './helpers'
export const routes: Routes = [{ path: 'home', component: A }, ...section(V2)]`,
        '/app/helpers.ts': `import type { Routes } from '@angular/router'\nexport function section(children: Routes) { return [{ path: 'v2', children }] }`,
        '/app/v2.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const V2: Routes = [{ path: 'dash', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    // The table the wrapper returns places its argument through a PARAMETER, which binds only at
    // the call site, so the subtree is a declared loss rather than a recovered one. What the
    // repair has to deliver is that nothing is minted at /dash, where the application mounts
    // nothing: the claim covers the argument as well as the returned table.
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('does not take a provideRouter in a lazily loaded module’s own providers for a root registration', () => {
    // A lazy NgModule's providers are its own injector's, so such a registration adds routes under
    // the prefix that loaded it. Treating it as the application's root mounted the table at the
    // root as well, beside its real prefixed address, with nothing said.
    const { graph } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'feature', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) },
]`,
        '/app/feature/feature.module.ts': `import { provideRouter, RouterModule } from '@angular/router'
import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const RULES: Routes = [{ path: 'rules', component: A }]
@NgModule({ imports: [RouterModule.forChild(RULES)], providers: [provideRouter(RULES)] })
export class FeatureModule {}`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/feature/rules', '/home'])
  })
})

describe('a guard on the route a wrapper returns', () => {
  it('gates the edges into it from outside, and not those between the screens it already holds', () => {
    // mifos's Route.withShell returns `{ path: '', component: Shell, children: routes,
    // canActivate: [AuthenticationGuard] }`, and every feature table goes through it. The call
    // decision handed back only the arrays and the segment, so the guard on the route the
    // wrapper returns was dropped: 978 of mifos's 981 must edges asserted, at confidence 1,
    // transitions the running application refuses whenever that guard denies, and no soundiness
    // note said so. The same tree written out in place reported them at may.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { Route } from './route.service'
import { X as A } from './a.component'
import { X as B } from './b.component'
import { X as Login } from './login.component'
export const routes: Routes = [{ path: 'login', component: Login }, Route.withShell([{ path: 'accounting', component: A }, { path: 'accounting/create', component: B }])]`,
        '/app/route.service.ts': `import type { Routes } from '@angular/router'
import { AuthenticationGuard } from './auth.guard'
import { X as Shell } from './shell.component'
export class Route {
  static withShell(routes: Routes) {
    return { path: '', component: Shell, children: routes, canActivate: [AuthenticationGuard] }
  }
}`,
        '/app/auth.guard.ts': `export class AuthenticationGuard { canActivate() { return false } }`,
        '/app/shell.component.ts': C('<router-outlet></router-outlet>'),
        '/app/a.component.ts': C('<a routerLink="/accounting/create">new</a>'),
        '/app/b.component.ts': C('<p>b</p>'),
        '/app/login.component.ts': C('<a routerLink="/accounting/create">in</a>'),
      }),
      '/app',
    )
    // From outside the shell route the router enters it and runs its canActivate.
    const fromLogin = graph.edges.find((e) => e.from === 'n_login' && e.to === 'n_accounting_create')
    expect(fromLogin?.modality).toBe('may')
    expect(fromLogin?.guard).toContain('AuthenticationGuard')
    // Between two screens under it the route is reused, and Angular does not run its canActivate again.
    const inside = graph.edges.find((e) => e.from === 'n_accounting' && e.to === 'n_accounting_create')
    expect(inside?.modality).toBe('must')
    expect(inside?.guard).toBeNull()
  })
})

describe('a root registration inside an IIFE', () => {
  it('still rescues its table from the prefix that also carries it', () => {
    // ghostfolio registers the only table it has from inside `(async () => { ... })()`
    // (apps/client/src/main.ts), and the name test refused it, because an IIFE is called by no
    // name. The refusal costs ghostfolio nothing, whose table no spread carries; written the way
    // below -- a shell embedding the root table under its own prefix -- it dropped the root
    // mount of every address in that table, in silence, while the same application written with
    // a module-scope registration kept it.
    const { graph } = extractGraph(
      inMemory({
        '/shell-register.ts': `import { provideRouter } from '@angular/router'\nimport { shell } from './shell.routes'\nexport const registered = provideRouter(shell)`,
        '/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'
import { importProvidersFrom } from '@angular/core'
import { RouterModule } from '@angular/router'
import { X } from './a.component'
import { routes } from './app.routes'
;(async () => {
  await bootstrapApplication(X, { providers: [importProvidersFrom(RouterModule.forRoot(routes, { useHash: true }))] })
})()`,
        '/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { X } from './a.component'\nexport const routes: Routes = [{ path: 'home', component: X }]`,
        '/shell.routes.ts': `import type { Routes } from '@angular/router'\nimport { X } from './a.component'\nimport { routes } from './app.routes'\nexport const shell: Routes = [{ path: 'shell', component: X, children: [...routes] }]`,
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/shell', '/shell/home'])
  })
})

describe('a provideRouter in a lazy module reached through a barrel', () => {
  it('is no root registration, whichever file of the module the loader names', () => {
    // `import('./feature')` resolves to the barrel, so the module whose providers hold the
    // registration is the file BEHIND it, and the lazy-target test, asked of the barrel's own
    // path, answered false: the table was minted at /rules, an address the application mounts
    // nothing at, while /feature/rules was lost to a declared blind spot. Angular reads ROUTES
    // off the loaded module's injector, so the prefix that loads it is the only mount it has.
    for (const decorator of [
      '@NgModule({ imports: [RouterModule.forChild(RULES)], providers: [provideRouter(RULES)] })',
      '@NgModule({ providers: [provideRouter(RULES)] })',
    ]) {
      const { graph } = extractGraph(
        inMemoryRegistered({
          '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'feature', loadChildren: () => import('./feature').then((m) => m.FeatureModule) },
]`,
          '/app/feature/index.ts': `export * from './feature.module'`,
          '/app/feature/feature.module.ts': `import { provideRouter, RouterModule } from '@angular/router'
import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const RULES: Routes = [{ path: 'rules', component: A }]
${decorator}
export class FeatureModule {}`,
          '/app/a.component.ts': C('<p>a</p>'),
        }),
        '/app',
      )
      expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/feature/rules', '/home'])
    }
  })
})
describe('a `children` written in ES2015 shorthand', () => {
  it('mounts the table under its prefix instead of at the root', () => {
    // `propNamed` returns a shorthand, but the walk and the lazy-target pre-pass both tested for a
    // PropertyAssignment and dropped it: the named table fell through to the root scan, which
    // minted /dash at an address the application mounts nothing at, and /admin/dash was lost with
    // nothing declared. `toEqual` over the whole node list pins both halves at once.
    const { graph } = extractGraph(
      inMemory({
        '/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { children } from './admin.routes'\nexport const routes: Routes = [{ path: 'admin', children }]`,
        '/admin.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const children: Routes = [{ path: 'dash', component: A }]`,
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.id)).toEqual(['n_admin_dash'])
  })

  it('still mounts the one shorthand site a wrapper already handled', () => {
    const { graph } = extractGraph(
      inMemory({
        '/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { KIDS } from './admin.routes'\nimport { section } from './shell'\nexport const routes: Routes = [section(KIDS)]`,
        '/shell.ts': `import type { Routes } from '@angular/router'\nexport function section(children: Routes) { return { path: 'admin', children } }`,
        '/admin.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const KIDS: Routes = [{ path: 'dash', component: A }]`,
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.id)).toEqual(['n_admin_dash'])
  })
})
describe('a wrapper call that reaches a table already on the descent', () => {
  it.each([
    ['an element written as a call', `children: [withShell(routes)]`],
    ['a spread of a call', `children: [...sub(routes)]`],
  ])('declares the cut when %s reaches it', (_name, children) => {
    // The spread-of-a-name branch declared its cut; these two cut the recursion and said nothing,
    // so the subtree was lost while the route set still read as complete.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'
import { routes } from './app.routes'
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppModule {}`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/shell.ts': `import type { Routes } from '@angular/router'
export function withShell(children: Routes) { return { path: '', children } }
export function sub(r: Routes) { return r }`,
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { withShell, sub } from './shell'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'embed', ${children} }]`,
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })
})

describe('a wrapper that files a table other than the one it is given', () => {
  it.each([
    ['children names a module constant', `const STATIC: Routes = [{ path: 'dash', component: A }]\nexport function withShell(inner: Routes) { return { path: 'app', children: STATIC } }`],
    ['children is shorthand for one', `const children: Routes = [{ path: 'dash', component: A }]\nexport function withShell(inner: Routes) { return { path: 'app', children } }`],
    ['a literal files the argument deeper', `export function withShell(inner: Routes) { return { path: 'app', children: [{ path: 'inner', component: A, children: inner }] } }`],
  ])('declares the subtree unread when %s', (_name, shell) => {
    const { graph, soundiness } = extractGraph(app(shell, 'withShell(MAIN)'), '/app')
    expect(graph.nodes.map((n) => n.route)).not.toContain('/app/main')
    expect(graph.nodes.map((n) => n.route)).not.toContain('/admin/main')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('mounts only the table the children parameter names when a wrapper is given two', () => {
    const { graph } = extractGraph(
      app(`export function withShell(a: Routes, b: Routes) { return { path: 'x', children: a } }`, 'withShell(MAIN, AUX)'),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/x/main'])
  })

  it('still mounts the argument where children IS the parameter', () => {
    const { graph } = extractGraph(
      app(`export function withShell(inner: Routes) { return { path: 'app', component: A, children: inner } }`, 'withShell(MAIN)'),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/app/main', '/home'])
  })
})

describe('a canActivate element the reader cannot name as an identifier', () => {
  it('gates the edge when the guard is returned by a call, instead of publishing it as deterministic', () => {
    // bitwarden guards its root with `redirectGuard()`. analyzeElement answered null for a
    // call, analyzeCanActivate skipped it, gateFromGuards saw no guard and returned
    // confidence 1, and fourteen must edges were published into a guarded screen.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { redirectGuard } from './guards'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: '', component: A, canActivate: [redirectGuard()] },
]`,
        '/app/guards.ts': `export function redirectGuard() { return () => false }`,
        '/app/a.component.ts': C('<a routerLink="/">root</a>'),
      }),
      '/app',
    )
    const edge = graph.edges.find((e) => e.to === 'n_root')
    expect(edge?.modality).toBe('may')
    expect(edge?.guard).toContain('redirectGuard()')
  })

  it('gates the edge for a shape it cannot name at all, rather than reading the route as unguarded', () => {
    // The default has to be "guarded": refusing to read a guard must never be the reason an
    // edge is called deterministic. A spread is such a shape.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { GUARDS } from './guards'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'admin', component: A, canActivate: [...GUARDS] },
]`,
        '/app/guards.ts': `export const GUARDS = [() => false]`,
        '/app/a.component.ts': C('<a routerLink="/admin">admin</a>'),
      }),
      '/app',
    )
    const edge = graph.edges.find((e) => e.to === 'n_admin')
    expect(edge?.modality).toBe('may')
  })
})

describe('a wrapper whose signature declares a this parameter', () => {
  it('still mounts the table the children parameter names, not the one an index off by one picks', () => {
    // `this` is a type annotation that no call site passes, so counting it among the
    // parameters shifted the index and filed AUX under the wrapper's path.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { MAIN, AUX } from './feature.routes'
import { withShell } from './shell'
export const routes: Routes = [{ path: 'home', component: A }, withShell(MAIN, AUX)]`,
        '/app/feature.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const MAIN: Routes = [{ path: 'main', component: A }]\nexport const AUX: Routes = [{ path: 'aux', component: A }]`,
        '/app/shell.ts': `import type { Routes } from '@angular/router'\nexport function withShell(this: void, inner: Routes, other: Routes) { return { path: 'app', children: inner } }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/app/main', '/home'])
  })
})

describe('an edge several constructs cite', () => {
  // The same (from, to, event, guard) key merges a later construct into an existing edge as a
  // witness. bitwarden declares no /vault route, and sites that reach the root only through the
  // catch-all were cited, with nothing to tell them apart, as evidence for a must edge to it.
  const project = () => inMemory({
    '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { X as A } from './a.component'
import { X as B } from './b.component'
export const routes: Routes = [
  { path: '', component: A },
  { path: 'home', component: A },
  { path: 'b', component: B },
  { path: '**', redirectTo: '' },
]`,
    // the catch-all construct comes first, so the certain one has to take its place
    '/app/a.component.ts': C('<p (click)="gone()">a</p><b (click)="go()">b</b>', `gone() { this.router.navigate(['/nowhere']) }\n  go() { this.router.navigate(['/']) }`),
    '/app/b.component.ts': C('<p (click)="gone()">b</p>', `gone() { this.router.navigate(['/nowhere']) }`),
  })

  it('is as certain as its most certain construct, which becomes its witness', () => {
    const { graph } = extractGraph(project(), '/app')
    const e = graph.edges.find((x) => x.from === 'n_home' && x.to === 'n_root' && x.event === 'navigate')!
    expect(e.modality).toBe('must')
    expect(e.witness?.modality).toBe('must')
    expect(e.witness?.loc?.line).toBe(4)
  })

  it('lists every other construct with the modality it earns on its own', () => {
    const { graph } = extractGraph(project(), '/app')
    const e = graph.edges.find((x) => x.from === 'n_home' && x.to === 'n_root' && x.event === 'navigate')!
    expect(e.mergedWitnesses?.map((w) => [w.loc?.line, w.modality])).toEqual([[3, 'may']])
  })

  it('stays may when no construct it cites is certain', () => {
    const { graph } = extractGraph(project(), '/app')
    expect(graph.edges.find((x) => x.from === 'n_b' && x.to === 'n_root')?.modality).toBe('may')
  })
})

describe('a navigation with no commands', () => {
  it('draws a may self edge and no unknown edge and declares no loss, because it stays on the screen it is on', () => {
    // `navigate([], { queryParams })` changes the query of the route it is already on. It was
    // classified as a fully dynamic target, which drew an edge into the unknown sink and
    // reported a navigation that changes no screen as a transition to one only the run time
    // knows -- all 28 such sites in the corpus. It stays on the screen (M11), so the edge is a
    // self edge held at may, and it is not a loss.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'list', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>', `filter() { this.router.navigate([], { queryParams: { q: 1 } }) }`),
      }),
      '/app',
    )
    expect(graph.edges.filter((e) => e.modality === 'unknown')).toHaveLength(0)
    expect(graph.nodes.filter((n) => n.id.startsWith('u_'))).toHaveLength(0)
    expect(graph.edges.map((e) => [e.from, e.to, e.modality])).toEqual([['n_list', 'n_list', 'may']])
    expect(soundiness).toEqual([])
  })

  it('still records a navigation whose commands array is on the following line', () => {
    // The ledger's own target reader stopped at the newline, so a multi-line call read as
    // naming no destination; the graph had resolved it all along.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'billing', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>', `go() {\n    this.router.navigate(\n      ['billing'],\n      { queryParams: { q: 1 } },\n    )\n  }`),
      }),
      '/app',
    )
    expect(graph.edges.some((e) => e.to === 'n_billing')).toBe(true)
  })
})

describe('a navigation that addresses a secondary outlet', () => {
  it.each([
    ['a literal first element', `['view', { outlets: { viewer: ['v', id] } }]`, [['n_view', 'may']]],
    ['a spread first element', `[...base, { outlets: { viewer: ['v', id] } }]`, [['n_view', 'may']]],
    ['a variable first element', `[loc, { outlets: { viewer: ['v', id] } }]`, [['u_n_view', 'unknown']]],
  ])('draws the primary-outlet edge, held at may, when the array has %s', (_name, commands, expected) => {
    // The primary part of the commands is read as it would be without the outlets object, and the
    // auxiliary outlet holds the edge at may (M10); a primary part that is not read is the dynamic target.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'view', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>', `open(id: string, loc: string) {\n    const base = ['view']\n    this.router.navigate(${commands})\n  }`),
      }),
      '/app',
    )
    expect(graph.edges.map((e) => [e.to, e.modality])).toEqual(expected)
  })
})

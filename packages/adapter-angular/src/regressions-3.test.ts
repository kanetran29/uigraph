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
  `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'\n@Component({ standalone: true, imports: [RouterLink], template: '${tpl}' })\nexport class X { ${extra} }`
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

describe('a route source built by a call', () => {
  it('declares the route set incomplete when a spread resolves to no array', () => {
    // bitwarden builds its vault route with `...featureFlaggedRoute({ ... })`, which picks between
    // two components by feature flag. The spread was skipped in silence, so the extractor went on
    // to assert a complete route set over a table it had not read, and every dead-link finding the
    // application carried was published without the caveat that earns it.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
declare function flagged(o: unknown): Routes
export const routes: Routes = [
  { path: 'home', component: A },
  ...flagged({ path: 'vault' }),
]`,
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set').map((n) => n.detail)).toEqual([
      '1 route source(s) built by a call could not be read, so the declared route set is a lower bound and no claim that a path is undeclared holds',
    ])
  })

  it('stays silent when every spread resolves to an array it reads', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { EXTRA } from './extra.routes'
export const routes: Routes = [{ path: 'home', component: A }, ...EXTRA]`,
        '/extra.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const EXTRA: Routes = [{ path: 'extra', component: A }]`,
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/extra', '/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })
})

describe('a table the lazy route does not own', () => {
  it('does not elect the table the route itself is written in', () => {
    // A feature module that imports anything from the file holding the root table -- a constant,
    // a type -- put that file one hop from the lazy target. The owner search elected the root
    // table, and claiming it out of the root scan took the only entry point into the walk with
    // it: the extractor emitted an empty graph for the whole application.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const TITLE = 'x'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'feat', loadChildren: () => import('./feat/feat.module').then((m) => m.FeatModule) }]`,
        '/app/feat/feat.module.ts': `import { TITLE } from '../app.routes'
export class FeatModule { t = TITLE }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('does not elect a table another route loads, two hops out', () => {
    // The widened search reaches a sibling feature's routing module through a barrel and a
    // feature module. Angular mounts that table under the route that loads it and nowhere else,
    // so adopting it here minted /x/list, an address the application does not have, with an
    // empty soundiness list.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'x', loadChildren: () => import('./x/index').then((m) => m.XModule) },
  { path: 'y', loadChildren: () => import('./y/y-routing.module').then((m) => m.YRoutingModule) },
]`,
        '/app/x/index.ts': `export { XModule } from './x.module'`,
        '/app/x/x.module.ts': `import { YRoutingModule } from '../y/y-routing.module'
export class XModule { y = YRoutingModule }`,
        '/app/y/y-routing.module.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const routes: Routes = [{ path: 'list', component: A }]
export class YRoutingModule {}`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/y/list'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })
})

describe('a subtree reached through a name', () => {
  it('reads a children written as an identifier, under its parent prefix', () => {
    // `children: ADMIN` and `children: [...ADMIN]` are one construct to Angular. The first took
    // only a syntactic array, so the named table was left to the root scan and minted /users.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { ADMIN } from './admin.routes'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'admin', children: ADMIN }]`,
        '/app/admin.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const ADMIN: Routes = [{ path: 'users', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin/users', '/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not mint a spread source that sits in the table’s own file at the root as well', () => {
    // Claims are per file, and claiming this file would remove the table with the helper, so the
    // root scan found the helper array by shape and walked it a second time at the root.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
const EXTRA: Routes = [{ path: 'extra', component: A }]
export const routes: Routes = [{ path: 'home', component: A, children: [...EXTRA] }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/home/extra'])
  })
})

describe('what a lazy route may adopt, after the owner search was widened', () => {
  const app = (extra: string) => `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const TITLE = 'x'
export const routes: Routes = [{ path: 'home', component: A }${extra}]`

  it('does not adopt a table the route reaches only through a type-only import', () => {
    // /y owns the table through its barrel; /x names it in an `import type`, which brings no
    // value into the module and cannot register a route. Following it let /x adopt the table and,
    // because the election was decided in file order, take it from the route it belongs to: the
    // graph held /x/list and not /y/list.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': app(`,
  { path: 'x', loadChildren: () => import('./x/x.module').then((m) => m.XModule) },
  { path: 'y', loadChildren: () => import('./y/index').then((m) => m.YModule) }`),
        '/app/y/index.ts': `export { YModule } from './y.module'`,
        '/app/y/y.module.ts': `import { YRoutingModule } from './y-routing.module'
export class YModule { r = YRoutingModule }`,
        '/app/y/y-routing.module.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const routes: Routes = [{ path: 'list', component: A }]
export interface YShape { a: number }`,
        '/app/x/x.module.ts': `import type { YShape } from '../y/y-routing.module'
export class XModule { s?: YShape }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/y/list'])
  })

  it('refuses a table two routes elect, rather than giving it to whichever was walked first', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': app(`,
  { path: 'x', loadChildren: () => import('./x/x.module').then((m) => m.XModule) },
  { path: 'y', loadChildren: () => import('./y/index').then((m) => m.YModule) }`),
        '/app/y/index.ts': `export { YModule } from './y.module'`,
        '/app/y/y.module.ts': `import { YRoutingModule } from './y-routing.module'
export class YModule { r = YRoutingModule }`,
        '/app/y/y-routing.module.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const routes: Routes = [{ path: 'list', component: A }]
export const Y = 1`,
        '/app/x/x.module.ts': `import { Y } from '../y/y-routing.module'
export class XModule { s = Y }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('does not elect the root table when its registration sits in another file', () => {
    // A file-level test for `RouterModule.forRoot` answered true nowhere in the corpus, because
    // an application as often as not declares its table in app.routes.ts and registers it in
    // app.module.ts. The root table was then elected under a lazy prefix and claimed out of the
    // root scan, which left the walk no entry point and the graph no nodes.
    const registrations: Record<string, string>[] = [
      { '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { routes } from './app.routes'\n@NgModule({ imports: [RouterModule.forRoot(routes)] })\nexport class AppModule {}` },
      { '/app/app.config.ts': `import { provideRouter } from '@angular/router'\nimport { routes } from './app.routes'\nexport const appConfig = { providers: [provideRouter(routes)] }` },
    ]
    for (const registration of registrations) {
      const { graph } = extractGraph(
        inMemory({
          ...registration,
          '/app/app.routes.ts': app(`, { path: 'admin', loadChildren: () => import('./admin/admin.module').then((m) => m.AdminModule) }`),
          '/app/admin/admin.module.ts': `import { TITLE } from '../app.routes'\nexport class AdminModule { t = TITLE }`,
          '/app/a.component.ts': C('<p>a</p>'),
        }),
        '/app',
      )
      expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    }
  })

  it('does not adopt an array a spread already carries under another prefix', () => {
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { EXTRA } from './extra.routes'
export const routes: Routes = [
  { path: 'home', component: A, children: [...EXTRA] },
  { path: 'z', loadChildren: () => import('./z/z.module').then((m) => m.ZModule) },
]`,
        '/app/extra.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const EXTRA: Routes = [{ path: 'extra', component: A }]`,
        '/app/z/z.module.ts': `import { EXTRA } from '../extra.routes'
export class ZModule { e = EXTRA }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/home/extra'])
  })

  it('still reaches a subtree through a tableless module another route loads', () => {
    // The ownership tests refuse the ADOPTION of a table. Applying them to a module that holds
    // none refused it as a waypoint, and the second route lost the whole subtree behind it.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': app(`,
  { path: 'p', loadChildren: () => import('./shared/shared.module').then((m) => m.SharedModule) },
  { path: 'q', loadChildren: () => import('./q/q.module').then((m) => m.QModule) }`),
        '/app/shared/shared.module.ts': `export class SharedModule {}`,
        '/app/q/q.module.ts': `import { SharedModule } from '../shared/shared.module'
import { QRoutingModule } from './q-routing.module'
export class QModule { s = SharedModule; r = QRoutingModule }`,
        '/app/q/q-routing.module.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const routes: Routes = [{ path: 'list', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/q/list'])
  })
})

describe('a table a feature library both provides and lazily loads', () => {
  it('mounts it under the lazy prefix as well as leaving it to the root', () => {
    // alfresco's folder-rules library hands FOLDER_RULES_ROUTES to provideRouter and a route also
    // loads that member lazily, so Angular mounts it at /rules and under /nodes/:nodeId/. Taking
    // every provideRouter array for the application's root table took the second mount away and
    // dropped alfresco's coverage to 26 of 27; the member the route names is what tells this case
    // from a chain that merely reached the root table. Both addresses are asserted: the claim the
    // lazy mount makes used to cover the root one as well, and a graph with only the prefixed
    // address says the application declares no /rules, which makes a link to it a dead one.
    const { graph } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'nodes/:nodeId', children: [{ path: '', loadChildren: () => import('./rules/index').then((m) => m.RULES_ROUTES) }] },
]`,
        '/app/rules/index.ts': `export * from './rules.module'`,
        '/app/rules/rules.module.ts': `import type { Routes } from '@angular/router'
import { provideRouter } from '@angular/router'
import { A } from '../a.component'
export const RULES_ROUTES: Routes = [{ path: 'rules', component: A }]
export function provideRules() { return [provideRouter(RULES_ROUTES)] }`,
        // alfresco's shell calls the factory one file over, which is what makes the root mount
        // real; a factory nothing calls is no evidence that a table is mounted anywhere.
        '/app/app.module.ts': `import { provideRules } from './rules/rules.module'\nexport const config = { providers: [...provideRules()] }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/nodes/:nodeId/rules', '/rules'])
  })
})

describe('a file holding more than one route table', () => {
  it('gives each lazy prefix only the member its own route names', () => {
    // Two routes name two members of one file. Mounting every array the file holds gave each
    // prefix both tables, so the graph held /admin/profile and /settings/users as well --- the
    // cross product of prefix and path, half of which the application mounts nowhere, and with
    // an empty soundiness list, which is the one thing this analysis may never produce.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'admin', loadChildren: () => import('./feature/feature.routes').then((m) => m.ADMIN_ROUTES) },
  { path: 'settings', loadChildren: () => import('./feature/feature.routes').then((m) => m.SETTINGS_ROUTES) },
]`,
        '/app/feature/feature.routes.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const ADMIN_ROUTES: Routes = [{ path: 'users', component: A }]
export const SETTINGS_ROUTES: Routes = [{ path: 'profile', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin/users', '/home', '/settings/profile'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('takes the table the routing module registers with forChild and leaves the two beside it', () => {
    // mifos's users module is this shape: three Routes arrays in one routing module, one of them
    // handed to RouterModule.forChild. Walking all three under /appusers happened to agree with
    // the framework only because two of them declare the same paths.
    const { graph } = extractGraph(
      inMemoryRegistered({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'users', loadChildren: () => import('./users/users.module').then((m) => m.UsersModule) },
]`,
        '/app/users/users.module.ts': `import { RouterModule } from '@angular/router'
import { routes } from './users-routing.module'
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class UsersModule {}`,
        '/app/users/users-routing.module.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const legacyRoutes: Routes = [{ path: 'legacy', component: A }]
export const zitadelRoutes: Routes = [{ path: 'zitadel', component: A }]
export const routes: Routes = [{ path: 'list', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/users/list'])
  })

  it('declares the subtree unread when nothing in the file says which of its tables the prefix gets', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'admin', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) },
]`,
        '/app/feature/feature.module.ts': `import { FEATURE_A, FEATURE_B } from './feature.routes'
@NgModule({ imports: [] })
export class FeatureModule {}`,
        '/app/feature/feature.routes.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
export const FEATURE_A: Routes = [{ path: 'one', component: A }]
export const FEATURE_B: Routes = [{ path: 'two', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })
})

describe('a root table registered in a file of its own', () => {
  it.each([
    ['RouterModule.forRoot', `import { RouterModule } from '@angular/router'\nimport { routes } from './app.routes'\n@NgModule({ imports: [RouterModule.forRoot(routes)] })\nexport class AppModule {}`],
    ['provideRouter', `import { provideRouter } from '@angular/router'\nimport { routes } from './app.routes'\nexport const config = { providers: [provideRouter(routes)] }`],
  ])('is refused to a lazy chain that reaches its file, where %s registers it', (_api, registration) => {
    // The table is not `Routes`-typed, so asking the refusal of the typed arrays alone found
    // none, adopted app.routes.ts for the lazy prefix, and claiming it took the root scan's only
    // entry point with it: the extractor emitted a graph with no nodes at all.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.module.ts': registration,
        '/app/app.routes.ts': `import { A } from './a.component'\nexport const TITLE = 'app'\nexport const routes = [\n  { path: 'home', component: A },\n  { path: 'feature', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) },\n]`,
        '/app/feature/feature.module.ts': `import { TITLE } from '../app.routes'\n@NgModule({ imports: [] })\nexport class FeatureModule { title = TITLE }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
  })

  it('is refused three modules out, where the chain reaches it through two tableless hops', () => {
    const { graph } = extractGraph(
      inMemory({
        '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { routes } from './app.routes'\n@NgModule({ imports: [RouterModule.forRoot(routes)] })\nexport class AppModule {}`,
        '/app/app.routes.ts': `import { A } from './a.component'\nexport const TITLE = 'app'\nexport const routes = [\n  { path: 'home', component: A },\n  { path: 'feature', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) },\n]`,
        '/app/feature/feature.module.ts': `import { SharedModule } from './shared.module'\n@NgModule({ imports: [SharedModule] })\nexport class FeatureModule {}`,
        '/app/feature/shared.module.ts': `import { Deep } from './deep'\n@NgModule({ imports: [] })\nexport class SharedModule { deep = Deep }`,
        '/app/feature/deep.ts': `import { TITLE } from '../app.routes'\nexport const Deep = TITLE`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
  })
})

describe('a subtree handed to a helper', () => {
  it('mounts the table the call carries under the prefix, not at the root', () => {
    // mifos wraps every feature table as `Route.withShell([...])`. Taking only a literal left the
    // named table to the root scan, which minted /users --- an address the application mounts
    // nothing at --- beside the real /admin/users.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { ADMIN } from './admin.routes'
import { withShell } from './shell'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'admin', children: withShell(ADMIN) },
]`,
        '/app/admin.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const ADMIN: Routes = [{ path: 'users', component: A }]`,
        '/app/shell.ts': `import type { Routes } from '@angular/router'\nexport function withShell(inner: Routes): Routes { return inner }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin/users', '/home'])
  })
})

describe('a table chosen between by a condition', () => {
  it('reads the arm the build selects when the condition is a constant the sources fix', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { environment } from './environment'
const modern: Routes = [{ path: 'modern', component: A }]
const legacy: Routes = [{ path: 'legacy', component: A }]
const selected = !environment.legacyEnabled ? modern : legacy
export const routes: Routes = [{ path: 'home', component: A }, { path: 'users', children: selected }]`,
        '/app/environment.ts': `export const environment = { legacyEnabled: false }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/users/modern'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('declares the subtree unread when the condition depends on something the sources do not fix', () => {
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { flags } from './flags'
const modern: Routes = [{ path: 'modern', component: A }]
const legacy: Routes = [{ path: 'legacy', component: A }]
const selected = flags.get('legacy') ? legacy : modern
export const routes: Routes = [{ path: 'home', component: A }, { path: 'users', children: selected }]`,
        '/app/flags.ts': `export const flags = { get: (_k: string) => Math.random() > 0.5 }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })
})

describe('ownership of a table a lazy chain reaches', () => {
  it('refuses a target file holding two tables when the route names no member', () => {
    // `import('./feature/feature.routes')` with no `.then((m) => m.X)` says nothing about which
    // of the file's tables the prefix gets, and the hop search must not go looking for a third:
    // the file the route names is the file, and two tables in it is an unread subtree.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'admin', loadChildren: () => import('./feature/feature.routes') },
]`,
        '/app/feature/feature.routes.ts': `import type { Routes } from '@angular/router'
import { A } from '../a.component'
import { SHARED } from './shared.routes'
export const FEATURE_A: Routes = [{ path: 'one', component: A }]
export const FEATURE_B: Routes = [{ path: 'two', component: A }]
export const used = SHARED`,
        '/app/feature/shared.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from '../a.component'\nexport const SHARED: Routes = [{ path: 'shared', component: A }]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/shared'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('refuses an untyped table a spread already carries under another prefix', () => {
    // The table is not `Routes`-typed, so asking the refusal of the typed arrays alone found none
    // and adopted it: the graph then held /lazy/x as well as the real /a/x, and Angular mounts
    // nothing at the first.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { EXTRA } from './feature/extra'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'a', children: [...EXTRA] },
  { path: 'lazy', loadChildren: () => import('./feature/lazy.module').then((m) => m.LazyModule) },
]`,
        '/app/feature/extra.ts': `import { A } from '../a.component'\nexport const TAG = 'extra'\nexport const EXTRA = [{ path: 'x', component: A }]`,
        '/app/feature/lazy.module.ts': `import { TAG } from './extra'\n@NgModule({ imports: [] })\nexport class LazyModule { tag = TAG }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/a/x', '/home'])
  })
})

describe('a route table an element-level call carries', () => {
  it('mounts the named array the call takes and does not leave it to the root scan', () => {
    // mifos writes every feature table as `Route.withShell(TABLE)` INSIDE the array. Taking only
    // an argument written out in place left TABLE to the root scan, which minted /list at the
    // root beside the real /users/list.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { USERS } from './users.routes'
import { Route } from './route.service'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'users', children: [Route.withShell(USERS)] }]`,
        '/app/users.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const USERS: Routes = [{ path: 'list', component: A }]`,
        '/app/route.service.ts': `import type { Routes } from '@angular/router'\nexport const Route = { withShell: (inner: Routes) => ({ path: '', children: inner }) }`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/users/list'])
  })
})

describe('a subtree under a named outlet', () => {
  it('mints no screen at the primary address for a child of a named-outlet route', () => {
    // alfresco's viewer sits under `outlet: 'viewer'`, so Angular reaches its children as
    // (viewer:view/:nodeId) and answers /view/:nodeId with the catch-all --- which a navigation
    // to the built application confirms. Testing only the route's own outlet minted two nodes at
    // addresses the application mounts nothing at.
    const { graph } = extractGraph(
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: '', outlet: 'viewer', children: [{ path: 'view/:nodeId', component: A, children: [{ path: 'pane', component: A }] }] },
]`,
        '/app/a.component.ts': C('<p>a</p>'),
      }),
      '/app',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
  })
})

describe('a redirect on a named outlet', () => {
  it('registers no redirect at the primary address', () => {
    // `{ path: 'old', outlet: 'aux', redirectTo }` is reached as (aux:old) and never as /old, so
    // a link to /old is answered by the catch-all and not by this redirect. The redirect was
    // registered before the outlet was read, so /old entered the redirect table at the primary
    // address: the link drew a must edge to the redirect's destination, and following it
    // swallowed the dead-link note the site deserves. An outlet is inherited, so the same holds
    // for a `redirectTo` anywhere below a named-outlet route.
    const fixture = (route: string) =>
      inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'home', component: A },
  { path: 'new', component: A },
  ${route},
]`,
        '/app/a.component.ts': C('<a routerLink="/old">o</a>'),
      })
    for (const route of [
      `{ path: 'old', redirectTo: '/new', outlet: 'aux' }`,
      `{ path: '', outlet: 'viewer', children: [{ path: 'old', redirectTo: '/new' }] }`,
    ]) {
      const { graph, soundiness } = extractGraph(fixture(route), '/app')
      expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/new'])
      expect(graph.edges.filter((e) => e.modality === 'must')).toHaveLength(0)
      expect(soundiness.filter((n) => n.kind === 'unresolved-target').length).toBeGreaterThan(0)
    }
  })
})

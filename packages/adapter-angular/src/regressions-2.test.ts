import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { isInsideDir } from './resolve'

function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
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

/**
 * Cases a red-team panel reproduced against this adapter. Each one made the graph claim a
 * destination the source does not have, which is the one thing a must edge may never do.
 */
describe('adapter regressions — a wrong destination is worse than none', () => {

  /** One backslash, so a fixture reads as the characters the generated file holds and not as a string literal's escapes. */
  const BS = '\\'

  /**
   * A project whose component keeps its template in an external html file, so that a link's
   * `loc` is a line of that file. The routes end in a `**` redirect unless told otherwise.
   */
  const externalTemplate = (html: string, wildcard = true): Project =>
    inMemory({
      '/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [\n  { path: 'home', component: A },${wildcard ? "\n  { path: '**', redirectTo: 'home' }," : ''}\n]`,
      '/a.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], standalone: true, templateUrl: './a.component.html' })\nexport class A { dyn = Math.random() > 0.5 ? '/x' : '/y' }`,
      '/a.component.html': html,
    })

  it('narrows the one-argument call it follows to a freeze, so a call that builds an object is not read as its argument', () => {
    // `Object.assign(this, rename({ next: [...] }))` writes `dest`, not `next`. Following any
    // one-argument call read the argument's keys as the written names, left `dest` looking
    // unwritten, and drew a must edge to the stale initializer.
    const src = (write: string): Project =>
      inMemory({
        '/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: '', component: A }, { path: 'home', component: A }, { path: 'away', component: A }]`,
        '/table.ts': `export const table = { home: { routerLink: ['/home'] } }`,
        '/a.component.ts': `import { Component } from '@angular/core'\nimport { table } from './table'\nconst rename = (o: any) => ({ dest: o.next })\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], standalone: true, template: '<a [routerLink]="dest">go</a>' })\nexport class A { readonly dest = table.home.routerLink; ngOnInit() { ${write} } }`,
      })
    const mustHome = (write: string): number => extractGraph(src(write), '/').graph.edges.filter((e) => e.modality === 'must' && e.to === 'n_home').length
    expect(mustHome("Object.assign(this, rename({ next: ['/away'] }))")).toBe(0)
    // A freeze hands its argument back unchanged, so the keys it carries are the keys written.
    expect(mustHome("Object.assign(this, Object.freeze({ dest: ['/away'] }))")).toBe(0)
    expect(mustHome('')).toBeGreaterThan(0)
  })

  it('still reads a route table written Object.freeze({...})', () => {
    const { graph } = extractGraph(
      inMemory({
        '/routes.ts': `export const AuthRoute = Object.freeze({ Login: 'login' })`,
        '/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nimport { AuthRoute } from './routes'\nexport const routes: Routes = [{ path: AuthRoute.Login, component: A }]`,
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.route)).toEqual(['/login'])
  })

  it('does not mint a route from a sibling application whose directory name extends the measured one', () => {
    const files = {
      '/ws/apps/web/src/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'home', component: A }]`,
      '/ws/apps/web/src/a.component.ts': C('<p>a</p>'),
      '/ws/apps/web-extension/src/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'popup', component: A }]`,
      '/ws/apps/web-extension/src/a.component.ts': C('<p>a</p>'),
    }
    expect(extractGraph(inMemory(files), '/ws/apps/web').graph.nodes.map((n) => n.route)).toEqual(['/home'])
  })

  it('tests a project boundary on a path boundary and not on a string prefix', () => {
    expect(isInsideDir('/ws/apps/web/src/a.ts', '/ws/apps/web')).toBe(true)
    expect(isInsideDir('/ws/apps/web/src/a.ts', '/ws/apps/web/')).toBe(true)
    expect(isInsideDir('/ws/apps/web-extension/src/a.ts', '/ws/apps/web')).toBe(false)
    expect(isInsideDir('/ws/apps/browser/src/a.ts', '/ws/apps/web')).toBe(false)
    expect(isInsideDir('/a.ts', '/')).toBe(true)
  })

  it('reads a route path written as a template over constant strings, and refuses one with a span it cannot read', () => {
    // bitwarden declares `:vaultId/${MY_ITEMS_ROUTE}` where the constant is a plain exported
    // string; with no branch for a template with substitutions the three routes written that
    // way were unreadable, and its node coverage read as complete while they were missing.
    const { graph, soundiness } = extractGraph(
      inMemory({
        '/consts.ts': `export const MY_ITEMS_ROUTE = 'my-items'\nexport const SHARED = 'shared-folders'`,
        '/opaque.ts': `export const opaque = { thing: () => String(Math.random()) }`,
        '/app.routes.ts': 'import type { Routes } from \'@angular/router\'\nimport { A } from \'./a.component\'\nimport { MY_ITEMS_ROUTE, SHARED } from \'./consts\'\nimport { opaque } from \'./opaque\'\nexport const routes: Routes = [\n  { path: `:vaultId/${MY_ITEMS_ROUTE}`, component: A },\n  { path: `:vaultId/${SHARED}/:collectionId`, component: A },\n  { path: `:vaultId/${opaque.thing()}`, component: A },\n  { path: `plain`, component: A },\n]',
        '/a.component.ts': C('<p>a</p>'),
      }),
      '/',
    )
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/:vaultId/my-items', '/:vaultId/shared-folders/:collectionId', '/plain'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it.each([
    ['a spec', { '/ws/apps/web/src/harness.spec.ts': `import { RouterModule } from '@angular/router'\nRouterModule.forRoot([{ path: 'x', loadChildren: () => import('./admin/admin.module').then((m) => m.AdminModule) }])` }],
    ['a sibling application outside the measured directory', { '/ws/apps/other/src/other.routes.ts': `import type { Routes } from '@angular/router'\nexport const routes: Routes = [{ path: 'y', loadChildren: () => import('apps/web/src/admin/admin.module').then((m) => m.AdminModule) }]` }],
  ])('does not let %s that names a route table claim it away from the root scan', (_name, claimant) => {
    // admin.module mounts ADMIN_ROUTES eagerly by identifier, so only the root scan sees that array; a lazy site the walk never visits must not remove it.
    const project = inMemory({
      '/ws/apps/web/src/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { A } from './a.component'\nimport { AdminModule } from './admin/admin.module'\n@NgModule({ imports: [AdminModule, RouterModule.forRoot([{ path: 'home', component: A }])] })\nexport class AppModule {}`,
      '/ws/apps/web/src/a.component.ts': C('<a routerLink="/admin">admin</a>'),
      '/ws/apps/web/src/admin/admin.module.ts': `import { RouterModule } from '@angular/router'\nimport { ADMIN_ROUTES } from './admin.routes'\n@NgModule({ imports: [RouterModule.forChild(ADMIN_ROUTES)] })\nexport class AdminModule {}`,
      '/ws/apps/web/src/admin/admin.routes.ts': `import type { Routes } from '@angular/router'\nimport { D } from './d.component'\nexport const ADMIN_ROUTES: Routes = [{ path: 'admin', component: D }]`,
      '/ws/apps/web/src/admin/d.component.ts': C('<p>d</p>'),
      ...claimant,
    })
    project.compilerOptions.set({ baseUrl: '/ws' })
    const { graph, soundiness } = extractGraph(project, '/ws/apps/web')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin', '/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set' || n.kind === 'unresolved-target')).toEqual([])
  })

  it('does not let a decorator spread of a list of classes claim the file that declares it away from the root scan', () => {
    // SHARED is a list of classes with no route in it; the file that declares it also holds a table nothing else claims.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { A } from './a.component'\nimport { EXTRA_ROUTES } from './shared'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }]), RouterModule.forChild(EXTRA_ROUTES)] })\nexport class AppModule {}`,
      '/app/a.component.ts': `import { Component } from '@angular/core'\nimport { SHARED } from './shared'\nimport { RouterLink } from '@angular/router'; @Component({ standalone: true, imports: [RouterLink, ...SHARED], template: '<p>a</p>' })\nexport class A {}`,
      '/app/shared.ts': `import type { Routes } from '@angular/router'\nimport { D } from './d.component'\nexport const SHARED = [D]\nexport const EXTRA_ROUTES: Routes = [{ path: 'extra', component: D }]`,
      '/app/d.component.ts': C('<p>d</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/extra', '/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  const ONE_UNPLACED = '1 claimed route file(s) placed under no prefix could not be read, so the declared route set is a lower bound and no claim that a path is undeclared holds'

  const adminApp = {
    '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { A } from './a.component'\nimport { AdminModule } from './admin/admin.module'\n@NgModule({ imports: [AdminModule, RouterModule.forRoot([{ path: 'home', component: A }])] })\nexport class AppModule {}`,
    '/app/a.component.ts': C('<a routerLink="/admin">admin</a>'),
    '/app/admin/admin.module.ts': `import { RouterModule } from '@angular/router'\nimport { ADMIN_ROUTES } from './admin.routes'\n@NgModule({ imports: [RouterModule.forChild(ADMIN_ROUTES)] })\nexport class AdminModule {}`,
    '/app/admin/admin.routes.ts': `import type { Routes } from '@angular/router'\nimport { D } from './d.component'\nexport const ADMIN_ROUTES: Routes = [{ path: 'admin', component: D }]`,
    '/app/admin/d.component.ts': C('<p>d</p>'),
  }

  it.each([
    ['a loadChildren inside an array a function returns', { '/app/factory.ts': `import type { Routes } from '@angular/router'\nexport function makeRoutes(): Routes {\n  return [{ path: 'x', loadChildren: () => import('./admin/admin.module').then((m) => m.AdminModule) }]\n}` }],
    ['a loadChildren in an object no array holds', { '/app/menu.ts': `export const ENTRY = { path: 'x', loadChildren: () => import('./admin/admin.module').then((m) => m.AdminModule) }` }],
    ['a spread of the table inside an array a function returns', { '/app/spreader.ts': `import type { Routes } from '@angular/router'\nimport { ADMIN_ROUTES } from './admin/admin.routes'\nexport function all(): Routes {\n  return [...ADMIN_ROUTES]\n}` }],
  ])('declares the table unplaced when %s claims it and the walk never reaches the site', (_name, claimant) => {
    // The claim keeps ADMIN_ROUTES out of the root scan and no walk places it, so /admin is in no route set and the set says it is a lower bound.
    const project = inMemory({ ...adminApp, ...claimant })
    project.compilerOptions.set({ baseUrl: '/' })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set').map((n) => n.detail)).toEqual([ONE_UNPLACED])
  })

  it.each([
    ['a string', `'/home'`],
    ['a function', `() => '/home'`],
  ])('declares the table unplaced when its only route is a redirect to %s', (_name, to) => {
    // The redirect declares /admin wherever it sends it, so a target the reader cannot fix loses that address from the route set as surely as one it can.
    const project = inMemory({
      ...adminApp,
      '/app/admin/admin.routes.ts': `import type { Routes } from '@angular/router'\nexport const ADMIN_ROUTES: Routes = [{ path: 'admin', redirectTo: ${to} }]`,
      '/app/menu.ts': `export const ENTRY = { path: 'x', loadChildren: () => import('./admin/admin.module').then((m) => m.AdminModule) }`,
    })
    project.compilerOptions.set({ baseUrl: '/' })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set').map((n) => n.detail)).toEqual([ONE_UNPLACED])
  })

  it('reads a lazy module whose loadChildren sits in an arrow-returned array that a call spreads', () => {
    // The spread branch used to refuse a call, so the lazy site inside the array viewRoutes()
    // returns was never walked while the pre-pass still claimed its target --- the file was then
    // reported as placed under no prefix, a declared loss where the literal was one hop away.
    // A builder that takes no argument carries its table in what it returns, and that is read.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nimport { viewRoutes } from './view.routes'\nexport const routes: Routes = [{ path: 'home', component: A, children: [...viewRoutes()] }]`,
      '/app/view.routes.ts': `import type { Routes } from '@angular/router'\nexport const viewRoutes = (): Routes => [{ path: 'view', loadChildren: () => import('./viewer/viewer.routes').then((m) => m.VIEWER) }]`,
      '/app/viewer/viewer.routes.ts': `import type { Routes } from '@angular/router'\nimport { V } from './v.component'\nexport const VIEWER: Routes = [{ path: 'pane', component: V }]`,
      '/app/viewer/v.component.ts': C('<p>v</p>'),
      '/app/a.component.ts': C('<p>a</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/home/view/pane'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not count a claimed file the root scan would mint nothing from as a route file the walk missed', () => {
    // plain.module declares no route array, so skipping it from the root scan loses no route and the note, which counts files the root scan would have minted from, has nothing to count.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'\nimport { A } from './a.component'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }])] })\nexport class AppModule {}`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/factory.ts': `import type { Routes } from '@angular/router'\nexport function makeRoutes(): Routes {\n  return [{ path: 'x', loadChildren: () => import('./plain.module').then((m) => m.PlainModule) }]\n}`,
      '/app/plain.module.ts': `export class PlainModule {}`,
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set' && /claimed route file/.test(n.detail))).toEqual([])
  })

  it.each([
    ['a loadChildren in a root-scanned array', { '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'home', component: A }, { path: 'admin-area', loadChildren: () => import('./admin/admin.routes').then((m) => m.ADMIN_ROUTES) }]` }, ['/admin-area/admin', '/home']],
    ['a spread inside a root-scanned route', { '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nimport { ADMIN_ROUTES } from './admin/admin.routes'\nexport const routes: Routes = [{ path: 'home', component: A, children: [...ADMIN_ROUTES] }]` }, ['/home', '/home/admin']],
  ])('records %s as placed, so a claim the walk follows is not declared', (_name, root, routes) => {
    // The claimed table is walked under a prefix here, which is the one outcome that needs no note.
    const project = inMemory({
      ...root,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/admin/admin.routes.ts': adminApp['/app/admin/admin.routes.ts'],
      '/app/admin/d.component.ts': C('<p>d</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(routes)
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not mint a second unprefixed node when the spread array carries its routes one spread deeper', () => {
    // The walk recurses into whatever array a spread resolves to, so a claim that tests only the
    // array's own shape drops the claim while the walk still mints under the prefix, and the root
    // scan, no longer suppressed, mints the same routes again at the root -- with a must edge from
    // a stale link into one of them, at an address the application does not mount.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { featureRoutes } from './feature'
export const routes: Routes = [{ path: 'admin', component: A, children: [...featureRoutes] }]`,
      '/app/feature.ts': `import { U } from './u.component'
const core = [{ path: 'users', component: U }]
export const featureRoutes = [...core]`,
      '/app/a.component.ts': C('<a routerLink="/users">stale</a>'),
      '/app/u.component.ts': C('<p>u</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin', '/admin/users'])
    expect(graph.edges.filter((e) => e.modality === 'must')).toEqual([])
  })

  it('does not declare a loss when the only claimant of a spec file is unreachable', () => {
    // The root scan skips specs unconditionally, so no claim caused the absence and nothing was lost.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'
import { A } from './a.component'
@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }])] })
export class AppModule {}`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/factory.ts': `import type { Routes } from '@angular/router'
export function makeRoutes(): Routes {
  return [{ path: 'x', loadChildren: () => import('./demo.spec').then((m) => m.DEMO) }]
}`,
      '/app/demo.spec.ts': `import type { Routes } from '@angular/router'
import { D } from './d.component'
export const DEMO: Routes = [{ path: 'demo', component: D }]`,
      '/app/d.component.ts': C('<p>d</p>'),
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not declare a loss when the claimed file holds a route-shaped array the root scan would mint nothing from', () => {
    // A menu config carries `path` with no component, so the root scan would have minted no node
    // from it: a shape test counts it as a lost route table, and the false note voids every
    // dead-link claim the application carries.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'
import { A } from './a.component'
@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }])] })
export class AppModule {}`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/factory.ts': `import type { Routes } from '@angular/router'
export function makeRoutes(): Routes {
  return [{ path: 'x', loadChildren: () => import('./feature/menu').then((m) => m.MENU) }]
}`,
      '/app/feature/menu.ts': `export const MENU = [{ path: 'dashboard', label: 'D' }, { path: 'reports', label: 'R' }]`,
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('reads a route table reached from two parents under both prefixes, not once', () => {
    // The cycle guard holds the arrays on the CURRENT descent. One kept across siblings is a
    // visited set, and a visited set refuses the second parent: it cost mifos a third of its
    // routes in an unreleased build, silently and with no note.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { SHARED } from './shared.routes'
export const routes: Routes = [{ path: 'one', component: A, children: [...SHARED] }, { path: 'two', component: A, children: [...SHARED] }]`,
      '/app/shared.routes.ts': `import type { Routes } from '@angular/router'
import { S } from './s.component'
export const SHARED: Routes = [{ path: 'leaf', component: S }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/s.component.ts': C('<p>s</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/one', '/one/leaf', '/two', '/two/leaf'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it.each([
    ['a lazy hop', {
      '/app/feature-a/a.routes.ts': `import type { Routes } from '@angular/router'
export const A_ROUTES: Routes = [{ path: 'ay', loadChildren: () => import('../feature-b/b.routes').then((m) => m.B_ROUTES) }]`,
      '/app/feature-b/b.routes.ts': `import type { Routes } from '@angular/router'
export const B_ROUTES: Routes = [{ path: 'bee', loadChildren: () => import('../feature-a/a.routes').then((m) => m.A_ROUTES) }]`,
    }],
    ['a spread', {
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B_ROUTES } from './feature-b/b.routes'
export const routes: Routes = [{ path: 'home', component: A, children: [...B_ROUTES] }]`,
      '/app/feature-a/a.routes.ts': `import { B_ROUTES } from '../feature-b/b.routes'
export const A_ROUTES = [...B_ROUTES]`,
      '/app/feature-b/b.routes.ts': `import { A_ROUTES } from '../feature-a/a.routes'
export const B_ROUTES = [...A_ROUTES]`,
    }],
  ])('does not run out of stack when two route tables reach each other through %s', (_name, files) => {
    // Walking such a pair mounts each table under an ever longer prefix until the stack ends,
    // which is a crash and not a reading of the application.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [{ path: 'home', component: A }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      ...files,
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
  })

  it('does not declare a loss for a claimed file the root scan would never have visited anyway', () => {
    // The claimed file is outside the measured application, which collectRoutes excludes from the
    // root scan on its own, so the claim removed nothing and the route set is not a lower bound.
    const project = inMemory({
      '/ws/apps/web/src/app.module.ts': `import { RouterModule } from '@angular/router'
import { A } from './a.component'
@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }])] })
export class AppModule {}`,
      '/ws/apps/web/src/a.component.ts': C('<p>a</p>'),
      '/ws/apps/web/src/factory.ts': `import type { Routes } from '@angular/router'
export function makeRoutes(): Routes {
  return [{ path: 'x', loadChildren: () => import('@lib/other.routes').then((m) => m.OTHER) }]
}`,
      '/ws/lib/other.routes.ts': `import type { Routes } from '@angular/router'
import { D } from './d.component'
export const OTHER: Routes = [{ path: 'other', component: D }]`,
      '/ws/lib/d.component.ts': C('<p>d</p>'),
    })
    project.compilerOptions.set({ baseUrl: '/ws', paths: { '@lib/*': ['lib/*'] } })
    const { graph, soundiness } = extractGraph(project, '/ws/apps/web')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not declare a loss for a claimed file whose routes the graph already holds', () => {
    // Every address the claimed table declares is already in the graph at the same node id, so
    // the root scan would have minted nothing new and no address is missing from the route set.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'
import { A } from './a.component'
@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }])] })
export class AppModule {}`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/factory.ts': `import type { Routes } from '@angular/router'
export function makeRoutes(): Routes {
  return [{ path: 'x', loadChildren: () => import('./dup.routes').then((m) => m.DUP) }]
}`,
      '/app/dup.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const DUP: Routes = [{ path: 'home', component: A }]`,
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not let a menu one spread deep claim the file that also declares a real table', () => {
    // NAV spreads BASE, whose entries carry `path` and no component, so the walk mints nothing
    // from it. Claiming on the array's SHAPE took menu.ts out of the root scan all the same, and
    // SETTINGS_ROUTES, declared in the same file, went with it.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [{ path: 'home', component: A }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/tabs.component.ts': `import { Component } from '@angular/core'
import { NAV } from './feature/menu'
@Component({ standalone: true, template: '<p>tabs</p>' })
export class Tabs { readonly tabs = [...NAV] }`,
      '/app/feature/base.ts': `export const BASE = [{ path: 'dashboard', label: 'D' }, { path: 'reports', label: 'R' }]`,
      '/app/feature/menu.ts': `import type { Routes } from '@angular/router'
import { F } from './f.component'
import { BASE } from './base'
export const NAV = [...BASE]
export const SETTINGS_ROUTES: Routes = [{ path: 'settings', component: F }]`,
      '/app/feature/f.component.ts': C('<p>f</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/settings'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('claims a spread array that carries only a redirect, so the redirect is not registered at the root', () => {
    // A redirect-only route mints no node and still PLACES a redirect. Refusing the claim gave
    // the file back to the root scan, which registered /settings -> /account at the root, and a
    // stale link to /settings then resolved through it into a must edge the source does not have.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { Admin } from './admin.component'
import { Account } from './account.component'
import { LEGACY } from './legacy'
export const routes: Routes = [{ path: 'admin', component: Admin, children: [...LEGACY] }, { path: 'account', component: Account }]`,
      '/app/legacy.ts': `export const LEGACY = [{ path: 'settings', redirectTo: '/account' }]`,
      '/app/admin.component.ts': C('<a routerLink="/settings">s</a>'),
      '/app/account.component.ts': C('<p>acct</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/account', '/admin'])
    expect(graph.edges.filter((e) => e.modality === 'must')).toEqual([])
  })

  it('does not mark a file placed because the walk entered a spread of an array that places nothing', () => {
    // shared.ts holds a menu and a real table. The menu spread let the walk mark the FILE placed,
    // so the table claimed in it lost its declaration while still missing from the route set.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { MENU } from './feature/shared'
export const routes: Routes = [{ path: 'home', component: A, children: [...MENU] }, { path: 'feat', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/feature/shared.ts': `import { G } from './g.component'
export const MENU = [{ path: 'dashboard', label: 'D' }]
export const SETTINGS = [{ path: 'settings', component: G }]`,
      '/app/feature/feature.module.ts': `import { SETTINGS } from './shared'
import { FeatureRoutingModule } from './feature-routing.module'
export class FeatureModule {}`,
      '/app/feature/feature-routing.module.ts': `import type { Routes } from '@angular/router'
import { G } from './g.component'
export const featureRoutes: Routes = [{ path: 'inner', component: G }]`,
      '/app/feature/g.component.ts': C('<p>g</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/feat/inner', '/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('reads a route whose keys are quoted, so the link into it is not published as dead', () => {
    // ts-morph's getProperty compares against getName(), which keeps a quoted key's quotes, so
    // the route was neither minted nor counted unreadable and the route set claimed a
    // completeness it did not have.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { X as A } from './a.component'
import { X as Q } from './q.component'
export const routes: Routes = [{ path: 'home', component: A }, { "path": 'quoted', "component": Q }]`,
      '/app/a.component.ts': C('<a routerLink="/quoted">q</a>'),
      '/app/q.component.ts': C('<p>q</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/quoted'])
    expect(graph.edges.map((e) => `${e.from}->${e.to}:${e.modality}`)).toContain('n_home->n_quoted:must')
  })

  it('declares a claimed file of redirects the walk never placed', () => {
    // The probe compares node ids, and a redirect mints none, so a table of redirects that the
    // claim took out of the root scan and no walk placed would be lost without a word.
    const project = inMemory({
      '/app/app.module.ts': `import { RouterModule } from '@angular/router'
import { A } from './a.component'
@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: A }])] })
export class AppModule {}`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/factory.ts': `import type { Routes } from '@angular/router'
export function makeRoutes(): Routes {
  return [{ path: 'x', loadChildren: () => import('./legacy.routes').then((m) => m.LEGACY) }]
}`,
      '/app/legacy.routes.ts': `import type { Routes } from '@angular/router'
export const LEGACY: Routes = [{ path: 'old', redirectTo: '/home' }]`,
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('declares the subtree when a loadChildren specifier is not a literal', () => {
    // A template specifier yields neither a module nor an identifier target, so the branch that
    // declares an unreadable subtree was skipped and the whole feature left the route set in
    // silence -- including its own catch-all, which the root scan then reads as the
    // application's.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
const which = 'feat'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'feat', loadChildren: () => import('./' + which + '/feat.routes').then((m) => m.FEAT) }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/feat/feat.routes.ts': `import type { Routes } from '@angular/router'
import { I } from './i.component'
export const FEAT: Routes = [{ path: 'inner', component: I }]`,
      '/app/feat/i.component.ts': C('<p>i</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
    // The note is the whole of what is gained here. The pre-pass cannot claim the target either,
    // for the same reason, so the root scan still reads the feature table unprefixed and /inner
    // is minted at an address the application does not mount -- the unclaimed-top-level-`Routes`
    // declared over-approximation, which only a readable specifier would close.
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/inner'])
  })

  it('does not read a computed route key by its spelling', () => {
    // `{ [path]: 'ghost' }` where `const path = 'redirectTo'` declares a redirect, not an
    // address. Stripping the brackets off the key's text read it as a route and minted a node
    // and a must edge at /ghost, which the application never mounts.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B } from './b.component'
const path = 'redirectTo'
export const routes: Routes = [{ path: 'home', component: A }, { [path]: 'ghost', component: B }]`,
      '/app/a.component.ts': C('<a routerLink="/ghost">z</a>'),
      '/app/b.component.ts': C('<p>b</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(graph.edges.filter((e) => e.modality === 'must')).toEqual([])
  })

  it('reads a computed route key fixed to a string constant', () => {
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B } from './b.component'
const KEY = 'path'
export const routes: Routes = [{ path: 'home', component: A }, { [KEY]: 'real', component: B }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/b.component.ts': C('<p>b</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/real'])
  })

  it('does not declare a loss for a claimed file whose redirects the graph already registers', () => {
    // The probe counts a redirect the root scan would register, which it must; counting one the
    // graph already has at the same address declares a loss where none happened.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'old', redirectTo: '/home' }]`,
      '/app/a.component.ts': C('<a routerLink="/old">o</a>'),
      '/app/factory.ts': `import type { Routes } from '@angular/router'
import { LEGACY } from './legacy'
export function makeRoutes(): Routes { return [...LEGACY] }`,
      '/app/legacy.ts': `export const LEGACY = [{ path: 'old', redirectTo: '/home' }]`,
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it.each([
    ['an empty children array', `export const MENU = [{ path: 'dashboard', children: [] }]`],
    ['a redirectTo the walk cannot read', `const TARGET = buildTarget()\nexport const MENU = [{ path: 'dashboard', redirectTo: TARGET }]`],
  ])('declares the claimed table when the spread array places nothing despite %s', (_name, menu) => {
    // The array has the shape of routes and places nothing, so marking its file placed on shape
    // hid a real table claimed in the same file.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { MENU } from './feature/shared'
export const routes: Routes = [{ path: 'home', component: A, children: [...MENU] }, { path: 'feat', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/feature/shared.ts': `import { G } from './g.component'
${menu}
export const SETTINGS = [{ path: 'settings', component: G }]`,
      '/app/feature/feature.module.ts': `import { FeatureRoutingModule } from './feature-routing.module'
import { SETTINGS } from './shared'
export class FeatureModule {}`,
      '/app/feature/feature-routing.module.ts': `import type { Routes } from '@angular/router'
import { G } from './g.component'
export const featureRoutes: Routes = [{ path: 'inner', component: G }]`,
      '/app/feature/g.component.ts': C('<p>g</p>'),
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('does not let a named-outlet route take the primary address from its sibling', () => {
    // A route on a named outlet is reached as `(aux:path)`, never at the primary address, so it
    // is no element of S. Minting it let it win the address by being declared first, and the
    // graph named Side where the application renders Main -- a wrong component, silently.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { Side } from './side.component'
import { Main } from './main.component'
export const routes: Routes = [{ path: 'home', component: A }, { path: 'detail', children: [{ path: '', component: Side, outlet: 'aux' }, { path: '', component: Main }] }]`,
      '/app/a.component.ts': C('<a routerLink="/detail">d</a>'),
      '/app/side.component.ts': `import { Component } from '@angular/core'
@Component({ standalone: true, template: '<p>side</p>' })
export class Side {}`,
      '/app/main.component.ts': `import { Component } from '@angular/core'
@Component({ standalone: true, template: '<p>main</p>' })
export class Main {}`,
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => `${n.route}=${n.label}`).sort()).toEqual(['/detail=Main', '/home=A'])
  })

  it('does not read a computed key from a binding that is reassigned', () => {
    // `let K = 'path'; K = 'redirectTo'` is not fixed to its initializer. Reading it as one
    // minted a node and a must edge at /ghost, which the application does not mount.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B } from './b.component'
let K = 'path'
K = 'redirectTo'
export const routes: Routes = [{ path: 'home', component: A }, { [K]: 'ghost', component: B }]`,
      '/app/a.component.ts': C('<a routerLink="/ghost">z</a>'),
      '/app/b.component.ts': C('<p>b</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(graph.edges.filter((e) => e.modality === 'must')).toEqual([])
  })

  it.each([
    ['an enum member', `enum E { path = 'path' }`, `[E.path]`],
    ['an identifier chain', `const BASE = 'path'\nconst K = BASE`, `[K]`],
    ['a call', `const mk = () => 'path'`, `[mk()]`],
  ])('declares a record whose key comes from %s', (_name, pre, key) => {
    // Vue declared these and Angular was silent, because its keyUnreadable was exported and
    // never called. A key the reader cannot fix to a string may be a path it cannot see.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B } from './b.component'
${pre}
export const routes: Routes = [{ path: 'home', component: A }, { ${key}: 'x', component: B }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/b.component.ts': C('<p>b</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route)).toEqual(['/home'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('declares a record whose path is given by an accessor', () => {
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B } from './b.component'
export const routes: Routes = [{ path: 'home', component: A }, { get path() { return 'x' }, component: B }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/b.component.ts': C('<p>b</p>'),
    })
    const { soundiness } = extractGraph(project, '/app')
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toHaveLength(1)
  })

  it('reads a computed key written in parentheses, and says nothing about a benign accessor', () => {
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { B } from './b.component'
export const routes: Routes = [{ path: 'home', component: A }, { [('path')]: 'x', component: B, get data() { return {} } }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/b.component.ts': C('<p>b</p>'),
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/home', '/x'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })

  it('does not declare a loss when the spread places an address a sibling already holds', () => {
    // The walk read shared.ts through the spread and placed /admin/users, which the sibling had
    // already taken. Measuring placement as growth of the node map saw nothing, so the file was
    // called unplaced and the route set was declared a lower bound it is not.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { A } from './a.component'
import { U } from './u.component'
import { SHARED } from './feature/shared'
export const routes: Routes = [{ path: 'admin', component: A, children: [{ path: 'users', component: U }, ...SHARED] }, { path: 'feat', loadChildren: () => import('./feature/feature.module').then((m) => m.FeatureModule) }]`,
      '/app/a.component.ts': C('<p>a</p>'),
      '/app/u.component.ts': C('<p>u</p>'),
      '/app/feature/shared.ts': `import { U } from '../u.component'
export const SHARED = [{ path: 'users', component: U }]`,
      '/app/feature/feature.module.ts': `import { FeatureRoutingModule } from './feature-routing.module'
import { SHARED } from './shared'
export class FeatureModule {}`,
      '/app/feature/feature-routing.module.ts': `import type { Routes } from '@angular/router'
import { U } from '../u.component'
export const featureRoutes: Routes = [{ path: 'inner', component: U }]`,
    })
    const { graph, soundiness } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/admin', '/admin/users', '/feat/inner'])
    expect(soundiness.filter((n) => n.kind === 'incomplete-route-set')).toEqual([])
  })
})

describe('a lazy module whose routing module is two hops away', () => {
  it('mounts a barrel-named module’s routing module under the lazy prefix', () => {
    // bitwarden's oss-routing names `ReportsModule` through the `./dirt/reports` barrel, and that
    // module imports `ReportsRoutingModule`, which is where the table lives. The owner lookup
    // stopped one hop from the barrel, found no table, and left the routing module to the root
    // scan, which minted `/breach-report` -- an address the application does not mount, under a
    // prefix the running router puts at `/reports/breach-report`.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { ReportsModule } from './reports'
export const routes: Routes = [{ path: 'reports', loadChildren: () => ReportsModule }]`,
      '/app/reports/index.ts': `export * from './reports.module'`,
      '/app/reports/reports.module.ts': `import { ReportsRoutingModule } from './reports-routing.module'
export class ReportsModule { r = ReportsRoutingModule }`,
      '/app/reports/reports-routing.module.ts': `import type { Routes } from '@angular/router'
import { B } from './breach.component'
export const routes: Routes = [{ path: 'breach-report', component: B }]`,
      '/app/reports/breach.component.ts': C('<p>breach</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/reports/breach-report'])
  })

  it('mounts a dynamically imported barrel’s routing module under the lazy prefix', () => {
    // The same two hops with the shape bitwarden's organization routing uses: a dynamic import of
    // the barrel, then `.then((m) => m.MembersModule)`.
    const project = inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
export const routes: Routes = [{ path: 'members', loadChildren: () => import('./members').then((m) => m.MembersModule) }]`,
      '/app/members/index.ts': `export * from './members.module'`,
      '/app/members/members.module.ts': `import { MembersRoutingModule } from './members-routing.module'
export class MembersModule { r = MembersRoutingModule }`,
      '/app/members/members-routing.module.ts': `import type { Routes } from '@angular/router'
import { S } from './sponsored.component'
export const routes: Routes = [{ path: 'sponsored-families', component: S }]`,
      '/app/members/sponsored.component.ts': C('<p>sponsored</p>'),
    })
    const { graph } = extractGraph(project, '/app')
    expect(graph.nodes.map((n) => n.route).sort()).toEqual(['/members/sponsored-families'])
  })
})

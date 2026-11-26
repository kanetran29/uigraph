// The blocking findings of the review of fcf896a (24 Nov), each kept as the fixture that showed it.
// B1/B1b: a registration outside the application directory counts only where the application's
// reference reaches it (H3, narrowed). B2: once one counts, only the files of the lazy tree below the
// mounted tables vote in the owner election. M: a readonly static whose class escapes is read at may.
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/** A standalone component class `n` with a one-line template. */
const C = (n: string) => `import { Component } from '@angular/core'\n@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, template: '<p>${n}</p>' })\nexport class ${n} {}`
const PATHS = { '@lib/f': ['libs/f/src/index.ts'], '@lib/f/public': ['libs/f/src/public.ts'], '@lib/shell': ['libs/shell/src/index.ts'], '@lib/util': ['libs/util/src/index.ts'] }
const COMPS = { '/ws/apps/web/src/home.ts': C('Home'), '/ws/libs/f/src/lib/list.ts': C('List'), '/ws/libs/shell/src/lib/sh.ts': C('Sh'), '/ws/libs/util/src/lib/t.ts': C('T'), '/ws/apps/admin/src/adm.ts': C('Adm') }
/** The web app's bootstrap: its own root table, with `extra` lines above and `prov` more providers. */
const WEB_MAIN = (extra = '', prov = '') => `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Home } from './home'\nimport { routes } from './app.routes'\n${extra}bootstrapApplication(Home, { providers: [provideRouter(routes)${prov}] })`
/** The web app's root table: `/home` and a lazy `/f` with the given loader. */
const WEB_ROUTES = (loader: string) => `import type { Routes } from '@angular/router'\nimport { Home } from './home'\nexport const routes: Routes = [{ path: 'home', component: Home }, { path: 'f', loadChildren: ${loader} }]`
const HOME_ONLY = `import type { Routes } from '@angular/router'\nimport { Home } from './home'\nexport const routes: Routes = [{ path: 'home', component: Home }]`
const FLIB = {
  '/ws/libs/f/src/index.ts': `export * from './lib/f.module'`,
  '/ws/libs/f/src/public.ts': `export * from './lib/f.module'`,
  '/ws/libs/f/src/lib/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { List } from './list'\n@NgModule({ imports: [RouterModule.forChild([{ path: 'list', component: List }])] })\nexport class FModule {}`,
}
const ADMIN_LAZY_F = { '/ws/apps/admin/src/app.routes.ts': `import type { Routes } from '@angular/router'\nexport const routes: Routes = [{ path: 'adm-f', loadChildren: () => import('@lib/f/public').then((m) => m.FModule) }]` }
/** A library module whose static `forTesting` registers a root table; its decorator registers none. */
const UTIL_FORTESTING = { '/ws/libs/util/src/index.ts': `export * from './lib/util.module'`, '/ws/libs/util/src/lib/util.module.ts': `import { NgModule } from '@angular/core'\nimport { provideRouter } from '@angular/router'\nimport { T } from './t'\n@NgModule({})\nexport class UtilModule {\n  static forTesting() { return { ngModule: UtilModule, providers: [provideRouter([{ path: 'test-host', component: T }])] } }\n}` }
/** A library module whose decorator registers a root table, which the application then composes. */
const UTIL_DECORATOR = { '/ws/libs/util/src/index.ts': `export * from './lib/util.module'`, '/ws/libs/util/src/lib/util.module.ts': `import { NgModule } from '@angular/core'\nimport { provideRouter } from '@angular/router'\nimport { T } from './t'\n@NgModule({ providers: [provideRouter([{ path: 'util', component: T }])] })\nexport class UtilModule {}` }
const IMPORT_UTIL = `import { importProvidersFrom } from '@angular/core'\nimport { UtilModule } from '@lib/util'\n`

/** The screens the tool reads for the web app over these files, and its incomplete-route-set notes. */
function screens(files: Record<string, string>) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries({ ...COMPS, ...files })) p.createSourceFile(k, v)
  p.compilerOptions.set({ baseUrl: '/ws', paths: PATHS })
  const r = extractGraph(p, '/ws/apps/web', { attribution: true })
  const notes = r.soundiness.filter((n) => n.kind === 'incomplete-route-set').map((n) => n.detail.replace(/, so the declared.*/, ''))
  return `${r.graph.nodes.filter((n) => n.kind === 'screen').map((n) => n.route).sort().join(' ')}${notes.length ? ' | ' + notes.join('; ') : ''}`
}

describe('H3 narrowed: an outside registration counts where the reference reaches it', () => {
  it.each([
    ['B1 a static method of a referenced library module registers a table the application never asks for', { '/ws/apps/web/src/main.ts': WEB_MAIN(IMPORT_UTIL, ', importProvidersFrom(UtilModule)'), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, ...UTIL_FORTESTING }, '/home'],
    ['B1b a member of a library object the application does not use registers a table', { '/ws/apps/web/src/main.ts': WEB_MAIN(`import { LIB } from '@lib/util'\n`, ', ...LIB.providers'), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, '/ws/libs/util/src/index.ts': `export * from './lib/lib'`, '/ws/libs/util/src/lib/lib.ts': `import { provideRouter } from '@angular/router'\nimport { T } from './t'\nexport const LIB = { providers: [], testing: [provideRouter([{ path: 'test-host', component: T }])] }` }, '/home'],
    ['B1c the static method the application calls registers its table', { '/ws/apps/web/src/main.ts': WEB_MAIN(IMPORT_UTIL, ', importProvidersFrom(UtilModule.forTesting())'), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, ...UTIL_FORTESTING }, '/home /test-host'],
    ['B1d the member of a library object the application uses registers its table', { '/ws/apps/web/src/main.ts': WEB_MAIN(`import { LIB } from '@lib/util'\n`, ', ...LIB.testing'), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, '/ws/libs/util/src/index.ts': `export * from './lib/lib'`, '/ws/libs/util/src/lib/lib.ts': `import { provideRouter } from '@angular/router'\nimport { T } from './t'\nexport const LIB = { providers: [], testing: [provideRouter([{ path: 'test-host', component: T }])] }` }, '/home /test-host'],
    ['B1e the decorator of a referenced library module registers its table', { '/ws/apps/web/src/main.ts': WEB_MAIN(IMPORT_UTIL, ', importProvidersFrom(UtilModule)'), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, ...UTIL_DECORATOR }, '/home /util'],
    ['B1f a static method the application names but does not call registers nothing', { '/ws/apps/web/src/main.ts': WEB_MAIN(`${IMPORT_UTIL}export const pick = UtilModule.forTesting\n`), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, ...UTIL_FORTESTING }, '/home'],
    ['B1g a method of a library object the application holds but does not call registers nothing', { '/ws/apps/web/src/main.ts': WEB_MAIN(`import { LIB } from '@lib/util'\nexport const lib = LIB\n`), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, '/ws/libs/util/src/index.ts': `export * from './lib/lib'`, '/ws/libs/util/src/lib/lib.ts': `import { provideRouter } from '@angular/router'\nimport { T } from './t'\nexport const LIB = { providers: [], make() { return [provideRouter([{ path: 'test-host', component: T }])] } }` }, '/home'],
    ['H3-1 a sibling application\'s config nothing references', { '/ws/apps/web/src/main.ts': WEB_MAIN(), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, '/ws/apps/admin/src/app.config.ts': `import { provideRouter } from '@angular/router'\nimport { Adm } from './adm'\nexport const appConfig = { providers: [provideRouter([{ path: 'adm', component: Adm }])] }`, '/ws/apps/admin/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Adm } from './adm'\nimport { appConfig } from './app.config'\nbootstrapApplication(Adm, appConfig)` }, '/home'],
    ['H3-5 a library class used only as a type', { '/ws/apps/web/src/main.ts': WEB_MAIN(`import type { LibCfg } from '@lib/util'\nexport const x: LibCfg | null = null\n`), '/ws/apps/web/src/app.routes.ts': HOME_ONLY, '/ws/libs/util/src/index.ts': `export * from './lib/lib'`, '/ws/libs/util/src/lib/lib.ts': `import { provideRouter } from '@angular/router'\nimport { T } from './t'\nexport class LibCfg { static p = [provideRouter([{ path: 'test-host', component: T }])] }` }, '/home'],
  ])('%s', (_name, files, want) => { expect(screens(files)).toBe(want) })
})

describe('H3 narrowed: only the lazy tree below the mounted tables votes in the owner election', () => {
  it.each([
    ['B2 a static method registers nothing, and a sibling app loading the same module through another barrel takes nothing away', { '/ws/apps/web/src/main.ts': WEB_MAIN(IMPORT_UTIL, ', importProvidersFrom(UtilModule)'), '/ws/apps/web/src/app.routes.ts': WEB_ROUTES(`() => import('@lib/f').then((m) => m.FModule)`), ...UTIL_FORTESTING, ...FLIB, ...ADMIN_LAZY_F }, '/f/list /home'],
    ['B2b an admitted outside registration does not let a sibling app\'s lazy site contest the table', { '/ws/apps/web/src/main.ts': WEB_MAIN(IMPORT_UTIL, ', importProvidersFrom(UtilModule)'), '/ws/apps/web/src/app.routes.ts': WEB_ROUTES(`() => import('@lib/f').then((m) => m.FModule)`), ...UTIL_DECORATOR, ...FLIB, ...ADMIN_LAZY_F }, '/f/list /home /util'],
    ['H3-3 a shared shell outside, and a sibling app loading the same module through another barrel', { '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Home } from './home'\nimport { shellProviders } from '@lib/shell'\nbootstrapApplication(Home, { providers: [shellProviders] })`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell'`, '/ws/libs/shell/src/lib/shell.ts': `import { provideRouter } from '@angular/router'\nimport { Sh } from './sh'\nexport const shellProviders = [provideRouter([{ path: 'sh', component: Sh }, { path: 'f', loadChildren: () => import('@lib/f').then((m) => m.FModule) }])]`, ...FLIB, ...ADMIN_LAZY_F }, '/f/list /sh'],
    ['H3-4c control: no outside registration, the same sibling app', { '/ws/apps/web/src/main.ts': WEB_MAIN(), '/ws/apps/web/src/app.routes.ts': WEB_ROUTES(`() => import('@lib/f').then((m) => m.FModule)`), ...FLIB, ...ADMIN_LAZY_F }, '/f/list /home'],
    ['H3-6 a lazy library module whose providers register its table, reached from an admitted shell', { '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Home } from './home'\nimport { shellProviders } from '@lib/shell'\nbootstrapApplication(Home, { providers: [shellProviders] })`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell'`, '/ws/libs/shell/src/lib/shell.ts': `import { provideRouter } from '@angular/router'\nimport { Sh } from './sh'\nexport const shellProviders = [provideRouter([{ path: 'sh', component: Sh }, { path: 'f', loadChildren: () => import('@lib/f').then((m) => m.FModule) }])]`, '/ws/libs/f/src/index.ts': `export * from './lib/f.module'`, '/ws/libs/f/src/lib/f.module.ts': `import { NgModule } from '@angular/core'\nimport { provideRouter } from '@angular/router'\nimport { List } from './list'\n@NgModule({ providers: [provideRouter([{ path: 'list', component: List }])] })\nexport class FModule {}` }, '/f/list /sh'],
  ])('%s', (_name, files, want) => { expect(screens(files)).toBe(want) })
})

const NG = `import { Component } from '@angular/core'\nimport { RouterLink, RouterOutlet } from '@angular/router'\nimport { P } from './paths'\n`
const BOUND = '<a [routerLink]="link">x</a>'
/** The modality of the edge from `/s` to `/a`, where `/s` links to `P.home` through a field, `paths` declares `P` and `extra` adds files. */
function edgeSA(paths: string, tpl: string, extra: Record<string, string> = {}) {
  const p = new Project({ useInMemoryFileSystem: true })
  const files: Record<string, string> = {
    ...extra,
    '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Home } from './home'\nimport { routes } from './app.routes'\nbootstrapApplication(Home, { providers: [provideRouter(routes)] })`,
    '/ws/apps/web/src/paths.ts': paths,
    '/ws/apps/web/src/home.ts': `${NG}@Component({ selector: 'x-home', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Home {}`,
    '/ws/apps/web/src/s.ts': `${NG}@Component({ selector: 'x-s', standalone: true, imports: [RouterLink], template: '${tpl}' })\nexport class S { readonly link = P.home }`,
    '/ws/apps/web/src/a.ts': `${NG}@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })\nexport class A {}`,
    '/ws/apps/web/src/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { S } from './s'\nimport { A } from './a'\nexport const routes: Routes = [{ path: 's', component: S }, { path: 'a', component: A }, { path: 'b', component: A }]`,
  }
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  const g = extractGraph(p, '/ws/apps/web', { attribution: true }).graph
  const route = new Map(g.nodes.map((n) => [n.id, n.route]))
  return g.edges.filter((e) => route.get(e.from) === '/s' && route.get(e.to) === '/a').map((e) => e.modality).sort().join(' ')
}

describe('a readonly static field whose class escapes is held at may', () => {
  it.each([
    ['M-0 control: a literal link', `export class P { static home = '/a' }`, 'must', '<a routerLink="/a">x</a>'],
    ['M-1 control: a readonly plain static nothing writes', `export class P { static readonly home = '/a' }`, 'must', BOUND],
    ['M-2 control: a static that is not readonly', `export class P { static home = '/a' }`, 'may', BOUND],
    ['M-3 control: a static block that writes the field through this: not read, no edge to /a', `export class P { static readonly home: string = '/a'; static { (this as any).home = '/b' } }`, '', BOUND],
    ['M-5 control: a subclass static block that writes the field through a cast: not read, no edge to /a', `export class P { static readonly home: string = '/a' }\nexport class Q extends P { static { (P as any).home = '/b' } }`, '', BOUND],
    ['M-8 control: only a spec hands the class on, so the field stays must', `export class P { static readonly home: string = '/a' }`, 'must', BOUND, { '/ws/apps/web/src/paths.spec.ts': `import { P } from './paths'\nexpect(P)\nObject.defineProperty(P, 'home', { value: '/b' })` }],
    ['M-4 the class assigned to an untyped alias that writes the field', `export class P { static readonly home: string = '/a' }\nconst K: any = P\nK.home = '/b'`, 'may', BOUND],
    ['M-6 the class given to Object.defineProperty', `export class P { static readonly home: string = '/a' }\nObject.defineProperty(P, 'home', { value: '/b' })`, 'may', BOUND],
    ['M-7 the class given to Reflect.set', `export class P { static readonly home: string = '/a' }\nReflect.set(P, 'home', '/b')`, 'may', BOUND],
  ])('%s', (_name, paths, want, tpl, extra?: Record<string, string>) => { expect(edgeSA(paths, tpl, extra)).toBe(want) })
})

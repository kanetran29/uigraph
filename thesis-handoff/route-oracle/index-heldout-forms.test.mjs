// Parser column of the held-out form matrix (plan FABLE-PLAN-HELDOUT-24NOV.md, section 3.1, ruling H5).
// Each case writes one workspace to disk and runs the independent parser on it as a child process, then compares
// the screen set, the unscored route kinds and the blind-spot reasons with the column the plan fixes.
// Run: node --test index-heldout-forms.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.mjs')
const C = (n) => `import { Component } from '@angular/core'\n@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, template: '<p>${n}</p>' })\nexport class ${n} {}`
const COMPS = { '/ws/apps/web/src/home.ts': C('Home'), '/ws/apps/web/src/f/list.ts': C('List'), '/ws/apps/web/src/f/item.ts': C('Item'), '/ws/libs/f/src/lib/list.ts': C('List'), '/ws/libs/f/src/lib/item.ts': C('Item'), '/ws/libs/shell/src/lib/home.ts': C('Home') }
const R = `import type { Routes, Route } from '@angular/router'\n`
const LIST = `import { List } from './list'\nimport { Item } from './item'\n`
const TABLE = `[{ path: 'list', component: List }, { path: 'item/:id', component: Item }]`
/** Root table with one lazy route `f` whose loader is given, registered by provideRouter in main.ts. */
const root = (loader, pre = '') => ({
  '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Home } from './home'\nimport { routes } from './app.routes'\nbootstrapApplication(Home, { providers: [provideRouter(routes)] })`,
  '/ws/apps/web/src/app.routes.ts': `${R}import { Home } from './home'\n${pre}export const routes: Routes = [{ path: 'home', component: Home }, { path: 'f', loadChildren: ${loader} }]`,
})
/** Root table with a `lc` route whose component loader is given. */
const lc = (loader) => ({
  '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Home } from './home'\nimport { routes } from './app.routes'\nbootstrapApplication(Home, { providers: [provideRouter(routes)] })`,
  '/ws/apps/web/src/app.routes.ts': `${R}import { Home } from './home'\nexport const routes: Routes = [{ path: 'home', component: Home }, { path: 'lc', loadComponent: ${loader} }]`,
})
const FULL = '/f/item/:id /f/list /home'
const cases = [
  ['L1 then(m => m.X), named Routes const', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L2 bare import, export default [...] satisfies Routes', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export default ${TABLE} satisfies Routes` }, FULL],
  ['L3 bare import, export default name of typed const', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const routes: Routes = ${TABLE}\nexport default routes` }, FULL],
  ['L4 bare import, export default [...] as Routes', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export default ${TABLE} as Routes` }, FULL],
  ['L5 bare import, export default untyped array', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${LIST}export default ${TABLE}` }, FULL],
  ['L6 bare import, default export beside other typed tables', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const a = [{ path: 'list', component: List }] satisfies Routes\nconst b = [{ path: 'item/:id', component: Item }] satisfies Routes\nexport default [{ path: '', children: [...a, ...b] }] satisfies Routes` }, FULL],
  ['L7 async arrow, (await import()).X', { ...root(`async () => (await import('./f/routes')).ROUTES`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L8 async block body returning (await import()).Module, forChild beside', { ...root(`async () => {\n return (\n await import(/* webpackChunkName: "f" */ './f/f.module')\n ).FModule\n }`), '/ws/apps/web/src/f/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${R}${LIST}const routes: Routes = ${TABLE}\n@NgModule({ imports: [RouterModule.forChild(routes)] })\nexport class FModule {}` }, FULL],
  ['L9 async block: const m = await import(); return m.X', { ...root(`async () => { const m = await import('./f/routes'); return m.ROUTES }`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L10 async block: destructured', { ...root(`async () => { const { ROUTES } = await import('./f/routes'); return ROUTES }`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L12 NgModule, forChild in a routing module it imports', { ...root(`() => import('./f/f.module').then((m) => m.FModule)`), '/ws/apps/web/src/f/f.module.ts': `import { NgModule } from '@angular/core'\nimport { FRoutingModule } from './f-routing.module'\n@NgModule({ imports: [FRoutingModule] })\nexport class FModule {}`, '/ws/apps/web/src/f/f-routing.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${R}${LIST}const routes: Routes = ${TABLE}\n@NgModule({ imports: [RouterModule.forChild(routes)], exports: [RouterModule] })\nexport class FRoutingModule {}` }, FULL],
  ['L13 NgModule, forChild inline array', { ...root(`() => import('./f/f.module').then((m) => m.FModule)`), '/ws/apps/web/src/f/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${LIST}@NgModule({ imports: [RouterModule.forChild(${TABLE})] })\nexport class FModule {}` }, FULL],
  ['L14 lazy NgModule with provideRouter in providers', { ...root(`() => import('./f/f.module').then((m) => m.FModule)`), '/ws/apps/web/src/f/f.module.ts': `import { NgModule } from '@angular/core'\nimport { provideRouter } from '@angular/router'\n${R}${LIST}const routes: Routes = ${TABLE}\n@NgModule({ providers: [provideRouter(routes)] })\nexport class FModule {}` }, FULL],
  ['L15 direct class: () => FModule', { ...root(`() => FModule`, `import { FModule } from './f/f.module'\n`), '/ws/apps/web/src/f/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${R}${LIST}const routes: Routes = ${TABLE}\n@NgModule({ imports: [RouterModule.forChild(routes)] })\nexport class FModule {}` }, FULL],
  ['L16 alias -> barrel -> named Routes const', { ...root(`() => import('@lib/f').then((m) => m.F_ROUTES)`), '/ws/libs/f/src/index.ts': `export * from './lib/f.routes'`, '/ws/libs/f/src/lib/f.routes.ts': `${R}${LIST}export const F_ROUTES: Routes = ${TABLE}` }, FULL],
  ['L17 alias -> barrel -> NgModule with inline forChild (async await)', { ...root(`async () => (await import('@lib/f')).FModule`), '/ws/libs/f/src/index.ts': `export * from './lib/f.module'`, '/ws/libs/f/src/lib/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${LIST}@NgModule({ imports: [RouterModule.forChild(${TABLE})] })\nexport class FModule {}` }, FULL],
  ['L18 alias -> barrel re-exporting default', { ...root(`() => import('@lib/f')`), '/ws/libs/f/src/index.ts': `export { default } from './lib/f.routes'`, '/ws/libs/f/src/lib/f.routes.ts': `${R}${LIST}export default ${TABLE} satisfies Routes` }, FULL],
  ['L19 loader given by name', { ...root(`loadF`, `const loadF = () => import('./f/routes').then((m) => m.ROUTES)\n`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L20 then(m => m.default)', { ...root(`() => import('./f/routes').then((m) => m.default)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export default ${TABLE} satisfies Routes` }, FULL],
  ['L21 then(({ ROUTES }) => ROUTES)', { ...root(`() => import('./f/routes').then(({ ROUTES }) => ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L22 named const typed Route[]', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Route[] = ${TABLE}` }, FULL],
  ['L22b named const untyped', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${LIST}export const ROUTES = ${TABLE}` }, FULL],
  ['L26 bare import, default export is the NgModule class', { ...root(`() => import('./f/f.module')`), '/ws/apps/web/src/f/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${R}${LIST}const routes: Routes = ${TABLE}\n@NgModule({ imports: [RouterModule.forChild(routes)] })\nexport default class FModule {}` }, FULL],
  ['L28 export { routes as default }', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const routes: Routes = ${TABLE}\nexport { routes as default }` }, FULL],
  ['L30 named member beside a second typed table (the named one is taken)', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const OTHER: Routes = [{ path: 'other', component: List }]\nexport const ROUTES: Routes = ${TABLE}` }, FULL],
  ['L31 bare import, two typed tables and no default: unread', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const A: Routes = [{ path: 'list', component: List }]\nexport const B: Routes = [{ path: 'item/:id', component: Item }]` }, '/home | 1 lazy subtree(s) could not be read'],
  ['L24 loader result passed through a call: unread', { ...root(`() => import('./f/routes').then((m) => pick(m))`, `declare function pick(m: unknown): any\n`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}` }, '/home | 1 lazy subtree(s) could not be read'],
  // route objects
  ['O1 path from a spread const object', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const common = { path: '', providers: [] }\nexport default [{ ...common, children: ${TABLE} }] satisfies Routes` }, FULL],
  ['O2 own path beside a spread const without outlet', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const common = { providers: [] }\nexport default [{ ...common, path: 'list', component: List }, { ...common, path: 'item/:id', component: Item }] satisfies Routes` }, FULL],
  ['O3 spread const carrying a named outlet: no screen', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const common = { outlet: 'side' }\nexport default [{ ...common, path: 'list', component: List }, { path: 'item/:id', component: Item }] satisfies Routes` }, '/f/item/:id /home'],
  ['O4 spread of a value the reader cannot read: unread', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}declare function make(): { path: string }\nconst common = make()\nexport default [{ ...common, component: List }, { path: 'item/:id', component: Item }] satisfies Routes` }, '/f/item/:id /home | 1 declared path(s) could not be read'],
  ['O5 a later property overrides the spread', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const common = { path: 'x' }\nexport default [{ ...common, path: 'list', component: List }, { path: 'item/:id', ...{}, component: Item }] satisfies Routes` }, FULL],
  ['O5b a spread after the property overrides it', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const common = { path: 'list' }\nexport default [{ path: 'x', ...common, component: List }, { path: 'item/:id', component: Item }] satisfies Routes` }, FULL],
  ['O7 spread const the program writes: unread', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}const common: any = { path: 'list' }\ncommon.path = 'other'\nexport default [{ ...common, component: List }, { path: 'item/:id', component: Item }] satisfies Routes` }, '/f/item/:id /home | 1 declared path(s) could not be read'],
  ['O8 children spread from tables imported through an alias barrel', { ...root(`() => import('./f/routes')`), '/ws/apps/web/src/f/routes.ts': `${R}import { a, b } from '@app/f/parts'\nexport default [{ path: '', children: [...a, ...b] }] satisfies Routes`, '/ws/apps/web/src/f/parts/index.ts': `export * from './a'\nexport * from './b'`, '/ws/apps/web/src/f/parts/a.ts': `${R}import { List } from '../list'\nexport const a: Routes = [{ path: 'list', component: List }]`, '/ws/apps/web/src/f/parts/b.ts': `${R}import { Item } from '../item'\nexport const b: Routes = [{ path: 'item/:id', component: Item }]` }, FULL],
  // root registrations
  ['R3 in-app provideRouter of a table declared in a library', { '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Home } from './home'\nimport { shellRoutes } from '@lib/shell'\nbootstrapApplication(Home, { providers: [provideRouter(shellRoutes)] })`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.routes'`, '/ws/libs/shell/src/lib/shell.routes.ts': `${R}import { Home } from './home'\nexport const shellRoutes: Route[] = [{ path: 'home', component: Home }]` }, '/home'],
  ['R4 library NgModule providing the router, imported by the app module', { '/ws/apps/web/src/main.ts': `import { platformBrowserDynamic } from '@angular/platform-browser-dynamic'\nimport { AppModule } from './app.module'\nplatformBrowserDynamic().bootstrapModule(AppModule)`, '/ws/apps/web/src/app.module.ts': `import { NgModule } from '@angular/core'\nimport { ShellModule } from '@lib/shell'\nimport { Home } from './home'\n@NgModule({ imports: [ShellModule], bootstrap: [Home] })\nexport class AppModule {}`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.module'`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { provideRouter } from '@angular/router'\nimport { shellRoutes } from './shell.routes'\n@NgModule({ providers: [provideRouter(shellRoutes)] })\nexport class ShellModule {}`, '/ws/libs/shell/src/lib/shell.routes.ts': `${R}import { Home } from './home'\nexport const shellRoutes: Route[] = [{ path: 'home', component: Home }, { path: 'f', loadChildren: async () => (await import('@lib/f')).FModule }]`, '/ws/libs/f/src/index.ts': `export * from './lib/f.module'`, '/ws/libs/f/src/lib/f.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n${LIST}@NgModule({ imports: [RouterModule.forChild(${TABLE})] })\nexport class FModule {}` }, FULL],
  ['R5 library NgModule with forRoot, imported by the app module', { '/ws/apps/web/src/app.module.ts': `import { NgModule } from '@angular/core'\nimport { ShellModule } from '@lib/shell'\nimport { Home } from './home'\n@NgModule({ imports: [ShellModule], bootstrap: [Home] })\nexport class AppModule {}`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.module'`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { Home } from './home'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: Home }])] })\nexport class ShellModule {}` }, '/home'],
  ['R6 library root registration nothing in the app imports: not the application\'s', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.module'`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { Home } from './home'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'popup', component: Home }])] })\nexport class ShellModule {}` }, FULL],

  // controls for the boundary rule
  ['R7 library root module referenced only as a type: not the application\'s', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`, `import type { ShellModule } from '@lib/shell'\nexport type T = ShellModule\n`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.module'`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { Home } from './home'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'popup', component: Home }])] })\nexport class ShellModule {}` }, FULL],
  ['R8 library root module referenced only from a spec: not the application\'s', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/app.spec.ts': `import { ShellModule } from '@lib/shell'\nexport const x = [ShellModule]`, '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.module'`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { Home } from './home'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'popup', component: Home }])] })\nexport class ShellModule {}` }, FULL],
  ['R9 a sibling application\'s bootstrap registration, its table imported for data: not the application\'s', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`, `import { POPUP } from '@lib/shell'\nexport const popupPaths = POPUP.map((r) => r.path)\n`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export const ROUTES: Routes = ${TABLE}`, '/ws/libs/shell/src/index.ts': `export * from './lib/popup.routes'`, '/ws/libs/shell/src/lib/popup.routes.ts': `${R}import { Home } from './home'\nexport const POPUP: Routes = [{ path: 'popup', component: Home }]`, '/ws/libs/shell/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Home } from './lib/home'\nimport { POPUP } from './lib/popup.routes'\nbootstrapApplication(Home, { providers: [provideRouter(POPUP)] })` }, FULL],
  ['R10 a provider function of a library, called by the app, registers the root table', { '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Home } from './home'\nimport { provideShell } from '@lib/shell'\nbootstrapApplication(Home, { providers: [provideShell()] })`, '/ws/libs/shell/src/index.ts': `export * from './lib/provide'`, '/ws/libs/shell/src/lib/provide.ts': `import { provideRouter } from '@angular/router'\nimport { Home } from './home'\nexport function provideShell() { return [provideRouter([{ path: 'home', component: Home }])] }` }, '/home'],
  ['R11 an application config object of a library, used by the app', { '/ws/apps/web/src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Home } from './home'\nimport { appConfig } from '@lib/shell'\nbootstrapApplication(Home, appConfig)`, '/ws/libs/shell/src/index.ts': `export * from './lib/config'`, '/ws/libs/shell/src/lib/config.ts': `import { provideRouter } from '@angular/router'\nimport { Home } from './home'\nexport const appConfig = { providers: [provideRouter([{ path: 'home', component: Home }])] }` }, '/home'],
  ['R12 library root module reached through a second library module', { '/ws/apps/web/src/app.module.ts': `import { NgModule } from '@angular/core'\nimport { CoreModule } from '@lib/shell'\nimport { Home } from './home'\n@NgModule({ imports: [CoreModule], bootstrap: [Home] })\nexport class AppModule {}`, '/ws/libs/shell/src/index.ts': `export * from './lib/core.module'`, '/ws/libs/shell/src/lib/core.module.ts': `import { NgModule } from '@angular/core'\nimport { ShellModule } from './shell.module'\n@NgModule({ imports: [ShellModule], exports: [ShellModule] })\nexport class CoreModule {}`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { Home } from './home'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: Home }])] })\nexport class ShellModule {}` }, '/home'],
  ['L14b lazy library NgModule with provideRouter in providers: its table is the prefix\'s, not the root\'s', { ...root(`() => import('@lib/f').then((m) => m.FModule)`), '/ws/libs/f/src/index.ts': `export * from './lib/f.module'`, '/ws/libs/f/src/lib/f.module.ts': `import { NgModule } from '@angular/core'\nimport { provideRouter } from '@angular/router'\n${R}${LIST}const routes: Routes = ${TABLE}\n@NgModule({ providers: [provideRouter(routes)] })\nexport class FModule {}` }, FULL],
  ['R13 a table one lazy route names is not adopted by a second lazy module that imports it (outside the directory)', { '/ws/apps/web/src/app.module.ts': `import { NgModule } from '@angular/core'\nimport { ShellModule } from '@lib/shell'\nimport { Home } from './home'\n@NgModule({ imports: [ShellModule], bootstrap: [Home] })\nexport class AppModule {}`, '/ws/libs/shell/src/index.ts': `export * from './lib/shell.module'`, '/ws/libs/shell/src/lib/shell.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { Home } from './home'\n@NgModule({ imports: [RouterModule.forRoot([{ path: 'home', component: Home }, { path: 'f', loadChildren: () => import('@lib/f').then((m) => m.F_ROUTES) }, { path: 'g', loadChildren: () => import('./g.module').then((m) => m.GModule) }])] })\nexport class ShellModule {}`, '/ws/libs/shell/src/lib/g.module.ts': `import { NgModule } from '@angular/core'\nimport { F_ROUTES } from '@lib/f'\nexport const keep = F_ROUTES\n@NgModule({})\nexport class GModule {}`, '/ws/libs/f/src/index.ts': `export * from './lib/f.routes'`, '/ws/libs/f/src/lib/f.routes.ts': `${R}${LIST}export const F_ROUTES: Routes = ${TABLE}` }, '/f/item/:id /f/list /home | 1 lazy subtree(s) could not be read'],
  // static fields
  ['S1 a path kept in an object a static field holds', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export class U { static Conf = { List: 'list', Id: 'id' } }\nexport const ROUTES: Routes = [{ path: U.Conf.List, component: List }, { path: \`item/:\${U.Conf.Id}\`, component: Item }]` }, FULL],
  ['S2 a path kept in a static field that is not readonly', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export class U { static L = 'list' }\nexport const ROUTES: Routes = [{ path: U.L, component: List }, { path: 'item/:id', component: Item }]` }, FULL],
  ['S3 a static field the program writes is not read', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export class U { static Conf = { List: 'list' } }\nU.Conf.List = 'other'\nexport const ROUTES: Routes = [{ path: U.Conf.List, component: List }, { path: 'item/:id', component: Item }]` }, '/f/item/:id /home | 1 declared path(s) could not be read'],
  ['S3b a static field reassigned is not read', { ...root(`() => import('./f/routes').then((m) => m.ROUTES)`), '/ws/apps/web/src/f/routes.ts': `${R}${LIST}export class U { static L = 'list' }\nU.L = 'other'\nexport const ROUTES: Routes = [{ path: U.L, component: List }, { path: 'item/:id', component: Item }]` }, '/f/item/:id /home | 1 declared path(s) could not be read'],

  // loadComponent takes the same loader forms; the screen must exist and carry its component's link
  ['LC1 loadComponent then(m => m.X)', { ...lc(`() => import('./f/list').then((m) => m.List)`) }, '/home /lc'],
  ['LC2 loadComponent bare import, default export class', { ...lc(`() => import('./f/dflt')`), '/ws/apps/web/src/f/dflt.ts': C('Dflt').replace('export class', 'export default class') }, '/home /lc'],
  ['LC3 loadComponent async block body', { ...lc(`async () => { return (await import(/* webpackChunkName: "l" */ './f/list')).List }`) }, '/home /lc'],
  ['LC4 loadComponent through an alias barrel', { ...lc(`() => import('@lib/f').then((m) => m.List)`), '/ws/libs/f/src/index.ts': `export * from './lib/list'` }, '/home /lc'],
]

const WANT = {
 "L1": "/f/item/:id /f/list /home",
 "L2": "/f/item/:id /f/list /home",
 "L3": "/f/item/:id /f/list /home",
 "L4": "/f/item/:id /f/list /home",
 "L5": "/f/item/:id /f/list /home",
 "L6": "/f/item/:id /f/list /home",
 "L7": "/f/item/:id /f/list /home",
 "L8": "/f/item/:id /f/list /home",
 "L9": "/f/item/:id /f/list /home",
 "L10": "/f/item/:id /f/list /home",
 "L12": "/f/item/:id /f/list /home",
 "L13": "/f/item/:id /f/list /home",
 "L14": "/f/item/:id /f/list /home /item/:id /list",
 "L15": "/f/item/:id /f/list /home",
 "L16": "/f/item/:id /f/list /home",
 "L17": "/f/item/:id /f/list /home",
 "L18": "/f/item/:id /f/list /home",
 "L19": "/f/item/:id /f/list /home",
 "L20": "/f/item/:id /f/list /home",
 "L21": "/f/item/:id /f/list /home",
 "L22": "/f/item/:id /f/list /home",
 "L22b": "/f/item/:id /f/list /home",
 "L26": "/f/item/:id /f/list /home",
 "L28": "/f/item/:id /f/list /home",
 "L30": "/f/item/:id /f/list /home",
 "L31": "/home /f[LAZY_UNRESOLVED] | lazy module has no discoverable route array",
 "L24": "/f/item/:id /f/list /home",
 "O1": "/f/item/:id /f/list /home",
 "O2": "/f/item/:id /f/list /home",
 "O3": "/f/item/:id /home /f/list[AUX_OUTLET]",
 "O4": "/f /f/item/:id /home",
 "O5": "/f/item/:id /f/list /home",
 "O5b": "/f/item/:id /f/list /home",
 "O7": "/f/item/:id /f/list /home",
 "O8": "/f/item/:id /f/list /home",
 "R3": "/home",
 "R4": "/f/item/:id /f/list /home",
 "R5": "/home",
 "R6": "/f/item/:id /f/list /home",
 "R7": "/f/item/:id /f/list /home",
 "R8": "/f/item/:id /f/list /home",
 "R9": "/f/item/:id /f/list /home",
 "R10": " | root registration outside the application directory: not followed",
 "R11": " | root registration outside the application directory: not followed",
 "R12": "/home",
 "L14b": "/home /f[LAZY_UNRESOLVED] | lazy module has no discoverable route array",
 "R13": "/f/item/:id /f/list /home /g[LAZY_UNRESOLVED] | lazy module has no discoverable route array",
 "S1": "/f/item/:id /f/list /home",
 "S2": "/f/item/:id /f/list /home",
 "S3": "/f/item/:id /f/list /home",
 "S3b": "/f/item/:id /f/list /home",
 "LC1": "/home /lc",
 "LC2": "/home /lc",
 "LC3": "/home /lc",
 "LC4": "/home /lc"
}

const tsconfig = JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@lib/f': ['libs/f/src/index.ts'], '@lib/shell': ['libs/shell/src/index.ts'], '@app/*': ['apps/web/src/*'] } } })

/**
 * Write one matrix case to a fresh workspace, run the parser on its application directory and return the result in
 * the matrix's own notation: the sorted screen set, then the unscored routes as path[KIND], then the blind-spot
 * reasons after a bar. The same notation as the expected column, so a failing row prints a readable diff.
 */
function parse(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heldout-forms-'))
  try {
    for (const [k, v] of Object.entries({ ...COMPS, ...files })) {
      const f = path.join(root, k.replace(/^\/ws\//, ''))
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, v)
    }
    fs.writeFileSync(path.join(root, 'tsconfig.base.json'), tsconfig)
    const out = path.join(root, 'out.json')
    const run = spawnSync(process.execPath, [INDEX, path.join(root, 'apps/web'), path.join(root, 'none.db'), '--json', out], { encoding: 'utf8' })
    if (run.status !== 0) return 'CRASH ' + run.stderr.split('\n').find((l) => /Error/.test(l))
    const r = JSON.parse(fs.readFileSync(out, 'utf8'))
    const screens = [...new Set(r.routes.filter((x) => x.kind === 'SCREEN').map((x) => x.path))].sort().join(' ')
    const other = r.routes.filter((x) => !['SCREEN', 'PREFIX', 'REDIRECT'].includes(x.kind)).map((x) => `${x.path}[${x.kind}]`).join(' ')
    return `${screens}${other ? ' ' + other : ''}${r.blindSpots.length ? ' | ' + r.blindSpots.map((b) => b.reason).join('; ') : ''}`
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

for (const [name, files] of cases) {
  const id = name.split(' ')[0]
  test(name, () => assert.equal(parse(files), WANT[id]))
}

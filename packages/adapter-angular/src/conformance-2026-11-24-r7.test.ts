import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

const IMPORTS = `import { Component, Injectable, inject, NgModule, Input } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet, RouterModule } from '@angular/router'\n`

/** The graph and notes of an in-memory application at full attribution. */
function read(files: Record<string, string>) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true })
}

/** The edges of an in-memory application as `from -> to modality`, sorted. */
const edgesOf = (files: Record<string, string>): string[] => read(files).graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()

/** A standalone component `n` with the given template, class body, `imports` list and text before the decorator. */
const leaf = (n: string, tpl = `<p>${n}</p>`, body = '', imports = 'RouterLink', pre = '') => `${IMPORTS}${pre}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [${imports}], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const IMP = `import { A } from './a'\nimport { B } from './b'\nimport { C } from './c'\nimport { D } from './d'\n`
const ROUTES = `${IMP}export const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
const REST = { '/app/b.ts': leaf('B'), '/app/c.ts': leaf('C'), '/app/d.ts': leaf('D') }
const BASE = { '/app/a.ts': leaf('A'), ...REST }
const ROOT = `${IMPORTS}@Component({ selector: 'x-root', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Root {}`
const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nbootstrapApplication(Root, { providers: [provideRouter(routes)] })`
/** Routes with `a` guarded by `ga` and `b` by `gb`, both imported from `./g`. */
const guarded = (ga: string, gb: string) => `${IMP}import { ${[...new Set([ga, gb])].join(', ')} } from './g'\nexport const routes = [ { path: 'a', component: A, canActivate: [${ga}] }, { path: 'b', component: B, canActivate: [${gb}] }, { path: 'c', component: C }, { path: 'd', component: D } ]`
/** An application whose guard file starts with `g1`, with g2 a guard that does nothing. */
const guards = (g1: string, extra: Record<string, string> = {}) => ({ ...BASE, '/app/app.routes.ts': guarded('g1', 'g2'), '/app/g.ts': `${IMPORTS}${g1}\nexport const g2 = () => false`, ...extra })
const HELPERS = { '/app/helpers.ts': `${IMPORTS}export function goLogin() { inject(Router).navigate(['/d']) }\nexport function goHome() { inject(Router).navigate(['/c']) }` }
const HIMP = `import { goLogin, goHome } from './helpers'\n`
const TO_D = ['n_a -> n_d may']

const PB = `import { bootstrapApplication } from '@angular/platform-browser'`
const PBD = `import { platformBrowserDynamic } from '@angular/platform-browser-dynamic'`

describe('r7 G44: an NgModule the reader does not read leaves every declared component\'s scope undecided', () => {
  const LINK = '<a routerLink="/b">b</a>'
  const declared = (name: string, tpl: string) => `import { Component } from '@angular/core'\n@Component({ selector: 'x-${name.toLowerCase()}', standalone: false, template: '${tpl}' })\nexport class ${name} {}`
  const amod = `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { A } from './a'\nimport { Kid } from './kid'\n@NgModule({ declarations: [A, Kid], imports: [RouterModule] })\nexport class AModule {}`
  const unreadDeclarations = { '/app/other.ts': `import { NgModule } from '@angular/core'\nimport * as fromX from './x'\n@NgModule({ declarations: [...fromX.COMPONENTS] })\nexport class OtherModule {}`, '/app/x.ts': `export const COMPONENTS: any[] = []` }
  const unreadMetadata = { '/app/other.ts': `import { NgModule } from '@angular/core'\ndeclare function make(): object\n@NgModule(make())\nexport class OtherModule {}` }
  const link = (extra: Record<string, string> = {}) => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': declared('A', LINK), '/app/kid.ts': declared('Kid', '<p>k</p>'), '/app/amod.ts': amod, ...extra })
  const nested = (extra: Record<string, string> = {}) => edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': declared('A', '<x-kid></x-kid>'), '/app/kid.ts': declared('Kid', LINK), '/app/amod.ts': amod, ...extra })
  it('control: with every module read, the link of a declared component and of the component it nests are must', () => {
    expect(link()).toEqual(['n_a -> n_b must'])
    expect(nested()).toEqual(['n_a -> n_b must'])
  })
  it('a module with unread declarations anywhere holds both at may', () => {
    expect(link(unreadDeclarations)).toEqual(['n_a -> n_b may'])
    expect(nested(unreadDeclarations)).toEqual(['n_a -> n_b may'])
  })
  it('a module with unread metadata anywhere holds both at may', () => {
    expect(link(unreadMetadata)).toEqual(['n_a -> n_b may'])
    expect(nested(unreadMetadata)).toEqual(['n_a -> n_b may'])
  })
  it('a module of a test file counts as any other: the reader does not decide which files the application compiles', () => {
    expect(link({ '/app/other.spec.ts': unreadDeclarations['/app/other.ts'], '/app/x.ts': unreadDeclarations['/app/x.ts'] })).toEqual(['n_a -> n_b may'])
  })
})

describe('r7 G45: the root election reads a bootstrap call by its argument', () => {
  const LINKED_ROOT = `${IMPORTS}@Component({ selector: 'x-root', standalone: true, imports: [RouterOutlet, RouterLink], template: '<a routerLink="/b">b</a><router-outlet></router-outlet>' })\nexport class Root {}`
  const OTHER = `${IMPORTS}@Component({ selector: 'x-other', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Other {}`
  /** The edges into /b of a standalone application whose main file is `main`, beside `extra`. */
  const app = (main: string, extra: Record<string, string> = {}) => edgesOf({ ...BASE, '/app/app.routes.ts': ROUTES, '/app/root.ts': LINKED_ROOT, '/app/main.ts': main, ...extra }).filter((e) => e.endsWith('-> n_b must') || e.endsWith('-> n_b may'))
  const FIRM = ['n_a -> n_b must', 'n_b -> n_b may', 'n_c -> n_b must', 'n_d -> n_b must']
  const HELD = ['n_scope_shell -> n_b may']
  const R = `\nimport { Root } from './root'\n`
  const rival = (imp: string, boot: string) => ({ '/app/other.ts': OTHER, '/app/main2.ts': `${imp}\nimport { Other } from './other'\n${boot}` })
  it.each([
    ['a plain call', MAIN],
    ['a namespace import', `import * as pb from '@angular/platform-browser'${R}pb.bootstrapApplication(Root)`],
    ['an import alias', `import { bootstrapApplication as boot } from '@angular/platform-browser'${R}boot(Root)`],
    ['a call under a condition', `${PB}${R}declare const environment: { production: boolean }\nif (environment.production) { bootstrapApplication(Root) }`],
  ])('%s that names a component elects it', (_name, main) => {
    expect(app(main)).toEqual(FIRM)
  })
  it('two sites that name the same root elect it', () => {
    expect(app(MAIN, { '/app/main.server.ts': `${PB}${R}export default () => bootstrapApplication(Root)` })).toEqual(FIRM)
  })
  it.each([
    ['R3 a plain call', PB, 'bootstrapApplication(Other)'],
    ['a call on any receiver', '', 'declare const anything: any\nanything.bootstrapApplication(Other)'],
    ['a program function of that name', '', 'function bootstrapApplication(c: unknown) { return c }\nbootstrapApplication(Other)'],
  ])('a rival site, %s, leaves no root firm', (_name, imp, boot) => {
    expect(app(MAIN, rival(imp, boot))).toEqual(HELD)
  })
  it('R4: a rival site outside the application directory counts', () => {
    expect(app(MAIN, { '/app/other.ts': OTHER, '/main.ts': `${PB}\nimport { Other } from './app/other'\nbootstrapApplication(Other)` })).toEqual(HELD)
  })
  it.each([
    ['R3b a destructuring', `import * as pb from '@angular/platform-browser'`, 'const { bootstrapApplication: boot } = pb\nboot(Other)'],
    ['a destructuring under the same name', `import * as pb from '@angular/platform-browser'`, 'const { bootstrapApplication } = pb\nvoid bootstrapApplication'],
    ['R3c an object shorthand', PB, 'const api = { bootstrapApplication }\nvoid api'],
    ['an object member value', PB, 'const api = { boot: bootstrapApplication }\nvoid api'],
    ['R3e .call', PB, 'bootstrapApplication.call(null, Other)'],
    ['a const alias', PB, 'const boot = bootstrapApplication\nboot(Other)'],
    ['a value passed on', PB, 'declare function run(f: unknown): void\nrun(bootstrapApplication)'],
    ['an export under another name', PB, 'export { bootstrapApplication as start }'],
    ['a method name taken as a value', PBD, 'const p = platformBrowserDynamic()\nconst f = p.bootstrapModule.bind(p)\nvoid f'],
  ])('a reference that is no call, %s, leaves the root unread', (_name, imp, boot) => {
    expect(app(MAIN, rival(imp, boot))).toEqual(HELD)
  })
  it('R3d: a default export of the name leaves the root unread', () => {
    expect(app(MAIN, { '/app/boot.ts': `${PB}\nexport default bootstrapApplication` })).toEqual(HELD)
  })
  it('an argument the reader cannot resolve leaves the root unread', () => {
    expect(app(MAIN, { '/app/main2.ts': `${PB}\ndeclare function pick(): any\nbootstrapApplication(pick())` })).toEqual(HELD)
    expect(app(MAIN, { '/app/main2.ts': `${PBD}\ndeclare function pick(): any\nplatformBrowserDynamic().bootstrapModule(pick())` })).toEqual(HELD)
    expect(app(MAIN, { '/app/main2.ts': `${PB}\nexport function start(root: any) { bootstrapApplication(root) }` })).toEqual(HELD)
    expect(app(MAIN, { '/app/lib.d.ts': `export declare class LibRoot {}`, '/app/main2.ts': `${PB}\nimport { LibRoot } from './lib'\nbootstrapApplication(LibRoot)` })).toEqual(HELD)
  })
  it('R8, E5: a call whose argument is something else is no site', () => {
    expect(app(MAIN, { '/app/tools.ts': `declare const platform: any\nplatform.bootstrapModule(null)` })).toEqual(FIRM)
    expect(app(MAIN, { '/app/tools.ts': `import { A } from './a'\nconst loader = { bootstrapModule(m: unknown) { return m } }\nloader.bootstrapModule(A)` })).toEqual(FIRM)
    expect(app(MAIN, { '/app/tools.ts': `${PB}\nclass Plain {}\nbootstrapApplication(Plain as any)\nbootstrapApplication('x' as any)` })).toEqual(FIRM)
  })
  it('control: a declaration that only bears the name is no reference', () => {
    expect(app(MAIN, { '/app/tools.ts': `export interface Boot { bootstrapApplication(x: unknown): void; bootstrapModule: unknown }\nexport class Loader { bootstrapModule(m: unknown) { return m } }` })).toEqual(FIRM)
  })
  const ngRoot = `import { Component } from '@angular/core'\n@Component({ selector: 'x-root', standalone: false, template: '<a routerLink="/b">b</a><router-outlet></router-outlet>' })\nexport class Root {}`
  const appModule = `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { BrowserModule } from '@angular/platform-browser'\nimport { Root } from './root'\nimport { routes } from './app.routes'\n@NgModule({ declarations: [Root], imports: [BrowserModule, RouterModule.forRoot(routes)], bootstrap: [Root] })\nexport class AppModule {}`
  /** The edges into /b of a module application whose main file is `main`, beside `extra`. */
  const ngApp = (main: string, extra: Record<string, string> = {}) => edgesOf({ ...BASE, '/app/app.routes.ts': ROUTES, '/app/root.ts': ngRoot, '/app/app.module.ts': appModule, '/app/main.ts': main, ...extra }).filter((e) => e.endsWith('-> n_b must') || e.endsWith('-> n_b may'))
  const MI = `${PBD}\nimport { AppModule } from './app.module'\n`
  it.each([
    ['M0 platformBrowserDynamic()', `${MI}platformBrowserDynamic().bootstrapModule(AppModule)`, {}],
    ['M1 a platform held in a let', `${MI}let platform = platformBrowserDynamic()\nplatform.bootstrapModule(AppModule)`, {}],
    ['M2 a platform that is a parameter', `${MI}export function main(p = platformBrowserDynamic()) { return p.bootstrapModule(AppModule) }\nmain()`, {}],
    ['M4 a platform the reader does not list', `import { platformDynamicServer } from '@angular/platform-server'\nimport { AppModule } from './app.module'\nplatformDynamicServer().bootstrapModule(AppModule)`, {}],
    ['a program function that returns the platform', `${MI}function plat() { return platformBrowserDynamic() }\nplat().bootstrapModule(AppModule)`, {}],
    ['bootstrapModuleFactory', `${MI}platformBrowserDynamic().bootstrapModuleFactory(AppModule as any)`, {}],
    ['M5 a second call on an any receiver', `${MI}platformBrowserDynamic().bootstrapModule(AppModule)`, { '/app/tools.ts': `import { AppModule } from './app.module'\ndeclare const loader: any\nloader.bootstrapModule(AppModule)` }],
  ])('a module entry on %s elects the root its module lists', (_name, main, extra) => {
    expect(ngApp(main, extra)).toEqual(FIRM)
  })
})

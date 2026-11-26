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

describe('r6 G43: a reference is resolved by its symbol, whatever holds the name', () => {
  it.each([
    ['R1 the result of import() in a callback', `export const g1 = () => { import('./helpers').then((m) => m.goLogin()); return false }`],
    ['R2 the awaited result of import()', `export const g1 = async () => { const m = await import('./helpers'); m.goLogin(); return false }`],
    ['R4 an import-equals of the module', `import H = require('./helpers')\nexport const g1 = () => { H.goLogin(); return false }`],
    ['R6 a parameter default that holds the namespace', `import * as H from './helpers'\nexport const g1 = (h = H) => { h.goLogin(); return false }`],
    ['R7 a local alias of the namespace', `import * as H from './helpers'\nexport const g1 = () => { const h = H; h.goLogin(); return false }`],
    ['a destructuring of the awaited import, renamed', `export const g1 = async () => { const { goLogin: go } = await import('./helpers'); go(); return false }`],
  ])('%s', (_name, g1) => {
    expect(edgesOf(guards(g1, HELPERS))).toEqual(TO_D)
  })
  it('a renamed export and a default export reached through the result of import()', () => {
    expect(edgesOf(guards(`export const g1 = () => { import('./h2').then((m) => m.login()); return false }`, { '/app/h2.ts': `${IMPORTS}function a() { inject(Router).navigate(['/d']) }\nexport { a as login }` }))).toEqual(TO_D)
    expect(edgesOf(guards(`export const g1 = () => { import('./h3').then((m) => m.default()); return false }`, { '/app/h3.ts': `${IMPORTS}export default function () { inject(Router).navigate(['/d']) }` }))).toEqual(TO_D)
  })
  it('R3: a field that holds the namespace', () => {
    expect(edgesOf({ ...REST, ...HELPERS, '/app/app.routes.ts': ROUTES, '/app/a.ts': leaf('A', '<p>a</p>', 'h = H; ngOnInit() { this.h.goLogin() }', 'RouterLink', `import * as H from './helpers'\n`) })).toEqual(TO_D)
  })
  it('a local alias of a module-level object is a reference to the whole object', () => {
    expect(edgesOf(guards(`const nav = { goLogin() { inject(Router).navigate(['/d']) }, later() { inject(Router).navigate(['/c']) } }\nexport const g1 = () => { const n = nav; n.goLogin(); return false }`))).toEqual(['n_a -> n_c may', 'n_a -> n_d may'])
    expect(edgesOf(guards(`import { nav } from './helpers'\nexport const g1 = (n = nav) => { n.goLogin(); return false }`, { '/app/helpers.ts': `${IMPORTS}export const nav = { goLogin() { inject(Router).navigate(['/d']) }, later() { inject(Router).navigate(['/c']) } }` }))).toEqual(['n_a -> n_c may', 'n_a -> n_d may'])
  })
  it('V6: a function a script file declares is global', () => {
    expect(edgesOf(guards(`export const g1 = () => { legacyGo(); return false }`, { '/app/legacy.ts': `declare const router: any\nfunction legacyGo() { router.navigate(['/d']) }` }))).toEqual(TO_D)
  })
  it('control: a member of the same name on something that is no module is no reference', () => {
    expect(edgesOf(guards(`export const g1 = (x: { goLogin(): void }) => { x.goLogin(); return false }`, HELPERS))).toEqual([])
    expect(edgesOf(guards(`export const g1 = () => { const goLogin = () => 0; goLogin(); return false }`, HELPERS))).toEqual([])
  })
})

// H2 (plan of 24 Nov): a route object written with a spread of a constant must give the graph of the
// same object written inline. Any reader of a route object that bypasses the spread lookup breaks the
// equality, so this stands in for a review of every such reader.
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

const NG = `import { Component, Injectable, inject, Input } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`
/** A standalone component class `n` with template `tpl` and class body `body`. */
const comp = (n: string, tpl: string, body = '') => `${NG}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [RouterLink, RouterOutlet], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const FILES = {
  '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nbootstrapApplication(Root, { providers: [provideRouter(routes)] })`,
  '/app/root.ts': comp('Root', '<a routerLink="/a">a</a><a routerLink="/b/x">bx</a><a routerLink="/old">old</a><a routerLink="/lazy/list">l</a><a routerLink="/lc">lc</a><router-outlet></router-outlet>'),
  '/app/a.ts': comp('A', '<a routerLink="/b/x">bx</a><a routerLink="/c">c</a><button (click)="go()">go</button>', '@Input() mode = ""; constructor(private r: Router) {} go() { this.r.navigate(["/d"]) }'),
  '/app/b.ts': comp('B', '<router-outlet></router-outlet><a routerLink="/a">a</a>'),
  '/app/x.ts': comp('X', '<a routerLink="/a">a</a><a routerLink="../x">self</a>'),
  '/app/c.ts': comp('C', '<a routerLink="/a">a</a>'),
  '/app/d.ts': comp('D', '<a routerLink="/a">a</a>'),
  '/app/side.ts': comp('Side', '<a routerLink="/a">a</a>'),
  '/app/lc.ts': comp('Lc', '<a routerLink="/c">c</a>'),
  '/app/guards.ts': `${NG}@Injectable({ providedIn: 'root' })\nexport class Auth { constructor(private r: Router) {} canActivate() { this.r.navigate(['/d']); return false } }\nexport const child = () => { inject(Router).navigate(['/c']); return true }\nexport const match = () => true\nexport const leave = () => true\nexport const load = () => { inject(Router).navigate(['/c']); return true }\nexport const res = () => { inject(Router).navigate(['/d']); return 1 }\nexport const titleRes = () => 't'`,
  '/app/lazy.routes.ts': `import type { Routes } from '@angular/router'\nimport { C } from './c'\nexport const LAZY: Routes = [{ path: 'list', component: C }]`,
}
const IMPORTS = `import type { Routes } from '@angular/router'\nimport { A } from './a'\nimport { B } from './b'\nimport { X } from './x'\nimport { C } from './c'\nimport { D } from './d'\nimport { Side } from './side'\nimport { Auth, child, match, leave, load, res, titleRes } from './guards'\n`
const KIDS = `[{ path: 'x', component: X }]`
// Each route as [spread part, own part]; inline writes both in place, spread puts the first in a constant.
const ROUTES: [string, string][] = [
  [`path: 'a', canActivate: [Auth], data: { mode: 'm' }, resolve: { r: res }, title: titleRes, canDeactivate: [leave]`, `component: A`],
  [`path: 'b', canActivateChild: [child], canMatch: [match], runGuardsAndResolvers: 'always'`, `component: B, children: ${KIDS}`],
  [`component: C`, `path: 'c'`],
  [`path: 'd', component: D`, ``],
  [`redirectTo: '/a', pathMatch: 'full'`, `path: 'old'`],
  [`outlet: 'side'`, `path: 's', component: Side`],
  [`loadChildren: () => import('./lazy.routes').then((m) => m.LAZY), canLoad: [load]`, `path: 'lazy'`],
  [`loadComponent: () => import('./lc').then((m) => m.Lc)`, `path: 'lc'`],
]
const inline = `${IMPORTS}export const routes: Routes = [${ROUTES.map(([a, b]) => `{ ${[a, b].filter(Boolean).join(', ')} }`).join(', ')}]`
const spread = `${IMPORTS}${ROUTES.map(([a], i) => `const c${i} = { ${a} };`).join(' ')} export const routes: Routes = [${ROUTES.map(([, b], i) => `{ ...c${i}${b ? ', ' + b : ''} }`).join(', ')}]`
/** The graph and notes the tool reads with `table` as the root route file. */
function read(table: string, attribution = true) {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries({ ...FILES, '/app/app.routes.ts': table })) p.createSourceFile(k, v)
  const r = extractGraph(p, '/app', { attribution })
  return { nodes: r.graph.nodes, edges: r.graph.edges, notes: r.soundiness }
}
const swapped = `${IMPORTS}${ROUTES.map(([, b], i) => `const c${i} = { ${b} };`).join(' ')} export const routes: Routes = [${ROUTES.map(([a], i) => `{ ...c${i}, ${a} }`).join(', ')}]`
const nested = `${IMPORTS}${ROUTES.map(([a, b], i) => `const b${i} = { ${b} }; const c${i} = { ...b${i}, ${a} };`).join(' ')} export const routes: Routes = [${ROUTES.map((_r, i) => `{ ...c${i} }`).join(', ')}]`
const frozen = `${IMPORTS}${ROUTES.map(([a], i) => `const c${i} = Object.freeze({ ${a} });`).join(' ')} export const routes: Routes = [${ROUTES.map(([, b], i) => `{ ...c${i}${b ? ', ' + b : ''} }`).join(', ')}]`

/** The top-level members of an object body written as text, split at the commas outside brackets. */
function members(body: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of body) {
    if ('([{'.includes(ch)) depth++
    if (')]}'.includes(ch)) depth--
    if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
// One table per route and member: that member alone in a constant, everything else written in place.
const single = ROUTES.flatMap(([a, b], i) => {
  const all = members([a, b].filter(Boolean).join(', '))
  return all.map((m, k) => {
    const rest = all.filter((_x, j) => j !== k)
    const table = `${IMPORTS}const only = { ${m} }; export const routes: Routes = [${ROUTES.map(([x, y], j) => (j === i ? `{ ...only${rest.length ? ', ' + rest.join(', ') : ''} }` : `{ ${[x, y].filter(Boolean).join(', ')} }`)).join(', ')}]`
    return [`route ${i}, ${m.split(':')[0]}`, table] as [string, string]
  })
})

describe('spread of a constant object = the object written inline', () => {
  it('the own part in the constant and the rest written in place', () => { expect(read(swapped)).toEqual(read(inline)) })
  it('a constant that spreads another', () => { expect(read(nested)).toEqual(read(inline)) })
  it('a frozen constant', () => { expect(read(frozen)).toEqual(read(inline)) })
  it('control: the inline table has screens, guarded edges and a must edge', () => {
    const g = read(inline)
    expect(g.nodes.filter((n) => n.kind === 'screen').map((n) => n.route).sort()).toEqual(['/a', '/b', '/b/x', '/c', '/d', '/lazy/list', '/lc'])
    expect(g.edges.some((e) => e.modality === 'must')).toBe(true)
  })
  it('with attribution', () => { expect(read(spread)).toEqual(read(inline)) })
  it('without attribution', () => { expect(read(spread, false)).toEqual(read(inline, false)) })
  it('control: the per-member family covers every member of every route', () => { expect(single.length).toBe(ROUTES.flatMap(([a, b]) => members([a, b].filter(Boolean).join(', '))).length) })
})

describe('one member of one route in a constant = the route written inline', () => {
  const want = read(inline)
  it.each(single)('%s', (_name, table) => { expect(read(table)).toEqual(want) })
})

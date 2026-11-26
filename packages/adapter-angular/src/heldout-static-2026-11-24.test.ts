// H4 (plan of 24 Nov): a constant kept in a static field, as a route path and as a navigation target.
// As a path it is read as declared, whether or not the field is readonly and whether it holds a value
// or an object; as a target it stays at may unless the field is readonly and holds a plain value (G15).
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

const NG = `import { Component } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`
/** A standalone component class `n` with template `tpl`, class body `body` and lines `pre` above it. */
const page = (n: string, tpl: string, body = '', pre = '') => `${NG}${pre}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [RouterLink, RouterOutlet], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { Root } from './root'\nimport { routes } from './app.routes'\nbootstrapApplication(Root, { providers: [provideRouter(routes)] })`
/**
 * The edges and screens of an app whose class `U` is `u`: screen A at path `aPath` links to `/b` and
 * navigates to `navTarget` by the router call `call` writes; `extra` is written after `U`.
 */
function edges(u: string, aPath: string, navTarget: string, extra = '', call = (t: string) => `this.r.navigate([${t}])`) {
  const p = new Project({ useInMemoryFileSystem: true })
  const files: Record<string, string> = {
    '/app/main.ts': MAIN, '/app/root.ts': page('Root', '<router-outlet></router-outlet>'), '/app/u.ts': `${u}\n${extra}`,
    '/app/app.routes.ts': `import { A } from './a'\nimport { B } from './b'\nimport { U } from './u'\nexport const routes = [{ path: ${aPath}, component: A }, { path: 'b', component: B }]`,
    '/app/a.ts': page('A', '<a routerLink="/b">b</a><button (click)="go()">go</button>', `constructor(private r: Router) {} go() { ${call(navTarget)} }`, `import { U } from './u'\n`),
    '/app/b.ts': page('B', '<p>b</p>'),
  }
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  const r = extractGraph(p, '/app', { attribution: true })
  return r.graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort().join(' ; ') + ' | ' + r.graph.nodes.filter((n) => n.kind === 'screen').map((n) => n.route).sort().join(' ')
}
describe('static field constants', () => {
  it.each([
    ['readonly plain static as path and target', `export class U { static readonly A = 'a'; static readonly B = '/b' }`, 'U.A', 'U.B', 'n_a -> n_b must ; n_a -> n_b must | /a /b'],
    ['non-readonly static as path; readonly target', `export class U { static A = 'a'; static readonly B = '/b' }`, 'U.A', 'U.B', 'n_a -> n_b must ; n_a -> n_b must | /a /b'],
    ['non-readonly static as target: may, the literal link must', `export class U { static A = 'a'; static B = '/b' }`, `'a'`, 'U.B', 'n_a -> n_b may ; n_a -> n_b must | /a /b'],
    ['object in a static, path and target: the target may, the literal link must', `export class U { static C = { A: 'a', B: '/b' } }`, 'U.C.A', 'U.C.B', 'n_a -> n_b may ; n_a -> n_b must | /a /b'],
    ['object in a readonly static, path and target', `export class U { static readonly C = { A: 'a', B: '/b' } }`, 'U.C.A', 'U.C.B', 'n_a -> n_b may ; n_a -> n_b must | /a /b'],
  ])('%s', (_name, u, aPath, target, want) => { expect(edges(u, aPath, target)).toBe(want) })
  it.each([
    ['not readonly: may, the literal link must', `export class U { static B = '/b' }`, 'n_a -> n_b may ; n_a -> n_b must | /a /b'],
    ['readonly: must', `export class U { static readonly B = '/b' }`, 'n_a -> n_b must ; n_a -> n_b must | /a /b'],
  ])('a static field read as a URL target, %s', (_name, u, want) => { expect(edges(u, `'a'`, 'U.B', '', (t) => `this.r.navigateByUrl(${t})`)).toBe(want) })
  it('a static object the program writes is read neither as a path nor as a target', () => {
    expect(edges(`export class U { static C = { A: 'a', B: '/b' } }`, 'U.C.A', 'U.C.B', `U.C.B = '/x'`)).toBe('o_A -> n_b may ; o_A -> u_o_A unknown | /b')
  })
})

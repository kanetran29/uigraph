import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

/** A project of in-memory files, keyed by path. */
function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
}

/** Every edge out of `from`, as sorted [destination node, modality] pairs. */
function edgesFrom(files: Record<string, string>, from = '/src'): [string, string][] {
  const { graph } = extractGraph(inMemory(files), '/app')
  return graph.edges
    .filter((e) => e.from === routeId(from))
    .map((e) => [e.to, e.modality] as [string, string])
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
}

const PAGE = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-p', standalone: true, template: '<p>x</p>' })\nexport class P {}`
const SHELL = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-shell', standalone: true, template: '<router-outlet></router-outlet>' })\nexport class Shell {}`
const AUTH = `const auth = () => Math.random() > 0.5\n`

/** The routes of a small application: /src, /about and /login, plus `extra` rows. */
const routes = (extra = '', head = '') =>
  `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\n${head}${AUTH}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'about', component: P },\n  { path: 'login', component: P },\n${extra}]\n`

/** The source component: a template, a body, text before the class and extra decorator properties. */
const src = (body: string, tpl = '<p>x</p>', pre = '', deco = '') =>
  `import { Component, HostListener } from '@angular/core'\n${pre}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, ${deco}template: \`${tpl}\` })\nexport class SrcComponent {\n  constructor(private router: Router) {}\n${body}\n}`

/** An application whose source component is `component`, with the usual routes. */
const app = (component: string, extra: Record<string, string> = {}) => ({
  '/app/app.routes.ts': routes(),
  '/app/p.component.ts': PAGE,
  '/app/src.component.ts': component,
  ...extra,
})

const ABOUT = routeId('/about')
const BTN = '<button (click)="go()">x</button>'
const GO = `  go() { this.router.navigate(['/about']) }`

describe('M3: a shared parameter route is not run again by a relative navigation that keeps its parameter', () => {
  /** /p/:id with children a (the source) and b, and a link written `link` from a. */
  const shared = (props: string, link: string) => ({
    '/app/app.routes.ts': routes(`  { path: 'p/:id', component: Shell, ${props}, children: [{ path: 'a', component: SrcComponent }, { path: 'b', component: P }] },\n`, `import { Shell } from './shell.component'\n`),
    '/app/p.component.ts': PAGE,
    '/app/shell.component.ts': SHELL,
    '/app/src.component.ts': src('', `<a routerLink="${link}">b</a>`),
  })
  const B = routeId('/p/:id/b')

  it('is must with canActivate under pathParamsChange', () => {
    expect(edgesFrom(shared(`canActivate: [auth], runGuardsAndResolvers: 'pathParamsChange'`, '../b'), '/p/:id/a')).toEqual([[B, 'must']])
  })

  it('is must with canActivate under the default policy', () => {
    expect(edgesFrom(shared(`canActivate: [auth]`, '../b'), '/p/:id/a')).toEqual([[B, 'must']])
  })

  it('is must with a resolver under the default policy', () => {
    expect(edgesFrom(shared(`resolve: { d: auth }`, '../b'), '/p/:id/a')).toEqual([[B, 'must']])
  })

  it('stays may when the address names the parameter again, which can change it', () => {
    const edges = edgesFrom(shared(`canActivate: [auth]`, '/p/1/b'), '/p/:id/a')
    expect(edges).toEqual([[B, 'may']])
  })

  it('stays may under pathParamsChange when the address names the parameter again, which can change it', () => {
    // pathParamsChange ignores matrix parameters, so only the path parameter's own check runs the guard again (sweep mutant 53).
    expect(edgesFrom(shared(`canActivate: [auth], runGuardsAndResolvers: 'pathParamsChange'`, '/p/1/b'), '/p/:id/a')).toEqual([[B, 'may']])
  })

  it('stays may where runGuardsAndResolvers asks to run always', () => {
    expect(edgesFrom(shared(`canActivate: [auth], runGuardsAndResolvers: 'always'`, '../b'), '/p/:id/a')).toEqual([[B, 'may']])
  })
})

describe('M5: a module-level function or static member that a handler calls unconditionally', () => {
  it('is must for a function declaration called by a handler', () => {
    const c = src(`  onClick() { nav(this.router) }`, '<button (click)="onClick()">x</button>', `function nav(r: Router) { r.navigate(['/about']) }`)
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'must']])
  })

  it('is must for a const arrow called by a handler', () => {
    const c = src(`  onClick() { nav(this.router) }`, '<button (click)="onClick()">x</button>', `const nav = (r: Router) => { r.navigate(['/about']) }`)
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'must']])
  })

  it('is must for a static method called by a handler', () => {
    const c = src(`  onClick() { SrcComponent.go(this.router) }\n  static go(r: Router) { r.navigate(['/about']) }`, '<button (click)="onClick()">x</button>')
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'must']])
  })

  it('stays may when the only call sits under a branch', () => {
    const c = src(`  onClick() { if (this.x) { nav(this.router) } }`, '<button (click)="onClick()">x</button>', `function nav(r: Router) { r.navigate(['/about']) }`)
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'may']])
  })

  it('stays may when nothing in the file calls the function', () => {
    const c = src(`  onClick() { }`, '<button (click)="onClick()">x</button>', `function nav(r: Router) { r.navigate(['/about']) }`)
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'may']])
  })

  it('stays may for a static method whose only call sits under a branch', () => {
    const c = src(`  onClick() { if (this.x) { SrcComponent.go(this.router) } }\n  static go(r: Router) { r.navigate(['/about']) }`, '<button (click)="onClick()">x</button>')
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'may']])
  })
})

describe('M6: single-quoted event bindings and host listeners are handlers', () => {
  it('reads (click)=\'go()\' in an inline template', () => {
    expect(edgesFrom(app(src(GO, `<button (click)='go()'>x</button>`)))).toEqual([[ABOUT, 'must']])
  })

  it('reads (click)=\'go()\' in a templateUrl file', () => {
    const c = src(GO, '').replace('template: ``', `templateUrl: './src.component.html'`)
    expect(edgesFrom(app(c, { '/app/src.component.html': `<button (click)='go()'>x</button>` }))).toEqual([[ABOUT, 'must']])
  })

  it('reads a host metadata listener', () => {
    expect(edgesFrom(app(src(GO, '<p>x</p>', '', `host: { '(click)': 'go()' }, `)))).toEqual([[ABOUT, 'must']])
  })

  it('still holds a single-quoted binding under a template condition at may', () => {
    expect(edgesFrom(app(src(GO, `<button *ngIf="x" (click)='go()'>x</button>`)))).toEqual([[ABOUT, 'may']])
  })

  it('holds a host listener that is more than a bare call at may', () => {
    expect(edgesFrom(app(src(GO, '<p>x</p>', '', `host: { '(click)': 'x && go()' }, `)))).toEqual([[ABOUT, 'may']])
  })
})

describe('M7: an await or default that precedes the navigation demotes it', () => {
  const clicked = (body: string) => app(src(body, BTN))

  it('for await in an earlier statement', () => {
    expect(edgesFrom(clicked(`  async go() { for await (const a of this.s()) { } this.router.navigate(['/about']) }\n  s(): any { return null }`))).toEqual([[ABOUT, 'may']])
  })
})

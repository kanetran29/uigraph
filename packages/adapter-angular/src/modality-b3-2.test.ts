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
const LOGIN = routeId('/login')
const BTN = '<button (click)="go()">x</button>'

describe('M7: an await or default that precedes the navigation demotes it', () => {
  const clicked = (body: string) => app(src(body, BTN))

  it('an await earlier in the same array literal', () => {
    expect(edgesFrom(clicked(`  async go() { const r = [await this.load(), this.router.navigate(['/about'])] }\n  load() { return 1 }`))).toEqual([[ABOUT, 'may']])
  })

  it('an await in an earlier argument of the call that holds it', () => {
    expect(edgesFrom(clicked(`  async go() { this.sink(await this.load(), this.router.navigate(['/about'])) }\n  load() { return 1 }\n  sink(a: any, b: any) { }`))).toEqual([[ABOUT, 'may']])
  })

  it('a destructuring default', () => {
    expect(edgesFrom(clicked(`  o: any = {}\n  go() { const { a = this.router.navigate(['/about']) } = this.o }`))).toEqual([[ABOUT, 'may']])
  })

  it('stays must when the await comes after the navigation in the same statement', () => {
    expect(edgesFrom(clicked(`  async go() { const r = [this.router.navigate(['/about']), await this.load()] }\n  load() { return 1 }`))).toEqual([[ABOUT, 'must']])
  })

  it('stays must for an await inside a function declared in an earlier expression', () => {
    expect(edgesFrom(clicked(`  go() { const r = [async () => { await 1 }, this.router.navigate(['/about'])] }`))).toEqual([[ABOUT, 'must']])
  })
})

describe('M8: a navigation in a condition, and a hook an ancestor class defines', () => {
  const clicked = (body: string, pre = '') => app(src(body, BTN, pre))

  it('an if condition is superseded by a navigation in its branch', () => {
    expect(edgesFrom(clicked(`  go() { if (this.router.navigate(['/about'])) { this.router.navigate(['/login']) } }`))).toEqual([[ABOUT, 'may'], [LOGIN, 'may']])
  })

  it('a while condition is superseded by a navigation in its body', () => {
    expect(edgesFrom(clicked(`  go() { while (this.router.navigate(['/about'])) { this.router.navigate(['/login']) } }`))).toEqual([[ABOUT, 'may'], [LOGIN, 'may']])
  })

  it('a navigation in the branch itself is not superseded by an if condition without one', () => {
    expect(edgesFrom(clicked(`  go() { if (this.x) { this.router.navigate(['/about']) } }`))).toEqual([[ABOUT, 'may']])
  })

  it('a later hook that the base class defines supersedes a navigation in ngOnInit', () => {
    const base = `class Base { ngAfterViewInit() { this.router.navigate(['/login']) } }\n`
    const c = src(`  ngOnInit() { this.router.navigate(['/about']) }`, '<p>x</p>', base).replace('class SrcComponent {', 'class SrcComponent extends Base {').replace('constructor(private router: Router) {}', 'constructor(public router: Router) { super() }')
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'may'], [LOGIN, 'may']])
  })
})

describe('M9 and G7: an awaited navigation finishes before what follows it', () => {
  const clicked = (body: string) => app(src(body, BTN))

  it('an await in parentheses', () => {
    expect(edgesFrom(clicked(`  async go() { await (this.router.navigate(['/about'])); this.router.navigate(['/login']) }`))).toEqual([[ABOUT, 'must'], [LOGIN, 'may']])
  })

  it('an await on a promise chain', () => {
    expect(edgesFrom(clicked(`  async go() { await this.router.navigate(['/about']).then((x) => x); this.router.navigate(['/login']) }`))).toEqual([[ABOUT, 'must'], [LOGIN, 'may']])
  })

  it('a plain await, as before', () => {
    expect(edgesFrom(clicked(`  async go() { await this.router.navigate(['/about']); this.router.navigate(['/login']) }`))).toEqual([[ABOUT, 'must'], [LOGIN, 'may']])
  })

  it('a navigation that is not awaited is superseded', () => {
    expect(edgesFrom(clicked(`  async go() { this.router.navigate(['/about']).then((x) => x); this.router.navigate(['/login']) }`))).toEqual([[ABOUT, 'may'], [LOGIN, 'must']])
  })

  it('a caller that awaits the callee does not cancel its awaited navigation', () => {
    const body = `  async onClick() { await this.go(); this.router.navigate(['/login']) }\n  async go() { await this.router.navigate(['/about']) }`
    expect(edgesFrom(app(src(body, '<button (click)="onClick()">x</button>')))).toEqual([[ABOUT, 'must'], [LOGIN, 'may']])
  })

  it('a caller that does not await the callee cancels its navigation', () => {
    const body = `  async onClick() { this.go(); this.router.navigate(['/login']) }\n  async go() { await this.router.navigate(['/about']) }`
    expect(edgesFrom(app(src(body, '<button (click)="onClick()">x</button>')))).toEqual([[ABOUT, 'may'], [LOGIN, 'must']])
  })

  it('a callee whose navigation is not awaited is cancelled even if the caller awaits it', () => {
    const body = `  async onClick() { await this.go(); this.router.navigate(['/login']) }\n  async go() { this.router.navigate(['/about']) }`
    expect(edgesFrom(app(src(body, '<button (click)="onClick()">x</button>')))).toEqual([[ABOUT, 'may'], [LOGIN, 'may']])
  })
})

describe('D13c and M12: a literal-true guard is decided by binding', () => {
  const guarded = (head: string, guard = 'gd') => ({
    '/app/app.routes.ts': routes(`  { path: 'gated', component: P, canActivate: [${guard}] },\n`, head),
    '/app/p.component.ts': PAGE,
    '/app/src.component.ts': src('', '<a routerLink="/gated">g</a>'),
  })
  const GATED = routeId('/gated')

  it('drops a const literal-true arrow', () => {
    expect(edgesFrom(guarded('const gd = () => true\n'))).toEqual([[GATED, 'must']])
  })

  it('keeps a let arrow that is reassigned', () => {
    expect(edgesFrom(guarded('let gd = () => true\ngd = auth\n'))).toEqual([[GATED, 'may']])
  })

  it('keeps a let arrow that is never reassigned, since only a const is read', () => {
    expect(edgesFrom(guarded('let gd = () => true\n'))).toEqual([[GATED, 'may']])
  })
})

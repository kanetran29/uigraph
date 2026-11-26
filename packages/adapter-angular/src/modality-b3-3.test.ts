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
const LOGIN = routeId('/login')
const BTN = '<button (click)="go()">x</button>'
const GO = `  go() { this.router.navigate(['/about']) }`

describe('D13c and M12: a literal-true guard is decided by binding', () => {
  const guarded = (head: string, guard = 'gd') => ({
    '/app/app.routes.ts': routes(`  { path: 'gated', component: P, canActivate: [${guard}] },\n`, head),
    '/app/p.component.ts': PAGE,
    '/app/src.component.ts': src('', '<a routerLink="/gated">g</a>'),
  })
  const GATED = routeId('/gated')

  it('follows an import to a const literal-true arrow', () => {
    const files = { ...guarded(`import { gd } from './guard'\n`), '/app/guard.ts': 'export const gd = () => true' }
    expect(edgesFrom(files)).toEqual([[GATED, 'must']])
  })

  it('follows an aliased import', () => {
    const files = { ...guarded(`import { gd as other } from './guard'\n`, 'other'), '/app/guard.ts': 'export const gd = () => true' }
    expect(edgesFrom(files)).toEqual([[GATED, 'must']])
  })

  // Finding K (G8): a guard named through a namespace import resolves to the same const.
  it('follows a namespace import to a const literal-true arrow (finding K)', () => {
    const files = { ...guarded(`import * as G from './guard'\n`, 'G.ok'), '/app/guard.ts': 'export const ok = () => true' }
    expect(edgesFrom(files)).toEqual([[GATED, 'must']])
  })

  it('keeps a guard read from a value typed typeof the namespace, and an element access (review K)', () => {
    const ns = { '/app/guard.ts': 'export const ok = () => true' }
    const typed = { ...guarded(`import * as G from './guard'\nconst x: typeof G = { ok: () => false } as any\n`, 'x.ok'), ...ns }
    expect(edgesFrom(typed)).toEqual([[GATED, 'may']])
    expect(edgesFrom({ ...guarded(`import * as G from './guard'\n`, "G['ok']"), ...ns })).toEqual([[GATED, 'may']])
  })

  it('keeps a namespace-imported guard that is not literal true', () => {
    const files = { ...guarded(`import * as G from './guard'\n`, 'G.ok'), '/app/guard.ts': 'export const ok = () => Math.random() > 0.5' }
    expect(edgesFrom(files)).toEqual([[GATED, 'may']])
  })

  it('keeps an imported guard that is not literal true', () => {
    const files = { ...guarded(`import { gd } from './guard'\n`), '/app/guard.ts': 'export const gd = () => Math.random() > 0.5' }
    expect(edgesFrom(files)).toEqual([[GATED, 'may']])
  })

  it('uses the binding at the guard, not a same-named const in the file of the table', () => {
    const files = {
      '/app/app.routes.ts': routes(`  GATED_ROUTE,\n`, `import { GATED_ROUTE } from './gated.route'\nconst gd = () => true\n`),
      '/app/gated.route.ts': `import { P } from './p.component'\nfunction gd() { return Math.random() > 0.5 }\nexport const GATED_ROUTE = { path: 'gated', component: P, canActivate: [gd] }\n`,
      '/app/p.component.ts': PAGE,
      '/app/src.component.ts': src('', '<a routerLink="/gated">g</a>'),
    }
    expect(edgesFrom(files)).toEqual([[GATED, 'may']])
  })
})

describe('M3: a matrix-parameter object after the leading dots changes the kept segment', () => {
  /** /p/:id with the '' child, a (the source) and b; `guard` is the shell's own guard text, `member` the source's body, `tpl` its template. */
  const withMatrix = (guard: string, tpl: string, body = '') => ({
    '/app/app.routes.ts': routes(`  { path: 'p/:id', component: Shell, ${guard}, children: [{ path: '', component: P }, { path: 'a', component: SrcComponent }, { path: 'b', component: P }] },\n`, `import { Shell } from './shell.component'\n`),
    '/app/p.component.ts': PAGE,
    '/app/shell.component.ts': SHELL,
    '/app/src.component.ts': src(body, tpl).replace('constructor(private router: Router) {}', 'constructor(private router: Router, private route: ActivatedRoute) {}'),
  })
  const PARENT = routeId('/p/:id')
  const B = routeId('/p/:id/b')
  const DEFAULT = 'canActivate: [auth]'
  const PP = `canActivate: [auth], runGuardsAndResolvers: 'pathParamsChange'`

  it("['../', {m: 1}] re-runs the shared route's guard under the default policy", () => {
    expect(edgesFrom(withMatrix(DEFAULT, `<a [routerLink]="['../', {m: 1}]">up</a>`), '/p/:id/a')).toEqual([[PARENT, 'may']])
  })

  it("['../', {m: 1}] is must under pathParamsChange, which ignores matrix parameters", () => {
    expect(edgesFrom(withMatrix(PP, `<a [routerLink]="['../', {m: 1}]">up</a>`), '/p/:id/a')).toEqual([[PARENT, 'must']])
  })

  it("['../', {m: 1}, 'b'] is may under the default policy", () => {
    expect(edgesFrom(withMatrix(DEFAULT, `<a [routerLink]="['../', {m: 1}, 'b']">b</a>`), '/p/:id/a')).toEqual([[B, 'may']])
  })

  it('navigate(["../", {m: 1}, "b"], { relativeTo }) is may under the default policy', () => {
    const body = `  go() { this.router.navigate(['../', {m: 1}, 'b'], { relativeTo: this.route }) }`
    expect(edgesFrom(withMatrix(DEFAULT, BTN, body), '/p/:id/a')).toEqual([[B, 'may']])
  })

  it('a matrix object after a named command leaves the kept segments alone: must', () => {
    expect(edgesFrom(withMatrix(DEFAULT, `<a [routerLink]="['../b', {m: 1}]">b</a>`), '/p/:id/a')).toEqual([[B, 'must']])
  })
})

describe('M5: only a handler of a component or directive makes a helper call unconditional', () => {
  const HELPER = `function nav(r: Router) { r.navigate(['/about']) }`
  const clicked = (pre: string, body = `  onClick() { }`) => app(src(body, '<button (click)="onClick()">x</button>', pre))

  it('a call at module top level is may', () => {
    expect(edgesFrom(clicked(`${HELPER}\ndeclare const gr: Router\nnav(gr)`))).toEqual([[ABOUT, 'may']])
  })

  it('a call in the constructor of a plain class is may', () => {
    expect(edgesFrom(clicked(`${HELPER}\nclass Plain { constructor(r: Router) { nav(r) } }`))).toEqual([[ABOUT, 'may']])
  })

  it('a call in ngOnInit of an @Injectable class is may', () => {
    expect(edgesFrom(clicked(`${HELPER}\n@Injectable()\nclass Svc { constructor(private r: Router) {} ngOnInit() { nav(this.r) } }`))).toEqual([[ABOUT, 'may']])
  })

  it('a call in the constructor of the component is must', () => {
    expect(edgesFrom(clicked(HELPER, `  ngOnInit() { nav(this.router) }`))).toEqual([[ABOUT, 'must']])
  })
})

describe('M5: what a second caller does after calling the helper supersedes it', () => {
  const two = (pre: string, a: string, b: string) => app(src(`  go() { ${a} }\n  other() { ${b} }`, '<button (click)="go()">a</button><button (click)="other()">b</button>', pre))

  it('a function that another handler follows with a navigation is may', () => {
    const c = two(`function nav(r: Router) { r.navigate(['/about']) }`, 'nav(this.router)', `nav(this.router); this.router.navigate(['/login'])`)
    expect(edgesFrom(c)).toEqual([[ABOUT, 'may'], [LOGIN, 'must']])
  })

  it('a static member that another handler follows with a navigation is may', () => {
    const c = two('', 'SrcComponent.nav(this.router)', `SrcComponent.nav(this.router); this.router.navigate(['/login'])`)
    c['/app/src.component.ts'] = c['/app/src.component.ts']!.replace(/\}$/, `  static nav(r: Router) { r.navigate(['/about']) }\n}`)
    expect(edgesFrom(c)).toEqual([[ABOUT, 'may'], [LOGIN, 'must']])
  })

  it('a const arrow that another handler follows with a navigation is may', () => {
    const c = two(`const nav = (r: Router) => { r.navigate(['/about']) }`, 'nav(this.router)', `nav(this.router); this.router.navigate(['/login'])`)
    expect(edgesFrom(c)).toEqual([[ABOUT, 'may'], [LOGIN, 'must']])
  })

  it('an awaited helper is finished before the caller goes on (G7)', () => {
    const c = app(src(`  async go() { await nav(this.router); this.router.navigate(['/login']) }`, BTN, `async function nav(r: Router) { await r.navigate(['/about']) }`))
    expect(edgesFrom(c)).toEqual([[ABOUT, 'must'], [LOGIN, 'may']])
  })
})

describe('M5: a helper held in a let may be reassigned', () => {
  it('a reassigned let arrow is not followed', () => {
    const pre = `let nav = (r: Router) => { r.navigate(['/about']) }\nnav = (r: Router) => { }`
    expect(edgesFrom(app(src(`  go() { nav(this.router) }`, BTN, pre)))).toEqual([[ABOUT, 'may']])
  })
})

describe('M7: an await inside the navigation call itself, or in an expression-bodied arrow', () => {
  const clicked = (body: string) => app(src(body, BTN))

  it('an await in the state argument', () => {
    expect(edgesFrom(clicked(`  async go() { this.router.navigate(['/about'], { state: { s: await this.get() } }) }\n  get() { return 1 }`))).toEqual([[ABOUT, 'may']])
  })

  it('an await in the queryParams argument', () => {
    expect(edgesFrom(clicked(`  async go() { this.router.navigate(['/about'], { queryParams: { q: await this.get() } }) }\n  get() { return 1 }`))).toEqual([[ABOUT, 'may']])
  })

  it('an await in the receiver', () => {
    expect(edgesFrom(clicked(`  async go() { (await this.get()).navigate(['/about']) }\n  get(): any { return this.router }`))).toEqual([[ABOUT, 'may']])
  })

  it('an await earlier in an expression-bodied arrow field', () => {
    expect(edgesFrom(clicked(`  go = async () => this.sink(await this.get(), this.router.navigate(['/about']))\n  get() { return 1 }\n  sink(a: any, b: any) { }`))).toEqual([[ABOUT, 'may']])
  })

  it('stays must for an await after the navigation in an expression-bodied arrow field', () => {
    expect(edgesFrom(clicked(`  go = async () => this.sink(this.router.navigate(['/about']), await this.get())\n  get() { return 1 }\n  sink(a: any, b: any) { }`))).toEqual([[ABOUT, 'must']])
  })
})

describe('M9: a promise-chain member passed as an argument is not a call', () => {
  it('.then passed to Promise.resolve does not await the navigation', () => {
    const body = `  async go() { await Promise.resolve(this.router.navigate(['/about']).then); this.router.navigate(['/login']) }`
    expect(edgesFrom(app(src(body, BTN)))).toEqual([[ABOUT, 'may'], [LOGIN, 'may']])
  })
})

describe('B3-MULTI: a file with two components keeps the new paths at their old reasons', () => {
  const OTHER = routeId('/other')
  /** A file that declares SrcComponent and OtherComponent, on /src and /other. */
  const two = (srcBody: string, otherBody: string, srcDeco = '', pre = '', otherTpl = '<p>o</p>') => {
    const base = src(srcBody, '<button (click)="go()">x</button>', pre, srcDeco)
    const other = `\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-other', standalone: true, template: \`${otherTpl}\` })\nexport class OtherComponent {\n  constructor(private router: Router) {}\n${otherBody}\n}`
    return {
      '/app/app.routes.ts': routes(`  { path: 'other', component: OtherComponent },\n`).replace(`import { SrcComponent }`, `import { SrcComponent, OtherComponent }`),
      '/app/p.component.ts': PAGE,
      '/app/src.component.ts': base + other,
    }
  }

  it('a helper only the other component calls is may on both screens', () => {
    const f = two('  go() { }', '  ngOnInit() { nav(this.router) }', '', `function nav(r: Router) { r.navigate(['/about']) }`)
    expect(edgesFrom(f, '/src')).toEqual([[ABOUT, 'may']])
    expect(edgesFrom(f, '/other')).toEqual([[ABOUT, 'may']])
  })

  it('a static member only the other component calls is may on both screens', () => {
    const f = two('  go() { }\n  static nav(r: Router) { r.navigate([\'/about\']) }', '  ngOnInit() { SrcComponent.nav(this.router) }')
    expect(edgesFrom(f, '/src')).toEqual([[ABOUT, 'may']])
    expect(edgesFrom(f, '/other')).toEqual([[ABOUT, 'may']])
  })

  it('a host listener of the other component is a handler of that component: must on its screen, no edge on the first', () => {
    const f = two('  go() { }', '  fire() { this.router.navigate([\'/about\']) }')
    f['/app/src.component.ts'] = f['/app/src.component.ts']!.replace(`selector: 'x-other', standalone: true,`, `selector: 'x-other', standalone: true, host: { '(click)': 'fire()' },`)
    expect(edgesFrom(f, '/src')).toEqual([])
    expect(edgesFrom(f, '/other')).toEqual([[ABOUT, 'must']])
  })
})

describe('B3-R2-CLASSDEF: a call that runs once at class definition is not a handler call', () => {
  const HELP = `function help(r: Router) { r.navigate(['/about']) }\nfunction Nav() { return (t: object, k: string) => {} }\nfunction NavC() { return (t: object) => {} }`
  const may = (body: string, pre = HELP) => expect(edgesFrom(app(src(body, BTN, pre)))).toEqual([[ABOUT, 'may']])

  it('static field initializer calling a helper is may', () => may(`  static boot = help(inject(Router))\n  go() {}`))
  it('static field initializer calling a static member is may', () => may(`  static boot = SrcComponent.go(inject(Router))\n  static go(r: Router) { r.navigate(['/about']) }\n  h() {}`))
  it('static field of a plain class in the component file is may', () => may(`  go() {}`, `${HELP}\nclass Boot { static b = help(inject(Router)) }`))
  it('static block is may', () => may(`  static { help(inject(Router)) }\n  go() {}`))
  it('method decorator argument is may', () => may(`  @Nav(help(inject(Router))) go() {}`))
  it('class decorator argument is may', () => {
    const c = src('  go() {}', BTN, `${HELP}\n@NavC(help(inject(Router)))`)
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'may']])
  })
  it('control: a static arrow called by a bound handler is must', () => {
    expect(edgesFrom(app(src(`  static nav = (r: Router) => { help(r) }\n  go() { SrcComponent.nav(this.router) }`, BTN, HELP)))).toEqual([[ABOUT, 'must']])
  })
  it('control: an instance field initializer behaves like the constructor, must', () => {
    expect(edgesFrom(app(src(`  x = help(this.router)`, '<p>x</p>', HELP)))).toEqual([[ABOUT, 'must']])
  })
})

describe('B3-R2-GEN: calling a generator runs none of its body', () => {
  const via = (fn: string, call: string) => edgesFrom(app(src(`  go() { ${call} }`, BTN, fn)))
  it('function* is may', () => expect(via(`function* help(r: Router) { r.navigate(['/about']); yield 1 }`, 'help(this.router)')).toEqual([[ABOUT, 'may']]))
  it('async function* is may', () => expect(via(`async function* help(r: Router) { r.navigate(['/about']); yield 1 }`, 'help(this.router)')).toEqual([[ABOUT, 'may']]))
  it('const function expression generator is may', () => expect(via(`const help = function* (r: Router) { r.navigate(['/about']); yield 1 }`, 'help(this.router)')).toEqual([[ABOUT, 'may']]))
  it('static *m is may', () => {
    expect(edgesFrom(app(src(`  static *help(r: Router) { r.navigate(['/about']); yield 1 }\n  go() { SrcComponent.help(this.router) }`, BTN)))).toEqual([[ABOUT, 'may']])
  })
  it('instance *m is may', () => {
    expect(edgesFrom(app(src(`  *help() { this.router.navigate(['/about']); yield 1 }\n  go() { this.help() }`, BTN)))).toEqual([[ABOUT, 'may']])
  })
})

describe('B3-R2-SQTEXT: a binding is read only from the attributes of an open tag', () => {
  const t = (tpl: string) => edgesFrom(app(src(GO, tpl)))
  it('binding-like text in another attribute value is may', () => expect(t(`<p title="use (click)='go()' here">x</p>`)).toEqual([[ABOUT, 'may']]))
})

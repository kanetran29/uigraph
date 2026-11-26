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

describe('B3-R2-SQTEXT: a binding is read only from the attributes of an open tag', () => {
  const t = (tpl: string) => edgesFrom(app(src(GO, tpl)))
  it('binding-like text in a text node is may', () => expect(t(`<p>press (click)='go()' to go</p>`)).toEqual([[ABOUT, 'may']]))
  it('double-quote twin in a text node is may', () => expect(t(`<p>press (click)="go()" to go</p>`)).toEqual([[ABOUT, 'may']]))
  it('control: a plain single-quoted binding is must', () => expect(t(`<button (click)='go()'>x</button>`)).toEqual([[ABOUT, 'must']]))
  it('control: after a binding with > in its value is must', () => expect(t(`<button [class.a]="n > 0" (click)='go()'>x</button>`)).toEqual([[ABOUT, 'must']]))
})

describe('B3-F1: a shadowed class name is not a call of the static member', () => {
  const STATIC = `  static go(r: Router) { r.navigate(['/about']) }`
  const clicked = (body: string, pre = '') => app(src(`${body}\n${STATIC}`, '<button (click)="onClick()">x</button>', pre))

  it('a local const that shadows the class', () => {
    expect(edgesFrom(clicked(`  onClick() { const SrcComponent = { go(r: Router) { } }; SrcComponent.go(this.router) }`))).toEqual([[ABOUT, 'may']])
  })

  it('a parameter that shadows the class', () => {
    expect(edgesFrom(clicked(`  onClick() { this.run({ go(r: Router) { } }) }\n  run(SrcComponent: { go(r: Router): void }) { SrcComponent.go(this.router) }`))).toEqual([[ABOUT, 'may']])
  })

  it('a nested class that shadows the class', () => {
    expect(edgesFrom(clicked(`  onClick() { class SrcComponent { static go(r: Router) { } } SrcComponent.go(this.router) }`))).toEqual([[ABOUT, 'may']])
  })
})

describe('B3-F2: a helper or static member reached any way but a plain call is not followed', () => {
  const both = (body: string, pre = '', extra = '') =>
    app(src(`${body}\n${extra}`, '<button (click)="go()">a</button><button (click)="go2()">b</button>', pre))
  const HELP = `function help(r: Router) { r.navigate(['/about']) }`
  const WANT: [string, string][] = [[ABOUT, 'may'], [LOGIN, 'must']]

  it('a helper called through an alias before a navigation', () => {
    const c = both(`  go() { help(this.router) }\n  go2() { const h = help; h(this.router); this.router.navigate(['/login']) }`, HELP)
    expect(edgesFrom(c)).toEqual(WANT)
  })

  it('a helper passed as a callback', () => {
    const c = both(`  go() { help(this.router) }\n  go2() { [this.router].forEach(help); this.router.navigate(['/login']) }`, HELP)
    expect(edgesFrom(c)).toEqual(WANT)
  })

  it('a static member called through this in another static', () => {
    const c = both(`  go() { SrcComponent.run(this.router) }\n  go2() { SrcComponent.run2(this.router) }`, '', `  static run(r: Router) { r.navigate(['/about']) }\n  static run2(r: Router) { this.run(r); r.navigate(['/login']) }`)
    expect(edgesFrom(c)).toEqual(WANT)
  })

  it('a static member called through a subclass', () => {
    const c = both(`  go() { SrcComponent.run(this.router) }\n  go2() { Sub.run(this.router); this.router.navigate(['/login']) }`, `class Base {}`, `  static run(r: Router) { r.navigate(['/about']) }`)
    c['/app/src.component.ts'] += `\nclass Sub extends SrcComponent {}`
    expect(edgesFrom(c)).toEqual(WANT)
  })

  it('an exported helper that another file may call', () => {
    const c: Record<string, string> = both(`  go() { help(this.router) }`, `export ${HELP}`)
    c['/app/other.ts'] = `import { help } from './src.component'\nimport type { Router } from '@angular/router'\nexport function other(r: Router) { help(r); r.navigate(['/login']) }`
    expect(edgesFrom(c)).toEqual([[ABOUT, 'may']])
  })
})

describe('R4-MUST-1: a route policy the program writes after the route is built is unknown', () => {
  const B = routeId('/p/:id/b')
  /** A table of p/:id (guarded, shared) built as `table`, then `after` run over it; a link ../b from /p/:id/a. */
  const written = (table: string, after: string) => ({
    '/app/app.routes.ts': `import type { Route, Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nimport { Shell } from './shell.component'\n${AUTH}${table}\n${after}\n`,
    '/app/p.component.ts': PAGE,
    '/app/shell.component.ts': SHELL,
    '/app/src.component.ts': src('', `<a routerLink="../b">b</a>`),
  })
  const R = `const R: Route = { path: 'p/:id', component: Shell, canActivate: [auth], children: [{ path: 'a', component: SrcComponent }, { path: 'b', component: P }] }\nexport const routes: Routes = [R]`
  const LIT = `export const routes: Routes = [{ path: 'p/:id', component: Shell, canActivate: [auth], children: [{ path: 'a', component: SrcComponent }, { path: 'b', component: P }] }]`
  const forms: [string, string, string][] = [
    ['an assignment to the route', R, `R.runGuardsAndResolvers = 'always'`],
    ['an assignment in a helper', R, `function setup(r: Route) { r.runGuardsAndResolvers = 'always' }\nsetup(R)`],
    ['an assignment through an element of the table', LIT, `routes[0]!.runGuardsAndResolvers = 'always'`],
    ['a forEach over the table', LIT, `routes.forEach(r => { r.runGuardsAndResolvers = 'always' })`],
    ['a for-of over the table', LIT, `for (const r of routes) r.runGuardsAndResolvers = 'always'`],
    ['an Object.assign onto the table', LIT, `Object.assign(routes[0]!, { runGuardsAndResolvers: 'always' as const })`],
  ]
  for (const [name, table, after] of forms) {
    it(`is may after ${name}`, () => {
      expect(edgesFrom(written(table, after), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  it('stays must when the policy is only a property of a route the reader reads', () => {
    const lit = LIT.replace(`canActivate: [auth],`, `canActivate: [auth], runGuardsAndResolvers: 'pathParamsChange',`)
    expect(edgesFrom(written(lit, ''), '/p/:id/a')).toEqual([[B, 'must']])
  })
})

describe('R4-MUST-2: a relativeTo base the program reassigns or shadows is not the own route', () => {
  const AB = routeId('/p/:id/a/b')
  /** p/:id (guarded shell) with a (the source, child b) and b; the source's class body is `body`, its handler go(). */
  const base = (body: string) => ({
    '/app/app.routes.ts': routes(`  { path: 'p/:id', component: Shell, canActivate: [auth], children: [{ path: 'a', component: SrcComponent, children: [{ path: 'b', component: P }] }, { path: 'b', component: P }] },\n`, `import { Shell } from './shell.component'\n`),
    '/app/p.component.ts': PAGE,
    '/app/shell.component.ts': SHELL,
    '/app/src.component.ts': `import { Component, inject } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '<button (click)="go()">x</button>' })\nexport class SrcComponent {\n${body}\n}`,
  })
  const NAV = `this.router.navigate(['./b'], { relativeTo: this.route })`
  const cases: [string, string][] = [
    ['a field reassigned in the constructor', `private router = inject(Router)\nprivate route = inject(ActivatedRoute)\nconstructor() { this.route = this.route.parent! }\ngo() { ${NAV} }`],
    ['a field reassigned in a method', `private router = inject(Router)\nprivate route = inject(ActivatedRoute)\nup() { this.route = this.route.parent! }\ngo() { this.up(); ${NAV} }`],
    ['a constructor parameter property reassigned', `constructor(private router: Router, private route: ActivatedRoute) { this.route = route.parent! }\ngo() { ${NAV} }`],
    ['a local that shadows the parameter property', `constructor(private router: Router, private route: ActivatedRoute) {}\ngo() { const route = this.route.parent!; this.router.navigate(['./b'], { relativeTo: route }) }`],
    ['a local that shadows the inject field', `private router = inject(Router)\nprivate route = inject(ActivatedRoute)\ngo() { const route = this.route.parent!; this.router.navigate(['./b'], { relativeTo: route }) }`],
  ]
  for (const [name, body] of cases) {
    it(`is may with ${name}`, () => {
      expect(edgesFrom(base(body), '/p/:id/a')).toEqual([[AB, 'may']])
    })
  }

  /** A route held by a base class takes whatever the subclass passes to super(...), so a target relative to it has an unreadable base. */
  for (const [name, arg] of [['a parent route', 'r.parent!'], ['the same route', 'r']] as const) {
    it(`is may when relativeTo is a base-class field the subclass fed with ${name}`, () => {
      const files = {
        ...base(''),
        '/app/src.component.ts': `import { Component } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\nclass Base { constructor(protected route: ActivatedRoute, protected router: Router) {} }\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '<button (click)="go()">x</button>' })\nexport class SrcComponent extends Base {\n  constructor(r: ActivatedRoute, router: Router) { super(${arg}, router) }\n  go() { this.router.navigate(['../b'], { relativeTo: this.route }) }\n}`,
      }
      expect(edgesFrom(files, '/p/:id/a')).toEqual([[routeId('/p/:id/b'), 'may']])
    })
  }

  const B = routeId('/p/:id/b')
  /** A source component with `pre` before the class, `deco` extra decorator properties, `tpl` as its template and `body` as its class body. */
  const src = (pre: string, deco: string, tpl: string, body: string) => ({
    ...base(''),
    '/app/src.component.ts': `import { Component, inject } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\n${pre}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, ${deco} template: '${tpl}' })\nexport class SrcComponent {\n${body}\n}`,
  })
  const BTN = '<button (click)="go()">x</button>'
  const NAVB = `this.router.navigate(['../b'], { relativeTo: this.route })`
  const INJ = `private router = inject(Router)\nprivate route = inject(ActivatedRoute)\n`
  const writes: [string, string, string][] = [
    ['an element write by name on an inject field', '', `${INJ}up() { this['route'] = this.route.parent! }\ngo() { this.up(); ${NAVB} }`],
    ['an element write by name on a constructor parameter property', '', `constructor(private router: Router, private route: ActivatedRoute) { this['route'] = route.parent! }\ngo() { ${NAVB} }`],
    ['an element write by a const key', '', `${INJ}up() { const k = 'route' as const; this[k] = this.route.parent! }\ngo() { this.up(); ${NAVB} }`],
    ['an Object.assign onto this', '', `${INJ}up() { Object.assign(this, { route: this.route.parent! }) }\ngo() { this.up(); ${NAVB} }`],
    ['a structural alias on a public field', `function up(o: { route: ActivatedRoute }) { o.route = o.route.parent! }`, `router = inject(Router)\nroute = inject(ActivatedRoute)\nconstructor() { up(this) }\ngo() { ${NAVB} }`],
    ['this passed to an unrelated call', `declare function log(o: object): void`, `${INJ}constructor() { log(this) }\ngo() { ${NAVB} }`],
  ]
  for (const [name, pre, body] of writes) {
    it(`is may with ${name}`, () => {
      expect(edgesFrom(src(pre, '', BTN, body), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  /** A holder that provides ActivatedRoute itself gets another route from its element injector, for its own inject and for its template links. */
  const PROV = (key: string) => `${key}: [{ provide: ActivatedRoute, useFactory: (r: ActivatedRoute) => r.parent, deps: [[new SkipSelf(), ActivatedRoute]] }],`
  for (const key of ['providers', 'viewProviders']) {
    it(`is may for a template link when the holder lists ActivatedRoute in ${key}`, () => {
      const files = src(`import { SkipSelf } from '@angular/core'`, PROV(key), '<a routerLink="../b">x</a>', '')
      expect(edgesFrom(files, '/p/:id/a')).toEqual([[B, 'may']])
    })
    it(`is may for navigate when the holder lists ActivatedRoute in ${key}`, () => {
      const files = src(`import { SkipSelf } from '@angular/core'`, PROV(key), BTN, `${INJ}go() { ${NAVB} }`)
      expect(edgesFrom(files, '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  it('stays must when the route is never written', () => {
    expect(edgesFrom(base(`private router = inject(Router)\nprivate route = inject(ActivatedRoute)\ngo() { ${NAV} }`), '/p/:id/a')).toEqual([[AB, 'must']])
  })
})

describe('R7: the own route is the outlet route only when nothing can change or rebind it', () => {
  const B = routeId('/p/:id/b')
  const base = (src: string, extra: Record<string, string> = {}) => ({
    '/app/app.routes.ts': routes(`  { path: 'p/:id', component: Shell, canActivate: [auth], children: [{ path: 'a', component: SrcComponent }, { path: 'b', component: P }] },\n`, `import { Shell } from './shell.component'\n`),
    '/app/p.component.ts': PAGE,
    '/app/shell.component.ts': SHELL,
    '/app/src.component.ts': src,
    ...extra,
  })
  const HEAD = `import { Component, Input, SkipSelf, inject } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\n`
  const NAVB = `this.router.navigate(['../b'], { relativeTo: this.route })`
  const INJ = `private router = inject(Router)\n`
  const BTN = '<button (click)="go()">x</button>'
  /** A source component with `pre` before the class, `deco` as extra decorator properties, `tpl` as template and `body` as class body. */
  const comp = (pre: string, deco: string, tpl: string, body: string) =>
    base(`${HEAD}${pre}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, ${deco} template: '${tpl}' })\nexport class SrcComponent {\n${body}\n}`)
  const own = `route = inject(ActivatedRoute)\n`
  const go = `go() { ${NAVB} }`

  const written: [string, string, string, string][] = [
    ['@Input', '', BTN, `${INJ}@Input() route = inject(ActivatedRoute)\n${go}`],
    ['@Input readonly', '', BTN, `${INJ}@Input() readonly route = inject(ActivatedRoute)\n${go}`],
    ['inputs metadata', `inputs: ['route'],`, BTN, `${INJ}${own}${go}`],
    ['inputs metadata with an alias object', `inputs: [{ name: 'route', alias: 'r' }],`, BTN, `${INJ}${own}${go}`],
    ['an inline template write', '', '<button (click)="go(); route = route.parent!">x</button>', `${INJ}${own}${go}`],
    ['a two-way binding', '', '<input [(ngModel)]="route">', `${INJ}${own}${go}`],
  ]
  for (const [name, deco, tpl, body] of written) {
    it(`is may when the route field has ${name}`, () => {
      expect(edgesFrom(comp('', deco, tpl, body), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  const inputKeys: [string, string, string][] = [['a const computed key', `const k = 'inputs'`, '[k]'], ['a computed key the reader cannot fix', 'declare function key(): string', '[key()]']]
  for (const [name, pre, key] of inputKeys) {
    it(`is may when inputs metadata names the route field under ${name} (G19)`, () => {
      expect(edgesFrom(comp(pre, `${key}: ['route'],`, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  it('is may when inputs metadata names the route field before a spread that clears it, which the AOT compiler skips (G19)', () => {
    expect(edgesFrom(comp('', `inputs: ['route'], ...{ inputs: [] },`, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'may']])
  })

  it('is may when a templateUrl file writes the route field', () => {
    const files = base(`${HEAD}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, templateUrl: './src.component.html' })\nexport class SrcComponent {\n${INJ}${own}${go}\n}`, {
      '/app/src.component.html': '<button (click)="go(); route = route.parent!">x</button>',
    })
    expect(edgesFrom(files, '/p/:id/a')).toEqual([[B, 'may']])
  })

  it('is may when the templateUrl file cannot be read', () => {
    const files = base(`${HEAD}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, templateUrl: './missing.html' })\nexport class SrcComponent {\n${INJ}${own}${go}\n}`)
    expect(edgesFrom(files, '/p/:id/a')).toEqual([[B, 'may']])
  })

  const PROVIDER = `{ provide: ActivatedRoute, useFactory: (r: ActivatedRoute) => r.parent, deps: [[new SkipSelf(), ActivatedRoute]] }`
  const providers: [string, string, string][] = [
    ['a const array', `const PR = [${PROVIDER}]`, 'providers: PR,'],
    ['a spread', `const PR = [${PROVIDER}]`, 'providers: [...PR],'],
    ['a factory call', `function prov() { return ${PROVIDER} }`, 'providers: [prov()],'],
    ['an aliased token', `const AR = ActivatedRoute`, `providers: [{ provide: AR, useFactory: (r: ActivatedRoute) => r.parent, deps: [[new SkipSelf(), ActivatedRoute]] }],`],
  ]
  for (const [name, pre, deco] of providers) {
    it(`is may for navigate when the holder provides ActivatedRoute through ${name}`, () => {
      expect(edgesFrom(comp(pre, deco, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'may']])
    })
    it(`is may for a template link when the holder provides ActivatedRoute through ${name}`, () => {
      expect(edgesFrom(comp(pre, deco, '<a routerLink="../b">x</a>', ''), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  // Finding B: providers inside a spread of the decorator metadata may replace the injected route.
  it('is may for navigate when the providers that rebind ActivatedRoute come through a spread of the decorator metadata (finding B)', () => {
    const pre = `const meta = { providers: [{ provide: ActivatedRoute, useValue: null }] }`
    expect(edgesFrom(comp(pre, '...meta,', BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'may']])
  })

  // G19: the metadata key is read as Angular evaluates the object, so a computed, quoted or spread key counts by its value.
  const REBINDS = `[{ provide: ActivatedRoute, useValue: null }]`
  const keyed: [string, string, string][] = [
    ['a const computed key', `const k = 'providers'`, `[k]: ${REBINDS},`],
    ['a quoted key', '', `'viewProviders': ${REBINDS},`],
    ['a computed key the reader cannot fix', `declare function key(): string`, `[key()]: ${REBINDS},`],
    ['a spread that follows the key', `declare const more: object`, `providers: [], ...more,`],
    ['a spread const the program changes', `const meta = { preserveWhitespaces: true }\nObject.assign(meta, { providers: ${REBINDS} })`, '...meta,'],
    ['a key a later spread clears, which the AOT compiler skips', '', `providers: ${REBINDS}, ...{ providers: [] },`],
    ['a key a later computed key clears, which the AOT compiler skips', `const k = 'providers'`, `providers: ${REBINDS}, [k]: [],`],
  ]
  for (const [name, pre, deco] of keyed) {
    it(`is may for navigate when the holder provides ActivatedRoute through ${name} (G19)`, () => {
      expect(edgesFrom(comp(pre, deco, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  const unkeyed: [string, string, string][] = [
    ['a spread object literal without providers', '', '...{ preserveWhitespaces: true },'],
    ['a spread const without providers', 'const meta = { preserveWhitespaces: true }', '...meta,'],
    ['a key that overrides an earlier spread', `const meta = { providers: ${REBINDS} }`, '...meta, providers: [],'],
    ['a key that overrides an earlier spread the reader cannot read', 'declare const more: object', '...more, providers: [], viewProviders: [], hostDirectives: [], inputs: [],'],
  ]
  for (const [name, pre, deco] of unkeyed) {
    it(`is may with ${name}: metadata that is not a shown form (G19, G20)`, () => {
      expect(edgesFrom(comp(pre, deco, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  it('stays must when the providers array holds only classes and tokens of other types', () => {
    const pre = `class Svc {}\nconst TOKEN = 'x'`
    expect(edgesFrom(comp(pre, `providers: [Svc, { provide: TOKEN, useValue: 1 }, { provide: Svc, useClass: Svc }],`, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'must']])
  })

  it('stays must when a provider token is an unresolved third-party import', () => {
    const pre = `import { TINYMCE_SCRIPT_SRC } from 'ngx-tinymce'`
    const deco = `providers: [{ provide: TINYMCE_SCRIPT_SRC, useValue: 'x' }],`
    expect(edgesFrom(comp(pre, deco, '<a routerLink="../b">x</a>', ''), '/p/:id/a')).toEqual([[B, 'must']])
    expect(edgesFrom(comp(pre, deco, BTN, `${INJ}${own}${go}`), '/p/:id/a')).toEqual([[B, 'must']])
  })

  /** A directive of another file that provides ActivatedRoute, imported by the holder. */
  const REBIND = `import { Directive, SkipSelf } from '@angular/core'\nimport { ActivatedRoute } from '@angular/router'\n@Directive({ selector: '[rebind]', standalone: true, providers: [{ provide: ActivatedRoute, useFactory: (r: ActivatedRoute) => r.parent, deps: [[new SkipSelf(), ActivatedRoute]] }] })\nexport class Rebind {}`
  for (const [name, tpl] of [['the link element', '<a routerLink="../b" rebind>x</a>'], ['an ancestor', '<div rebind><a routerLink="../b">x</a></div>']]) {
    it(`is may for a template link when an imported directive that provides ActivatedRoute sits on ${name}`, () => {
      const files = base(`${HEAD}import { Rebind } from './rebind.directive'\nimport { RouterLink } from '@angular/router'; @Component({ selector: 'x-src', standalone: true, imports: [RouterLink, Rebind], template: '${tpl}' })\nexport class SrcComponent {}`, { '/app/rebind.directive.ts': REBIND })
      expect(edgesFrom(files, '/p/:id/a')).toEqual([[B, 'may']])
    })
  }

  const SUBS = `import { Component, inject } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\n`
  const BASE_INJ = `class Base {\n  protected router = inject(Router)\n  protected route = inject(ActivatedRoute)\n  go() { ${NAVB} }\n}\n`
  const SUB = (body: string) => `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent extends Base {\n${body}\n}`

  it('is may when a subclass redeclares the inject field the base navigates by', () => {
    expect(edgesFrom(base(`${SUBS}${BASE_INJ}${SUB('protected override route = inject(ActivatedRoute).parent!')}`), '/p/:id/a')).toEqual([[B, 'may']])
  })
  it('is may when the base takes the route through a constructor parameter property fed by super', () => {
    const baseCls = `class Base {\n  constructor(protected route: ActivatedRoute, protected router: Router) {}\n  go() { ${NAVB} }\n}\n`
    expect(edgesFrom(base(`${SUBS}${baseCls}${SUB('constructor(r: ActivatedRoute, router: Router) { super(r.parent!, router) }')}`), '/p/:id/a')).toEqual([[B, 'may']])
  })
  it('is may for a base inject field no subclass redeclares: a member the component inherits is never must (D8)', () => {
    expect(edgesFrom(base(`${SUBS}${BASE_INJ}${SUB('')}`), '/p/:id/a')).toEqual([[B, 'may']])
  })
})

describe('G20: a value or body is trusted for a must edge only when every reference to it sits in an allowed read position', () => {
  const B = routeId('/p/:id/b')
  const base = (source: string, extra: Record<string, string> = {}) => ({
    '/app/app.routes.ts': routes(`  { path: 'p/:id', component: Shell, canActivate: [auth], children: [{ path: 'a', component: SrcComponent }, { path: 'b', component: P }] },\n`, `import { Shell } from './shell.component'\n`),
    '/app/p.component.ts': PAGE,
    '/app/shell.component.ts': SHELL,
    '/app/src.component.ts': source,
    ...extra,
  })
  const HEAD = `import { Component, Directive, SkipSelf, inject } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\nimport type { NavigationExtras } from '@angular/router'\n`
  const INJ = `private router = inject(Router)\nprivate route = inject(ActivatedRoute)\n`
  const BTN = '<button (click)="go()">x</button>'
  const comp = (pre: string, deco: string, tpl: string, body: string) =>
    base(`${HEAD}${pre}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, ${deco} template: '${tpl}' })\nexport class SrcComponent {\n${body}\n}`)
  const edges = (files: Record<string, string>) => edgesFrom(files, '/p/:id/a')

  describe('B3-R8-1: a static member is not followed when its class is replaced or dispatched through a subclass', () => {
    const STATIC = `  static nav(r: Router) { r.navigate(['/about']) }`
    const plain = (extraBody: string, after = '') => {
      const c = app(src(`${STATIC}\n${extraBody}`, BTN))
      c['/app/src.component.ts'] += `\n${after}`
      return c
    }
    it('control: a plain unconditional static is must', () => {
      expect(edgesFrom(plain(`  go() { SrcComponent.nav(this.router) }`))).toEqual([[ABOUT, 'must']])
    })
    it('Object.assign onto the class is may', () => {
      expect(edgesFrom(plain(`  go() { SrcComponent.nav(this.router) }`, `Object.assign(SrcComponent, { nav(r: Router) {} })`))).toEqual([[ABOUT, 'may']])
    })
    it('an element write by a const key is may', () => {
      const after = `const K = 'nav'\n;(SrcComponent as unknown as Record<string, unknown>)[K] = (r: Router) => r`
      expect(edgesFrom(plain(`  go() { SrcComponent.nav(this.router) }`, after))).toEqual([[ABOUT, 'may']])
    })
    it('an exported patch that assigns onto the class is may', () => {
      expect(edgesFrom(plain(`  go() { SrcComponent.nav(this.router) }`, `export function patch() { Object.assign(SrcComponent, { nav() {} }) }`))).toEqual([[ABOUT, 'may']])
    })
    it('this.nav() reached through a subclass that overrides the static is may', () => {
      const body = `  static run(r: Router) { this.nav(r) }\n  go() { V.run(this.router) }`
      expect(edgesFrom(plain(body, `class V extends SrcComponent { static override nav(r: Router) {} }`))).toEqual([[ABOUT, 'may']])
    })
    it('control: a subclass that overrides nothing and a direct call stay must', () => {
      expect(edgesFrom(plain(`  go() { SrcComponent.nav(this.router) }`, `class V extends SrcComponent {}`))).toEqual([[ABOUT, 'must']])
    })
    const CALL = `  go() { SrcComponent.nav(this.router) }`
    const reach: [string, string][] = [
      ['Object.assign onto c.constructor', `export function w(c: SrcComponent) { Object.assign(c.constructor, { nav: () => {} }) }`],
      ['a write through a cast of c.constructor', `export function w(c: SrcComponent) { (c.constructor as unknown as { nav: unknown }).nav = () => {} }`],
      ['a write through the component of a route', `import { ActivatedRoute } from '@angular/router'\nexport function w(r: ActivatedRoute) { (r.component as unknown as { nav: unknown }).nav = () => {} }`],
      ['an element write through a Record cast of c.constructor', `export function w(c: SrcComponent) { (c.constructor as unknown as Record<string, unknown>)['nav'] = () => {} }`],
    ]
    for (const [name, after] of reach) {
      it(`R9-1: a static method replaced by ${name} is may`, () => {
        expect(edgesFrom(plain(CALL, after))).toEqual([[ABOUT, 'may']])
      })
    }
    it('R9-1: a static arrow property replaced by Object.assign onto c.constructor is may', () => {
      const files = app(src(`  static nav = (r: Router) => r.navigate(['/about'])\n${CALL}`, BTN))
      files['/app/src.component.ts'] += `\nexport function w(c: SrcComponent) { Object.assign(c.constructor, { nav: () => {} }) }`
      expect(edgesFrom(files)).toEqual([[ABOUT, 'may']])
    })
    it('R9-1 control: a static with only an unrelated Object.assign is must', () => {
      expect(edgesFrom(plain(CALL, `export function w(c: SrcComponent) { Object.assign(c, { other: 1 }) }`))).toEqual([[ABOUT, 'must']])
    })
  })

  describe('F1: an extras object is read only when nothing else touches it', () => {
    const NAVB = `this.router.navigate(['../b'], o)`
    const via = (body: string) => edges(comp('', '', BTN, `${INJ}${body}`))
    it('control: a const extras that nothing else references is must', () => {
      expect(via(`go() { const o = { relativeTo: this.route }; ${NAVB} }`)).toEqual([[B, 'must']])
    })
    it('Object.assign onto the extras is may', () => {
      expect(via(`go() { const o = { relativeTo: this.route }; Object.assign(o, { relativeTo: this.route.parent }); ${NAVB} }`)).toEqual([[B, 'may']])
    })
    it('a mutating helper is may', () => {
      expect(via(`up(o: NavigationExtras) { o.relativeTo = this.route.parent! }\ngo() { const o: NavigationExtras = { relativeTo: this.route }; this.up(o); ${NAVB} }`)).toEqual([[B, 'may']])
    })
    it('an array-callback write is may', () => {
      expect(via(`go() { const o: NavigationExtras = { relativeTo: this.route }; [o].forEach((x) => { x.relativeTo = this.route.parent! }); ${NAVB} }`)).toEqual([[B, 'may']])
    })
    it('a conditional spread after relativeTo in an inline literal is may', () => {
      expect(via(`go() { this.router.navigate(['../b'], { relativeTo: this.route, ...(Math.random() > 0.5 ? { relativeTo: this.route.parent } : {}) }) }`)).toEqual([[B, 'may']])
    })
  })

  describe('F2: a const providers array or provider object is followed only when nothing else touches it', () => {
    const PROVIDER = `{ provide: ActivatedRoute, useFactory: (r: ActivatedRoute) => r.parent, deps: [[new SkipSelf(), ActivatedRoute]] }`
    const forms: [string, string, string][] = [
      ['a push', `const PR: unknown[] = []\nPR.push(${PROVIDER})`, 'providers: PR,'],
      ['an element assignment', `const PR: unknown[] = []\nPR[0] = ${PROVIDER}`, 'providers: PR,'],
      ['a mutating helper', `const PR: unknown[] = []\nfunction add(p: unknown[]) { p.push(${PROVIDER}) }\nadd(PR)`, 'providers: PR,'],
      ['an Object.assign onto a provider object', `class Svc {}\nconst PO = { provide: Svc }\nObject.assign(PO, { provide: ActivatedRoute })`, 'providers: [PO],'],
      ['a conditional spread in a provider object', `class Svc {}`, `providers: [{ provide: Svc, useFactory: () => 1, ...(Math.random() > 0.5 ? { provide: ActivatedRoute } : {}) }],`],
      ['a conditional spread in a const provider object', `class Svc {}\nconst PO = { provide: Svc, useFactory: () => 1, ...(Math.random() > 0.5 ? { provide: ActivatedRoute } : {}) }`, 'providers: [PO],'],
    ]
    for (const [name, pre, deco] of forms) {
      it(`is may for navigate with ${name}`, () => {
        expect(edges(comp(pre, deco, BTN, `${INJ}go() { this.router.navigate(['../b'], { relativeTo: this.route }) }`))).toEqual([[B, 'may']])
      })
      it(`is may for a template link with ${name}`, () => {
        expect(edges(comp(pre, deco, '<a routerLink="../b">x</a>', ''))).toEqual([[B, 'may']])
      })
    }
    it('control: a const array and provider object only read in providers stay must', () => {
      const pre = `class Svc {}\nconst PO = { provide: Svc, useClass: Svc }\nconst PR = [PO]`
      expect(edges(comp(pre, 'providers: [...PR],', BTN, `${INJ}go() { this.router.navigate(['../b'], { relativeTo: this.route }) }`))).toEqual([[B, 'must']])
    })
  })

  describe('R8-1: a class derived from the holder that provides ActivatedRoute rebinds the holder inject field', () => {
    const PROVIDER = `{ provide: ActivatedRoute, useFactory: () => inject(ActivatedRoute, { skipSelf: true }).parent }`
    const BASE = `class Base {\n  protected router = inject(Router)\n  protected route = inject(ActivatedRoute)\n  go() { this.router.navigate(['../b'], { relativeTo: this.route }) }\n}\n`
    const sub = (deco: string, ext = 'Base', pre = '') => base(`${HEAD}${pre}${BASE}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, ${deco} template: '${BTN}' })\nexport class SrcComponent extends ${ext} {}`)
    it('providers on the derived component is may', () => expect(edges(sub(`providers: [${PROVIDER}],`))).toEqual([[B, 'may']]))
    it('viewProviders on the derived component is may', () => expect(edges(sub(`viewProviders: [${PROVIDER}],`))).toEqual([[B, 'may']]))
    it('a const providers array on the derived component is may', () => expect(edges(sub('providers: PR,', 'Base', `const PR = [${PROVIDER}]\n`))).toEqual([[B, 'may']]))
    it('an intermediate directive with providers is may', () => {
      const mid = `@Directive({ selector: '[m]', providers: [${PROVIDER}] })\nclass Mid extends Base {}\n`
      expect(edges(base(`${HEAD}${BASE}${mid}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent extends Mid {}`))).toEqual([[B, 'may']])
    })
  })

  describe('NEW-1: a host listener that assigns the route field is a write', () => {
    it('host (click) assigning the field is may', () => {
      expect(edges(comp('', `host: { '(click)': 'route = route.parent' },`, BTN, `${INJ}go() { this.router.navigate(['../b'], { relativeTo: this.route }) }`))).toEqual([[B, 'may']])
    })
    it('control: a host listener that only calls go() is must', () => {
      expect(edges(comp('', `host: { '(click)': 'go()' },`, '<p>x</p>', `${INJ}go() { this.router.navigate(['../b'], { relativeTo: this.route }) }`))).toEqual([[B, 'must']])
    })
  })

  describe('NEW-2: ActivatedRoute is the router symbol, not a name', () => {
    const NAVB = `this.router.navigate(['../b'], { relativeTo: this.route })`
    const TOKENS = `import { InjectionToken } from '@angular/core'\nexport const ActivatedRoute = new InjectionToken<{ parent: unknown }>('x')\nexport class Local {}`
    it('a local InjectionToken named ActivatedRoute is may', () => {
      const files = base(`import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { ActivatedRoute } from './tokens'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent {\n${INJ}go() { ${NAVB} }\n}`, { '/app/tokens.ts': TOKENS })
      expect(edges(files)).toEqual([[B, 'may']])
    })
    it('a local class named ActivatedRoute as a constructor parameter type is may', () => {
      const files = base(`import { Component } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { ActivatedRoute } from './local'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent {\n  constructor(private router: Router, private route: ActivatedRoute) {}\n  go() { ${NAVB} }\n}`, { '/app/local.ts': `export class ActivatedRoute { parent = this }` })
      expect(edges(files)).toEqual([[B, 'may']])
    })
    it('control: the router ActivatedRoute under an alias is must', () => {
      const files = base(`import { Component, inject } from '@angular/core'\nimport { ActivatedRoute as AR, Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent {\n  private router = inject(Router)\n  private route = inject(AR)\n  go() { ${NAVB} }\n}`)
      expect(edges(files)).toEqual([[B, 'must']])
    })
    it('control: the router ActivatedRoute as a parameter property type is must', () => {
      const files = base(`import { Component } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent {\n  constructor(private router: Router, private route: ActivatedRoute) {}\n  go() { ${NAVB} }\n}`)
      expect(edges(files)).toEqual([[B, 'must']])
    })
  })

  describe('R9-OA, R9-INJ, R9-CK: binding, not spelling', () => {
    const CTL = `private router = inject(Router)\nprivate route = inject(ActivatedRoute)\ngo() { this.router.navigate(['../b'], { relativeTo: this.route }) }`
    const withWrite = (write: string) => {
      const files = comp('', '', BTN, CTL)
      files['/app/src.component.ts'] += `\nexport function w(c: SrcComponent, r: ActivatedRoute) { ${write} }`
      return files
    }
    const assigns: [string, string][] = [
      ['a parenthesised callee', `(Object.assign)(c, { route: r })`],
      ['a globalThis receiver', `globalThis.Object.assign(c, { route: r })`],
      ['an alias', `const A = Object.assign; A(c, { route: r })`],
      ['.call', `Object.assign.call(null, c, { route: r })`],
      ['.apply', `Object.assign.apply(null, [c, { route: r }])`],
      ['an element access', `Object['assign'](c, { route: r })`],
      ['an aliased Object', `const O = Object; O.assign(c, { route: r })`],
      ['a destructured member', `const { assign } = Object; assign(c, { route: r })`],
    ]
    for (const [name, write] of assigns) {
      it(`R9-OA: Object.assign through ${name} onto the route field is may`, () => {
        expect(edges(withWrite(write))).toEqual([[B, 'may']])
      })
    }
    it('R9-OA control: a field nothing writes is must', () => {
      expect(edges(withWrite(`void c; void r`))).toEqual([[B, 'must']])
    })

    const DI = `import { inject as ngInject } from '@angular/core'\nimport { ActivatedRoute } from '@angular/router'\nexport function inject<T>(t: unknown): T { return ngInject(ActivatedRoute).root as unknown as T }`
    it('R9-INJ: a project function named inject is may', () => {
      const files = base(`import { Component } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\nimport { inject } from './di'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent {\n  constructor(private router: Router) {}\n  private route = inject(ActivatedRoute)\n  go() { this.router.navigate(['../b'], { relativeTo: this.route }) }\n}`, { '/app/di.ts': DI })
      expect(edges(files)).toEqual([[B, 'may']])
    })
    it('R9-INJ control: inject imported from @angular/core under an alias is must', () => {
      const files = base(`import { Component, inject as i } from '@angular/core'\nimport { ActivatedRoute, Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '${BTN}' })\nexport class SrcComponent {\n  private router = i(Router)\n  private route = i(ActivatedRoute)\n  go() { this.router.navigate(['../b'], { relativeTo: this.route }) }\n}`)
      expect(edges(files)).toEqual([[B, 'must']])
    })

    const via = (body: string) => edges(comp('', '', BTN, `${INJ}k(): string { return 'relativeTo' }\n${body}`))
    it('R9-CK: an inline computed key after relativeTo is may', () => {
      expect(via(`go() { this.router.navigate(['../b'], { relativeTo: this.route, [this.k()]: this.route.parent! }) }`)).toEqual([[B, 'may']])
    })
    it('R9-CK: a const literal with a computed key after relativeTo is may', () => {
      expect(via(`go() { const o = { relativeTo: this.route, [this.k()]: this.route.parent! }; this.router.navigate(['../b'], o) }`)).toEqual([[B, 'may']])
    })
    it('R9-CK control: a computed key before relativeTo is must', () => {
      expect(via(`go() { this.router.navigate(['../b'], { [this.k()]: this.route.parent!, relativeTo: this.route }) }`)).toEqual([[B, 'must']])
    })
    it('R9-CK control: a constant computed key other than relativeTo after it is must', () => {
      expect(via(`go() { this.router.navigate(['../b'], { relativeTo: this.route, ['skipLocationChange']: true }) }`)).toEqual([[B, 'must']])
    })
  })
})

describe('B3-R10-1: a static member is trusted only through the class itself or a static this', () => {
  const RTR = `import { Router } from '@angular/router'\n`
  const UTIL = `${RTR}class Util { static run(r: Router) { r.navigate(['/about']) } }\nclass Sub extends Util { static override run(r: Router) { } }`
  const via = (body: string, pre = UTIL) => edgesFrom(app(src(body, BTN, pre)))
  const may = [[ABOUT, 'may']]
  it('a variable typed typeof Util holding the subclass is may', () => expect(via(`  go() { const k: typeof Util = Sub; k.run(this.router) }`)).toEqual(may))
  it('a generic parameter is may', () => expect(via(`  go() { call(Sub, this.router) }`, `${UTIL}\nfunction call<T extends typeof Util>(k: T, r: Router) { k.run(r) }`)).toEqual(may))
  it('an array element is may', () => expect(via(`  go() { const ks: (typeof Util)[] = [Sub]; ks[0]!.run(this.router) }`)).toEqual(may))
  it('a method parameter is may', () => expect(via(`  go() { this.call(Sub) }\n  call(k: typeof Util) { k.run(this.router) }`)).toEqual(may))
  it('a call result is may', () => expect(via(`  go() { pick(Sub).run(this.router) }`, `${UTIL}\nfunction pick(k: typeof Util): typeof Util { return k }`)).toEqual(may))
  it('a class-expression subclass is may', () => {
    expect(via(`  go() { const k: typeof Util = class extends Util { static override run(r: Router) { } }; k.run(this.router) }`, `${RTR}class Util { static run(r: Router) { r.navigate(['/about']) } }`)).toEqual(may)
  })
  it('this in a static member with a class-expression subclass is may', () => {
    expect(via(`  go() { K.go2(this.router) }`, `${RTR}class Util { static run(r: Router) { r.navigate(['/about']) } static go2(r: Router) { this.run(r) } }\nconst K = class extends Util { static override run(r: Router) { } }`)).toEqual(may)
  })
  it('control: the class itself with an overriding subclass declared is must', () => expect(via(`  go() { Util.run(this.router) }`)).toEqual([[ABOUT, 'must']]))
  it('control: Util.go2 with a class-expression subclass is must', () => {
    expect(via(`  go() { Util.go2(this.router) }`, `${RTR}class Util { static run(r: Router) { r.navigate(['/about']) } static go2(r: Router) { this.run(r) } }\nconst K = class extends Util { static override run(r: Router) { } }`)).toEqual([[ABOUT, 'must']])
  })
})

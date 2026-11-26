import { describe, it, expect, afterEach } from 'vitest'
import { Project } from 'ts-morph'
import { expandAnchoredEdges } from '@ui-graph/core'
import { extractGraph } from './extract'
import { memberScopes } from './callgraph'
import { routeToNodeId as routeId } from './ids'
import { rendered } from './test-imports'

function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
}

/** A routed component whose template binds one handler that calls `call` on an injected service. */
const page = (cls: string, svc: string, call: string, tpl = '') =>
  `import { Component } from '@angular/core'\nimport { ${svc} } from './services'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-${cls.toLowerCase()}', standalone: true, template: '<b (click)="go()"></b>${tpl}' })\nexport class ${cls} { constructor(private svc: ${svc}) {}\n  go() { this.svc.${call}() } }`
const leaf = (cls: string) => `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-${cls.toLowerCase()}', standalone: true, template: '<p>${cls}</p>' })\nexport class ${cls} {}`
const routes = (pairs: [string, string][]) =>
  `import type { Routes } from '@angular/router'\n${pairs.map(([, c]) => `import { ${c} } from './${c.toLowerCase()}.component'`).join('\n')}\nexport const routes: Routes = [${pairs.map(([p, c]) => `{ path: '${p}', component: ${c} }`).join(', ')}]`

const pairsTo = (graph: ReturnType<typeof extractGraph>['graph'], file: string) =>
  graph.edges.filter((e) => [e.witness, ...(e.mergedWitnesses ?? [])].some((w) => w?.file === file)).map((e) => `${e.from}>${e.to}`).sort()

describe('the member-level call graph', () => {
  afterEach(() => { delete process.env.UIGRAPH_SCOPE_LAYERS })
  const twoMethods = {
    '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['a', 'A'], ['b', 'B']]),
    '/app/services.ts': `import { Router } from '@angular/router'\nexport class Nav { constructor(private router: Router) {}\n  goA() { this.router.navigate(['/a']) }\n  goB() { this.router.navigate(['/b']) } }`,
    '/app/x.component.ts': page('X', 'Nav', 'goA'),
    '/app/y.component.ts': page('Y', 'Nav', 'goB'),
    '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
  }

  it('places each member of a service on the screens of its own callers, with no cross pair', () => {
    const { graph } = extractGraph(inMemory(twoMethods), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/b')}`])
  })

  it('joins over every component that injects the class at the class level, which the call graph narrows', () => {
    process.env.UIGRAPH_SCOPE_LAYERS = 'class'
    const { graph } = extractGraph(inMemory(twoMethods), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toHaveLength(4)
  })

  it('follows a service that calls another service, which the class-level join never reached', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['a', 'A']]),
      '/app/services.ts': `import { Router } from '@angular/router'\nexport class Nav { constructor(private router: Router) {}\n  toA() { this.router.navigate(['/a']) } }\nexport class Facade { constructor(private nav: Nav) {}\n  go() { this.nav.toA() } }`,
      '/app/x.component.ts': page('X', 'Facade', 'go'),
      '/app/a.component.ts': leaf('A'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`])
  })

  it('resolves a token through a provider binding, and an abstract class through its subclasses', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['a', 'A'], ['b', 'B']]),
      '/app/services.ts': `import { Router } from '@angular/router'
export abstract class Nav { abstract go(): void }
export class NavA extends Nav { constructor(private router: Router) { super() }\n  go() { this.router.navigate(['/a']) } }
export abstract class Other { abstract go(): void }
export class OtherB extends Other { constructor(private router: Router) { super() }\n  go() { this.router.navigate(['/b']) } }`,
      '/app/x.component.ts': page('X', 'Nav', 'go').replace("@Component({", "@Component({ providers: [{ provide: Nav, useClass: NavA }],"),
      '/app/y.component.ts': page('Y', 'Other', 'go'),
      '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/b')}`])
  })

  it('reads a field initialised with inject(), and does not loop on a cycle of calls', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['a', 'A']]),
      '/app/services.ts': `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport class Nav { router = inject(Router)\n  ping() { this.pong() }\n  pong() { this.ping(); this.router.navigate(['/a']) } }`,
      '/app/x.component.ts': `import { Component, inject } from '@angular/core'\nimport { Nav } from './services'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-x', standalone: true, template: '<b (click)="go()"></b>' })\nexport class X { nav = inject(Nav)\n  go() { this.nav.ping() } }`,
      '/app/a.component.ts': leaf('A'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`])
  })

  it('falls back to the class-level join for a member no caller reaches, and keeps every such edge at may', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['a', 'A']]),
      '/app/services.ts': `import { Router } from '@angular/router'\nexport class Nav { constructor(private router: Router) {}\n  unused() { this.router.navigate(['/a']) } }`,
      '/app/x.component.ts': `import { Component } from '@angular/core'\nimport { Nav } from './services'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-x', standalone: true, template: '<p>x</p>' })\nexport class X { constructor(private nav: Nav) {} }`,
      '/app/a.component.ts': leaf('A'),
    }), '/app', { attribution: true })
    const edges = graph.edges.filter((e) => e.witness?.file === 'services.ts')
    expect(edges.map((e) => `${e.from}>${e.to}`)).toEqual([`${routeId('/x')}>${routeId('/a')}`])
    expect(edges.every((e) => e.modality === 'may')).toBe(true)
  })

  it('places a member the shell calls on every screen', () => {
    const { graph } = extractGraph(inMemory({
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
      '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { Nav } from './services'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', template: '<b (click)="go()"></b><router-outlet></router-outlet>' })\nexport class App { constructor(private svc: Nav) {}\n  go() { this.svc.toA() } }`,
      '/app/app.routes.ts': routes([['x', 'X'], ['a', 'A']]),
      '/app/services.ts': `import { Router } from '@angular/router'\nexport class Nav { constructor(private router: Router) {}\n  toA() { this.router.navigate(['/a']) } }`,
      '/app/x.component.ts': leaf('X'), '/app/a.component.ts': leaf('A'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/a')])
  })
})

/** A router the services below inject; `navigate` is all they call on it. */
const svcHead = `import { Router } from '@angular/router'\n`
/** A component with the given template and body, injecting `deps` as constructor parameters. */
const comp = (cls: string, imports: string, deps: string, body: string, tpl = '<p>x</p>', extra = '') =>
  `import { Component } from '@angular/core'\n${imports}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-${cls.toLowerCase()}', standalone: true, template: '${tpl}'${extra} })\nexport class ${cls} { constructor(${deps}) {}\n${body} }`

describe('a call lands on the declaration its name denotes, not on every class of that name', () => {
  it('resolves this to the caller\'s own class, so a namesake with no such member never reaches a base class', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { Tab as SavingsTab } from './savings/tab.component'\nimport { Tab as LoansTab } from './loans/tab.component'\nimport { A } from './a.component'\nimport { B } from './b.component'\nexport const routes: Routes = [{ path: 'savings', component: SavingsTab }, { path: 'loans', component: LoansTab }, { path: 'a', component: A }, { path: 'b', component: B }]`,
      '/app/savings/tab.component.ts': comp('Tab', `import { Router } from '@angular/router'`, 'private router: Router', `  private reload() { this.router.navigate(['/b']) }\n  go() { this.reload() }`, '<b (click)="go()"></b>'),
      '/app/loans/tab.component.ts': comp('Tab', `import { Base } from '../base'`, '', `  go() { this.reload() }`, '<b (click)="go()"></b>').replace('class Tab {', 'class Tab extends Base {').replace('constructor() {}', 'constructor() { super() }'),
      '/app/base.ts': `${svcHead}export class Base { constructor(protected router: Router) {}\n  protected reload() { this.router.navigate(['/a']) } }`,
      '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'base.ts')).toEqual([`${routeId('/loans')}>${routeId('/a')}`])
  })

  it('resolves a field type through its import, so a service of the same name elsewhere is not a target', () => {
    const svc = (to: string) => `${svcHead}export class Svc { constructor(private router: Router) {}\n  go() { this.router.navigate(['/${to}']) } }`
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['a', 'A'], ['b', 'B']]),
      '/app/a/svc.ts': svc('a'), '/app/b/svc.ts': svc('b'),
      '/app/x.component.ts': comp('X', `import { Svc } from './a/svc'`, 'private svc: Svc', '  go() { this.svc.go() }', '<b (click)="go()"></b>'),
      '/app/y.component.ts': comp('Y', `import { Svc } from './b/svc'`, 'private svc: Svc', '  go() { this.svc.go() }', '<b (click)="go()"></b>'),
      '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'a/svc.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`])
    expect(pairsTo(graph, 'b/svc.ts')).toEqual([`${routeId('/y')}>${routeId('/b')}`])
  })

  it('joins a class no caller reaches over the components that inject it, not over those that inject a namesake', () => {
    const svc = (to: string) => `${svcHead}export class Nav { constructor(private router: Router) {}\n  unused() { this.router.navigate(['/${to}']) } }`
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['a', 'A'], ['b', 'B']]),
      '/app/a/svc.ts': svc('a'), '/app/b/svc.ts': svc('b'),
      '/app/x.component.ts': comp('X', `import { Nav } from './a/svc'`, 'private nav: Nav', ''),
      '/app/y.component.ts': comp('Y', `import { Nav } from './b/svc'`, 'private nav: Nav', ''),
      '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'a/svc.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`])
    expect(pairsTo(graph, 'b/svc.ts')).toEqual([`${routeId('/y')}>${routeId('/b')}`])
  })
})

describe('which provider bindings the call graph reads', () => {
  /** Three classes with a `go`, and a component that calls it on the first; `extra` adds the provider files. */
  const project = (extra: Record<string, string>) => inMemory({
    '/app/services.ts': `export class Nav { go() {} }\nexport class NavImpl { go() {} }\nexport class Other { go() {} }`,
    '/app/x.component.ts': `import { Nav } from './services'\nexport class X { constructor(private nav: Nav) {}\n  run() { this.nav.go() } }`,
    ...extra,
  })
  const seeds = new Map([['/app/x.component.ts', new Set(['S'])]])
  /** The `go` members the call graph gives a screen, as `Class.go`. */
  const placed = (p: Project, loaded?: Set<string>) => [...memberScopes(p.getSourceFiles(), seeds, loaded).screens.keys()].filter((k) => k.endsWith('.go')).map((k) => k.replace('/app/services.ts#', '')).sort()

  it('ignores a binding written in a file the application does not load', () => {
    const p = project({ '/sibling/providers.ts': `import { Nav, NavImpl } from '../app/services'\nexport const p = [{ provide: Nav, useClass: NavImpl }]` })
    expect(placed(p, new Set(['/app/services.ts', '/app/x.component.ts']))).toEqual(['Nav.go'])
  })

  it('does not place a sibling application\'s binding on the screens that call the token', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['a', 'A'], ['b', 'B']]),
      '/app/services.ts': `${svcHead}export class Nav { constructor(private router: Router) {}\n  go() { this.router.navigate(['/a']) } }`,
      '/app/x.component.ts': page('X', 'Nav', 'go'),
      '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
      '/sibling/other.ts': `${svcHead}import { Nav } from '../app/services'\nexport class OtherNav { constructor(private router: Router) {}\n  go() { this.router.navigate(['/b']) } }\nexport const p = [{ provide: Nav, useClass: OtherNav }]`,
    }), '/app', { attribution: true })
    expect(graph.edges.filter((e) => e.to === routeId('/b'))).toEqual([])
    expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`])
  })

  it('keeps the token\'s own class beside the class it is bound to', () => {
    const p = project({ '/app/providers.ts': `import { Nav, NavImpl } from './services'\nexport const p = [{ provide: Nav, useExisting: NavImpl }]` })
    expect(placed(p)).toEqual(['Nav.go', 'NavImpl.go'])
  })

  it('falls back to the token\'s own class when the bound value is no class', () => {
    const p = project({ '/app/providers.ts': `import { Nav, Other } from './services'\ndeclare const forwardRef: any, cond: boolean\nexport const p = [{ provide: Nav, useClass: forwardRef(() => Other) }, { provide: Nav, useClass: cond ? Other : Other }]` })
    expect(placed(p)).toEqual(['Nav.go'])
  })
})

describe('what the resolution counts count', () => {
  it('counts a call only where it lands on a member an application class declares', () => {
    const p = inMemory({
      '/app/services.ts': `export class Svc { go() {} }`,
      '/app/x.component.ts': `import { Svc } from './services'\nexport class X { constructor(private svc: Svc) {}\n  run() { this.svc.go(); this.svc.inherited(); this.svc.inherited() } }`,
    })
    const { resolved } = memberScopes(p.getSourceFiles(), new Map([['/app/x.component.ts', new Set(['S'])]]))
    expect(resolved).toEqual({ direct: 1, bound: 0, subclass: 0, unresolved: 0 })
  })
})

describe('the files and types the call graph reads', () => {
  const seeds = new Map([['/app/x.component.ts', new Set(['S'])]])

  it('reads no caller in a file the application does not load', () => {
    const p = inMemory({
      '/app/services.ts': `export class Nav { goA() {} }`,
      '/app/x.component.ts': `import { Nav } from './services'\nexport class X { constructor(private nav: Nav) {}\n  run() { this.nav.goA() } }`,
      '/sibling/bg.ts': `import { Nav } from '../app/services'\nexport class Bg { constructor(private nav: Nav) {}\n  run() { this.nav.goA() } }\nexport const boot = (nav: Nav) => nav.goA()`,
    })
    const { unseen, resolved } = memberScopes(p.getSourceFiles(), seeds, new Set(['/app/services.ts', '/app/x.component.ts']))
    expect(unseen.has('/app/services.ts#Nav.goA')).toBe(false)
    expect(resolved.direct).toBe(1)
  })

  it('resolves an abstract class to no subclass declared in a file the application does not load', () => {
    const p = inMemory({
      '/app/prompt.ts': `export abstract class Prompt { abstract upgrade(): void }\nexport class WebPrompt extends Prompt { upgrade() {} }`,
      '/app/x.component.ts': `import { Prompt } from './prompt'\nexport class X { constructor(private prompt: Prompt) {}\n  run() { this.prompt.upgrade() } }`,
      '/sibling/other.ts': `import { Prompt } from '../app/prompt'\nexport class OtherPrompt extends Prompt { upgrade() {} }`,
    })
    const { screens } = memberScopes(p.getSourceFiles(), seeds, new Set(['/app/prompt.ts', '/app/x.component.ts']))
    expect([...screens.keys()].filter((k) => k.endsWith('.upgrade'))).toEqual(['/app/prompt.ts#WebPrompt.upgrade'])
  })

  it('reads no class from an array type, so a call on the array lands on no member of its element', () => {
    const p = inMemory({
      '/app/services.ts': `export class Nav { find() {} }`,
      '/app/x.component.ts': `import { Nav } from './services'\nexport class X { constructor(private navs: Nav[]) {}\n  run() { this.navs.find(() => true) } }`,
    })
    expect(memberScopes(p.getSourceFiles(), seeds).screens.has('/app/services.ts#Nav.find')).toBe(false)
  })
})

describe('callers the graph reads beyond a component\'s own calls', () => {
  const auth = `${svcHead}export class AuthService { constructor(private router: Router) {}\n  logout() { this.router.navigate(['/login']) } }`

  it('reads a call a template makes on an injected field, so the shell\'s call puts the member at top', () => {
    const { graph } = extractGraph(inMemory({
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
      '/app/app.component.ts': comp('App', `import { AuthService } from './services'`, 'public auth: AuthService', '', '<b (click)="auth.logout()"></b><router-outlet></router-outlet>').replace("selector: 'x-app'", "selector: 'app-root'"),
      '/app/app.routes.ts': routes([['settings', 'Settings'], ['login', 'Login']]),
      '/app/services.ts': auth,
      '/app/settings.component.ts': comp('Settings', `import { AuthService } from './services'`, 'private auth: AuthService', '  leave() { this.auth.logout() }', '<b (click)="leave()"></b>'),
      '/app/login.component.ts': leaf('Login'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/login')])
  })

  it('seeds an effect class at top, so a member it calls runs on every screen', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['y', 'Y'], ['a', 'A']]),
      '/app/services.ts': `${svcHead}export class Nav { constructor(private router: Router) {}\n  goA() { this.router.navigate(['/a']) } }`,
      '/app/y.component.ts': page('Y', 'Nav', 'goA'),
      '/app/fx.ts': `import { createEffect } from '@ngrx/effects'\nimport { Nav } from './services'\nexport class Fx { constructor(private nav: Nav) {}\n  e = createEffect(() => { this.nav.goA(); return null as any }, { dispatch: false }) }`,
      '/app/a.component.ts': leaf('A'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/a')])
  })

  describe('a member that something the graph does not follow also calls', () => {
    /** A service with two navigating members, called from two components; `guard` is the file that also calls `goA`. */
    const navigating = (guard: string) => ({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['a', 'A'], ['b', 'B']]),
      '/app/services.ts': `${svcHead}export class Nav { constructor(private router: Router) {}\n  goA() { this.router.navigate(['/a']) }\n  goB() { this.router.navigate(['/b']) } }`,
      '/app/x.component.ts': page('X', 'Nav', 'goA'),
      '/app/y.component.ts': page('Y', 'Nav', 'goB'),
      '/app/guard.ts': guard,
      '/app/a.component.ts': leaf('A'), '/app/b.component.ts': leaf('B'),
    })
    /** The same service, with `boot` a file whose class `Boot` the component of /y also injects, and which calls `goA` where the graph cannot see a caller. */
    const booted = (boot: string) => ({
      ...navigating(''),
      '/app/y.component.ts': comp('Y', `import { Nav } from './services'\nimport { Boot } from './boot'`, 'private svc: Nav, private boot: Boot', '  go() { this.svc.goB() }', '<b (click)="go()"></b>'),
      '/app/boot.ts': boot,
    })
    it.each([
      ['the constructor the injector runs', `import { Nav } from './services'\nexport class Boot { constructor(private nav: Nav) { this.nav.goA() } }`],
      ['a field initialised by calling it', `import { inject } from '@angular/core'\nimport { Nav } from './services'\nexport class Boot { private nav = inject(Nav)\n  ok = this.nav.goA() }`],
      ['a local initialised with inject()', `import { inject } from '@angular/core'\nimport { Nav } from './services'\nexport class Boot { constructor() { const nav = inject(Nav); nav.goA() } }`],
      ['a function its constructor hands it to', `import { Nav } from './services'\nexport function run(nav: Nav) { nav.goA() }\nexport class Boot { constructor(nav: Nav) { run(nav) } }`],
    ])('adds the screens of the components that inject the class whose %s calls it', (_name, boot) => {
      const { graph } = extractGraph(inMemory(booted(boot)), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/b')}`])
    })

    it('puts it at top when the class of that caller is injected in the shell', () => {
      const { graph } = extractGraph(inMemory({
        ...booted(`import { Nav } from './services'\nexport class Boot { constructor(private nav: Nav) { this.nav.goA() } }`),
        '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
        '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { Boot } from './boot'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', template: '<router-outlet></router-outlet>' })\nexport class App { constructor(private boot: Boot) {} }`,
      }), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/a'), `${routeId('/y')}>${routeId('/b')}`])
    })

    it.each([
      ['a guard class no route names', `import { Nav } from './services'\nexport class AuthGuard { constructor(private nav: Nav) {}\n  canActivate() { this.nav.goA(); return true } }`],
      ['a functional guard no route names', `import { inject } from '@angular/core'\nimport { Nav } from './services'\nexport const canGo = () => { inject(Nav).goA(); return true }`],
    ])('falls back to the class join for %s, which the graph cannot tell from an interceptor', (_name, guard) => {
      const { graph } = extractGraph(inMemory(navigating(guard)), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/b')}`])
    })

    /** X calls `goA` from a handler; Y injects Nav and calls nothing on it; `extra` adds the caller the graph cannot see. */
    const unseen = (extra: Record<string, string>) => ({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['a', 'A']]),
      '/app/services.ts': `${svcHead}export class Nav { constructor(private router: Router) {}\n  goA() { this.router.navigate(['/a']) } }`,
      '/app/x.component.ts': page('X', 'Nav', 'goA'),
      '/app/y.component.ts': comp('Y', `import { Nav } from './services'`, 'private nav: Nav', ''),
      '/app/a.component.ts': leaf('A'),
      ...extra,
    })
    it.each([
      ['an app initializer', { '/app/app.config.ts': `import { inject, provideAppInitializer } from '@angular/core'\nimport { Nav } from './services'\nexport const appConfig = { providers: [provideAppInitializer(() => inject(Nav).goA())] }` }],
      ['a service only another service injects', { '/app/y.component.ts': comp('Y', `import { Nav } from './services'\nimport { Svc2 } from './svc2'`, 'private nav: Nav, private s: Svc2', ''),
        '/app/svc2.ts': `import { Boot } from './boot'\nexport class Svc2 { constructor(private boot: Boot) {} }`,
        '/app/boot.ts': `import { Nav } from './services'\nexport class Boot { constructor(private nav: Nav) { this.nav.goA() } }` }],
      ['the implementation a provider binds to a token a component injects', { '/app/y.component.ts': comp('Y', `import { Nav } from './services'\nimport { Prompt } from './prompt'`, 'private nav: Nav, private p: Prompt', ''),
        '/app/prompt.ts': `export abstract class Prompt {}`,
        '/app/web-prompt.ts': `import { Nav } from './services'\nimport { Prompt } from './prompt'\nexport class WebPrompt extends Prompt { constructor(private nav: Nav) { super(); this.nav.goA() } }`,
        '/app/providers.ts': `import { Prompt } from './prompt'\nimport { WebPrompt } from './web-prompt'\nexport const p = [{ provide: Prompt, useClass: WebPrompt }]` }],
    ])('falls back to the class join for %s, which nothing places but which runs', (_name, extra) => {
      const { graph } = extractGraph(inMemory(unseen(extra)), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`, `${routeId('/y')}>${routeId('/a')}`])
    })

    it.each([
      ['a functional HTTP interceptor', { '/app/interceptor.ts': `import { inject } from '@angular/core'\nimport { Nav } from './services'\nexport const auth = (req: unknown, next: (r: unknown) => unknown) => { inject(Nav).goA(); return next(req) }`,
        '/app/app.config.ts': `import { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { auth } from './interceptor'\nexport const appConfig = { providers: [provideHttpClient(withInterceptors([auth]))] }` }],
      ['a class interceptor a provider binds', { '/app/interceptor.ts': `import { Nav } from './services'\nexport class Auth { constructor(private nav: Nav) {}\n  intercept(req: unknown, next: { handle(r: unknown): unknown }) { this.nav.goA(); return next.handle(req) } }`,
        '/app/app.config.ts': `import { HTTP_INTERCEPTORS } from '@angular/common/http'\nimport { Auth } from './interceptor'\nexport const appConfig = { providers: [{ provide: HTTP_INTERCEPTORS, useClass: Auth, multi: true }] }` }],
    ])('puts a member %s calls at top, since it runs for the whole application', (_name, extra) => {
      const { graph } = extractGraph(inMemory(unseen(extra)), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/a')])
    })

    it('falls back to top for a caller nothing places when the shell injects the class', () => {
      const { graph } = extractGraph(inMemory(unseen({
        '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
        '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { Nav } from './services'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', template: '<router-outlet></router-outlet>' })\nexport class App { constructor(private nav: Nav) {} }`,
        '/app/app.config.ts': `import { inject, provideAppInitializer } from '@angular/core'\nimport { Nav } from './services'\nexport const appConfig = { providers: [provideAppInitializer(() => inject(Nav).goA())] }`,
      })), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/a')])
    })

    /** Nav's `goC` is called by `Boot`'s constructor alone, which the graph cannot see; X injects Nav, `boot` decides who injects Boot. */
    const onlyUnseen = (extra: Record<string, string>) => inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y'], ['c', 'C']]),
      '/app/services.ts': `${svcHead}export class Nav { constructor(private router: Router) {}\n  goC() { this.router.navigate(['/c']) } }`,
      '/app/boot.ts': `import { Nav } from './services'\nexport class Boot { constructor(private nav: Nav) { this.nav.goC() } }`,
      '/app/x.component.ts': comp('X', `import { Nav } from './services'`, 'private nav: Nav', ''),
      '/app/c.component.ts': leaf('C'),
      ...extra,
    })

    it('adds the screens of an unseen caller to a member the graph does not place', () => {
      const { graph } = extractGraph(onlyUnseen({ '/app/y.component.ts': comp('Y', `import { Boot } from './boot'`, 'private boot: Boot', '') }), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/c')}`, `${routeId('/y')}>${routeId('/c')}`])
    })

    it('places a member of a class no component injects on the screens of its unseen caller, and reports no loss for it', () => {
      const { graph, soundiness } = extractGraph(onlyUnseen({
        '/app/x.component.ts': leaf('X'),
        '/app/y.component.ts': comp('Y', `import { Boot } from './boot'`, 'private boot: Boot', ''),
      }), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/y')}>${routeId('/c')}`])
      expect(soundiness.filter((n) => n.kind === 'unattributed-non-component' && n.file === 'services.ts')).toEqual([])
    })

    it('puts a member the graph does not place at top when the shell injects the class of its unseen caller', () => {
      const { graph } = extractGraph(onlyUnseen({
        '/app/y.component.ts': leaf('Y'),
        '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
        '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { Boot } from './boot'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', template: '<router-outlet></router-outlet>' })\nexport class App { constructor(private boot: Boot) {} }`,
      }), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual(['n_scope_shell>' + routeId('/c')])
    })

    it('adds the screens of the routes that name a guard that calls it, where a parameter change runs the guard again', () => {
      const { graph } = extractGraph(inMemory({
        ...navigating(`import { Nav } from './services'\nexport class AuthGuard { constructor(private nav: Nav) {}\n  canActivate() { this.nav.goA(); return true } }`),
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { X } from './x.component'\nimport { Y } from './y.component'\nimport { A } from './a.component'\nimport { B } from './b.component'\nimport { AuthGuard } from './guard'\nexport const routes: Routes = [{ path: 'x', component: X }, { path: 'y/:id', component: Y, canActivate: [AuthGuard] }, { path: 'a', component: A }, { path: 'b', component: B }]`,
      }), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/x')}>${routeId('/a')}`, `${routeId('/y/:id')}>${routeId('/a')}`, `${routeId('/y/:id')}>${routeId('/b')}`])
    })

    it('keeps a member on its own callers when the other injectors only read fields or call other members', () => {
      const { graph } = extractGraph(inMemory({
        '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
        '/app/app.component.ts': `import { Component, inject } from '@angular/core'\nimport { Users } from './services'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', template: '<router-outlet></router-outlet>' })\nexport class App { users = inject(Users)\n  current = this.users.name }`,
        '/app/app.routes.ts': routes([['settings', 'Settings'], ['login', 'Login']]),
        '/app/services.ts': `${svcHead}export class Users { name = 'n'\n  constructor(private router: Router) {}\n  purge() {}\n  logout() { this.purge(); this.router.navigate(['/login']) } }`,
        '/app/interceptor.ts': `import { inject } from '@angular/core'\nimport { Users } from './services'\nexport const intercept = () => { const users = inject(Users); users.purge() }`,
        '/app/settings.component.ts': comp('Settings', `import { Users } from './services'`, 'private users: Users', '  leave() { this.users.logout() }', '<b (click)="leave()"></b>'),
        '/app/login.component.ts': leaf('Login'),
      }), '/app', { attribution: true })
      expect(pairsTo(graph, 'services.ts')).toEqual([`${routeId('/settings')}>${routeId('/login')}`])
    })
  })
})

describe('a layout whose address an earlier route holds', () => {
  /**
   * Two routes at the empty path: `Frontend`, declared first, holds the address, and `UserLayout`
   * wraps /vault, which Angular reaches by backtracking out of `Frontend`'s children. The layout
   * renders `<x-nav>`, whose click calls a bound service that navigates; `vault` is Vault's
   * template, and `extra` replaces or adds files.
   */
  const layouts = (opts: { layout?: string; vault?: string } = {}, extra: Record<string, string> = {}) => inMemory({
    '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { Frontend } from './frontend.component'
import { UserLayout } from './layout.component'
import { Login } from './login.component'
import { Vault } from './vault.component'
import { Premium } from './premium.component'
export const routes: Routes = [{ path: '', component: Frontend, children: [{ path: 'login', component: Login }] }, { path: '', component: UserLayout, children: [{ path: 'vault', component: Vault }] }, { path: 'premium', component: Premium }]`,
    '/app/frontend.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'x-frontend', standalone: true, template: '<a routerLink="/login">in</a><router-outlet></router-outlet>' })\nexport class Frontend {}`,
    '/app/layout.component.ts': `import { Component } from '@angular/core'\nimport { Nav } from './nav.component'\nimport { RouterLink } from '@angular/router'; @Component({ selector: 'x-layout', standalone: true, imports: [RouterLink, Nav], template: '${opts.layout ?? '<x-nav></x-nav><a routerLink="/premium">p</a><router-outlet></router-outlet>'}' })\nexport class UserLayout {}`,
    '/app/nav.component.ts': comp('Nav', `import { Prompt } from './prompt'`, 'private prompt: Prompt', '  go() { this.prompt.upgrade() }', '<b (click)="go()"></b>'),
    '/app/vault.component.ts': comp('Vault', `import { Prompt } from './prompt'`, 'private prompt: Prompt', '  go() { this.prompt.upgrade() }', opts.vault ?? '<b (click)="go()"></b>'),
    '/app/prompt.ts': `export abstract class Prompt { abstract upgrade(): void }`,
    '/app/web-prompt.ts': `${svcHead}import { Prompt } from './prompt'\nexport class WebPrompt extends Prompt { constructor(private router: Router) { super() }\n  upgrade() { this.router.navigate(['/premium']) } }`,
    '/app/providers.ts': `import { Prompt } from './prompt'\nimport { WebPrompt } from './web-prompt'\nexport const p = [{ provide: Prompt, useClass: WebPrompt }]`,
    '/app/login.component.ts': leaf('Login'), '/app/premium.component.ts': leaf('Premium'),
    ...extra,
  })
  /** Every (screen, destination, modality) a file's sites give, with anchored edges expanded to their screens. */
  const expanded = (graph: ReturnType<typeof extractGraph>['graph'], file: string) =>
    expandAnchoredEdges(graph).edges.filter((e) => [e.witness, ...(e.mergedWitnesses ?? [])].some((w) => w?.file === file)).map((e) => `${e.from}>${e.to}:${e.modality}`).sort()

  it('does not put what it calls on every screen', () => {
    const { graph } = extractGraph(layouts(), '/app', { attribution: true })
    expect(pairsTo(graph, 'web-prompt.ts')).toEqual([`${routeId('/vault')}>${routeId('/premium')}`])
  })

  it('seeds what it nests with the screens it wraps, though no routed page calls it', () => {
    const { graph } = extractGraph(layouts({}, { '/app/vault.component.ts': leaf('Vault') }), '/app', { attribution: true })
    expect(pairsTo(graph, 'web-prompt.ts')).toEqual([`${routeId('/vault')}>${routeId('/premium')}`])
  })

  it('renders its own links on the screens it wraps, at must, and says no shell is indirect', () => {
    const { graph, soundiness } = extractGraph(layouts(), '/app', { attribution: true })
    expect(expanded(graph, 'layout.component.ts')).toEqual([`${routeId('/vault')}>${routeId('/premium')}:must`])
    expect(soundiness.some((s) => s.kind === 'indirect-shell')).toBe(false)
  })

  it('keeps the first route\'s layout off the screens the second one wraps', () => {
    const { graph } = extractGraph(layouts(), '/app', { attribution: true })
    expect(expanded(graph, 'frontend.component.ts')).toEqual([`${routeId('/login')}>${routeId('/login')}:may`, `${routeId('/')}>${routeId('/login')}:must`])
  })

  it('demotes a page it wraps when its outlet is under a condition', () => {
    const { graph } = extractGraph(layouts({ layout: '@if (on) { <router-outlet></router-outlet> }', vault: '<a routerLink="/premium">p</a>' }), '/app', { attribution: true })
    expect(expanded(graph, 'vault.component.ts')).toEqual([`${routeId('/vault')}>${routeId('/premium')}:may`])
  })
})

describe('a layout and the outlets above it', () => {
  afterEach(() => { delete process.env.UIGRAPH_SCOPE_LAYERS })
  /** A component with template `tpl`. */
  const cmp = (cls: string, tpl: string) => `${rendered(tpl).head}import { Component } from '@angular/core'\n@Component({ selector: 'x-${cls.toLowerCase()}', standalone: true, ${rendered(tpl).imports}template: '${tpl}' })\nexport class ${cls} {}`
  /** A route table over components named in `names`, each imported from its own file, with `head` before it. */
  const table = (names: string[], body: string, head = '') => `import type { Routes } from '@angular/router'\n${names.map((n) => `import { ${n} } from './${n.toLowerCase()}.component'`).join('\n')}\n${head}export const routes: Routes = ${body}`
  /** A layout that links to /p and holds the outlet. */
  const layout = cmp('L', '<a routerLink="/p">p</a><router-outlet></router-outlet>')
  /** Every (screen, destination, modality) a file's sites give, with anchored edges expanded to their screens. */
  const expanded = (files: Record<string, string>, file: string) => {
    const { graph } = extractGraph(inMemory(files), '/app', { attribution: true })
    return expandAnchoredEdges(graph).edges.filter((e) => [e.witness, ...(e.mergedWitnesses ?? [])].some((w) => w?.file === file)).map((e) => `${e.from}>${e.to}:${e.modality}`).sort()
  }

  it('demotes the links of a layout whose host renders its outlet under a condition', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'L', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: '', component: L, children: [{ path: 'y', component: Y }] }] }, { path: 'p', component: P }]`),
      '/app/x.component.ts': cmp('X', '@if (on) { <router-outlet></router-outlet> }'), '/app/l.component.ts': layout,
      '/app/y.component.ts': leaf('Y'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/x')}>${routeId('/p')}:may`, `${routeId('/x/y')}>${routeId('/p')}:may`])
  })

  it('demotes the links of a layout a sibling holds the address for, under a conditional outlet', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['S', 'F', 'L', 'V', 'P'], `[{ path: 's', component: S, children: [{ path: '', component: F }, { path: '', component: L, children: [{ path: 'v', component: V }] }] }, { path: 'p', component: P }]`),
      '/app/s.component.ts': cmp('S', '@if (on) { <router-outlet></router-outlet> }'), '/app/f.component.ts': leaf('F'), '/app/l.component.ts': layout,
      '/app/v.component.ts': leaf('V'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/s/v')}>${routeId('/p')}:may`])
  })

  it('demotes a route component\'s links on the screens below it when an outlet above it is conditional', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'L', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: 'z', component: L, children: [{ path: 'y', component: Y }] }] }, { path: 'p', component: P }]`),
      '/app/x.component.ts': cmp('X', '@if (on) { <router-outlet></router-outlet> }'), '/app/l.component.ts': layout,
      '/app/y.component.ts': leaf('Y'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/x/z')}>${routeId('/p')}:may`, `${routeId('/x/z/y')}>${routeId('/p')}:may`])
  })

  it('demotes what a route component nests on its screen when an outlet above it is conditional', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'R', 'P'], `[{ path: 'x', component: X, children: [{ path: 'r', component: R }] }, { path: 'p', component: P }]`),
      '/app/x.component.ts': cmp('X', '@if (on) { <router-outlet></router-outlet> }'), '/app/r.component.ts': cmp('R', '<x-c></x-c>'),
      '/app/c.component.ts': cmp('C', '<a routerLink="/p">p</a>'), '/app/p.component.ts': leaf('P'),
    }, 'c.component.ts')).toEqual([`${routeId('/x/r')}>${routeId('/p')}:may`])
  })

  it('renders the first empty-path child under a screen on that screen, at must', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'L', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: '', component: L, children: [{ path: 'y', component: Y }] }] }, { path: 'p', component: P }]`),
      '/app/x.component.ts': cmp('X', '<router-outlet></router-outlet>'), '/app/l.component.ts': layout,
      '/app/y.component.ts': leaf('Y'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/x')}>${routeId('/p')}:must`, `${routeId('/x/y')}>${routeId('/p')}:must`])
  })

  it('keeps a later empty-path child off the screen an earlier one answers', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'F', 'L', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: '', component: F }, { path: '', component: L, children: [{ path: 'y', component: Y }] }] }, { path: 'p', component: P }]`),
      '/app/x.component.ts': cmp('X', '<router-outlet></router-outlet>'), '/app/f.component.ts': leaf('F'), '/app/l.component.ts': layout,
      '/app/y.component.ts': leaf('Y'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/x/y')}>${routeId('/p')}:must`])
  })

  it('keeps an empty-path child a canMatch may refuse off the screen above it', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'L', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: '', component: L, canMatch: [g], children: [{ path: 'y', component: Y }] }] }, { path: 'p', component: P }]`, `import { g } from './g'\n`),
      '/app/g.ts': `export const g = () => Math.random() > 0.5`,
      '/app/x.component.ts': cmp('X', '<router-outlet></router-outlet>'), '/app/l.component.ts': layout,
      '/app/y.component.ts': leaf('Y'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts').filter((e) => e.startsWith(`${routeId('/x')}>`))).toEqual([])
  })

  it('mints no screen for a layout at an address a componentless route declared first answers', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['L', 'V', 'A', 'P'], `[{ path: '', children: [{ path: 'a', component: A }] }, { path: '', component: L, children: [{ path: 'v', component: V }] }, { path: 'p', component: P }]`),
      '/app/l.component.ts': layout, '/app/v.component.ts': leaf('V'), '/app/a.component.ts': leaf('A'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/v')}>${routeId('/p')}:must`])
  })

  it('still mints the address for a later route when the componentless one has a canMatch', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': table(['L', 'V', 'A', 'P'], `[{ path: '', canMatch: [g], children: [{ path: 'a', component: A }] }, { path: '', component: L, children: [{ path: 'v', component: V }] }, { path: 'p', component: P }]`, `import { g } from './g'\n`),
      '/app/g.ts': `export const g = () => Math.random() > 0.5`,
      '/app/l.component.ts': layout, '/app/v.component.ts': leaf('V'), '/app/a.component.ts': leaf('A'), '/app/p.component.ts': leaf('P'),
    }), '/app', { attribution: true })
    expect(graph.nodes.some((n) => n.id === routeId('/'))).toBe(true)
  })

  it('reads a component imported through a barrel from its own file', () => {
    expect(expanded({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { L, V, P } from './index'\nexport const routes: Routes = [{ path: 'x', component: L, children: [{ path: 'v', component: V }] }, { path: 'p', component: P }]`,
      '/app/index.ts': `export * from './l.component'\nexport { V } from './v.component'\nexport * from './p.component'`,
      '/app/l.component.ts': layout, '/app/v.component.ts': leaf('V'), '/app/p.component.ts': leaf('P'),
    }, 'l.component.ts')).toEqual([`${routeId('/x')}>${routeId('/p')}:must`, `${routeId('/x/v')}>${routeId('/p')}:must`])
  })

  it('keeps a screen\'s own links at must when only a layout below it renders its outlet under a condition', () => {
    expect(expanded({
      '/app/app.routes.ts': table(['X', 'L', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: '', component: L, children: [{ path: 'y', component: Y }] }] }, { path: 'p', component: P }]`),
      '/app/x.component.ts': cmp('X', '<a routerLink="/p">p</a><router-outlet></router-outlet>'), '/app/l.component.ts': cmp('L', '@if (on) { <router-outlet></router-outlet> }'),
      '/app/y.component.ts': leaf('Y'), '/app/p.component.ts': leaf('P'),
    }, 'x.component.ts')).toEqual([`${routeId('/x')}>${routeId('/p')}:must`, `${routeId('/x/y')}>${routeId('/p')}:must`])
  })

  /** Routes under `X`, whose template is `x`; `Content` holds the outlet in template `content`. */
  const nestedOutlet = (x: string, content: string) => ({
    '/app/app.routes.ts': table(['X', 'Y', 'P'], `[{ path: 'x', component: X, children: [{ path: 'y', component: Y }] }, { path: 'p', component: P }]`),
    '/app/x.component.ts': cmp('X', x), '/app/content.component.ts': cmp('Content', content),
    '/app/y.component.ts': cmp('Y', '<a routerLink="/p">p</a>'), '/app/p.component.ts': leaf('P'),
  })

  it('reads the outlet a route component renders through a component it places', () => {
    expect(expanded(nestedOutlet('<x-content></x-content>', '<router-outlet></router-outlet>'), 'y.component.ts')).toEqual([`${routeId('/x/y')}>${routeId('/p')}:must`])
  })

  it('demotes what is below when the component holding the outlet is placed under a condition', () => {
    expect(expanded(nestedOutlet('@if (on) { <x-content></x-content> }', '<router-outlet></router-outlet>'), 'y.component.ts')).toEqual([`${routeId('/x/y')}>${routeId('/p')}:may`])
  })

  it('demotes what is below when the component it places holds the outlet under a condition', () => {
    expect(expanded(nestedOutlet('<x-content></x-content>', '@if (on) { <router-outlet></router-outlet> }'), 'y.component.ts')).toEqual([`${routeId('/x/y')}>${routeId('/p')}:may`])
  })

  it('demotes what is below a route component in which no outlet is found', () => {
    expect(expanded(nestedOutlet('<p>x</p>', '<router-outlet></router-outlet>'), 'y.component.ts')).toEqual([`${routeId('/x/y')}>${routeId('/p')}:may`])
  })

  it('demotes what is below a route whose component the reader cannot resolve', () => {
    expect(expanded({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { X } from './missing'\nimport { Y } from './y.component'\nimport { P } from './p.component'\nexport const routes: Routes = [{ path: 'x', component: X, children: [{ path: 'y', component: Y }] }, { path: 'p', component: P }]`,
      '/app/y.component.ts': cmp('Y', '<a routerLink="/p">p</a>'), '/app/p.component.ts': leaf('P'),
    }, 'y.component.ts')).toEqual([`${routeId('/x/y')}>${routeId('/p')}:may`])
  })

  it('judges the outlet of the component a wrapper\'s route names', () => {
    const files = (shell: string) => ({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { Shell } from './shell.component'\nimport { Y } from './y.component'\nimport { P } from './p.component'\nfunction withShell(children: Routes) { return { path: '', component: Shell, children } }\nexport const routes: Routes = [withShell([{ path: 'y', component: Y }]), { path: 'p', component: P }]`,
      '/app/shell.component.ts': cmp('Shell', shell),
      '/app/y.component.ts': cmp('Y', '<a routerLink="/p">p</a>'), '/app/p.component.ts': leaf('P'),
    })
    expect(expanded(files('<router-outlet></router-outlet>'), 'y.component.ts')).toEqual([`${routeId('/y')}>${routeId('/p')}:must`])
    expect(expanded(files('@if (on) { <router-outlet></router-outlet> }'), 'y.component.ts')).toEqual([`${routeId('/y')}>${routeId('/p')}:may`])
  })

  it.each([
    ['a redirect', `{ path: '', redirectTo: 'v', pathMatch: 'full' }`],
    ['a route on a named outlet', `{ path: '', outlet: 'side', children: [{ path: 'a', component: A }] }`],
  ])('still mints the address for a later route when %s is declared there first', (_name, first) => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': table(['L', 'V', 'A', 'P'], `[${first}, { path: '', component: L, children: [{ path: 'v', component: V }] }, { path: 'p', component: P }]`),
      '/app/l.component.ts': layout, '/app/v.component.ts': leaf('V'), '/app/a.component.ts': leaf('A'), '/app/p.component.ts': leaf('P'),
    }), '/app', { attribution: true })
    expect(graph.nodes.some((n) => n.id === routeId('/'))).toBe(true)
  })

  it.each(['owned', 'nesting', 'rooted'])('emits a layout\'s sites from an unplaced origin at the %s level, which withholds the screens it wraps', (level) => {
    process.env.UIGRAPH_SCOPE_LAYERS = level
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': table(['F', 'L', 'V', 'P'], `[{ path: '', component: F }, { path: '', component: L, children: [{ path: 'v', component: V }] }, { path: 'p', component: P }]`),
      '/app/f.component.ts': leaf('F'), '/app/l.component.ts': layout, '/app/v.component.ts': leaf('V'), '/app/p.component.ts': leaf('P'),
    }), '/app', { attribution: true })
    expect(pairsTo(graph, 'l.component.ts')).toEqual([`o_L>${routeId('/p')}`])
  })
})

describe('an outlet holder that a route names but no screen renders', () => {
  /** `Shell` holds the outlet and a nav that reaches a bound service; `routes` is the table, `extra` more files. */
  const shelled = (routes: string, extra: Record<string, string> = {}) => inMemory({
    '/app/app.routes.ts': routes,
    '/app/shell.component.ts': `import { Component } from '@angular/core'\nimport { Nav } from './nav.component'\nimport { RouterLink } from '@angular/router'; @Component({ selector: 'x-shell', standalone: true, imports: [RouterLink, Nav], template: '<x-nav></x-nav><a routerLink="/x">x</a><router-outlet></router-outlet>' })\nexport class Shell {}`,
    '/app/nav.component.ts': comp('Nav', `import { Prompt } from './prompt'`, 'private prompt: Prompt', '  go() { this.prompt.upgrade() }', '<b (click)="go()"></b>'),
    '/app/prompt.ts': `export abstract class Prompt { abstract upgrade(): void }`,
    '/app/web-prompt.ts': `${svcHead}import { Prompt } from './prompt'\nexport class WebPrompt extends Prompt { constructor(private router: Router) { super() }\n  upgrade() { this.router.navigate(['/login']) } }`,
    '/app/providers.ts': `import { Prompt } from './prompt'\nimport { WebPrompt } from './web-prompt'\nexport const p = [{ provide: Prompt, useClass: WebPrompt }]`,
    '/app/x.component.ts': leaf('X'), '/app/login.component.ts': leaf('Login'),
    ...extra,
  })
  /** A wrapper that mounts its argument under `Shell`, the shape of ngx-rocket's `Route.withShell`, and a login screen outside it: `Shell` is the layout of what the wrapper mounts. */
  const wrapped = `import type { Routes } from '@angular/router'
import { Shell } from './shell.component'
import { X } from './x.component'
import { Login } from './login.component'
function withShell(children: Routes) { return { path: '', component: Shell, children } }
export const routes: Routes = [withShell([{ path: 'x', component: X }]), { path: 'login', component: Login }]`

  it('is the layout of the routes it wraps: its links are on those screens only, and what it nests reaches the call graph from them', () => {
    const { graph, soundiness } = extractGraph(shelled(wrapped), '/app', { attribution: true })
    const own = graph.edges.filter((e) => e.witness?.file === 'shell.component.ts')
    expect(own.map((e) => [e.from, e.to, e.modality])).toEqual([['n_x', 'n_x', 'may']])
    expect(soundiness.some((s) => s.kind === 'indirect-shell')).toBe(false)
    expect(pairsTo(graph, 'web-prompt.ts')).toEqual([routeId('/x') + '>' + routeId('/login')])
  })

  it('is taken from a route that spreads its address in from a value the reader cannot read, so its links stay at may', () => {
    const { graph } = extractGraph(shelled(`import type { Routes } from '@angular/router'\nimport { Shell } from './shell.component'\nimport { X } from './x.component'\nimport { Login } from './login.component'\ndeclare function make(): { path: string }\nconst BASE = make()\nexport const routes: Routes = [{ ...BASE, component: Shell, children: [] }, { path: 'x', component: X }, { path: 'login', component: Login }]`, {
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
      '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', standalone: true, template: '<router-outlet></router-outlet>' })\nexport class App {}`,
    }), '/app', { attribution: true })
    const own = graph.edges.filter((e) => e.witness?.file === 'shell.component.ts')
    expect(own.length).toBeGreaterThan(0)
    expect(own.every((e) => e.modality === 'may')).toBe(true)
  })

  it('is taken from a route that spreads a constant address in as from the same route written inline (H2)', () => {
    /** The edges of the shelled app whose first route is `first`, declared after `pre`. */
    const edgesOf = (pre: string, first: string) => extractGraph(shelled(`import type { Routes } from '@angular/router'\nimport { Shell } from './shell.component'\nimport { X } from './x.component'\nimport { Login } from './login.component'\n${pre}export const routes: Routes = [${first}, { path: 'x', component: X }, { path: 'login', component: Login }]`, {
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nbootstrapApplication(App)`,
      '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-root', standalone: true, template: '<router-outlet></router-outlet>' })\nexport class App {}`,
    }), '/app', { attribution: true }).graph.edges
    const spread = edgesOf(`const BASE = { path: '' }\n`, `{ ...BASE, component: Shell, children: [] }`)
    expect(spread.some((e) => e.witness?.file === 'shell.component.ts')).toBe(true)
    expect(spread).toEqual(edgesOf('', `{ path: '', component: Shell, children: [] }`))
  })

  it('is not taken from an object that names the component but declares no address', () => {
    const { graph } = extractGraph(shelled(`import type { Routes } from '@angular/router'\nimport { X } from './x.component'\nimport { Login } from './login.component'\nexport const routes: Routes = [{ path: 'x', component: X }, { path: 'login', component: Login }]`, {
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Shell } from './shell.component'\nbootstrapApplication(Shell)`,
      '/app/widgets.ts': `import { Shell } from './shell.component'\nexport const widgets = [{ id: 'root', component: Shell }]`,
    }), '/app', { attribution: true })
    expect(graph.edges.filter((e) => e.witness?.file === 'shell.component.ts' && e.to === routeId('/x')).map((e) => `${e.from}:${e.modality}`).sort()).toEqual([`${routeId('/login')}:must`, `${routeId('/x')}:may`])
  })
})

describe('the note of a site placed on several screens', () => {
  it('is recorded once, whether the call graph or the class join places the site', () => {
    const { soundiness } = extractGraph(inMemory({
      '/app/app.routes.ts': routes([['x', 'X'], ['y', 'Y']]),
      '/app/services.ts': `${svcHead}export class Nav { constructor(private router: Router) {}\n  used() { this.router.navigate(['/nowhere']) }\n  unused() { this.router.navigate(['/gone']) } }`,
      '/app/x.component.ts': page('X', 'Nav', 'used'),
      '/app/y.component.ts': page('Y', 'Nav', 'used'),
    }), '/app', { attribution: true })
    const notes = soundiness.filter((s) => s.kind === 'unresolved-target' && s.file === 'services.ts').map((s) => s.detail.match(/"([^"]+)"/)?.[1]).sort()
    expect(notes).toEqual(['/gone', '/nowhere'])
  })
})

describe('navigation in guards, interceptors and error handlers (full)', () => {
  const nav = (to: string) => `inject(Router).navigate(['${to}'])`
  const guardFile = `import { inject } from '@angular/core'\nimport { Router, type CanActivateFn } from '@angular/router'\nexport const g: CanActivateFn = () => { ${nav('/login')}; return false }\nexport function gf(): CanActivateFn { return () => { ${nav('/login')}; return false } }`
  const layout = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-layout', standalone: true, template: '<router-outlet></router-outlet>' })\nexport class Layout {}`
  /** The application `table` routes to, with a bootstrapped root holding the outlet and `extra` files; its edges with attribution. */
  const graphOf = (table: string, extra: Record<string, string> = {}, providers = '') => extractGraph(inMemory({
    '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\n${providers ? "import { providers } from './providers'\n" : ''}bootstrapApplication(App${providers ? ', { providers }' : ''})`,
    '/app/app.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-app', standalone: true, template: '<router-outlet></router-outlet>' })\nexport class App {}`,
    '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nimport { Login } from './login.component'\nimport { Layout } from './layout.component'\nimport { g, gf } from './g'\nexport const routes: Routes = [${table}, { path: 'login', component: Login }]`,
    '/app/a.component.ts': leaf('A'), '/app/login.component.ts': leaf('Login'), '/app/layout.component.ts': layout, '/app/g.ts': guardFile,
    ...(providers ? { '/app/providers.ts': providers } : {}),
    ...extra,
  }), '/app', { attribution: true }).graph

  const guarded: [string, string, string][] = [
    ['the route that names it', `{ path: 'a', component: A, canActivate: [g] }`, '/a'],
    ['a componentless parent route', `{ path: 'p', canActivate: [g], children: [{ path: 'a', component: A }] }`, '/p/a'],
    ['a layout route', `{ path: '', component: Layout, canActivate: [g], children: [{ path: 'a', component: A }] }`, '/a'],
    ['a guard factory', `{ path: 'a', component: A, canActivate: [gf()] }`, '/a'],
  ]
  for (const [name, table, screen] of guarded) {
    it(`places a guard's navigation on the screens whose route chain names it: ${name}`, () => {
      const pairs = pairsTo(graphOf(table), 'g.ts')
      // A layout route's own node keeps the guard it always had; only the screens below it are new.
      if (name === 'a layout route') expect(pairs).toContain(`${routeId(screen)}>${routeId('/login')}`)
      else expect(pairs).toEqual([`${routeId(screen)}>${routeId('/login')}`])
    })
  }

  const appWide: [string, string, string][] = [
    ['an HTTP interceptor class', `import { HTTP_INTERCEPTORS } from '@angular/common/http'\nimport { I } from './i'\nexport const providers = [{ provide: HTTP_INTERCEPTORS, useClass: I, multi: true }]`,
      `import { inject, Injectable } from '@angular/core'\nimport { Router } from '@angular/router'\n@Injectable()\nexport class I { private router = inject(Router)\n  intercept(req: unknown, next: { handle(r: unknown): unknown }) { this.router.navigate(['/login']); return next.handle(req) } }`],
    ['a functional HTTP interceptor', `import { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { i } from './i'\nexport const providers = [provideHttpClient(withInterceptors([i]))]`,
      `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport const i = (req: unknown, next: (r: unknown) => unknown) => { ${nav('/login')}; return next(req) }`],
    ['the application error handler', `import { ErrorHandler } from '@angular/core'\nimport { I } from './i'\nexport const providers = [{ provide: ErrorHandler, useClass: I }]`,
      `import { inject, Injectable } from '@angular/core'\nimport { Router } from '@angular/router'\n@Injectable()\nexport class I { private router = inject(Router)\n  handleError(e: unknown) { this.router.navigate(['/login']) } }`],
  ]
  for (const [name, providers, file] of appWide) {
    it(`places the navigation of ${name} on every screen, at may`, () => {
      const g = graphOf(`{ path: 'a', component: A }`, { '/app/i.ts': file }, providers)
      expect(pairsTo(g, 'i.ts')).toEqual([`n_scope_shell>${routeId('/login')}`])
      expect(g.edges.filter((e) => e.witness?.file === 'i.ts').map((e) => e.modality)).toEqual(['may'])
    })
  }

  /** The routes file of `graphOf` with `prelude` declared before the table, so a test can name a guard list by a constant. */
  const routesFile = (prelude: string, table: string) => `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nimport { Login } from './login.component'\nimport { g } from './g'\n${prelude}\nexport const routes: Routes = [${table}, { path: 'login', component: Login }]`

  const lists: [string, string, string][] = [
    ['a spread of a const array', `const gs = [g]`, `{ path: 'a', component: A, canActivate: [...gs] }`],
    ['a spread of a nested const array', `const inner = [g]\nconst gs = [...inner]`, `{ path: 'a', component: A, canActivate: [...gs] }`],
    ['a const array named directly', `const gs = [g]`, `{ path: 'a', component: A, canActivate: gs }`],
    ['a const array that spreads itself, which the walk stops at', `const gs: unknown[] = [...gs, g]`, `{ path: 'a', component: A, canActivate: [...gs] }`],

    ['a factory call stored in a const', `import { gf } from './g'\nconst adminOnly = gf()`, `{ path: 'a', component: A, canActivate: [adminOnly] }`],
  ]
  for (const [name, prelude, table] of lists) {
    it(`places a guard's navigation on its screen when the list is ${name}`, () => {
      const g = graphOf(table, { '/app/app.routes.ts': routesFile(prelude, table) })
      expect(pairsTo(g, 'g.ts')).toEqual([`${routeId('/a')}>${routeId('/login')}`])
    })
  }

  const registered: [string, string, string][] = [
    ['an error handler built by a factory arrow', `import { ErrorHandler } from '@angular/core'\nimport { H } from './i'\nexport const providers = [{ provide: ErrorHandler, useFactory: () => new H() }]`, 'H'],
    ['an error handler built by a factory returning it', `import { ErrorHandler } from '@angular/core'\nimport { H } from './i'\nexport const providers = [{ provide: ErrorHandler, useFactory: () => { return new H() } }]`, 'H'],
    ['an error handler given as a value', `import { ErrorHandler } from '@angular/core'\nimport { H } from './i'\nexport const providers = [{ provide: ErrorHandler, useValue: new H() }]`, 'H'],
    ['an error handler built by a named factory function', `import { ErrorHandler } from '@angular/core'\nimport { H } from './i'\nfunction mkH() { return new H() }\nexport const providers = [{ provide: ErrorHandler, useFactory: mkH }]`, 'H'],
    ['an interceptor a factory call builds', `import { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { mk } from './i'\nexport const providers = [provideHttpClient(withInterceptors([mk({})]))]`, 'H'],
    ['interceptors spread from a const array', `import { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { H } from './i'\nconst base = [H]\nconst list = [...base]\nexport const providers = [provideHttpClient(withInterceptors([...list]))]`, 'H'],
  ]
  for (const [name, providers, cls] of registered) {
    it(`places the navigation of ${name} at the shell, at may`, () => {
      const file = cls === 'H' && /withInterceptors/.test(providers)
        ? `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport const H = (req: unknown, next: (r: unknown) => unknown) => { ${nav('/login')}; return next(req) }\nexport function mk(o: object) { return (req: unknown, next: (r: unknown) => unknown) => { ${nav('/login')}; return next(req) } }`
        : `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport class H { private router = inject(Router)\n  handleError(e: unknown) { this.router.navigate(['/login']) } }`
      const g = graphOf(`{ path: 'a', component: A }`, { '/app/i.ts': file }, providers)
      expect(pairsTo(g, 'i.ts')).toEqual([`n_scope_shell>${routeId('/login')}`])
      expect(g.edges.filter((e) => e.witness?.file === 'i.ts').map((e) => e.modality)).toEqual(['may'])
    })
  }

  /** A class `H` in i.ts that navigates to /login when the application's error handler runs, and a class `Other` in other.ts that does the same. */
  const handlers = {
    '/app/i.ts': `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport class H { private router = inject(Router)\n  handleError(e: unknown) { this.router.navigate(['/login']) } }`,
    '/app/other.ts': `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport class Other { private router = inject(Router)\n  handleError(e: unknown) { this.router.navigate(['/login']) } }`,
  }
  const ERR = `import { ErrorHandler, forwardRef } from '@angular/core'\nimport { H } from './i'\nimport { Other } from './other'\n`
  const handlerEdges = (provider: string) => {
    const g = graphOf(`{ path: 'a', component: A }`, handlers, `${ERR}export const providers = [{ provide: ErrorHandler, ${provider} }]`)
    return [pairsTo(g, 'i.ts'), pairsTo(g, 'other.ts')]
  }
  it('places the navigation of an error handler another provider token aliases (useExisting) at the shell [mutant 335]', () => {
    expect(handlerEdges('useExisting: H')).toEqual([[`n_scope_shell>${routeId('/login')}`], []])
  })
  it('places the navigation of an error handler named through forwardRef at the shell [mutant 331]', () => {
    expect(handlerEdges('useClass: forwardRef(() => H)')).toEqual([[`n_scope_shell>${routeId('/login')}`], []])
  })
  it('does not take a class a function nested in the factory builds for the factory\'s own [mutant 337]', () => {
    const [h, other] = handlerEdges('useFactory: () => { function mk() { return new Other() }\n    return new H() }')
    expect(h).toEqual([`n_scope_shell>${routeId('/login')}`])
    expect(other).not.toContain(`n_scope_shell>${routeId('/login')}`)
  })

  it('reads a guard list spread from an array the program changes as unreadable, so an edge into the route stays off must', () => {
    const hm = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'x-hm', standalone: true, template: '<a routerLink="/a">a</a>' })\nexport class Hm {}`
    const table = `{ path: 'a', component: A, canActivate: [...gs] }, { path: 'h', component: Hm }`
    const routesTable = routesFile(`import { Hm } from './hm.component'\nimport type { CanActivateFn } from '@angular/router'\nconst gs: CanActivateFn[] = []\ngs.push(g)`, table)
    const graph = graphOf(table, { '/app/app.routes.ts': routesTable, '/app/hm.component.ts': hm })
    expect(graph.edges.filter((e) => e.from === routeId('/h') && e.to === routeId('/a')).map((e) => e.modality)).toEqual(['may'])
  })

  it('reads canLoad only on a route that loads its children lazily', () => {
    const eager = graphOf(`{ path: 'a', component: A, canLoad: [g] }`)
    expect(pairsTo(eager, 'g.ts')).toEqual([])
    const lazyTable = `{ path: 'p', canLoad: [g], loadChildren: () => import('./child.routes').then((m) => m.routes) }`
    const lazy = graphOf(lazyTable, { '/app/child.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'a', component: A }]` })
    expect(pairsTo(lazy, 'g.ts')).toEqual([`${routeId('/p/a')}>${routeId('/login')}`])
  })
  it('reads a list that holds a list (not a shown form, G20) the same, whichever is asked first, and holds it at may', () => {
    const child = `import { Component, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-child', standalone: true, template: '<p>c</p>' })\nexport class Child implements OnInit { private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/login']) } }`
    const page = (cls: string, imports: string) => `import { Component } from '@angular/core'\nimport { LEAF } from './leaf'\n@Component({ selector: 'x-${cls.toLowerCase()}', standalone: true, imports: ${imports}, template: '<x-child></x-child>' })\nexport class ${cls} {}`
    const table = `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nimport { B } from './b.component'\nimport { Login } from './login.component'\nexport const routes: Routes = [{ path: 'a', component: A }, { path: 'b', component: B }, { path: 'login', component: Login }]`
    const g = graphOf(`{ path: 'a', component: A }`, { '/app/app.routes.ts': table, '/app/a.component.ts': page('A', '[[[[[[LEAF]]]]]]'), '/app/b.component.ts': page('B', 'LEAF'), '/app/leaf.ts': `import { Child } from './child.component'\nexport const LEAF = [[Child]]`, '/app/child.component.ts': child })
    const tier = (from: string) => g.edges.filter((e) => e.from === routeId(from) && e.to === routeId('/login')).map((e) => e.modality)
    expect([tier('/a'), tier('/b')]).toEqual([['may'], ['may']])
  })

  it('keeps a spread guard list gating when a helper fills it, so an edge into the route stays off must', () => {
    const hm = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'x-hm', standalone: true, template: '<a routerLink="/a">a</a>' })\nexport class Hm {}`
    const table = `{ path: 'a', component: A, canActivate: [...gs] }, { path: 'h', component: Hm }`
    const routesTable = routesFile(`import { Hm } from './hm.component'\nimport type { CanActivateFn } from '@angular/router'\nconst gs: CanActivateFn[] = []\nfunction register(l: CanActivateFn[]) { l.push(g) }\nregister(gs)`, table)
    const graph = graphOf(table, { '/app/app.routes.ts': routesTable, '/app/hm.component.ts': hm })
    expect(graph.edges.filter((e) => e.from === routeId('/h') && e.to === routeId('/a')).map((e) => e.modality)).toEqual(['may'])
  })
  it("places a guard a factory builds from a callback in the callback's own file", () => {
    const g2 = `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { makeGuard } from './factory'\nexport const adminOnly = makeGuard(() => { inject(Router).navigate(['/login']); return false })`
    const factory = `export function makeGuard(fn: () => boolean) { return () => fn() }`
    const table = `{ path: 'a', component: A, canActivate: [adminOnly] }`
    const g = graphOf(table, { '/app/app.routes.ts': routesFile(`import { adminOnly } from './g2'`, table), '/app/g2.ts': g2, '/app/factory.ts': factory })
    expect(pairsTo(g, 'g2.ts')).toEqual([`${routeId('/a')}>${routeId('/login')}`])
  })
})

import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

/** A component class `cls` with selector `sel`, template, standalone imports, text before it and a body. */
const COMP = (cls: string, sel: string, tpl: string, imports = '', pre = '', body = '') =>
  `import { Component, inject, Directive, HostListener, Input } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet, ActivatedRoute } from '@angular/router'\nimport { NgIf } from '@angular/common'\n${pre}\n@Component({ selector: '${sel}', standalone: true, imports: [${imports}], template: \`${tpl}\` })\nexport class ${cls} {\n${body}\n}\n`
const LINK = (t: string) => `<a routerLink="${t}">x</a>`
const imp = (name: string, file: string) => `import { ${name} } from './${file}'\n`
/** A directive `XDirective` with selector `sel` whose host listener navigates to /t1. */
const DIR = (sel: string) =>
  `import { Directive, inject, HostListener } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '${sel}', standalone: true })\nexport class XDirective { r = inject(Router); @HostListener('click') go() { this.r.navigate(['/t1']) } }\n`
const FILL = `import { Component } from '@angular/core'\n@Component({ selector: 'f1', standalone: true, template: '' }) export class F1 {}\n@Component({ selector: 'f2', standalone: true, template: '' }) export class F2 {}\n@Component({ selector: 'f3', standalone: true, template: '' }) export class F3 {}\n`
const ROUTES = `import { Routes } from '@angular/router'\nimport { F1, F2, F3 } from './fill'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 't1', component: F1 }, { path: 't2', component: F2 }, { path: 't3', component: F3 },\n]\n`
const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { AppComponent } from './app.component'\nimport { routes } from './app.routes'\nbootstrapApplication(AppComponent, { providers: [provideRouter(routes)] })\n`
const APP = COMP('AppComponent', 'app-root', '<router-outlet></router-outlet>', 'RouterOutlet')
/** The source page `SrcComponent` with a template, standalone imports and the text before it. */
const SRC = (tpl: string, imports = '', pre = '', body = '') => ({ 'src.component.ts': COMP('SrcComponent', 'app-src', tpl, imports, pre, body) })

/** The extraction of the app (main, shell, routes /src and /t1-/t3) with `files` laid over it, in attribution or default mode. */
function extract(files: Record<string, string>, attribution = true) {
  const all: Record<string, string> = { 'main.ts': MAIN, 'app.component.ts': APP, 'app.routes.ts': ROUTES, 'fill.ts': FILL, ...files }
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(all)) p.createSourceFile(`/app/${k}`, v)
  return extractGraph(p, '/app', attribution ? { attribution: true } : {})
}

/** Every edge out of `from` as sorted [destination, modality] pairs. */
function edgesFrom(files: Record<string, string>, from = '/src', attribution = true): [string, string][] {
  return extract(files, attribution).graph.edges
    .filter((e) => e.from === routeId(from))
    .map((e) => [e.to, e.modality] as [string, string])
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
}

/** The kinds of the soundiness notes. */
const noteKinds = (files: Record<string, string>) => extract(files).soundiness.map((n) => n.kind)

describe('SCOPE-1: a component imported through a barrel counts as imported', () => {
  it('the barrel-imported candidate alone is placed, with no ambiguity note', () => {
    const files = {
      'shared/index.ts': `export { CardAComponent } from './card-a.component'\nexport { CardBComponent } from './card-b.component'\n`,
      'shared/card-a.component.ts': COMP('CardAComponent', 'app-card', LINK('/t1'), 'RouterLink'),
      'shared/card-b.component.ts': COMP('CardBComponent', 'app-card', LINK('/t2'), 'RouterLink'),
      ...SRC('<app-card/>', 'CardAComponent', imp('CardAComponent', 'shared')),
    }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'must']])
    expect(noteKinds(files)).not.toContain('ambiguous-selector')
  })
})

describe('SCOPE-2: compound selectors', () => {
  it('button[appX] on a button instantiates the directive', () => {
    expect(edgesFrom({ 'dir.ts': DIR('button[appX]'), ...SRC('<button appX>a</button>', 'XDirective', imp('XDirective', 'dir')) })).toEqual([[routeId('/t1'), 'must']])
  })
  it('button[appX] on an anchor does not (control)', () => {
    expect(edgesFrom({ 'dir.ts': DIR('button[appX]'), ...SRC('<a appX>a</a>', 'XDirective', imp('XDirective', 'dir')) })).toEqual([])
  })
})

describe('SCOPE-3: a structural attribute *appX places the directive under a condition', () => {
  it('gives may', () => {
    expect(edgesFrom({ 'dir.ts': DIR('[appX]'), ...SRC('<button *appX>a</button>', 'XDirective', imp('XDirective', 'dir')) })).toEqual([[routeId('/t1'), 'may']])
  })
})

describe('SCOPE-4: a selector name in template text is not an instantiation', () => {
  it('text "use appX here" gives no edge', () => {
    expect(edgesFrom({ 'dir.ts': DIR('[appX]'), ...SRC('<p>use appX here</p>', '', imp('XDirective', 'dir')) })).toEqual([])
  })
  it('an attribute value naming appX gives no edge', () => {
    expect(edgesFrom({ 'dir.ts': DIR('[appX]'), ...SRC('<p title="appX">t</p>', '', imp('XDirective', 'dir')) })).toEqual([])
  })
  it('the plain attribute still places it (control)', () => {
    expect(edgesFrom({ 'dir.ts': DIR('[appX]'), ...SRC('<button appX>a</button>', 'XDirective', imp('XDirective', 'dir')) })).toEqual([[routeId('/t1'), 'must']])
  })
})

describe('SCOPE-5: the bootstrapped root above the outlet holder is shell', () => {
  const files = {
    'app.component.ts': COMP('AppComponent', 'app-root', '<app-layout/>' + LINK('/t2'), 'LayoutComponent, RouterLink', imp('LayoutComponent', 'layout.component')),
    'layout.component.ts': COMP('LayoutComponent', 'app-layout', '<router-outlet/>', 'RouterOutlet'),
    ...SRC(''),
  }
  it('its link is must from every other screen, may on its own target', () => {
    expect(edgesFrom(files, '/src')).toEqual([[routeId('/t2'), 'must']])
    expect(edgesFrom(files, '/t1')).toEqual([[routeId('/t2'), 'must']])
    expect(edgesFrom(files, '/t2')).toEqual([[routeId('/t2'), 'may']])
    expect(noteKinds(files)).not.toContain('indirect-shell')
  })
})

describe('SCOPE-13: unplaced components with one class name keep separate origins', () => {
  it('two files give two unplaced-origin nodes, each with its own file', () => {
    const files = {
      'a/x.component.ts': COMP('XComponent', 'app-xa', LINK('/t1'), 'RouterLink'),
      'b/x.component.ts': COMP('XComponent', 'app-xb', LINK('/t2'), 'RouterLink'),
      ...SRC(''),
    }
    const g = extract(files).graph
    const origins = g.nodes.filter((n) => g.edges.some((e) => e.from === n.id && /x\.component/.test(e.witness?.file ?? '')))
    expect(origins.length).toBe(2)
    expect(new Set(origins.map((n) => (n as { componentPath?: string }).componentPath)).size).toBe(2)
  })
})

describe('D8: a relative target in a component nested under one routed host resolves per screen', () => {
  const mk = (name: string, sel: string, tpl: string, pre = '', extra = '') =>
    `import { Component } from '@angular/core'\nimport { RouterLink, RouterOutlet } from '@angular/router'\n${pre}\n@Component({ selector: '${sel}', standalone: true, imports: [RouterLink, RouterOutlet${extra}], template: \`${tpl}\` })\nexport class ${name} { x = 'y' }\n`
  const one = (n: string, s: string) => `import { Component } from '@angular/core'\n@Component({ selector: '${s}', standalone: true, template: '' })\nexport class ${n} {}\n`
  const build = (cardTpl: string) => ({
    'app.routes.ts': `import { Routes } from '@angular/router'\nimport { Host } from './host'\nimport { Child } from './child'\nimport { Leaf } from './leaf'\nimport { NoteDet } from './notedet'\nexport const routes: Routes = [\n  { path: 'clients/:id', component: Host, children: [{ path: 'notes', component: Child }, { path: 'notes/:nid', component: NoteDet }, { path: 'edit', component: Leaf }] },\n]\n`,
    'host.ts': mk('Host', 'p-host', '<app-card></app-card><router-outlet></router-outlet>', `import { Card } from './card'`, ', Card'),
    'card.ts': mk('Card', 'app-card', cardTpl),
    'child.ts': one('Child', 'p-child'), 'leaf.ts': one('Leaf', 'p-leaf'), 'notedet.ts': one('NoteDet', 'p-notedet'),
  })
  // G12: the base is not read (no route on the chain renders Card), so each screen's own address is the base, at may, as for a card on two hosts.
  const each = (files: Record<string, string>) => Object.fromEntries(['/clients/:id', '/clients/:id/notes', '/clients/:id/notes/:nid', '/clients/:id/edit'].map((s) => [s, edgesFrom(files, s)]))
  it('a relative literal resolves against each screen of the subtree, at may', () => {
    expect(each(build('<a routerLink="edit">e</a>'))).toEqual({
      '/clients/:id': [[routeId('/clients/:id/edit'), 'may']],
      '/clients/:id/notes': [[routeId('/clients/:id/notes/:nid'), 'may']],
      '/clients/:id/notes/:nid': [],
      '/clients/:id/edit': [],
    })
  })
  it('a relative prefix and a relative command array do the same', () => {
    for (const tpl of [`<a [routerLink]="'notes/' + x">e</a>`, `<a [routerLink]="['notes', x]">e</a>`]) {
      expect(each(build(tpl))).toEqual({
        '/clients/:id': [[routeId('/clients/:id/notes/:nid'), 'may']],
        '/clients/:id/notes': [],
        '/clients/:id/notes/:nid': [],
        '/clients/:id/edit': [],
      })
    }
  })
})

describe('L5: a bare name in [routerLink] is read from the template\'s own component', () => {
  it('a module constant of the same name is not the template\'s value', () => {
    const files = { ...SRC('<a [routerLink]="seg">x</a>', 'RouterLink', `const seg = '/t1'\nexport const _s = seg\n`, `seg = '/t2'`) }
    expect(edgesFrom(files)).toEqual([[routeId('/t2'), 'may']])
  })
  it('a field of another class with that name is not read', () => {
    const files = { ...SRC('<a [routerLink]="seg">x</a>', 'RouterLink', `export class Other { seg = '/t1' }\n`, `seg = '/t2'`) }
    expect(edgesFrom(files)).toEqual([[routeId('/t2'), 'may']])
  })
  it('an @Input is written by the parent, so the target is dynamic', () => {
    const files = { ...SRC('<a [routerLink]="seg">x</a>', 'RouterLink', '', `@Input() seg = '/t1'`) }
    expect(edgesFrom(files).map((e) => e[1])).not.toContain('must')
  })
  it('a field written by a method is dynamic', () => {
    const files = { ...SRC('<a [routerLink]="seg">x</a><button (click)="set()">s</button>', 'RouterLink', '', `seg = '/t1'\nset() { this.seg = '/t3' }`) }
    expect(edgesFrom(files).map((e) => e[1])).not.toContain('must')
  })
  it('an own readonly field nothing writes is constant and gives must (control)', () => {
    const files = { ...SRC('<a [routerLink]="seg">x</a>', 'RouterLink', '', `readonly seg = '/t1'`) }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'must']])
  })
})

describe('SCOPE-5 review: a bootstrapped root outside the project is not this app\'s shell', () => {
  it('another app\'s root that reaches a shared shell component stays an unplaced origin', () => {
    const files: Record<string, string> = {
      '/app/web/main.ts': MAIN,
      '/app/web/app.component.ts': COMP('AppComponent', 'app-root', '<app-shared></app-shared><router-outlet></router-outlet>', 'RouterOutlet, SharedComponent', `import { SharedComponent } from '../shared/shared'\n`),
      '/app/web/app.routes.ts': ROUTES,
      '/app/web/fill.ts': FILL,
      '/app/web/src.component.ts': COMP('SrcComponent', 'app-src', ''),
      '/app/shared/shared.ts': COMP('SharedComponent', 'app-shared', ''),
      '/app/browser/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { BrowserRoot } from './root'\nbootstrapApplication(BrowserRoot)\n`,
      '/app/browser/root.ts': COMP('BrowserRoot', 'b-root', '<app-shared></app-shared><router-outlet></router-outlet><a routerLink="/t2">x</a>', 'RouterOutlet, RouterLink, SharedComponent', `import { SharedComponent } from '../shared/shared'\n`),
    }
    const p = new Project({ useInMemoryFileSystem: true })
    for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
    const g = extractGraph(p, '/app/web', { attribution: true }).graph
    const fromBrowser = g.edges.filter((e) => /browser\/root\.ts/.test(e.witness?.file ?? ''))
    expect(fromBrowser.length).toBeGreaterThan(0)
    expect(fromBrowser.every((e) => e.from.startsWith('o_'))).toBe(true)
  })
})

describe('B4b review: template markup that is not a tag, inexact selectors, per-directive firmness', () => {
  const D = imp('XDirective', 'dir')
  const T1 = [[routeId('/t1'), 'may']]
  it('a < inside an @if header or an interpolation opens no tag (template parser)', () => {
    expect(edgesFrom({ 'dir.ts': DIR('[appX]'), ...SRC('@if (a<b) { <button appX>a</button> }', 'XDirective', D) })).toEqual(T1)
    expect(edgesFrom({ 'dir.ts': DIR('[appX]'), ...SRC('{{n<max}} @if (ok) { <button appX>a</button> }', 'XDirective', D) })).toEqual(T1)
    expect(edgesFrom({ 'dir.ts': DIR('button[appX]'), ...SRC('<span>{{a<b}} <button appX>a</button></span>', 'XDirective', D) })).toEqual(T1)
  })
  it('a selector with :not() or an attribute value places the directive at most at may', () => {
    const cases: [string, string][] = [['[appX]:not(button)', '<button appX>a</button>'], ['input[type=checkbox][appX]', '<input type="text" appX>'], ['[appX=go]', '<button appX="stay">a</button>']]
    for (const [sel, tpl] of cases)
      expect(edgesFrom({ 'dir.ts': DIR(sel), ...SRC(tpl, 'XDirective', D) }).map((e) => e[1])).not.toContain('must')
  })
  it('firmness is per directive: a firm button[appNav] does not make a conditional a[appNav] firm', () => {
    const dir = (sel: string, cls: string, t: string) => `import { Directive, inject, HostListener } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '${sel}', standalone: true })\nexport class ${cls} { r = inject(Router); @HostListener('click') go() { this.r.navigate(['${t}']) } }\n`
    const files = { 'dir.ts': dir('button[appNav]', 'BDirective', '/t1'), 'dir2.ts': dir('a[appNav]', 'ADirective', '/t2'),
      ...SRC('<button appNav>b</button> @if (show) { <a appNav>a</a> }', 'BDirective, ADirective', imp('BDirective', 'dir') + imp('ADirective', 'dir2'), 'show = true') }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'must'], [routeId('/t2'), 'may']])
  })
  it('a barrel import used only in code does not narrow the selector away from the template\'s module import', () => {
    const files = {
      'shared/index.ts': `export { CardAComponent } from './card-a.component'\n`,
      'shared/card-a.component.ts': COMP('CardAComponent', 'app-card', LINK('/t1'), 'RouterLink'),
      'cards/card-b.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'app-card', template: '<a routerLink="/t2">x</a>' })\nexport class CardBComponent {}\n`,
      'cards/cards.module.ts': `import { NgModule } from '@angular/core'\nimport { RouterLink } from '@angular/router'\nimport { CardBComponent } from './card-b.component'\n@NgModule({ declarations: [CardBComponent], imports: [RouterLink], exports: [CardBComponent] })\nexport class CardsModule {}\n`,
      ...SRC('<app-card/>', 'CardsModule', imp('CardAComponent', 'shared') + imp('CardsModule', 'cards/cards.module'), 'open() { return CardAComponent }'),
    }
    expect(edgesFrom(files)).toEqual([[routeId('/t2'), 'must']])
  })
})

describe('D8 review: a shell component\'s relative link resolves against the root route (G21)', () => {
  it('routerLink="t1" in a header next to the outlet reaches /t1 as routerLink="/t1" does', () => {
    const files = (link: string) => ({
      'app.component.ts': COMP('AppComponent', 'app-root', '<app-header/><router-outlet/>', 'RouterOutlet, HeaderComponent', imp('HeaderComponent', 'header.component')),
      'header.component.ts': COMP('HeaderComponent', 'app-header', LINK(link), 'RouterLink'),
      ...SRC(''),
    })
    const toT1 = (link: string) => extract(files(link)).graph.edges.filter((e) => e.to === routeId('/t1')).map((e) => [e.from, e.modality]).sort()
    expect(toT1('t1').length).toBeGreaterThan(0)
    expect(toT1('t1')).toEqual(toT1('/t1'))
  })
})

describe('B5: a shell rendered under a condition of the root is no firm shell (s5_alt_layouts)', () => {
  const layouts = (rootTpl: string) => ({
    'ml.component.ts': COMP('MobileLayoutComponent', 'app-ml', '<app-mnav/><router-outlet/>', 'RouterOutlet, MNavComponent', imp('MNavComponent', 'mnav.component')),
    'mnav.component.ts': COMP('MNavComponent', 'app-mnav', LINK('/t1'), 'RouterLink'),
    'dl.component.ts': COMP('DesktopLayoutComponent', 'app-dl', '<router-outlet/>', 'RouterOutlet'),
    'app.component.ts': COMP('AppComponent', 'app-root', rootTpl, 'MobileLayoutComponent, DesktopLayoutComponent', imp('MobileLayoutComponent', 'ml.component') + imp('DesktopLayoutComponent', 'dl.component'), '  mobile = true'),
    ...SRC('<p>x</p>'),
  })
  const toT1 = (files: Record<string, string>, attribution: boolean) => extract(files, attribution).graph.edges.filter((e) => e.to === routeId('/t1')).map((e) => e.modality)

  it('holds the link of a layout under @if at may', () => {
    for (const attribution of [true, false]) expect(toT1(layouts('@if (mobile) { <app-ml/> } @else { <app-dl/> }'), attribution)).not.toContain('must')
  })

  it('keeps the link of a layout the root renders firmly', () => {
    expect(toT1(layouts('<app-ml/>'), true)).toContain('must')
  })
})

describe('B5: a join over an ambiguous element selector is may (A2)', () => {
  const cards = (imports = '', pre = '') => ({
    'a/card.component.ts': COMP('CardAComponent', 'app-card', LINK('/t1'), 'RouterLink'),
    'b/card.component.ts': COMP('CardBComponent', 'app-card', LINK('/t2'), 'RouterLink'),
    ...SRC('<app-card></app-card>', imports, pre),
  })

  it('gives each candidate may when none is imported directly', () => {
    expect(edgesFrom(cards('...SHARED', 'declare const SHARED: unknown[]'))).toEqual([[routeId('/t1'), 'may'], [routeId('/t2'), 'may']])
  })

  it('keeps the candidate the component imports', () => {
    expect(edgesFrom(cards('CardAComponent', `import { CardAComponent } from './a/card.component'`))).toEqual([[routeId('/t1'), 'must']])
  })

  /** Both candidates are surely in scope, through a shared list the component spreads, yet neither is named by the component's own file. */
  it('gives each candidate may when both are surely in scope through a shared list and none is imported directly', () => {
    const shared = `import { CardAComponent } from './a/card.component'\nimport { CardBComponent } from './b/card.component'\nexport const SHARED = [CardAComponent, CardBComponent]\n`
    expect(edgesFrom({ ...cards('...SHARED', `import { SHARED } from './shared'`), 'shared.ts': shared })).toEqual([[routeId('/t1'), 'may'], [routeId('/t2'), 'may']])
  })
})

describe('B5: a join over attribute directives none of which is imported is may (A2)', () => {
  const dir = (cls: string, to: string) => `import { Directive, inject, HostListener } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[appNav]', standalone: true })\nexport class ${cls} { r = inject(Router); @HostListener('click') go() { this.r.navigate(['${to}']) } }\n`

  it('gives each candidate may when none is imported directly', () => {
    const files = { 'a/nav.directive.ts': dir('ADirective', '/t1'), 'b/nav.directive.ts': dir('BDirective', '/t2'), ...SRC('<button appNav>x</button>', '...SHARED', 'declare const SHARED: unknown[]') }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'may'], [routeId('/t2'), 'may']])
  })

  it('keeps every candidate the component imports, since all of them apply', () => {
    const files = { 'a/nav.directive.ts': dir('ADirective', '/t1'), 'b/nav.directive.ts': dir('BDirective', '/t2'), ...SRC('<button appNav>x</button>', 'ADirective', `import { ADirective } from './a/nav.directive'`) }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'must']])
  })
})

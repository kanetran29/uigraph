import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Project } from 'ts-morph'
import { buildProject, extractGraph } from './extract'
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

const PAGE = `import { Component } from '@angular/core'\n@Component({ selector: 'x-p', standalone: true, template: '<p>x</p>' })\nexport class P {}`

/** The routes of a small application: /src, /about and /login, plus `extra` rows. */
const routes = (extra = '', head = '') =>
  `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\n${head}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'about', component: P },\n  { path: 'login', component: P },\n${extra}]\n`

/** The source component: a template, a body, text before the class, and a heritage clause. */
const src = (body: string, tpl = '<p>x</p>', pre = '', heritage = '') =>
  `import { Component, inject } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n${pre}\n@Component({ selector: 'x-src', standalone: true, ${tpl.includes('routerLink') ? 'imports: [RouterLink], ' : ''}template: \`${tpl}\` })\nexport class SrcComponent ${heritage}{\n  private router = inject(Router)\n${body}\n}`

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
const NAV = (to: string) => `this.router.navigate(['/${to}'])`

describe('B6: close variants of the B5 leaks (B5 review, non-blocking items)', () => {
  const card = (tpl: string) => `import { Component } from '@angular/core'\n@Component({ selector: 'x-card', standalone: true, template: \`${tpl}\` })\nexport class Card {}`

  it('demotes content that a conditional selecting slot may take, though a default slot exists', () => {
    const f = app(src(GO + '\n  open = false', `<x-card>${BTN}</x-card>`, `import { Card } from './card.component'`), { '/app/card.component.ts': card('@if (open) { <ng-content select="button"></ng-content> } <ng-content></ng-content>') })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('standalone: true,', 'standalone: true, imports: [Card],')
    expect(edgesFrom(f)).toEqual([[ABOUT, 'may']])
  })

  // Finding E: an attribute selector selects the host element too.
  it('demotes content given to a component an attribute selector picks, which has no slot (finding E)', () => {
    const panel = `import { Component } from '@angular/core'\n@Component({ selector: '[panel]', standalone: true, template: 'Panel' })\nexport class Panel {}`
    const f = app(src('', '<section panel><a routerLink="/go">Go</a></section>', `import { Panel } from './panel.component'`), { '/app/panel.component.ts': panel, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`) })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('imports: [RouterLink], ', '').replace('standalone: true,', 'standalone: true, imports: [RouterLink, Panel],')
    expect(edgesFrom(f)).toEqual([[routeId('/go'), 'may']])
  })

  /** Content `tpl` of the source component, which imports a slotless component of selector `selector`; the one edge to /go and its tier. */
  const projected = (selector: string, tpl: string) => {
    const panel = `import { Component } from '@angular/core'\n@Component({ selector: '${selector}', standalone: true, template: 'Panel' })\nexport class Panel {}`
    const f = app(src('  x = 1', tpl, `import { Panel } from './panel.component'`), { '/app/panel.component.ts': panel, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`) })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('imports: [RouterLink], ', '').replace('standalone: true,', 'standalone: true, imports: [RouterLink, Panel],')
    return edgesFrom(f)
  }
  const LINK = '<a routerLink="/go">Go</a>'
  const hosts: [string, string, string][] = [
    ['a compound attribute selector', 'section[panel][expanded]', `<section panel expanded>${LINK}</section>`],
    ['an attribute value selector', '[kind=card]', `<div kind="card">${LINK}</div>`],
    ['a class selector', '.panel', `<div class="a panel">${LINK}</div>`],
    ['an id selector', '#main', `<div id="main">${LINK}</div>`],
    ['a property binding', '[panel]', `<section [panel]="x">${LINK}</section>`],
    ['a selector list with a :not part', 'div:not(.plain), x-panel', `<div class="card">${LINK}</div>`],
  ]
  for (const [name, selector, tpl] of hosts) {
    it(`demotes content of an element ${name} selects as a slotless component (a rendering condition)`, () => {
      expect(projected(selector, tpl)).toEqual([[routeId('/go'), 'may']])
    })
  }
  const plain: [string, string, string][] = [
    ['an attribute word inside another attribute value', '[panel]', `<section title="x panel y">${LINK}</section>`],
    ['a compound selector missing one attribute', 'section[panel][expanded]', `<section panel>${LINK}</section>`],
    ['an attribute value selector with another value', '[kind=card]', `<div kind="row">${LINK}</div>`],
    ['an attribute binding', '[panel]', `<section [attr.panel]="x">${LINK}</section>`],
    ['an attribute binding, even under a selector that names it', '[attr.panel]', `<section [attr.panel]="x">${LINK}</section>`],
    ['an excluded :not part', 'div:not(.plain)', `<div class="plain">${LINK}</div>`],
    ['a class selector the element lacks', '.panel', `<div class="row">${LINK}</div>`],
    ['an empty selector, which Angular matches to no element', '', `<div>${LINK}</div>`],
  ]
  for (const [name, selector, tpl] of plain) {
    it(`keeps content when the slotless component's selector does not select the element: ${name}`, () => {
      expect(projected(selector, tpl)).toEqual([[routeId('/go'), 'must']])
    })
  }

  /** The source template `tpl` with the slotless `[panel]` component in the project, the source component's `imports` set to `imports`, and `extra` files. */
  const scoped = (imports: string, tpl: string, pre = '', extra: Record<string, string> = {}) => {
    const panel = `import { Component } from '@angular/core'\n@Component({ selector: '[panel]', standalone: true, template: 'Panel' })\nexport class Panel {}`
    const f = app(src('  x = 1', tpl, `import { Panel } from './panel.component'\n${pre}`), { '/app/panel.component.ts': panel, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`), ...extra })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('imports: [RouterLink], ', '').replace('standalone: true,', `standalone: true, imports: ${imports.startsWith('[') ? `[RouterLink, ${imports.slice(1)}` : imports},`)
    return edgesFrom(f)
  }
  it('keeps content of an element whose slotless component a standalone template does not import', () => {
    expect(scoped('[]', `<section panel>${LINK}</section>`)).toEqual([[routeId('/go'), 'must']])
  })
  it('demotes content when the standalone template imports a module that exports the slotless component', () => {
    const mod = `import { NgModule } from '@angular/core'\nimport { Panel } from './panel.component'\n@NgModule({ imports: [Panel], exports: [Panel] })\nexport class PanelModule {}`
    expect(scoped('[PanelModule]', `<section panel>${LINK}</section>`, `import { PanelModule } from './panel.module'`, { '/app/panel.module.ts': mod })).toEqual([[routeId('/go'), 'may']])
  })
  it('demotes content when the standalone template imports a list the reader cannot read', () => {
    expect(scoped('SHARED', `<section panel>${LINK}</section>`, 'declare const SHARED: unknown[]')).toEqual([[routeId('/go'), 'may']])
  })
  it('demotes content when the imported module is declared through a namespace import of @angular/core', () => {
    const mod = `import * as ng from '@angular/core'\nimport { Panel } from './panel.component'\n@ng.NgModule({ imports: [Panel], exports: [Panel] })\nexport class PanelModule {}`
    expect(scoped('[PanelModule]', `<section panel>${LINK}</section>`, `import { PanelModule } from './panel.module'`, { '/app/panel.module.ts': mod })).toEqual([[routeId('/go'), 'may']])
  })
  const evaluated: [string, string, string][] = [
    ['a later computed key of constant value', '[], [KEY]: [Panel]', `const KEY = 'imports'`],
    ['a later spread of an object literal', '[], ...{ imports: [Panel] }', ''],
    ['a later spread the reader cannot read', '[], ...MORE', 'declare const MORE: object'],
  ]
  for (const [name, imports, pre] of evaluated) {
    it(`reads the standalone template's imports in evaluation order: ${name}`, () => {
      expect(scoped(imports, `<section panel>${LINK}</section>`, pre)).toEqual([[routeId('/go'), 'may']])
    })
  }
  it("reads an imported module's exports in evaluation order", () => {
    const mod = `import { NgModule } from '@angular/core'\nimport { Panel } from './panel.component'\n@NgModule({ imports: [Panel], exports: [], ...{ exports: [Panel] } })\nexport class PanelModule {}`
    expect(scoped('[PanelModule]', `<section panel>${LINK}</section>`, `import { PanelModule } from './panel.module'`, { '/app/panel.module.ts': mod })).toEqual([[routeId('/go'), 'may']])
  })
  it('takes a standalone flag the reader cannot read for a module-declared template', () => {
    const g = app(src('  x = 1', `<section panel>${LINK}</section>`, `import { Panel } from './panel.component'\ndeclare const FLAG: boolean`), {
      '/app/panel.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: '[panel]', standalone: true, template: 'Panel' })\nexport class Panel {}`,
      '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`),
    })
    g['/app/src.component.ts'] = g['/app/src.component.ts'].replace('standalone: true,', 'standalone: FLAG, imports: [],')
    expect(edgesFrom(g)).toEqual([[routeId('/go'), 'may']])
  })

  /** Every edge out of /src of the application `files` with a package.json naming @angular/core `version`, or none when `version` is null. */
  const withAngular = (files: Record<string, string>, version: string | null) => {
    const p = inMemory(files)
    if (version !== null) p.getFileSystem().writeFileSync('/package.json', JSON.stringify({ dependencies: { '@angular/core': version } }))
    return extractGraph(p, '/app').graph.edges.filter((e) => e.from === routeId('/src')).map((e) => [e.to, e.modality])
  }
  /** The slotless `[panel]` application, its source component's `standalone` flag replaced by `flag` (nothing when empty) and its imports empty. */
  const flagged = (flag: string) => {
    const f = app(src('  x = 1', `<section panel>${LINK}</section>`, `import { Panel } from './panel.component'`), {
      '/app/panel.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: '[panel]', standalone: true, template: 'Panel' })\nexport class Panel {}`,
      '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`),
    })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('imports: [RouterLink], ', '').replace('standalone: true,', `${flag} imports: [RouterLink],`)
    return f
  }
  const defaults: [string, string, string | null, string][] = [
    ['no flag under Angular 19, where components are standalone by default', '', '^19.0.0', 'must'],
    ['no flag under Angular 20 pinned exactly', '', '20.3.24', 'must'],
    ['no flag under Angular 18', '', '~18.2.0', 'may'],
    ['no flag and no package.json naming @angular/core', '', null, 'may'],
    ['standalone: false under Angular 19', 'standalone: false,', '^19.0.0', 'may'],
  ]
  for (const [name, flag, version, modality] of defaults) {
    it(`reads whether the template is standalone from the flag and Angular's default: ${name}`, () => {
      expect(withAngular(flagged(flag), version)).toEqual([[routeId('/go'), modality]])
    })
  }

  /** The source template renders `<x-child>` with `imports` and custom-element schemas; the child navigates to /go on init. */
  const nested = (imports: string) => {
    const child = `import { Component, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n@Component({ selector: 'x-child', standalone: true, template: '<p>c</p>' })\nexport class Child implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`
    const f = app(src('  x = 1', '<x-child></x-child>', `import { Child } from './child.component'\nimport { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core'`), { '/app/child.component.ts': child, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`) })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('standalone: true,', `standalone: true, imports: ${imports}, schemas: [CUSTOM_ELEMENTS_SCHEMA],`)
    const { graph } = extractGraph(inMemory(f), '/app', { attribution: true })
    return graph.edges.filter((e) => e.from === routeId('/src') && e.to === routeId('/go')).map((e) => e.modality)
  }
  it('places a component in a template that imports it', () => {
    expect(nested('[Child]')).toEqual(['must'])
  })
  it('does not place a component in a standalone template that does not import it, which Angular never instantiates there', () => {
    expect(nested('[]')).toEqual([])
  })
  it('does not place an attribute-selected component in a standalone template that does not import it', () => {
    const kid = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: '[x-kid]', standalone: true, template: '<a routerLink="/go">k</a>' })\nexport class Kid {}`
    const f = app(src('  x = 1', '<div x-kid></div>'), { '/app/kid.component.ts': kid, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`) })
    const placed = (imports: string, pre: string) => {
      const g = { ...f, '/app/src.component.ts': f['/app/src.component.ts'].replace('imports: [RouterLink], ', '').replace('standalone: true,', `standalone: true, imports: [RouterLink${imports === '[]' ? '' : `, ${imports.slice(1, -1)}`}],`).replace('import { Router,', `${pre}import { Router,`) }
      return extractGraph(inMemory(g), '/app', { attribution: true }).graph.edges.filter((e) => e.from === routeId('/src') && e.to === routeId('/go')).map((e) => e.modality)
    }
    expect(placed('[Kid]', `import { Kid } from './kid.component'\n`)).toEqual(['must'])
    expect(placed('[]', '')).toEqual([])
  })
  it('demotes content when the AOT compiler keeps an import a later spread clears for JIT evaluation', () => {
    expect(scoped('[Panel], ...({ imports: [] } as { imports?: [] })', `<section panel>${LINK}</section>`)).toEqual([[routeId('/go'), 'may']])
  })
  const versions: [string, string, string][] = [
    ['a range that also admits Angular 18', '>=19 || ^18', 'may'],
    ['a range bounded only from above', '<20', 'may'],
    ['a file specifier, whatever its name says', 'file:./angular-19.tgz', 'may'],
    ['a tag', 'next', 'may'],
    ['a range whose lowest version is 19, which is not a shown form', '>=19 <21', 'may'],
    ['an npm alias of version 20, which is not a shown form', 'npm:@angular/core@20.1.0', 'may'],
    ['an exact version 20, which is a shown form', '20.1.0', 'must'],
  ]
  for (const [name, version, modality] of versions) {
    it(`takes Angular's standalone default only when every version the manifest admits is 19 or later: ${name}`, () => {
      expect(withAngular(flagged(''), version)).toEqual([[routeId('/go'), modality]])
    })
  }
  it('takes the oldest Angular any package.json on the way up installs', () => {
    const p = inMemory(flagged(''))
    p.getFileSystem().writeFileSync('/app/package.json', JSON.stringify({ dependencies: { '@angular/core': '^19.0.0' } }))
    p.getFileSystem().writeFileSync('/package.json', JSON.stringify({ dependencies: { '@angular/core': '18.2.0' } }))
    expect(extractGraph(p, '/app').graph.edges.filter((e) => e.from === routeId('/src')).map((e) => [e.to, e.modality])).toEqual([[routeId('/go'), 'may']])
  })

  /** /src renders `tpl` with `meta` in its decorator; `files` add the classes it may place; edges /src -> /go with attribution. */
  const placing = (tpl: string, meta: string, pre: string, files: Record<string, string>, version: string | null = null) => {
    const f = app(src('  x = 1', tpl, pre), { '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`), ...files })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('standalone: true,', meta)
    const p = inMemory(f)
    if (version !== null) p.getFileSystem().writeFileSync('/package.json', JSON.stringify({ dependencies: { '@angular/core': version } }))
    return extractGraph(p, '/app', { attribution: true }).graph.edges.filter((e) => e.from === routeId('/src') && e.to === routeId('/go')).map((e) => e.modality)
  }
  const onInit = (kind: 'Component' | 'Directive', cls: string, selector: string, extra = '') =>
    `import { ${kind}, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n${extra}@${kind}({ selector: '${selector}', standalone: true${kind === 'Component' ? ", template: '<p>c</p>'" : ''} })\nexport class ${cls} implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`
  it('places the host directives of a class it places, with its firmness', () => {
    const outer = `import { Directive } from '@angular/core'\nimport { Nav } from './nav.directive'\n@Directive({ selector: '[outer]', standalone: true, hostDirectives: [Nav] })\nexport class Outer {}`
    expect(placing('<div outer></div>', 'standalone: true, imports: [Outer],', `import { Outer } from './outer.directive'`, { '/app/outer.directive.ts': outer, '/app/nav.directive.ts': onInit('Directive', 'Nav', '[nav]') })).toEqual(['must'])
  })
  it('holds at may an attribute-selected class the template may or may not import', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]')
    expect(placing('<div x-kid></div>', 'standalone: true, imports: [...SHARED],', 'declare const SHARED: unknown[]', { '/app/kid.component.ts': kid })).toEqual(['may'])
  })
  it('holds at may an element-selected class when a schema may let the element stand unmatched', () => {
    const child = onInit('Component', 'Child', 'x-child')
    expect(placing('<x-child></x-child>', 'schemas: [CUSTOM_ELEMENTS_SCHEMA], imports: [],', `import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core'`, { '/app/child.component.ts': child })).toEqual(['may'])
  })
  it('reads forwardRef in a standalone template\'s imports, at may: a call is not a shown list element (G20)', () => {
    const child = onInit('Component', 'Child', 'x-child')
    expect(placing('<x-child></x-child>', 'standalone: true, imports: [forwardRef(() => Child)],', `import { forwardRef } from '@angular/core'\nimport { Child } from './child.component'`, { '/app/child.component.ts': child })).toEqual(['may'])
  })
  it('keeps an attribute-selected class firm when the NgModule declaring the template declares it', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]').replace('standalone: true', 'standalone: false')
    const mod = `import { NgModule } from '@angular/core'\nimport { SrcComponent } from './src.component'\nimport { Kid } from './kid.component'\n@NgModule({ declarations: [SrcComponent, Kid] })\nexport class M {}`
    expect(placing('<div x-kid></div>', 'standalone: false,', '', { '/app/kid.component.ts': kid, '/app/m.module.ts': mod }, '18.2.0')).toEqual(['must'])
  })
  it('holds at may an attribute-selected class the declaring NgModule does not show in scope', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]')
    const mod = `import { NgModule } from '@angular/core'\nimport { SrcComponent } from './src.component'\n@NgModule({ declarations: [SrcComponent], imports: [SHARED] })\nexport class M {}\ndeclare const SHARED: unknown[]`
    expect(placing('<div x-kid></div>', 'standalone: false,', '', { '/app/kid.component.ts': kid, '/app/m.module.ts': mod }, '18.2.0')).toEqual(['may'])
  })
  it('holds at may an attribute-selected class in a module-declared template no NgModule is shown to declare', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]')
    expect(placing('<div x-kid></div>', 'standalone: false,', '', { '/app/kid.component.ts': kid }, '18.2.0')).toEqual(['may'])
  })
  it('holds at may an attribute-selected class when an NgModule the reader cannot list may also declare the template', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]').replace('standalone: true', 'standalone: false')
    const mod = `import { NgModule } from '@angular/core'\nimport { SrcComponent } from './src.component'\nimport { Kid } from './kid.component'\n@NgModule({ declarations: [SrcComponent, Kid] })\nexport class M {}`
    const other = `import { NgModule } from '@angular/core'\ndeclare const SHARED: unknown[]\n@NgModule({ declarations: SHARED })\nexport class N {}`
    expect(placing('<div x-kid></div>', 'standalone: false,', '', { '/app/kid.component.ts': kid, '/app/m.module.ts': mod, '/app/n.module.ts': other }, '18.2.0')).toEqual(['may'])
  })
  it('places the host directives of an element-selected component', () => {
    const outer = `import { Component } from '@angular/core'\nimport { Nav } from './nav.directive'\n@Component({ selector: 'x-outer', standalone: true, hostDirectives: [Nav], template: '<p>o</p>' })\nexport class Outer {}`
    expect(placing('<x-outer></x-outer>', 'standalone: true, imports: [Outer],', `import { Outer } from './outer.component'`, { '/app/outer.component.ts': outer, '/app/nav.directive.ts': onInit('Directive', 'Nav', '[nav]') })).toEqual(['must'])
  })
  it('holds at may a host directive one reading of the metadata omits', () => {
    const outer = `import { Directive } from '@angular/core'\nimport { Nav } from './nav.directive'\n@Directive({ selector: '[outer]', standalone: true, hostDirectives: [Nav], ...{ hostDirectives: [] } })\nexport class Outer {}`
    expect(placing('<div outer></div>', 'standalone: true, imports: [Outer],', `import { Outer } from './outer.directive'`, { '/app/outer.directive.ts': outer, '/app/nav.directive.ts': onInit('Directive', 'Nav', '[nav]') })).toEqual(['may'])
  })
  it('holds at may an element-selected class the template may or may not import, whatever compiles', () => {
    const child = onInit('Component', 'Child', 'x-child')
    expect(placing('<x-child></x-child>', 'standalone: true, imports: [...SHARED],', 'declare const SHARED: unknown[]', { '/app/child.component.ts': child })).toEqual(['may'])
  })
  it('reads a metadata key spelled with a unicode escape by its name', () => {
    expect(scoped('[], \\u0069mports: [Panel]', `<section panel>${LINK}</section>`)).toEqual([[routeId('/go'), 'may']])
  })
  it('reads quoted metadata keys in every reading', () => {
    const f = flagged('')
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace(' imports: [RouterLink],', " 'standalone': true, 'imports': [RouterLink],")
    expect(withAngular(f, null)).toEqual([[routeId('/go'), 'must']])
  })
  it('holds at may a host directive a later spread in its entry replaces', () => {
    const outer = `import { Directive } from '@angular/core'\nimport { Nav } from './nav.directive'\nimport { Other } from './other.directive'\n@Directive({ selector: '[outer]', standalone: true, hostDirectives: [{ directive: Nav, ...({ directive: Other } as { directive?: typeof Other }) }] })\nexport class Outer {}`
    const other = `import { Directive } from '@angular/core'\n@Directive({ selector: '[other]', standalone: true })\nexport class Other {}`
    expect(placing('<div outer></div>', 'standalone: true, imports: [Outer],', `import { Outer } from './outer.directive'`, { '/app/outer.directive.ts': outer, '/app/other.directive.ts': other, '/app/nav.directive.ts': onInit('Directive', 'Nav', '[nav]') })).toEqual(['may'])
  })
  const hostForms: [string, string, string, string][] = [
    ['a const array of entries', "hostDirectives: H", "const H = [{ directive: Nav }]\n", 'must'],
    ['a const array of entries with inputs, held at may: an entry with more than `directive` is not a shown form (G20 round 3)', "hostDirectives: H", "const H = [{ directive: Nav, inputs: [] }]\n", 'may'],
    ['metadata wrapped in as, held at may: a wrapper is not a shown form (G20)', "hostDirectives: [Nav] } as Directive)", '', 'may'],
  ]
  for (const [name, meta, pre, modality] of hostForms) {
    it(`places host directives given through ${name}`, () => {
      const deco = meta.endsWith('as Directive)') ? `@Directive({ selector: '[outer]', standalone: true, ${meta}` : `@Directive({ selector: '[outer]', standalone: true, ${meta} })`
      const outer = `import { Directive } from '@angular/core'\nimport { Nav } from './nav.directive'\n${pre}${deco}\nexport class Outer {}`
      expect(placing('<div outer></div>', 'standalone: true, imports: [Outer],', `import { Outer } from './outer.directive'`, { '/app/outer.directive.ts': outer, '/app/nav.directive.ts': onInit('Directive', 'Nav', '[nav]') })).toEqual([modality])
    })
  }
  it('places the host directives of a routed component on its screen', () => {
    expect(placing('<p>s</p>', 'standalone: true, hostDirectives: [Nav],', `import { Nav } from './nav.directive'`, { '/app/nav.directive.ts': onInit('Directive', 'Nav', '[nav]') })).toEqual(['must'])
  })
  it('reads an NgModule declaring the template through a nested array and forwardRef, at may: neither is a shown form (G20)', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]').replace('standalone: true', 'standalone: false')
    const mod = `import { NgModule, forwardRef } from '@angular/core'\nimport { SrcComponent } from './src.component'\nimport { Kid } from './kid.component'\n@NgModule({ declarations: [[forwardRef(() => SrcComponent), Kid]] })\nexport class M {}`
    expect(placing('<div x-kid></div>', 'standalone: false,', '', { '/app/kid.component.ts': kid, '/app/m.module.ts': mod }, '18.2.0')).toEqual(['may'])
  })
  const prereleases: [string, string][] = [['19.0.0-next.9', 'may'], ['20.0.0-rc.1', 'may']]
  for (const [version, modality] of prereleases) {
    it(`holds a prerelease at may, which is not a shown version: ${version}`, () => {
      expect(withAngular(flagged(''), version)).toEqual([[routeId('/go'), modality]])
    })
  }
  it('holds at may a placement through an imports array the program changes after its declaration', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]')
    expect(placing('<div x-kid></div>', 'standalone: true, imports: I,', `import { Kid } from './kid.component'\nconst I: unknown[] = [Kid]\nI.pop()`, { '/app/kid.component.ts': kid })).toEqual(['may'])
  })
  it('demotes content of a slotless component whose metadata is wrapped in as', () => {
    const f = app(src('  x = 1', `<section panel>${LINK}</section>`, `import { Panel } from './panel.component'`), {
      '/app/panel.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: '[panel]', standalone: true, template: 'Panel' } as Component)\nexport class Panel {}`,
      '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`),
    })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('standalone: true,', 'standalone: true, imports: [Panel],')
    expect(edgesFrom(f)).toEqual([[routeId('/go'), 'may']])
  })
  it('takes an NgModule without metadata for one that declares nothing', () => {
    const kid = onInit('Component', 'Kid', '[x-kid]').replace('standalone: true', 'standalone: false')
    const mod = `import { NgModule } from '@angular/core'\nimport { SrcComponent } from './src.component'\nimport { Kid } from './kid.component'\n@NgModule({ declarations: [SrcComponent, Kid] })\nexport class M {}\n@NgModule()\nexport class Empty {}`
    expect(placing('<div x-kid></div>', 'standalone: false,', '', { '/app/kid.component.ts': kid, '/app/m.module.ts': mod }, '18.2.0')).toEqual(['must'])
  })
  it('reads the installed Angular, not a peer range a library accepts', () => {
    const p = inMemory(flagged(''))
    p.getFileSystem().writeFileSync('/app/package.json', JSON.stringify({ peerDependencies: { '@angular/core': '^19.0.0' } }))
    p.getFileSystem().writeFileSync('/package.json', JSON.stringify({ dependencies: { '@angular/core': '18.2.0' } }))
    expect(extractGraph(p, '/app').graph.edges.filter((e) => e.from === routeId('/src')).map((e) => [e.to, e.modality])).toEqual([[routeId('/go'), 'may']])
  })

  it('demotes content of any element when the selector of a slotless component cannot be read', () => {
    const panel = `import { Component } from '@angular/core'\ndeclare const SEL: string\n@Component({ selector: SEL, standalone: true, template: 'Panel' })\nexport class Panel {}`
    const f = app(src('  x = 1', `<div>${LINK}</div>`, `import { Panel } from './panel.component'`), { '/app/panel.component.ts': panel, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`) })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('standalone: true,', 'standalone: true, imports: [Panel],')
    expect(edgesFrom(f)).toEqual([[routeId('/go'), 'may']])
  })

  it('keeps content of a component whose every slot is unconditional', () => {
    const f = app(src(GO, `<x-card>${BTN}</x-card>`, `import { Card } from './card.component'`), { '/app/card.component.ts': card('<ng-content select="button"></ng-content> <ng-content></ng-content>') })
    expect(edgesFrom(f)).toEqual([[ABOUT, 'must']])
  })

  it('makes every export escape when a barrel that re-exports the module is used bare as a namespace (G15)', () => {
    const f = { ...app(src(`  go() { this.router.navigate([O.s]) }`, BTN, `import { O } from './k'`)), '/app/k.ts': `export const O = { s: '/about' }\n`, '/app/barrel.ts': `export * from './k'\n`, '/app/x.ts': `import * as K from './barrel'\nexport const x = K\n`, '/app/y.ts': `import { x } from './x'\nexport function w() { x.O.s = '/login' }\n` }
    expect(edgesFrom(f)).toEqual([[ABOUT, 'may']])
  })

  it('demotes a member Object.defineProperty replaces (G20)', () => {
    const body = `  ngOnInit() { Object.defineProperty(this, 'nav', { value: () => {} }) }\n  go() { this.nav() }\n  nav(): void { ${NAV('about')} }`
    expect(edgesFrom(app(src(body, BTN)))).toEqual([[ABOUT, 'may']])
  })

  // Finding C: a receiver typed `object` that is an alias of `this` still replaces the member.
  it('demotes a member Object.defineProperty replaces through an alias of this typed object (finding C)', () => {
    const body = `  ngOnInit() { const self: object = this; Object.defineProperty(self, 'go', { value: () => {} }) }\n  go() { ${NAV('x')} }`
    expect(edgesFrom(app(src(body, BTN), { '/app/app.routes.ts': routes(`  { path: 'x', component: P },\n`) }))).toEqual([[routeId('/x'), 'may']])
  })

  it('demotes a member Object.defineProperty replaces through a variable assigned this after its declaration (G20)', () => {
    const body = `  ngOnInit() { let self: object; self = this; Object.defineProperty(self, 'go', { value: () => {} }) }\n  go() { ${NAV('x')} }`
    expect(edgesFrom(app(src(body, BTN), { '/app/app.routes.ts': routes(`  { path: 'x', component: P },\n`) }))).toEqual([[routeId('/x'), 'may']])
  })

  it('keeps a member when another class replaces the same name on its own instance (G20)', () => {
    const other = `export class Other {\n  init() { const self: object = this; Object.defineProperty(self, 'go', { value: () => {} }) }\n}\n`
    const body = `  go() { ${NAV('x')} }`
    expect(edgesFrom(app(src(body, BTN), { '/app/app.routes.ts': routes(`  { path: 'x', component: P },\n`), '/app/other.ts': other }))).toEqual([[routeId('/x'), 'must']])
  })

  it('keeps a member when defineProperty defines another key or another object', () => {
    const body = `  ngOnInit() { Object.defineProperty(this, 'other', { value: 1 }); Object.defineProperty(globalThis, 'nav', { value: 1 }) }\n  go() { this.nav() }\n  nav(): void { ${NAV('about')} }`
    expect(edgesFrom(app(src(body, BTN)))).toEqual([[ABOUT, 'must']])
  })

  it('demotes a navigation made while the receiver of a later navigation is evaluated', () => {
    const body = `  go() { (this.router.navigateByUrl('/about'), this.router).navigateByUrl('/login') }`
    expect(edgesFrom(app(src(body, BTN)))).toEqual([[ABOUT, 'may'], [routeId('/login'), 'must']])
  })

  it('demotes a navigation when a callback chained on another call\'s promise navigates', () => {
    const body = `  go() { wait(this.router.navigateByUrl('/about')).then(() => this.router.navigateByUrl('/login')) }`
    expect(edgesFrom(app(src(body, BTN, `function wait(p: Promise<boolean>) { return Promise.resolve(true) }`)))).toContainEqual([ABOUT, 'may'])
  })

  it('keeps a navigation passed to a function of the project named navigate that does not navigate', () => {
    const body = `  go() { navigate(this.router.navigateByUrl('/about')) }`
    expect(edgesFrom(app(src(body, BTN, `function navigate(x: unknown) { return x }`)))).toEqual([[ABOUT, 'must']])
  })

  // The model's navigation sites are Router calls; a member the project declares itself is followed into its body instead.
  it('reads no site at a call of a component method named navigate', () => {
    const body = `  go() { this.navigate('/about') }\n  navigate(to: string) { return to }`
    expect(edgesFrom(app(src(body, BTN)))).toEqual([])
  })

  it('reads no site at a call of a project service method named navigateByUrl', () => {
    const body = `  private nav = new Nav()\n  go() { this.nav.navigateByUrl('/about') }`
    expect(edgesFrom(app(src(body, BTN, `class Nav { navigateByUrl(to: string) { return to } }`)))).toEqual([])
  })

  // Finding F: the outer call runs after its arguments, so it supersedes a navigation made while they evaluate.
  it('demotes a navigation made in the arguments of another navigation call (finding F)', () => {
    const body = `  go() { this.router.navigateByUrl('/login', (this.router.navigateByUrl('/about'), {})) }`
    expect(edgesFrom(app(src(body, BTN)))).toEqual([[ABOUT, 'may'], [routeId('/login'), 'must']])
  })

  it('demotes a click handler inside a disabled button (G22)', () => {
    expect(edgesFrom(app(src(GO, '<button disabled><span (click)="go()">x</span></button>')))).toEqual([[ABOUT, 'may']])
  })
})

describe('B7: a parameter a relative target keeps stands for every value the source took (G4, G25)', () => {
  const table = (rows: string) => `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [\n${rows}]\n`
  const files = (rows: string) => ({ ...app(src('', '<a routerLink="../">x</a>')), '/app/app.routes.ts': table(rows) })
  const T_ID = routeId('/t/:id')

  it('reaches, at may, a literal route declared earlier that can take the kept value, and holds the parameter route at may', () => {
    expect(edgesFrom(files(`  { path: 't/create', component: P },\n  { path: 't/:id', children: [{ path: '', component: P }, { path: 'edit', component: SrcComponent }] },\n`), '/t/:id/edit')).toEqual([[routeId('/t/create'), 'may'], [T_ID, 'may']])
  })

  // Finding A: a redirect declared earlier at the kept position also answers the kept value.
  it('reaches, at may, the landing of a redirect declared earlier at the kept value (finding A)', () => {
    expect(edgesFrom(files(`  { path: 'new', component: P },\n  { path: 'p/create', pathMatch: 'full', redirectTo: '/new' },\n  { path: 'p/:id', children: [{ path: '', component: P }, { path: 'edit', component: SrcComponent }] },\n`), '/p/:id/edit')).toEqual([[routeId('/new'), 'may'], [routeId('/p/:id'), 'may']])
  })

  it('reaches the landing of an earlier relative redirect at the kept value (review G25)', () => {
    expect(edgesFrom(files(`  { path: 'new', component: P },\n  { path: 'p/create', pathMatch: 'full', redirectTo: 'new' },\n  { path: 'p/:id', children: [{ path: '', component: P }, { path: 'edit', component: SrcComponent }] },\n`), '/p/:id/edit')).toEqual([[routeId('/new'), 'may'], [routeId('/p/:id'), 'may']])
  })

  it('keeps must when the literal is declared after the parameter route', () => {
    expect(edgesFrom(files(`  { path: 't/:id', children: [{ path: '', component: P }, { path: 'edit', component: SrcComponent }] },\n  { path: 't/create', component: P },\n`), '/t/:id/edit')).toEqual([[T_ID, 'must']])
  })

  it('keeps must when no literal route sits at the kept position', () => {
    expect(edgesFrom(files(`  { path: 't/:id', children: [{ path: '', component: P }, { path: 'edit', component: SrcComponent }] },\n`), '/t/:id/edit')).toEqual([[T_ID, 'must']])
  })
})

describe('B9: the shell resolves a relative target against the root route (G21)', () => {
  /** Every edge into `to`, as [source, modality] pairs, of an app whose root component holds `tpl` and the outlet. */
  const into = (tpl: string, to: string) => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nexport const routes: Routes = [{ path: 'home', component: P }, { path: 'x', component: P }, { path: 'x/:id', component: P }]`,
      '/app/p.component.ts': PAGE,
      '/app/root.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ selector: 'x-root', standalone: true, imports: [RouterLink], template: '${tpl}<router-outlet></router-outlet>' })\nexport class Root { k = 1 }`,
      '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './root.component'\nbootstrapApplication(Root)`,
    }), '/app', { attribution: true })
    return graph.edges.filter((e) => e.to === routeId(to)).map((e) => [e.from, e.modality]).sort()
  }

  it('draws a relative link in the shell as the absolute one, from every screen', () => {
    expect(into('<a routerLink="x">x</a>', '/x')).toEqual(into('<a routerLink="/x">x</a>', '/x'))
    expect(into('<a routerLink="x">x</a>', '/x')).toContainEqual([routeId('/home'), 'must'])
  })

  it('reaches the routes a relative pattern in the shell matches', () => {
    expect(into('<a routerLink="./x/{{k}}">x</a>', '/x/:id').length).toBeGreaterThan(0)
  })
})

describe('B10: the holder of a relative link is the component, not its file (G12)', () => {
  // Finding D: Host (routed at /p) and Card share a file; no route renders Card, so its base is not known.
  it('holds a relative link of a second component of the file at may (finding D)', () => {
    const cmp = `import { Component } from '@angular/core'
import { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'nav-card', standalone: true, template: '<a routerLink="go">go</a>' })
export class Card {}
@Component({ selector: 'x-host', standalone: true, imports: [Card], template: '<nav-card></nav-card>' })
export class Host {}`
    const files = {
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Host } from './host.component'\nexport const routes: Routes = [{ path: 'p', component: Host }, { path: 'p/go', component: P }]`,
      '/app/p.component.ts': PAGE,
      '/app/host.component.ts': cmp,
    }
    const { graph } = extractGraph(inMemory(files), '/app', { attribution: true })
    expect(graph.edges.map((e) => [e.from, e.to, e.modality])).toEqual([[routeId('/p'), routeId('/p/go'), 'may']])
  })
})

describe('B10b: a prefix link of a second component resolves against the screen it is on (review G12)', () => {
  it('reaches the child screen address, not the routed component base', () => {
    const cmp = `import { Component } from '@angular/core'
import { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'nav-card', standalone: true, template: '<a [routerLink]="\\'go/\\' + id">go</a>' })
export class Card { id = 1 }
@Component({ selector: 'x-host', standalone: true, imports: [Card], template: '<nav-card></nav-card><router-outlet></router-outlet>' })
export class Host {}`
    const files = {
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Host } from './host.component'\nexport const routes: Routes = [{ path: 'p', component: Host, children: [{ path: 'child', component: P }] }, { path: 'p/go/:id', component: P }, { path: 'p/child/go/:id', component: P }]`,
      '/app/p.component.ts': PAGE,
      '/app/host.component.ts': cmp,
    }
    const { graph } = extractGraph(inMemory(files), '/app', { attribution: true })
    expect(graph.edges.filter((e) => e.from === routeId('/p/child')).map((e) => [e.to, e.modality])).toContainEqual([routeId('/p/child/go/:id'), 'may'])
  })
})

describe('B8: the extractor reads a project with the types its rules bind to (G20)', () => {
  it('keeps a member when an element write goes through an optional field typed {}', () => {
    const other = `export class Bag { data: { cols?: {} } = {}\n  put(k: string) { this.data.cols[k] = 1 } }\n`
    expect(edgesFrom(app(src(`  go() { this.nav() }\n  nav(): void { ${NAV('about')} }`, BTN), { '/app/bag.ts': other }))).toEqual([[ABOUT, 'must']])
  })

  /** Every edge out of /src of the application `files`, written to disk and read with buildProject. */
  function onDisk(files: Record<string, string>): [string, string][] {
    const root = mkdtempSync(join(tmpdir(), 'uigraph-lib-'))
    try {
      for (const [p, content] of Object.entries(files)) {
        const file = join(root, p.replace('/app/', 'src/app/'))
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, content)
      }
      const { graph } = extractGraph(buildProject(root), root)
      return graph.edges.filter((e) => e.from === routeId('/src')).map((e) => [e.to, e.modality] as [string, string])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('demotes a member Object.defineProperty replaces in a project read from disk', () => {
    const body = `  ngOnInit() { Object.defineProperty(this, 'nav', { value: () => {} }) }\n  go() { this.nav() }\n  nav(): void { ${NAV('about')} }`
    expect(onDisk(app(src(body, BTN)))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a member Object.assign replaces in a project read from disk', () => {
    const body = `  ngOnInit() { Object.assign(this, { nav: () => {} }) }\n  go() { this.nav() }\n  nav(): void { ${NAV('about')} }`
    expect(onDisk(app(src(body, BTN)))).toEqual([[ABOUT, 'may']])
  })
})

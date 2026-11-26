import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

/*
 * G20 applied to metadata, lists and templates: a must edge claims its navigation runs whenever its
 * source screen shows, so only a form the reader shows can earn it. The listed forms are
 *   (1) decorator metadata: an object literal written directly in the decorator call, every member `name: value`;
 *   (2) standalone: literal true or false, or absent under an exact, ^ or ~ version x.y.z of @angular/core;
 *   (3) a list: an array literal in place, or a const array read only by spreads, metadata values, list elements, imports and exports;
 *   (4) a list element: an identifier naming one class, or `{ directive: Name }` in hostDirectives;
 *   (5) selector and template: string literals;
 *   (6) a navigation target: a literal, a field of one, or a method that returns one (the k8s dashboard's getWorkloadsStateName()).
 * Anything else is unread, and unread is absorbing toward doubt: it yields may or no edge, never must,
 * and never a scope answer `no` that would drop an edge.
 */

const PAGE = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-p', standalone: true, template: '<p>x</p>' })\nexport class P {}`
const ROUTES = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'go', component: P },\n]\n`
const LINK = '<a routerLink="/go">Go</a>'
const GO = routeId('/go')
const MUST: [string, string][] = [[GO, 'must']]

/** Every edge out of /src of the application `files` over the page and routes, as sorted [destination, modality] pairs; `version` is the @angular/core the manifest names. */
function edgesFrom(files: Record<string, string>, opts: { attribution?: boolean; version?: string } = {}): [string, string][] {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries({ '/app/app.routes.ts': ROUTES, '/app/p.component.ts': PAGE, ...files })) p.createSourceFile(path, content)
  if (opts.version !== undefined) p.getFileSystem().writeFileSync('/package.json', JSON.stringify({ dependencies: { '@angular/core': opts.version } }))
  const { graph } = extractGraph(p, '/app', opts.attribution ? { attribution: true } : {})
  return graph.edges
    .filter((e) => e.from === routeId('/src'))
    .map((e) => [e.to, e.modality] as [string, string])
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
}

/** The modalities of the edges: no `must` among them is what an unread form must give. */
const noMust = (edges: [string, string][]) => edges.filter((e) => e[1] === 'must')

/** The source component `SrcComponent` with decorator argument `arg`, the text before it and a body. */
const srcOf = (arg: string, pre = '', body = '') =>
  `import { Component, forwardRef, inject } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n${pre}\n@Component(${arg})\nexport class SrcComponent {\n  private router = inject(Router)\n${body}\n}`
/** Plain metadata `{ selector, <members>, template }`. */
const plain = (members: string, tpl: string) => `{ selector: 'x-src', ${members} template: \`${tpl}\` }`

/** A component `Child` that navigates to /go on init, with decorator argument `arg` and the text before it. */
const childOf = (arg = `{ selector: 'x-child', standalone: true, template: '<p>c</p>' }`, pre = '') =>
  `import { Component, forwardRef, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n${pre}\n@Component(${arg})\nexport class Child implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`
const CHILD_IMPORT = `import { Child } from './child.component'\n`

/** /src renders <x-child> under standalone metadata `members` (its imports among them), `pre` before it; with the Child file given. */
const placing = (members: string, pre = '', child = childOf(), version?: string, extra: Record<string, string> = {}) =>
  edgesFrom({ '/app/src.component.ts': srcOf(plain(members, '<x-child></x-child>'), CHILD_IMPORT + pre), '/app/child.component.ts': child, ...extra }, { attribution: true, version })

describe('shown forms earn must (control: the listed forms)', () => {
  it('(1) plain metadata: identifier and string keys', () => {
    expect(edgesFrom({ '/app/src.component.ts': srcOf(plain('standalone: true, imports: [RouterLink],', LINK)) })).toEqual(MUST)
    expect(edgesFrom({ '/app/src.component.ts': srcOf(`{ 'selector': 'x-src', 'standalone': true, imports: [RouterLink], template: \`${LINK}\` }`) })).toEqual(MUST)
  })
  it('(2) standalone: literal true, or absent under an exact, ^ or ~ version x.y.z', () => {
    expect(placing('standalone: true, imports: [Child],')).toEqual(MUST)
    for (const version of ['^19.0.0', '~19.2.1', '20.3.24']) expect(placing('imports: [Child],', '', childOf(), version)).toEqual(MUST)
  })
  it('(2) standalone: absent under an exact version before 19 is a module-declared template, which the reader cannot place', () => {
    expect(noMust(placing('imports: [Child],', '', childOf(), '18.2.0'))).toEqual([])
  })
  it('(3) a list: an array literal in place, a const array only spread or used as the metadata value, and an exported one', () => {
    expect(placing('standalone: true, imports: [Child],')).toEqual(MUST)
    expect(placing('standalone: true, imports: [...SHARED],', 'const SHARED = [Child]')).toEqual(MUST)
    expect(placing('standalone: true, imports: SHARED,', 'const SHARED = [Child]')).toEqual(MUST)
    expect(placing('standalone: true, imports: SHARED,', `import { SHARED } from './shared'`, childOf(), undefined, { '/app/shared.ts': `import { Child } from './child.component'\nexport const SHARED = [Child]\n` })).toEqual(MUST)
  })
  it('(3) a list: an array literal in place that names no class shows the scope no, so the edge is dropped', () => {
    expect(placing('standalone: true, imports: [],')).toEqual([])
    expect(placing('standalone: true, imports: SHARED,', 'const SHARED: unknown[] = []')).toEqual([])
  })
  it('(4) a list element: an identifier naming one class, and { directive: Name } in hostDirectives', () => {
    const nav = `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[nav]', standalone: true })\nexport class Nav { constructor() { inject(Router).navigate(['/go']) } }`
    const host = (list: string, pre = '') => edgesFrom({ '/app/src.component.ts': srcOf(plain(`standalone: true, hostDirectives: ${list},`, '<p>x</p>'), `import { Nav } from './nav.directive'\n${pre}`), '/app/nav.directive.ts': nav }, { attribution: true })
    expect(host('[Nav]')).toEqual(MUST)
    expect(host('[{ directive: Nav }]')).toEqual(MUST)
    expect(host('[...HD]', 'const HD = [Nav]')).toEqual(MUST)
  })
  it('(5) selector and template: string literals, inline or in a templateUrl file', () => {
    expect(placing('standalone: true, imports: [Child],', '', childOf(`{ selector: 'x-child', standalone: true, template: '<p>c</p>' }`))).toEqual(MUST)
    expect(placing('standalone: true, imports: [Child],', '', childOf(`{ selector: 'x-child', standalone: true, templateUrl: './child.html' }`), undefined, { '/app/child.html': '<p>c</p>' })).toEqual(MUST)
  })
  it('(6) a navigation target a method returns as a literal stays granted (the k8s dashboard: [routerLink]="getWorkloadsStateName()")', () => {
    const arg = `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a [routerLink]="go()">Go</a>' }`
    expect(edgesFrom({ '/app/src.component.ts': srcOf(arg, '', `  go(): string { return '/go' }`) })).toEqual(MUST)
  })
})

describe('unread metadata: the component own sites hold at may', () => {
  const NOT_PLAIN: [string, string, string][] = [
    ['an object spread', `{ selector: 'x-src', standalone: true, ...EXTRA, template: \`${LINK}\` }`, 'declare const EXTRA: object'],
    ['a computed key', `{ selector: 'x-src', standalone: true, [KEY]: 1, template: \`${LINK}\` }`, `declare const KEY: string`],
    ['a shorthand member', `{ selector: 'x-src', standalone: true, providers, template: \`${LINK}\` }`, 'declare const providers: unknown[]'],
    ['a duplicated key', `{ selector: 'x-src', standalone: true, template: '<p>x</p>', template: \`${LINK}\` }`, ''],
    ['a __proto__ member', `{ selector: 'x-src', standalone: true, __proto__: null, template: \`${LINK}\` }`, ''],
    ['a key written with a unicode escape', `{ selector: 'x-src', \\u0073tandalone: true, template: \`${LINK}\` }`, ''],
    ['an as wrapper', `{ selector: 'x-src', standalone: true, template: \`${LINK}\` } as Component`, ''],
    ['a satisfies wrapper', `{ selector: 'x-src', standalone: true, template: \`${LINK}\` } satisfies Component`, ''],
    ['a parenthesized object', `({ selector: 'x-src', standalone: true, template: \`${LINK}\` })`, ''],
    ['a non-null wrapper', `{ selector: 'x-src', standalone: true, template: \`${LINK}\` }!`, ''],
    ['a metadata constant', `META`, `const META = { selector: 'x-src', standalone: true, template: \`${LINK}\` }`],
  ]
  for (const [name, arg, pre] of NOT_PLAIN) {
    it(`gives no must for a link in a component whose metadata is ${name}`, () => {
      expect(noMust(edgesFrom({ '/app/src.component.ts': srcOf(arg, pre) }))).toEqual([])
    })
  }
  it('gives no must for a nested component whose metadata is not plain', () => {
    const child = childOf(`{ selector: 'x-child', standalone: true, ...EXTRA, template: '<p>c</p>' }`, 'declare const EXTRA: object')
    expect(noMust(placing('standalone: true, imports: [Child],', '', child))).toEqual([])
  })
  it('gives no must for a router call in a component whose metadata is not plain', () => {
    const arg = `{ selector: 'x-src', standalone: true, ...EXTRA, template: '<p>x</p>' }`
    expect(noMust(edgesFrom({ '/app/src.component.ts': srcOf(arg, 'declare const EXTRA: object', `  ngOnInit() { this.router.navigate(['/go']) }`) }))).toEqual([])
  })
  it('keeps the edge in the graph at may (read tier), it is not dropped', () => {
    expect(edgesFrom({ '/app/src.component.ts': srcOf(`{ selector: 'x-src', standalone: true, ...EXTRA, template: \`${LINK}\` }`, 'declare const EXTRA: object') })).toEqual([[GO, 'may']])
  })
})

describe('unread standalone: no must and no scope answer no', () => {
  const versions: [string, string][] = [
    ['a range', '^19.0.0 || ^20.0.0'],
    ['an open range', '>=19.0.0'],
    ['a major only', '^19'],
    ['a range with an upper bound', '>=19 <21'],
    ['a prerelease', '19.0.0-next.9'],
    ['a tag', 'latest'],
    ['an npm alias', 'npm:@angular/core@20.1.0'],
  ]
  for (const [name, version] of versions) {
    it(`gives no must when the manifest names ${name}`, () => {
      expect(noMust(placing('imports: [Child],', '', childOf(), version))).toEqual([])
    })
  }
  it('gives no must for a flag that is not a literal', () => {
    expect(noMust(placing('standalone: FLAG, imports: [Child],', 'declare const FLAG: boolean'))).toEqual([])
  })
  it('keeps the edge at may (never the scope no) when the version is unread and the imports do not list the child', () => {
    expect(placing('imports: [],', '', childOf(), '>=19.0.0')).toEqual([[GO, 'may']])
  })
})

describe('unread list: no must, and never the scope no', () => {
  const lists: [string, string, string][] = [
    ['a let array', 'imports: LIST,', 'let LIST = [Child]'],
    ['a const array pushed to later', 'imports: LIST,', 'const LIST = [Child]\nLIST.push(Child)'],
    ['a const array popped later', 'imports: LIST,', 'const LIST = [Child]\nLIST.pop()'],
    ['a const array passed to a helper', 'imports: LIST,', 'declare function register(x: unknown[]): void\nconst LIST = [Child]\nregister(LIST)'],
    ['a list in an object property', 'imports: CFG.imports,', 'const CFG = { imports: [Child] }'],
    ['a list in an object property, popped later', 'imports: CFG.imports,', 'const CFG = { imports: [Child] }\nCFG.imports.pop()'],
    ['a spread of a list in an object property', 'imports: [...CFG.imports],', 'const CFG = { imports: [Child] }'],
    ['a forwardRef element', 'imports: [forwardRef(() => Child)],', ''],
    ['a nested array', 'imports: [[Child]],', ''],
    ['a const nested array', 'imports: [...NEST],', 'const NEST = [[Child]]'],
    ['a list a call returns', 'imports: make(),', 'declare function make(): unknown[]'],
  ]
  for (const [name, member, pre] of lists) {
    it(`gives no must for ${name}`, () => {
      expect(noMust(placing(`standalone: true, ${member}`, pre))).toEqual([])
    })
  }
  const missing: [string, string, string][] = [
    ['a list in an object property written to later', 'imports: CFG.imports,', 'const CFG = { imports: [] as unknown[] }\nCFG.imports.push(Child)'],
    ['a let array', 'imports: LIST,', 'let LIST: unknown[] = []\nLIST = [Child]'],
    ['a list a call returns', 'imports: make(),', 'declare function make(): unknown[]'],
  ]
  for (const [name, member, pre] of missing) {
    it(`keeps the child, at may, when ${name} does not show it`, () => {
      expect(placing(`standalone: true, ${member}`, pre)).toEqual([[GO, 'may']])
    })
  }
})

describe('unread list element and host directive: no must', () => {
  const nav = `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[nav]', standalone: true })\nexport class Nav { constructor() { inject(Router).navigate(['/go']) } }`
  const host = (members: string, pre = '') =>
    edgesFrom({ '/app/src.component.ts': srcOf(plain(`standalone: true, ${members}`, '<p>x</p>'), `import { Nav } from './nav.directive'\n${pre}`), '/app/nav.directive.ts': nav }, { attribution: true })
  const cases: [string, string, string][] = [
    ['a forwardRef element', 'hostDirectives: [forwardRef(() => Nav)],', ''],
    ['an element that is a constant holding an entry object', 'hostDirectives: [H],', 'const H = { directive: Nav }'],
    ['an element that is a constant reassigned later', 'hostDirectives: [H],', 'const H: { directive: unknown } = { directive: Nav }\nH.directive = Object'],
    ['an entry whose directive is forwardRef', 'hostDirectives: [{ directive: forwardRef(() => Nav) }],', ''],
    ['an entry with a spread that may override the directive', 'hostDirectives: [{ directive: Nav, ...OVERRIDE }],', 'declare const OVERRIDE: object'],
    ['an entry with a computed key', "hostDirectives: [{ ['directive']: Nav }],", ''],
    ['an entry wrapped in as', 'hostDirectives: [{ directive: Nav } as { directive: typeof Nav }],', ''],
    ['a nested array', 'hostDirectives: [[Nav]],', ''],
    ['a let list', 'hostDirectives: HD,', 'let HD = [Nav]'],
    ['a const list pushed to later', 'hostDirectives: HD,', 'const HD = [Nav]\nHD.push(Nav)'],
    ['a list in an object property', 'hostDirectives: CFG.hd,', 'const CFG = { hd: [Nav] }'],
  ]
  for (const [name, members, pre] of cases) {
    it(`gives no must for ${name}`, () => {
      expect(noMust(host(members, pre))).toEqual([])
    })
  }
  it('keeps the host directive reached at may (read tier), it is not dropped', () => {
    expect(host('hostDirectives: [forwardRef(() => Nav)],')).toEqual([[GO, 'may']])
  })
})

describe('unread selector and template: no must', () => {
  const selectors: [string, string][] = [
    ['a constant', 'SEL'],
    ['a template literal with a substitution', '`x-${NAME}`'],
    ['a concatenation', "'x-' + 'child'"],
  ]
  for (const [name, sel] of selectors) {
    it(`gives no must for a child whose selector is ${name}`, () => {
      const child = childOf(`{ selector: ${sel}, standalone: true, template: '<p>c</p>' }`, "declare const SEL: string\ndeclare const NAME: string")
      expect(noMust(placing('standalone: true, imports: [Child],', '', child))).toEqual([])
    })
  }
  it('does not take a selector from a nested object of the metadata', () => {
    const child = childOf(`{ selector: SEL, standalone: true, host: { selector: 'x-child' }, template: '<p>c</p>' }`, 'declare const SEL: string')
    expect(noMust(placing('standalone: true, imports: [Child],', '', child))).toEqual([])
  })

  /** The recipient `Panel` under `<section panel>` in /src, with decorator argument `arg`. */
  const panel = (arg: string, pre = '') => `import { Component } from '@angular/core'\n${pre}\n@Component(${arg})\nexport class Panel {}`
  const content = (arg: string, pre = '') =>
    edgesFrom({ '/app/src.component.ts': srcOf(plain('standalone: true, imports: [Panel, RouterLink],', `<section panel>${LINK}</section>`), `import { Panel } from './panel.component'`), '/app/panel.component.ts': panel(arg, pre) })
  it('(control) content of a slotless literal-template component is held at may, as the rule says', () => {
    expect(content(`{ selector: '[panel]', standalone: true, template: 'Panel' }`)).toEqual([[GO, 'may']])
  })
  it('gives no must for content of a component whose template is a call (T5a)', () => {
    expect(noMust(content(`{ selector: '[panel]', standalone: true, template: tpl() }`, 'declare function tpl(): string'))).toEqual([])
  })
  it('gives no must for content of a component whose templateUrl file is missing (T5c)', () => {
    expect(noMust(content(`{ selector: '[panel]', standalone: true, templateUrl: './gone.html' }`))).toEqual([])
  })
  it('(control) content of a component with a default slot in a literal template stays must', () => {
    expect(content(`{ selector: '[panel]', standalone: true, template: '<ng-content></ng-content>' }`)).toEqual(MUST)
  })
  it('gives no must for content of a component whose template is a constant, which is not a string literal', () => {
    expect(noMust(content(`{ selector: '[panel]', standalone: true, template: TPL }`, `const TPL = '<ng-content></ng-content>'`))).toEqual([])
  })
  it('gives no must for content of a component whose metadata is wrapped in as (r4#3)', () => {
    expect(noMust(content(`({ selector: '[panel]', standalone: true, template: 'Panel' }) as Component`))).toEqual([])
  })

  /** /src navigates to the field `dest` on init; the template is `tpl` (an expression of the decorator). */
  const field = (tpl: string) =>
    edgesFrom({ '/app/src.component.ts': srcOf(`{ selector: 'x-src', standalone: true, ${tpl} }`, 'declare function tpl(): string', `  readonly dest = '/go'\n  ngOnInit() { this.router.navigate([this.dest]) }`) })
  it('(control) a readable template that does not write the field keeps the target', () => {
    expect(field(`template: '<p>x</p>'`)).toEqual(MUST)
  })
  it('(control) a readable template that writes the field makes the target unknown', () => {
    expect(field(`template: '<button (click)="dest = \\'/x\\'">x</button>'`).map((e) => e[1])).toEqual(['unknown'])
  })
  it('gives no must when the template that may write the field cannot be read: a missing templateUrl (T17a)', () => {
    expect(noMust(field(`templateUrl: './missing.html'`))).toEqual([])
  })
  it('gives no must when the template that may write the field cannot be read: a call (T17b)', () => {
    expect(noMust(field(`template: tpl()`))).toEqual([])
  })
})

describe('replay of the reported wrong-must inputs', () => {
  it('r5#2 metadata wrapped in as, the target field written two-way in the template', () => {
    const arg = `{ selector: 'x-src', standalone: true, template: '<input [(ngModel)]="c.p"><a [routerLink]="c.p">Go</a>' } as Component`
    expect(noMust(edgesFrom({ '/app/src.component.ts': srcOf(arg, '', `  readonly c = { p: '/go' }`) }))).toEqual([])
  })
  it('Opus r5 an imports list in an object property, popped later', () => {
    expect(noMust(placing('standalone: true, imports: CFG.imports,', 'const CFG = { imports: [Child] }\nCFG.imports.pop()'))).toEqual([])
  })
  it('r5#3 a host directive entry object reassigned after its declaration', () => {
    const nav = `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[nav]', standalone: true })\nexport class Nav { constructor() { inject(Router).navigate(['/go']) } }`
    const arg = plain('standalone: true, hostDirectives: [H],', '<p>x</p>')
    expect(noMust(edgesFrom({ '/app/src.component.ts': srcOf(arg, `import { Nav } from './nav.directive'\nconst H: { directive: unknown } = { directive: Nav }\nH.directive = Object`), '/app/nav.directive.ts': nav }, { attribution: true }))).toEqual([])
  })
  it('r1#2 a computed key before the real imports, r1#3 imports through an object spread, r3#3 an escaped key', () => {
    for (const members of ['[KEY]: [], imports: [Child],', '...{ imports: [Child] },', '\\u0069mports: [Child],']) {
      expect(noMust(placing(`standalone: true, ${members}`, `const KEY: string = 'imports'`))).toEqual([])
    }
  })
  it('T1 a target route guarded through an object spread stays unplaced or may', () => {
    const routes = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nconst GUARDED = { canActivate: [() => false] }\nexport const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'go', component: P, ...GUARDED },\n]\n`
    expect(noMust(edgesFrom({ '/app/app.routes.ts': routes, '/app/src.component.ts': srcOf(plain('standalone: true, imports: [RouterLink],', LINK)) }))).toEqual([])
  })
  it('r5#1 a guard list in an object property, pushed to later', () => {
    const routes = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nconst cfg = { gs: [() => true] }\ncfg.gs.push(() => false)\nexport const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'go', component: P, canActivate: [...cfg.gs] },\n]\n`
    expect(noMust(edgesFrom({ '/app/app.routes.ts': routes, '/app/src.component.ts': srcOf(plain('standalone: true, imports: [RouterLink],', LINK)) }))).toEqual([])
  })
})

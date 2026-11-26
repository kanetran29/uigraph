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
const LOGIN = routeId('/login')
const BTN = '<button (click)="go()">x</button>'
const GO = `  go() { this.router.navigate(['/about']) }`
const NAV = (to: string) => `this.router.navigate(['/${to}'])`

describe('B5: a do-while body runs before its condition, which may navigate after it', () => {
  it('demotes the body when the condition navigates', () => {
    expect(edgesFrom(app(src(`  go() { do { ${NAV('login')} } while (${NAV('about')}) }`, BTN)))).toEqual([[ABOUT, 'may'], [LOGIN, 'may']])
  })

  it('keeps a body whose condition does not navigate', () => {
    expect(edgesFrom(app(src(`  go() { do { ${NAV('login')} } while (false) }`, BTN)))).toEqual([[LOGIN, 'must']])
  })
})

describe('B5: a default inside an assignment pattern runs only when the value is undefined', () => {
  it('demotes an object pattern default', () => {
    expect(edgesFrom(app(src(`  o: any = {}\n  go() { let a: any; ({ a = ${NAV('about')} } = this.o) }`, BTN)))).toEqual([[ABOUT, 'may']])
  })

  it('demotes an array pattern default', () => {
    expect(edgesFrom(app(src(`  o: any[] = []\n  go() { let a: any; [a = ${NAV('about')}] = this.o }`, BTN)))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a renamed object pattern default', () => {
    expect(edgesFrom(app(src(`  o: any = {}\n  go() { let a: any; ({ x: a = ${NAV('about')} } = this.o) }`, BTN)))).toEqual([[ABOUT, 'may']])
  })
})

describe('B5: a finally block runs after an await in its try block', () => {
  it('demotes a navigation in finally after an awaited navigation', () => {
    expect(edgesFrom(app(src(`  async go() { try { await ${NAV('about')} } finally { ${NAV('login')} } }`, BTN)))).toEqual([[ABOUT, 'must'], [LOGIN, 'may']])
  })

  it('keeps a finally after a try with no await', () => {
    expect(edgesFrom(app(src(`  go() { try { this.x = 1 } finally { ${NAV('login')} } }\n  x = 0`, BTN)))).toEqual([[LOGIN, 'must']])
  })
})

describe('B5: a class the framework never builds runs none of its own code', () => {
  it('gives no must for a field of a class declared inside a method', () => {
    expect(edgesFrom(app(src(`  go() { class K { x = ${NAV('about')} } }`, BTN))).filter((e) => e[1] === 'must')).toEqual([])
  })

  it('gives no must for an unused class expression in the component file', () => {
    const pre = `const Helper = class { r = inject(Router); ngOnInit() { this.r.navigate(['/about']) } }\nexport const _h = Helper`
    expect(edgesFrom(app(src('', '<p>x</p>', pre))).filter((e) => e[1] === 'must')).toEqual([])
  })

  it('gives no must for a hook inherited from a class expression base (D8)', () => {
    const pre = `const Base = class { r = inject(Router); ngOnInit() { this.r.navigate(['/about']) } }`
    expect(edgesFrom(app(src('', '<p>x</p>', pre, 'extends Base ')))).toEqual([[ABOUT, 'may']])
  })
})

describe('B5: a member replaced at run time may not run its declared body (G20)', () => {
  const body = (replace: string) => `  ngOnInit() { ${replace} }\n  go() { this.nav() }\n  nav(): void { ${NAV('about')} }`

  it('demotes a method the class assigns over', () => {
    expect(edgesFrom(app(src(body('this.nav = () => {}'), BTN)))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a method Object.assign replaces', () => {
    expect(edgesFrom(app(src(body('Object.assign(this, { nav: () => {} })'), BTN)))).toEqual([[ABOUT, 'may']])
  })

  it('keeps a method nothing replaces', () => {
    expect(edgesFrom(app(src(body('this.x = 1') + '\n  x = 0', BTN)))).toEqual([[ABOUT, 'must']])
  })
})

describe('B5: element state the template fixes', () => {
  it('reads no element inside textarea raw text', () => {
    expect(edgesFrom(app(src(GO, "<textarea><button (click)='go()'>x</button></textarea>"))).filter((e) => e[1] === 'must')).toEqual([])
  })

  it('reads no link inside textarea raw text', () => {
    expect(edgesFrom(app(src('', '<textarea><a routerLink="/about">x</a></textarea>'))).filter((e) => e[1] === 'must')).toEqual([])
  })

  it('keeps a button after a closed textarea', () => {
    expect(edgesFrom(app(src(GO, `<textarea>t</textarea>${BTN}`)))).toEqual([[ABOUT, 'must']])
  })

  it('demotes a click handler on a disabled button (G22)', () => {
    expect(edgesFrom(app(src(GO, '<button disabled (click)="go()">x</button>')))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a click handler on a button whose disabled state is bound (G22)', () => {
    expect(edgesFrom(app(src(`${GO}\n  off = false`, '<button [disabled]="off" (click)="go()">x</button>')))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a router link on a disabled button (G22)', () => {
    expect(edgesFrom(app(src('', '<button disabled routerLink="/about">x</button>')))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a click handler inside a disabled fieldset (G22)', () => {
    expect(edgesFrom(app(src(GO, `<fieldset disabled>${BTN}</fieldset>`)))).toEqual([[ABOUT, 'may']])
  })

  it('keeps a link that carries disabled, which an anchor ignores', () => {
    expect(edgesFrom(app(src('', '<a disabled routerLink="/about">x</a>')))).toEqual([[ABOUT, 'must']])
  })
})

describe('B5: a navigation in ngOnDestroy starts while another navigation leaves the screen (G23)', () => {
  it('is may in ngOnDestroy', () => {
    expect(edgesFrom(app(src(`  ngOnDestroy() { ${NAV('about')} }`)))).toEqual([[ABOUT, 'may']])
  })

  it('is may in a member only ngOnDestroy calls', () => {
    expect(edgesFrom(app(src(`  ngOnDestroy() { this.leave() }\n  leave() { ${NAV('about')} }`)))).toEqual([[ABOUT, 'may']])
  })
})

describe('B5: commands Angular rejects or reads as outlets', () => {
  const withRoot = (component: string) => ({ ...app(component), '/app/app.routes.ts': routes(`  { path: '', component: P },\n  { path: 'about/:id', component: P },\n`) })

  it('gives no edge for matrix parameters on the root segment (ROOT_SEGMENT_MATRIX_PARAMS)', () => {
    expect(edgesFrom(withRoot(src(`  go() { this.router.navigate(['/', { a: 1 }]) }`, BTN)))).toEqual([])
  })

  it('gives no edge for matrix parameters after an empty absolute first command', () => {
    expect(edgesFrom(withRoot(src(`  go() { this.router.navigate(['', { a: 1 }]) }`, BTN)))).toEqual([])
  })

  it('keeps matrix parameters after a root segment that names a route', () => {
    expect(edgesFrom(withRoot(src(`  go() { this.router.navigate(['/about', { a: 1 }]) }`, BTN)))).toEqual([[ABOUT, 'must']])
  })

  it('reads an outlets object written with a quoted key as outlets', () => {
    const plain = edgesFrom(withRoot(src(`  go() { this.router.navigate(['/about', { outlets: { primary: ['5'] } }]) }`, BTN)))
    expect(plain).toEqual([[routeId('/about/:id'), 'must']])
    expect(edgesFrom(withRoot(src(`  go() { this.router.navigate(['/about', { 'outlets': { primary: ['5'] } }]) }`, BTN)))).toEqual(plain)
    expect(edgesFrom(withRoot(src(`  go() { this.router.navigate(['/about', { "outlets": { primary: ['5'] } }]) }`, BTN)))).toEqual(plain)
  })

  it('reads an object command with a computed key, a shorthand or a spread as unknown, never as matrix parameters', () => {
    for (const obj of ['{ [this.k]: { primary: [\'5\'] } }', '{ outlets }', '{ ...this.o }']) {
      const edges = edgesFrom(withRoot(src(`  k = 'outlets'\n  o: any = {}\n  go() { const outlets = this.o; this.router.navigate(['/about', ${obj}]) }`, BTN)))
      expect(edges.filter((e) => e[1] === 'must'), obj).toEqual([])
    }
  })
})

describe('B5: a name the template declares hides the component member of that name (LATER-1)', () => {
  it('does not read a called template local as the method', () => {
    const c = src(`  seg() { return '/about' }\n  other = () => '/login'`, '@let seg = other;\n<a [routerLink]="seg()">x</a>')
    expect(edgesFrom(app(c)).filter((e) => e[1] === 'must')).toEqual([])
  })

  it('reads the method through this', () => {
    const c = src(`  seg() { return '/about' }\n  other = () => '/login'`, '@let seg = other;\n<a [routerLink]="this.seg()">x</a>')
    expect(edgesFrom(app(c))).toEqual([[ABOUT, 'must']])
  })
})

describe('B5: a namespace import read bare escapes every export of its module (G15, LATER-2)', () => {
  const files = (alias: string) => ({
    ...app(src(`  go() { this.router.navigate([O.s]) }`, BTN, `import { O } from './k'`)),
    '/app/k.ts': `export const O = { s: '/about' }\n`,
    '/app/x.ts': `import * as K from './k'\n${alias}\n`,
    '/app/y.ts': `import { x } from './x'\nexport function w() { x.O.s = '/login' }\n`,
  })

  it('demotes a constant whose namespace is re-exported and written through', () => {
    expect(edgesFrom(files('export const x = K'))).toEqual([[ABOUT, 'may']])
  })

  it('keeps a constant whose namespace is only read through member access', () => {
    expect(edgesFrom({ ...files('export const x = { O: { s: K.O.s } }') })).toEqual([[ABOUT, 'must']])
  })
})

describe('B5: a route with children answers its own address with no screen when no child takes the empty rest (B2-1, NoLeftoversInUrl)', () => {
  const SHELL = `import { Component } from '@angular/core'\n@Component({ selector: 'x-shell', standalone: true, template: '<router-outlet></router-outlet>' })\nexport class Shell {}`
  const table = (parent: string) =>
    `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Shell } from './shell.component'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  ${parent},\n  { path: 'about', component: P },\n]\n`
  const files = (parent: string, extra: Record<string, string> = {}) => ({ ...app(src('', '<a routerLink="/about">x</a>')), '/app/shell.component.ts': SHELL, '/app/app.routes.ts': table(parent), ...extra })

  it('gives no must to a later literal answered by a componentless parameter parent', () => {
    expect(edgesFrom(files(`{ path: ':x', children: [{ path: 'q', component: P }] }`))).toEqual([])
  })

  it('goes to a layout parent, which answers with an empty outlet', () => {
    expect(edgesFrom(files(`{ path: ':x', component: Shell, children: [{ path: 'q', component: P }] }`))).toEqual([[routeId('/:x'), 'must']])
  })

  it('gives no must to a later literal answered by a lazy parent whose children are read', () => {
    const feat = { '/app/feat.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nexport const FEAT: Routes = [{ path: 'q', component: P }]\n` }
    expect(edgesFrom(files(`{ path: ':x', loadChildren: () => import('./feat.routes').then((m) => m.FEAT) }`, feat))).toEqual([])
  })

  it('goes to the empty-path child of the parent when it has one', () => {
    expect(edgesFrom(files(`{ path: ':x', children: [{ path: '', component: P }, { path: 'q', component: P }] }`))).toEqual([[routeId('/:x'), 'must']])
  })

  it('keeps the literal when the parent is declared after it', () => {
    const f = files(`{ path: 'zz', component: P }`)
    f['/app/app.routes.ts'] = f['/app/app.routes.ts']!.replace(`  { path: 'about', component: P },\n`, '').replace(`]\n`, `  { path: 'about', component: P },\n  { path: ':x', children: [{ path: 'q', component: P }] },\n]\n`)
    expect(edgesFrom(f)).toEqual([[ABOUT, 'must']])
  })
})

describe('B5: a route table or guard list the program derives or changes is not read as declared (G11, R9)', () => {
  const HEAD = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nconst gd = () => Math.random() > 0.5\n`
  const BASE = `const base: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'about', component: P },\n]\n`
  const files = (table: string) => ({ ...app(src('', '<a routerLink="/about">x</a>')), '/app/app.routes.ts': HEAD + table })

  it('demotes edges into a table built by map', () => {
    expect(edgesFrom(files(`${BASE}export const routes: Routes = base.map((r) => ({ ...r, canActivate: [gd] }))\n`))).toEqual([[ABOUT, 'may']])
  })

  it('demotes edges into a table changed by splice through an alias', () => {
    expect(edgesFrom(files(`${BASE}export const routes: Routes = base\nroutes.splice(1, 1, { path: 'about', component: P, canActivate: [gd] })\n`))).toEqual([[ABOUT, 'may']])
  })

  it('demotes edges into a table whose element is replaced', () => {
    expect(edgesFrom(files(`${BASE}export const routes: Routes = base\nroutes[1] = { path: 'about', component: P, canActivate: [gd] }\n`))).toEqual([[ABOUT, 'may']])
  })

  it('ignores a spec file that indexes the table', () => {
    expect(edgesFrom({ ...files(`${BASE}export const routes: Routes = base\n`), '/app/app.routes.spec.ts': `import { routes } from './app.routes'\nconst first = routes[0]\n` })).toEqual([[ABOUT, 'must']])
  })

  it('keeps a table nothing derives or changes', () => {
    expect(edgesFrom(files(`${BASE}export const routes: Routes = base\n`))).toEqual([[ABOUT, 'must']])
  })

  it('does not drop a literal-true guard from a guard list that is pushed to', () => {
    const t = (more: string) => `const gs = [() => true]\n${more}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'about', component: P, canActivate: gs },\n]\n`
    expect(edgesFrom(files(t('gs.push(gd)\n')))).toEqual([[ABOUT, 'may']])
    expect(edgesFrom(files(t('')))).toEqual([[ABOUT, 'must']])
  })
})

describe('B5: a cyclic initializer does not stop the reading (MH-2, R5-6)', () => {
  for (const [label, pre, arg] of [
    ['two vars', 'var a: any = b\nvar b: any = a', '[a]'],
    ['two vars, read as a string', 'var a: any = b\nvar b: any = a', 'a'],
    ['a self-referential const', 'const k: any = k', '[k]'],
    ['a self-referential object', 'const o: any = { s: o.s }', '[o.s]'],
    ['a spread cycle', 'const p: any[] = [...q]\nconst q: any[] = [...p]', '[...p]'],
  ] as const) {
    it(`keeps the screens with ${label}`, () => {
      const edges = edgesFrom(app(src(`  go() { this.router.navigate(${arg}) }`, BTN, pre)))
      expect(edges.filter((e) => e[1] === 'must')).toEqual([])
      const { graph } = extractGraph(inMemory(app(src(`  go() { this.router.navigate(${arg}) }`, BTN, pre))), '/app')
      expect(graph.nodes.map((n) => n.id)).toContain(routeId('/src'))
    })
  }
})

describe('B5: content projected into a component renders only through a default ng-content slot', () => {
  const card = (tpl: string) => `import { Component } from '@angular/core'\n@Component({ selector: 'x-card', standalone: true, template: \`${tpl}\` })\nexport class Card {}`
  /** The source component, which imports Card, as a standalone template must to use it, with `inner` projected into it. */
  const files = (inner: string, cardTpl: string, body = GO) => {
    const f = app(src(body, `<x-card>${inner}</x-card>`, `import { Card } from './card.component'`), { '/app/card.component.ts': card(cardTpl) })
    f['/app/src.component.ts'] = f['/app/src.component.ts'].replace('standalone: true,', 'standalone: true, imports: [Card],')
    return f
  }

  it('demotes a handler projected into a component with no ng-content', () => {
    expect(edgesFrom(files(BTN, '<p>card</p>'))).toEqual([[ABOUT, 'may']])
  })

  it('demotes a link projected into a component with no ng-content', () => {
    expect(edgesFrom(files('<a routerLink="/about">x</a>', '<p>card</p>', ''))).toEqual([[ABOUT, 'may']])
  })

  it('demotes content when the component has only selecting slots', () => {
    expect(edgesFrom(files(BTN, '<ng-content select="[foot]"></ng-content>'))).toEqual([[ABOUT, 'may']])
  })

  it('demotes content when the default slot is under a condition', () => {
    expect(edgesFrom(files(BTN, '@if (open) { <ng-content></ng-content> }'))).toEqual([[ABOUT, 'may']])
  })

  it('keeps content the component projects through a default slot', () => {
    expect(edgesFrom(files(BTN, '<div><ng-content></ng-content></div>'))).toEqual([[ABOUT, 'must']])
  })

  it('ignores a stand-in of the same tag a spec file declares', () => {
    expect(edgesFrom({ ...files(BTN, '<div><ng-content></ng-content></div>'), '/app/card.component.spec.ts': card('') })).toEqual([[ABOUT, 'must']])
  })

  it('keeps the host element of the component itself', () => {
    expect(edgesFrom(app(src(GO, '<x-card (click)="go()"></x-card>', `import { Card } from './card.component'`), { '/app/card.component.ts': card('<p>card</p>') }))).toEqual([[ABOUT, 'must']])
  })
})

describe('B5 review: a parent with no screen answers only where nothing before it does', () => {
  const NF = `import { Component } from '@angular/core'\n@Component({ selector: 'x-nf', standalone: true, template: '<p>nf</p>' })\nexport class NF {}`
  const HEAD = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { NF } from './nf.component'\nimport { SrcComponent } from './src.component'\nconst cm = () => Math.random() > 0.5\nconst gd = () => Math.random() > 0.5\n`
  const table = (rows: string) => `${HEAD}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n${rows}]\n`
  const files = (rows: string, component: string, extra: Record<string, string> = {}) => ({ ...app(component), '/app/nf.component.ts': NF, '/app/app.routes.ts': table(rows), ...extra })
  const link = (to: string) => src('', `<a routerLink="${to}">x</a>`)
  const nav = (cmds: string) => src(`  go() { this.router.navigate(${cmds}) }`, BTN)
  const FEAT = { '/app/feat.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nexport const FEAT: Routes = [{ path: 'about', component: P }]\n` }

  it('follows a redirect declared before a guarded componentless parent', () => {
    expect(edgesFrom(files(`  { path: '', redirectTo: 'about', pathMatch: 'full' },\n  { path: '', canActivate: [gd], children: [{ path: 'about', component: P }] },\n`, link('/')))).toEqual([[ABOUT, 'may']])
  })

  it('follows a redirect declared before a lazy parent', () => {
    expect(edgesFrom(files(`  { path: '', redirectTo: 'about', pathMatch: 'full' },\n  { path: '', loadChildren: () => import('./feat.routes').then((m) => m.FEAT) },\n`, nav(`['/']`), FEAT))).toEqual([[ABOUT, 'must']])
  })

  it('follows a prefix redirect declared before a parent of the same path', () => {
    expect(edgesFrom(files(`  { path: 'x', redirectTo: '/about' },\n  { path: 'x', children: [{ path: 'q', component: P }] },\n  { path: 'about', component: P },\n`, link('/x')))).toEqual([[ABOUT, 'must']])
  })

  it('follows a redirect declared before a parameter parent', () => {
    expect(edgesFrom(files(`  { path: 'login', component: P },\n  { path: 'about', redirectTo: 'login' },\n  { path: ':x', children: [{ path: 'q', component: P }] },\n`, link('/about')))).toEqual([[LOGIN, 'must']])
  })

  it('counts a parent behind canMatch as a rival, not as the answer', () => {
    expect(edgesFrom(files(`  { path: ':lang', canMatch: [cm], children: [{ path: 'home', component: P }] },\n  { path: 'about', component: P },\n`, link('/about')))).toEqual([[ABOUT, 'may']])
    expect(edgesFrom(files(`  { path: '', canMatch: [cm], children: [{ path: ':x', children: [{ path: 'q', component: P }] }] },\n  { path: 'about', component: P },\n`, link('/about')))).toEqual([[ABOUT, 'may']])
  })

  it('keeps the order of the screens when a parent in a table registered apart cannot be ordered', () => {
    const OTHER = { '/app/other.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nexport const OTHER: Routes = [{ path: 'about', children: [{ path: 'q', component: P }] }]\n` }
    expect(edgesFrom(files(`  { path: ':id', component: NF },\n  { path: 'about', component: P },\n`, link('/about'), OTHER))).toEqual([[routeId('/:id'), 'may']])
  })
})

describe('B5 review: other forms the batch must not drop', () => {
  it('still builds a class that a class expression constructs', () => {
    const pre = `class Nav { r = inject(Router); constructor() { this.r.navigate(['/about']) } }\nconst Helper = class { make() { return new Nav() } }`
    expect(edgesFrom(app(src(`  h = new Helper()\n  go() { this.h.make() }`, BTN, pre)))).toEqual([[ABOUT, 'may']])
  })

  it('does not take a dot after the leading slash for an empty root segment', () => {
    const f = { ...app(src(`  go() { this.router.navigate(['/.', { a: 1 }]) }`, BTN)), '/app/app.routes.ts': routes(`  { path: ':id', component: P },\n`) }
    expect(edgesFrom(f)).toEqual([[routeId('/:id'), 'must']])
  })

  it('demotes a click handler on a control disabled through bind-disabled (G22)', () => {
    expect(edgesFrom(app(src(GO, '<button bind-disabled="true" (click)="go()">x</button>')))).toEqual([[ABOUT, 'may']])
  })

  it('demotes edges into a table whose length is written', () => {
    const HEAD = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\n`
    const t = `${HEAD}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'about', component: P },\n]\nroutes.length = 2\n`
    expect(edgesFrom({ ...app(src('', '<a routerLink="/about">x</a>')), '/app/app.routes.ts': t })).toEqual([[ABOUT, 'may']])
  })
})

describe('B5 re-measure: an unplaced origin has no screen of its own to stay on', () => {
  it('sends a same-screen navigation from an unplaced origin to its dynamic target', () => {
    const lost = `import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Component({ selector: 'x-lost', standalone: true, template: '${BTN}' })\nexport class LostComponent {\n  private router = inject(Router)\n  go() { this.router.navigate([], { queryParams: { a: 1 } }) }\n}`
    const { graph } = extractGraph(inMemory(app(src(''), { '/app/lost.component.ts': lost })), '/app', { attribution: true })
    const from = graph.edges.filter((e) => e.from === 'o_LostComponent').map((e) => [e.to, e.modality])
    expect(from).toEqual([['u_o_LostComponent', 'unknown']])
  })
})

describe('B5 re-measure: a relative target with holes is resolved before it is judged dynamic (G2 after relative resolution)', () => {
  const table = (rows: string) => `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [\n${rows}]\n`
  const withRoute = (body: string, tpl = '<button (click)="go(pick)">x</button>') => src(`  private route = inject(ActivatedRoute)\n  pick = ''\n${body}`, tpl, `import { ActivatedRoute } from '@angular/router'`)
  const ACC = `  { path: 'acc/create', component: SrcComponent },\n  { path: 'acc/:accId', component: P },\n`

  it('reads [\'../\', id] relative to the injected route as a pattern under the base', () => {
    const f = { ...app(withRoute(`  go(id: string) { this.router.navigate(['../', id], { relativeTo: this.route }) }`)), '/app/app.routes.ts': table(ACC) }
    const edges = edgesFrom(f, '/acc/create')
    expect(edges).toContainEqual([routeId('/acc/:accId'), 'may'])
    expect(edges.some((e) => e[1] === 'unknown')).toBe(false)
  })

  it('reads [\'./\', code] in a template as one segment below the declaring route', () => {
    const f = { ...app(withRoute('  codes: string[] = []', '@for (c of codes; track c) { <a [routerLink]="[\'./\', c]">x</a> }')), '/app/app.routes.ts': table(`  { path: 'lang', component: SrcComponent, children: [{ path: ':code', component: P }] },\n`) }
    expect(edgesFrom(f, '/lang')).toEqual([[routeId('/lang/:code'), 'may']])
  })

  it('keeps a lone bound command dynamic, since Angular splits an unknown first command on its slashes (G3)', () => {
    const f = { ...app(withRoute('  codes: string[] = []', '@for (c of codes; track c) { <a [routerLink]="[c]">x</a> }')), '/app/app.routes.ts': table(`  { path: 'lang', component: SrcComponent, children: [{ path: ':code', component: P }] },\n`) }
    expect(edgesFrom(f, '/lang')).toEqual([[routeId('/lang').replace(/^n_/, 'u_n_'), 'unknown']])
  })

  it('keeps an absolute root with a hole dynamic', () => {
    const f = { ...app(withRoute(`  go(id: string) { this.router.navigate(['/', id]) }`)), '/app/app.routes.ts': table(ACC + `  { path: ':top', component: P },\n`) }
    expect(edgesFrom(f, '/acc/create').map((e) => e[1])).toEqual(['unknown'])
  })
})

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

/** Fillers: the destinations /t1 to /t3. */
const FILL = `import { Component } from '@angular/core'\n@Component({ selector: 'f1', standalone: true, template: '' }) export class F1 {}\n@Component({ selector: 'f2', standalone: true, template: '' }) export class F2 {}\n@Component({ selector: 'f3', standalone: true, template: '' }) export class F3 {}\n`
/** The routes: /src, optionally /other, and the fillers. */
const routes = (other = false) =>
  `import { Routes } from '@angular/router'\nimport { F1, F2, F3 } from './fill'\nimport { SrcComponent } from './src.component'\n${other ? `import { Other } from './other'\n` : ''}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n${other ? `  { path: 'other', component: Other },\n` : ''}  { path: 't1', component: F1 }, { path: 't2', component: F2 }, { path: 't3', component: F3 },\n]\n`
const CORE = `import { Component, Directive, inject } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n`
/** A component class `cls` with selector `sel`, its template, imports, body and `extends` clause. */
const comp = (cls: string, sel: string, tpl: string, body = '', ext = '', pre = '', imports = '') =>
  `${CORE}${pre}\nimport { RouterLink } from '@angular/router'; @Component({ selector: '${sel}', standalone: true, imports: [RouterLink, ${imports}], template: \`${tpl}\` })\nexport class ${cls} ${ext}{\n${body}\n}\n`
const BTN = '<button (click)="x()">a</button>'
const imp = (name: string, file: string) => `import { ${name} } from './${file}'\n`

/** The graph of an application with `files` (paths relative to /app) laid over the routes, in attribution mode. */
function graphOf(files: Record<string, string>, other = false) {
  const all: Record<string, string> = { 'app.routes.ts': routes(other), 'fill.ts': FILL, ...files }
  return extractGraph(inMemory(Object.fromEntries(Object.entries(all).map(([k, v]) => [`/app/${k}`, v]))), '/app', { attribution: true })
}

/** Every edge out of `from` as sorted [destination, modality] pairs. */
function edgesFrom(files: Record<string, string>, from = '/src', other = false): [string, string][] {
  return graphOf(files, other).graph.edges
    .filter((e) => e.from === routeId(from))
    .map((e) => [e.to, e.modality] as [string, string])
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
}

/** The kinds of the notes the extraction records, and the labels of its unplaced origins. */
function problems(files: Record<string, string>, other = false) {
  const { graph, soundiness } = graphOf(files, other)
  return { notes: soundiness.filter((n) => n.kind === 'unattributed-non-component').length, origins: graph.nodes.filter((n) => n.label.startsWith('unplaced origin')).map((n) => n.label) }
}

const T1 = routeId('/t1')
const T2 = routeId('/t2')
/** The one edge of a screen whose navigation target is dynamic: the sink the run time owns. */
const UNK_SRC = { def: [['u_' + routeId('/src'), 'unknown']], attr: [['u_' + routeId('/src'), 'unknown']] }
const SVC = `import { Injectable, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Injectable({ providedIn: 'root' })\nexport class Svc {\n  router = inject(Router)\n  go() { this.router.navigate(['/t1']) }\n  stay() {}\n}\n`
const NAV = `this.r.navigate(['/t1'])`
const BASE_R = `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\n`

describe('SCOPE-6/7/8: an inherited member is a member of the subclass component, never must', () => {
  it('a @Directive() base called through this takes the subclass screen, and is no unplaced origin', () => {
    const files = {
      'base.ts': `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive()\nexport abstract class Base { r = inject(Router); protected goto() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  x() { this.goto() }`, 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('a plain base hook takes the subclass screen, at may', () => {
    const files = {
      'base.ts': `${BASE_R}export abstract class Base { r = inject(Router); ngOnInit() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', '', 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('a @Directive() base hook takes the subclass screen', () => {
    const files = {
      'base.ts': `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive()\nexport abstract class Base { r = inject(Router); ngOnInit() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', '', 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('a base shared by two subclass components takes each screen, never must', () => {
    const files = {
      'base.ts': `${BASE_R}export class Base { r = inject(Router); go() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '<button (click)="go()">a</button>', '', 'extends Base ', imp('Base', 'base')),
      'other.ts': comp('Other', 'app-other', '<button (click)="go()">a</button>', '', 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(edgesFrom(files, '/other', true)).toEqual([[T1, 'may']])
  })

  it('a field the base injects types the receiver in the subclass', () => {
    const files = {
      'svc.ts': SVC,
      'base.ts': `import { inject } from '@angular/core'\n${imp('Svc', 'svc')}export class Base { protected svc = inject(Svc) }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  x() { this.svc.go() }`, 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('a base method the template calls takes the subclass screen', () => {
    const files = {
      'base.ts': `${BASE_R}export class Base { r = inject(Router); go() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '<button (click)="go()">a</button>', '', 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('super.ngOnInit() follows the call into the base', () => {
    const files = {
      'base.ts': `${BASE_R}export class Base { r = inject(Router); ngOnInit() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', `  ngOnInit() { super.ngOnInit() }`, 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('super(...) follows the call into the base constructor', () => {
    const files = {
      'base.ts': `import { Router } from '@angular/router'\nexport class Base { constructor(r: Router) { r.navigate(['/t1']) } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', `  constructor(r: Router) { super(r) }`, 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })

  it('a base two levels up takes the subclass screen', () => {
    const files = {
      'base0.ts': `${BASE_R}export class Base0 { r = inject(Router); ngOnInit() { ${NAV} } }\n`,
      'base1.ts': `${imp('Base0', 'base0')}export class Base1 extends Base0 {}\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', '', 'extends Base1 ', imp('Base1', 'base1')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
  })

  it('a decorated base nobody extends or places stays an unplaced origin', () => {
    const files = {
      'lone.ts': `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive()\nexport class Lone { r = inject(Router); ngOnInit() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', ''),
    }
    expect(edgesFrom(files)).toEqual([])
    expect(problems(files).origins).toEqual(['unplaced origin: Lone'])
  })
})

describe('SCOPE-9: this.m() reaches the overrides in the subclasses', () => {
  it('an abstract hook a service calls through this reaches the subclass bound to it', () => {
    const files = {
      'svc.ts': `export abstract class Svc { run() { this.hook() } abstract hook(): void }\n`,
      'impl.ts': `${BASE_R}import { Svc } from './svc'\nexport class Impl extends Svc { r = inject(Router); hook() { ${NAV} } }\n`,
      'prov.ts': `import { Svc } from './svc'\nimport { Impl } from './impl'\nexport const P = [{ provide: Svc, useClass: Impl }]\n`,
      'main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { AppComponent } from './app.component'\nimport { routes } from './app.routes'\nimport { P } from './prov'\nbootstrapApplication(AppComponent, { providers: [provideRouter(routes), ...P] })\n`,
      'app.component.ts': comp('AppComponent', 'app-root', '<router-outlet/>'),
      'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  svc = inject(Svc)\n  x() { this.svc.run() }`, '', imp('Svc', 'svc')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
  })

  it('a method of a base that calls this.hook() reaches the override in the subclass the receiver is typed by', () => {
    const files = {
      'base.ts': `export class Base { run() { this.hook() } hook() {} }\n`,
      'sub.ts': `${BASE_R}${imp('Base', 'base')}export class Sub extends Base { r = inject(Router); hook() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  s: Sub = new Sub()\n  x() { this.s.run() }`, '', imp('Sub', 'sub')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
  })
})

describe('SCOPE-10: the receiver of a call is read through !, as, parentheses, aliases, getters and destructuring', () => {
  const OTHER = comp('Other', 'app-other', BTN, `  svc = inject(Svc)\n  x() { this.svc.stay() }`, '', imp('Svc', 'svc'))
  const sel = (body: string) => ({ 'svc.ts': SVC, 'other.ts': OTHER, 'src.component.ts': comp('SrcComponent', 'app-src', BTN, body, '', imp('Svc', 'svc')) })
  const forms: [string, string][] = [
    ['plain', `  svc = inject(Svc)\n  x() { this.svc.go() }`],
    ['a non-null assertion', `  svc = inject(Svc)\n  x() { this.svc!.go() }`],
    ['a cast', `  svc = inject(Svc)\n  x() { (this.svc as Svc).go() }`],
    ['an alias', `  svc = inject(Svc)\n  x() { const s = this.svc; s.go() }`],
    ['a destructuring of this', `  svc = inject(Svc)\n  x() { const { svc } = this; svc.go() }`],
    ['a renamed destructuring of this', `  svc = inject(Svc)\n  x() { const { svc: s } = this; s.go() }`],
    ['a getter', `  private _s = inject(Svc)\n  get svc() { return this._s }\n  x() { this.svc.go() }`],
    ['an element access', `  svc = inject(Svc)\n  x() { this.svc['go']() }`],
    ['an optional field', `  svc?: Svc\n  x() { this.svc!.go() }`],
  ]
  for (const [name, body] of forms) {
    it(`${name} places the call on the caller's screen only`, () => {
      expect(edgesFrom(sel(body), '/src', true)).toEqual([[T1, 'may']])
      expect(edgesFrom(sel(body), '/other', true)).toEqual([])
    })
  }
})

describe('SCOPE-11: a static call names its class', () => {
  const svc = `${BASE_R}export class Svc { static go2(r: Router) { r.navigate(['/t1']) } }\n`
  it('ClassName.m() links to the static member', () => {
    const files = { 'svc.ts': svc, 'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  r = inject(Router)\n  x() { Svc.go2(this.r) }`, '', imp('Svc', 'svc')) }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
  })
  it('a static member of the base is reached through the subclass name', () => {
    const files = { 'svc.ts': svc, 'sub.ts': `${imp('Svc', 'svc')}export class Sub extends Svc {}\n`, 'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  r = inject(Router)\n  x() { Sub.go2(this.r) }`, '', imp('Sub', 'sub')) }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
  })
  it('a local that shadows the class name is not the class', () => {
    const files = { 'svc.ts': svc, 'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  x(Svc: { go2(r: Router): void }) { Svc.go2(inject(Router)) }`, '', imp('Svc', 'svc')) }
    expect(edgesFrom(files)).toEqual([])
  })
})

describe('SCOPE-12: a class in a component file that is not the component keeps its own scope', () => {
  const HELPER = `export class Helper { r = inject(R2); go() { this.r.navigate(['/t2']) } }\n`
  const withHelper = `import { Router as R2 } from '@angular/router'\n${HELPER}`
  it('an unused class gives a note and no edge', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', '', '') + withHelper }
    expect(edgesFrom(files)).toEqual([])
    expect(problems(files)).toEqual({ notes: 1, origins: [] })
  })
  it('a class another component injects takes that component\'s screen only', () => {
    const files = {
      'src.component.ts': comp('SrcComponent', 'app-src', '', '') + withHelper,
      'other.ts': comp('Other', 'app-other', BTN, `  h = inject(Helper)\n  x() { this.h.go() }`, '', imp('Helper', 'src.component')),
    }
    expect(edgesFrom(files)).toEqual([])
    expect(edgesFrom(files, '/other', true)).toEqual([[T2, 'may']])
  })
  it('a class the component calls takes the component\'s screen, at may', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  h = inject(Helper)\n  x() { this.h.go() }`) + withHelper }
    expect(edgesFrom(files)).toEqual([[T2, 'may']])
  })
})

/** The edges out of `from` without the scope attribution, which reads a screen's own file. */
function ownedEdgesFrom(files: Record<string, string>, from = '/src'): [string, string][] {
  const all: Record<string, string> = { 'app.routes.ts': routes(), 'fill.ts': FILL, ...files }
  const { graph } = extractGraph(inMemory(Object.fromEntries(Object.entries(all).map(([k, v]) => [`/app/${k}`, v]))), '/app')
  return graph.edges
    .filter((e) => e.from === routeId(from))
    .map((e) => [e.to, e.modality] as [string, string])
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
}

describe('D8: a member of a base class is never must, whichever file declares the base', () => {
  const both = (files: Record<string, string>): [string, string][] => {
    const owned = ownedEdgesFrom(files)
    expect(edgesFrom(files)).toEqual(owned)
    return owned
  }
  const BASE_IN_FILE = `class Base { r = inject(Router); ngOnInit() { ${NAV} } go() { ${NAV} } }\n`

  it('a plain base class of the component\'s own file gives may', () => {
    expect(both({ 'src.component.ts': comp('SrcComponent', 'app-src', '<button (click)="go()">a</button>', '', 'extends Base ', BASE_IN_FILE) })).toEqual([[T1, 'may']])
  })

  it('a base hook whose subclass override has an empty body still gives may', () => {
    expect(both({ 'src.component.ts': comp('SrcComponent', 'app-src', '', `  ngOnInit() {}`, 'extends Base ', BASE_IN_FILE) })).toEqual([[T1, 'may']])
  })

  it('an earlier hook of the base gives may and the component\'s own later hook stays must', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', '', `  ngAfterViewInit() { this.r.navigate(['/t2']) }`, 'extends Base ', `class Base { r = inject(Router); ngOnInit() { ${NAV} } }\n`) }
    expect(both(files)).toEqual([[T1, 'may'], [T2, 'must']])
  })

  it('a function of the base the later hook calls gives may too', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', '', `  ngAfterViewInit() { this.go() }`, 'extends Base ', `class Base { r = inject(Router); ngOnInit() { ${NAV} } go() { this.r.navigate(['/t2']) } }\n`) }
    expect(both(files)).toEqual([[T1, 'may'], [T2, 'may']])
  })

  it('a base class of another file gives an edge at may from the subclass screen and no note, and none without the attribution', () => {
    const files = {
      'base.ts': `${BASE_R}export class Base { r = inject(Router); go() { ${NAV} } }\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '<button (click)="go()">a</button>', '', 'extends Base ', imp('Base', 'base')),
    }
    expect(edgesFrom(files)).toEqual([[T1, 'may']])
    expect(problems(files)).toEqual({ notes: 0, origins: [] })
    expect(ownedEdgesFrom(files)).toEqual([])
  })
})

describe('D13b and R10: a directive declared beside a component is not that component', () => {
  const D = (body: string, deco = `selector: '[d]', standalone: true`) => `@Directive({ ${deco} })\nexport class D { r = inject(Router); ${body} }\n`
  const unused = (dir: string) => ({ 'src.component.ts': comp('SrcComponent', 'app-src', '', '') + dir })

  it('an unused directive whose constructor navigates gives the screen no edge', () => {
    expect(ownedEdgesFrom(unused(D(`constructor() { this.r.navigate(['/t1']) }`)))).toEqual([])
    expect(edgesFrom(unused(D(`constructor() { this.r.navigate(['/t1']) }`)))).toEqual([])
  })

  it('an unused directive is an unplaced component of its own, so its navigation is anchored there at may', () => {
    const { graph } = graphOf(unused(D(`constructor() { this.r.navigate(['/t1']) }`)))
    expect(graph.edges.filter((e) => e.from !== routeId('/src') && e.to === T1).map((e) => [graph.nodes.find((n) => n.id === e.from)?.label, e.modality])).toEqual([['unplaced origin: D', 'may']])
  })

  it('an unused directive whose host listener navigates gives the screen no edge', () => {
    const dir = D(`go() { this.r.navigate(['/t1']) }`, `selector: '[d]', standalone: true, host: { '(click)': 'go()' }`)
    expect(ownedEdgesFrom(unused(dir))).toEqual([])
    expect(edgesFrom(unused(dir))).toEqual([])
  })

  it('a directive the component imports and uses is placed by its selector, as when it is declared in its own file', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', '<p d>x</p>', '', '', '', 'D') + D(`constructor() { this.r.navigate(['/t1']) }`) }
    expect(ownedEdgesFrom(files)).toEqual([])
    expect(edgesFrom(files)).toEqual([[T1, 'must']])
  })
})

/** A file with FirstComponent (no navigation of its own) and SecondComponent, routed or nested. */
describe('D13b and KNOWN-MULTI: every component of a file has its own template, selector and members', () => {
  const T3 = routeId('/t3')
  const twoFile = (first: string, second: string, tail = '') =>
    `${CORE}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'p-first', standalone: true, template: \`${first}\` })\nexport class FirstComponent {\n${tail}}\n@Component({ selector: 'p-second', standalone: true, imports: [RouterLink], template: \`${second}\` })\nexport class SecondComponent {\n  r = inject(Router)\n`
  const routed = (second: string, body = '', extra = '') =>
    ({ 'two.ts': `${twoFile('', second)}${body}}\n${extra}`, 'app.routes.ts': routes().replace("import { SrcComponent } from './src.component'", "import { SrcComponent } from './src.component'\nimport { SecondComponent } from './two'").replace("  { path: 't1'", "  { path: 'two', component: SecondComponent },\n  { path: 't1'"), 'src.component.ts': comp('SrcComponent', 'app-src', '', '') })

  it('a route that names the second component reads the second component\'s template', () => {
    expect(ownedEdgesFrom(routed('<a routerLink="/t1">x</a>'), '/two')).toEqual([[T1, 'must']])
    expect(edgesFrom(routed('<a routerLink="/t1">x</a>'), '/two')).toEqual([[T1, 'must']])
  })

  it('a handler the second component\'s template binds is a handler, so its navigation is must', () => {
    const files = routed('<button (click)="go()">x</button>', `  go() { this.r.navigate(['/t1']) }\n`)
    expect(ownedEdgesFrom(files, '/two')).toEqual([[T1, 'must']])
    expect(edgesFrom(files, '/two')).toEqual([[T1, 'must']])
  })

  it('a host listener of the second component is a handler, and the first component\'s screen has no edge from it', () => {
    const files = routed('', `  fire() { this.r.navigate(['/t1']) }\n`)
    files['two.ts'] = files['two.ts']!.replace(`selector: 'p-second', standalone: true,`, `selector: 'p-second', standalone: true, host: { '(click)': 'fire()' },`)
    expect(ownedEdgesFrom(files, '/two')).toEqual([[T1, 'must']])
    expect(ownedEdgesFrom(files, '/src')).toEqual([])
  })

  it('a template field is read from the class whose template it is, not from the first component of the file', () => {
    const files = routed('<a [routerLink]="dest">x</a>', `  readonly dest = '/t2'\n`)
    files['two.ts'] = files['two.ts']!.replace('export class FirstComponent {\n}', `export class FirstComponent {\n  readonly dest = '/t1'\n}`)
    expect(ownedEdgesFrom(files, '/two')).toEqual([[T2, 'must']])
    expect(edgesFrom(files, '/two')).toEqual([[T2, 'must']])
  })

  it('a template field only the first component declares is not read for the second component', () => {
    const files = routed('<a [routerLink]="dest">x</a>')
    files['two.ts'] = files['two.ts']!.replace('export class FirstComponent {\n}', `export class FirstComponent {\n  readonly dest = '/t1'\n}`)
    expect(ownedEdgesFrom(files, '/two')).toEqual([['u_n_two', 'unknown']])
    expect(edgesFrom(files, '/two')).toEqual([['u_n_two', 'unknown']])
  })

  it('a component nested by its selector takes the screens of the template that places it, not the first component of its file', () => {
    const files = {
      'two.ts': `${twoFile('', '<a routerLink="/t2">x</a>')}}\n`.replace('selector: \'p-second\'', 'selector: \'p-b\''),
      'src.component.ts': comp('SrcComponent', 'app-src', '<p-b/>', '', '', imp('SecondComponent', 'two'), 'SecondComponent'),
    }
    expect(edgesFrom(files)).toEqual([[T2, 'must']])
  })

  it('a component of the file nothing places keeps its own navigation off every screen of the file', () => {
    const files = {
      'two.ts': `${twoFile('', '')}  go() { this.r.navigate(['/t3']) }\n}\n`,
      'src.component.ts': comp('SrcComponent', 'app-src', '', ''),
    }
    expect(edgesFrom(files)).toEqual([])
    expect(problems(files).origins).toEqual(['unplaced origin: SecondComponent'])
    expect(T3).toBe(routeId('/t3'))
  })
})

describe('G20: a name is recognised by its binding, not its spelling', () => {
  it('a decorator called Component that is not Angular\'s makes no component, so its navigation has no scope and no unplaced origin', () => {
    const fake = `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nfunction Component(a: unknown) { return (c: unknown) => c }\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-fake', template: '' })\nexport class Fake { r = inject(Router); ngOnInit() { ${NAV} } }\n`
    const files = { 'fake.ts': fake, 'src.component.ts': comp('SrcComponent', 'app-src', '', '') }
    expect(edgesFrom(files)).toEqual([])
    expect(problems(files)).toEqual({ notes: 1, origins: [] })
  })

  it('an inject that is not Angular\'s types no field, so the call falls to the join over every injector of the class', () => {
    const files = {
      'svc.ts': SVC,
      'other.ts': comp('Other', 'app-other', BTN, `  svc = inject(Svc)\n  x() { this.svc.stay() }`, '', imp('Svc', 'svc')),
      'src.component.ts': `${comp('SrcComponent', 'app-src', BTN, `  svc = inject(Svc)\n  x() { this.svc.go() }`, '', imp('Svc', 'svc')).replace("import { Component, Directive, inject } from '@angular/core'", "import { Component, Directive } from '@angular/core'\\nfunction inject<T>(t: new () => T): T { return new t() }")}`,
    }
    expect(edgesFrom(files, '/src', true)).toEqual([[T1, 'may']])
    expect(edgesFrom(files, '/other', true)).toEqual([[T1, 'may']])
  })
})

/** Both readings of one screen, which the tests below pin to the same exact list unless a mode is given. */
const modes = (files: Record<string, string>, from = '/src'): { def: [string, string][]; attr: [string, string][] } => ({ def: ownedEdgesFrom(files, from), attr: edgesFrom(files, from) })
/** The routes of a test whose screens are named by `rows`, with `imports` for the classes they name. */
const routesOf = (rows: string, imports: string) => `import { Routes } from '@angular/router'\n${imports}\nimport { F1, F2, F3 } from './fill'\nexport const routes: Routes = [\n${rows}\n  { path: 't1', component: F1 }, { path: 't2', component: F2 }, { path: 't3', component: F3 },\n]\n`

describe('final gate I1: a field read inside a method is read from the class around the call', () => {
  const two = (secondBody: string, firstBody: string) =>
    `${CORE}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'p-a', standalone: true, template: '' })\nexport class FirstComponent {\n${firstBody}\n}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'p-b', standalone: true, template: \`${BTN.replace('x()', 'go()')}\` })\nexport class SecondComponent {\n  r = inject(Router)\n${secondBody}\n}\n`
  const GO = `  readonly dest = '/t1'\n  go() { this.r.navigate([this.dest]) }`
  const viaSecond = (firstBody: string, extra = '') => ({ 'app.routes.ts': routesOf(`  { path: 'src', component: SecondComponent },${extra}`, `import { SecondComponent, FirstComponent } from './two'`), 'two.ts': two(GO, firstBody) })

  it('the first component declaring the same field with another value does not give the second one a must edge', () => {
    const f = viaSecond(`  readonly dest = '/t2'`)
    expect(modes(f)).toEqual({ def: [[T1, 'must']], attr: [[T1, 'must']] })
  })
  it('the first component routed too keeps its own value off the second one', () => {
    const f = viaSecond(`  readonly dest = '/t2'`, `\n  { path: 'a', component: FirstComponent },`)
    expect(modes(f)).toEqual({ def: [[T1, 'must']], attr: [[T1, 'must']] })
    expect(modes(f, '/a')).toEqual({ def: [], attr: [] })
  })
  it('the first component not declaring the field leaves the second one must', () => {
    expect(modes(viaSecond(''))).toEqual({ def: [[T1, 'must']], attr: [[T1, 'must']] })
  })
})

describe('final gate I2: a decorated class of the file is placed by its own route or selector, never owned by name', () => {
  const NG = `import { NgIf } from '@angular/common'\n`
  const BC = `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-b', standalone: true, template: '' })\nexport class BComponent { constructor(r: Router) { r.navigate(['/t1']) } }\n`
  const BC_HOST = `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-b', standalone: true, host: { '(click)': 'fire()' }, template: '' })\nexport class BComponent { r = inject(Router); fire() { this.r.navigate(['/t1']) } }\n`
  const BC_HL = `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-b', standalone: true, template: '' })\nexport class BComponent { r = inject(Router); @HostListener('click') fire() { this.r.navigate(['/t1']) } }\n`
  const BC_TPL = `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-b', standalone: true, template: '<button (click)="fire()">b</button>' })\nexport class BComponent { r = inject(Router); fire() { this.r.navigate(['/t1']) } }\n`
  const XD = `@Directive({ selector: '[appX]', standalone: true })\nexport class XDir { constructor(r: Router) { r.navigate(['/t1']) } }\n`
  const XD_HL = `@Directive({ selector: '[appX]', standalone: true })\nexport class XDir { r = inject(Router); @HostListener('click') fire() { this.r.navigate(['/t1']) } }\n`
  const src = (pre: string, imports: string, tpl: string, body = '') => ({ 'src.component.ts': comp('SrcComponent', 'app-src', tpl, body, '', `import { HostListener } from '@angular/core'\n${NG}${pre}`, imports) })
  const none = { def: [], attr: [] }

  it('a component the owner only imports gives it no edge', () => expect(modes(src(BC, 'BComponent', '<p>x</p>'))).toEqual(none))
  it('a component the owner only names in code gives it no edge', () => expect(modes(src(BC, '', '<p>x</p>', '  x = BComponent'))).toEqual(none))
  it('a directive the owner imports and does not apply gives it no edge', () => expect(modes(src(XD, 'XDir', '<p>x</p>'))).toEqual(none))
  it('a host metadata handler of a component only imported gives no edge', () => expect(modes(src(BC_HOST, 'BComponent', '<p>x</p>'))).toEqual(none))
  it('a host listener of a component only imported gives no edge', () => expect(modes(src(BC_HL, 'BComponent', '<p>x</p>'))).toEqual(none))
  it('a template handler of a component only imported gives no edge', () => expect(modes(src(BC_TPL, 'BComponent', '<p>x</p>'))).toEqual(none))
  it('a host listener of a directive imported and not applied gives no edge', () => expect(modes(src(XD_HL, 'XDir', '<p>x</p>'))).toEqual(none))
  it('a component named in code with a host handler gives no edge', () => expect(modes(src(BC_HOST, '', '<p>x</p>', '  k = BComponent'))).toEqual(none))
  it('a directive applied is placed by its selector: must with attribution, no edge without', () => {
    expect(modes(src(XD, 'XDir', '<p appX>x</p>'))).toEqual({ def: [], attr: [[T1, 'must']] })
  })
  it('a directive applied under a template condition that is false is may', () => {
    expect(modes(src(XD, 'XDir, NgIf', '<p *ngIf="false" appX>x</p>'))).toEqual({ def: [], attr: [[T1, 'may']] })
  })
})

describe('final gate I3: an ancestor of the owner is never owned, however else the owner names it', () => {
  const BASE = `class Base { r = inject(Router); ngOnInit() { ${NAV} } }\n`
  const sub = (body: string) => ({ 'src.component.ts': comp('SrcComponent', 'app-src', '', body, 'extends Base ', BASE) })
  const may = { def: [[T1, 'may']], attr: [[T1, 'may']] }
  it('control: the plain base is may', () => expect(modes(sub(''))).toEqual(may))
  it('a type annotation naming the base', () => expect(modes(sub('  x?: Base'))).toEqual(may))
  it('a parameter type naming the base', () => expect(modes(sub('  f(b: Base) { return b }'))).toEqual(may))
  it('an instanceof naming the base', () => expect(modes(sub('  f(o: object) { return o instanceof Base }'))).toEqual(may))
})

describe('final gate I4: a helper class of the file takes a scope only through what runs it', () => {
  const HELPER = `class Helper { r = inject(Router); constructor() { this.r.navigate(['/t1']) } static s() {} go() { this.r.navigate(['/t2']) } }\n`
  const use = (body: string) => ({ 'src.component.ts': comp('SrcComponent', 'app-src', '', body, '', HELPER) })
  const none = { def: [], attr: [] }
  it('control: an unused helper gives a note and no edge', () => {
    expect(modes(use(''))).toEqual(none)
    expect(problems(use(''))).toEqual({ notes: 1, origins: [] })
  })
  it('a helper the component only types', () => {
    expect(modes(use('  h?: Helper'))).toEqual(none)
    expect(problems(use('  h?: Helper'))).toEqual({ notes: 1, origins: [] })
  })
  it('a helper built in a method the reader finds no caller of: not the component\'s own, placed by the call graph at may (G36)', () => {
    expect(modes(use('  never() { return new Helper() }'))).toEqual({ def: [], attr: [[T1, 'may']] })
    expect(problems(use('  never() { return new Helper() }'))).toEqual({ notes: 1, origins: [] })
  })
  it('a helper whose static member is called gives its constructor and instance members no edge', () => {
    expect(modes(use('  ngOnInit() { Helper.s() }'))).toEqual(none)
    expect(problems(use('  ngOnInit() { Helper.s() }'))).toEqual({ notes: 1, origins: [] })
  })
  it('a helper built under a condition is may', () => {
    const f = use('  h?: Helper\n  ngOnInit() { if (Math.random() > 0.5) { this.h = new Helper() } }')
    expect(modes(f)).toEqual({ def: [[T1, 'may'], [T2, 'may']], attr: [[T1, 'may'], [T2, 'may']] })
  })
  it('a helper built by a field initializer runs its constructor: must, and its other member may', () => {
    expect(modes(use('  h = new Helper()'))).toEqual({ def: [[T1, 'must'], [T2, 'may']], attr: [[T1, 'must'], [T2, 'may']] })
  })
})

describe('final gate I5: a route names its component by binding, whichever form it takes', () => {
  const TWO = `${CORE}@Component({ selector: 'app-a', standalone: true, imports: [RouterLink], template: '<a routerLink="/t1">a</a>' })\nexport class AComponent {}\n@Component({ selector: 'app-b', standalone: true, imports: [RouterLink], template: '<a routerLink="/t2">b</a>' })\nexport class BComponent {}\n`
  const TWO_EMPTY_A = TWO.replace(`'<a routerLink="/t1">a</a>'`, `''`)
  const at = (rows: string, imports = '', two = TWO) => ({ 'app.routes.ts': routesOf(rows, imports), 'two.ts': two })
  const must = (to: string) => ({ def: [[to, 'must']], attr: [[to, 'must']] })
  it('control: component: BComponent', () => expect(modes(at(`  { path: 'b', component: BComponent },`, `import { BComponent } from './two'`), '/b')).toEqual(must(T2)))
  it('an aliased import', () => expect(modes(at(`  { path: 'b', component: Alias },`, `import { BComponent as Alias } from './two'`), '/b')).toEqual(must(T2)))
  it('a lazy loadComponent naming the second component', () => {
    expect(modes(at(`  { path: 'b', loadComponent: () => import('./two').then(m => m.BComponent) },`), '/b')).toEqual(must(T2))
  })
  it('a lazy loadComponent with a destructured parameter', () => {
    expect(modes(at(`  { path: 'b', loadComponent: () => import('./two').then(({ BComponent }) => BComponent) },`), '/b')).toEqual(must(T2))
  })
  it('a lazy loadComponent naming the second component when the first has no navigation', () => {
    expect(modes(at(`  { path: 'src', loadComponent: () => import('./two').then(m => m.BComponent) },`, '', TWO_EMPTY_A))).toEqual(must(T2))
  })
  it('a lazy loadComponent naming the first leaves the second unplaced', () => {
    const f = at(`  { path: 'a', loadComponent: () => import('./two').then(m => m.AComponent) },`)
    expect(modes(f, '/a')).toEqual(must(T1))
    expect(problems(f).origins).toEqual(['unplaced origin: BComponent'])
  })
})

describe('final gate I7: a decorator is recognised by its binding in every reader', () => {
  it('a component whose Component decorator is imported under another name is read with its inline template', () => {
    const files = { 'src.component.ts': `import { Component as Ng } from '@angular/core'\nimport { RouterLink } from '@angular/router'\n@Ng({ selector: 'app-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/t1">x</a>' })\nexport class SrcComponent {}\n` }
    expect(modes(files)).toEqual({ def: [[T1, 'must']], attr: [[T1, 'must']] })
  })
})

describe('final gate 2 FG2-1/FG2-2: a called method is read from the class that reads it, and never through a base', () => {
  const two = (secondBody: string, firstBody: string, tpl: string) =>
    `${CORE}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'p-a', standalone: true, template: '' })\nexport class FirstComponent {\n${firstBody}\n}\n@Component({ selector: 'p-b', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class SecondComponent {\n  r = inject(Router)\n${secondBody}\n}\n`
  const viaSecond = (body: string, firstBody: string, tpl: string) => ({ 'app.routes.ts': routesOf(`  { path: 'src', component: SecondComponent },`, `import { SecondComponent } from './two'`), 'two.ts': two(body, firstBody, tpl) })
  const OWN = `  dest() { return '/t1' }`
  const OTHER = `  dest() { return '/t2' }`
  const MUST = { def: [[T1, 'must']], attr: [[T1, 'must']] }

  it('a template call takes the second component own method, not the first', () => {
    expect(modes(viaSecond(OWN, OTHER, '<a [routerLink]="dest()">x</a>'))).toEqual(MUST)
  })
  it('a template this call takes the second component own method, not the first', () => {
    expect(modes(viaSecond(OWN, OTHER, '<a [routerLink]="this.dest()">x</a>'))).toEqual(MUST)
  })
  it('a control without a method in the first component stays must', () => {
    expect(modes(viaSecond(OWN, '', '<a [routerLink]="dest()">x</a>'))).toEqual(MUST)
  })
  it('a handler this call takes the second component own method, not the first', () => {
    expect(modes(viaSecond(`${OWN}\n  go() { this.r.navigateByUrl(this.dest()) }`, OTHER, BTN.replace('x()', 'go()')))).toEqual(MUST)
  })
  it('a method of an unrelated class in the file is not read', () => {
    const f = { 'app.routes.ts': routesOf(`  { path: 'src', component: SrcComponent },`, `import { SrcComponent } from './src.component'`), 'src.component.ts': `${CORE}export class Other { dest() { return '/t2' } }\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'p-s', standalone: true, template: \`${BTN.replace('x()', 'go()')}\` })\nexport class SrcComponent {\n  r = inject(Router)\n  dest() { return '/t1' }\n  go() { this.r.navigateByUrl(this.dest()) }\n}\n` }
    expect(modes(f)).toEqual(MUST)
  })
  it('a call on another receiver is not the reading class method', () => {
    const f = { 'app.routes.ts': routesOf(`  { path: 'src', component: SrcComponent },`, `import { SrcComponent } from './src.component'`), 'src.component.ts': `${CORE}export class Other { dest() { return '/t2' } }\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'p-s', standalone: true, template: \`${BTN.replace('x()', 'go()')}\` })\nexport class SrcComponent {\n  r = inject(Router)\n  o = new Other()\n  dest() { return '/t1' }\n  go() { this.r.navigateByUrl(this.o.dest()) }\n}\n` }
    expect(modes(f)).toEqual(UNK_SRC)
  })
  it('a subclass override of the method keeps the edge from being must', () => {
    const f = { 'app.routes.ts': routesOf(`  { path: 'src', component: SrcComponent },`, `import { SrcComponent } from './src.component'`), 'src.component.ts': `${CORE}@Component({ selector: 'p-s', standalone: true, imports: [RouterLink], template: '<a [routerLink]="dest()">x</a>' })\nexport class SrcComponent {\n  dest() { return '/t1' }\n}\nexport class Sub extends SrcComponent {\n  override dest() { return '/t2' }\n}\n` }
    expect(modes(f)).toEqual(UNK_SRC)
  })

  const inherit = (srcBody: string, tpl: string, baseKind: 'tpl' | 'ts') => ({
    'app.routes.ts': routesOf(`  { path: 'src', component: SrcComponent },`, `import { SrcComponent } from './src.component'`),
    'src.component.ts': `${CORE}export class Base {\n  dest() { return '/t1' }\n}\n@Component({ selector: 'p-s', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class SrcComponent extends Base {\n  r = inject(Router)\n${srcBody}\n}\n`,
    kind: baseKind,
  } as Record<string, string>)
  const strip = (f: Record<string, string>) => { const { kind: _k, ...rest } = f; return rest }

  it('a template call of a method only the base declares gives no value', () => {
    const f = strip(inherit('', '<a [routerLink]="dest()">x</a>', 'tpl'))
    expect(modes(f)).toEqual({ def: [['u_n_src', 'unknown']], attr: [['u_n_src', 'unknown']] })
  })
  it('a template call of a method the component overrides reads the override', () => {
    const f = strip(inherit(`  dest() { return '/t2' }`, '<a [routerLink]="dest()">x</a>', 'tpl'))
    expect(modes(f)).toEqual({ def: [[T2, 'must']], attr: [[T2, 'must']] })
  })
  it('a handler call of a method only the base declares gives no value', () => {
    const f = strip(inherit(`  go() { this.r.navigateByUrl(this.dest()) }`, BTN.replace('x()', 'go()'), 'ts'))
    expect(modes(f)).toEqual({ def: [['u_n_src', 'unknown']], attr: [['u_n_src', 'unknown']] })
  })
  it('a handler call of a method the component overrides reads the override', () => {
    const f = strip(inherit(`  dest() { return '/t2' }\n  go() { this.r.navigateByUrl(this.dest()) }`, BTN.replace('x()', 'go()'), 'ts'))
    expect(modes(f)).toEqual({ def: [[T2, 'must']], attr: [[T2, 'must']] })
  })
})

describe('final gate 2 FG2-3: metadata decorators are read by binding in the provider and input checks', () => {
  const PROV = `{ provide: ActivatedRoute, useFactory: () => inject(ActivatedRoute, { skipSelf: true }).parent }`
  const rel = (deco: string, imp: string, meta: string) => `import { ${imp}, inject } from '@angular/core'\nimport { Router, ActivatedRoute } from '@angular/router'\n@${deco}({ selector: 'app-a', standalone: true, ${meta} template: '<button (click)="go()">g</button>' })\nexport class AComponent { protected router = inject(Router); protected route = inject(ActivatedRoute)\n  go() { this.router.navigate(['../b'], { relativeTo: this.route }) } }\n`
  const nested = (a: string) => ({
    'app.routes.ts': `import { Routes } from '@angular/router'\nimport { PComponent } from './p.component'\nimport { AComponent } from './a.component'\nimport { BComponent } from './b.component'\nexport const routes: Routes = [\n  { path: 'p/:id', component: PComponent, children: [ { path: 'a', component: AComponent }, { path: 'b', component: BComponent } ] },\n]\n`,
    'p.component.ts': `import { Component } from '@angular/core'\nimport { RouterOutlet } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ selector: 'app-p', standalone: true, imports: [RouterLink, RouterOutlet], template: '<router-outlet />' })\nexport class PComponent {}\n`,
    'b.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-b', standalone: true, template: '' })\nexport class BComponent {}\n`,
    'a.component.ts': a,
  })
  const relEdges = (a: string) => modes(nested(a), '/p/:id/a')
  const FROM = routeId('/p/:id/b')
  it('a providers entry on an aliased Component keeps the relative navigation at may, as the plain spelling does', () => {
    const plain = relEdges(rel('Component', 'Component', `providers: [${PROV}],`))
    const alias = relEdges(rel('Ng', 'Component as Ng', `providers: [${PROV}],`))
    expect(plain).toEqual({ def: [[FROM, 'may']], attr: [[FROM, 'may']] })
    expect(alias).toEqual(plain)
  })
  it('an aliased Component without providers stays must', () => {
    expect(relEdges(rel('Ng', 'Component as Ng', ''))).toEqual({ def: [[FROM, 'must']], attr: [[FROM, 'must']] })
  })

  const R = `import { Routes } from '@angular/router'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [ { path: 'src', component: SrcComponent }, { path: 't1', component: F1 } ]\n`
  const inp = (deco: string, imp: string) => `import { ${imp}, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@${deco}({ selector: 'app-src', standalone: true, inputs: ['dest'], template: '<button (click)="go()">x</button>' })\nexport class SrcComponent { r = inject(Router); readonly dest: string = '/t1'; go() { this.r.navigateByUrl(this.dest) } }\n`
  it('an inputs entry on an aliased Component makes the field unreadable, as the plain spelling does', () => {
    const files = (s: string) => ({ 'src.component.ts': s })
    const plain = modes(files(inp('Component', 'Component')))
    const alias = modes(files(inp('Ng', 'Component as Ng')))
    expect(plain).toEqual(UNK_SRC)
    expect(alias).toEqual(plain)
  })
  it('an aliased HostListener is a handler, so its navigation is must', () => {
    const f = { 'src.component.ts': `import { Component, HostListener as HL, inject } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-src', standalone: true, template: '' })\nexport class SrcComponent { r = inject(Router); @HL('window:keydown') go() { this.r.navigateByUrl('/t1') } }\n` }
    expect(modes(f)).toEqual({ def: [[T1, 'must']], attr: [[T1, 'must']] })
  })
})

describe('final gate 3 LM3: a loader that yields the module default takes the default-exported class', () => {
  const A = `@Component({ selector: 'app-a', standalone: true, imports: [RouterLink], template: '<a routerLink="/t1">a</a>' })\n`
  const B = `@Component({ selector: 'app-b', standalone: true, imports: [RouterLink], template: '<a routerLink="/t2">b</a>' })\n`
  const at = (loader: string, two: string) => ({ 'app.routes.ts': routesOf(`  { path: 'src', loadComponent: ${loader} },`, ''), 'two.ts': `${CORE}${two}` })
  const must = (to: string) => ({ def: [[to, 'must']], attr: [[to, 'must']] })
  const FIRST_DEFAULT = `${A}export default class AComponent {}\n${B}export class BComponent {}\n`
  const SECOND_DEFAULT = `${A}export class AComponent {}\n${B}export default class BComponent {}\n`
  const BIND_DEFAULT = `${A}class AComponent {}\n${B}class BComponent {}\nexport default BComponent\n`
  it('a bare import takes the first class when that is the default export', () => expect(modes(at(`() => import('./two')`, FIRST_DEFAULT))).toEqual(must(T1)))
  it('.then(m => m.default) takes the first class when that is the default export', () => expect(modes(at(`() => import('./two').then(m => m.default)`, FIRST_DEFAULT))).toEqual(must(T1)))
  it('a bare import takes the second class when that is the default export, and the first is unplaced', () => {
    const f = at(`() => import('./two')`, SECOND_DEFAULT)
    expect(modes(f)).toEqual(must(T2))
    expect(problems(f)).toEqual({ notes: 0, origins: ['unplaced origin: AComponent'] })
  })
  it('export default X names the class by its binding', () => expect(modes(at(`() => import('./two')`, BIND_DEFAULT))).toEqual(must(T2)))
  it('(await import()).default takes the default-exported class', () => expect(modes(at(`async () => (await import('./two')).default`, SECOND_DEFAULT))).toEqual(must(T2)))
  it('m[\'BComponent\'] reads like m.BComponent', () => expect(modes(at(`() => import('./two').then(m => m['BComponent'])`, FIRST_DEFAULT))).toEqual(must(T2)))
})

describe('final gate 3 MUST-R3-1: a class in a component file that a component injects takes that component\'s screens', () => {
  const SV = (deco: string) => `${deco}export class Svc {\n  r = inject(Router)\n  constructor() { this.r.navigate(['/t1']) }\n}\n`
  const DECO = `@Injectable({ providedIn: 'root' })\n`
  const pre = (deco: string) => `import { Injectable } from '@angular/core'\n${SV(deco)}`
  const may = { def: [], attr: [[T1, 'may']] }
  it('a decorated same-file class with a constructor navigation, injected by a field', () => {
    const f = { 'src.component.ts': comp('SrcComponent', 'app-src', '<p>x</p>', '  s = inject(Svc)', '', pre(DECO)) }
    expect(modes(f)).toEqual(may)
    expect(problems(f)).toEqual({ notes: 0, origins: [] })
  })
  it('a decorated same-file class injected by a constructor parameter', () => {
    const f = { 'src.component.ts': comp('SrcComponent', 'app-src', '<p>x</p>', '  constructor(private s: Svc) {}', '', pre(DECO)) }
    expect(modes(f)).toEqual(may)
  })
  it('an undecorated same-file class injected by a field', () => {
    const f = { 'src.component.ts': comp('SrcComponent', 'app-src', '<p>x</p>', '  s = inject(Svc)', '', pre('')) }
    expect(modes(f)).toEqual(may)
  })
  it('equal to the same class in a file of its own', () => {
    const f = { 'svc.ts': `${CORE}import { Injectable } from '@angular/core'\n${SV(DECO)}`, 'src.component.ts': comp('SrcComponent', 'app-src', '<p>x</p>', '  s = inject(Svc)', '', imp('Svc', 'svc')) }
    expect(modes(f)).toEqual(may)
  })
  it('a class in the routed component\'s file injected by another component takes that screen only', () => {
    const f = {
      'src.component.ts': `${CORE}${SV('')}${comp('SrcComponent', 'app-src', '<p>x</p>', '', '', '').replace(CORE, '')}`,
      'other.ts': comp('Other', 'app-other', '<p>o</p>', '  h = inject(Svc)', '', imp('Svc', 'src.component')),
    }
    expect(edgesFrom(f, '/src', true)).toEqual([])
    expect(edgesFrom(f, '/other', true)).toEqual([[T1, 'may']])
    expect(problems(f, true)).toEqual({ notes: 0, origins: [] })
  })
})

describe('final gate 3 L1: a member of an unplaced component that the call graph places gets the placing screens', () => {
  it('an injected component the routes do not place', () => {
    const one = `${CORE}import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'app-one', standalone: true, template: '' })\nexport class OneComponent { r = inject(Router); go() { this.r.navigate(['/t1']) } }\n`
    const f = { 'one.ts': one, 'src.component.ts': comp('SrcComponent', 'app-src', BTN, `  o = inject(OneComponent)\n  x() { this.o.go() }`, '', imp('OneComponent', 'one')) }
    expect(edgesFrom(f)).toEqual([[T1, 'may']])
    expect(problems(f)).toEqual({ notes: 0, origins: [] })
  })
})

describe('final gate 4 MH-1: a same-file candidate the parent imports narrows an ambiguous selector', () => {
  const strip = (s: string) => s.replace(CORE, '')
  const ambiguous = (kind: 'element' | 'attribute') => {
    const sel = kind === 'element' ? 'a-2' : '[appX]'
    const tpl = kind === 'element' ? '<a-2></a-2>' : '<div appX></div>'
    const child = (cls: string, to: string) =>
      kind === 'element'
        ? strip(comp(cls, sel, `<a routerLink="${to}">b</a>`))
        : `@Directive({ selector: '${sel}', standalone: true })\nexport class ${cls} { r = inject(Router); constructor() { this.r.navigate(['${to}']) } }\n`
    return { 'src.component.ts': comp('SrcComponent', 'app-src', tpl, '', '', '', 'SecondComponent') + child('SecondComponent', '/t1') + child('ThirdComponent', '/t2') }
  }
  for (const kind of ['element', 'attribute'] as const) {
    it(`two same-file ${kind} candidates, only one imported: the imported one alone`, () => {
      const f = ambiguous(kind)
      const { soundiness } = graphOf(f)
      expect(edgesFrom(f)).toEqual([[T1, 'must']])
      expect(ownedEdgesFrom(f)).toEqual([])
      expect(soundiness.filter((n) => n.kind === 'ambiguous-selector')).toEqual([])
      expect(problems(f).origins).toEqual(['unplaced origin: ThirdComponent'])
    })
  }
})

describe('final gate 4 R4A-2: a same-file ancestor of a constructed helper is read with the component at may', () => {
  const both = (f: Record<string, string>) => {
    expect(ownedEdgesFrom(f)).toEqual([[T1, 'may']])
    expect(edgesFrom(f)).toEqual([[T1, 'may']])
    expect(problems(f)).toEqual({ notes: 0, origins: [] })
  }
  const pre = (b: string) => `class B2 { r = inject(Router); ${b} }\nclass Helper extends B2 { }`
  it('a method the helper inherits', () => both({ 'src.component.ts': comp('SrcComponent', 'app-src', '', `  ngOnInit() { new Helper().run() }`, '', pre(`run() { this.r.navigate(['/t1']) }`)) }))
  it('a base constructor the helper inherits', () => both({ 'src.component.ts': comp('SrcComponent', 'app-src', '', `  ngOnInit() { new Helper() }`, '', pre(`constructor() { this.r.navigate(['/t1']) }`)) }))
  it('a field helper whose base method is called', () => both({ 'src.component.ts': comp('SrcComponent', 'app-src', '', `  h = new Helper()\n  ngOnInit() { this.h.run() }`, '', pre(`run() { this.r.navigate(['/t1']) }`)) }))
})

describe('final gate 4 FG4-1: only an Angular decorator makes the framework run a hook', () => {
  it('a project decorator on a constructed helper leaves its hook at may, like the undecorated one', () => {
    const dec = `function Mark(): ClassDecorator { return () => {} }\n`
    const f = { 'src.component.ts': comp('SrcComponent', 'app-src', '', `  s = new Helper()`, '', `${dec}@Mark() class Helper { r = inject(Router); ngOnInit() { this.r.navigate(['/t1']) } }`) }
    expect(ownedEdgesFrom(f)).toEqual([[T1, 'may']])
    expect(edgesFrom(f)).toEqual([[T1, 'may']])
  })
})

/** Every edge out of `from` over a whole application of `files` (paths under /app), as sorted [destination, modality] pairs, in default and attribution mode. */
function bothModes(files: Record<string, string>, from: string): [string, string][][] {
  const project = () => inMemory(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/app/${k}`, v])))
  return [false, true].map((attribution) =>
    extractGraph(project(), '/app', attribution ? { attribution: true } : {}).graph.edges
      .filter((e) => e.from === routeId(from))
      .map((e) => [e.to, e.modality] as [string, string])
      .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1])))
}

describe('final gate 5: the outlet condition is read per component of a multi-component file', () => {
  const ABOUT = routeId('/about')
  const aboutFile = `import { Component } from '@angular/core'\n@Component({ selector: 'ab', standalone: true, template: '' }) export class AboutComponent {}\n`
  const link = `<a routerLink="/about">go</a>`
  const cmp = (cls: string, sel: string, tpl: string) => `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: '${sel}', standalone: true, template: \`${tpl}\` })\nexport class ${cls} { show = true }\n`
  const head = `import { Component } from '@angular/core'\nimport { RouterLink, RouterOutlet } from '@angular/router'\n`
  const twoFile = head + cmp('FirstComponent', 'p-a', '<router-outlet></router-outlet>') + cmp('SecondComponent', 'p-b', '@if (show) { <router-outlet></router-outlet> }')
  const childFile = head + `@Component({ selector: 'ch', standalone: true, imports: [RouterLink], template: \`${link}\` })\nexport class ChildComponent {}\n`

  it('a parent placing the second component, whose outlet is under @if, gives a may edge below', () => {
    const files = {
      'about.ts': aboutFile,
      'two.ts': twoFile,
      'child.ts': childFile,
      'parent.ts': head + `import { SecondComponent } from './two'\nimport { RouterLink } from '@angular/router'; @Component({ selector: 'par', standalone: true, imports: [RouterLink, SecondComponent], template: '<p-b></p-b>' })\nexport class ParentComponent {}\n`,
      'app.routes.ts': `import { Routes } from '@angular/router'\nimport { ParentComponent } from './parent'\nimport { ChildComponent } from './child'\nimport { AboutComponent } from './about'\nexport const routes: Routes = [{ path: 'par', component: ParentComponent, children: [{ path: 'c', component: ChildComponent }] }, { path: 'about', component: AboutComponent }]\n`,
    }
    expect(bothModes(files, '/par/c')).toEqual([[[ABOUT, 'may']], [[ABOUT, 'may']]])
  })

  it('a route naming the second component, whose outlet is under @if, gives a may edge below', () => {
    const files = {
      'about.ts': aboutFile,
      'two.ts': twoFile,
      'child.ts': childFile,
      'app.routes.ts': `import { Routes } from '@angular/router'\nimport { SecondComponent } from './two'\nimport { ChildComponent } from './child'\nimport { AboutComponent } from './about'\nexport const routes: Routes = [{ path: 'two', component: SecondComponent, children: [{ path: 'c', component: ChildComponent }] }, { path: 'about', component: AboutComponent }]\n`,
    }
    expect(bothModes(files, '/two/c')).toEqual([[[ABOUT, 'may']], [[ABOUT, 'may']]])
  })

  it('a parent and a child route naming two components of one file: the parent outlet under @if gives may', () => {
    const files = {
      'about.ts': aboutFile,
      'two.ts': head + cmp('FirstComponent', 'p-a', '@if (show) { <router-outlet></router-outlet> }') + `@Component({ selector: 'p-b', standalone: true, imports: [RouterLink], template: \`${link}\` })\nexport class SecondComponent {}\n`,
      'app.routes.ts': `import { Routes } from '@angular/router'\nimport { FirstComponent, SecondComponent } from './two'\nimport { AboutComponent } from './about'\nexport const routes: Routes = [{ path: 'a', component: FirstComponent, children: [{ path: 'b', component: SecondComponent }] }, { path: 'about', component: AboutComponent }]\n`,
    }
    expect(bothModes(files, '/a/b')).toEqual([[[ABOUT, 'may']], [[ABOUT, 'may']]])
  })
})

describe('final gate 5, later 2: only an Angular decorator, by binding, makes a class framework-built', () => {
  const MARK = `function Mark(): ClassDecorator { return () => {} }\n`
  const body = `r = inject(Router); flag = Math.random() > 0.5\nngOnInit() { if (this.flag) { new Helper(this.r) } }`

  it('a project-decorated helper built under a branch, whose constructor navigates, gives may', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', '', body, '', MARK + `@Mark() class Helper { constructor(r: Router) { r.navigate(['/t1']) } }\n`) }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'may']])
  })

  it('an undecorated helper built under a branch gives may (control)', () => {
    const files = { 'src.component.ts': comp('SrcComponent', 'app-src', '', body, '', `class Helper { constructor(r: Router) { r.navigate(['/t1']) } }\n`) }
    expect(edgesFrom(files)).toEqual([[routeId('/t1'), 'may']])
  })
})

describe('B4a review: a layout file\'s other components are not the layout', () => {
  const head = `import { Component } from '@angular/core'\nimport { RouterLink, RouterOutlet } from '@angular/router'\n`
  const C = (cls: string, sel: string, tpl: string) => `@Component({ selector: '${sel}', standalone: true, imports: [RouterOutlet, RouterLink], template: \`${tpl}\` })\nexport class ${cls} { show = true }\n`
  const FIRM = '<router-outlet></router-outlet>'
  const COND = '@if (show) { <router-outlet></router-outlet> }'
  const pages = `import { Component } from '@angular/core'\n@Component({ selector: 'p-home', standalone: true, template: '' }) export class HomeComponent {}\n@Component({ selector: 'p-ch', standalone: true, template: '' }) export class ChildComponent {}\n`
  const routes = (rows: string, imp: string) => `import { Routes } from '@angular/router'\nimport { HomeComponent, ChildComponent } from './pages'\n${imp}export const routes: Routes = [${rows}, { path: 'home', component: HomeComponent }]\n`
  /** Every edge to /home in both modes: none may be must, since the component holding the link is never shown firmly. */
  const toHome = (files: Record<string, string>) => {
    const p = () => inMemory(Object.fromEntries(Object.entries({ 'pages.ts': pages, ...files }).map(([k, v]) => [`/app/${k}`, v])))
    return [false, true].flatMap((attribution) => extractGraph(p(), '/app', attribution ? { attribution: true } : {}).graph.edges.filter((e) => e.to === routeId('/home')).map((e) => e.modality))
  }

  it('an unplaced sibling of the layout in a file with a conditional parent outlet gives no must', () => {
    const files = {
      'two.ts': head + C('ParComponent', 'p-p', COND) + C('LayA', 'l-a', FIRM) + C('LayB', 'l-b', '<a routerLink="/home">h</a>'),
      'app.routes.ts': routes(`{ path: 'a', component: ParComponent, children: [{ path: '', component: LayA, children: [{ path: 'b', component: ChildComponent }] }] }`, `import { ParComponent, LayA } from './two'\n`),
    }
    expect(toHome(files)).not.toContain('must')
  })

  it('a component placed by that unplaced sibling gives no must', () => {
    const files = {
      'nested.ts': head + C('NestedComponent', 'p-n', '<a routerLink="/home">h</a>'),
      'two.ts': head + `import { NestedComponent } from './nested'\n` + C('ParComponent', 'p-p', COND) + C('LayA', 'l-a', FIRM) + C('LayB', 'l-b', '<p-n></p-n>'),
      'app.routes.ts': routes(`{ path: 'a', component: ParComponent, children: [{ path: '', component: LayA, children: [{ path: 'b', component: ChildComponent }] }] }`, `import { ParComponent, LayA } from './two'\n`),
    }
    expect(toHome(files)).not.toContain('must')
  })

  it('an unplaced second component of a firm layout file gives no must', () => {
    const files = {
      'lay.ts': head + C('LayA', 'l-a', FIRM) + C('LayB', 'l-b', '<a routerLink="/home">h</a>'),
      'par.ts': head + C('ParComponent', 'p-p', FIRM),
      'app.routes.ts': routes(`{ path: 'a', component: ParComponent, children: [{ path: '', component: LayA, children: [{ path: 'b', component: ChildComponent }] }] }`, `import { ParComponent } from './par'\nimport { LayA } from './lay'\n`),
    }
    expect(toHome(files)).not.toContain('must')
  })
})

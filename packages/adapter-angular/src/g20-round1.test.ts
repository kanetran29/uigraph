import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/*
 * G20 review round 1: a must edge claims its navigation runs whenever its source screen shows, so an
 * input with a form outside the listed forms (shown-forms.test.ts) never earns it. Each block below
 * is one blocker of the round-1 gate with its control (the listed form), and the last block kills the
 * surviving mutants 344-347, 351, 354, 362-364 and 376 of the sweep.
 */

const IMPORTS = `import { Component, Directive, inject } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet, ActivatedRoute } from '@angular/router'\n`
/** A component class `name` with decorator argument `arg`, the text `pre` before it and the class body `body`. */
const C = (name: string, arg: string, pre = '', body = '') => `${IMPORTS}${pre}\n@Component(${arg})\nexport class ${name} {\n${body}\n}`
const P = C('P', `{ selector: 'x-p', standalone: true, template: '<p>p</p>' }`)
/** Routes of the application: /src is Src, and the targets /go, /a, /b, /other and /x are the page P. */
const ROUTES = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src }, { path: 'go', component: P }, { path: 'a', component: P }, { path: 'b', component: P }, { path: 'other', component: P }, { path: 'x', component: P } ]`

/**
 * The edges to /go, /a, /b, /other and /x (or those `filter` keeps) of the application `files` over
 * the routes `routes`, as sorted `from -> to modality` lines; `.ts` files are source, others are written to disk.
 */
function edges(files: Record<string, string>, routes = ROUTES, opts: Record<string, unknown> = { attribution: true }, filter = (e: string) => / -> n_(go|a|b|other|x)\b/.test(e)): string[] {
  const p = new Project({ useInMemoryFileSystem: true })
  p.createSourceFile('/app/p.ts', P)
  p.createSourceFile('/app/app.routes.ts', routes)
  for (const [k, v] of Object.entries(files)) {
    if (k.endsWith('.ts')) p.createSourceFile(k, v)
    else p.getFileSystem().writeFileSync(k, v)
  }
  const { graph } = extractGraph(p, '/app', opts)
  return graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).filter(filter).sort()
}

const hasMust = (es: string[]) => es.some((e) => e.endsWith(' must'))

describe('B1 a shell whose metadata is not plain is not shown to hold an outlet', () => {
  const routes = `import { Shell } from './shell'\nimport { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'sh', component: Shell, children: [ { path: 'src', component: Src } ] }, { path: 'go', component: P } ]`
  const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)
  const OUT = `selector: 'x-shell', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>'`
  const shell = (arg: string, pre = '') => edges({ '/app/shell.ts': C('Shell', arg, pre), '/app/src.ts': src }, routes)
  it('(control) a plain shell with an outlet gives must', () => {
    expect(shell(`{ ${OUT} }`)).toEqual(['n_sh_src -> n_go must'])
  })
  it('(control) an outlet under a condition gives may', () => {
    expect(shell(`{ selector: 'x-shell', standalone: true, imports: [RouterOutlet], template: '@if (x) {<router-outlet></router-outlet>}' }`)).toEqual(['n_sh_src -> n_go may'])
  })
  const wrapped: [string, string, string][] = [
    ['an as wrapper', `{ ${OUT} } as Component`, ''],
    ['a parenthesized object', `({ ${OUT} })`, ''],
    ['a spread that may replace the template', `{ ${OUT}, ...EXTRA }`, `const EXTRA = { template: '<p>down</p>' }`],
    ['a second template key', `{ ${OUT}, template: '<p>down</p>' }`, ''],
  ]
  for (const [name, arg, pre] of wrapped) {
    it(`gives no must under ${name}`, () => {
      expect(hasMust(shell(arg, pre))).toBe(false)
    })
  }
})

describe('B2 controls mode holds the sites of metadata that is not plain at may', () => {
  const LINK = `<a routerLink="/go">go</a>`
  const src = (arg: string, pre = '') => edges({ '/app/src.ts': C('Src', arg, pre) }, ROUTES, { controls: true })
  it('(control) plain metadata gives must for the control link', () => {
    expect(hasMust(src(`{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '${LINK}' }`))).toBe(true)
  })
  it('gives no must under a spread', () => {
    expect(hasMust(src(`{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '${LINK}', ...EXTRA }`, `const EXTRA = { template: '<p></p>' }`))).toBe(false)
  })
  it('gives no must under parentheses', () => {
    expect(hasMust(src(`({ selector: 'x-src', standalone: true, imports: [RouterLink], template: '${LINK}' })`))).toBe(false)
  })
})

describe('B3 the method form is the whole binding', () => {
  const bind = (expr: string) => edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: \`<a [routerLink]="${expr}">Go</a>\` }`, '', `  go(): string { return '/go' }`) })
  it('(control) a method returning a literal, called alone, earns must', () => {
    expect(bind('go()')).toEqual(['n_src -> n_go must'])
  })
  for (const expr of [`go() ? '/other' : '/x'`, `go() | slice:0:1`, `go().replace('go', 'other')`]) {
    it(`gives no must for the binding ${expr}`, () => {
      expect(hasMust(bind(expr))).toBe(false)
    })
  }
})

describe('B4 templateUrl wins over template', () => {
  const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>', templateUrl: './src.html' }`)
  it('gives no must when both are named: the file is the template Angular uses', () => {
    expect(hasMust(edges({ '/app/src.ts': src, '/app/src.html': '<p>Page</p>' }))).toBe(false)
  })
  it('(control) the inline template alone gives must', () => {
    expect(edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`) })).toEqual(['n_src -> n_go must'])
  })
})

describe('B5 a control-flow header is scanned with its quotes', () => {
  const src = (cond: string) => edges({ '/app/src.ts': C('Src', "{ selector: 'x-src', standalone: true, imports: [RouterLink], template: `@if (" + cond + ") { <a routerLink=\"/go\">Go</a> }` }", '', "  state = 'x'") })
  it('(control) a plain header holds the link at may', () => {
    expect(src(`state === 'y'`)).toEqual(['n_src -> n_go may'])
  })
  for (const q of [`')'`, `"("`]) {
    it(`holds the link at may when the header has the quoted bracket ${q}`, () => {
      expect(src(`state === ${q}`)).toEqual(['n_src -> n_go may'])
    })
  }
})

describe('B6 a declaration list starts every initializer before the first finishes', () => {
  const body = (b: string) => `  private readonly r = inject(Router)\n  go(): void {\n${b}\n  }`
  const click = (b: string) => edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, template: '<button (click)="go()">x</button>' }`, '', body(b)) })
  it('(control) two statements: the first navigation is superseded, the last is not', () => {
    expect(click(`    const a = this.r.navigateByUrl('/a')\n    const b = this.r.navigateByUrl('/b')`)).toEqual(['n_src -> n_a may', 'n_src -> n_b must'])
  })
  it('holds the first declarator at may, as the second statement would', () => {
    expect(click(`    const a = this.r.navigateByUrl('/a'), b = this.r.navigateByUrl('/b')`)).toEqual(['n_src -> n_a may', 'n_src -> n_b must'])
  })
})

describe('B7 a method the program replaces is not a shown literal', () => {
  const go = (body: string) => edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a [routerLink]="go()">Go</a>' }`, '', body) })
  it('(control) a method nothing writes earns must', () => {
    expect(go(`  go(): string { return '/a' }`)).toEqual(['n_src -> n_a must'])
  })
  it('gives no must when the constructor replaces the method', () => {
    expect(hasMust(go(`  constructor() { this.go = () => '/b' }\n  go(): string { return '/a' }`))).toBe(false)
  })
})

describe('B8 text in a quoted attribute value is no element', () => {
  const kid = C('Kid', `{ selector: 'app-kid', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)
  const pageRoutes = `import { Page } from './page'\nimport { P } from './p'\nexport const routes = [ { path: 'page', component: Page }, { path: 'go', component: P } ]`
  const page = (tpl: string) => C('Page', `{ selector: 'x-page', standalone: true, imports: [Kid], template: '${tpl}' }`, `import { Kid } from './kid'`)
  it('(control) a real <app-kid> places Kid firmly', () => {
    expect(edges({ '/app/kid.ts': kid, '/app/page.ts': page('<div><app-kid></app-kid></div>') }, pageRoutes)).toEqual(['n_page -> n_go must'])
  })
  it('places no Kid for <app-kid> inside a title value', () => {
    expect(hasMust(edges({ '/app/kid.ts': kid, '/app/page.ts': page('<div title="<app-kid>"></div>') }, pageRoutes))).toBe(false)
  })
  const panelSrc = C('Src', `{ selector: 'x-src', standalone: true, imports: [Panel, RouterLink], template: '<x-panel><a routerLink="/go">Go</a></x-panel>' }`, `import { Panel } from './panel'`)
  const panel = (tpl: string) => edges({ '/app/panel.ts': C('Panel', `{ selector: 'x-panel', standalone: true, template: '${tpl}' }`), '/app/src.ts': panelSrc })
  it('(control) a real <ng-content> gives must', () => {
    expect(panel('<div><ng-content></ng-content></div>')).toEqual(['n_src -> n_go must'])
  })
  it('sees no slot for <ng-content> inside a title value', () => {
    expect(hasMust(panel('<div title="<ng-content>"></div>'))).toBe(false)
  })
  const shellRoutes = `import { Shell } from './shell'\nimport { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'sh', component: Shell, children: [ { path: 'src', component: Src } ] }, { path: 'go', component: P } ]`
  it('sees no outlet for <router-outlet> inside a title value', () => {
    const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)
    const shell = C('Shell', `{ selector: 'x-shell', standalone: true, imports: [RouterOutlet], template: '<div title="<router-outlet>"></div>' }`)
    expect(hasMust(edges({ '/app/shell.ts': shell, '/app/src.ts': src }, shellRoutes))).toBe(false)
  })
})

describe('B9 a slot inside a closed host is not a default slot', () => {
  const inner = C('Inner', `{ selector: 'x-inner', standalone: true, template: '<p>i</p>' }`)
  const outer = (tpl: string) => C('Outer', `{ selector: 'x-outer', standalone: true, imports: [Inner], template: '${tpl}' }`, `import { Inner } from './inner'`)
  const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [Outer, RouterLink], template: '<x-outer><a routerLink="/go">Go</a></x-outer>' }`, `import { Outer } from './outer'`)
  const run = (tpl: string) => edges({ '/app/inner.ts': inner, '/app/outer.ts': outer(tpl), '/app/src.ts': src })
  it('(control) a slot beside the closed host gives must', () => {
    expect(run('<x-inner></x-inner><ng-content></ng-content>')).toEqual(['n_src -> n_go must'])
  })
  it('gives no must for a slot inside <x-inner>, which has no slot of its own', () => {
    expect(hasMust(run('<x-inner><ng-content></ng-content></x-inner>'))).toBe(false)
  })
})

describe('B10 a component with no selector is an element named ng-component', () => {
  const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [NoSel, RouterLink], template: '<ng-component><a routerLink="/go">Go</a></ng-component>' }`, `import { NoSel } from './nosel'`)
  for (const [name, arg] of [['no selector', `{ standalone: true, template: '<p>n</p>' }`], ['an empty selector', `{ selector: '', standalone: true, template: '<p>n</p>' }`]]) {
    it(`gives no must for content of <ng-component> when NoSel has ${name} and no slot`, () => {
      expect(hasMust(edges({ '/app/nosel.ts': C('NoSel', arg!), '/app/src.ts': src }))).toBe(false)
    })
  }
})

describe('B11 metadata lists are read only in the shown forms', () => {
  const dirs = `import { Directive } from '@angular/core'\nimport { ActivatedRoute } from '@angular/router'\n@Directive({ standalone: true })\nexport class Plain {}\n@Directive({ standalone: true, providers: [{ provide: ActivatedRoute, useValue: null }] })\nexport class Prov {}`
  const hdRoutes = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src, children: [ { path: 'x', component: P } ] } ]`
  const hd = (list: string, pre: string) => edges({
    '/app/dirs.ts': dirs,
    '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, hostDirectives: ${list}, template: '<button (click)="go()">x</button>' }`, `import { Plain, Prov } from './dirs'\n${pre}`, `  private readonly r = inject(Router)\n  private readonly route = inject(ActivatedRoute)\n  go(): void { this.r.navigate(['x'], { relativeTo: this.route }) }`),
  }, hdRoutes, { attribution: true }, (e) => e.startsWith('n_src -> n_src_x'))
  it('(control) a host directive list in place that provides nothing keeps the route base: must', () => {
    expect(hd('[Plain]', '')).toEqual(['n_src -> n_src_x must'])
  })
  it('gives no must for a const host-directive list the program pushes to', () => {
    expect(hasMust(hd('HD', 'const HD: any[] = [Plain]\nHD.push(Prov)'))).toBe(false)
  })
  it('gives no must for a host-directive list read through a property the program writes', () => {
    expect(hasMust(hd('CFG.hd', 'const CFG = { hd: [Plain] as any[] }\nCFG.hd = [Prov]'))).toBe(false)
  })
  const inp = (inputs: string, pre: string) => edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, inputs: ${inputs}, template: '<button (click)="go()">x</button>' }`, pre, `  private readonly r = inject(Router)\n  readonly target = '/a'\n  go(): void { this.r.navigateByUrl(this.target) }`) })
  it('(control) an inputs list in place that does not name the field keeps the target', () => {
    expect(inp('[]', '')).toEqual(['n_src -> n_a must'])
  })
  it('gives no must for an inputs list held by a let nothing is seen to write', () => {
    expect(hasMust(inp('INS', 'let INS: string[] = []'))).toBe(false)
  })
  it('gives no must for an inputs list that is a conditional on a constant', () => {
    expect(hasMust(inp(`FLAG ? [] : ['target']`, 'const FLAG = true'))).toBe(false)
  })
  it('gives no must for an inputs list read through a property the program writes', () => {
    expect(hasMust(inp('CFG.ins', `const CFG = { ins: [] as string[] }\nCFG.ins = ['target']`))).toBe(false)
  })
})

describe('B12 the Angular version is read only when no other manifest field may replace it', () => {
  const kid = C('Kid', `{ selector: 'app-kid', template: '<p>k</p>' }`)
  const src = C('Src', `{ selector: 'x-src', imports: [RouterLink], template: '<app-kid><a routerLink="/go">Go</a></app-kid>' }`)
  const mod = `import { NgModule } from '@angular/core'\nimport { RouterLink } from '@angular/router'\nimport { Src } from './src'\nimport { Kid } from './kid'\n@NgModule({ declarations: [Src, Kid], imports: [RouterLink] })\nexport class M {}`
  const ver = (pkg: object) => edges({ '/app/kid.ts': kid, '/app/src.ts': src, '/app/m.ts': mod, '/app/package.json': JSON.stringify(pkg) })
  it('(control) a dependencies entry 20.0.0 makes the declarations standalone-free: must', () => {
    expect(ver({ dependencies: { '@angular/core': '20.0.0' } })).toEqual(['n_src -> n_go must'])
  })
  it('(control) a dependencies entry 18.2.0 puts Kid in scope: may', () => {
    expect(ver({ dependencies: { '@angular/core': '18.2.0' } })).toEqual(['n_src -> n_go may'])
  })
  for (const field of ['optionalDependencies', 'overrides', 'resolutions']) {
    it(`gives no must when ${field} also names @angular/core`, () => {
      expect(hasMust(ver({ dependencies: { '@angular/core': '20.0.0' }, [field]: { '@angular/core': '^18.0.0' } }))).toBe(false)
    })
  }
  it('gives no must when a nested manifest overrides the version a parent manifest names', () => {
    const files = { '/app/kid.ts': kid, '/app/src.ts': src, '/app/m.ts': mod, '/app/package.json': JSON.stringify({ optionalDependencies: { '@angular/core': '^18.0.0' } }) }
    const p = new Project({ useInMemoryFileSystem: true })
    p.createSourceFile('/app/p.ts', P)
    p.createSourceFile('/app/app.routes.ts', ROUTES)
    for (const [k, v] of Object.entries(files)) k.endsWith('.ts') ? p.createSourceFile(k, v) : p.getFileSystem().writeFileSync(k, v)
    p.getFileSystem().writeFileSync('/package.json', JSON.stringify({ dependencies: { '@angular/core': '20.0.0' } }))
    const out = extractGraph(p, '/app', { attribution: true }).graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).filter((e) => e.endsWith(' n_go may') || e.endsWith(' n_go must'))
    expect(hasMust(out)).toBe(false)
  })
  it('gives no must when pnpm.overrides also names @angular/core', () => {
    expect(hasMust(ver({ dependencies: { '@angular/core': '20.0.0' }, pnpm: { overrides: { '@angular/core': '18.0.0' } } }))).toBe(false)
  })
})

describe('surviving mutants of the shown forms', () => {
  const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [Panel, RouterLink], template: '<x-panel><a routerLink="/go">Go</a></x-panel>' }`, `import { Panel } from './panel'`)
  const panel = (arg: string) => edges({ '/app/panel.ts': C('Panel', arg), '/app/src.ts': src })
  const T = `selector: 'x-panel', standalone: true`
  const SLOT = `'<ng-content></ng-content>'`
  it('(control) plain panel metadata gives the projected link must', () => {
    expect(panel(`{ ${T}, template: ${SLOT} }`)).toEqual(['n_src -> n_go must'])
  })
  const wrappers: [string, string, string][] = [
    ['344 satisfies', `{ ${T}, template: ${SLOT} } satisfies Component`, ''],
    ['345 <T>', `<Component>{ ${T}, template: ${SLOT} }`, ''],
    ['346 !', `{ ${T}, template: ${SLOT} }!`, ''],
    ['347 parentheses', `({ ${T}, template: ${SLOT} })`, ''],
    ['351 an escaped string key', `{ ${T}, 'temp\\u006cate': ${SLOT} }`, ''],
    ['354 a duplicated name', `{ ${T}, template: ${SLOT}, template: '<p>none</p>' }`, ''],
  ]
  for (const [name, arg] of wrappers) {
    it(`mutant ${name}: the recipient's metadata is not plain, so its slot earns no must`, () => {
      expect(hasMust(panel(arg))).toBe(false)
    })
  }

  const kid = C('Kid', `{ selector: 'app-kid', standalone: true, template: '<p>k</p>' }`)
  const other = C('Other', `{ selector: 'app-other', standalone: true, template: '<p>o</p>' }`)
  const listed = (pre: string) => edges({ '/app/kid.ts': kid, '/app/other.ts': other, '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: LIST, template: '<app-other><a routerLink="/go">Go</a></app-other>' }`, `import { Kid } from './kid'\nimport { Other } from './other'\n${pre}`) })
  it('(control) a const list read only by the metadata value is shown, and Other is out of scope', () => {
    expect(listed('const LIST = [Kid, RouterLink]')).toEqual(['n_src -> n_go must'])
  })
  const mutated: [string, string][] = [
    ['362 a list held in a property value', `const LIST: any[] = [Kid, RouterLink]\nconst HOLD = { l: LIST }\nHOLD.l.push(Other)`],
    ['363 a list held as an element of another array', `const LIST: any[] = [Kid, RouterLink]\nconst ALL = [LIST]\nALL[0].push(Other)`],
    ['364 a list passed in an object to a call that pushes', `const LIST: any[] = [Kid, RouterLink]\nfunction reg(m: { imports: any[] }) { m.imports.push(Other) }\nreg({ imports: LIST })`],
  ]
  for (const [name, pre] of mutated) {
    it(`mutant ${name} is not a shown list`, () => {
      expect(hasMust(listed(pre))).toBe(false)
    })
  }

  const nav = `import { Directive, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[nav]', standalone: true })\nexport class Nav { constructor() { inject(Router).navigate(['/go']) } }\n@Directive({ selector: '[oth]', standalone: true })\nexport class Oth {}`
  const pageRoutes = `import { Page } from './page'\nimport { P } from './p'\nexport const routes = [ { path: 'page', component: Page }, { path: 'go', component: P } ]`
  const host = (entry: string, pre: string) => edges({ '/app/nav.ts': nav, '/app/page.ts': C('Page', `{ selector: 'x-page', standalone: true, hostDirectives: [${entry}], template: '<p>p</p>' }`, `import { Nav, Oth } from './nav'\n${pre}`) }, pageRoutes)
  it('(control) a plain { directive: Nav } entry earns must', () => {
    expect(host('{ directive: Nav }', '')).toEqual(['n_page -> n_go must'])
  })
  it('mutant 376: an entry object with a spread is not a shown form', () => {
    expect(hasMust(host('{ directive: Nav, ...EXTRA }', 'const EXTRA = { directive: Oth }'))).toBe(false)
  })
})

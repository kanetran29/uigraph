import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/*
 * G20 review round 2: a must edge claims its navigation runs whenever its source screen shows, so an
 * input with a form outside the listed forms (shown-forms.test.ts) never earns it. Each block below is
 * one blocker (G1 to G4) of the round-2 gate with its controls (the listed form); every fix only
 * tightens a reading or removes a form, none adds a reading.
 */

const IMPORTS = `import { Component, Directive, inject } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet, ActivatedRoute } from '@angular/router'\n`
/** A component class `name` with decorator argument `arg`, the text `pre` before it and the class body `body`. */
const C = (name: string, arg: string, pre = '', body = '') => `${IMPORTS}${pre}\n@Component(${arg})\nexport class ${name} {\n${body}\n}`
const P = C('P', `{ selector: 'x-p', standalone: true, template: '<p>p</p>' }`)
const ROUTES = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src }, { path: 'go', component: P }, { path: 'a', component: P } ]`

/**
 * The edges to /go and /a of the application `files` over the routes `routes`, as sorted
 * `from -> to modality` lines; `.ts` files are source, others are written to disk.
 */
function edges(files: Record<string, string>, routes = ROUTES): string[] {
  const p = new Project({ useInMemoryFileSystem: true })
  p.createSourceFile('/app/p.ts', P)
  p.createSourceFile('/app/app.routes.ts', routes)
  for (const [k, v] of Object.entries(files)) {
    if (k.endsWith('.ts')) p.createSourceFile(k, v)
    else p.getFileSystem().writeFileSync(k, v)
  }
  const { graph } = extractGraph(p, '/app', { attribution: true })
  return graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).filter((e) => / -> n_(go|a)\b/.test(e)).sort()
}

const hasMust = (es: string[]) => es.some((e) => e.endsWith(' must'))

describe('G1 a control-flow header holds a string only when its quotes can be followed', () => {
  const BS = '\\'.repeat(4)
  const src = (cond: string, close = ')', after = '') => edges({ '/app/src.ts': C('Src', "{ selector: 'x-src', standalone: true, imports: [RouterLink], template: `@if (" + cond + close + " { <a routerLink=\"/go\">Go</a> }" + after + "` }", '', "  state = 'x'") })
  it('(control) a plain header holds the link at may', () => {
    expect(src(`state === 'y'`)).toEqual(['n_src -> n_go may'])
  })
  it('gives no must when a header string holds a backslash (two in the template text)', () => {
    expect(hasMust(src(`state === '${BS}'`))).toBe(false)
  })
  it('gives no must when a header string holds an escaped quote', () => {
    expect(hasMust(src(`state === 'it${'\\'.repeat(2)}'s'`))).toBe(false)
  })
  it('gives no must when the header never closes', () => {
    expect(hasMust(src(`state === 'y'`, ''))).toBe(false)
  })
  it('gives no must when the quote after a backslash would end the header only behind the link', () => {
    expect(hasMust(src(`state === '${BS}'`, ')', ` ') {`))).toBe(false)
  })
  it('gives no must under a single-quoted template with the backslash', () => {
    const tpl = `'@if (state === "${BS}") { <a routerLink="/go">Go</a> }'`
    expect(hasMust(edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: ${tpl} }`, '', "  state = 'x'") }))).toBe(false)
  })
})

describe('G2 an outlet that carries a name is not the primary outlet', () => {
  const routes = `import { Shell } from './shell'\nimport { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'sh', component: Shell, children: [ { path: 'src', component: Src } ] }, { path: 'go', component: P } ]`
  const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)
  const shell = (tpl: string) => edges({ '/app/shell.ts': C('Shell', `{ selector: 'x-shell', standalone: true, imports: [RouterOutlet], template: '${tpl}' }`), '/app/src.ts': src }, routes)
  it('(control) the outlet without a name is the primary one: must', () => {
    expect(shell('<router-outlet></router-outlet>')).toEqual(['n_sh_src -> n_go must'])
  })
  for (const tpl of [`<router-outlet name="side"></router-outlet>`, `<router-outlet [name]="\\'side\\'"></router-outlet>`, `<router-outlet name></router-outlet>`, `<router-outlet bind-name="\\'side\\'"></router-outlet>`]) {
    it(`gives no must for ${tpl}`, () => {
      expect(hasMust(shell(tpl))).toBe(false)
    })
  }

  // A component nobody renders that holds the outlet is the shell: what it holds is on every screen.
  const nav = `<a routerLink="/go">Go</a>`
  const rootRoutes = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src }, { path: 'go', component: P } ]`
  const page = (name: string, selector: string, tpl: string, imports = '', pre = '') => C(name, `{ selector: '${selector}', standalone: true, imports: [RouterOutlet, RouterLink${imports}], template: '${tpl}' }`, pre)
  const srcPlain = C('Src', `{ selector: 'x-src', standalone: true, template: '<p>s</p>' }`)
  const fromSrc = (es: string[]) => es.filter((e) => e.startsWith('n_src '))
  const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './root'\nbootstrapApplication(Root)`
  const holder = (outlet: string) => fromSrc(edges({ '/app/src.ts': srcPlain, '/app/root.ts': page('Root', 'x-root', `${nav}${outlet}`), '/app/main.ts': MAIN }, rootRoutes))
  it('(control) a non-routed component with the primary outlet is a shell: its link is on the screen', () => {
    expect(holder('<router-outlet></router-outlet>')).toEqual(['n_src -> n_go must'])
  })
  for (const outlet of [`<router-outlet [name]="\\'side\\'"></router-outlet>`, `<router-outlet name></router-outlet>`]) {
    it(`a non-routed component with ${outlet} is no shell`, () => {
      expect(hasMust(holder(outlet))).toBe(false)
    })
  }
  const inner = (outlet: string) => edges({ '/app/src.ts': srcPlain, '/app/root.ts': page('Root', 'x-root', `${nav}<x-holder></x-holder>`, ', Holder', `import { Holder } from './holder'`), '/app/holder.ts': page('Holder', 'x-holder', outlet) }, rootRoutes).filter((e) => e.startsWith('n_scope_shell '))
  it('(control) a component that places the holder of the primary outlet is a shell too', () => {
    expect(inner('<router-outlet></router-outlet>')).toEqual(['n_scope_shell -> n_go may'])
  })
  for (const outlet of [`<router-outlet [name]="\\'side\\'"></router-outlet>`, `<router-outlet name></router-outlet>`]) {
    it(`a component that places a holder of ${outlet} is no shell`, () => {
      expect(inner(outlet)).toEqual([])
    })
  }
})

describe('G3 a version named in dependencies and again in devDependencies is not shown', () => {
  const kid = C('Kid', `{ selector: 'app-kid', template: '<p>k</p>' }`)
  const src = C('Src', `{ selector: 'x-src', imports: [RouterLink], template: '<app-kid><a routerLink="/go">Go</a></app-kid>' }`)
  const mod = `import { NgModule } from '@angular/core'\nimport { RouterLink } from '@angular/router'\nimport { Src } from './src'\nimport { Kid } from './kid'\n@NgModule({ declarations: [Src, Kid], imports: [RouterLink] })\nexport class M {}`
  const core = (v: string) => ({ '@angular/core': v })
  const ver = (pkg: object, parent?: object) => edges({ '/app/kid.ts': kid, '/app/src.ts': src, '/app/m.ts': mod, '/app/package.json': JSON.stringify(pkg), ...(parent ? { '/package.json': JSON.stringify({ dependencies: parent }) } : {}) })
  it('(control) devDependencies alone: 20.0.0 gives must', () => {
    expect(ver({ devDependencies: core('20.0.0') })).toEqual(['n_src -> n_go must'])
  })
  it('(control) the same spec in both fields gives must', () => {
    expect(ver({ dependencies: core('20.0.0'), devDependencies: core('20.0.0') })).toEqual(['n_src -> n_go must'])
  })
  it('(control) dependencies 18.2.0 alone gives may', () => {
    expect(ver({ dependencies: core('18.2.0') })).toEqual(['n_src -> n_go may'])
  })
  it('(control) a peer range lower than the installed version in a nested manifest is not read: must', () => {
    expect(ver({ peerDependencies: core('^17.0.0') }, core('20.0.0'))).toEqual(['n_src -> n_go must'])
  })
  it('gives no must when devDependencies names another spec than dependencies', () => {
    expect(hasMust(ver({ dependencies: core('20.0.0'), devDependencies: core('18.2.0') }))).toBe(false)
  })
})

describe('G4 text inside an interpolation or an attribute value is no markup', () => {
  const srcOf = (tpl: string, extra = '') => C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink${extra}], template: \`${tpl}\` }`)
  it('(control) a link in the template is read: must', () => {
    expect(edges({ '/app/src.ts': srcOf('<a routerLink="/go">Go</a>') })).toEqual(['n_src -> n_go must'])
  })
  for (const tpl of [`<span title='<a routerLink="/go">'>x</span>`, `<span>{{ 'routerLink="/go"' }}</span>`, `<span>{{ [routerLink]="'/go'" }}</span>`]) {
    it(`reads no link in ${tpl}`, () => {
      expect(edges({ '/app/src.ts': srcOf(tpl) })).toEqual([])
    })
  }

  const kidSrc = C('Src', `{ selector: 'x-src', standalone: true, imports: [Kid, RouterLink], template: '<x-kid><a routerLink="/go">Go</a></x-kid>' }`, `import { Kid } from './kid'`)
  const kid = (tpl: string) => edges({ '/app/kid.ts': C('Kid', `{ selector: 'x-kid', standalone: true, template: \`${tpl}\` }`), '/app/src.ts': kidSrc })
  it('(control) a real default slot takes the projected link: must', () => {
    expect(kid('<ng-content></ng-content>')).toEqual(['n_src -> n_go must'])
  })
  it('(control) no slot at all leaves the projected link at may', () => {
    expect(kid('<p>k</p>')).toEqual(['n_src -> n_go may'])
  })
  it('sees no slot for <ng-content> inside an interpolation', () => {
    expect(hasMust(kid(`<p>{{ '<ng-content></ng-content>' }}</p>`))).toBe(false)
  })

  const routes = `import { Shell } from './shell'\nimport { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'sh', component: Shell, children: [ { path: 'src', component: Src } ] }, { path: 'go', component: P } ]`
  const shellSrc = C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)
  const shell = (tpl: string) => edges({ '/app/shell.ts': C('Shell', `{ selector: 'x-shell', standalone: true, imports: [RouterOutlet], template: \`${tpl}\` }`), '/app/src.ts': shellSrc }, routes)
  it('sees no outlet for <router-outlet> inside an interpolation', () => {
    expect(hasMust(shell(`<p>{{ '<router-outlet></router-outlet>' }}</p>`))).toBe(false)
  })
  it('(control) a real outlet next to an interpolation is the primary outlet: must', () => {
    expect(shell(`<p>{{ 'x' }}</p><router-outlet></router-outlet>`)).toEqual(['n_sh_src -> n_go must'])
  })
  const rootRoutes = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src }, { path: 'go', component: P } ]`
  const holder = (tpl: string) => edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, template: '<p>s</p>' }`), '/app/root.ts': C('Root', `{ selector: 'x-root', standalone: true, imports: [RouterOutlet, RouterLink], template: \`<a routerLink="/go">Go</a>${tpl}\` }`) }, rootRoutes)
  it('a non-routed component whose only outlet is inside an interpolation is no shell', () => {
    expect(hasMust(holder(`<p>{{ '<router-outlet></router-outlet>' }}</p>`))).toBe(false)
  })
})

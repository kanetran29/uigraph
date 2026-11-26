import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/*
 * G20 review round 3 (Codex, 23 Nov): the listed-form gaps outside template markup. Each block is one
 * finding with its control (the listed form); every fix only tightens a reading. The template-markup
 * findings of the same round share one root cause and are left to the template-parser change.
 */

const IMPORTS = `import { Component, Directive, forwardRef } from '@angular/core'\nimport { RouterLink, RouterOutlet } from '@angular/router'\n`
/** A component class `name` with decorator argument `arg`, the text `pre` before it and the class body `body`. */
const C = (name: string, arg: string, pre = '', body = '') => `${IMPORTS}${pre}\n@Component(${arg})\nexport class ${name} {\n${body}\n}`
const P = C('P', `{ selector: 'x-p', standalone: true, template: '<p>p</p>' }`)
const ROUTES = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src }, { path: 'go', component: P } ]`

/** The edges to /go of the application `files`, as sorted `from -> to modality` lines. */
function edges(files: Record<string, string>, routes = ROUTES): string[] {
  const p = new Project({ useInMemoryFileSystem: true })
  p.createSourceFile('/app/p.ts', P)
  p.createSourceFile('/app/app.routes.ts', routes)
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  const { graph } = extractGraph(p, '/app', { attribution: true })
  return graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).filter((e) => / -> n_go\b/.test(e)).sort()
}

const hasMust = (es: string[]) => es.some((e) => e.endsWith(' must'))

describe('R3-1 a method target is read only when the return is the whole body', () => {
  const src = (body: string) => edges({ '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a [routerLink]="go()">Go</a>' }`, '', body) })
  it('(control) a body that is only `return` of a literal earns must', () => {
    expect(src(`  go() { return '/go' }`)).toEqual(['n_src -> n_go must'])
  })
  it('gives no must when the only return is under a condition (the link is disabled when it returns nothing)', () => {
    expect(hasMust(src(`  show = true\n  go() { if (this.show) return '/go' }`))).toBe(false)
  })
  it('gives no must when a statement precedes the return', () => {
    expect(hasMust(src(`  n = 0\n  go() { this.n++; return '/go' }`))).toBe(false)
  })
})

describe('R3-2 a parenthesised decorator argument is not plain metadata', () => {
  const KID = (arg: string) => C('Kid', arg, '', '')
  const src = (kidArg: string) => edges({
    '/app/kid.ts': KID(kidArg),
    '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [Kid, RouterLink], template: '<x-kid></x-kid><a routerLink="/go">Go</a>' }`, `import { Kid } from './kid'`),
  })
  it('(control) a plain argument keeps the link must', () => {
    expect(src(`{ selector: 'x-kid', standalone: true, template: '<p>k</p>' }`)).toEqual(['n_src -> n_go must'])
  })
  it('the kid placed through a parenthesised argument is not firm, so its own link is no must', () => {
    const kidLink = (arg: string) => edges({
      '/app/kid.ts': C('Kid', arg),
      '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [Kid], template: '<x-kid></x-kid>' }`, `import { Kid } from './kid'`),
    })
    expect(kidLink(`{ selector: 'x-kid', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)).toEqual(['n_src -> n_go must'])
    expect(hasMust(kidLink(`({ selector: 'x-kid', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' })`))).toBe(false)
  })
})

describe('R3-3 a host directive entry is listed only as { directive: Name }', () => {
  const NAV = `@Directive({ selector: '[nav]', standalone: true, host: { '(click)': 'go()' } })\nexport class Nav { router: any; foo = 1; go() { this.router.navigate(['/go']) } }`
  const src = (entry: string) => edges({
    '/app/nav.ts': `${IMPORTS}${NAV}`,
    '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, hostDirectives: [${entry}], template: '<p>s</p>' }`, `import { Nav } from './nav'`),
  })
  it('(control) { directive: Nav } is a listed entry', () => {
    expect(src('{ directive: Nav }').length).toBeGreaterThan(0)
  })
  it('an entry with inputs is not listed, so it earns no must', () => {
    expect(hasMust(src(`{ directive: Nav, inputs: ['foo'] }`))).toBe(false)
  })
})

describe('R3-4 an imports list reached through a property or holding a call is not a shown list', () => {
  const routes = `import { Shell } from './shell'\nimport { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: '', component: Shell, children: [ { path: 'src', component: Src } ] }, { path: 'go', component: P } ]`
  const SRC = C('Src', `{ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="/go">Go</a>' }`)
  const shell = (imports: string, pre = '') => edges({
    '/app/src.ts': SRC,
    '/app/shell.ts': C('Shell', `{ selector: 'x-shell', standalone: true, imports: ${imports}, template: '<router-outlet></router-outlet>' }`, pre),
  }, routes)
  it('(control) imports written in place keep the outlet firm', () => {
    expect(hasMust(shell('[RouterOutlet]'))).toBe(true)
  })
  it('imports read through a property of a constant give no must', () => {
    expect(hasMust(shell('DEPS.outlet', 'const DEPS = { outlet: [RouterOutlet] }'))).toBe(false)
  })
})

import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

// Kill tests for the five mutants that survived the full sweep at 5341509 (thesis-handoff/route-oracle/sweep-mutants.mjs, ids 333, 348, 353, 384, 423). Each had been killed by a fixture whose link no longer reached must, or whose edge a later call-graph rule placed anyway, so these fixtures leave no other rule to hold the edge.

const IMPORTS = `import { Component, inject } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n`
/** A component class `name` with decorator argument `arg` and the text `pre` before it. */
const C = (name: string, arg: string, pre = '') => `${IMPORTS}${pre}\n@Component(${arg})\nexport class ${name} {}`
const GO_PAGE = C('P', `{ selector: 'x-p', standalone: true, template: '<p>p</p>' }`)
const ROUTES = `import { Src } from './src'\nimport { P } from './p'\nexport const routes = [ { path: 'src', component: Src }, { path: 'go', component: P } ]`
const LINK = '<a routerLink="/go">Go</a>'

/** The `from modality` lines of the edges into /go of the application `files` over the page and routes, sorted. */
function edgesToGo(files: Record<string, string>, opts: Record<string, unknown> = { attribution: true }): string[] {
  const p = new Project({ useInMemoryFileSystem: true })
  p.createSourceFile('/app/p.ts', GO_PAGE)
  p.createSourceFile('/app/app.routes.ts', ROUTES)
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', opts).graph.edges.filter((e) => e.to === routeId('/go')).map((e) => `${e.from} ${e.modality}`).sort()
}

describe('sweep kills: the declarations an application-wide provider names through a const', () => {
  const HANDLER = `import { inject } from '@angular/core'\nimport { Router } from '@angular/router'\nexport class H { private router = inject(Router)\n  handleError(e: unknown) { this.router.navigate(['/go']) } }`
  /** The edges into /go that H's navigation draws when the application provides H as its error handler through `pre` and `use`. */
  const handled = (pre: string, use: string) => edgesToGo({
    '/app/main.ts': `import { bootstrapApplication } from '@angular/platform-browser'\nimport { App } from './app.component'\nimport { providers } from './providers'\nbootstrapApplication(App, { providers })`,
    '/app/app.component.ts': C('App', `{ selector: 'x-app', standalone: true, template: '<router-outlet></router-outlet>' }`),
    '/app/i.ts': HANDLER,
    '/app/providers.ts': `import { ErrorHandler } from '@angular/core'\nimport { H } from './i'\n${pre}\nexport const providers = [{ provide: ErrorHandler, useClass: ${use} }]`,
  })
  it('places the navigation of an error handler a const names, at the shell and at may [mutant 333]', () => {
    expect(handled('const Alias = H', 'Alias')).toEqual(['n_scope_shell may'])
  })
  it('(control) the class named directly gives the same edge', () => {
    expect(handled('', 'H')).toEqual(['n_scope_shell may'])
  })
})

describe('sweep kills: metadata members the reader does not show, with the link in scope', () => {
  const T = `selector: 'x-src', standalone: true, imports: [RouterLink]`
  const members: [string, string, string][] = [
    ['348 a shorthand member', 'providers,', 'declare const providers: unknown[]'],
    ['353 a __proto__ key', '__proto__: null,', ''],
  ]
  for (const [name, member, pre] of members) {
    it(`mutant ${name}: a link in the component is held at may`, () => {
      expect(edgesToGo({ '/app/src.ts': C('Src', `{ ${T}, ${member} template: '${LINK}' }`, pre) })).toEqual(['n_src may'])
    })
    it(`mutant ${name}: a link projected into a recipient with such metadata is held at may`, () => {
      const panel = C('Panel', `{ selector: 'x-panel', standalone: true, ${member} template: '<ng-content></ng-content>' }`, pre)
      const src = C('Src', `{ selector: 'x-src', standalone: true, imports: [Panel, RouterLink], template: '<x-panel>${LINK}</x-panel>' }`, `import { Panel } from './panel'`)
      expect(edgesToGo({ '/app/panel.ts': panel, '/app/src.ts': src })).toEqual(['n_src may'])
    })
  }
  it('(control) the same metadata without the member gives must', () => {
    expect(edgesToGo({ '/app/src.ts': C('Src', `{ ${T}, template: '${LINK}' }`) })).toEqual(['n_src must'])
  })
})

describe('sweep kills: a control of a component whose metadata is not plain', () => {
  /** The edges into /go of the controls of a component with metadata `arg` whose button calls a method that navigates there. */
  const controlled = (arg: string) => edgesToGo({
    '/app/src.ts': `${IMPORTS}declare const EXTRA: object\n@Component(${arg})\nexport class Src { private router = inject(Router)\n  go() { this.router.navigate(['/go']) } }`,
  }, { controls: true })
  const BUTTON = `<button (click)="go()">Go</button>`
  it('holds the control and its screen at may when the metadata has a spread [mutant 384]', () => {
    expect(controlled(`{ selector: 'x-src', standalone: true, ...EXTRA, template: '${BUTTON}' }`).map((e) => e.split(' ')[1])).toEqual(['may', 'may'])
  })
  it('(control) plain metadata gives the control and its screen must', () => {
    expect(controlled(`{ selector: 'x-src', standalone: true, template: '${BUTTON}' }`).map((e) => e.split(' ')[1])).toEqual(['must', 'must'])
  })
})

describe('sweep kills: a recipient whose selector the reader cannot read', () => {
  /** The edges into /go from `Src`, whose link is projected into `Panel`, a component with no slot and the selector source `selector`. */
  const projected = (selector: string, pre = '') => edgesToGo({
    '/app/panel.ts': C('Panel', `{ selector: ${selector}, standalone: true, template: '<p>closed</p>' }`, pre),
    '/app/src.ts': C('Src', `{ selector: 'x-src', standalone: true, imports: [Panel, RouterLink], template: '<x-panel>${LINK}</x-panel>' }`, `import { Panel } from './panel'`),
  })
  it('holds a link inside <x-panel> at may when the selector is a call [mutant 423]', () => {
    expect(projected('sel()', 'declare function sel(): string')).toEqual(['n_src may'])
  })
  it('holds a link inside <x-panel> at may when the selector is a concatenation [mutant 423]', () => {
    expect(projected(`'x-' + 'panel'`)).toEqual(['n_src may'])
  })
  it('(control) a literal selector for another element leaves the link at must', () => {
    expect(projected(`'x-other'`)).toEqual(['n_src must'])
  })
})

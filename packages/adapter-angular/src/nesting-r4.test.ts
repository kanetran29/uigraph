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

const PAGE = `import { Component } from '@angular/core'\n@Component({ selector: 'x-p', standalone: true, template: '<p>x</p>' })\nexport class P {}`

/** The routes of a small application: /src, /about and /login, plus `extra` rows. */
const routes = (extra = '', head = '') =>
  `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\n${head}export const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'about', component: P },\n  { path: 'login', component: P },\n${extra}]\n`

/** The source component: a template, a body, text before the class, and a heritage clause. */
const src = (body: string, tpl = '<p>x</p>', pre = '', heritage = '') =>
  `import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n${pre}\n@Component({ selector: 'x-src', standalone: true, template: \`${tpl}\` })\nexport class SrcComponent ${heritage}{\n  private router = inject(Router)\n${body}\n}`

/** An application whose source component is `component`, with the usual routes. */
const app = (component: string, extra: Record<string, string> = {}) => ({
  '/app/app.routes.ts': routes(),
  '/app/p.component.ts': PAGE,
  '/app/src.component.ts': component,
  ...extra,
})

/** Modalities of the edges /src -> /go of the application `f`, read with attribution. */
const go = (f: Record<string, string>) =>
  extractGraph(inMemory({ ...f, '/app/app.routes.ts': routes(`  { path: 'go', component: P },\n`) }), '/app', { attribution: true }).graph.edges.filter((e) => e.from === routeId('/src') && e.to === routeId('/go')).map((e) => e.modality)

/** A class of `kind` whose ngOnInit navigates to /go. */
const onInit = (kind: 'Component' | 'Directive', cls: string, selector: string) =>
  `import { ${kind}, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n@${kind}({ selector: '${selector}', standalone: true${kind === 'Component' ? ", template: '<p>c</p>'" : ''} })\nexport class ${cls} implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`

/** /src renders `tpl` and imports the directive `Kid` (selector `selector`) that navigates to /go on init. */
const placing = (tpl: string, selector: string) =>
  go({ '/app/p.component.ts': PAGE, '/app/kid.directive.ts': onInit('Directive', 'Kid', selector), '/app/src.component.ts': src('', tpl, `import { Kid } from './kid.directive'`).replace('standalone: true,', 'standalone: true, imports: [Kid],') })

describe('R4: a selector part the reader cannot match exactly never places firmly', () => {
  it('does not place div:not([off]) on <div off>', () => {
    expect(placing('<div off></div>', 'div:not([off])')).not.toContain('must')
  })
  it('places div:not([off]) on a plain <div> at may, since the :not is not evaluated', () => {
    expect(placing('<div></div>', 'div:not([off])')).toEqual(['may'])
  })
})

describe('R4: host directives read through a constant and through the base chain', () => {
  const nav = onInit('Directive', 'Nav', '[nav]')
  const srcWith = (pre: string, meta: string, heritage = '') =>
    src('', '<p>x</p>', `import { Nav } from './nav.directive'\n${pre}`, heritage).replace('standalone: true,', `standalone: true, ${meta}`)
  it('reads a host directive entry that names a const object, at may: a name that is no class is not a shown form (G20)', () => {
    expect(go({ '/app/p.component.ts': PAGE, '/app/nav.directive.ts': nav, '/app/src.component.ts': srcWith('const H = { directive: Nav }', 'hostDirectives: [H],') })).toEqual(['may'])
  })
  it('reads the host directives a base class declares', () => {
    const base = `import { Directive } from '@angular/core'\nimport { Nav } from './nav.directive'\n@Directive({ standalone: true, hostDirectives: [Nav] })\nexport class Base {}`
    expect(go({ '/app/p.component.ts': PAGE, '/app/nav.directive.ts': nav, '/app/base.ts': base, '/app/src.component.ts': srcWith(`import { Base } from './base'`, '', 'extends Base ') })).toEqual(['must'])
  })
})

import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { templateScope } from './conditions'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

/*
 * Kills for the demotion rules of the compilation scope (G19, G20) that no other fixture isolates.
 * Metadata that is not a plain literal gives a second `unknown` reading, which holds every scope
 * answer of a standalone template at `maybe`, so the end-to-end fixtures that import a list
 * directly cannot tell these rules apart; these ask `templateScope` itself, for a class an NgModule
 * or an imported list holds in a way only one rule changes. The last describe is the host directive chain.
 */

const NG = `import { NgModule } from '@angular/core'\nimport { SrcComponent } from './src.component'\nimport { Panel } from './panel.component'\n`
const PANEL = `import { Component } from '@angular/core'\n@Component({ selector: '[panel]', standalone: false, template: 'Panel' })\nexport class Panel {}`

/** A module file `name` (a class `name`) whose `@NgModule` argument is the source text `arg`. */
const mod = (name: string, arg: string, head = NG) => ({ [`/app/${name.toLowerCase()}.module.ts`]: `${head}@NgModule(${arg})\nexport class ${name} {}` })

/**
 * The scope of `Panel` in the template of `SrcComponent`, whose `@Component` metadata is the source
 * text `meta`, in a project of `files` and `pre` (declarations written before the class). No
 * package.json names Angular, so an absent `standalone` flag is not decidable.
 */
function scope(meta: string, files: Record<string, string> = {}, pre = '') {
  const p = new Project({ useInMemoryFileSystem: true })
  p.createSourceFile('/app/panel.component.ts', PANEL)
  p.createSourceFile('/app/src.component.ts', `import { Component } from '@angular/core'\nimport { Panel } from './panel.component'\n${pre}\n@Component({ ${meta} })\nexport class SrcComponent {}`)
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return templateScope(p.getSourceFileOrThrow('/app/src.component.ts').getClassOrThrow('SrcComponent'), p.getSourceFileOrThrow('/app/panel.component.ts').getClassOrThrow('Panel'))
}

/** Metadata with a second reading never reads as sure from its imports alone, and the module scope alone does not decide an undecided standalone flag. */
describe('sweep kills: the scope of a template whose metadata is not a plain literal', () => {
  const both = mod('M', `{ declarations: [SrcComponent, Panel] }`)
  it('(control) a module that declares both is a sure scope for a non-standalone template', () => {
    expect(scope(`selector: 'x', standalone: false`, both)).toBe('yes')
  })
  it('holds the imports of metadata with a second reading at maybe, though the module declares both [mutant 263]', () => {
    expect(scope(`selector: 'x', imports: [Panel], ...{}`, both)).toBe('maybe')
  })
  it('does not take the module scope alone when the standalone flag cannot be read [mutant 307]', () => {
    expect(scope(`selector: 'x', standalone: FLAG, imports: []`, both, 'declare const FLAG: boolean')).toBe('maybe')
  })
})

/** An NgModule the reader cannot read may declare the template, and every declaring module must provide the class. */
describe('sweep kills: the NgModules that declare a template', () => {
  const unreadable = { '/app/n.module.ts': `import { NgModule } from '@angular/core'\ndeclare const CONFIG: any\n@NgModule(CONFIG)\nexport class N {}` }
  it('an NgModule whose metadata the reader cannot read may also declare the template [mutant 301]', () => {
    expect(scope(`selector: 'x', standalone: false`, { ...mod('M', `{ declarations: [SrcComponent, Panel] }`), ...unreadable })).toBe('maybe')
  })
  it('every module that declares the template must provide the class, one is not enough [mutant 305]', () => {
    expect(scope(`selector: 'x', standalone: false`, { ...mod('M', `{ declarations: [SrcComponent, Panel] }`), ...mod('N', `{ declarations: [SrcComponent] }`) })).toBe('maybe')
  })
})

/** What a list makes available is as sure as every reading of every module in it holds it. */
describe('sweep kills: what an imported list makes available', () => {
  const head = `import { M } from './m.module'`
  it('an NgModule whose exports have a second reading holds the class only possibly [mutants 291, 294]', () => {
    expect(scope(`selector: 'x', standalone: true, imports: [M]`, mod('M', `{ declarations: [Panel], exports: [Panel], ...{} }`), head)).toBe('maybe')
  })
  it('a class the list names stays sure when a later module holds it only possibly [mutant 292]', () => {
    expect(scope(`selector: 'x', standalone: true, imports: [Panel, M]`, mod('M', `{ exports: [Panel], ...{} }`), head)).toBe('yes')
  })
  it('an NgModule given arguments the reader cannot read may export anything [mutant 299]', () => {
    expect(scope(`selector: 'x', standalone: true, imports: [M]`, { '/app/m.module.ts': `import { NgModule } from '@angular/core'\ndeclare const CONFIG: any\n@NgModule(CONFIG)\nexport class M {}` }, head)).toBe('maybe')
  })
})

/** The project of `files` rooted at /app, with attribution. */
const graphOf = (files: Record<string, string>) => {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true }).graph
}

const PAGE = `import { Component } from '@angular/core'\n@Component({ selector: 'x-p', standalone: true, template: '<p>x</p>' })\nexport class P {}`
const ROUTES = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [{ path: 'src', component: SrcComponent }, { path: 'go', component: P }]`
const SRC = `import { Component } from '@angular/core'\nimport { Outer } from './outer.directive'\n@Component({ selector: 'x-src', standalone: true, imports: [Outer], template: '<div outer></div>' })\nexport class SrcComponent {}`
const NAV = `import { Directive, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[nav]', standalone: true })\nexport class Nav implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`

/** The modalities of the edges /src -> /go when the directive `[outer]` the source template uses is the file `outer`, beside a directive `Nav` that navigates to /go on init. */
function placedBy(outer: string): string[] {
  const g = graphOf({ '/app/app.routes.ts': ROUTES, '/app/p.component.ts': PAGE, '/app/src.component.ts': SRC, '/app/nav.directive.ts': NAV, '/app/outer.directive.ts': outer })
  return g.edges.filter((e) => e.from === routeId('/src') && e.to === routeId('/go')).map((e) => e.modality)
}
const OUTER_HEAD = `import { Directive } from '@angular/core'\nimport { Nav } from './nav.directive'\n`

/** A host directive key is sure when any class of the chain lists it surely, not only the last. */
describe('sweep kills: the host directives a class declares', () => {
  it('a host directive a derived class lists surely stays sure when its base class lists it only possibly [mutant 317]', () => {
    const derived = `${OUTER_HEAD}@Directive({ standalone: true, hostDirectives: [Nav], ...{} })\nclass Base {}\n@Directive({ selector: '[outer]', standalone: true, hostDirectives: [Nav] })\nexport class Outer extends Base {}`
    expect(placedBy(derived)).toEqual(['must'])
  })
})

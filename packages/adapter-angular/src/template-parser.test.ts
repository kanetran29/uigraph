import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { collectComponents, nestingGraph } from './attribute'
import { extractGraph } from './extract'
import { routeToNodeId } from './ids'

const IMPORTS = `import { Component, Directive, inject } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`
const ROUTE_IMPORTS = `import { Src } from './src'\nimport { Page } from './page'\n`
const ROUTES = `${ROUTE_IMPORTS}export const routes = [{ path: 'src', component: Src }, { path: 'go', component: Page }]`
const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './root'\nbootstrapApplication(Root)`
const INIT_NAVIGATION = `router = inject(Router); ngOnInit() { this.router.navigate(['/go']) }`

/** A standalone component with literal template text and the given imports. */
function component(name: string, selector: string, template: string, imports = '[]', pre = '', body = ''): string {
  return `${IMPORTS}${pre}\n@Component({ selector: '${selector}', standalone: true, imports: ${imports}, template: \`${template}\` })\nexport class ${name} { ${body} }`
}

/** A source component and the files and routes it needs, entirely in memory. */
function application(src: string, files: Record<string, string> = {}, routes = ROUTES): Project {
  const project = new Project({ useInMemoryFileSystem: true })
  project.createSourceFile('/app/src.ts', src)
  project.createSourceFile('/app/page.ts', component('Page', 'x-page', '<p>Go</p>'))
  project.createSourceFile('/app/app.routes.ts', routes)
  for (const [path, content] of Object.entries(files)) project.createSourceFile(path, content)
  return project
}

/** Modalities of the edges from one route to another. */
function modalities(project: Project, from = '/src', to = '/go'): string[] {
  const { graph } = extractGraph(project, '/app', { attribution: true })
  return graph.edges.filter((e) => e.from === routeToNodeId(from) && e.to === routeToNodeId(to)).map((e) => e.modality)
}

/** Modalities of a navigation site to /go, including edges stored on the shell or an unplaced origin. */
function witnessModalities(project: Project, file: string): string[] {
  const { graph } = extractGraph(project, '/app', { attribution: true })
  return graph.edges.filter((e) => e.witness?.file === file && e.to === routeToNodeId('/go')).map((e) => e.modality)
}

describe('Angular template parser regressions', () => {
  it('keeps a link under an @if whose header string contains the interpolation opener off must', () => {
    const template = `@if (flag === '{{') { {{ label }} <p title="' )">x</p><a routerLink="/go">Go</a> }`
    const src = component('Src', 'x-src', template, '[RouterLink]', '', `flag = ''; label = 'x'`)
    expect(modalities(application(src))).not.toContain('must')
  })

  it('reads no routerLink edge from plain text', () => {
    const src = component('Src', 'x-src', '<p>routerLink="/go"</p>', '[RouterLink]')
    expect(modalities(application(src))).toEqual([])
  })

  it('does not mount a routed child through a router-outlet string in @let', () => {
    const routes = `${ROUTE_IMPORTS}import { Shell } from './shell'\nexport const routes = [{ path: 'shell', component: Shell, children: [{ path: 'src', component: Src }] }, { path: 'go', component: Page }]`
    const src = component('Src', 'x-src', '<a routerLink="/go">Go</a>', '[RouterLink]')
    const shell = component('Shell', 'x-shell', "@let x = '<router-outlet></router-outlet>';", '[RouterOutlet]')
    expect(modalities(application(src, { '/app/shell.ts': shell }, routes), '/shell/src')).not.toContain('must')
  })

  it('does not project a link into a component whose template only renders ng-content-extra', () => {
    const src = component('Src', 'x-src', '<x-panel><a routerLink="/go">Go</a></x-panel>', '[Panel, RouterLink]', `import { Panel } from './panel'`)
    const panel = component('Panel', 'x-panel', '<ng-content-extra/>', '[Extra]', `import { Extra } from './extra'`)
    const extra = component('Extra', 'ng-content-extra', '<p>Extra</p>')
    expect(modalities(application(src, { '/app/panel.ts': panel, '/app/extra.ts': extra }))).not.toContain('must')
  })

  it('keeps a button with an uppercase DISABLED attribute off must', () => {
    const src = component('Src', 'x-src', '<button DISABLED routerLink="/go">Go</button>', '[RouterLink]')
    expect(modalities(application(src))).not.toContain('must')
  })

  it('keeps a routerLink with bind-relativeTo off must to the current route’s child path', () => {
    const routes = `${ROUTE_IMPORTS}export const routes = [{ path: 'src', component: Src }, { path: 'src/go', component: Page }, { path: 'go', component: Page }]`
    const src = component('Src', 'x-src', '<a routerLink="go" bind-relativeTo="other">Go</a>', '[RouterLink]', '', 'other = null')
    expect(modalities(application(src, {}, routes), '/src', '/src/go')).not.toContain('must')
  })

  it('does not firmly place [attr] on an element with an attr.title binding', () => {
    const src = component('Src', 'x-src', `<button [attr.title]="'x'">Go</button>`, '[Attr]', `import { Attr } from './attr'`)
    const directive = `${IMPORTS}@Directive({ selector: '[attr]', standalone: true })\nexport class Attr {}`
    const project = application(src, { '/app/attr.ts': directive })
    const components = collectComponents(project.getSourceFiles())
    const srcKey = [...components.values()].find((c) => c.className === 'Src')!.key
    const attrKey = [...components.values()].find((c) => c.className === 'Attr')!.key
    const firm = new Map<string, Set<string>>()
    nestingGraph(components, [], firm)
    expect(firm.get(srcKey)).not.toContain(attrKey)
  })

  it('records writes from the bindings on a structural host with ngNonBindable', () => {
    const template = `<button *ngIf="show" ngNonBindable (click)="home='x'">b</button><a [routerLink]="home">Go</a>`
    const src = component('Src', 'x-src', template, '[NgIf, RouterLink]', `import { NgIf } from '@angular/common'`, `show = true; readonly home = '/go'`)
    expect(modalities(application(src))).not.toContain('must')
  })

  it('keeps links in the children of an ngNonBindable structural host inert', () => {
    const src = component('Src', 'x-src', '<div *ngIf="show" ngNonBindable><a routerLink="/go">Go</a></div>', '[NgIf, RouterLink]', `import { NgIf } from '@angular/common'`, 'show = true')
    expect(modalities(application(src))).toEqual([])
  })

  it('does not give an unread outlet holder a must edge through the shell', () => {
    const root = component('Root', 'x-root', '<span>{{</span><router-outlet></router-outlet><span>}}</span>', '[RouterOutlet]', '', INIT_NAVIGATION)
    const project = application(component('Src', 'x-src', ''), { '/app/main.ts': MAIN, '/app/root.ts': root })
    expect(witnessModalities(project, 'root.ts')).toEqual(['may'])
  })

  it('does not give an unread child of a bootstrapped shell a must edge through the shell', () => {
    const root = component('Root', 'x-root', '<router-outlet></router-outlet><app-kid></app-kid>', '[RouterOutlet, Kid]', `import { Kid } from './kid'`)
    const kid = component('Kid', 'app-kid', '<span>}}</span>', '[]', '', INIT_NAVIGATION)
    const project = application(component('Src', 'x-src', ''), { '/app/main.ts': MAIN, '/app/root.ts': root, '/app/kid.ts': kid })
    expect(witnessModalities(project, 'kid.ts')).toEqual(['may'])
  })

  it('keeps a detached outlet holder at may when the bootstrapped root contains outlet text in a textarea', () => {
    const root = component('Root', 'x-root', '<textarea><router-outlet></router-outlet></textarea>')
    const layout = component('Layout', 'x-layout', '<router-outlet></router-outlet><a routerLink="/go">Go</a>', '[RouterOutlet, RouterLink]')
    const project = application(component('Src', 'x-src', ''), { '/app/main.ts': MAIN, '/app/root.ts': root, '/app/layout.ts': layout })
    expect(witnessModalities(project, 'layout.ts')).toEqual(['may'])
  })

  it('reads a link in an ICU case at may', () => {
    const src = component('Src', 'x-src', '{n, plural, =1 {<a routerLink="/go">Go</a>} other {No link}}', '[RouterLink]', '', 'n = 1')
    expect(modalities(application(src))).toEqual(['may'])
  })

  it('a link after an @let string with a closing brace is read as Angular parses it (template parser)', () => {
    const src = component('Src', 'x-src', `@let x = '}'; <a routerLink="/go">Go</a>`, '[RouterLink]')
    expect(modalities(application(src))).toEqual(['must'])
  })

  it('a link after an interpolation string with closing braces is read as Angular parses it (template parser)', () => {
    const src = component('Src', 'x-src', `{{ '}}' }} <a routerLink="/go">Go</a>`, '[RouterLink]')
    expect(modalities(application(src))).toEqual(['must'])
  })

  it('a fragment and text mentioning a field are read as Angular parses it (template parser)', () => {
    const src = component('Src', 'x-src', '<a href="#home">Set as home</a><a [routerLink]="home">Go</a>', '[RouterLink]', '', `readonly home = '/go'`)
    expect(modalities(application(src))).toEqual(['must'])
  })

  it('a child after an @if string with an opening parenthesis is read as Angular parses it (template parser)', () => {
    const src = component('Src', 'x-src', `@if (x === '(') { a } <app-kid></app-kid>`, '[Kid]', `import { Kid } from './kid'`, `x = 'a'`)
    const kid = component('Kid', 'app-kid', '<a routerLink="/go">Go</a>', '[RouterLink]')
    expect(modalities(application(src, { '/app/kid.ts': kid }))).toEqual(['must'])
  })
})

/** A service whose go() navigates to /go. */
function navService(): string {
  return `import { Injectable, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Injectable({ providedIn: 'root' })\nexport class Nav { router = inject(Router); go() { this.router.navigate(['/go']) } }`
}

describe('S-A template locals are scoped', () => {
  const NAV_IMPORT = `import { Nav } from './nav'`
  const fieldBody = `nav = inject(Nav); items = [1]`
  const routes = `${ROUTE_IMPORTS}import { Other } from './other'\nexport const routes = [{ path: 'src', component: Src }, { path: 'other', component: Other }, { path: 'go', component: Page }]`
  const other = component('Other', 'x-other', '<button (click)="nav.go()">x</button>', '[]', NAV_IMPORT, 'nav = inject(Nav)')
  const files = { '/app/nav.ts': navService(), '/app/other.ts': other }

  it('keeps the call of a field after the @for block that declares a local of the same name', () => {
    const src = component('Src', 'x-src', '@for (nav of items; track nav) { <i>{{ nav }}</i> } <button (click)="nav.go()">x</button>', '[]', NAV_IMPORT, fieldBody)
    expect(modalities(application(src, files, routes))).toContain('may')
  })

  it('hides the call on the local inside the @for block', () => {
    const src = component('Src', 'x-src', '@for (nav of items; track nav) { <button (click)="nav.go()">x</button> }', '[]', NAV_IMPORT, fieldBody)
    expect(modalities(application(src, files, routes))).toEqual([])
  })

  it('keeps the call of a field after an ng-template that declares a variable of the same name', () => {
    const src = component('Src', 'x-src', '<ng-template let-nav><i>{{ nav }}</i></ng-template><button (click)="nav.go()">x</button>', '[]', NAV_IMPORT, fieldBody)
    expect(modalities(application(src, files, routes))).toContain('may')
  })

  it('keeps the calls of an unread template at may', () => {
    const src = component('Src', 'x-src', '<button (click)="nav.go()">x</button><span>}}</span>', '[]', NAV_IMPORT, fieldBody)
    expect(modalities(application(src, files, routes))).toEqual(['may'])
  })

  it('control: a field no local shadows keeps its edge', () => {
    const src = component('Src', 'x-src', '@for (n of items; track n) { <i>{{ n }}</i> } <button (click)="nav.go()">x</button>', '[]', NAV_IMPORT, fieldBody)
    expect(modalities(application(src, files, routes))).toContain('may')
  })
})

describe('M-1 unread own template', () => {
  const root = component('Root', 'x-root', '<router-outlet></router-outlet><app-kid></app-kid>', '[RouterOutlet, Kid]', `import { Kid } from './kid'`)
  const mount = (kid: string) => application(component('Src', 'x-src', ''), { '/app/main.ts': MAIN, '/app/root.ts': root, '/app/kid.ts': kid })

  it('holds the own class code of a component with a template literal that has ${} at may', () => {
    const kid = `${IMPORTS}@Component({ selector: 'app-kid', standalone: true, template: \`<p>\${'x'}</p>\` })\nexport class Kid { ${INIT_NAVIGATION} }`
    expect(witnessModalities(mount(kid), 'kid.ts')).toEqual(['may'])
  })

  it('holds the own class code of a component whose templateUrl cannot be read at may', () => {
    const kid = `${IMPORTS}@Component({ selector: 'app-kid', standalone: true, templateUrl: './missing.html' })\nexport class Kid { ${INIT_NAVIGATION} }`
    expect(witnessModalities(mount(kid), 'kid.ts')).toEqual(['may'])
  })

  it('holds the own class code of a component whose template fails to compile at may', () => {
    const kid = component('Kid', 'app-kid', '<span>}}</span>', '[]', '', INIT_NAVIGATION)
    expect(witnessModalities(mount(kid), 'kid.ts')).toEqual(['may'])
  })

  it('control: a readable kid keeps must on ngOnInit', () => {
    const kid = component('Kid', 'app-kid', '<p>ok</p>', '[]', '', INIT_NAVIGATION)
    expect(witnessModalities(mount(kid), 'kid.ts')).toContain('must')
  })
})

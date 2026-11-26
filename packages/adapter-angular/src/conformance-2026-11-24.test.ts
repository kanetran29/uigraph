import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

// Tests of four deviations of the extractor from the thesis model (FABLE-TOOL-CONFORMANCE-24NOV, D1 to D4).
const IMPORTS = `import { Component, Injectable, inject } from '@angular/core'\nimport { Router, RouterLink, RouterOutlet } from '@angular/router'\n`

/** The edges of an in-memory application as `from -> to modality`, sorted. */
function edgesOf(files: Record<string, string>): string[] {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(files)) p.createSourceFile(k, v)
  return extractGraph(p, '/app', { attribution: true }).graph.edges.map((e) => `${e.from} -> ${e.to} ${e.modality}`).sort()
}

/** A standalone component `n` with the given template, class body and `imports` list. */
const leaf = (n: string, tpl = `<p>${n}</p>`, body = '', imports = 'RouterLink') => `${IMPORTS}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [${imports}], template: \`${tpl}\` })\nexport class ${n} { ${body} }`
const IMP = `import { A } from './a'\nimport { B } from './b'\nimport { C } from './c'\nimport { D } from './d'\n`
const ROUTES = `${IMP}export const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`
const REST = { '/app/b.ts': leaf('B'), '/app/c.ts': leaf('C'), '/app/d.ts': leaf('D') }
const ROOT = `${IMPORTS}@Component({ selector: 'x-root', standalone: true, imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })\nexport class Root {}`
const MAIN = (prov: string, imports: string) => `import { bootstrapApplication } from '@angular/platform-browser'\nimport { provideRouter } from '@angular/router'\nimport { provideHttpClient, withInterceptors } from '@angular/common/http'\nimport { Root } from './root'\nimport { routes } from './app.routes'\n${imports}\nbootstrapApplication(Root, { providers: [provideRouter(routes), ${prov}] })`

describe('D1: a navigation in a field initialiser is superseded by what runs after it', () => {
  const field = `r = inject(Router); x = this.r.navigate(['/b']); ngOnInit() { this.r.navigate(['/c']) }`
  it('holds the initialiser at may and the hook at must', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', field) })).toEqual(['n_a -> n_b may', 'n_a -> n_c must'])
  })
  it('control: a constructor navigation is superseded the same way', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); constructor() { this.r.navigate(['/b']) } ngOnInit() { this.r.navigate(['/c']) }`) })).toEqual(['n_a -> n_b may', 'n_a -> n_c must'])
  })
  it('holds an initialiser at may when a later initialiser navigates', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); x = this.r.navigate(['/b']); y = this.r.navigate(['/c'])`) })).toEqual(['n_a -> n_b may', 'n_a -> n_c must'])
  })
  it('holds an initialiser at may when the constructor body navigates', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); x = this.r.navigate(['/b']); constructor() { this.r.navigate(['/c']) }`) })).toEqual(['n_a -> n_b may', 'n_a -> n_c must'])
  })
  it('control: an initialiser nothing follows stays must', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', '<p>a</p>', `r = inject(Router); x = this.r.navigate(['/b']); go = () => this.r.navigate(['/c'])`) })).toEqual(['n_a -> n_b must', 'n_a -> n_c may'])
  })
})

describe('D2: a routerLink without the link directive in scope is at most may', () => {
  const link = '<a routerLink="/b">b</a>'
  it('demotes a link whose standalone imports lack RouterLink', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', link, '', '') })).toEqual(['n_a -> n_b may'])
  })
  it('control: RouterLink in the imports keeps must', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', link) })).toEqual(['n_a -> n_b must'])
  })
  it('control: RouterModule in the imports keeps must', () => {
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', link, '', 'RouterModule').replace('RouterLink, ', 'RouterLink, RouterModule, ') })).toEqual(['n_a -> n_b must'])
  })
  it('control: an imported constant array holding RouterLink keeps must', () => {
    const shared = `import { RouterLink } from '@angular/router'\nexport const SHARED = [RouterLink]`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/shared.ts': shared, '/app/a.ts': leaf('A', link, '', '...SHARED').replace('\n@Component', `\nimport { SHARED } from './shared'\n@Component`) })).toEqual(['n_a -> n_b must'])
  })
  it('control: a shared module that re-exports RouterModule keeps must for a declared component', () => {
    const shared = `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\n@NgModule({ imports: [RouterModule], exports: [RouterModule] })\nexport class SharedModule {}`
    const a = `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: false, template: '${link}' })\nexport class A {}`
    const mod = `import { NgModule } from '@angular/core'\nimport { SharedModule } from './shared'\nimport { A } from './a'\n@NgModule({ declarations: [A], imports: [SharedModule] })\nexport class AModule {}`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/shared.ts': shared, '/app/a.ts': a, '/app/amod.ts': mod })).toEqual(['n_a -> n_b must'])
  })
  it('control: RouterModule.forChild in the declaring module keeps must', () => {
    const a = `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: false, template: '${link}' })\nexport class A {}`
    const mod = `import { NgModule } from '@angular/core'\nimport { RouterModule } from '@angular/router'\nimport { routes } from './app.routes'\nimport { A } from './a'\n@NgModule({ declarations: [A], imports: [RouterModule.forChild(routes)] })\nexport class AModule {}`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': a, '/app/amod.ts': mod })).toEqual(['n_a -> n_b must'])
  })
  it('demotes a declared component whose module does not import the router', () => {
    const a = `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: false, template: '${link}' })\nexport class A {}`
    const mod = `import { NgModule } from '@angular/core'\nimport { A } from './a'\n@NgModule({ declarations: [A], imports: [] })\nexport class AModule {}`
    expect(edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': a, '/app/amod.ts': mod })).toEqual(['n_a -> n_b may'])
  })
  it('demotes, and never drops, a link whose imports cannot be read', () => {
    const es = edgesOf({ '/app/app.routes.ts': ROUTES, ...REST, '/app/a.ts': leaf('A', link, '', '...make()').replace('\n@Component', `\ndeclare function make(): any[]\n@Component`) })
    expect(es).toEqual(['n_a -> n_b may'])
  })
})

describe('D3: the interceptor and ErrorHandler seed reaches the services they call', () => {
  const base = { '/app/app.routes.ts': ROUTES, '/app/root.ts': ROOT, '/app/a.ts': leaf('A'), ...REST,
    '/app/s.ts': `${IMPORTS}@Injectable({ providedIn: 'root' }) export class S { r = inject(Router); bye() { this.r.navigate(['/c']) } }` }
  it('places a service a functional interceptor calls at the shell', () => {
    expect(edgesOf({ ...base,
      '/app/icp.ts': `${IMPORTS}import { S } from './s'\nexport const icp = (req: any, next: any) => { inject(S).bye(); return next(req) }`,
      '/app/main.ts': MAIN('provideHttpClient(withInterceptors([icp]))', `import { icp } from './icp'`) })).toEqual(['n_scope_shell -> n_c may'])
  })
  it('places a service a class interceptor calls at the shell', () => {
    expect(edgesOf({ ...base,
      '/app/icp.ts': `${IMPORTS}import { S } from './s'\n@Injectable() export class Icp { s = inject(S); intercept(req: any, next: any) { this.s.bye(); return next.handle(req) } }`,
      '/app/main.ts': MAIN('{ provide: HTTP_INTERCEPTORS, useClass: Icp, multi: true }', `import { HTTP_INTERCEPTORS } from '@angular/common/http'\nimport { Icp } from './icp'`) })).toEqual(['n_scope_shell -> n_c may'])
  })
  it('places a service an ErrorHandler calls at the shell', () => {
    expect(edgesOf({ ...base,
      '/app/eh.ts': `${IMPORTS}import { ErrorHandler } from '@angular/core'\nimport { S } from './s'\n@Injectable() export class Eh implements ErrorHandler { s = inject(S); handleError(e: unknown) { this.s.bye() } }`,
      '/app/main.ts': MAIN('{ provide: ErrorHandler, useClass: Eh }', `import { ErrorHandler } from '@angular/core'\nimport { Eh } from './eh'`) })).toEqual(['n_scope_shell -> n_c may'])
  })
  it('control: a router call written in the interceptor itself is at the shell', () => {
    expect(edgesOf({ ...base,
      '/app/icp.ts': `${IMPORTS}export const icp = (req: any, next: any) => { inject(Router).navigate(['/c']); return next(req) }`,
      '/app/main.ts': MAIN('provideHttpClient(withInterceptors([icp]))', `import { icp } from './icp'`) })).toEqual(['n_scope_shell -> n_c may'])
  })
})

describe('D4: a guard receives the screens of the routes that name it, not those of its file', () => {
  const routes = `${IMP}import { g1, g2 } from './g'\nexport const routes = [ { path: 'a', component: A, canActivate: [g1] }, { path: 'b', component: B, canActivate: [g2] }, { path: 'c', component: C }, { path: 'd', component: D } ]`
  it('keeps two guards of one file apart', () => {
    expect(edgesOf({ '/app/a.ts': leaf('A'), ...REST, '/app/app.routes.ts': routes,
      '/app/g.ts': `${IMPORTS}export const g1 = () => { inject(Router).navigate(['/d']); return false }\nexport const g2 = () => { inject(Router).navigate(['/c']); return false }` })).toEqual(['n_a -> n_d may', 'n_b -> n_c may'])
  })
  it('gives a router call outside every named guard no screens for sharing the file', () => {
    expect(edgesOf({ '/app/a.ts': leaf('A'), ...REST, '/app/app.routes.ts': routes,
      '/app/g.ts': `${IMPORTS}export const g1 = () => false\nexport const g2 = () => false\nexport const helper = () => { inject(Router).navigate(['/d']) }` })).toEqual([])
  })
  it('gives a service a guard calls that guard\'s screens only', () => {
    expect(edgesOf({ '/app/a.ts': leaf('A'), ...REST, '/app/app.routes.ts': routes,
      '/app/s.ts': `${IMPORTS}@Injectable({ providedIn: 'root' }) export class S { r = inject(Router); go() { this.r.navigate(['/c']) } }`,
      '/app/g.ts': `${IMPORTS}import { S } from './s'\nexport const g1 = () => { inject(S).go(); return false }\nexport const g2 = () => false` })).toEqual(['n_a -> n_c may'])
  })
  it('control: a class guard still receives the screens of its route', () => {
    expect(edgesOf({ '/app/a.ts': leaf('A'), ...REST,
      '/app/app.routes.ts': `${IMP}import { G } from './g'\nexport const routes = [ { path: 'a', component: A, canActivate: [G] }, { path: 'b', component: B }, { path: 'c', component: C }, { path: 'd', component: D } ]`,
      '/app/g.ts': `${IMPORTS}@Injectable({ providedIn: 'root' }) export class G { r = inject(Router); canActivate() { this.r.navigate(['/d']); return false } }` })).toEqual(['n_a -> n_d may'])
  })
})

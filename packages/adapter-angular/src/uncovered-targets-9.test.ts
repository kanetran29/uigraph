// Tests for the target and route rules the demotion-rule sweep found no test for, and for the
// rule a relative link that climbs above the root needs. The comment names the mutant each kills.
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'
import { rendered } from './test-imports'

function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
}
const page = (cls: string, tpl = '<router-outlet></router-outlet>') =>
  `${rendered(tpl).head}import { Component } from '@angular/core'\n@Component({ selector: 'x-${cls.toLowerCase()}', standalone: true, ${rendered(tpl).imports}template: '${tpl}' })\nexport class ${cls} {}`

// Each test builds dozens of in-memory projects, so the 5 s default is too tight under load.
describe('targets with interpolated, concatenated and empty parts (D1 D2 D3 D5 D6 D7)', { timeout: 60_000 }, () => {
  const BASE = [
    'clients', 'clients/:id', 'clients/:id/edit', 'clients/:id/loans-accounts/:acc',
    'clients/:id/loans-accounts/:acc/general', 'clients/:id/loans-accounts/:acc/charges',
    'clients/:id/loans-accounts/:acc/transactions/:tid/edit', 'about', 'login',
  ].map((p) => `{ path: '${p}', component: P }`)
  /** One site in a component routed at /src, over the client routes plus `extra`; returns `[destination, modality]` of every edge it draws and the soundiness note kinds. */
  const site = (where: { body?: string; tpl?: string; html?: string | null; pre?: string; post?: string; field?: string; deco?: string; ext?: string; base?: string }, extra: string[] = []) => {
    const body = where.body ?? ''
    const flag = process.env.UIGRAPH_MAY_REASONS
    process.env.UIGRAPH_MAY_REASONS = '1'
    const tpl = where.tpl ?? '<button (click)="go()">x</button>'
    const meta = where.html === undefined ? `template: \`${tpl}\`` : `templateUrl: './src.component.html'`
    const { graph, soundiness } = extractGraph(inMemory({
      ...(typeof where.html === 'string' ? { '/app/src.component.html': where.html } : {}),
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Src } from './src.component'\nexport const routes: Routes = [\n  { path: 'src', component: Src },\n  ${[...BASE, ...extra].join(',\n  ')},\n]`,
      ...(where.base === undefined ? {} : { '/app/base.ts': `import { Directive, Input } from '@angular/core'\n${where.base}` }),
      '/app/p.component.ts': page('P'),
      '/app/src.component.ts': `import { Component, inject, Input, ViewChild } from '@angular/core'\nimport { Router } from '@angular/router'\n${where.pre ?? ''}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, ${where.deco ?? ''}${meta} })\nexport class Src ${where.ext ?? ''}{ private router = inject(Router); @Input() id = 'x'; @Input() acc = 'y'; @Input() t = 'clients'; ${where.field ?? ''} go() { ${body} } }\n${where.post ?? ''}`,
    }), '/app')
    if (flag === undefined) delete process.env.UIGRAPH_MAY_REASONS
    else process.env.UIGRAPH_MAY_REASONS = flag
    const label = new Map(graph.nodes.map((n) => [n.id, n.route ?? `unknown:${n.kind}`]))
    const own = graph.edges.filter((e) => e.from === routeId('/src'))
    const edges = own.map((e) => [label.get(e.to), e.modality] as const)
    const reasons = [...new Set(own.flatMap((e) => [e.witness, ...(e.mergedWitnesses ?? [])]).flatMap((w) => (w as { reasons?: string[] } | undefined)?.reasons ?? []))].sort()
    return { edges, to: edges.map(([d]) => d).sort(), notes: soundiness.map((s) => s.kind), reasons }
  }
  const L = 'clients/:id/loans-accounts/:acc'.replace(/^/, '/')

  /** The three ways a target reads `s` off the object `o` the case names, each as a site for `site`. */
  const reads = (e: string, extra: { pre?: string; field?: string } = {}) => [
    { ...extra, body: 'this.router.navigateByUrl(`/clients/5/${' + e + '}`)' },
    { ...extra, body: `this.router.navigateByUrl('/clients/5/' + ${e})` },
    { ...extra, body: `this.router.navigate(['/clients/5/' + ${e}])` },
  ]
  const mustOf = (where: Parameters<typeof site>[0]) => site(where).edges.filter(([, m]) => m === 'must')

  /** The sites that read the address `e` (an expression that names '/about') four ways: a template span, a `+` chain, a direct argument, and a commands array. */
  const addressSites = (e: string, extra: { pre?: string; field?: string; post?: string; ext?: string; deco?: string } = {}) => [
    { ...extra, body: 'this.router.navigateByUrl(`${' + e + '}`)' },
    { ...extra, body: `this.router.navigateByUrl('' + ${e})` },
    { ...extra, body: `this.router.navigateByUrl(${e})` },
    { ...extra, body: `this.router.navigate([${e}])` },
    { ...extra, body: `this.router.navigate(['' + ${e}])` },
  ]
  /** The sites that read the field `seg`, in a call and in a bound link, through the class-field reader and the template-field reader. */
  const fieldSites = (extra: { pre?: string; field?: string; post?: string; ext?: string; deco?: string }) => [
    { ...extra, body: 'this.router.navigateByUrl(this.seg)' },
    { ...extra, body: 'this.router.navigate([this.seg])' },
    { ...extra, tpl: `<a [routerLink]="seg">e</a>` },
    { ...extra, tpl: `<a [routerLink]="'' + seg">e</a>` },
    { ...extra, tpl: `<a [routerLink]="['' + seg]">e</a>` },
  ]
  const MAY = 'target value may change'
  const NOT_READABLE = 'metadata not readable'
  const SCOPE_UNREAD = 'link directive scope not read'
  const DYNAMIC = [['unknown:unknown', 'unknown']]
  const ABOUT = (modality: string) => [['/about', modality]]

  it('I3 G15: a member of the reading class that changes or is not a plain initialised property ends the lookup', () => {
    const helper = `class Helper { readonly seg = '/about' }`
    const cases = [
      { field: `@Input() seg = '';`, pre: helper },
      { field: `@Input() seg = '';`, pre: `const seg = '/about'` },
      { field: `seg!: string;`, pre: `const seg = '/about'` },
      { field: `get seg() { return Math.random() > 0.5 ? '/about' : '/login' }`, pre: helper },
      { field: `seg = '/x'; set(v: string) { this.seg = v }`, pre: helper },
      { field: `seg(): string { return '/login' }`, pre: `const seg = '/about'` },
      { field: `constructor(readonly seg: string) {}`, pre: `const seg = '/about'` },
    ]
    for (const c of cases) {
      for (const where of [{ ...c, body: 'this.router.navigateByUrl(this.seg)' }, { ...c, tpl: `<a [routerLink]="seg">e</a>` }]) {
        expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
      }
    }
  })

  it('I4 G15: a later computed key that may name the property voids it, a computed key of another constant name does not', () => {
    for (const pre of [`const O = { seg: '/about', ['s' + 'eg']: '/login' }`, `const O = { seg: '/about', ['seg']: '/login' }`, `const O = { seg: '/about', [dyn()]: '/login' }\ndeclare function dyn(): string`]) {
      expect(site({ body: 'this.router.navigateByUrl(O.seg)', pre }).edges, pre).toEqual(DYNAMIC)
    }
    expect(site({ body: `this.router.navigateByUrl('/clients/5/' + O.seg)`, pre: `const O = { seg: 'edit', ['s' + 'eg']: 'notes' }` }).edges).toEqual([ ['/clients/:id', 'may'], ['/clients/:id/edit', 'may'], ['/clients/:id/loans-accounts/:acc', 'may'], ['/clients/:id/loans-accounts/:acc/general', 'may'], ['/clients/:id/loans-accounts/:acc/charges', 'may'], ['/clients/:id/loans-accounts/:acc/transactions/:tid/edit', 'may'] ])
    expect(site({ body: 'this.router.navigateByUrl(O.seg)', pre: `const O = { seg: '/about', ['other']: '/login' }` }).edges).toEqual(ABOUT('must'))
  })

  it('I5 G15: an input named by a metadata the reader shows, or one it cannot show (a spread is not a shown form, G20), is not constant', () => {
    const changes = [
      { deco: 'inputs: INS, ', pre: `const INS = ['seg']` },
      { deco: 'inputs: [`seg`], ' },
      { deco: `inputs: ['seg: alias'], ` },
      { deco: `inputs: [{ name: 'seg', alias: 'a' }], ` },
    ]
    for (const c of changes) for (const where of fieldSites({ ...c, field: `readonly seg = '/about';` })) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
    const unreadable = [
      { deco: 'inputs: make(), ', pre: `declare function make(): string[]`, reasons: [MAY] },
      { deco: '...make(), ', pre: `declare function make(): object`, reasons: [NOT_READABLE, MAY] },
      { deco: '...META, ', pre: `const META = { inputs: ['seg'] }`, reasons: [NOT_READABLE, MAY] },
    ]
    for (const { reasons, ...c } of unreadable) {
      for (const where of fieldSites({ ...c, field: `readonly seg = '/about';` })) {
        const r = site(where)
        expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('may'))
        // A spread that may replace any key leaves the link directive's scope unread too, which a bound link also reports.
        const want = 'tpl' in where && c.deco.startsWith('...') ? [SCOPE_UNREAD, ...reasons] : reasons
        expect(r.reasons, JSON.stringify(where)).toEqual(want)
      }
    }
    for (const where of fieldSites({ deco: `inputs: ['other'], `, field: `readonly seg = '/about';` })) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('must'))
  })

  it('I6 G3 G14: a lone bound command that is not resolved is the dynamic target, as an interpolation is', () => {
    expect(site({ tpl: `<a [routerLink]="[id]">e</a>` }).edges).toEqual(DYNAMIC)
    expect(site({ tpl: `<a routerLink="{{id}}">e</a>` }).edges).toEqual(DYNAMIC)
  })

  it('G24: a later command is one segment, so a known climb and a bound command are a pattern under the base, judged once resolved', () => {
    // From /src, './' and one segment is /src/<id>, which no route declares: no edge, not the dynamic target.
    expect(site({ tpl: `<a [routerLink]="['./', id]">e</a>` }).edges).toEqual([])
  })

  it('B1a gate G1: a template of the component, inline or external, that writes or hands on an object or array field it holds is not constant', () => {
    const obj = `readonly c = { p: '/about' };`
    const arr = `readonly l = ['/about'];`
    const readC = `<a [routerLink]="c.p">e</a>`
    const readL = `<a [routerLink]="l">e</a>`
    const writes = [
      { field: obj, html: `<button (click)="c.p = '/login'">x</button>${readC}` },
      { field: obj, body: 'this.router.navigateByUrl(this.c.p)', html: `<button (click)="c.p = '/login'">x</button>` },
      { field: arr, html: `<button (click)="l.push('/x')">x</button>${readL}` },
      { field: obj, tpl: `<input [(ngModel)]="c.p">${readC}` },
      { field: obj, html: `<input [(ngModel)]="c.p">${readC}` },
      { field: arr, tpl: `<input [(ngModel)]="l[0]">${readL}` },
      { field: arr, html: `<input bindon-ngModel="l[0]">${readL}` },
      { field: obj, tpl: `<button (click)="c.p++">x</button>${readC}` },
      { field: obj, tpl: `<button (click)="a(); delete c.p">x</button>${readC}` },
    ]
    for (const where of writes) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
    const escapes = [
      { field: `${obj} mut(o: { p: string }) { o.p = '/login' }`, tpl: `<button (click)="mut(c)">x</button>${readC}` },
      { field: `${obj} mut(o: { p: string }) { o.p = '/login' }`, html: `<button (click)="mut(c)">x</button>${readC}` },
      { field: obj, tpl: `<x-child [item]="c"></x-child>${readC}` },
      { field: obj, tpl: `<p>{{ c | json }}</p>${readC}` },
    ]
    for (const where of escapes) {
      const r = site(where)
      expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('may'))
      expect(r.reasons, JSON.stringify(where)).toEqual([MAY])
    }
    const unreadable = site({ field: obj, html: null, body: 'this.router.navigateByUrl(this.c.p)' })
    expect(unreadable.edges).toEqual(ABOUT('may'))
    const controls = [
      { field: obj, html: readC },
      { field: obj, tpl: readC },
      { field: obj, html: `<p>{{ c.p }}</p>${readC}` },
      { field: arr, html: `<p>{{ l[0] }} {{ l.length }}</p>${readL}` },
      { field: obj, html: `<button (click)="go(c.p)">x</button>${readC}` },
    ]
    for (const where of controls) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('must'))
  })

  it('B1a gate G2: a template that writes a string field makes it dynamic, one that does not leaves it at may', () => {
    const field = `seg = '/about';`
    const writes = [
      { field, tpl: `<a [routerLink]="seg">e</a><button (click)="seg = '/login'">x</button>` },
      { field, html: `<a [routerLink]="seg">e</a><button (click)="seg = '/login'">x</button>` },
      { field, body: 'this.router.navigateByUrl(this.seg)', tpl: `<button (click)="seg = '/login'">x</button>` },
      { field, tpl: `<input [(ngModel)]="seg"><a [routerLink]="seg">e</a>` },
      { field: `seg = 'about';`, tpl: `<a [routerLink]="'/' + seg">e</a><button (click)="seg = 'login'">x</button>` },
    ]
    for (const where of writes) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
    const control = site({ field, tpl: `<a [routerLink]="seg">e</a>` })
    expect(control.edges).toEqual(ABOUT('may'))
    expect(control.reasons).toEqual([MAY])
    expect(site({ field, html: `<a [routerLink]="seg">e</a><button (click)="other = seg">x</button>` }).edges).toEqual(ABOUT('may'))
  })

  it('B1a gate G3: the lookup follows the reading class and its base chain, and judges the field by what that chain does', () => {
    const helper = `class Helper { readonly seg = '/about' }\n`
    const cases = [
      { pre: `${helper}export class Base { @Input() seg = '' }`, ext: 'extends Base ' },
      { pre: `export class Base { @Input() seg = '' }\n${helper}`, ext: 'extends Base ' },
      { pre: `${helper}export class Base { readonly seg = '/about' }`, ext: 'extends Base ', deco: `inputs: ['seg'], ` },
      { pre: `export class Base { readonly seg = '/about' }`, ext: 'extends Base ', field: `constructor() { super(); (this as { seg: string }).seg = '/login' }` },
      { pre: `export class Base { seg = '/about' }`, ext: 'extends Base ', field: `set(v: string) { this.seg = v }` },
      { pre: `import { Directive } from '@angular/core'\n@Directive({ inputs: ['seg'] }) export class Base {}`, ext: 'extends Base ', field: `readonly seg = '/about';` },
    ]
    for (const c of cases) {
      for (const where of fieldSites({ ...c, field: c.field ?? '' })) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
    }
    const plain = { pre: `${helper}export class Base { readonly seg = '/about' }`, ext: 'extends Base ' }
    expect(site({ ...plain, body: 'this.router.navigateByUrl(this.seg)' }).edges).toEqual(DYNAMIC)
    expect(site({ ...plain, tpl: `<a [routerLink]="seg">e</a>` }).edges).toEqual(DYNAMIC)
    const unrelated = { pre: `${helper}export class Base {}`, ext: 'extends Base ' }
    expect(site({ ...unrelated, body: 'this.router.navigateByUrl(this.seg)' }).edges).toEqual(DYNAMIC)
    expect(site({ ...unrelated, tpl: `<a [routerLink]="seg">e</a>` }).edges).toEqual(DYNAMIC)
  })
})

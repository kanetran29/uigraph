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

  it('B1a-review: a property of a const object that the program writes is not a constant', () => {
    const writes = ['o.s = this.t', 'o.s += this.t', 'delete o.s', 'Object.assign(o, { s: this.t })', '[o.s] = [this.t]', '({ a: o.s } = { a: this.t })', 'for (o.s of [this.t]) {}', "o['s'] = this.t"]
    for (const w of writes) {
      for (const use of ['this.router.navigateByUrl(`/clients/5/${o.s}`)', `this.router.navigateByUrl('/clients/5/' + o.s)`, `this.router.navigate(['/clients/5/' + o.s])`]) {
        const body = `const o = { s: 'edit' }; ${w}; ${use}`
        expect(site({ body }).edges.filter(([, m]) => m === 'must'), body).toEqual([])
      }
      const pre = `const O = { s: 'edit' }\nexport function setO(o: any, x: any) { ${w.replace(/\bo\b/g, 'O')} }`
      for (const where of [
        { body: 'this.router.navigateByUrl(`/clients/5/${O.s}`)', pre },
        { body: `this.router.navigateByUrl('/clients/5/' + O.s)`, pre },
        { body: `this.router.navigate(['/clients/5/' + O.s])`, pre },
        { tpl: `<a [routerLink]="'/clients/5/' + O.s">e</a>`, pre },
      ]) {
        expect(site(where).edges.filter(([, m]) => m === 'must'), `${w} ${JSON.stringify(where)}`).toEqual([])
      }
    }
  })

  it('B1a-review: a written property of a const object is not a constant when the target is the property itself', () => {
    expect(site({ body: `const o = { s: '/about' }; o.s = this.t; this.router.navigateByUrl(o.s)` }).edges).toEqual(DYNAMIC)
    const pre = `const O = { s: '/about' }\nexport function setO(x: any) { O.s = x }`
    expect(site({ body: 'this.router.navigateByUrl(O.s)', pre }).edges).toEqual(DYNAMIC)
    expect(site({ body: 'this.router.navigateByUrl(O.s)', pre: `const O = { s: '/about' }` }).edges).toEqual([['/about', 'must']])
  })

  it('B1a-review: a property of a const object nothing writes is still read by value', () => {
    expect(site({ body: "const o = { s: 'edit' }; const t = o.s; this.router.navigateByUrl(`/clients/5/${o.s}`)" }).edges).toEqual([['/clients/:id/edit', 'must']])
  })

  it('B1a-review: a concatenated operand is the binding the site names, not a constant of the same spelling', () => {
    const cases: { body?: string; tpl?: string; pre?: string; field?: string }[] = [
      { body: `((seg = this.t) => { this.router.navigate(['/clients/5/' + seg]) })()`, pre: `const seg = 'edit'` },
      { body: `const seg = this.t; this.router.navigate(['/clients/5/' + seg])`, pre: `const seg = 'edit'` },
      { body: `const seg = this.t; this.router.navigate(['/clients/5/' + seg])`, field: `readonly seg = 'edit';` },
      { tpl: `@let seg = t; <a [routerLink]="'/clients/5/' + seg">e</a>`, field: `readonly seg = 'edit';` },
      { tpl: `<a *ngFor="let seg of ids" [routerLink]="['/clients/5/' + seg]">e</a>`, field: `readonly seg = 'edit';` },
      { tpl: `<a [routerLink]="'/clients/5/' + seg">e</a>`, pre: `const seg = 'edit'` },
    ]
    for (const where of cases) expect(site(where).edges.filter(([, m]) => m === 'must'), JSON.stringify(where)).toEqual([])
  })

  it('B1a-review: a concatenated operand that is a constant in scope is still read by value', () => {
    expect(site({ body: `const seg = 'edit'; this.router.navigate(['/clients/5/' + seg])` }).edges).toEqual([['/clients/:id/edit', 'must']])
    expect(site({ body: `this.router.navigate(['/clients/5/' + seg])`, pre: `const seg = 'edit'` }).edges).toEqual([['/clients/:id/edit', 'must']])
    expect(site({ tpl: `<a [routerLink]="'/clients/5/' + seg">e</a>`, field: `readonly seg = 'edit';` }).edges).toEqual([['/clients/:id/edit', 'must']])
  })

  it('G14: a target whose only static part is the root, the empty string or a climb is the dynamic target', () => {
    for (const where of [
      { body: `this.router.navigate(['/', this.t])` },
      { body: `this.router.navigate(['', this.t])` },
      { tpl: `<a [routerLink]="['/', t]">e</a>` },
      { tpl: `<a [routerLink]="['', t]">e</a>` },
      { tpl: `<a routerLink="../{{id}}">e</a>` },
      { tpl: `<a routerLink="/{{id}}">e</a>` },
      { body: 'this.router.navigate([`/${this.t}`])' },
    ]) {
      expect(site(where).edges, JSON.stringify(where)).toEqual([['unknown:unknown', 'unknown']])
    }
  })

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
  const DYNAMIC = [['unknown:unknown', 'unknown']]
  const ABOUT = (modality: string) => [['/about', modality]]
})

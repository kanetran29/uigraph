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

  it('H2b: a property an object literal spread can override is not a constant', () => {
    for (const where of [
      ...reads('o.s', { field: '' }).map((w) => ({ body: `const o = { s: 'edit', ...this.extra }; ${w.body}` })),
      ...reads('O.s', { pre: `const X: any = {};\nconst O = { s: 'edit', ...X };` }),
    ]) expect(mustOf(where), JSON.stringify(where)).toEqual([])
    expect(mustOf({ body: `const o = { s: '/about', ...this.extra }; this.router.navigateByUrl(o.s)` })).toEqual([])
    expect(mustOf({ tpl: `<a [routerLink]="'/clients/5/' + seg">e</a>`, field: 'readonly seg = O.s;', pre: `const X: any = {};\nconst O = { s: 'edit', ...X };` })).toEqual([])
  })

  it('H2b controls: a spread before the property leaves it constant', () => {
    for (const where of reads('o.s').map((w) => ({ body: `const o = { ...this.extra, s: 'edit' }; ${w.body}` }))) expect(site(where).edges, JSON.stringify(where)).toEqual([['/clients/:id/edit', 'must']])
  })

  it('H2c: a readonly field a base class declares or writes is not one the template can read as constant', () => {
    const tpl = `<a [routerLink]="'/clients/5/' + seg">e</a>`
    const tplArr = `<a [routerLink]="['/clients/5/' + seg]">e</a>`
    const field = `override readonly seg = 'edit';`
    for (const w of [
      { pre: `export class Base { seg = 'x'; set(v: string) { this.seg = v } }`, ext: 'extends Base ', field },
      { pre: `export class Base { seg = 'x' }`, ext: 'extends Base ', field },
      { pre: `export class Mid { seg = 'x'; set(v: string) { this.seg = v } }\nexport class Base extends Mid {}`, ext: 'extends Base ', field },
      { pre: `import { Base } from './missing'`, ext: 'extends Base ', field: `readonly seg = 'edit';` },
    ]) {
      for (const t of [tpl, tplArr]) expect(mustOf({ ...w, tpl: t }), JSON.stringify(w)).toEqual([])
    }
    expect(site({ pre: `export class Base { other = 'x'; set(v: string) { this.other = v } }`, ext: 'extends Base ', field: `readonly seg = 'edit';`, tpl }).edges).toEqual([['/clients/:id/edit', 'must']])
    expect(site({ field: `readonly seg = 'edit';`, tpl }).edges).toEqual([['/clients/:id/edit', 'must']])
  })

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

  it('G15 (1): a definite write to the object makes the target dynamic', () => {
    const writes = ['O.s = x', 'O.s += x', 'O.s++', 'delete O.s', 'Object.assign(O, { s: x })', '[O.s] = [x]', "O['s'] = x", 'for (O.s of [x]) {}', '({ a: O.s } = { a: x })']
    for (const w of writes) {
      const pre = `const O = { s: '/about' }\nexport function w(x: any) { ${w} }`
      for (const where of [...addressSites('O.s', { pre }), { pre, field: 'readonly seg = O.s;', tpl: `<a [routerLink]="'' + seg">e</a>` }]) {
        expect(site(where).edges, `${w} ${JSON.stringify(where)}`).toEqual(DYNAMIC)
      }
    }
    for (const body of [`const o = { s: '/about' }; o.s = this.t; this.router.navigateByUrl(o.s)`, "const o = { s: '/about' }; o.s = this.t; this.router.navigateByUrl(`${o.s}`)", `const o = { s: '/about', ...this.extra }; this.router.navigateByUrl('' + o.s)`]) {
      expect(site({ body }).edges, body).toEqual(DYNAMIC)
    }
    expect(site({ body: `let s = '/about'; s = this.t; this.router.navigateByUrl(s)` }).edges).toEqual(DYNAMIC)
  })

  it('G15 (1): an Angular input, a field the class writes, or a field a base class writes makes the target dynamic', () => {
    const cases = [
      { field: `@Input() seg = '/about';` },
      { field: `@Input() readonly seg = '/about';` },
      { field: `readonly seg = '/about';`, deco: `inputs: ['seg'], ` },
      { field: `seg = '/about'; set(v: string) { this.seg = v }` },
      { field: `readonly seg = '/about';`, pre: `export class Base { seg = 'x'; set(v: string) { this.seg = v } }`, ext: 'extends Base ' },
      { field: `readonly seg = '/about';`, pre: `export class Mid { seg = 'x'; set(v: string) { this.seg = v } }\nexport class Base extends Mid {}`, ext: 'extends Base ' },
    ]
    for (const c of cases) for (const where of fieldSites(c)) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
  })

  it('G15 (2): an object that escapes is read as declared, held at may with its own reason, never must', () => {
    const escapes = [
      `const O = { s: '/about' }\nconst A = O\nexport const keep = A`,
      `const O = { s: '/about' }\nexport const L = [O]`,
      `const O = { s: '/about' }\nfunction sink(o: unknown) { return o }\nsink(O)`,
      `const O = { s: '/about' }\nexport const { s: copy } = O`,
      `const O = { s: '/about' }\nexport function w(t: string) { [O].forEach((o) => { o.s = t }) }`,
    ]
    for (const pre of escapes) {
      for (const where of [...addressSites('O.s', { pre }), { pre, field: 'readonly seg = O.s;', tpl: `<a [routerLink]="'' + seg">e</a>` }, { pre, field: 'readonly seg = O.s;', tpl: `<a [routerLink]="seg">e</a>` }]) {
        const r = site(where)
        expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('may'))
        expect(r.reasons, JSON.stringify(where)).toEqual([MAY])
      }
    }
  })
})

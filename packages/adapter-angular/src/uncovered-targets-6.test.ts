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
      '/app/src.component.ts': `import { Component, inject, Input, ViewChild } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n${where.pre ?? ''}\n@Component({ selector: 'x-src', standalone: true, imports: [RouterLink], ${where.deco ?? ''}${meta} })\nexport class Src ${where.ext ?? ''}{ private router = inject(Router); @Input() id = 'x'; @Input() acc = 'y'; @Input() t = 'clients'; ${where.field ?? ''} go() { ${body} } }\n${where.post ?? ''}`,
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

  it('B1a-review2: a const object that escapes is not a constant, whatever reads it', () => {
    const forms: { pre: string; field?: string; e: string }[] = [
      { pre: `const O = { s: 'V' }\nconst P = O\nexport function w(t: string) { P.s = t }`, e: 'O.s' },
      { pre: `const O = { s: 'V' }\nfunction sink(a: number, o: any) { o.s = 'zzz' }\nsink(1, O)`, e: 'O.s' },
      { pre: `const O = { s: 'V', set(v: string) { this.s = v } }\nexport function w(t: string) { O.set(t) }`, e: 'O.s' },
      { pre: `const ROOT = { cfg: { s: 'V' } }\nconst { cfg } = ROOT\nexport function w(t: string) { cfg.s = t }`, e: 'ROOT.cfg.s' },
      { pre: `const ROOT = { cfg: { s: 'V' } }\nconst c = ROOT.cfg\nexport function w(t: string) { c.s = t }`, e: 'ROOT.cfg.s' },
      { pre: `const O = { s: 'V' }`, field: `o = O; w(t: string) { this.o.s = t }`, e: 'O.s' },
    ]
    for (const f of forms) {
      const bodies = (e: string, val: string) => val === 'edit'
        ? ['this.router.navigateByUrl(`/clients/5/${' + e + '}`)', `this.router.navigateByUrl('/clients/5/' + ${e})`, `this.router.navigate(['/clients/5/' + ${e}])`]
        : [`this.router.navigateByUrl(${e})`]
      for (const val of ['edit', '/about']) {
        for (const body of bodies(f.e, val)) {
          const where = { body, pre: f.pre.replace('V', val), field: f.field }
          expect(site(where).edges.filter(([, m]) => m === 'must'), JSON.stringify(where)).toEqual([])
        }
      }
    }
    const pre = `const ROOT = { cfg: { s: 'edit' } }`
    expect(site({ body: 'this.router.navigateByUrl(`/clients/5/${ROOT.cfg.s}`)', pre }).edges).toEqual([['/clients/:id/edit', 'must']])
  })

  it('B1a-review2: navigateByUrl in controls mode drops the query like the router call does', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { Src } from './src.component'\nimport { P } from './p.component'\nexport const routes: Routes = [{ path: 'src', component: Src }, { path: 'about', component: P }]`,
      '/app/p.component.ts': page('P'),
      '/app/src.component.ts': `import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\n@Component({ selector: 'x-src', standalone: true, template: '<button (click)="go()">x</button>' })\nexport class Src { private router = inject(Router); t = 'q'; go() { this.router.navigateByUrl('/about?q=' + this.t) } }`,
    }), '/app', { controls: true })
    const control = graph.nodes.find((n) => n.kind === 'control')?.id
    expect(graph.edges.filter((e) => e.from === control).map((e) => [e.to, e.modality])).toEqual([[routeId('/about'), 'must']])
  })

  /** The three ways a target reads `s` off the object `o` the case names, each as a site for `site`. */
  const reads = (e: string, extra: { pre?: string; field?: string } = {}) => [
    { ...extra, body: 'this.router.navigateByUrl(`/clients/5/${' + e + '}`)' },
    { ...extra, body: `this.router.navigateByUrl('/clients/5/' + ${e})` },
    { ...extra, body: `this.router.navigate(['/clients/5/' + ${e}])` },
  ]
  const mustOf = (where: Parameters<typeof site>[0]) => site(where).edges.filter(([, m]) => m === 'must')

  it('H2a: an object reached through a bare array element is an escape, so a target read off it is never must', () => {
    const pres = [
      `const O = { s: 'edit' };\nconst L = [O];\nexport function w(x: string) { L[0].s = x; }`,
      `const O = { s: 'edit' };\nexport function w(x: string) { [O].forEach((o) => { o.s = x; }); }`,
    ]
    for (const pre of pres) {
      for (const where of reads('O.s', { pre })) expect(mustOf(where), JSON.stringify(where)).toEqual([])
      expect(mustOf({ tpl: `<a [routerLink]="'/clients/5/' + seg">e</a>`, field: 'readonly seg = O.s;', pre }), pre).toEqual([])
    }
  })

  it('H2a controls: a const object read only through its properties, or through Object.values, is still read by value', () => {
    for (const pre of [`const O = { s: 'edit' };`, `const O = { s: 'edit' };\nexport const all = Object.values(O);`, `const O = { s: 'edit' };\nexport const ks = Object.keys(O);\nexport const es = Object.entries(O);`]) {
      for (const where of reads('O.s', { pre })) expect(site(where).edges, JSON.stringify(where)).toEqual([['/clients/:id/edit', 'must']])
    }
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
})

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

  it('G14: a fully constant target that spells the root is the literal root', () => {
    const root = [`{ path: '', component: P }`]
    expect(site({ body: `this.router.navigateByUrl('/' + '')` }, root).edges).toEqual([['/', 'must']])
    expect(site({ body: 'this.router.navigateByUrl(`/${ROOT}`)', pre: `const ROOT = ''` }, root).edges).toEqual([['/', 'must']])
    expect(site({ body: `this.router.navigate(['/'])` }, root).edges).toEqual([['/', 'must']])
  })

  it('G13: the tail of a concatenation prefix may be empty, so a route equal to the prefix counts', () => {
    const r = site({ body: `this.router.navigateByUrl('/clients/' + this.id)` })
    expect(r.edges.map(([d, m]) => `${d} ${m}`).sort()).toEqual(['/clients may', '/clients/:id may', '/clients/:id/edit may', '/clients/:id/loans-accounts/:acc may', '/clients/:id/loans-accounts/:acc/charges may', '/clients/:id/loans-accounts/:acc/general may', '/clients/:id/loans-accounts/:acc/transactions/:tid/edit may'])
    expect(site({ body: `this.router.navigateByUrl('/about' + this.id)` }).edges).toEqual([['/about', 'may']])
  })

  it('G13: a prefix that does not end in a slash matches its last segment as a segment prefix', () => {
    expect(site({ body: `this.router.navigateByUrl('/clients/5/ed' + this.t)` }).edges).toEqual([['/clients/:id/edit', 'may']])
    expect(site({ body: `this.router.navigateByUrl('/abo' + this.t)` }).edges).toEqual([['/about', 'may']])
    expect(site({ body: `this.router.navigateByUrl('/zzz' + this.t)` }).edges).toEqual([])
  })

  it('G13: a command array prefix keeps its tail as a separate, non-empty segment', () => {
    expect(site({ tpl: `<a [routerLink]="['/clients', t]">e</a>` }).edges).toEqual([['/clients/:id', 'may']])
  })

  it('D7: a prefix redirect at or above the prefix is noted as a redirect the reader does not follow, and is the dynamic target (R7)', () => {
    const r = site({ body: `this.router.navigateByUrl('/legacy/x/' + this.id)` }, [`{ path: 'legacy', redirectTo: 'clients' }`])
    expect(r.edges).toEqual(DYNAMIC)
    expect(r.notes).toContain('dynamic-target')
    const none = site({ body: `this.router.navigateByUrl('/legacy/x/' + this.id)` }, [`{ path: 'legacy', redirectTo: 'clients', pathMatch: 'full' }`])
    expect(none.edges).toEqual([])
    expect(none.notes).not.toContain('dynamic-target')
  })

  it('B1a-review: an operator of lower precedence than + makes a text path dynamic', () => {
    for (const where of [
      { tpl: `<a [routerLink]="'/clients/' + id ? '/about' : '/login'">e</a>` },
      { tpl: `<a [routerLink]="'/clients/' + id | async">e</a>` },
      { tpl: `<a [routerLink]="['/clients/' + id ? '/about' : '/login']">e</a>` },
      { tpl: `<a [routerLink]="'/clients/' + id || '/about'">e</a>` },
    ]) {
      expect(site(where).edges, JSON.stringify(where)).toEqual([['unknown:unknown', 'unknown']])
    }
    // A command that is a conditional of two constants is each of them (G28), whatever its condition reads.
    expect(site({ body: `this.router.navigate(['/clients/' + this.id ? '/about' : '/login'])` }).edges).toEqual([['/about', 'may'], ['/login', 'may']])
    expect(site({ tpl: `<a [routerLink]="'/clients/' + a?.id">e</a>` }).edges).toEqual([['/clients', 'may'], ['/clients/:id', 'may'], ['/clients/:id/edit', 'may'], ['/clients/:id/loans-accounts/:acc', 'may'], ['/clients/:id/loans-accounts/:acc/general', 'may'], ['/clients/:id/loans-accounts/:acc/charges', 'may'], ['/clients/:id/loans-accounts/:acc/transactions/:tid/edit', 'may']])
  })

  it('B1a-review: a reassigned let is not a constant, so a target built from it is never must', () => {
    const forms = [
      "let s = 'edit'; if (this.id) { s = 'zzz' } this.router.navigateByUrl(`/clients/5/${s}`)",
      "let s = 'edit'; if (this.id) { s = 'zzz' } this.router.navigateByUrl('/clients/5/' + s)",
      "let s = '/about'; if (this.id) { s = '/login' } this.router.navigateByUrl(s + '')",
    ]
    for (const body of forms) {
      const r = site({ body })
      expect(r.edges.filter(([, m]) => m === 'must'), body).toEqual([])
    }
  })

  it('B1a-review: a reassigned module-level let concatenated into a command is never must', () => {
    const pre = `let SEG = 'edit'\nexport function setSeg() { SEG = 'zzz' }`
    const forms = [
      `this.router.navigate(['/clients/5/' + SEG])`,
      `this.router.navigate(['/clients/' + SEG])`,
    ]
    for (const body of forms) {
      for (const where of [{ body, pre }, { tpl: `<a [routerLink]="['/clients/5/' + SEG]">e</a>`, pre }]) {
        expect(site(where).edges, JSON.stringify(where)).toEqual(body.includes("'/clients/' +") && 'body' in where ? [['/clients', 'may'], ['/clients/:id', 'may'], ['/clients/:id/edit', 'may'], ['/clients/:id/loans-accounts/:acc', 'may'], ['/clients/:id/loans-accounts/:acc/general', 'may'], ['/clients/:id/loans-accounts/:acc/charges', 'may'], ['/clients/:id/loans-accounts/:acc/transactions/:tid/edit', 'may']] : [['/clients/:id', 'may'], ['/clients/:id/edit', 'may'], ['/clients/:id/loans-accounts/:acc', 'may'], ['/clients/:id/loans-accounts/:acc/general', 'may'], ['/clients/:id/loans-accounts/:acc/charges', 'may'], ['/clients/:id/loans-accounts/:acc/transactions/:tid/edit', 'may']])
      }
    }
    const both = site({ body: `this.router.navigate([HEAD + SEG])`, pre: `${pre}\nlet HEAD = '/clients/5/'\nexport function setHead() { HEAD = '/x/' }` })
    expect(both.edges).toEqual(DYNAMIC)
  })

  it('B1a-review: a reassigned imported let concatenated into a command is never must', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Src } from './src.component'\nexport const routes: Routes = [{ path: 'src', component: Src }, { path: 'clients/:id/edit', component: P }]`,
      '/app/p.component.ts': page('P'),
      '/app/c.ts': `export let SEG = 'edit'\nexport function setSeg() { SEG = 'zzz' }`,
      '/app/src.component.ts': `import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { SEG } from './c'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '<button (click)="go()">x</button>' })\nexport class Src { private router = inject(Router); go() { this.router.navigate(['/clients/5/' + SEG]) } }`,
    }), '/app')
    expect(graph.edges.filter((e) => e.from === routeId('/src') && e.modality === 'must')).toEqual([])
  })

  it('B1a-review: a const binding is still read by value', () => {
    const r = site({ body: 'const s = `edit`; this.router.navigateByUrl(`/clients/5/${s}`)' })
    expect(r.edges).toEqual([['/clients/:id/edit', 'must']])
  })

  it('B1a-review: a redirect that is the first match for some instance of a hole target gets an edge', () => {
    const r = site({ body: 'this.router.navigate([`/${this.t}/edit`])' }, [`{ path: 'old/edit', redirectTo: '/about' }`])
    expect(r.edges).toEqual([['/clients/:id', 'may'], ['/about', 'may']])
  })

  it('B1a-review: a catch-all that answers an instance of a hole target gets an edge', () => {
    const r = site({ body: 'this.router.navigate([`/${this.t}/edit`])' }, [`{ path: '**', component: P }`])
    expect(r.edges).toEqual([['/clients/:id', 'may'], ['*', 'may']])
  })

  it('B1a-review: a componentless parent whose empty-path child redirects is reached where the redirect lands', () => {
    const r = site(
      { body: 'this.router.navigate([`/${this.t}/${this.id}/loans/${this.acc}`])' },
      [`{ path: 'clients/:cid/loans/:lid', children: [{ path: '', redirectTo: 'general', pathMatch: 'full' }, { path: 'general', component: P }] }`],
    )
    expect(r.edges).toEqual([['/clients/:cid/loans/:lid/general', 'may']])
    expect(r.notes).not.toContain('dynamic-target')
  })

  it('B1a-review2: a template concatenation operand is a field the component itself fixes, and nothing else', () => {
    const uses = (e: string) => [`<a [routerLink]="'/clients/5/' + ${e}">e</a>`, `<a [routerLink]="['/clients/5/' + ${e}]">e</a>`]
    const unfixed: { tpl?: (u: string) => string; pre?: string; field?: string; deco?: string; ext?: string }[] = [
      { tpl: (u) => `<input #seg>${u}`, field: `readonly seg = 'edit';` },
      { tpl: (u) => `<input ref-seg>${u}`, field: `readonly seg = 'edit';` },
      { tpl: (u) => `<input #seg="ngModel">${u}`, field: `readonly seg = 'edit';` },
      { field: `@Input() readonly seg = 'edit';` },
      { field: `@Input() seg = SEG;`, pre: `const SEG = 'edit'` },
      { field: `readonly seg = 'edit';`, deco: `inputs: ['seg'], ` },
      { field: `@ViewChild('x') readonly seg = 'edit';` },
      { pre: `class Helper { readonly seg = 'edit' }` },
      { pre: `class Base { readonly seg = 'edit' }`, ext: 'extends Base ' },
      { pre: `class Base { readonly seg = 'zzz' }`, ext: 'extends Base ', field: `readonly seg = 'edit';` },
      { field: `static readonly seg = 'edit';` },
      { field: `seg = SEG;`, pre: `const SEG = 'edit'\nexport function w(c: any) { c.seg = 'zzz' }` },
    ]
    for (const w of unfixed) {
      for (const u of uses('seg')) {
        const where = { tpl: w.tpl ? w.tpl(u) : u, pre: w.pre, field: w.field, deco: w.deco, ext: w.ext }
        expect(site(where).edges.filter(([, m]) => m === 'must'), JSON.stringify(where)).toEqual([])
      }
    }
    const own = { field: `readonly seg = 'edit';` }
    for (const u of uses('seg')) expect(site({ ...own, tpl: u }).edges, u).toEqual([['/clients/:id/edit', 'must']])
    for (const u of uses('this.seg')) expect(site({ ...own, tpl: `<input #seg>${u}` }).edges, u).toEqual([['/clients/:id/edit', 'must']])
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

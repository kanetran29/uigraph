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
  const DYNAMIC = [['unknown:unknown', 'unknown']]
  const ABOUT = (modality: string) => [['/about', modality]]

  it('G15 (2): a field that is not readonly, or a base that cannot be resolved or declares the name, is read and held at may', () => {
    const cases = [
      { field: `seg = '/about';` },
      { field: `readonly seg = '/about';`, pre: `import { Base } from './missing'`, ext: 'extends Base ' },
      { field: `override readonly seg = '/about';`, pre: `export class Base { seg = 'x' }`, ext: 'extends Base ' },
    ]
    for (const c of cases) {
      for (const where of fieldSites(c)) {
        const r = site(where)
        expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('may'))
        // A base the reader cannot resolve also holds the class's own navigations at may, with a reason of its own.
        expect(r.reasons.filter((x) => x !== 'base class not read'), JSON.stringify(where)).toEqual([MAY])
      }
    }
  })

  it('D13b: a second component in the file does not hide the reader\'s own readonly field, which is read from its own class', () => {
    const c = { field: `readonly seg = '/about';`, post: `import { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-o', standalone: true, template: '' })\nexport class Other { readonly seg = '/zzz' }` }
    for (const where of fieldSites(c)) {
      const r = site(where)
      expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('must'))
      expect(r.reasons, JSON.stringify(where)).toEqual([])
    }
  })

  it('G15 (3): a literal, a never-written binding, an object only read, and an own readonly field are shown constant and give must', () => {
    for (const pre of [
      `const O = { s: '/about' }`,
      `const O = { s: '/about' }\nexport const all = Object.values(O)`,
      `const O = { s: '/about' }\nexport const ks = Object.keys(O)\nexport const es = Object.entries(O)`,
      `const O = { s: '/about' } as const`,
    ]) {
      for (const where of [...addressSites('O.s', { pre }), { pre, field: 'readonly seg = O.s;', tpl: `<a [routerLink]="'' + seg">e</a>` }]) {
        const r = site(where)
        expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('must'))
        expect(r.reasons, JSON.stringify(where)).toEqual([])
      }
    }
    for (const where of [...addressSites('S', { pre: `let S = '/about'` }), ...addressSites('S', { pre: `const S = '/about'` })]) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('must'))
    for (const where of [
      { body: `const o = { s: '/about' }; this.router.navigateByUrl(o.s)` },
      { body: "const o = { s: '/about' }; this.router.navigateByUrl(`${o.s}`)" },
      { body: `const o = { s: '/about' }; this.router.navigateByUrl('' + o.s)` },
    ]) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('must'))
    for (const where of fieldSites({ field: `readonly seg = '/about';` })) {
      const r = site(where)
      expect(r.edges, JSON.stringify(where)).toEqual(ABOUT('must'))
      expect(r.reasons, JSON.stringify(where)).toEqual([])
    }
    for (const where of fieldSites({ field: `readonly seg = '/about';`, pre: `export class Base { other = 'x' }`, ext: 'extends Base ' })) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('must'))
  })

  it('I1 G15: an array a program writes is dynamic, one that escapes is held at may, one only read is must', () => {
    const nav = 'this.router.navigate(P)'
    const writes = ['P[0] = x', 'P.push(x)', 'P.length = 0', 'P.splice(0, 1)', 'P.sort()', 'P.reverse()', 'P.fill(x)', 'P.unshift(x)', 'P.pop()', 'P.shift()', 'P.copyWithin(0, 0)', 'delete P[0]', 'P[0] += x', 'Object.assign(P, [x])', '[P[0]] = [x]', 'for (P[0] of [x]) {}']
    for (const w of writes) {
      const pre = `const P = ['/about']\nexport function w(x: any) { ${w} }`
      expect(site({ body: nav, pre }).edges, w).toEqual(DYNAMIC)
      expect(site({ body: 'this.router.navigate(this.links)', pre, field: 'readonly links = P;' }).edges, w).toEqual(DYNAMIC)
    }
    const escapes = [
      `const P = ['/about']\nconst Q = P\nexport const keep = Q`,
      `const P = ['/about']\nexport const L = [P]`,
      `const P = ['/about']\nfunction sink(a: unknown) { return a }\nsink(P)`,
      `const P = ['/about']\nexport const S = [...P]`,
      `const P = ['/about']\nexport function r() { return P }`,
      `const P = ['/about']\nexport const O2 = { p: P }`,
    ]
    for (const pre of escapes) {
      const r = site({ body: nav, pre })
      expect(r.edges, pre).toEqual(ABOUT('may'))
      expect(r.reasons, pre).toEqual([MAY])
    }
    for (const pre of [`const P = ['/about']`, `const P = ['/about']\nexport const n = P.length\nexport const f = P[0]`]) {
      const r = site({ body: nav, pre })
      expect(r.edges, pre).toEqual(ABOUT('must'))
      expect(r.reasons, pre).toEqual([])
    }
  })

  it('I1 G15: an array held in an object property, or in a field, is read through the same use analysis', () => {
    for (const w of ['O.l[0] = x', 'O.l.push(x)', 'Object.assign(O.l, [x])']) {
      expect(site({ body: 'this.router.navigate(O.l)', pre: `const O = { l: ['/about'] }\nexport function w(x: any) { ${w} }` }).edges, w).toEqual(DYNAMIC)
    }
    const alias = site({ body: 'this.router.navigate(O.l)', pre: `const O = { l: ['/about'] }\nexport const z = O.l` })
    expect(alias.edges).toEqual(ABOUT('may'))
    expect(alias.reasons).toEqual([MAY])
    expect(site({ body: 'this.router.navigate(O.l)', pre: `const O = { l: ['/about'] }` }).edges).toEqual(ABOUT('must'))
    expect(site({ tpl: `<a [routerLink]="links">e</a>`, field: `readonly links = ['/about'];` }).edges).toEqual(ABOUT('must'))
    expect(site({ tpl: `<a [routerLink]="links">e</a>`, field: `readonly links = P;`, pre: `const P = ['/about']\nP[0] = '/login'` }).edges).toEqual(DYNAMIC)
  })

  it('I2 G15: an object or array held in a readonly field is dynamic when the class writes through it, and held at may when it escapes', () => {
    const obj = `readonly c = { p: '/about' };`
    const arr = `readonly l = ['/about'];`
    const readP = (field: string) => [{ body: 'this.router.navigateByUrl(this.c.p)', field }, { tpl: `<a [routerLink]="c.p">e</a>`, field }]
    const readL = (field: string) => [{ body: 'this.router.navigate(this.l)', field }, { tpl: `<a [routerLink]="l">e</a>`, field }]
    for (const where of [...readP(obj), ...readL(arr)]) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('must'))
    for (const m of ["this.c.p = '/login'", "this.c.p += 'x'", 'this.c.p++', 'delete this.c.p', "Object.assign(this.c, { p: '/login' })", "[this.c.p] = ['/login']"]) {
      for (const where of readP(`${obj} m() { ${m} }`)) expect(site(where).edges, `${m} ${JSON.stringify(where)}`).toEqual(DYNAMIC)
    }
    for (const m of ["this.l[0] = '/login'", "this.l.push('/x')", "Object.assign(this.l, ['/x'])"]) {
      for (const where of readL(`${arr} m() { ${m} }`)) expect(site(where).edges, `${m} ${JSON.stringify(where)}`).toEqual(DYNAMIC)
    }
    for (const where of readP(`${obj} m() { this.c = { p: '/login' } }`)) expect(site(where).edges).toEqual(DYNAMIC)
    expect(site({ tpl: `<button (click)="c.p = '/x'">x</button><a [routerLink]="c.p">e</a>`, field: obj }).edges).toEqual(DYNAMIC)
    for (const m of ["const k = this.c; k.p = '/login'", 'poke(this.c)']) {
      for (const where of readP(`${obj} m() { ${m} }`)) {
        const r = site({ ...where, pre: `function poke(o: { p: string }) { o.p = '/login' }` })
        expect(r.edges, `${m} ${JSON.stringify(where)}`).toEqual(ABOUT('may'))
        expect(r.reasons, m).toEqual([MAY])
      }
    }
  })
})

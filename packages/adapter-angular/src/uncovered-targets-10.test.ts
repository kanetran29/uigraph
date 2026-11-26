// Tests for the target and route rules the demotion-rule sweep found no test for, and for the
// rule a relative link that climbs above the root needs. The comment names the mutant each kills.
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'
import { targetClassProperty } from './resolve'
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

  it('B1a gate F1: a field only a base class declares is never read by value (D8), readonly or not, in the same file or another', () => {
    const bases = [
      { pre: `export class Base { readonly seg = '/about' }`, ext: 'extends Base ' },
      { pre: `export class Base { seg = '/about' }`, ext: 'extends Base ' },
      { pre: `import { Base } from './base'`, base: `export class Base { readonly seg = '/about' }`, ext: 'extends Base ' },
      { pre: `import { Base } from './base'`, base: `export class Base { seg = '/about' }`, ext: 'extends Base ' },
    ]
    for (const c of bases) for (const where of fieldSites({ ...c, field: '' })) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
    for (const c of bases) {
      const own = { ...c, field: `readonly seg = '/about';` }
      for (const where of fieldSites(own)) expect(site(where).edges, JSON.stringify(where)).toEqual(ABOUT('may'))
    }
  })

  it('B1a gate F2: a field an inherited @Input declares stays an input when the component redeclares it', () => {
    const decl = `@Directive() export class Base { @Input() seg = '' }`
    const cases = [
      { pre: `import { Directive } from '@angular/core'\n${decl}`, ext: 'extends Base ', field: `override readonly seg = '/about';` },
      { pre: `import { Base } from './base'`, base: decl, ext: 'extends Base ', field: `override readonly seg = '/about';` },
    ]
    for (const c of cases) for (const where of fieldSites(c)) expect(site(where).edges, JSON.stringify(where)).toEqual(DYNAMIC)
  })

  describe('B1a gate M1: Object.values and Object.entries hand out the nested objects of a container', () => {
    const MAYC = [['/clients/:id/edit', 'may']]
    const writers = [
      `Object.values(O).forEach((v) => { v.seg = '/login' })`,
      `Object.values(O)[0]!.seg = '/login'`,
      `for (const [, v] of Object.entries(O)) v.seg = '/login'`,
    ]
    const reads = ['this.router.navigateByUrl(`/clients/5/${O.a.seg}`)', `this.router.navigateByUrl('/clients/5/' + O.a.seg)`, `this.router.navigate(['/clients/5/' + O.a.seg])`, 'this.router.navigate([`/clients/5/${O.a.seg}`])']
    it('a nested const object written through them is held at may, read four ways', () => {
      for (const w of writers) for (const body of reads) {
        const r = site({ body, pre: `const O = { a: { seg: 'edit' } }\nexport function w() { ${w} }` })
        expect(r.edges, `${w} ${body}`).toEqual(MAYC)
        expect(r.reasons, `${w} ${body}`).toEqual([body.includes('navigate([`') ? 'target has holes' : MAY])
      }
    })
    it('a nested readonly field written through them is held at may, read in a bound link', () => {
      for (const w of writers) {
        const field = `readonly o = { a: { seg: 'edit' } }; m() { ${w.replace(/\bO\b/g, 'this.o')} }`
        const forms: [{ field: string; tpl: string }, string][] = [
          [{ field, tpl: `<a routerLink="/clients/5/{{o.a.seg}}">e</a>` }, 'target has holes'],
          [{ field, tpl: `<a [routerLink]="['/clients/5', o.a.seg]">e</a>` }, MAY],
        ]
        for (const [where, reason] of forms) {
          const r = site(where)
          expect(r.edges, `${w} ${where.tpl}`).toEqual(MAYC)
          expect(r.reasons, `${w} ${where.tpl}`).toEqual([reason])
        }
      }
    })
    it('a flat object read by them, or its keys, stays constant', () => {
      const pre = `const O = { s: '/about' }\nexport function w() { Object.values(O).forEach((v) => v.length); Object.keys(O); Object.entries(O) }`
      for (const body of ['this.router.navigateByUrl(O.s)', 'this.router.navigateByUrl(`${O.s}`)']) expect(site({ body, pre }).edges, body).toEqual(ABOUT('must'))
      const nested = `const O = { a: { seg: '/about' } }\nexport function w() { Object.keys(O) }`
      expect(site({ body: 'this.router.navigateByUrl(O.a.seg)', pre: nested }).edges).toEqual(ABOUT('must'))
    })
  })

  it('B1a gate G3: a service reads its own member of the name, not a component field of the same name', () => {
    const sf = inMemory({ '/app/f.ts': `import { Component } from '@angular/core'\nexport class Svc { dest = ''; set(v: string) { this.dest = v } go() { return this.dest } }\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x', template: '' })\nexport class Cmp { readonly dest = '/about' }` }).getSourceFileOrThrow('/app/f.ts')
    const access = sf.getClassOrThrow('Svc').getMethodOrThrow('go').getDescendants().find((n) => n.getText() === 'this.dest')!
    expect(targetClassProperty(sf, 'dest', access)).toBeUndefined()
  })

  it('L2: a renamed destructuring element reads the property of the name before the colon', () => {
    expect(site({ body: "const { a: s } = { a: 'edit', s: 'zzz' }; this.router.navigateByUrl(`/clients/5/${s}`)" }).edges).toEqual([['/clients/:id/edit', 'must']])
    expect(site({ body: "const { a: s } = { a: 'zzz', s: 'edit' }; this.router.navigateByUrl(`/clients/5/${s}`)" }).edges).toEqual([])
    expect(mustOf({ body: "const { ['a']: s } = { a: 'edit' } as any; this.router.navigateByUrl(`/clients/5/${s}`)" })).toEqual([])
  })

  it('L4: a hole target notes the catch-all it reaches even when declared routes come first', () => {
    const r = site({ body: 'this.router.navigate([`/${this.t}/edit`])' }, [`{ path: '**', component: P }`])
    expect(r.notes).toContain('wildcard-redirect')
  })

  it('B1a gate G5: the wildcard note of a hole target speaks of the instance where every hole takes an undeclared value', () => {
    const { graph, soundiness } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { Src } from './src.component'\nimport { P } from './p.component'\nexport const routes: Routes = [{ path: 'src', component: Src }, { path: 'x/:id', component: P }, { path: '**', component: P }]`,
      '/app/p.component.ts': page('P'),
      '/app/src.component.ts': `import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: '<button (click)="go()">x</button>' })\nexport class Src { private router = inject(Router); t = 'x'; go() { this.router.navigate([\`/\${this.t}/y\`]) } }`,
    }), '/app')
    const note = soundiness.find((n) => n.kind === 'wildcard-redirect')
    expect(graph.edges.length).toBeGreaterThan(0)
    expect(note?.detail).toContain('the instance where every hole takes a value no route declares')
    expect(note?.detail).not.toContain('\u0000')
  })

  it('B1a gate G6: a prefix target that extends a redirect whose landing is not read says so', () => {
    const chain = [`{ path: 'a/:id', redirectTo: 'b/:id' }`, `{ path: 'b/:id', redirectTo: 'clients/:id' }`]
    const r = site({ body: `this.router.navigateByUrl('/a/' + this.id)` }, chain)
    expect(r.edges).toEqual(DYNAMIC)
    expect(r.notes).toContain('dynamic-target')
    const link = site({ tpl: `<a [routerLink]="'/a/' + id">x</a>` }, chain)
    expect(link.notes).toContain('dynamic-target')
  })

  it('B1a-review: the climb-above-root note prints a hole as :param, not as a control character', () => {
    const { soundiness } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { Src } from './src.component'\nexport const routes: Routes = [{ path: 'src', component: Src }]`,
      '/app/src.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'\n@Component({ selector: 'x-src', standalone: true, imports: [RouterLink], template: '<a routerLink="../../x/{{id}}">x</a>' })\nexport class Src { id = 'x' }`,
    }), '/app')
    const note = soundiness.find((s) => s.kind === 'relative-above-root')
    expect(note?.detail).toBeDefined()
    expect(note?.detail).not.toContain('\u0000')
  })
})

describe('route reading is as declared, whatever else refers to the table (H1, A1)', () => {
  /** The screens a project's route table yields, sorted. */
  const screens = (routes: string) => {
    const { graph } = extractGraph(inMemory({ '/app/app.routes.ts': `import type { Route, Routes } from '@angular/router'\nimport { P } from './p.component'\n${routes}`, '/app/p.component.ts': page('P') }), '/app')
    return graph.nodes.flatMap((n) => (n.route ? [n.route] : [])).sort()
  }

  it('a Route constant referenced bare as a property value still yields its screen', () => {
    expect(screens(`export const R: Route = { path: 'r', component: P }\nexport const routes: Routes = [R, { path: 'x', component: P, data: { parent: R } }]`)).toEqual(['/r', '/x'])
  })

  it('a route table passed to Object.values still yields the screens whose path is read off it', () => {
    expect(screens(`const T = { a: { path: 'a' }, b: { path: 'b' } }\nexport const all = Object.values(T)\nexport const routes: Routes = [{ path: T.a.path, component: P }, { path: T.b.path, component: P }]`)).toEqual(['/a', '/b'])
  })

  it('a route constant with a type alias of the same name still yields its screens', () => {
    expect(screens(`export const AuthRoute = Object.freeze({ Login: 'login' } as const)\nexport type AuthRoute = (typeof AuthRoute)[keyof typeof AuthRoute]\nexport const cur: AuthRoute = AuthRoute.Login\nexport const routes: Routes = [{ path: AuthRoute.Login, component: P }]`)).toEqual(['/login'])
  })

  it('a route object written elsewhere is still read as declared', () => {
    expect(screens(`const T = { a: { path: 'a' } }\nexport function w(x: string) { T.a.path = x }\nexport const routes: Routes = [{ path: T.a.path, component: P }]`)).toEqual(['/a'])
  })
})

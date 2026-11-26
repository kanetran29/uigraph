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
const edgeOf = (graph: ReturnType<typeof extractGraph>['graph'], from: string, to: string) =>
  graph.edges.find((e) => e.from === routeId(from) && e.to === routeId(to))
const guardsOn = (guard: string | null | undefined) => (guard ?? '').split(',').filter((g) => g !== '')

/** /p carries `auth` under the default runGuardsAndResolvers, so it runs again unless the navigation keeps its segment. */
const underP = (link: string, extra: Record<string, string> = {}, aTemplate = `<a routerLink="${link}">l</a>`) => inMemory({
  '/app/guards.ts': `export const auth = () => Math.random() > 0.5`,
  '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { auth } from './guards'
import { P } from './p.component'
import { A } from './a.component'
export const routes: Routes = [
  { path: 'p', component: P, canActivate: [auth], children: [{ path: 'a', component: A }, { path: 'b', component: P }] },
]`,
  '/app/p.component.ts': page('P'),
  '/app/a.component.ts': page('A', aTemplate),
  ...extra,
})

describe('the segments a relative link keeps', () => {
  it('skips a leading dot before counting the segments it climbs out of', () => {
    // 96: keptSegments, dot segment not skipped. ./../../p/b climbs out of both of /p/a's
    // segments, so p's matrix parameters go and its canActivate runs.
    const { graph } = extractGraph(underP('./../../p/b'), '/app')
    const e = edgeOf(graph, '/p/a', '/p/b')
    expect(e?.modality).toBe('may')
    expect(guardsOn(e?.guard)).toContain('auth')
  })

  it('keeps none, and no fewer than none, when the route it starts from has no segment', () => {
    // 97: keptSegments, negative count not clamped. From the empty-path root Angular resolves the
    // command as absolute, so the shell route stays and its canActivate does not run again.
    const { graph } = extractGraph(inMemory({
      '/app/guards.ts': `export const auth = () => Math.random() > 0.5`,
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { auth } from './guards'
import { Shell } from './shell.component'
import { B } from './b.component'
export const routes: Routes = [{ path: '', component: Shell, canActivate: [auth], children: [{ path: 'b', component: B }] }]`,
      '/app/shell.component.ts': page('Shell', '<a routerLink="../b">b</a><router-outlet></router-outlet>'),
      '/app/b.component.ts': page('B'),
    }), '/app')
    const e = edgeOf(graph, '/', '/b')
    expect(e?.modality).toBe('must')
    expect(guardsOn(e?.guard)).toEqual([])
  })

  it('keeps nothing when the base it would resolve against is only assumed', () => {
    // 92: preserved, baseUnknown check dropped. The link sits in a component A places, so its
    // base is not /p/a's route; nothing is kept and p's canActivate is named.
    const kid = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({imports: [RouterLink], selector: 'x-kid', standalone: true, template: '<a routerLink="../b">b</a>' })\nexport class Kid {}`
    const { graph } = extractGraph(underP('', { '/app/kid.component.ts': kid }, '<x-kid></x-kid>'), '/app', { attribution: true })
    const e = graph.edges.find((x) => x.to === routeId('/p/b') && x.witness?.file === 'kid.component.ts')
    expect(e).toBeDefined()
    expect(e?.modality).toBe('may')
    expect(guardsOn(e?.guard)).toContain('auth')
  })
})

describe('a relative link that climbs above the root', () => {
  it('draws no edge, since Angular rejects it, and says so', () => {
    // From /p/a, three `..` outnumber the route's two segments: Angular throws NG04005.
    const { graph, soundiness } = extractGraph(underP('../../../p/b'), '/app')
    expect(graph.edges.filter((e) => e.from === routeId('/p/a') && e.witness?.file === 'a.component.ts')).toEqual([])
    expect(soundiness.some((n) => n.file === 'a.component.ts' && /above the root/.test(n.detail))).toBe(true)
  })

  it('still draws the edge for as many `..` as the route has segments', () => {
    const { graph } = extractGraph(underP('../../p/b'), '/app')
    expect(edgeOf(graph, '/p/a', '/p/b')).toBeDefined()
  })
})

describe('an empty-path child whose redirect the reader cannot read', () => {
  it('still hides the screen above it', () => {
    // 128: an unreadable target does not hide the screen
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { H } from './h.component'
import { P } from './p.component'
function pick(): string { return '/home' }
export const routes: Routes = [
  { path: 'home', component: H },
  { path: 'p', component: P, children: [{ path: '', redirectTo: pick(), pathMatch: 'full' }, { path: 'x', component: H }] },
]`,
      '/app/h.component.ts': page('H', '<a routerLink="/p">p</a>'),
      '/app/p.component.ts': page('P'),
    }), '/app')
    expect(edgeOf(graph, '/home', '/p')?.modality).not.toBe('must')
  })
})

describe('a route title the router awaits', () => {
  const titled = () => extractGraph(inMemory({
    '/app/app.routes.ts': `import type { Routes } from '@angular/router'
import { H } from './h.component'
import { P } from './p.component'
function count(): number { return 1 }
function pick(): string | (() => string) { return 'U' }
export const routes: Routes = [
  { path: 'home', component: H },
  { path: 't', component: P, title: \`Item \${count()}\` },
  { path: 'u', component: P, title: pick() },
]`,
    '/app/h.component.ts': page('H', '<a routerLink="/t">t</a><a routerLink="/u">u</a>'),
    '/app/p.component.ts': page('P'),
  }), '/app').graph

  it('is not one when it is a template string the reader cannot fold to a constant', () => {
    // 131: every non-literal title is a resolver
    expect(edgeOf(titled(), '/home', '/t')?.modality).toBe('must')
  })
  it('is one when only some members of its type are strings', () => {
    // 132: one string member makes a union static
    expect(edgeOf(titled(), '/home', '/u')?.modality).toBe('may')
  })
})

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

  it('D5: a hole after the first command of a command array reaches the route whose literal segment it stands for', () => {
    const r = site({ body: `this.router.navigate(['/clients', this.id, 'edit'])` })
    expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
    expect(r.notes).not.toContain('unresolved-target')
  })

  // Finding I (G24): a first command whose whole value is unknown may hold slashes or start at the root, so the segments after it are not placed.
  it('G24: a first command that is a template literal of constants is folded, not unknown (review)', () => {
    for (const first of ['`${"clients"}`', '`/clients`']) {
      const r = site({ body: `this.router.navigate([${first}, this.id, 'edit'])` })
      expect(r.edges, first).toEqual([['/clients/:id/edit', 'may']])
    }
  })

  // Sweep 226: a template literal that is one hole is a wholly unknown first command.
  it('G24: a first command that is a template literal of one unknown hole is the dynamic target', () => {
    const r = site({ body: 'this.router.navigate([`${this.t}`, \'edit\'])' }, [`{ path: 'groups/edit', component: P }`])
    expect(r.edges).toEqual([['unknown:unknown', 'unknown']])
  })

  it('G24: a first command that is wholly unknown makes the target the dynamic one, whatever follows', () => {
    const r = site({ body: `this.router.navigate([this.t, this.id, 'edit'])` })
    expect(r.edges).toEqual([['unknown:unknown', 'unknown']])
  })

  it('D5: a hole in the first command reaches every route that is the first match for some instance', () => {
    const r = site({ body: 'this.router.navigate([`/${this.t}/edit`])' }, [`{ path: 'groups/edit', component: P }`, `{ path: ':kind/edit', component: P }`])
    expect(r.to).toEqual(['/:kind/edit', '/clients/:id', '/groups/edit'])
    expect(r.edges.every(([, m]) => m === 'may')).toBe(true)
    expect(r.edges.length).toBe(3)
  })

  it('D5: a route that an earlier route shadows for every instance gets no edge', () => {
    const r = site({ body: 'this.router.navigate([`/${this.t}/edit`])' }, [`{ path: ':kind/:x', component: P }`, `{ path: 'groups/edit', component: P }`])
    expect(r.to).toEqual(['/:kind/:x', '/clients/:id'])
    expect(r.edges.every(([, m]) => m === 'may')).toBe(true)
    expect(r.edges.length).toBe(2)
  })

  it('D1: an interpolation in a template-literal command is one segment and the static segments stay', () => {
    const r = site({ body: 'this.router.navigate([`/${this.t}/${this.id}/loans-accounts/${this.acc}`])' })
    expect(r.edges).toEqual([[L, 'may']])
  })

  it('D1: an interpolation in a template-literal URL is one segment and the static segments stay', () => {
    const r = site({ body: 'this.router.navigateByUrl(`/clients/${this.id}/loans-accounts/${this.acc}`)' })
    expect(r.edges).toEqual([[L, 'may']])
  })

  it('D1: an interpolation in a routerLink string is one segment, so its static tail is kept', () => {
    expect(site({ tpl: '<a routerLink="/clients/{{id}}/edit">e</a>' }).edges).toEqual([['/clients/:id/edit', 'may']])
    expect(site({ tpl: '<a routerLink="/clients/{{id}}">e</a>' }).edges).toEqual([['/clients/:id', 'may']])
  })

  it('D3: a target with no static segment anywhere is the dynamic target', () => {
    for (const body of ['this.router.navigateByUrl(`${this.t}/${this.id}`)', 'this.router.navigateByUrl(`${this.t}`)', `this.router.navigateByUrl('' + this.id)`]) {
      const r = site({ body })
      expect(r.edges, body).toEqual([['unknown:unknown', 'unknown']])
    }
  })

  it('D3: a prefix that resolves to the root, or a bound array with no static segment, is the dynamic target', () => {
    for (const where of [
      { tpl: `<a [routerLink]="'../' + id">e</a>` },
      { body: `this.router.navigate(['../' + this.id], { relativeTo: this.route })`, pre: '' },
    ]) {
      const r = site(where)
      expect(r.edges, JSON.stringify(where)).toEqual([['unknown:unknown', 'unknown']])
    }
    for (const tpl of [`<a [routerLink]="['/', t]">e</a>`, `<a [routerLink]="['', t]">e</a>`]) {
      const build = (opts: { controls?: boolean }) => extractGraph(inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Src } from './src.component'\nexport const routes: Routes = [{ path: 'src', component: Src }, { path: 'about', component: P }]`,
        '/app/p.component.ts': page('P'),
        '/app/src.component.ts': `import { Component, Input } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: \`${tpl}\` })\nexport class Src { @Input() t = 'a' }`,
      }), '/app', opts)
      // A control draws no edge for a target only the run time knows: it says so in a note.
      const controls = build({ controls: true })
      expect(controls.graph.edges.map((e) => [e.from, e.to, e.modality]), tpl).toEqual([])
      expect(controls.soundiness.map((n) => n.kind), tpl).toEqual(['dynamic-target'])
      const screen = build({})
      expect(screen.graph.edges.map((e) => [screen.graph.nodes.find((n) => n.id === e.to)?.kind, e.modality]), tpl).toEqual([['unknown', 'unknown']])
    }
  })

  it('D1: an interpolation in the query or fragment of a URL does not touch the path', () => {
    expect(site({ body: 'this.router.navigateByUrl(`/about?q=${this.t}`)' }).edges).toEqual([['/about', 'must']])
    expect(site({ body: 'this.router.navigateByUrl(`/clients/5/edit?q=${this.t}#${this.id}`)' }).edges).toEqual([['/clients/:id/edit', 'must']])
    expect(site({ body: `this.router.navigateByUrl('/about?q=' + this.t)` }).edges).toEqual([['/about', 'must']])
  })

  it('D2: a concatenation chain is a prefix of its constant leading part', () => {
    const chain = site({ body: `this.router.navigateByUrl('/clients/' + this.id + '/edit')` })
    expect(chain.to).toContain('/clients/:id')
    expect(chain.to).toContain('/clients/:id/edit')
    expect(chain.to).not.toContain('/about')
    expect(chain.to).not.toContain('unknown:unknown')
    expect(chain.edges.every(([, m]) => m === 'may')).toBe(true)
    expect(chain.to).toEqual(['/clients', '/clients/:id', '/clients/:id/edit', '/clients/:id/loans-accounts/:acc', '/clients/:id/loans-accounts/:acc/charges', '/clients/:id/loans-accounts/:acc/general', '/clients/:id/loans-accounts/:acc/transactions/:tid/edit'])
    const named = site({ body: 'this.router.navigateByUrl(BASE + this.id)', pre: `const BASE = '/clients/'` })
    expect(named.edges.map(([d, m]) => `${d} ${m}`).sort()).toEqual(['/clients may', '/clients/:id may', '/clients/:id/edit may', '/clients/:id/loans-accounts/:acc may', '/clients/:id/loans-accounts/:acc/charges may', '/clients/:id/loans-accounts/:acc/general may', '/clients/:id/loans-accounts/:acc/transactions/:tid/edit may'])
  })

  it('D2: a template-literal head is kept in front of the concatenated tail', () => {
    const r = site({ body: 'this.router.navigateByUrl(`/clients/${this.id}/loans-accounts/` + this.acc)' })
    expect(r.edges.map(([d, m]) => `${d} ${m}`).sort()).toEqual(['/clients/:id/loans-accounts/:acc may', '/clients/:id/loans-accounts/:acc/charges may', '/clients/:id/loans-accounts/:acc/general may', '/clients/:id/loans-accounts/:acc/transactions/:tid/edit may'])
  })

  it('D2: a concatenation as the first command, in a call or a bound link, is a prefix', () => {
    for (const where of [{ body: `this.router.navigate(['/clients/' + this.id])` }, { tpl: `<a [routerLink]="['/clients/' + id]">e</a>` }]) {
      const r = site(where)
      expect(r.edges.map(([d, m]) => `${d} ${m}`).sort(), JSON.stringify(where)).toEqual(['/clients may', '/clients/:id may', '/clients/:id/edit may', '/clients/:id/loans-accounts/:acc may', '/clients/:id/loans-accounts/:acc/charges may', '/clients/:id/loans-accounts/:acc/general may', '/clients/:id/loans-accounts/:acc/transactions/:tid/edit may'])
    }
  })

  it('D6: a static prefix segment matches a route parameter', () => {
    const r = site({ body: `this.router.navigateByUrl('/groups/' + this.id)` }, [`{ path: ':kind/:id/x', component: P }`, `{ path: ':kind/:id', component: P }`])
    expect([...r.edges].sort()).toEqual([['/:kind/:id', 'may'], ['/:kind/:id/x', 'may']])
  })

  it('D7: a prefix target also reaches where a redirect that answers it lands', () => {
    const r = site({ body: `this.router.navigateByUrl('/legacy/' + this.id)` }, [`{ path: 'legacy/:id', redirectTo: 'clients/:id' }`])
    expect(r.edges).toEqual([['/clients/:id', 'may']])
    const only = site({ body: `this.router.navigateByUrl('/old/' + this.id)` }, [`{ path: 'old/:id', redirectTo: '/about' }`])
    expect(only.edges).toEqual([['/about', 'may']])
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

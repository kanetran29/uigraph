// Tests for the target-reading rules of batch B1b (variables, fields, spreads, empty segments,
// outlets, empty commands, unread redirects, template locals). Each test pins the exact
// [destination, modality] list of the site, never a containment.
import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
}
const page = (cls: string, tpl = '<router-outlet></router-outlet>') =>
  `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-${cls.toLowerCase()}', standalone: true, template: '${tpl}' })\nexport class ${cls} {}`
const DYNAMIC = [['unknown:unknown', 'unknown']]
type Mode = 'default' | 'attribution' | 'controls'
const MODES: Mode[] = ['default', 'attribution', 'controls']

describe('targets read through variables, fields, spreads, outlets and empty parts (B1b)', { timeout: 60_000 }, () => {
  const BASE = [
    'clients', 'clients/:id', 'clients/:id/edit', 'clients/:id/loans-accounts/:acc',
    'clients/:id/loans-accounts/:acc/general', 'clients/:id/loans-accounts/:acc/charges',
    'clients/:id/loans-accounts/:acc/transactions/:tid/edit', 'about', 'login',
  ].map((p) => `{ path: '${p}', component: P }`)
  /** One site in a component routed at /src, over the client routes plus `extra`; returns `[destination, modality]` of every edge it draws, the soundiness note kinds and the may reasons. */
  const site = (where: { body?: string; tpl?: string; pre?: string; post?: string; field?: string; files?: Record<string, string> }, extra: string[] = [], mode: Mode = 'default') => {
    const flag = process.env.UIGRAPH_MAY_REASONS
    process.env.UIGRAPH_MAY_REASONS = '1'
    const tpl = where.tpl ?? '<button (click)="go()">x</button>'
    const { graph, soundiness } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Src } from './src.component'\nexport const routes: Routes = [\n  { path: 'src', component: Src },\n  ${[...BASE, ...extra].join(',\n  ')},\n]`,
      '/app/p.component.ts': page('P'),
      '/app/src.component.ts': `import { Component, inject, Input } from '@angular/core'\nimport { Router, ActivatedRoute } from '@angular/router'\n${where.pre ?? ''}\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-src', standalone: true, template: \`${tpl}\` })\nexport class Src { private router = inject(Router); private route = inject(ActivatedRoute); @Input() id = 'x'; @Input() acc = 'y'; @Input() t = 'clients'; ${where.field ?? ''} go() { ${where.body ?? ''} } }\n${where.post ?? ''}`,
      ...Object.fromEntries(Object.entries(where.files ?? {}).map(([n, t]) => [`/app/${n}`, t])),
    }), '/app', mode === 'default' ? undefined : { [mode]: true })
    if (flag === undefined) delete process.env.UIGRAPH_MAY_REASONS
    else process.env.UIGRAPH_MAY_REASONS = flag
    const label = new Map(graph.nodes.map((n) => [n.id, n.route ?? `unknown:${n.kind}`]))
    const own = graph.edges.filter((e) => (mode === 'controls' ? String(e.witness?.file ?? '').endsWith('src.component.ts') : e.from === routeId('/src')))
    const edges = own.map((e) => [label.get(e.to), e.modality] as const)
    const reasons = [...new Set(own.flatMap((e) => [e.witness, ...(e.mergedWitnesses ?? [])]).flatMap((w) => (w as { reasons?: string[] } | undefined)?.reasons ?? []))].sort()
    return { edges: edges.map((e) => [...e]), notes: soundiness.map((s) => s.kind), reasons }
  }
  const sorted = (edges: (string | undefined)[][]) => edges.map(([d, m]) => `${d} ${m}`).sort()

  /** Every mode must draw no must edge for the site, and in screen modes exactly no edge and the unresolved-target note. */
  const none = (where: Parameters<typeof site>[0], extra: string[] = []) => {
    for (const mode of MODES) {
      const r = site(where, extra, mode)
      const label = `${mode} ${where.body ?? where.tpl}`
      expect(r.edges.filter(([, m]) => m === 'must'), label).toEqual([])
      if (mode !== 'controls') {
        expect(r.edges, label).toEqual([])
        expect(r.notes, label).toEqual(['unresolved-target'])
      }
    }
  }

  describe('G2-1: dot, dot-dot and empty commands of an outlet are segments, not a climb', () => {
    const nav = (cmds: string) => ({ body: `this.router.navigate(${cmds})` })
    const link = (cmds: string) => ({ tpl: `<a [routerLink]="${cmds}">x</a>` })
    it('reaches no route for them', () => {
      for (const make of [nav, link]) {
        none(make(`[{ outlets: { primary: ['..', 'about'] } }]`))
        none(make(`[{ outlets: { primary: ['.', 'about'] } }]`))
        none(make(`[{ outlets: { primary: ['', 'about'] } }]`))
        none(make(`[{ outlets: { primary: '../about' } }]`))
        none(make(`[{ outlets: { primary: './about' } }]`))
      }
      none({ pre: `const D = '..'`, ...nav(`[{ outlets: { primary: [D, 'about'] } }]`) })
    })
    it('keeps a plain primary at must', () => {
      expect(site({ body: `this.router.navigate([{ outlets: { primary: ['about'] } }])` }).edges).toEqual([['/about', 'must']])
    })
  })

  describe('G2-2: an empty later command is an empty segment', () => {
    const nav = (cmds: string) => ({ body: `this.router.navigate(${cmds})` })
    const link = (cmds: string) => ({ tpl: `<a [routerLink]="${cmds}">x</a>` })
    it('reaches no route for it', () => {
      for (const make of [nav, link]) {
        none(make(`['/about', '']`))
        expect(site(make(`['/clients', '', 'edit']`)).edges).toEqual([['/clients/:id/edit', 'must']])
        none(make(`['/clients', '5', '']`))
      }
      expect(site({ pre: `const E = ''`, ...nav(`['/clients', E, 'edit']`) }).edges).toEqual([['/clients/:id/edit', 'must']])
      none({ field: `readonly c = '';`, ...nav(`['/about', this.c]`) })
    })
    it('still drops the empty parts of the first command', () => {
      expect(site(nav(`['/clients/', '5']`)).edges).toEqual([['/clients/:id', 'must']])
    })
  })

  describe('G2-4: an outlets object whose primary value is not read is the dynamic target', () => {
    const nav = (cmds: string) => ({ body: `this.router.navigate(${cmds})` })
    const link = (cmds: string) => ({ tpl: `<a [routerLink]="${cmds}">x</a>` })
    it('draws the unknown edge for a shorthand, a conditional, a field, a spread and a computed key', () => {
      const forms = [
        [`const primary = ['about']`, `[{ outlets: { primary } }]`],
        ['', `[{ outlets: { primary: this.q ? ['about'] : ['login'] } }]`],
        ['', `[{ outlets: { primary: this.t } }]`],
        ['', `[{ outlets: { ...this.o } }]`],
        ['', `[{ outlets: { ['primary']: ['about'] } }]`],
        ['', `[{ outlets: { primary: ['about', ...this.rest] } }]`],
      ] as const
      for (const [pre, cmds] of forms) {
        const where = { pre, field: 'q = true; o = {}; rest: string[] = [];', ...nav(cmds) }
        for (const mode of ['default', 'attribution'] as Mode[]) {
          const r = site(where, [], mode)
          expect(r.edges, `${mode} ${cmds}`).toEqual(DYNAMIC)
          expect(r.notes, `${mode} ${cmds}`).toEqual(['dynamic-target'])
        }
        expect(site(where, [], 'controls').edges.filter(([, m]) => m === 'must'), cmds).toEqual([])
      }
      expect(site({ field: 'q = true;', ...link(`[{ outlets: { primary: this.t } }]`) }).edges).toEqual(DYNAMIC)
    })
    it('draws no edge when no primary outlet is named, or it is null or empty', () => {
      for (const cmds of [`[{ outlets: { popup: ['x'] } }]`, `[{ outlets: { primary: null, popup: ['x'] } }]`, `[{ outlets: { primary: [] } }]`]) {
        const r = site(nav(cmds))
        expect(r.edges, cmds).toEqual([])
        expect(r.notes, cmds).toEqual([])
      }
    })
    it('says a primary string with a leading slash matches nothing', () => {
      none(nav(`[{ outlets: { primary: '/about' } }]`))
    })
  })

  describe('G2-5: a catch-all whose redirect the reader does not follow', () => {
    const wild = [`{ path: '**', redirectTo: () => '/about' }`]
    it('is the dynamic target for a literal no route declares', () => {
      const r = site({ body: `this.router.navigateByUrl('/nowhere')` }, wild)
      expect(r.edges).toEqual(DYNAMIC)
      expect(r.notes).toEqual(['dynamic-target'])
    })
    it('is the dynamic target for a prefix no route extends', () => {
      const r = site({ body: `this.router.navigateByUrl('/zzz/' + this.id)` }, wild)
      expect(r.edges).toEqual(DYNAMIC)
      expect(r.notes).toEqual(['dynamic-target', 'over-approximation'])
    })
    it('leaves a literal a declared route answers alone', () => {
      expect(site({ body: `this.router.navigateByUrl('/about')` }, wild).edges).toEqual([['/about', 'must']])
    })
  })

  describe('G2-3: writes through a cast, a non-literal key, a type parameter or Object.assign', () => {
    const stat = { field: `static readonly D = '/about';`, body: 'this.router.navigateByUrl(Src.D)' }
    const inst = { field: `readonly dest = '/about';`, body: 'this.router.navigateByUrl(this.dest)' }
    const generic = `function w(o: object, k: string) { (o as Record<string, string>)[k] = '/login' }`
    const setter = `function set<T, K extends keyof T>(o: T, k: K, v: T[K]) { (o as { [P in K]: T[K] })[k] = v }`
    it.each([
      ['Object.assign through a cast', `export function f() { Object.assign(Src as object, { D: '/login' }) }`],
      ['a literal key through a double cast', `export function f() { (Src as unknown as Record<string, string>)['D'] = '/login' }`],
      ['a string key through a cast', `export function f(k: string) { (Src as unknown as Record<string, string>)[k] = '/login' }`],
      ['an object parameter and a string key', `${generic}\nexport function f() { w(Src, 'D') }`],
    ])('reads a static readonly field as the dynamic target after %s', (_label, post) => {
      for (const mode of ['default', 'attribution'] as Mode[]) expect(site({ ...stat, post }, [], mode).edges, `${mode} ${post}`).toEqual(DYNAMIC)
    })
    it.each([
      ['Object.assign through a cast', `export function f(c: Src) { Object.assign(c as object, { dest: '/login' }) }`],
      ['a literal key through a double cast', `export function f(c: Src) { (c as unknown as Record<string, string>)['dest'] = '/login' }`],
      ['an object parameter and a string key', `${generic}\nexport function f(c: Src) { w(c, 'dest') }`],
      ['a generic setter', `${setter}\nexport function f(c: Src) { set(c, 'dest', '/login') }`],
    ])('reads a readonly instance field as the dynamic target after %s', (_label, post) => {
      for (const mode of ['default', 'attribution'] as Mode[]) expect(site({ ...inst, post }, [], mode).edges, `${mode} ${post}`).toEqual(DYNAMIC)
    })
    it('does not take an Object.assign onto a fresh object, or a write to another type, for a write', () => {
      expect(site({ ...inst, post: `export function f(x: object) { Object.assign({}, x) }` }).edges).toEqual([['/about', 'must']])
      expect(site({ ...inst, post: `export function f(o: { dest: number }) { o.dest = 1 }` }).edges).toEqual([['/about', 'must']])
      expect(site({ ...stat, post: `export function f(o: Record<string, string>, k: string) { o[k] = 'x' }` }).edges).toEqual([['/about', 'must']])
    })
  })

  describe('G3-1: a write through a plain object parameter, or after a cast of the class', () => {
    const stat = { field: `static readonly D = '/about';`, body: 'this.router.navigateByUrl(Src.D)' }
    const inst = { field: `readonly dest = '/about';`, body: 'this.router.navigateByUrl(this.dest)' }
    const rec = `function w(o: Record<string, string>, k: string) { o[k] = '/login' }`
    const dict = `function w(o: { [k: string]: string }, k: string) { o[k] = '/login' }`
    const REC = 'Record<string, string>'
    it.each([
      ['Object.assign to an object parameter', `function reg(x: object) { Object.assign(x, { D: '/login' }) }\nexport function f() { reg(Src) }`],
      ['Object.assign to a {} parameter', `function reg(x: {}) { Object.assign(x, { D: '/login' }) }\nexport function f() { reg(Src) }`],
      ['a Record helper after a cast', `${rec}\nexport function f() { w(Src as unknown as ${REC}, 'D') }`],
      ['an alias with an element write', `export function f() { const r = Src as unknown as ${REC}; r['D'] = '/login' }`],
      ['an alias with a property write', `export function f() { const r = Src as unknown as ${REC}; r.D = '/login' }`],
      ['an index-signature helper after a cast', `${dict}\nexport function f() { w(Src as unknown as ${REC}, 'D') }`],
    ])('reads a static readonly field as the dynamic target after %s', (_label, post) => {
      for (const mode of ['default', 'attribution'] as Mode[]) expect(site({ ...stat, post }, [], mode).edges, `${mode} ${post}`).toEqual(DYNAMIC)
    })
    it.each([
      ['Object.assign to an object parameter, called with this', `function reg(x: object) { Object.assign(x, { dest: '/login' }) }`, 'reg(this)'],
      ['Object.assign to an object parameter, called from outside', `function reg(x: object) { Object.assign(x, { dest: '/login' }) }\nexport function f(c: Src) { reg(c) }`, ''],
      ['an alias with an element write from outside', `export function f(c: Src) { const r = c as unknown as ${REC}; r['dest'] = '/login' }`, ''],
      ['a Record helper after a cast', `${rec}\nexport function f(c: Src) { w(c as unknown as ${REC}, 'dest') }`, ''],
    ])('reads a readonly instance field as the dynamic target after %s', (_label, post, call) => {
      for (const mode of ['default', 'attribution'] as Mode[]) expect(site({ ...inst, body: `${call}; this.router.navigateByUrl(this.dest)`, post }, [], mode).edges, `${mode} ${post}`).toEqual(DYNAMIC)
    })
    it('keeps a field nothing writes at must', () => {
      expect(site(stat).edges).toEqual([['/about', 'must']])
      expect(site({ ...stat, post: `function reg(x: unknown) { return x }\nexport function f() { reg(Src) }` }).edges).toEqual([['/about', 'must']])
      expect(site({ ...stat, post: `function reg(x: object) { return Object.keys(x) }\nexport function f() { reg(Src) }` }).edges).toEqual([['/about', 'must']])
      expect(site({ ...inst, post: `function reg(x: object) { Object.assign(x, { other: '/login' }) }\nexport function f(c: Src) { reg(c) }` }).edges).toEqual([['/about', 'must']])
    })
  })

  describe('G2-6: a static array or object that code mutates', () => {
    const stat = { field: `static readonly D = ['/about'];`, body: 'this.router.navigate(Src.D)' }
    it('is the dynamic target after a push, and stays at may without one', () => {
      expect(site(stat).edges).toEqual([['/about', 'may']])
      expect(site({ ...stat, post: `export function f() { Src.D.push('/login') }` }).edges).toEqual(DYNAMIC)
    })
  })
})

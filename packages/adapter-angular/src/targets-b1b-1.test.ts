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
  `import { Component } from '@angular/core'\n@Component({ selector: 'x-${cls.toLowerCase()}', standalone: true, template: '${tpl}' })\nexport class ${cls} {}`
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
      '/app/src.component.ts': `import { Component, inject, Input } from '@angular/core'\nimport { Router, ActivatedRoute, RouterLink } from '@angular/router'\n${where.pre ?? ''}\n@Component({ selector: 'x-src', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class Src { private router = inject(Router); private route = inject(ActivatedRoute); @Input() id = 'x'; @Input() acc = 'y'; @Input() t = 'clients'; ${where.field ?? ''} go() { ${where.body ?? ''} } }\n${where.post ?? ''}`,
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

  describe('D9: fields', () => {
    it('reads a static readonly field named through its class', () => {
      expect(site({ field: `static readonly DEST = '/clients/5/edit';`, body: 'this.router.navigateByUrl(Src.DEST)' }).edges).toEqual([['/clients/:id/edit', 'must']])
    })

    it('reads a static field named through its class from another file', () => {
      const r = site({ pre: `import { Host } from './host'`, body: 'this.router.navigateByUrl(Host.DEST)', files: { 'host.ts': `export class Host { static readonly DEST = '/clients/5/edit' }` } })
      expect(r.edges).toEqual([['/clients/:id/edit', 'must']])
    })

    it('holds a static field that is not readonly and written nowhere at may', () => {
      expect(site({ field: `static DEST = '/about';`, body: 'this.router.navigateByUrl(Src.DEST)' }).edges).toEqual([['/about', 'may']])
    })

    it('reads a static field some code writes as the dynamic target', () => {
      const r = site({ field: `static DEST = '/clients/5/edit';`, body: 'this.router.navigateByUrl(Src.DEST)', post: `export function setup() { Src.DEST = '/clients/6/edit' }` })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('reads an instance field some typed code writes as the dynamic target', () => {
      const r = site({ field: `dest = '/about';`, body: 'this.router.navigateByUrl(this.dest)', post: `export function setup(c: Src) { c.dest = '/login' }` })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('reads a readonly input as the dynamic target', () => {
      expect(site({ field: `@Input() readonly dest = '/about';`, body: 'this.router.navigateByUrl(this.dest)' }).edges).toEqual(DYNAMIC)
    })

    it('still reads a plain readonly field as declared', () => {
      expect(site({ field: `readonly dest = '/about';`, body: 'this.router.navigateByUrl(this.dest)' }).edges).toEqual([['/about', 'must']])
    })
  })

  describe('D10: a const target variable with a computed initialiser', () => {
    it('reads a const array with a hole like the inline array', () => {
      const r = site({ body: `const c = ['/clients', this.id, 'edit']; this.router.navigate(c)` })
      expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
    })

    it('reads a const template literal like the inline template', () => {
      const r = site({ body: 'const u = `/clients/${this.t}/edit`; this.router.navigateByUrl(u)' })
      expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
    })

    it('reads a const concatenation like the inline concatenation', () => {
      const r = site({ body: `const u = '/clients/' + this.id; this.router.navigateByUrl(u)` })
      expect(sorted(r.edges)).toEqual(sorted(site({ body: `this.router.navigateByUrl('/clients/' + this.id)` }).edges))
    })

    it('reads a constant by value as before', () => {
      expect(site({ body: `const u = '/about'; this.router.navigateByUrl(u)` }).edges).toEqual([['/about', 'must']])
    })

    it('reads no initialiser the program writes through', () => {
      const r = site({ body: `const c = ['/clients', this.id, 'edit']; c.push('x'); this.router.navigate(c)` })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('does not read a let the program writes again', () => {
      const r = site({ body: 'let u = `/clients/${this.t}/edit`; u = this.t; this.router.navigateByUrl(u)' })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('holds a read at may when the array escapes', () => {
      const r = site({ body: `const c = ['/clients', this.id, 'edit']; keep(c); this.router.navigate(c)`, post: `declare function keep(x: unknown): void` })
      expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
    })
  })

  describe('D11: a spread in a commands array', () => {
    it('reads a const array spread as its elements', () => {
      const r = site({ body: `const rest = [this.id, 'edit']; this.router.navigate(['/clients', ...rest])` })
      expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
    })

    it('reads a spread of constants as the elements it holds, at may because a spread hands the array on', () => {
      const r = site({ body: `const rest = ['5', 'edit']; this.router.navigate(['/clients', ...rest])` })
      expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
      expect(r.reasons).toEqual(['target value may change'])
    })

    it('reads a spread it cannot read as the end of a prefix', () => {
      const r = site({ body: `this.router.navigate(['/clients', ...this.parts()])`, field: `parts(): string[] { return [] }` })
      expect(sorted(r.edges)).toEqual(['/clients may', '/clients/:id may', '/clients/:id/edit may', '/clients/:id/loans-accounts/:acc may', '/clients/:id/loans-accounts/:acc/charges may', '/clients/:id/loans-accounts/:acc/general may', '/clients/:id/loans-accounts/:acc/transactions/:tid/edit may'])
    })

    it('reads a spread that may add nothing as the route the prefix itself names, and never as a longer last segment', () => {
      expect(site({ body: `this.router.navigate(['/about', ...this.parts()])`, field: `parts(): string[] { return [] }` }).edges).toEqual([['/about', 'may']])
    })

    it('reads a lone spread it cannot read as the dynamic target', () => {
      expect(site({ body: `this.router.navigate([...this.parts()])`, field: `parts(): string[] { return [] }` }).edges).toEqual(DYNAMIC)
    })
  })

  describe('D12: an empty segment of a URL', () => {
    const trailing = [`this.router.navigateByUrl('/about/')`, `this.router.navigateByUrl('/about/?x=1')`]
    // Angular's UrlParser stops reading the path at a second slash in a row, and a parameter segment of a route accepts an empty one.
    const doubled = [
      `this.router.navigateByUrl('/clients//5')`,
      `this.router.navigateByUrl('/clients/' + '' + '/edit')`,
      'const E = \'\'; this.router.navigateByUrl(`/clients/${E}/edit`)',
    ]
    it('reaches no screen for a trailing slash, and says so', () => {
      for (const body of trailing) {
        const r = site({ body })
        expect(r.edges, body).toEqual([])
        expect(r.notes, body).toEqual(['unresolved-target'])
      }
    })

    it('reaches the catch-all of an application that has one, at may, for a trailing slash', () => {
      for (const body of trailing) expect(site({ body }, [`{ path: '**', component: P }`]).edges, body).toEqual([['*', 'may']])
    })

    it('reads a doubled slash as the end of the path, with and without a catch-all', () => {
      for (const body of doubled) {
        expect(site({ body }).edges, body).toEqual([['/clients', 'must']])
        expect(site({ body }, [`{ path: '**', component: P }`]).edges, body).toEqual([['/clients', 'must']])
      }
    })

    it('reaches no screen for a URL Angular reads with an empty first segment, or as the root', () => {
      const bodies = [
        `this.router.navigateByUrl('///about')`,
        `this.router.navigateByUrl('///clients/5')`,
        `this.router.navigateByUrl('////about')`,
        `this.router.navigateByUrl('/;a=1/about')`,
        `this.router.navigateByUrl('/clients/;a=1/edit')`,
        `const E = '/'; this.router.navigateByUrl('/' + E + '/about')`,
      ]
      for (const body of bodies) {
        for (const mode of ['default', 'attribution'] as Mode[]) {
          const r = site({ body }, [], mode)
          expect(r.edges, `${mode} ${body}`).toEqual([])
          if (mode === 'default') expect(r.notes, body).toEqual(['unresolved-target'])
        }
      }
    })

    it('reads two leading slashes as one', () => {
      const body = `const A = '/'; const B = ''; this.router.navigateByUrl(A + B + '/about')`
      expect(site({ body }).edges).toEqual([['/about', 'must']])
    })

    it('keeps the root, a trailing slash before an auxiliary group and plain URLs', () => {
      expect(site({ body: `this.router.navigateByUrl('/about')` }).edges).toEqual([['/about', 'must']])
      expect(site({ body: `this.router.navigateByUrl('/about/(popup:login)')` }).edges).toEqual([['/about', 'may']])
    })

    it('leaves a command with an empty part alone, as Angular drops it', () => {
      expect(site({ body: `this.router.navigate(['/clients/', '5'])` }).edges).toEqual([['/clients/:id', 'must']])
    })
  })

  describe('D13a: a reassigned let is not read from its initialiser', () => {
    it('reads a function-level let that is written again as the dynamic target', () => {
      expect(site({ body: `let u = '/about'; if (this.id) { u = this.t } this.router.navigateByUrl(u)` }).edges).toEqual(DYNAMIC)
    })

    it('reads a module-level let that is written again as the dynamic target', () => {
      const r = site({ pre: `let LIVE = '/about'\nexport function swap() { LIVE = '/login' }`, body: 'this.router.navigateByUrl(LIVE)' })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('reads an imported let that is written again as the dynamic target', () => {
      const r = site({ pre: `import { LIVE } from './consts'`, body: 'this.router.navigateByUrl(LIVE)', files: { 'consts.ts': `export let LIVE = '/about'\nLIVE = '/login'` } })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('reads a let nothing writes as declared', () => {
      expect(site({ body: `let u = '/about'; this.router.navigateByUrl(u)` }).edges).toEqual([['/about', 'must']])
    })

    it('mints no route from a path held by a reassigned let', () => {
      const { graph } = extractGraph(inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nlet PATH = 'first'\nPATH = 'second'\nexport const routes: Routes = [{ path: PATH, component: P }]`,
        '/app/p.component.ts': page('P'),
      }), '/app')
      expect(graph.nodes.map((n) => n.route).filter((r) => r === '/first' || r === '/second')).toEqual([])
    })
  })

  describe('R7: a target answered by a redirect the reader does not follow', () => {
    it('is the dynamic target for a literal, with a note', () => {
      const r = site({ body: `this.router.navigateByUrl('/old')` }, [`{ path: 'old', redirectTo: () => '/about' }`])
      expect(r.edges).toEqual(DYNAMIC)
      expect(r.notes).toEqual(['dynamic-target'])
    })

    it('is the dynamic target for a prefix that extends the redirect', () => {
      const r = site({ body: `this.router.navigateByUrl('/old/' + this.id)` }, [`{ path: 'old/x', redirectTo: () => '/about' }`])
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('is the dynamic target for a prefix a prefix redirect above it answers', () => {
      const r = site({ body: `this.router.navigateByUrl('/old/' + this.id)` }, [`{ path: 'old', pathMatch: 'prefix', redirectTo: () => '/about' }`])
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('leaves a redirect the reader follows alone', () => {
      expect(site({ body: `this.router.navigateByUrl('/old')` }, [`{ path: 'old', redirectTo: '/about', pathMatch: 'full' }`]).edges).toEqual([['/about', 'must']])
    })
  })

  describe('M10: commands with an outlets object', () => {
    it('keeps the primary part as an edge held at may for the auxiliary outlet', () => {
      const r = site({ body: `this.router.navigate(['/about', { outlets: { popup: ['login'] } }])` })
      expect(r.edges).toEqual([['/about', 'may']])
      expect(r.reasons).toContain('auxiliary outlet')
    })

    it('does the same for a bound routerLink', () => {
      const r = site({ tpl: `<a [routerLink]="['/about', { outlets: { popup: ['login'] } }]">a</a>` })
      expect(r.edges).toEqual([['/about', 'may']])
      expect(r.reasons).toContain('auxiliary outlet')
    })

    it('reads the commands of the primary outlet when only it is named', () => {
      expect(site({ body: `this.router.navigate([{ outlets: { primary: ['about'] } }])` }).edges).toEqual([['/about', 'must']])
    })

    it('holds the commands of the primary outlet at may when another outlet is named', () => {
      const r = site({ body: `this.router.navigate([{ outlets: { primary: ['about'], popup: ['login'] } }])` })
      expect(r.edges).toEqual([['/about', 'may']])
      expect(r.reasons).toContain('auxiliary outlet')
    })

    it('draws no edge when no part of it is the primary outlet', () => {
      expect(site({ body: `this.router.navigate([{ outlets: { popup: ['login'] } }])` }).edges).toEqual([])
    })

    it('reads the parts before the outlets object when its commands are not constant', () => {
      const r = site({ body: `this.router.navigate(['/clients', { outlets: { viewer: [this.id] } }])` })
      expect(r.edges).toEqual([['/clients', 'may']])
    })
  })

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
})

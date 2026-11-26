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

  describe('H1: the outlets object cuts the commands and its primary commands are single segments', () => {
    const every = (where: Parameters<typeof site>[0], expected: (string)[][], extra: string[] = []) => {
      for (const mode of MODES) {
        const edges = site(where, extra, mode).edges
        const label = `${mode} ${where.body ?? where.tpl}`
        // A control wired to a handler adds its own edge to the same destination beside the screen's, so in controls mode the destinations and which of them are must are pinned.
        if (mode !== 'controls') expect(edges, label).toEqual(expected)
        else {
          expect([...new Set(edges.filter(([, m]) => m === 'must').map(([d]) => d))], label).toEqual(expected.filter(([, m]) => m === 'must').map(([d]) => d))
          expect([...new Set(edges.map(([d]) => d))].sort(), label).toEqual([...new Set(expected.map(([d]) => d))].sort())
        }
      }
    }
    const nav = (cmds: string) => ({ body: `this.router.navigate(${cmds})` })
    const link = (cmds: string) => ({ tpl: `<a [routerLink]="${cmds}">x</a>` })

    it('keeps the last-position outlets object, also through a spread', () => {
      for (const make of [nav, link]) every(make(`['/clients', { outlets: { primary: ['5'] } }]`), [['/clients/:id', 'must']])
      every({ pre: `const C = [{ outlets: { primary: ['5'] } }]`, ...nav(`['/clients', ...C]`) }, [['/clients/:id', 'may']])
      // A link resolves against the screen it is on, so a first outlet command is a child of /src.
      const rel = link(`[{ outlets: { primary: ['clients'] } }]`)
      expect(site(rel).edges).toEqual([])
      expect(site(rel, [], 'attribution').edges).toEqual([])
      expect(site(rel, [], 'controls').edges.filter(([, m]) => m === 'must')).toEqual([])
    })

    it('reads a string primary value as the segments of its slashes', () => {
      every(nav(`[{ outlets: { primary: 'clients/5' } }]`), [['/clients/:id', 'must']])
      every(nav(`[{ outlets: { primary: 'about', popup: ['x'] } }]`), [['/about', 'may']])
    })

    it('does not read a name a parameter hides as the module constant', () => {
      expect(site({ pre: `const seg = 'about'`, field: `other(seg: string) { this.router.navigate(['/', { outlets: { primary: [seg] } }]) }`, tpl: `<button (click)="other('x')">x</button>` }).edges).toEqual(DYNAMIC)
    })
  })

  describe('H2: a resolved array holds the slash of a later element in its one segment', () => {
    it('reads a field array in a bound routerLink', () => {
      expect(site({ tpl: `<a [routerLink]="c">x</a>`, field: `readonly c = ['/clients', '5/edit'];` }).edges).toEqual([['/clients/:id', 'must']])
    })

    it('reads a const array, a field of the component and a const element in code', () => {
      expect(site({ pre: `const P = ['/clients', '5/edit']`, body: 'this.router.navigate(P)' }).edges).toEqual([['/clients/:id', 'must']])
      expect(site({ field: `readonly P = ['/clients', '5/edit'];`, body: 'this.router.navigate(this.P)' }).edges).toEqual([['/clients/:id', 'must']])
      expect(site({ pre: `const S = '5/edit'`, body: `const c = ['/clients', S]; this.router.navigate(c)` }).edges).toEqual([['/clients/:id', 'must']])
    })

    it('reads a first element of a resolved array on its slashes', () => {
      expect(site({ pre: `const P = ['/clients/5', 'edit']`, body: 'this.router.navigate(P)' }).edges).toEqual([['/clients/:id/edit', 'must']])
    })

    it('does the same in controls mode, for a literal and a field', () => {
      expect(site({ tpl: `<a [routerLink]="['/clients', '5/edit']">x</a>` }, [], 'controls').edges).toEqual([['/clients/:id', 'must']])
      // G18: a control's link is read against its component's file, as a screen-level link is.
      expect(site({ tpl: `<a [routerLink]="c">x</a>`, field: `readonly c = ['/clients', '5/edit'];` }, [], 'controls').edges).toEqual([['/clients/:id', 'must']])
    })
  })

  describe('H3: a readonly field is written through Object.assign or a structural alias', () => {
    const HOST = `export class Host { static readonly DEST = '/about' }`
    it('is the dynamic target for a static field assigned in another file', () => {
      const files = { 'host.ts': HOST, 'w.ts': `import { Host } from './host'\nexport function w() { Object.assign(Host, { DEST: '/login' }) }` }
      expect(site({ pre: `import { Host } from './host'`, body: 'this.router.navigateByUrl(Host.DEST)', files }).edges).toEqual(DYNAMIC)
    })

    it('is the dynamic target for a static field assigned in its own file', () => {
      expect(site({ field: `static readonly DEST = '/about';`, body: 'this.router.navigateByUrl(Src.DEST)', post: `Object.assign(Src, { DEST: '/login' })` }).edges).toEqual(DYNAMIC)
    })

    it('is the dynamic target for a static field written through a structural alias', () => {
      const files = { 'host.ts': HOST, 'w.ts': `import { Host } from './host'\nexport function w() { const H: { DEST: string } = Host; H.DEST = '/login' }` }
      expect(site({ pre: `import { Host } from './host'`, body: 'this.router.navigateByUrl(Host.DEST)', files }).edges).toEqual(DYNAMIC)
    })

    it('is the dynamic target for an instance field assigned or aliased from outside', () => {
      const field = `readonly dest = '/about';`
      expect(site({ field, body: 'this.router.navigateByUrl(this.dest)', post: `export function w(c: Src) { Object.assign(c, { dest: '/login' }) }` }).edges).toEqual(DYNAMIC)
      expect(site({ field, body: 'this.router.navigateByUrl(this.dest)', post: `export function w(c: Src) { const x: { dest: string } = c; x.dest = '/login' }` }).edges).toEqual(DYNAMIC)
    })

    it('leaves a readonly field alone when the write is to an unrelated type', () => {
      const r = site({ field: `readonly dest = '/about';`, body: 'this.router.navigateByUrl(this.dest)', post: `export function w(o: { dest: number }) { o.dest = 1 }\nexport function v(o: { n: number }) { Object.assign(o, { n: 1 }) }` })
      expect(r.edges).toEqual([['/about', 'must']])
    })
  })

  describe('H4: a name is read as a module binding only when it is one', () => {
    const go = (seg: string, rest: Omit<Parameters<typeof site>[0], 'tpl' | 'field'> & { field: string }) => site({ tpl: `<button (click)="go2('x')">x</button>`, ...rest, pre: `const seg = 'about'\n${rest.pre ?? ''}`, field: rest.field.replace('SEG', seg) })
    it('reads a parameter in a const array as a hole', () => {
      expect(go('seg', { field: `go2(SEG: string) { const c = ['/', seg]; this.router.navigate(c) }` }).edges).toEqual(DYNAMIC)
    })

    it('reads a const that stands for a parameter as the dynamic target', () => {
      expect(go('seg', { field: `go2(SEG: string) { const u = seg; this.router.navigateByUrl(u) }` }).edges).toEqual(DYNAMIC)
    })

    it('reads a local const that hides the module const as a hole', () => {
      expect(go('seg', { field: `q(): string { return 'x' } go2() { const seg = this.q(); const c = ['/', seg]; this.router.navigate(c) }` }).edges).toEqual(DYNAMIC)
    })

    it('reads a parameter named like an imported class as the dynamic target', () => {
      const r = site({ tpl: `<button (click)="go2({ DEST: 'x' })">x</button>`, pre: `import { Host } from './host'`, field: `go2(Host: { DEST: string }) { this.router.navigateByUrl(Host.DEST) }`, files: { 'host.ts': `export class Host { static readonly DEST = '/about' }` } })
      expect(r.edges).toEqual(DYNAMIC)
    })

    it('reads an element of a spread array in the file that declares it', () => {
      const r = site({ pre: `import { R } from './k'\nconst T = 'notes'`, body: `this.router.navigate(['/clients', ...R])`, files: { 'k.ts': `const T = 'edit'\nexport const R = ['5', T]` } })
      expect(r.edges).toEqual([['/clients/:id/edit', 'may']])
    })
  })

  describe('M1: the second alias of an @for let clause is a template local', () => {
    const loop = (inner: string) => `@for (x of xs; track x; let a = $index, seg = $count) { ${inner} }`
    it('hides the field in both link forms', () => {
      expect(site({ tpl: loop(`<a [routerLink]="seg">e</a>`), field: `readonly seg = '/about';` }).edges).toEqual(DYNAMIC)
      expect(site({ tpl: loop(`<a [routerLink]="['/', seg]">e</a>`), field: `readonly seg = '/about';` }).edges).toEqual(DYNAMIC)
    })
  })

  describe('M2: an outlets object with a trailing comma or over several lines', () => {
    it('is read as without one', () => {
      expect(site({ body: `this.router.navigate(['/about', { outlets: { popup: ['x'] }, }])` }).edges).toEqual([['/about', 'may']])
      expect(site({ body: `this.router.navigate([\n  '/about',\n  {\n    outlets: {\n      popup: ['x'],\n    },\n  },\n])` }).edges).toEqual([['/about', 'may']])
      expect(site({ tpl: `<a [routerLink]="['/about', { outlets: { popup: ['x'], }, }]">a</a>` }).edges).toEqual([['/about', 'may']])
    })
  })

  describe('M4: interpolations in a static routerLink are one segment each (G3)', () => {
    it('reads a segment between statics as a hole, so the route is reached at may', () => {
      expect(site({ tpl: `<a routerLink="/clients/{{id}}/edit">x</a>` }).edges).toEqual([['/clients/:id/edit', 'may']])
    })

    // Finding J (G18): an interpolation whose value is a known constant is substituted, then the address is a literal.
    it('substitutes an interpolation that is a literal and reads the address as a literal (finding J)', () => {
      expect(site({ tpl: `<a routerLink="/p/{{'a'}}">x</a>` }, [`{ path: 'p/a', component: P }`, `{ path: 'p/b', component: P }`]).edges).toEqual([['/p/a', 'must']])
    })

    // Sweep 219: the fall-through edge is may and says why.
    it('holds a canMatch fall-through edge at may with its reason (G17)', () => {
      const r = site({ body: `this.router.navigateByUrl('/new')` }, [`{ path: 'new', canMatch: [() => Math.random() > .5], component: P }`, `{ path: ':slug', component: P }`])
      expect(sorted(r.edges)).toEqual(['/:slug may', '/new may'])
      expect(r.reasons).toContain('canMatch rejects')
    })

    // Sweep 228, 231, 232: a bare interpolation of a component constant (G18).
    it('substitutes a bare interpolation of a shown-constant component field (sweep 228)', () => {
      expect(site({ field: `readonly ROUTE = '/about';`, tpl: `<a routerLink="{{ ROUTE }}">x</a>` }).edges).toEqual([['/about', 'must']])
    })

    it('keeps a template-local name dynamic when it shadows a component constant (sweep 231)', () => {
      expect(site({ field: `readonly ROUTE = '/about';`, tpl: `@let ROUTE = other;<a routerLink="{{ ROUTE }}">x</a>` }).edges).toEqual(DYNAMIC)
    })

    it('does not substitute a constant that holds a hole (sweep 232)', () => {
      expect(site({ field: "readonly ROUTE = '/clients/\\u0000';", tpl: `<a routerLink="{{ ROUTE }}">x</a>` }).edges).toEqual(DYNAMIC)
    })

    // Review J: Angular literals are never fields, and a property is constant only when proven so.
    it('keeps a hole for an Angular literal that a field shadows, and for a property an alias may write', () => {
      const extra = [`{ path: 'p/a', component: P }`, `{ path: 'p/b', component: P }`]
      expect(site({ field: `readonly undefined = 'b';`, tpl: `<a routerLink="/p/{{undefined}}">x</a>` }, extra).edges.every(([, m]) => m === 'may')).toBe(true)
      const r = site({ pre: `function mut(x: { seg: string }) { x.seg = 'b' }`, field: `readonly o = { seg: 'a' };`, body: `mut(this.o)`, tpl: `<a routerLink="/p/{{o.seg}}">x</a><button (click)="go()">g</button>` }, extra)
      expect(r.edges).toEqual([['/p/a', 'may'], ['/p/b', 'may']])
    })

    it('reads a link with nothing static as the dynamic target', () => {
      expect(site({ tpl: `<a routerLink="/{{id}}">x</a>` }).edges).toEqual(DYNAMIC)
    })

    it('reaches no route for a hole under a static that has no child, and says so', () => {
      const r = site({ tpl: `<a routerLink="/about/{{id}}">x</a>` })
      expect(r.edges).toEqual([])
      expect(r.notes).toEqual(['unresolved-target'])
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

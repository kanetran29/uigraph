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

  describe('M11: an empty commands list', () => {
    it('stays on the screen it fires from, held at may', () => {
      const r = site({ body: `this.router.navigate([], { queryParams: { a: 1 } })` })
      expect(r.edges).toEqual([['/src', 'may']])
      expect(r.reasons).toContain('same screen')
    })

    it('does the same without options and in a bound routerLink', () => {
      expect(site({ body: `this.router.navigate([])` }).edges).toEqual([['/src', 'may']])
      expect(site({ tpl: `<a [routerLink]="[]" [queryParams]="{ a: 1 }">q</a>` }).edges).toEqual([['/src', 'may']])
    })
  })

  it('M11: a layout that fires it stays on each screen it is shown on, never moves to the route that holds it', () => {
    const { graph } = extractGraph(inMemory({
      '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Layout } from './layout.component'\nexport const routes: Routes = [{ path: 'p', component: Layout, children: [{ path: 'c', component: P }] }]`,
      '/app/p.component.ts': page('P'),
      '/app/layout.component.ts': `import { Component, inject } from '@angular/core'\nimport { Router } from '@angular/router'\nimport { RouterLink } from '@angular/router'; @Component({ imports: [RouterLink], selector: 'x-layout', standalone: true, template: '<button (click)="go()">x</button><router-outlet></router-outlet>' })\nexport class Layout { private router = inject(Router); go() { this.router.navigate([], { queryParams: { a: 1 } }) } }`,
    }), '/app', { attribution: true })
    const label = new Map(graph.nodes.map((n) => [n.id, n.route ?? n.id]))
    expect(graph.edges.map((e) => [label.get(e.from), label.get(e.to), e.modality]).sort()).toEqual([['/p', '/p', 'may'], ['/p/c', '/p/c', 'may']])
  })

  describe('TPL-SHADOW: a template local hides a component field', () => {
    const FIELD = `readonly seg = 'about';`
    const cases: Record<string, string> = {
      '@let': `@let seg = id; <a [routerLink]="['/', seg]">e</a>`,
      '#ref': `<input #seg><a [routerLink]="['/', seg]">e</a>`,
      '@for': `@for (seg of segs; track seg) { <a [routerLink]="['/', seg]">e</a> }`,
      '*ngFor': `<a *ngFor="let seg of segs" [routerLink]="['/', seg]">e</a>`,
      'ng-template let-': `<ng-template let-seg><a [routerLink]="['/', seg]">e</a></ng-template>`,
      '@if as': `@if (id; as seg) { <a [routerLink]="['/', seg]">e</a> }`,
    }
    it('reads a local as the dynamic target, never as the field', () => {
      for (const [name, tpl] of Object.entries(cases)) {
        expect(site({ tpl, field: FIELD }).edges, name).toEqual(DYNAMIC)
      }
    })

    it('reads a local that is the whole link as the dynamic target', () => {
      for (const [name, tpl] of Object.entries(cases)) {
        expect(site({ tpl: tpl.replace(`['/', seg]`, 'seg'), field: FIELD }).edges, name).toEqual(DYNAMIC)
      }
    })

    it('keeps a later command a hole, so the fixed part still reaches its route', () => {
      for (const [name, tpl] of Object.entries(cases)) {
        const r = site({ tpl: tpl.replace(`['/', seg]`, `['/clients', seg]`), field: `readonly seg = '5';` })
        expect(r.edges, name).toEqual([['/clients/:id', 'may']])
      }
    })

    it('reads the field through this', () => {
      expect(site({ tpl: `@let seg = id; <a [routerLink]="['/', this.seg]">e</a>`, field: FIELD }).edges).toEqual([['/about', 'must']])
    })

    it('reads a field no local hides', () => {
      expect(site({ tpl: `<a [routerLink]="['/', seg]">e</a>`, field: FIELD }).edges).toEqual([['/about', 'must']])
    })

    it('does not let a template local hide a name in code', () => {
      const r = site({ tpl: `@let seg = id; <button (click)="go()">x</button>`, pre: `const seg = 'about'`, body: `this.router.navigate(['/', seg])` })
      expect(r.edges).toEqual([['/about', 'must']])
    })
  })

  describe('CMD-SLASH: a constant command after the first holds its slash', () => {
    it('keeps the slash of a literal within the one segment', () => {
      expect(site({ body: `this.router.navigate(['/clients', '5/edit'])` }).edges).toEqual([['/clients/:id', 'must']])
    })

    it('does the same for a constant it resolves', () => {
      expect(site({ pre: `const C = '5/edit'`, body: `this.router.navigate(['/clients', C])` }).edges).toEqual([['/clients/:id', 'must']])
      expect(site({ field: `readonly c = '5/edit';`, body: `this.router.navigate(['/clients', this.c])` }).edges).toEqual([['/clients/:id', 'must']])
    })

    it('still splits the first command on its slashes', () => {
      expect(site({ pre: `const C = '/clients/5/edit'`, body: `this.router.navigate([C])` }).edges).toEqual([['/clients/:id/edit', 'must']])
    })
  })

  describe('NS-WRITE: a write through a namespace import', () => {
    const O = `export const O = { s: '/about' }`
    it('is a write, so the target is the dynamic target', () => {
      const files = { 'k.ts': O, 'w.ts': `import * as K from './k'\nexport function w() { K.O.s = '/login' }` }
      expect(site({ pre: `import { O } from './k'`, body: 'this.router.navigateByUrl(O.s)', files }).edges).toEqual(DYNAMIC)
    })

    it('leaves a read through a namespace alone', () => {
      const files = { 'k.ts': O, 'w.ts': `import * as K from './k'\nexport function w() { return K.O.s }` }
      expect(site({ pre: `import { O } from './k'`, body: 'this.router.navigateByUrl(O.s)', files }).edges).toEqual([['/about', 'must']])
    })
  })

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

    it('keeps a slash of a primary command in its one segment, so no route is reached', () => {
      for (const make of [nav, link]) {
        every(make(`[{ outlets: { primary: ['clients/5/edit'] } }]`), [])
        every(make(`[{ outlets: { primary: ['/clients', '5'] } }]`), [])
        every(make(`[{ outlets: { primary: ['./about'] } }]`), [])
      }
      every({ pre: `const E = '/about'`, ...nav(`[{ outlets: { primary: [E] } }]`) }, [])
    })

    it('reaches no screen where the outlets object is not the last command, as Angular throws', () => {
      const bodies = [
        `[{ outlets: { primary: ['clients'] } }, '5']`,
        `['/clients', { outlets: { primary: ['5'] } }, 'edit']`,
        `['/about', { outlets: { popup: ['x'] } }, 'edit']`,
        `['/about', { outlets: { popup: ['x'] } }, { outlets: { primary: ['y'] } }]`,
      ]
      for (const cmds of bodies) {
        for (const make of [nav, link]) {
          every(make(cmds), [])
          const r = site(make(cmds))
          expect(r.notes, cmds).toEqual(['unresolved-target'])
        }
      }
      const spreads = [
        { pre: `const C = [{ outlets: { primary: ['5'] } }, 'edit']`, c: `['/clients', ...C]` },
        { pre: `const C = ['edit']`, c: `['/clients', { outlets: { primary: ['5'] } }, ...C]` },
      ]
      for (const { pre, c } of spreads) {
        every({ pre, ...nav(c) }, [])
        expect(site({ pre, ...nav(c) }).notes, c).toEqual(['unresolved-target'])
      }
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

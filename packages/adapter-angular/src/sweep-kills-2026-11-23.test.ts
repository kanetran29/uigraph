import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { templateCondition } from './conditions'
import { parsedTemplate } from './template-parser'
import { extractGraph } from './extract'
import { routeToNodeId as routeId } from './ids'

// Kill tests for the mutants of the 23 Nov 2026 re-anchoring (thesis-handoff/route-oracle/sweep-mutants.mjs, ids 408 and up and the re-anchored ones) that the suite did not catch.

/** Offset of the section sign marking the site, and the template with the sign removed. */
const site = (marked: string): [string, number] => [marked.replace('§', ''), marked.indexOf('§')]

/** The template locals visible where the expression with this source is evaluated. */
const scopeAt = (template: string, source: string): string[] => {
  const found = parsedTemplate(template).expressions.find((e) => e.source.includes(source))
  if (!found) throw new Error(`no expression ${source}`)
  return [...found.scope]
}

describe('sweep kills: what the template parser holds at may', () => {
  it('leaves the rest of the template unreadable after a backslash in an @switch header', () => {
    expect(templateCondition(...site('@switch (\'\\\\\') { @case (1) { x } }<a §routerLink="/x">x</a>'))).toBe('unreadable template')
  })
  it('leaves the rest of the template unreadable after a backslash in an @case header', () => {
    expect(templateCondition(...site('@switch (a) { @case (\'\\\\\') { x } }<a §routerLink="/x">x</a>'))).toBe('unreadable template')
  })
  it('leaves the rest of the template unreadable after a backslash in an @if header', () => {
    expect(templateCondition(...site('@if (a === \'\\\\\') { x }<a §routerLink="/x">x</a>'))).toBe('unreadable template')
  })
  it('holds the body of an @defer block', () => {
    expect(templateCondition(...site('@defer { <a §routerLink="/x">x</a> }'))).toBe('control-flow block')
  })
  it('holds a site in the fallback of an <ng-content>', () => {
    expect(templateCondition(...site('<ng-content><a §routerLink="/x">x</a></ng-content>'))).toBe('projection fallback')
  })
  it('holds an element with an explicit [ngIf] or [ngForOf] input', () => {
    expect(templateCondition(...site('<div [ngIf]="a"><a §routerLink="/x">x</a></div>'))).toBe('structural directive')
    expect(templateCondition(...site('<div [ngForOf]="a"><a §routerLink="/x">x</a></div>'))).toBe('structural directive')
  })
  it('holds a disabled control however the attribute or binding is spelled', () => {
    expect(templateCondition(...site('<button [DISABLED]="a" §routerLink="/x">x</button>'))).toBe('disabled element')
    expect(templateCondition(...site('<button [attr.disabled]="a" §routerLink="/x">x</button>'))).toBe('disabled element')
    expect(templateCondition(...site('<button [(disabled)]="a" §routerLink="/x">x</button>'))).toBe('disabled element')
  })
})

describe('sweep kills: a template local hides a field only where it is in scope', () => {
  it('scopes an @let name to its siblings', () => {
    expect(scopeAt('@let x = 1; {{ x.go() }}', 'x.go()')).toContain('x')
  })
  it('scopes a template reference to its siblings', () => {
    expect(scopeAt('<input #r> {{ r.go() }}', 'r.go()')).toContain('r')
  })
  it('scopes the variables of an <ng-template> to its content', () => {
    expect(scopeAt('<ng-template let-item><b>{{ item.go() }}</b></ng-template>', 'item.go()')).toContain('item')
  })
  it('scopes the alias of an @if to its body', () => {
    expect(scopeAt('@if (a(); as v) { {{ v.go() }} }', 'v.go()')).toContain('v')
  })
  it('scopes the item of an @for to its body', () => {
    expect(scopeAt('@for (item of items; track item.id) { {{ item.go() }} }', 'item.go()')).toContain('item')
  })
  it('does not scope a name to the whole template', () => {
    expect(scopeAt('{{ x.go() }} @for (x of xs; track x) { {{ x }} }', 'x.go()')).not.toContain('x')
  })
})

/** A project of in-memory files, keyed by path. */
function inMemory(files: Record<string, string>): Project {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [path, content] of Object.entries(files)) p.createSourceFile(path, content)
  return p
}

const PAGE = `import { Component } from '@angular/core'\n@Component({ selector: 'x-p', standalone: true, template: '<p>x</p>' })\nexport class P {}`
const routes = `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { SrcComponent } from './src.component'\nexport const routes: Routes = [\n  { path: 'src', component: SrcComponent },\n  { path: 'go', component: P },\n]\n`

/** The modalities of the edges /src -> /go of the application `files`, read with attribution. */
const go = (files: Record<string, string>): string[] =>
  extractGraph(inMemory({ '/app/app.routes.ts': routes, '/app/p.component.ts': PAGE, ...files }), '/app', { attribution: true })
    .graph.edges.filter((e) => e.from === routeId('/src') && e.to === routeId('/go')).map((e) => e.modality)

/** A class of `kind` whose ngOnInit navigates to /go. */
const onInit = (kind: 'Component' | 'Directive', cls: string, selector: string, standalone = true) =>
  `import { ${kind}, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n@${kind}({ selector: '${selector}', standalone: ${standalone}${kind === 'Component' ? ", template: '<p>c</p>'" : ''} })\nexport class ${cls} implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`

/** The source component rendering `tpl`, with `meta` added to its decorator and `pre` before the class. */
const src = (tpl: string, meta = '', pre = '', standalone = true) =>
  `import { Component } from '@angular/core'\n${pre}\n@Component({ selector: 'x-src', standalone: ${standalone}, ${meta} template: \`${tpl}\` })\nexport class SrcComponent {}`

describe('sweep kills: placements that are only possible stay at may', () => {
  it('does not place firmly a directive whose selector requires an attribute value', () => {
    expect(go({ '/app/kid.directive.ts': onInit('Directive', 'Kid', 'div[k=on]'), '/app/src.component.ts': src('<div k="on"></div>', 'imports: [Kid],', `import { Kid } from './kid.directive'`) })).toEqual(['may'])
  })
  it('places firmly a directive whose selector names the attribute alone', () => {
    expect(go({ '/app/kid.directive.ts': onInit('Directive', 'Kid', 'div[k]'), '/app/src.component.ts': src('<div k="on"></div>', 'imports: [Kid],', `import { Kid } from './kid.directive'`) })).toEqual(['must'])
  })
})

describe('sweep kills: a join over directives none imported stays at may', () => {
  const files = (tpl: string) => ({
    '/app/x.directive.ts': onInit('Directive', 'X', '[k]', false),
    '/app/y.directive.ts': onInit('Directive', 'Y', '[k]', false),
    '/app/src.component.ts': src(tpl, '', '', false),
    '/app/app.module.ts': `import { NgModule } from '@angular/core'\nimport { SrcComponent } from './src.component'\nimport { X } from './x.directive'\nimport { Y } from './y.directive'\n@NgModule({ declarations: [SrcComponent, X, Y] })\nexport class AppModule {}`,
  })
  it('holds both directives at may when the template imports neither', () => {
    expect(go(files('<div k></div>'))).toEqual(['may'])
  })
})

describe('sweep kills: a component that may leave projected content unattached', () => {
  /** The condition at the marked site of `owner`'s template, with a component `x-card` whose template is `card` in the project. */
  const held = (card: string, marked: string): string | null => {
    const project = inMemory({ '/app/card.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: 'x-card', standalone: true, template: \`${card}\` })\nexport class Card {}` })
    return templateCondition(...site(marked), project)
  }
  it('is closed by a slot that selects, however its attribute is cased', () => {
    expect(held('<ng-content SELECT="a"></ng-content>', '<x-card><b §routerLink="/x">x</b></x-card>')).toBe('projected into no slot')
  })
  it('is closed by a template that does not compile, even one with a default slot', () => {
    expect(held('<ng-content></ng-content>@if (a) {', '<x-card><b §routerLink="/x">x</b></x-card>')).toBe('projected into no slot')
  })
  it('is open with a default slot and a template that compiles', () => {
    expect(held('<ng-content></ng-content>', '<x-card><b §routerLink="/x">x</b></x-card>')).toBeNull()
  })
})

describe('sweep kills: host directives', () => {
  const nav = onInit('Directive', 'Nav', '[nav]')
  const hosted = (entry: string) => go({ '/app/nav.directive.ts': nav, '/app/src.component.ts': src('<p>x</p>', `hostDirectives: [${entry}],`, `import { Nav } from './nav.directive'`) })
  it('shows an entry that is only { directive: X }', () => {
    expect(hosted('{ directive: Nav }')).toEqual(['must'])
  })
  it('does not show an entry whose key is written with an escape', () => {
    expect(hosted(`{ 'direct\\x69ve': Nav }`)).toEqual(['may'])
  })
  it('does not show an entry that exposes inputs', () => {
    expect(hosted(`{ directive: Nav, inputs: ['a'] }`)).toEqual(['may'])
  })
})

describe('sweep kills: a template that does not compile may declare any name', () => {
  const linked = (tpl: string) =>
    go({ '/app/src.component.ts': `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'\n@Component({ selector: 'x-src', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class SrcComponent { base = '/g' }` })
  it('reads a field concatenated into a link when the template compiles', () => {
    expect(linked(`<a [routerLink]="base + 'o'">x</a>`)).toEqual(['may'])
  })
  it('does not read the field when the template does not compile, since a name in it may be a local', () => {
    expect(linked(`<a [routerLink]="base + 'o'">x</a>@if (a) {`)).toEqual([])
  })
})

describe('sweep kills: an effect outside the application that the application registers seeds the shell', () => {
  const C = (tpl: string) => `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: true, template: '${tpl}' })\nexport class A {}`
  /** The modalities of the shell edges to /home whose witnesses cite `file`. */
  const fromShell = (registered: boolean | string, file: string, effectDecl = 'export class LibEffects'): string[] => {
    const { graph } = extractGraph(inMemory({
      '/ws/apps/web/src/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'home', component: A }]`,
      '/ws/apps/web/src/a.component.ts': C('<p>a</p>'),
      '/ws/apps/web/src/app.config.ts': typeof registered === 'string' ? registered : registered
        ? `import { provideEffects } from '@ngrx/effects'\nimport { LibEffects } from '../../../libs/store/src/lib.effects'\nexport const config = { providers: [provideEffects([LibEffects])] }`
        : `export const config = {}`,
      '/ws/apps/web/src/nav.service.ts': `import { Injectable } from '@angular/core'\n@Injectable({ providedIn: 'root' })\nexport class NavService { router: any; go() { this.router.navigate(['/home']) } }`,
      '/ws/libs/store/src/lib.effects.ts': `import { createEffect } from '@ngrx/effects'\nimport { NavService } from '../../../apps/web/src/nav.service'\n${effectDecl} { constructor(private nav: NavService) {} e = createEffect(() => { this.nav.go(); return null as any }, { dispatch: false }) }`,
    }), '/ws/apps/web', { attribution: true })
    return graph.edges.filter((e) => e.from === 'n_scope_shell' && e.to === 'n_home' && [e.witness, ...(e.mergedWitnesses ?? [])].some((w) => w?.file === file)).map((e) => e.modality)
  }
  it('places what a registered effect calls at the shell', () => {
    expect(fromShell(true, 'src/nav.service.ts')).toEqual(['may'])
  })
  it('places nothing for an effect no file of the application registers', () => {
    expect(fromShell(false, 'src/nav.service.ts')).toEqual([])
  })
  describe('an effect that navigates itself', () => {
    /** The modalities of the shell edges to /home that cite the effect file, for the application config `config`. */
    const direct = (config: string, decl: string): string[] => {
      const { graph } = extractGraph(inMemory({
        '/ws/apps/web/src/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { A } from './a.component'\nexport const routes: Routes = [{ path: 'home', component: A }]`,
        '/ws/apps/web/src/a.component.ts': C('<p>a</p>'),
        '/ws/apps/web/src/app.config.ts': config,
        '/ws/libs/store/src/lib.effects.ts': `import { createEffect } from '@ngrx/effects'\n${decl} { router: any; e = createEffect(() => { this.router.navigate(['/home']); return null as any }, { dispatch: false }) }`,
      }), '/ws/apps/web', { attribution: true })
      return graph.edges.filter((e) => e.from === 'n_scope_shell' && e.to === 'n_home' && [e.witness, ...(e.mergedWitnesses ?? [])].some((w) => w?.file === '../../libs/store/src/lib.effects.ts')).map((e) => e.modality)
    }
    const head = `import { provideEffects } from '@ngrx/effects'\nimport { LibEffects } from '../../../libs/store/src/lib.effects'\n`
    it('places an effect that provideEffects registers', () => {
      expect(direct(`${head}export const config = { providers: [provideEffects([LibEffects])] }`, 'export class LibEffects')).toEqual(['may'])
    })
    it('does not read a call other than provideEffects or EffectsModule as a registration', () => {
      expect(direct(`${head}export const config = { providers: [register([LibEffects])] }`, 'export class LibEffects')).toEqual([])
    })
    it('does not read a registration of a name that is no class', () => {
      expect(direct(`${head}export const config = { providers: [provideEffects([LibEffects])] }`, 'export const LibEffects = class')).toEqual([])
    })
  })
})

describe('sweep kills: a selector another component shares outside the template\'s scope', () => {
  const files = {
    '/app/k1.component.ts': onInit('Component', 'K1', 'x-k'),
    '/app/k2.component.ts': onInit('Component', 'K2', 'x-k'),
    '/app/k.module.ts': `import { NgModule } from '@angular/core'\nimport { K1 } from './k1.component'\nconst EXPORTS = [K1]\n@NgModule({ imports: [K1], exports: [...EXPORTS] })\nexport class KModule {}`,
    '/app/src.component.ts': src('<x-k></x-k>', 'imports: [KModule],', `import { KModule } from './k.module'`),
  }
  it('places the one component the template can use firmly, not as one of two', () => {
    expect(go(files)).toEqual(['must'])
  })
})

describe('sweep kills: a directive whose selector needs more attributes than the element has', () => {
  it('does not make the one that matches less firm', () => {
    expect(go({
      '/app/y.directive.ts': onInit('Directive', 'Y', '[a]'),
      '/app/x.directive.ts': `import { Directive } from '@angular/core'\n@Directive({ selector: '[a][b]', standalone: true })\nexport class X {}`,
      '/app/k.module.ts': `import { NgModule } from '@angular/core'\nimport { Y } from './y.directive'\nimport { X } from './x.directive'\nconst EXPORTS = [Y, X]\n@NgModule({ imports: [Y, X], exports: [...EXPORTS] })\nexport class KModule {}`,
      '/app/src.component.ts': src('<div a></div>', 'imports: [KModule],', `import { KModule } from './k.module'`),
    })).toEqual(['must'])
  })
})

describe('sweep kills: names in the template that selectors and placements read case-folded or not at all', () => {
  const closed = (tpl: string): string | null => {
    const project = inMemory({ '/app/card.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: 'x-card', standalone: true, template: '<p>c</p>' })\nexport class Card {}` })
    return templateCondition(...site(tpl), project)
  }
  it('closes a recipient for an element written in another case', () => {
    expect(closed('<X-Card><b §routerLink="/x">x</b></X-Card>')).toBe('projected into no slot')
  })
  it.each(['[attr.title]', '[class.title]', '[style.title]'])('does not take %s for the attribute a directive selects', (binding) => {
    expect(go({ '/app/kid.directive.ts': onInit('Directive', 'Kid', '[title]'), '/app/src.component.ts': src(`<div ${binding}="x"></div>`, 'imports: [Kid],', `import { Kid } from './kid.directive'`) })).toEqual([])
  })
  it('does not place firmly an element a namespace prefix makes differ from its selector', () => {
    expect(go({ '/app/kid.component.ts': onInit('Component', 'Kid', 'x-kid'), '/app/src.component.ts': src('<svg:x-kid></svg:x-kid>', 'imports: [Kid],', `import { Kid } from './kid.component'`) })).toEqual(['may'])
  })
})

describe('sweep kills: a template that does not compile', () => {
  const BAD = '@if (a) {'
  const body = `private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }`
  const comp = (cls: string, selector: string, tpl: string, imports = '', pre = '', meta = '') =>
    `import { Component, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n${pre}\n@Component({ selector: '${selector}', standalone: true, ${imports ? `imports: [${imports}], ` : ''}${meta}template: \`${tpl}\` })\nexport class ${cls} implements OnInit {\n  ${body}\n}`
  it('holds the class code of a routed component at may', () => {
    expect(go({ '/app/src.component.ts': comp('SrcComponent', 'x-src', `<p>x</p>${BAD}`) })).toEqual(['may'])
  })
  it('holds the class code of a routed component with no readable template at may', () => {
    expect(go({ '/app/src.component.ts': comp('SrcComponent', 'x-src', '', '', '', `templateUrl: './missing.html', `).replace(/, template: ``/, '') })).toEqual(['may'])
  })
  it('holds the class code of a component a routed one renders at may', () => {
    expect(go({
      '/app/kid.component.ts': comp('Kid', 'x-kid', `<p>k</p>${BAD}`),
      '/app/src.component.ts': src('<x-kid></x-kid>', 'imports: [Kid],', `import { Kid } from './kid.component'`),
    })).toEqual(['may'])
  })
  it('holds a link whose spelling Angular decodes, and one declared twice, at may', () => {
    const link = (a: string) => go({ '/app/src.component.ts': src(a, 'imports: [RouterLink],', `import { RouterLink } from '@angular/router'`) })
    expect(link('<a routerLink="/g&#111;">x</a>')).toEqual(['may'])
    expect(link(`<a routerLink="/go" [routerLink]="'/go'">x</a>`)).toEqual(['may'])
    expect(link('<a routerLink="/go">x</a>')).toEqual(['must'])
  })
})

describe('sweep kills: controls', () => {
  /** The modalities of the edges a control of /src draws to /go. */
  const control = (tpl: string, body = `private router = inject(Router)\n  go() { this.router.navigate(['/go']) }`): string[] =>
    extractGraph(inMemory({
      '/app/app.routes.ts': routes, '/app/p.component.ts': PAGE,
      '/app/src.component.ts': `import { Component, inject } from '@angular/core'\nimport { Router, RouterLink } from '@angular/router'\n@Component({ selector: 'x-src', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class SrcComponent {\n  ${body}\n}`,
    }), '/app', { controls: true }).graph.edges.filter((e) => e.from.startsWith('c_') && e.to === routeId('/go')).map((e) => e.modality)
  it('holds a handler at may when an attribute value holds a >', () => {
    expect(control('<button (click)="go()">x</button>')).toEqual(['must'])
    expect(control('<button (click)="go()" title="a>b">x</button>')).toEqual(['may'])
  })
  it('holds a link declared twice at may', () => {
    expect(control(`<a routerLink="/go">x</a>`)).toEqual(['must'])
    expect(control(`<a routerLink="/go" [routerLink]="'/go'">x</a>`)).toEqual(['may'])
  })
})

describe('sweep kills: shells and outlets', () => {
  const MAIN = `import { bootstrapApplication } from '@angular/platform-browser'\nimport { Root } from './root.component'\nbootstrapApplication(Root)`
  const BAD = '@if (a) {'
  const comp = (cls: string, selector: string, tpl: string, imports = '', pre = '') =>
    `import { Component, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n${pre}\n@Component({ selector: '${selector}', standalone: true, ${imports ? `imports: [${imports}], ` : ''}template: \`${tpl}\` })\nexport class ${cls} implements OnInit {\n  private router = inject(Router)\n  ngOnInit() { this.router.navigate(['/go']) }\n}`
  const OUTLET = `import { RouterOutlet } from '@angular/router'\n`
  const HDR = `import { Hdr } from './hdr.component'\n`
  const base = { '/app/main.ts': MAIN, '/app/p.component.ts': PAGE, '/app/hdr.component.ts': comp('Hdr', 'x-hdr', '<p>h</p>'), '/app/app.routes.ts': routes, '/app/src.component.ts': src('<p>s</p>') }
  /** The modalities of the edges to /go that Hdr's navigation draws, by origin. */
  const hdr = (files: Record<string, string>): string[] =>
    extractGraph(inMemory({ ...base, ...files }), '/app', { attribution: true }).graph.edges.filter((e) => e.to === routeId('/go') && e.witness?.file === 'hdr.component.ts').map((e) => `${e.from} ${e.modality}`).sort()
  const rootWith = (tpl: string) => ({ '/app/root.component.ts': comp('Root', 'x-root', tpl, 'RouterOutlet, Hdr', OUTLET + HDR) })

  it('puts what a shell renders at the shell, and not when its template does not compile', () => {
    const ok = hdr(rootWith('<router-outlet></router-outlet><x-hdr></x-hdr>'))
    expect(ok).not.toHaveLength(0)
    expect(ok.some((e) => e.startsWith('o_'))).toBe(false)
    expect(hdr(rootWith(`<router-outlet></router-outlet><x-hdr></x-hdr>${BAD}`))).toEqual(['o_Hdr may'])
  })
  it('does not elect a layout whose template does not compile as the shell', () => {
    const layout = (tpl: string) => ({ '/app/root.component.ts': comp('Root', 'x-root', '<x-lay></x-lay>', 'Lay', `import { Lay } from './lay.component'\n`), '/app/lay.component.ts': comp('Lay', 'x-lay', tpl, 'RouterOutlet, Hdr', OUTLET + HDR) })
    expect(hdr(layout('<router-outlet></router-outlet><x-hdr></x-hdr>'))).toContain(`${routeId('/src')} must`)
    expect(hdr(layout(`<router-outlet></router-outlet><x-hdr></x-hdr>${BAD}`))).toEqual(['o_Hdr may'])
  })
  it('puts a directive the shell renders in the firm shell', () => {
    const directive = `import { Directive, inject, OnInit } from '@angular/core'\nimport { Router } from '@angular/router'\n@Directive({ selector: '[appHdr]', standalone: true })\nexport class Hdr implements OnInit { private router = inject(Router)\n ngOnInit() { this.router.navigate(['/go']) } }`
    expect(hdr({ '/app/hdr.component.ts': directive, '/app/root.component.ts': comp('Root', 'x-root', '<router-outlet></router-outlet><div appHdr></div>', 'RouterOutlet, Hdr', OUTLET + `import { Hdr } from './hdr.component'\n`) })).toContain(`${routeId('/src')} must`)
  })
  it('does not elect another outlet holder when the root holds an outlet only in a string literal', () => {
    const files = {
      '/app/root.component.ts': comp('Root', 'x-root', `@let s = '<router-outlet></router-outlet>';<p>r</p>`),
      '/app/lay.component.ts': comp('Lay', 'x-lay', '<router-outlet></router-outlet><x-hdr></x-hdr>', 'RouterOutlet, Hdr', OUTLET + HDR),
    }
    expect(hdr(files)).toEqual(['o_Hdr may'])
  })

  describe('a routed host whose outlet may not be primary', () => {
    const child = (hostTpl: string, imports = 'RouterOutlet', extra: Record<string, string> = {}): string[] =>
      extractGraph(inMemory({
        '/app/app.routes.ts': `import type { Routes } from '@angular/router'\nimport { P } from './p.component'\nimport { Host } from './host.component'\nimport { Child } from './child.component'\nexport const routes: Routes = [{ path: 'host', component: Host, children: [{ path: 'child', component: Child }] }, { path: 'go', component: P }]\n`,
        '/app/p.component.ts': PAGE,
        '/app/host.component.ts': comp('Host', 'x-host', hostTpl, imports, OUTLET),
        '/app/child.component.ts': comp('Child', 'x-c', '<p>c</p>'),
        ...extra,
      }), '/app', { attribution: true }).graph.edges.filter((e) => e.to === routeId('/go')).map((e) => `${e.from} ${e.modality}`)
    it('keeps the child at must under a plain outlet', () => {
      expect(child('<router-outlet></router-outlet>')).toContain(`${routeId('/host/child')} must`)
    })
    it.each(['<router-outlet (name)="f()"></router-outlet>', '<router-outlet #name></router-outlet>', '<router-outlet foo=name></router-outlet>', '<router-outlet [name]="n"></router-outlet>'])('holds the child at may under %s', (tag) => {
      expect(child(tag)).toContain(`${routeId('/host/child')} may`)
    })
    it('keeps the child at must when the word name is a quoted value', () => {
      expect(child('<router-outlet foo="name"></router-outlet>')).toContain(`${routeId('/host/child')} must`)
    })
    it('holds the child at may when a string literal that holds an outlet, under a condition, comes before the outlet', () => {
      expect(child(`@if (a) { @let s = '<router-outlet>'; }<router-outlet></router-outlet>`)).toContain(`${routeId('/host/child')} may`)
    })
    it('holds the child at may when the outlet is placed through an attribute selector another directive lists without matching', () => {
      const pre = `import { Y } from './y.component'\nimport { Z } from './z.component'\n`
      const files = {
        '/app/y.component.ts': comp('Y', '[a]', '<router-outlet></router-outlet>', 'RouterOutlet', OUTLET),
        '/app/z.component.ts': comp('Z', '[a=foo]', '<p>z</p>'),
        '/app/host.component.ts': comp('Host', 'x-host', '<div a></div>', 'Y, Z', pre),
      }
      expect(child('', '', files)).toContain(`${routeId('/host/child')} may`)
    })
  })
})

describe('sweep kills: the all-screens level holds what no rule places at may', () => {
  const FILES: Record<string, string> = {
    '/app/app.routes.ts': `import { A } from './a'\nexport const routes = [ { path: 'home', component: A } ]`,
    '/app/a.ts': `import { Component } from '@angular/core'\n@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })\nexport class A {}`,
    '/app/orphan.service.ts': `import { Injectable } from '@angular/core'\nimport { Router } from '@angular/router'\n@Injectable({ providedIn: 'root' })\nexport class Orphan { constructor(private router: Router) { this.router.navigate(['/home']) } }`,
  }
  it('holds a navigation a class nothing injects makes when it is built at may, not must', () => {
    process.env.UIGRAPH_SCOPE_LAYERS = 'all'
    try {
      const { graph } = extractGraph(inMemory(FILES), '/app', { attribution: true })
      expect(graph.edges.filter((e) => e.to === 'n_home' && e.witness?.file === 'orphan.service.ts').map((e) => `${e.from} ${e.modality}`)).toEqual(['n_scope_shell may'])
    } finally {
      delete process.env.UIGRAPH_SCOPE_LAYERS
    }
  })
})

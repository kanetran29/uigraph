// Scope attribution for the Angular adapter.
//
// A navigation site in a component that no route renders directly (a header, a
// card, a button) belongs to no single screen. Its scope is the set of screens on
// which that component is rendered. This pass computes it from two relations:
//
//   component nesting   A -> B when A's template instantiates B's element selector,
//                       resolved through A's imports when a selector is ambiguous
//   router outlets      a route component's template is rendered on its own screen
//                       and on every descendant screen (they render in its outlet);
//                       a layout component that holds the root <router-outlet> and
//                       is not itself routed is the application shell, rendered on
//                       every screen
//
// The scope lattice is  bottom < screen(r) < subtree(r) < top. Components reached
// from the shell get top and are anchored once at a `scope` node; everything else
// gets the explicit set of screens that render it. The result is a fixpoint over the
// nesting graph, computed here by reachability since nesting alone has no other
// transfer function. Services (scope = join of callers) are not handled in this
// version and are reported as a soundiness note.

import { Node, SyntaxKind } from 'ts-morph'
import type { ClassDeclaration, SourceFile } from 'ts-morph'
import { ASTWithSource, CssSelector, LiteralPrimitive, SelectorMatcher, TmplAstElement, TmplAstTemplate, createCssSelectorFromNode } from '@angular/compiler'
import type { ParseSourceSpan } from '@angular/compiler'
import type { SoundinessNote } from '@ui-graph/core'
import { inlineTemplate } from './templates'
import { parsedTemplate } from './template-parser'
import { callMount, routedClass, type RouteInfo, type RouteLevel } from './routes'
import { angularDecorator, hasAngularDecorator, arrayLiteralOf, classDeclarationOf, declarationsOf, isInsideDir, isPackageExport, metadataObject, metadataReadings, objectLiteralOf, literalProp, plainComponent, plainObject, propNamed, unwrapForwardRef } from './resolve'
import { readableList, templateCondition, templateScope, type Scope } from './conditions'
import { memberScopes, type MemberKey } from './callgraph'

export const SHELL_NODE_ID = 'n_scope_shell'

export interface ComponentInfo {
  sf: SourceFile
  file: string
  /** The component's key in every map of this module: its file, or `file#Class` when the file declares several components or directives, each of which has its own selector, template and scope. */
  key: string
  cls: ClassDeclaration
  className: string | null
  selectors: string[]
  selectorParts: SelectorPart[]
  /** Attribute selectors, for a directive: an element carrying every attribute of one part (and its tag, when the part names one) renders it. */
  attributes: SelectorPart[]
  /** Tags whose selector part is inexact (it carries a `:not(...)` or an attribute value): placed on such an element, the class may still not be instantiated, so never firmly. */
  inexactTags?: Set<string>
  template: string | null
}

/**
 * Which attribution mechanisms to apply, for the attribution ablation. Each
 * level adds one mechanism to the one before it, so the levels are nested:
 *
 *   owned    a navigation site is attributed to the screen whose routed component's own
 *            file holds it, and to nothing else -- the direct-ownership baseline, which is
 *            what resolving the owning object gives in the Android literature.
 *   nesting  plus component containment: a component reached from a routed component's
 *            template is attributed to that component's screens.
 *   rooted   plus the shell rule, so a component the root renders is attributed to every
 *            screen. Oshima and Kishi (2018) assemble page information from the root
 *            component as well as from the components under it, so this level, and not
 *            `nesting`, is the one that stands for the prior work's reach.
 *   outlet   plus router-outlet descent: a routed component's own template also renders on
 *            every descendant screen, because they render inside its outlet.
 *   full     plus the call graph: a navigation in a class that is not a component is
 *            attributed to the screens of the members that call the member holding it,
 *            transitively, through the declarations the types and provider bindings name;
 *            where no caller is found, to every component that injects the class, and where a
 *            caller the graph cannot see also reaches it, to every component that injects
 *            that caller's class as well.
 *
 * `class` sits beside the chain rather than in it: it is `full` with the per-class join of an
 * earlier version in place of the call graph, kept so the two can be compared.
 *
 * `full` is the default and the path it takes is untouched: the levels are applied by
 * withholding results at the end, never by computing them differently.
 */
export type ScopeLayers = 'owned' | 'nesting' | 'rooted' | 'outlet' | 'full' | 'class'

export interface ScopeResult {
  /** Components that are not route components, with the screens they render on. */
  screensOf: Map<string, Set<string>>
  /** Components rendered in the application shell (scope top). */
  shell: Set<string>
  /**
   * Shell components found only indirectly: an unreferenced, unrouted component whose
   * subtree holds the outlet, or an outlet holder that a route names although the route walk
   * renders it on no screen (a route a wrapper function returns, say). They are most likely
   * mounted by a route the extractor cannot see, so their real scope may be smaller than top.
   * Their edges are capped at may.
   */
  indirectShell: Set<string>
  /** Extra screens on which a route component's own template is rendered (its descendants). */
  descendantsOfRouteComponent: Map<string, Set<string>>
  /** The class behind each key a route or a layout names ({@link routedKey}) and the file it is in; `cls` is undefined when the reader did not follow the name to a class. */
  routed: Map<string, { sf: SourceFile; cls: ClassDeclaration | undefined }>
  components: Map<string, ComponentInfo>
  /**
   * Non-component files (services, facades, stores) that navigate, with the screens their
   * injectors are rendered on — the join over the callers, taken at class granularity. The
   * join over every injector is at least the real scope and may be larger, so edges from it
   * are capped at may.
   */
  serviceScreens: Map<string, Set<string>>
  /** Services injected somewhere in the application shell: their scope is top. */
  serviceShell: Set<string>
  /**
   * Whether this level stands in for the relations the scope model specifies and this adapter does
   * not implement: an effect at the shell, and a navigation inside a guard attributed to the
   * routes that name it. Both are approximations of the dispatch relation and the call graph,
   * so a level below `full` must not carry them, or the lowest level is not the ownership
   * baseline it is reported as. The service join is withheld by clearing its sets instead.
   */
  standIns: boolean
  /** Effect files outside the application directory that the application registers by name (registeredEffectFiles). */
  registeredEffects: Set<string>
  notes: SoundinessNote[]
  /** subtree(r) for every route node id: r and all its descendants. */
  subtreeOf: Map<string, Set<string>>
  /**
   * The screens of `screensOf` on which a component is mounted unconditionally: reached from a
   * route component through templates that place each child outside any control-flow block,
   * structural directive or `<ng-template>`. On its other screens it renders only on some
   * executions, so its navigation sites are conditional there.
   */
  firmScreensOf: Map<string, Set<string>>
  /** The shell components mounted unconditionally from the shell's root. */
  firmShell: Set<string>
  /** Screens of each class member the call graph reaches from a component; empty below `full`. */
  memberScreens: Map<MemberKey, Set<string>>
  /** Members the call graph reaches from the shell. */
  memberTop: Set<MemberKey>
  /** Members a caller the call graph cannot see may also reach, with the files of those callers: their scope is at least `memberScreens` and may be wider. */
  memberUnseen: Map<MemberKey, Set<string>>
  /** The ids of the module-level functions a call in the graph reaches, which run where their callers do. */
  memberCalled: Set<string>
  /** The direct callers of each callee of the call graph. */
  memberCallers: Map<MemberKey, Set<MemberKey>>
  /** How the call graph resolved the calls it followed. */
  memberResolved: { direct: number; bound: number; subclass: number; unresolved: number }
}

/** The route whose subtree is exactly `screens`, if there is one (an anchor), else null. */
export function subtreeAnchor(screens: Set<string>, subtreeOf: Map<string, Set<string>>): string | null {
  if (screens.size < 2) return null
  for (const s of screens) {
    const sub = subtreeOf.get(s)
    if (sub && sub.size === screens.size && [...screens].every((x) => sub.has(x))) return s
  }
  return null
}

/**
 * The components and directives a file declares, each with the selector its decorator gives. A
 * directive is rendered by the templates that carry its attribute, exactly as a component is
 * rendered by the templates that carry its element, so it has a scope the same way. Reading only
 * @Component left every navigating directive unplaceable. The selector is the string literal the
 * metadata object gives (listed form 5, G20), `null` for any other value.
 */
function componentClasses(sf: SourceFile): { cls: ClassDeclaration; selectorText: string | null }[] {
  const out: { cls: ClassDeclaration; selectorText: string | null }[] = []
  for (const cls of sf.getClasses()) {
    const dec = cls.getDecorators().find((d) => ['Component', 'Directive'].some((name) => isPackageExport(d.getCallExpression()?.getExpression() ?? d.getNameNode(), '@angular/core', name)))
    if (!dec) continue
    const arg = metadataObject(dec.getArguments()[0])
    out.push({ cls, selectorText: arg ? literalProp(arg, 'selector') : null })
  }
  return out
}

/** The key of the component `cls` in the maps of this module: its file when it is the only component or directive there, else `file#Class`. */
export function componentKey(cls: ClassDeclaration): string {
  const sf = cls.getSourceFile()
  return componentClasses(sf).length > 1 ? `${sf.getFilePath()}#${cls.getName() ?? ''}` : sf.getFilePath()
}

/** One alternative of a selector: an optional element name and the attribute names it requires. */
export interface SelectorPart {
  tag: string | null
  attrs: string[]
  selector: CssSelector
  /** Whether the selector lacks the value and `:not(...)` constraints that kept a placement at may. */
  exact: boolean
}

/**
 * The supported alternatives of a selector: `app-x`, `[appX]`, `button[appX]`, `[a][b]`.
 * Keep the same grouping and certainty rules for attributes with values and `:not(...)`.
 */
function selectorParts(selectorText: string | null): SelectorPart[] {
  return (selectorText ?? '').split(',').flatMap((alt) => {
    const bare = alt.trim().replace(/:not\([^)]*\)/g, '')
    const m = /^([a-zA-Z][\w-]*)?((?:\[[^\]]+\])*)$/.exec(bare)
    if (!m || (!m[1] && !m[2])) return []
    const attrs = [...(m[2] ?? '').matchAll(/\[([a-zA-Z][\w-]*)/g)].map((a) => a[1] as string)
    try {
      return CssSelector.parse(alt).map((selector) => ({ tag: m[1] ?? null, attrs, selector, exact: bare === alt.trim() && !(m[2] ?? '').includes('=') }))
    } catch {
      return []
    }
  })
}

/** The first actual primary outlet, excluding names the previous reader treated as auxiliary. */
function primaryOutlet(template: string): TmplAstElement | undefined {
  return parsedTemplate(template).elements.find((node): node is TmplAstElement => {
    if (!(node instanceof TmplAstElement) || node.name !== 'router-outlet') return false
    const associated = [...node.attributes, ...node.inputs, ...node.outputs, ...node.references]
    if (associated.some((attr) => /\bname\b/.test(attr.keySpan?.toString() ?? attr.name))) return false
    const values = [...node.attributes.map((attr) => attr.valueSpan), ...node.inputs.map((attr) => attr.valueSpan), ...node.outputs.map((attr) => attr.handlerSpan)]
    return !values.some((span) => span && unquotedName(template, span))
  })
}

/** Whether an unquoted AST value carries a word that kept the outlet auxiliary in the previous reader. */
function unquotedName(template: string, span: ParseSourceSpan): boolean {
  const preceding = template[span.fullStart.offset - 1]
  return preceding !== '"' && preceding !== "'" && /\bname\b/.test(span.toString())
}

/** Whether a readable template contains a primary outlet. */
function holdsPrimaryOutlet(template: string | null | undefined): boolean {
  return template != null && !parsedTemplate(template).unread && primaryOutlet(template) !== undefined
}

/** The offset of a string literal that could have obscured later outlet evidence in the previous reader. */
function outletLiteralBefore(template: string, before = Infinity): number | undefined {
  for (const { ast, kind, source } of parsedTemplate(template).expressions) {
    if (kind !== 'let' || !(ast instanceof ASTWithSource) || !(ast.ast instanceof LiteralPrimitive) || typeof ast.ast.value !== 'string') continue
    const index = source.search(/<router-outlet(?=[\s/>])/)
    const offset = ast.sourceSpan.start + index + 1
    if (index >= 0 && offset < before) return offset
  }
  return undefined
}

/** Every @Component and @Directive in the project, with its element selectors and template text, each under its own key ({@link componentKey}). */
export function collectComponents(sfs: SourceFile[]): Map<string, ComponentInfo> {
  const out = new Map<string, ComponentInfo>()
  for (const sf of sfs) {
    for (const { cls, selectorText } of componentClasses(sf)) {
      const key = componentKey(cls)
      const parts = selectorParts(selectorText)
      const inexactTags = new Set(parts.flatMap((p) => (p.tag && p.attrs.length === 0 && !p.exact ? [p.tag] : [])))
      out.set(key, { sf, file: sf.getFilePath(), key, cls, className: cls.getName() ?? null, selectors: parts.flatMap((p) => (p.tag && p.attrs.length === 0 ? [p.tag] : [])), selectorParts: parts, attributes: parts.filter((p) => p.attrs.length > 0), inexactTags, template: inlineTemplate(sf, cls)?.text ?? null })
    }
  }
  return out
}

/** Files a source file imports, resolved inside the project. */
function importedFiles(sf: SourceFile): Set<string> {
  const out = new Set<string>()
  for (const imp of sf.getImportDeclarations()) {
    const t = imp.getModuleSpecifierSourceFile()
    if (t) out.add(t.getFilePath())
  }
  return out
}

/**
 * Whether the component `a` takes `c` as one it imports: the file `c` is declared in is an ES
 * import of `a`'s, or the decorator's `imports` array names its class by binding (G20), which
 * follows a barrel's re-export to the class, or names an NgModule that exports it. The file test alone never counts a candidate of the
 * parent's own file.
 */
function importsCandidate(a: ComponentInfo, c: ComponentInfo, files: Set<string>): boolean {
  if (files.has(c.file)) return true
  return decoratorList(a.cls, 'imports').some((e) => declarationsOf(e).some((d) => d === c.cls || (Node.isClassDeclaration(d) && moduleExports(d, 0).has(c.cls))))
}

/** The elements of the lists a class's decorator gives under `key` (`imports`, `exports`), each read as shown lists are ({@link readableList}). */
function decoratorList(cls: ClassDeclaration, key: string): Node[] {
  return cls.getDecorators().flatMap((d) => {
    const arg = metadataObject(d.getArguments()[0])
    return (arg ? metadataReadings(arg, key) : []).flatMap((value) => (value && value !== 'unknown' ? readableList(value)?.getElements() ?? [] : []))
  })
}

/** The classes an NgModule exports by binding, through the modules it re-exports (three deep), so a template that imports it can use them. */
function moduleExports(mod: ClassDeclaration, depth: number): Set<Node> {
  const out = new Set<Node>()
  if (depth > 3) return out
  for (const e of decoratorList(mod, 'exports')) {
    for (const d of declarationsOf(e)) {
      out.add(d)
      if (Node.isClassDeclaration(d) && d !== mod) for (const x of moduleExports(d, depth + 1)) out.add(x)
    }
  }
  return out
}

/** Attribute spellings the previous reader recognized, limited to the AST's own attribute keys. */
function listedAttributeNames(node: TmplAstElement | TmplAstTemplate): Set<string> {
  const attrs = [...node.attributes, ...node.inputs, ...node.outputs, ...(node instanceof TmplAstTemplate ? node.templateAttrs : [])]
  const names = new Set<string>()
  for (const attr of attrs) {
    if (!attr.keySpan) continue
    const prefix = attr.sourceSpan.start.file.content.slice(attr.sourceSpan.start.offset, attr.keySpan.start.offset)
    const spelling = prefix.replace(/^\*?[\[(]*/, '') + attr.keySpan.toString()
    const name = /^[a-zA-Z][\w-]*/.exec(spelling)?.[0]
    if (name) names.add(name)
  }
  return names
}

/**
 * Nesting graph: component file -> component files its template instantiates, or its class opens
 * by name (a dialog, a created component), which is never firm. `firm`, when
 * given, receives the sub-graph of the placements at least one of which sits outside every
 * template condition, read at the child's own tag so a directive on it counts. `only`, when
 * given, limits the scan to the template of that one file, which is all a caller asking about
 * one component's children needs. `firmPlacements`, when given, receives each such placement as
 * the list of components it may instantiate: one where the selector names a single component,
 * several where it is ambiguous and the analysis joins over them. A component or directive is
 * placed only in a template whose compilation scope can hold it (a rendering condition), since Angular
 * instantiates nothing else there.
 */
export function nestingGraph(components: Map<string, ComponentInfo>, notes: SoundinessNote[], firm?: Map<string, Set<string>>, only?: string, firmPlacements?: Map<string, string[][]>): Map<string, Set<string>> {
  const matcher = new SelectorMatcher<{ c: ComponentInfo; part: SelectorPart }>()
  for (const c of components.values()) for (const part of c.selectorParts) matcher.addSelectables([part.selector], { c, part })
  const bySelector = new Map<string, ComponentInfo[]>()
  for (const c of components.values()) for (const s of c.selectors) {
    const list = bySelector.get(s) ?? []
    list.push(c)
    bySelector.set(s, list)
  }
  const byAttribute = new Map<string, { c: ComponentInfo; part: SelectorPart }[]>()
  for (const c of components.values()) for (const part of c.attributes) {
    const list = byAttribute.get(part.attrs[0]!) ?? []
    list.push({ c, part })
    byAttribute.set(part.attrs[0]!, list)
  }
  const graph = new Map<string, Set<string>>()
  for (const a of only === undefined ? components.values() : [components.get(only)].filter((c) => c !== undefined)) {
    const kids = new Set<string>()
    const firmKids = new Set<string>()
    const placements: string[][] = []
    graph.set(a.key, kids)
    firm?.set(a.key, firmKids)
    firmPlacements?.set(a.key, placements)
    // A host directive is created with the class that declares it, wherever that class is (directive composition).
    for (const { key, sure } of hostDirectiveKeys(a.cls, components)) {
      if (key === a.key) continue
      kids.add(key)
      if (sure) { firmKids.add(key); placements.push([key]) }
    }
    // A component the class opens by name (`dialog.open(X)`, `createComponent(X)`,
    // `new ComponentPortal(X)`) is rendered on its screens too, though only when that code runs.
    for (const call of a.cls.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const e = call.getExpression()
      if (!Node.isPropertyAccessExpression(e) || !['open', 'createComponent'].includes(e.getName())) continue
      for (const k of componentKeysNamed(call.getArguments()[0], components)) if (k !== a.key) kids.add(k)
    }
    for (const nw of a.cls.getDescendantsOfKind(SyntaxKind.NewExpression))
      if (nw.getExpression().getText() === 'ComponentPortal') for (const k of componentKeysNamed(nw.getArguments()[0], components)) if (k !== a.key) kids.add(k)
    if (!a.template) continue
    const template = a.template
    const parsed = parsedTemplate(template)
    const tags = new Map<string, Set<ComponentInfo>>()
    const firmTags = new Set<string>()
    const attributeHits = new Map<string, { matched: Set<ComponentInfo>; firm: Set<ComponentInfo>; listed: Set<ComponentInfo> }>()
    const scopes = new Map<ComponentInfo, Scope>()
    /** The owner's compilation-scope answer for a selector candidate. */
    const scopeOf = (c: ComponentInfo): Scope => {
      const scope = scopes.get(c) ?? templateScope(a.cls, c.cls)
      scopes.set(c, scope)
      return scope
    }
    /** The candidates anchored to the same first attribute. */
    const hitFor = (attr: string) => {
      const hit = attributeHits.get(attr) ?? { matched: new Set<ComponentInfo>(), firm: new Set<ComponentInfo>(), listed: new Set<ComponentInfo>() }
      attributeHits.set(attr, hit)
      return hit
    }
    for (const node of parsed.elements) {
      const css = createCssSelectorFromNode(node)
      const tag = node instanceof TmplAstElement ? css.element : node.tagName
      const names = listedAttributeNames(node)
      const offset = node.startSourceSpan.start.offset + 1
      const listedTag = tag !== null && template.startsWith(tag, offset) && !/[\w-]/.test(template[offset + tag.length] ?? '')
      if (listedTag) for (const name of names) {
        for (const { c, part } of byAttribute.get(name) ?? []) {
          if ((part.tag === null || part.tag === tag) && part.attrs.every((attr) => names.has(attr)) && scopeOf(c) !== 'no') hitFor(name).listed.add(c)
        }
      }
      matcher.match(css, (_, { c, part }) => {
        const scope = scopeOf(c)
        if (scope === 'no') return
        const elementFirm = !parsed.unread && listedTag && templateCondition(template, offset, a.cls.getProject(), a.cls) === null
        if (part.attrs.length === 0 && part.tag) {
          const matched = tags.get(part.tag) ?? new Set<ComponentInfo>()
          matched.add(c)
          tags.set(part.tag, matched)
          if (elementFirm && part.tag === tag) firmTags.add(part.tag)
        } else if (part.attrs.length > 0) {
          const hit = hitFor(part.attrs[0]!)
          hit.matched.add(c)
          if (elementFirm && part.exact && scope === 'yes' && (part.tag === null || part.tag === tag) && part.attrs.every((attr) => names.has(attr))) hit.firm.add(c)
        }
      })
    }
    let imports: Set<string> | null = null
    for (const [tag, matched] of tags) {
      const cands = [...new Set(bySelector.get(tag))].filter((c) => scopeOf(c) !== 'no')
      if (cands.length === 0) continue
      let chosen = cands
      if (cands.length > 1) {
        imports ??= importedFiles(a.sf)
        const narrowed = cands.filter((c) => importsCandidate(a, c, imports!))
        if (narrowed.length > 0) chosen = narrowed
        else notes.push({ kind: 'ambiguous-selector', file: a.file, detail: `<${tag}> matches ${cands.length} components and none is imported directly; joined over all` })
      }
      // One component at most matches an element, so a join over several renders each only on some runs (A2).
      const firm = firmTags.has(tag) && chosen.length === 1 && scopeOf(chosen[0]!) === 'yes' && !chosen[0]!.inexactTags?.has(tag)
      for (const c of chosen) if (matched.has(c) && c.key !== a.key) {
        kids.add(c.key)
        if (firm) { firmKids.add(c.key); placements.push([c.key]) }
      }
    }
    for (const [attr, hit] of attributeHits) {
      const cands = [...hit.matched]
      const listed = [...hit.listed]
      if (cands.length === 0) continue
      let chosen = cands
      let firmListed = listed
      if (listed.length > 1 || cands.length > 1) {
        imports ??= importedFiles(a.sf)
        const narrowed = cands.filter((c) => importsCandidate(a, c, imports!))
        if (narrowed.length > 0) chosen = narrowed
        else if (cands.length > 1) notes.push({ kind: 'ambiguous-selector', file: a.file, detail: `attribute ${attr} matches ${cands.length} directives and none is imported directly; joined over all` })
        if (listed.length > 1) firmListed = listed.filter((c) => importsCandidate(a, c, imports!))
      }
      for (const c of chosen) if (c.key !== a.key) kids.add(c.key)
      const firmChosen = chosen.filter((c) => firmListed.includes(c) && hit.firm.has(c) && c.key !== a.key)
      for (const c of firmChosen) firmKids.add(c.key)
      // A narrowed group must not make outlet descent firm by dropping an alternative.
      if (firmChosen.length > 0 && firmListed.every((c) => c.key === a.key || firmChosen.includes(c))) placements.push(firmChosen.map((c) => c.key))
    }
  }
  return graph
}

/**
 * The keys of the host directives `cls` declares or inherits: those of its own decorator and of
 * every base class up the chain (bounded), since Angular merges a base class's host directives
 * into the derived class's. A key is `sure` when any class of the chain lists it surely.
 */
function hostDirectiveKeys(cls: ClassDeclaration, components: Map<string, ComponentInfo>): { key: string; sure: boolean }[] {
  const merged = new Map<string, boolean>()
  let c: ClassDeclaration | undefined = cls
  for (let depth = 0; c && depth < 8; depth++, c = c.getBaseClass()) {
    for (const { key, sure } of ownHostDirectiveKeys(c, components)) merged.set(key, (merged.get(key) ?? false) || sure)
  }
  return [...merged].map(([key, sure]) => ({ key, sure }))
}

/** Whether the identifier `n` names exactly one class, or one a library declares, which does not resolve. */
function namesOneClass(n: Node | undefined): boolean {
  if (!n || !Node.isIdentifier(n)) return false
  const decls = declarationsOf(n)
  return decls.length === 1 && (Node.isClassDeclaration(decls[0]!) || Node.isImportSpecifier(decls[0]!))
}

/** Whether the element `x` of a `hostDirectives` list is shown (listed form 4, G20): an identifier naming one class, or a plain object `{ directive: Name }` with no other member. */
function isShownHostDirective(x: Node): boolean {
  if (namesOneClass(x)) return true
  // `{ directive: X, inputs: [...] }` is not listed: an exposed input Angular cannot find throws when the host is created.
  const entry = Node.isObjectLiteralExpression(x) && plainObject(x) && x.getProperties().length === 1 ? propNamed(x, 'directive') : undefined
  return entry !== undefined && Node.isPropertyAssignment(entry) && namesOneClass(entry.getInitializer())
}

/**
 * The keys of the host directives `cls` declares in its own decorator (a class, `{ directive: X }`,
 * or a constant naming such an object, through `const` arrays and `forwardRef`), each `sure` when
 * nothing is left unread: metadata that is not plain (its `unknown` reading), a list that is not
 * shown ({@link readableList}) or an element that is not ({@link isShownHostDirective}) is still
 * read, so its edges stay, but none of its keys is sure.
 */
function ownHostDirectiveKeys(cls: ClassDeclaration, components: Map<string, ComponentInfo>): { key: string; sure: boolean }[] {
  const arg = metadataObject((angularDecorator(cls, 'Component') ?? angularDecorator(cls, 'Directive'))?.getArguments()[0])
  if (!arg) return []
  let open = false
  /** The keys one value of `hostDirectives` lists, marking `open` when it leaves anything unread. */
  const listed = (list: Node | 'unknown' | undefined, depth: number): string[] => {
    if (list === undefined) return []
    const read = list === 'unknown' || depth > 4 ? undefined : arrayLiteralOf(list)
    const arr = read && Node.isArrayLiteralExpression(read) ? read : undefined
    if (list === 'unknown' || !arr || !readableList(list)) open = true
    if (!arr) return []
    return arr.getElements().flatMap((x) => {
      if (Node.isSpreadElement(x)) return listed(x.getExpression(), depth + 1)
      if (!isShownHostDirective(x)) open = true
      const named = componentKeysNamed(unwrapForwardRef(x), components)
      if (named.length > 0) return named
      const entry = metadataObject(x) ?? objectLiteralOf(x)
      if (!entry) return []
      return metadataReadings(entry, 'directive').flatMap((d) => (d === undefined || d === 'unknown' ? [] : componentKeysNamed(unwrapForwardRef(d), components)))
    })
  }
  const keys = metadataReadings(arg, 'hostDirectives').flatMap((l) => listed(l, 0))
  return [...new Set(keys)].map((key) => ({ key, sure: !open }))
}

/** The keys of the components a class name denotes, followed through imports. */
function componentKeysNamed(n: Node | undefined, components: Map<string, ComponentInfo>): string[] {
  return declarationsOf(n).filter(Node.isClassDeclaration).map(componentKey).filter((k) => components.has(k))
}

/** The names by which Angular bootstraps an application: a root component, or a module whose `bootstrap` list names the roots. */
const BOOTSTRAP_NAMES = new Set(['bootstrapApplication', 'bootstrapModule', 'bootstrapModuleFactory'])

/**
 * What the first argument of a bootstrap call names: a `component`, an NgModule (`module`),
 * something that is neither (`other`: nothing, `null`, a literal, a class that is no component or
 * module of the program), or `unread` where the reader cannot follow it to a class (a call, a
 * conditional, a parameter, a class a library declares).
 */
function bootstrapArgument(arg: Node | undefined): 'component' | 'module' | 'other' | 'unread' {
  let e = arg
  while (e && (Node.isParenthesizedExpression(e) || Node.isAsExpression(e) || Node.isNonNullExpression(e) || Node.isSatisfiesExpression(e))) e = e.getExpression()
  if (!e || Node.isNullLiteral(e) || Node.isLiteralExpression(e) || Node.isObjectLiteralExpression(e) || Node.isArrayLiteralExpression(e)) return 'other'
  const cls = Node.isIdentifier(e) || Node.isPropertyAccessExpression(e) ? classDeclarationOf(declarationsOf(e)) : undefined
  if (!cls || cls.getSourceFile().isDeclarationFile()) return 'unread'
  return hasAngularDecorator(cls, 'Component') ? 'component' : angularDecorator(cls, 'NgModule') ? 'module' : 'other'
}

/**
 * The keys of the components an application bootstraps: the first argument of a bootstrap call
 * and the classes listed under the `bootstrap` of an `@NgModule` decorator; a `bootstrap` property
 * of any other object bootstraps nothing. Empty when none is found, as for a library or a fixture
 * without an entry point. Each call and each module is a site, wherever it is in the project. When
 * sites name different classes (a bootstrap under a condition, one in a function nothing calls, a
 * module nothing bootstraps beside the one that is, another entry of the workspace), the reader
 * cannot tell which root is mounted, so `ambiguous` is set.
 *
 * A bootstrap call is read by its argument, not by what it is called on: a call whose callee ends
 * in one of {@link BOOTSTRAP_NAMES}, written directly or under an import alias, is a site when its
 * first argument is a component (`bootstrapApplication`) or an NgModule (the module forms, whose
 * root is the module's `bootstrap` list), and no site when the argument is something else. `unread`
 * says a root exists and is not read, which is not the same as no root found: an argument the
 * reader cannot follow to a class, a `bootstrap` list it cannot read (`bootstrap: pick()`), an
 * NgModule's `ngDoBootstrap`, and any reference to one of those names that is not such a call (a
 * member value or shorthand, a destructuring, an export, `.call`, a value passed on), since
 * whatever receives the function may bootstrap a root the reader does not see.
 */
function bootstrapRoots(appFiles: SourceFile[]): { roots: Set<string>; ambiguous: boolean; unread: boolean } {
  const sites: string[][] = []
  let unread = false
  // A site whose root the reader cannot follow to a class (a conditional, a call) is an unread root, not an absent one.
  const site = (ns: Node[]): void => {
    const classes = ns.map((n) => classDeclarationOf(declarationsOf(n)))
    if (classes.some((c) => !c)) unread = true
    const keys = [...new Set(classes.flatMap((c) => (c ? [componentKey(c)] : [])))].sort()
    if (keys.length > 0) sites.push(keys)
  }
  for (const sf of appFiles) {
    if (sf.getFullText().includes('bootstrap')) {
      const aliases = new Map<string, string>([...BOOTSTRAP_NAMES].map((n) => [n, n]))
      for (const imp of sf.getImportDeclarations()) for (const named of imp.getNamedImports()) if (BOOTSTRAP_NAMES.has(named.getName()) && named.getAliasNode()) aliases.set(named.getAliasNode()!.getText(), named.getName())
      for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const name = aliases.get(id.getText())
        const parent = id.getParent()
        if (name === undefined || declaresName(id)) continue
        const callee = Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id ? parent : id
        const call = callee.getParent()
        if (!Node.isCallExpression(call) || call.getExpression() !== callee) { unread = true; continue }
        const kind = bootstrapArgument(call.getArguments()[0])
        if (kind === 'unread') unread = true
        else if (kind === 'component' && name === 'bootstrapApplication') site(call.getArguments().slice(0, 1))
      }
    }
    for (const cls of sf.getClasses()) {
      const dec = angularDecorator(cls, 'NgModule')
      // A module that bootstraps in ngDoBootstrap mounts a root the reader does not follow.
      if (dec && cls.getMethod('ngDoBootstrap')) unread = true
      const meta = metadataObject(dec?.getArguments()[0])
      const prop = meta ? propNamed(meta, 'bootstrap') : undefined
      if (!prop) continue
      const list = Node.isPropertyAssignment(prop) ? arrayLiteralOf(prop.getInitializer()) : undefined
      if (list && Node.isArrayLiteralExpression(list)) site(list.getElements())
      else unread = true
    }
  }
  return { roots: new Set(sites.flat()), ambiguous: new Set(sites.map((ks) => ks.join('|'))).size > 1, unread }
}

/** Whether the identifier `id` is the name a declaration gives (an import, a function, a method, a member written with its value, a signature, a parameter, a plain variable), and so no reference to what bears the name elsewhere; a shorthand member and a destructured binding take the value, and are references. */
function declaresName(id: Node): boolean {
  const parent = id.getParent()
  if (!parent) return false
  if (Node.isImportSpecifier(parent)) return true
  const named = parent as Node & { getNameNode?: () => Node | undefined }
  const declares = Node.isFunctionDeclaration(parent) || Node.isMethodDeclaration(parent) || Node.isPropertyAssignment(parent) || Node.isPropertyDeclaration(parent) || Node.isMethodSignature(parent) || Node.isPropertySignature(parent) || Node.isParameterDeclaration(parent) || Node.isVariableDeclaration(parent)
  return declares && named.getNameNode?.() === id
}

function reach(graph: Map<string, Set<string>>, start: string): Set<string> {
  const seen = new Set([start])
  const stack = [start]
  while (stack.length) {
    const cur = stack.pop()!
    for (const nx of graph.get(cur) ?? []) if (!seen.has(nx)) { seen.add(nx); stack.push(nx) }
  }
  return seen
}

/**
 * Whether a file registers an NgRx effect, which the store keeps for the life of the application.
 * Read from the syntax tree, not the text: a `createEffect(` inside a comment is not an effect.
 */
export function isEffectFile(sf: SourceFile): boolean {
  return sf.getFullText().includes('createEffect') && sf.getDescendantsOfKind(SyntaxKind.CallExpression).some((c) => /(^|\.)createEffect$/.test(c.getExpression().getText()))
}

/**
 * The files outside `projectDir` whose effect classes a file inside it registers by name, through
 * `provideEffects(...)` or `EffectsModule.forRoot(...)`/`forFeature(...)`. The store keeps an effect the
 * application registers for the application's lifetime, as it keeps the application's own, so such a file
 * sits at the shell too. Only a class name, or an array literal of class names (written in place or a
 * constant), is read; a registration in any other form, or made only outside `projectDir`, places nothing.
 */
export function registeredEffectFiles(sfs: SourceFile[], projectDir: string | undefined): Set<string> {
  const out = new Set<string>()
  if (!projectDir) return out
  for (const sf of sfs) {
    if (!isInsideDir(sf.getFilePath(), projectDir) || !/provideEffects|EffectsModule/.test(sf.getFullText())) continue
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (!/^(provideEffects|EffectsModule\.for(Root|Feature))$/.test(call.getExpression().getText())) continue
      const names = call.getArguments().flatMap((a) => {
        const list = arrayLiteralOf(a)
        return list && Node.isArrayLiteralExpression(list) ? list.getElements() : [a]
      })
      for (const d of names.flatMap((n) => declarationsOf(n))) {
        const f = d.getSourceFile().getFilePath()
        if (Node.isClassDeclaration(d) && !isInsideDir(f, projectDir)) out.add(f)
      }
    }
  }
  return out
}

/**
 * The files the application loads: those under `projectDir` and every file they import, re-export
 * from or `import()` in turn. A workspace alias brings a sibling application's directory into the
 * project, but a file of it that nothing here imports is never loaded, so what it provides runs nowhere.
 */
function loadedFiles(sfs: SourceFile[], projectDir: string): Set<string> {
  const byPath = new Map(sfs.map((sf) => [sf.getFilePath(), sf]))
  const seen = new Set(sfs.filter((sf) => isInsideDir(sf.getFilePath(), projectDir)).map((sf) => sf.getFilePath()))
  const stack = [...seen]
  while (stack.length) {
    for (const lit of byPath.get(stack.pop()!)?.getImportStringLiterals() ?? []) {
      for (const d of lit.getSymbol()?.getDeclarations() ?? []) {
        if (!Node.isSourceFile(d) || seen.has(d.getFilePath()) || !byPath.has(d.getFilePath())) continue
        seen.add(d.getFilePath())
        stack.push(d.getFilePath())
      }
    }
  }
  return seen
}

/** The files of `sfs` that are part of the application: test hosts and stories declare components too, and are not. */
export function appSourceFiles(sfs: SourceFile[]): SourceFile[] {
  return sfs.filter((sf) => !/\.(spec|test|stories|cy|e2e)\.ts$/.test(sf.getFilePath()) && !/\/(testing|__tests__|e2e)\//.test(sf.getFilePath()))
}

/**
 * Whether a component on a screen's chain of routes renders there only on some executions: a
 * component above it on that chain (a route component, a layout, or the component a wrapper's
 * route names, `withShell(...)`'s shell) renders its primary outlet only under a template
 * condition, so what that outlet renders is absent whenever the condition fails, however the
 * component's own template reads. The chain is read off the screen's levels, so a component is
 * judged by the outlets above its own place and not by those of the routes it wraps.
 *
 * A component renders its outlet firmly when its own template holds it outside every condition,
 * or, where its own template holds none, when it places outside every condition a component that
 * renders one firmly (`<gf-page-tabs>` holding the outlet), through the nesting graph of `sfs`. A
 * component in which no primary outlet is found at all renders nothing below it the reader can
 * see, so what is below is taken as hidden, the safe side; so is what is below a level whose
 * route names a component the reader cannot resolve, and a component the chain does not hold.
 */
export function outletHiddenAbove(routes: RouteInfo[], sfs: SourceFile[], projectDir?: string): (route: RouteInfo, key: string) => boolean {
  const why = outletHiddenReason(routes, sfs, projectDir)
  return (route, key) => why(route, key) !== null
}

/**
 * The reason `outletHiddenAbove` holds a component hidden, or null when it is not: 'outlet under a
 * template condition' when the first outlet above that is not firm is found, in its own template,
 * under a condition (the application's own), 'no outlet or component found' when it is not firm
 * because no outlet or no resolvable component was found (a limit of the reader). Read by the
 * may-reason measurement flag; `outletHiddenAbove` is this reason being non-null.
 */
export function outletHiddenReason(routes: RouteInfo[], sfs: SourceFile[], projectDir?: string): (route: RouteInfo, key: string) => string | null {
  const routeOf = new Map<Node, RouteInfo>(routes.map((r) => [r.routeObj, r]))
  let components: Map<string, ComponentInfo> | undefined
  const firm = new Map<string, boolean>()
  // Component keys whose own template holds the outlet, but under a template condition.
  const underCondition = new Set<string>()
  /** Whether the component `key` renders a primary outlet on every execution, in its own template or through a component it places. */
  const firmOutlet = (key: string): boolean => {
    const known = firm.get(key)
    if (known !== undefined) return known
    // A component that places itself renders no outlet through that placement.
    firm.set(key, false)
    components ??= collectComponents(sfs)
    const c = components.get(key)
    // A template that is not a shown form may be replaced under JIT, so it shows no outlet firmly.
    if (!c || !plainComponent(c.cls)) return false
    // An `imports` value that is not a shown list (`DEPS.outlet`, a call) may not hold RouterOutlet, so the outlet is not firm.
    const meta = metadataObject(angularDecorator(c.cls, 'Component')?.getArguments()[0])
    const imports = meta ? propNamed(meta, 'imports') : undefined
    const importsValue = imports && Node.isPropertyAssignment(imports) ? imports.getInitializer() : undefined
    if (imports && (!importsValue || !readableList(importsValue))) return false
    const tpl = inlineTemplate(c.sf, c.cls)
    if (tpl && parsedTemplate(tpl.text).unread) return false
    const outlet = tpl && primaryOutlet(tpl.text)
    const prior = tpl ? outletLiteralBefore(tpl.text, outlet?.startSourceSpan.start.offset) : undefined
    if (tpl && prior !== undefined && templateCondition(tpl.text, prior, c.cls.getProject(), c.cls) !== null) {
      underCondition.add(key)
      return false
    }
    if (tpl && outlet) {
      const held = templateCondition(tpl.text, outlet.startSourceSpan.start.offset + 1, c.cls.getProject(), c.cls) !== null
      if (held) underCondition.add(key)
      firm.set(key, !held)
      return !held
    }
    // Only a component that holds no outlet of its own has its template scanned for the ones it
    // places. One firm placement is enough, but only if every component it may instantiate renders
    // an outlet firmly: an ambiguous selector the analysis joins over may instantiate any of them.
    // A component that places nothing firmly renders no outlet through a placement at all.
    const placements = new Map<string, string[][]>()
    nestingGraph(components, [], undefined, key, placements)
    const found = (placements.get(key) ?? []).some((cands) => cands.length > 0 && cands.every((kid) => firmOutlet(kid)))
    firm.set(key, found)
    return found
  }
  /**
   * The component a level renders, as its key ({@link routedKey}: its layout, its minted route's
   * component, or the one a wrapper's route names): the class the route names, which is no
   * component's key when it is not a component or not read; undefined when its route names none,
   * and null when it names one whose file the reader cannot resolve.
   */
  const holderOf = (l: RouteLevel): string[] | null | undefined => {
    const minted = routeOf.get(l.obj)
    if (!l.layout && minted?.componentFile) return [routeComponentKey(minted)]
    const route = Node.isCallExpression(l.obj) ? callMount(l.obj)?.route : Node.isObjectLiteralExpression(l.obj) ? l.obj : undefined
    if (l.layout) return [layoutKey(l)]
    if (!route || (propNamed(route, 'component') === undefined && propNamed(route, 'loadComponent') === undefined)) return undefined
    const named = routedClass(route.getSourceFile(), route)
    return named.file ? [routedKey(named.file, named.cls)] : null
  }
  let rootWhy: string | null | undefined
  /**
   * Why the bootstrapped root does not render the primary outlet on every execution, or null when
   * it does or no root is known. One site's roots are mounted together, so one firm outlet among
   * them is enough; rival sites leave the mounted root unknown, so every one must hold it firmly.
   */
  const rootHidden = (): string | null => {
    if (rootWhy !== undefined) return rootWhy
    const { roots, ambiguous, unread } = bootstrapRoots(sfs)
    if (unread) return (rootWhy = 'no outlet or component found')
    const firmRoots = [...roots].filter(firmOutlet)
    if (roots.size === 0 || (ambiguous ? firmRoots.length === roots.size : firmRoots.length > 0)) return (rootWhy = null)
    return (rootWhy = [...roots].some((k) => underCondition.has(k)) ? 'outlet under a template condition' : 'no outlet or component found')
  }
  const chains = new Map<RouteInfo, (string[] | null | undefined)[]>()
  return (route, key) => {
    const above = rootHidden()
    if (above !== null) return above
    const chain = chains.get(route) ?? route.levels.map(holderOf)
    chains.set(route, chain)
    // The level is found by the component alone: another component of the same file is not that level's. A class at two levels renders deepest as the route's own.
    const at = chain.findLastIndex((c) => c?.includes(key))
    if (at < 0) return 'no outlet or component found'
    // A later route at this address renders its own components from the level where the two part, when a canMatch there or below refuses this one.
    if (route.refusableFrom !== undefined && at >= route.refusableFrom) return 'canMatch rejects'
    for (const c of chain.slice(0, at)) {
      if (c === null) return 'no outlet or component found'
      if (c !== undefined && !c.every(firmOutlet)) return c.some((k) => underCondition.has(k)) ? 'outlet under a template condition' : 'no outlet or component found'
    }
    return null
  }
}

/**
 * The key of the class a route or a layout names, declared in `file`: its component key
 * ({@link componentKey}) when it is a component or a directive, else `file#Class`, and `file#?`
 * when the reader did not follow the name to a class. The last two are the key of no component, so
 * no other class of the file is ever taken for the routed one.
 */
export function routedKey(file: SourceFile, cls: ClassDeclaration | undefined): string {
  if (!cls) return `${file.getFilePath()}#?`
  return componentClasses(cls.getSourceFile()).some((c) => c.cls === cls) ? componentKey(cls) : `${cls.getSourceFile().getFilePath()}#${cls.getName() ?? ''}`
}

/** The key of the class a route names as its component ({@link routedKey}). */
export function routeComponentKey(r: RouteInfo): string {
  return routedKey(r.componentFile!, r.componentClass)
}

/** The key of the class a layout level's route names ({@link routedKey}). */
export function layoutKey(l: RouteLevel): string {
  return routedKey(l.layout!, l.layoutClass)
}

/**
 * Compute scopes for every non-route component and descendant screens for route components.
 * `sfs` is every file the project holds, including a shared library a tsconfig alias brings in:
 * a library component the application renders is attributed to the screens that render it. When
 * `projectDir` is given, a component outside it is never ELECTED the application's shell (or an
 * indirect shell) -- an alias can also reach a sibling application whose root component holds a
 * `<router-outlet>`, and taking that for this application's shell attributed its navigations to
 * every screen at confidence 1. Being reached from this application's own shell is unaffected.
 * The shell is the path from a bootstrapped root the reader reads to the primary outlet (SCOPE-5),
 * and it is firm only where that root places it firmly, whatever routes name it. An outlet holder
 * no such root renders is mounted by something the reader cannot see (a route it cannot read, a
 * root it does not find), so it is an indirect shell and its sites earn no must. A route whose address an
 * earlier route holds is no such route: its component renders on the screens it declares (the
 * route's `layouts`). The call graph reads the files the application loads, which `projectDir`
 * fixes when it is given. A component nested in a route component or layout is mounted firmly
 * only on the screens where no outlet above that one is conditional (`hiddenAbove`, which a caller
 * that already built it from `outletHiddenAbove` hands in rather than have it built again).
 */
export function attributeScopes(sfs: SourceFile[], routes: RouteInfo[], projectDir?: string, layers: ScopeLayers = 'full', hiddenAbove = outletHiddenAbove(routes, appSourceFiles(sfs), projectDir)): ScopeResult {
  const notes: SoundinessNote[] = []
  /** Whether `file` may be elected this application's shell: any file when `projectDir` is unset, otherwise only one inside it. */
  const mayBeShell = (file: string): boolean => !projectDir || isInsideDir(file, projectDir)
  const appFiles = appSourceFiles(sfs)
  const components = collectComponents(appFiles)
  const firmNesting = new Map<string, Set<string>>()
  const nesting = nestingGraph(components, notes, firmNesting)

  // Route tree: children per node id, and the screens each route component renders on.
  const children = new Map<string, string[]>()
  for (const r of routes) if (r.parentNodeId) {
    const l = children.get(r.parentNodeId) ?? []
    l.push(r.nodeId)
    children.set(r.parentNodeId, l)
  }
  const subtree = (id: string): Set<string> => {
    const out = new Set<string>([id])
    const stack = [id]
    while (stack.length) for (const c of children.get(stack.pop()!) ?? []) if (!out.has(c)) { out.add(c); stack.push(c) }
    return out
  }
  // Component key -> the screens it renders on, descendants included.
  const routeComponentScreens = new Map<string, Set<string>>()
  const ownScreens = new Map<string, Set<string>>()
  const routed = new Map<string, { sf: SourceFile; cls: ClassDeclaration | undefined }>()
  for (const r of routes) {
    if (!r.componentFile) continue
    const f = routeComponentKey(r)
    routed.set(f, { sf: r.componentFile, cls: r.componentClass })
    const all = routeComponentScreens.get(f) ?? new Set<string>()
    for (const s of subtree(r.nodeId)) all.add(s)
    routeComponentScreens.set(f, all)
    const own = ownScreens.get(f) ?? new Set<string>()
    own.add(r.nodeId)
    ownScreens.set(f, own)
  }
  // A layout level renders the class its route names, and no other class of its file.
  for (const r of routes) for (const l of r.layouts) {
    const f = layoutKey(l)
    routed.set(f, { sf: l.layout!, cls: l.layoutClass })
    routeComponentScreens.set(f, new Set([...(routeComponentScreens.get(f) ?? []), r.nodeId]))
  }
  const descendantsOfRouteComponent = new Map<string, Set<string>>()
  for (const [f, all] of routeComponentScreens) {
    const extra = new Set([...all].filter((s) => !ownScreens.get(f)?.has(s)))
    if (extra.size) descendantsOfRouteComponent.set(f, extra)
  }

  // Screens on which each component is rendered, by reachability from route components.
  // Outlet descent is already folded into routeComponentScreens, so a level that excludes
  // descent must descend from the route components' OWN screens instead; taking it out of
  // the returned map afterwards would leave it in every nested component's scope.
  const descentBase = layers === 'outlet' || layers === 'full' || layers === 'class' ? routeComponentScreens : ownScreens
  // A component nested in a route component or layout is mounted firmly only where that one is.
  const routeById = new Map(routes.map((r) => [r.nodeId, r]))
  const firmBase = new Map([...descentBase].map(([f, ss]) => [f, new Set([...ss].filter((s) => !hiddenAbove(routeById.get(s)!, f)))]))
  const screensOf = new Map<string, Set<string>>()
  const firmScreensOf = new Map<string, Set<string>>()
  for (const [graph, into, base] of [[nesting, screensOf, descentBase], [firmNesting, firmScreensOf, firmBase]] as const) {
    for (const [f, screens] of base) {
      for (const c of reach(graph, f)) {
        if (c === f || routeComponentScreens.has(c)) continue
        const set = into.get(c) ?? new Set<string>()
        for (const s of screens) set.add(s)
        into.set(c, set)
      }
    }
  }

  // Shell: non-routed components that hold a <router-outlet> and are not rendered
  // inside any routed component; everything they reach (except routed components) is top.
  const shell = new Set<string>()
  const firmShell = new Set<string>()
  /** Whether the component's template is a text that compiles; a template that is not a literal or a readable file does not count. */
  const templateReadable = (key: string): boolean => {
    const c = components.get(key)
    if (!c || !hasAngularDecorator(c.cls, 'Component')) return true
    return c.template != null && !parsedTemplate(c.template).unread
  }
  // A route component the root also places renders on every screen, so it is shell too.
  const routedOnly = (key: string): boolean => routeComponentScreens.has(key) && !fromRoot.has(key)
  const addFirmShell = (key: string): void => {
    if (!templateReadable(key)) return
    for (const x of reach(firmNesting, key)) {
      if (!routedOnly(x) && templateReadable(x)) firmShell.add(x)
    }
  }
  // An outlet holder no read bootstrapped root renders is mounted by something the reader cannot see.
  const lostShell = new Set<string>()
  // When the bootstrapped root renders an outlet holder, the shell is found from it, and an
  // outlet holder it never renders, which no route mounts either, is dead code, not a shell.
  const fromRoot = new Set<string>()
  const firmFromRoot = new Set<string>()
  const { roots, ambiguous, unread } = bootstrapRoots(appFiles)
  for (const r of roots) for (const x of reach(nesting, r)) fromRoot.add(x)
  // Rival roots, or a root the reader cannot follow, leave the mounted one unknown, so none places anything firmly.
  if (!ambiguous && !unread) for (const r of roots) if (templateReadable(r)) for (const x of reach(firmNesting, r)) firmFromRoot.add(x)
  const rootHoldsOutlet = [...fromRoot].some((f) => holdsPrimaryOutlet(components.get(f)?.template))
  const rootMayHaveObscuredOutlet = [...fromRoot].some((f) => outletLiteralBefore(components.get(f)?.template ?? '') !== undefined)
  for (const c of components.values()) {
    if (!mayBeShell(c.file) || routedOnly(c.key) || screensOf.has(c.key)) continue
    if (!holdsPrimaryOutlet(c.template)) continue
    if ((rootHoldsOutlet || rootMayHaveObscuredOutlet) && !fromRoot.has(c.key)) continue
    if (!fromRoot.has(c.key)) {
      for (const x of reach(nesting, c.key)) if (!routeComponentScreens.has(x)) lostShell.add(x)
      continue
    }
    for (const x of reach(nesting, c.key)) if (!routedOnly(x)) shell.add(x)
    if (!firmFromRoot.has(c.key)) continue
    addFirmShell(c.key)
  }
  // The bootstrapped root that renders an outlet holder is on the path from the root to the
  // outlet, so it is shell too, with everything it reaches (SCOPE-5).
  for (const r of roots) {
    if (!mayBeShell(components.get(r)?.file ?? r) || routeComponentScreens.has(r) || ![...reach(nesting, r)].some((x) => shell.has(x))) continue
    for (const x of reach(nesting, r)) if (!routedOnly(x)) shell.add(x)
    if (firmFromRoot.has(r)) addFirmShell(r)
  }
  for (const x of shell) lostShell.delete(x)
  // Indirect shells: components nobody references and no route renders, whose subtree
  // contains a component with the primary outlet.
  const referenced = new Set<string>()
  for (const kids of nesting.values()) for (const k of kids) referenced.add(k)
  const hasOutlet = (f: string): boolean => holdsPrimaryOutlet(components.get(f)?.template)
  const indirectShell = new Set<string>()
  for (const c of components.values()) {
    if (!mayBeShell(c.file) || referenced.has(c.key) || routeComponentScreens.has(c.key) || screensOf.has(c.key) || shell.has(c.key)) continue
    const r = reach(nesting, c.key)
    if (![...r].some((x) => x !== c.key && hasOutlet(x))) continue
    for (const x of r) if (!routeComponentScreens.has(x) && !shell.has(x)) indirectShell.add(x)
  }
  for (const x of lostShell) indirectShell.add(x)
  // A shell is top, which absorbs any screen set (join).
  for (const x of [...shell, ...indirectShell]) screensOf.delete(x)

  const subtreeOf = new Map<string, Set<string>>()
  for (const r of routes) subtreeOf.set(r.nodeId, subtree(r.nodeId))

  // Services: a class a component injects navigates on that component's behalf, so its scope
  // is the join over everything that injects it. Injection is read off constructor parameter
  // types and `inject(X)` calls, which is how an Angular component names its dependencies.
  const componentFiles = new Set([...components.values()].map((c) => c.file))
  const serviceFiles = new Set<string>(appFiles.map((sf) => sf.getFilePath()))
  const serviceScreens = new Map<string, Set<string>>()
  const serviceShell = new Set<string>()
  for (const c of components.values()) {
    const callerScreens = shell.has(c.key) || indirectShell.has(c.key) ? null : (routeComponentScreens.get(c.key) ?? screensOf.get(c.key))
    if (callerScreens === undefined) continue
    for (const file of injectedClassFiles(c.key === c.file ? c.sf : c.cls)) {
      if (!serviceFiles.has(file)) continue
      if (callerScreens === null) { serviceShell.add(file); continue }
      const set = serviceScreens.get(file) ?? new Set<string>()
      for (const s of callerScreens) set.add(s)
      serviceScreens.set(file, set)
    }
  }
  // A service injected by the shell is top, which absorbs any screen set (join).
  for (const f of serviceShell) serviceScreens.delete(f)

  // The call graph: every member of a component runs on the component's screens, and a member
  // runs wherever a member that calls it does. An indirect shell is seeded at top, which holds
  // whatever screens it really renders on. An effect is registered for the life of the
  // application, so it is seeded at top.
  const seeds = new Map<string, Set<string> | null>()
  for (const c of components.values()) {
    const s = shell.has(c.key) || indirectShell.has(c.key) ? null : (routeComponentScreens.get(c.key) ?? screensOf.get(c.key))
    if (s !== undefined) seeds.set(c.key, s)
  }
  const registeredEffects = registeredEffectFiles(appFiles, projectDir)
  for (const sf of appFiles) if ((mayBeShell(sf.getFilePath()) || registeredEffects.has(sf.getFilePath())) && !componentFiles.has(sf.getFilePath()) && isEffectFile(sf)) seeds.set(sf.getFilePath(), null)
  const members = layers === 'full'
    ? memberScopes(appFiles, seeds, projectDir ? loadedFiles(appFiles, projectDir) : undefined, new Set(routes.flatMap((r) => r.levels.map((l) => l.obj))))
    : { screens: new Map<MemberKey, Set<string>>(), top: new Set<MemberKey>(), unseen: new Map<MemberKey, Set<string>>(), called: new Set<string>(), callers: new Map<MemberKey, Set<MemberKey>>(), resolved: { direct: 0, bound: 0, subclass: 0, unresolved: 0 } }

  // The ablation withholds mechanisms rather than disabling them, so every level is a subset
  // of `full` by construction and no level can differ from it for any other reason.
  if (layers !== 'full' && layers !== 'class') {
    serviceScreens.clear()
    serviceShell.clear()
    if (layers === 'owned' || layers === 'nesting') {
      shell.clear()
      indirectShell.clear()
    }
    if (layers !== 'outlet') descendantsOfRouteComponent.clear()
    if (layers === 'owned') screensOf.clear()
  }


  return { screensOf, shell, indirectShell, descendantsOfRouteComponent, routed, components, serviceScreens, serviceShell, notes, subtreeOf,
    standIns: layers === 'full' || layers === 'class', registeredEffects, firmScreensOf, firmShell, memberScreens: members.screens, memberTop: members.top, memberUnseen: members.unseen, memberCalled: members.called, memberCallers: members.callers, memberResolved: members.resolved }
}

/**
 * Files declaring the classes a component declares a dependency on: constructor parameter types
 * and `inject(X)`, each resolved through its import to the class it denotes, so a class of the
 * same name in another file is never taken for it. `scope` is the file, or the one component
 * whose dependencies are read when the file declares several.
 */
function injectedClassFiles(scope: SourceFile | ClassDeclaration): Set<string> {
  const out = new Set<string>()
  /** Add the file of each class `n` denotes. */
  const add = (n: Node | undefined): void => { for (const d of declarationsOf(n)) if (Node.isClassDeclaration(d)) out.add(d.getSourceFile().getFilePath()) }
  for (const cls of Node.isClassDeclaration(scope) ? [scope] : scope.getClasses()) {
    for (const ctor of cls.getConstructors()) {
      for (const p of ctor.getParameters()) {
        const t = p.getTypeNode()
        if (t && Node.isTypeReference(t) && /^[A-Z][\w$]*$/.test(t.getText())) add(t.getTypeName())
      }
    }
  }
  for (const call of scope.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== 'inject') continue
    const arg = call.getArguments()[0]
    if (arg && /^[A-Z][\w$]*$/.test(arg.getText())) add(arg)
  }
  return out
}

// Angular Router static extraction (milestone M3). Walks a ts-morph project,
// turns a `Routes` array (path/component/canActivate, incl. nested paths) into
// nodes, and turns each route component's inline `@Component` template
// (routerLink / [routerLink]) plus `Router.navigate` / `Router.navigateByUrl`
// calls into edges. Non-literal targets are over-approximated over the declared
// route set; canActivate guards (class refs, named functional guards, and inline
// arrow guards) become symbolic guard text via ./guards, with
// Observable/Promise-returning guards lowered in confidence + a soundiness note.
// No edge is emitted without a static witness.

import { Node, Project, SyntaxKind, ts } from 'ts-morph'
import type { ClassDeclaration, SourceFile } from 'ts-morph'
import { relative, join, dirname } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import type { ExtractOptions, ExtractResult, GraphEdge, GraphNode, SoundinessNote } from '@ui-graph/core'
import { MAX_FIELD_LEN } from '@ui-graph/core'
import { edgeId, controlNodeId } from './ids'
import { HOLE, climbsAboveRoot, firstMatches, keptSegments, matchAll, matchLiteral, matchPrefix, overlaps, redirectAddress, resolveRelativeTarget, urlPath, type RouteLike } from './matcher'
import { analyzeInputBindings } from './inputs'
import { baseUnread, callCondition, isBareCall, templateCondition } from './conditions'
import { collectRoutes, policyWrittenElsewhere, type Redirect, type RouteInfo, type RouteLevel, type UnreadableRoutes } from './routes'
import { statementId, propNamed, plainComponent, resolveImportedFile, isInsideDir, derivedClassesOf, hasAngularDecorator, readingTemplateOf, declarationsOf, isPackageExport, arrayLiteralOf, unwrapForwardRef } from './resolve'
import { appSourceFiles, attributeScopes, isEffectFile, outletHiddenReason, routeComponentKey, componentKey, subtreeAnchor, SHELL_NODE_ID } from './attribute'
import { parsedTemplate } from './template-parser'
import { templateTargets, routerCallTargets, methodNavTargets, templateLoc, linkAttrTarget, linkBindsRelativeTo, linkScopeWhy, type RawTarget } from './nav'
import { parseControls } from './controls'
import { inlineTemplate } from './templates'
import { gateFromGuards, noteGuards } from './gates'
import { guardExpr, guardPlacement, type GuardInfo } from './guards'

const ADAPTER_VERSION = '0.1.0'
const DEFAULT_RULESET = 'ng-v0-2026.06'

/**
 * Build a ts-morph project from a project directory, scanning src first. The standard library's
 * declarations are loaded, because rules find `Object.assign`, `Object.defineProperty`, arrays and
 * index signatures by their types (G20); without them those types read as `{}` or not at all.
 */
export function buildProject(projectDir: string): Project {
  const ws = workspaceTsPaths(projectDir)
  const project = new Project({
    compilerOptions: {
      allowJs: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      ...(ws ? { baseUrl: ws.baseUrl, paths: ws.paths } : {}),
    },
    skipFileDependencyResolution: true,
    useInMemoryFileSystem: false,
  })
  project.addSourceFilesAtPaths([`${projectDir}/src/**/*.{ts,js}`, `!${projectDir}/**/node_modules/**`])
  if (project.getSourceFiles().length === 0) {
    project.addSourceFilesAtPaths([`${projectDir}/**/*.{ts,js}`, `!${projectDir}/**/node_modules/**`])
  }
  for (const dir of ws?.dirs ?? []) {
    project.addSourceFilesAtPaths([`${dir}/**/*.{ts,js}`, `!${dir}/**/node_modules/**`])
  }
  return project
}

/**
 * Remove `//` and block comments from tsconfig text while leaving string literals untouched.
 * A regex strip cannot tell a comment opener from the same characters inside a quoted string,
 * and a `paths` key such as `"@scope/pkg/*"` contains `/*`: the strip read it as a block
 * comment and swallowed everything up to the next `*` + `/`, the JSON stopped parsing, and the
 * workspace silently lost its baseUrl and every alias.
 */
function stripJsonComments(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '"') {
      let end = i + 1
      // A backslash escapes the next character, so an escaped quote does not end the string.
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      out += text.slice(i, end + 1)
      i = end
    } else if (c === '/' && text[i + 1] === '/') {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      i = close === -1 ? text.length : close + 1
    } else {
      out += c
    }
  }
  return out
}

/**
 * The workspace's tsconfig `paths` aliases, with the directory they are resolved against.
 * In an Nx-style monorepo the app imports shared code — including, in some apps, the table
 * its route paths are declared in — through an alias such as `@scope/common/*`, and those
 * files live outside the app directory. Without the alias the checker cannot follow the
 * import, so every route that names a constant is dropped and the app extracts no screens.
 * `dirs` lists the directories to add to the project: an alias that names a file contributes
 * the directory holding it, because a lazy route behind `@scope/feature` lives in that
 * directory's other files, not in the one file the alias points at.
 */
function workspaceTsPaths(projectDir: string): { baseUrl: string; paths: Record<string, string[]>; dirs: string[] } | null {
  let dir = projectDir
  for (let up = 0; up < 5; up++) {
    for (const name of ['tsconfig.base.json', 'tsconfig.json']) {
      const file = join(dir, name)
      if (!existsSync(file)) continue
      let opts: { baseUrl?: string; paths?: Record<string, string[]> } | undefined
      try {
        // tsconfig is JSON with comments and trailing commas; a tolerant strip is enough here.
        const text = stripJsonComments(readFileSync(file, 'utf8')).replace(/,(\s*[}\]])/g, '$1')
        opts = (JSON.parse(text) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions
      } catch {
        continue
      }
      const paths = opts?.paths
      if (!opts?.baseUrl && (!paths || Object.keys(paths).length === 0)) continue
      // TypeScript resolves `paths` targets against baseUrl, and baseUrl against the config's
      // own directory; a non-relative import such as `resource/cluster/module` is resolved
      // against baseUrl alone.
      const baseUrl = join(dir, opts?.baseUrl ?? '.')
      const dirs = new Set<string>()
      for (const targets of Object.values(paths ?? {})) {
        for (const t of targets) {
          const resolved = join(baseUrl, t.split('*')[0] ?? '')
          if (resolved.includes('node_modules') || !existsSync(resolved)) continue
          // A non-star alias names a file (`.../src/public-api.ts`), and the caller globs
          // `<dir>/**/*.ts`, which matches nothing under a file path; take its directory.
          const root = statSync(resolved).isDirectory() ? resolved : dirname(resolved)
          if (!projectDir.startsWith(root)) dirs.add(root)
        }
      }
      return { baseUrl, paths: paths ?? {}, dirs: [...dirs] }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Say what the route walk could not read, e.g. "2 declared path(s) and 1 lazy subtree(s) could
 * not be read", or null when it read everything. The losses are named apart because they are
 * different things: an unreadable path is one route missing, a lazy subtree is every route the
 * dropped `loadChildren` would have mounted, and a file that a lazy or spread site claims, that no
 * walk places under a prefix, and that the root scan would have minted routes from (a lazy
 * module's file beside its elected routing module, or one whose claiming site the walk never
 * reaches) holds routes that are neither walked nor rescanned, so it is unknown whether the
 * application mounts them. The phrase "could
 * not be read" is kept for all of them because a downstream census keys on it.
 */
function describeUnreadable(u: UnreadableRoutes): string | null {
  const parts: string[] = []
  if (u.paths.size > 0) parts.push(`${u.paths.size} declared path(s)`)
  if (u.subtrees.size > 0) parts.push(`${u.subtrees.size} lazy subtree(s)`)
  if (u.spreads.size > 0) parts.push(`${u.spreads.size} spread route source(s)`)
  if (u.calls.size > 0) parts.push(`${u.calls.size} route source(s) built by a call`)
  if (u.outlets.size > 0) parts.push(`${u.outlets.size} route(s) whose outlet`)
  if (u.unplaced.size > 0) parts.push(`${u.unplaced.size} claimed route file(s) placed under no prefix`)
  if (u.changed.size > 0) parts.push(`${u.changed.size} route table(s) the program derives or changes at run time`)
  return parts.length === 0 ? null : `${parts.join(' and ')} could not be read`
}

/** The may reason of a site whose target value was read through something the program may change but nothing was found to write (G15). */
const MAY_CHANGE = 'target value may change'

/** Order of certainty among the modalities an edge can carry. */
const MODALITY_RANK: Record<GraphEdge['modality'], number> = { unknown: 0, may: 1, must: 2 }

/** The non-empty segments of a path. */
function segs(path: string): string[] {
  return path.split('/').filter((seg) => seg.length > 0)
}

/** Whether a target prefix holds a segment that is neither empty, a dot, nor a hole, so it fixes where the target is. */
function hasStaticSegment(prefix: string): boolean {
  return prefix.split('/').some((seg) => seg !== '' && seg !== '.' && seg !== '..' && seg !== HOLE)
}

/** The class a navigation site is in, by the `Class.member` it carries; undefined for a site outside every class. */
function siteClass(t: RawTarget): string | undefined {
  return t.member === undefined ? undefined : t.member.slice(0, t.member.indexOf('.'))
}

/** Whether `c` is a component or a directive. */
function isDecorated(c: ClassDeclaration): boolean {
  return hasAngularDecorator(c, 'Component') || hasAngularDecorator(c, 'Directive')
}

/** Whether a site outside every class of a file runs only where code of other files calls it, which the call graph knows and nothing below the full attribution does. */
type RunsElsewhere = (sf: SourceFile, t: RawTarget) => boolean

/**
 * Which router-call sites of `sf` the component class `owner` owns, as a predicate. The site of the
 * owner itself, and of a code outside every class, is its own. A component or directive of the file
 * is never owned by another as an instance: it takes a screen through its own route or its selector
 * (D13b), and only a static member of it that the owner's code names runs there. A
 * plain class is owned only through what runs it (SCOPE-12): a static member when the owner's code
 * (or the file's code outside every class) names the class anywhere, and its constructor, fields
 * and instance members only when that code constructs it with `new`, through the classes so
 * constructed in turn. A type, an `instanceof`, a static call or an unused class constructs
 * nothing. An ancestor of the owner, or of a class it constructs, is owned by no reference: its
 * instance members are inherited, which `ownRouterTargets` reads at may (D8). A reference in an
 * `extends` clause is none. With no `owner` the components of the file own them between them.
 * Besides `owns`, it gives `inherits`, the sites of those ancestors the owner does not own, and
 * `viaHelper`, those of them that no component of the file extends. The code outside every class
 * that `elsewhere` says only another file runs is not the owner's: the call graph places it.
 */
function siteOwner(sf: SourceFile, owner: ClassDeclaration | undefined, elsewhere: RunsElsewhere = () => false): { owns: (t: RawTarget) => boolean; inherits: (t: RawTarget) => boolean; viaHelper: (t: RawTarget) => boolean } {
  const classes = sf.getClasses().filter((c) => c.getName())
  const base = new Set<ClassDeclaration>(owner ? [owner] : classes.filter(isDecorated))
  const ancestors = new Set([...base].flatMap((c) => [...sameFileAncestors(c)]))
  const names = new Map(classes.map((c) => [c.getName()!, c]))
  const ids = sf.getDescendantsOfKind(SyntaxKind.Identifier).filter((id) => names.has(id.getText()) && !(id.getParent()?.getParent()?.getKind() === SyntaxKind.HeritageClause && Node.isClassDeclaration(id.getParent()?.getParent()?.getParent())))
  const named = new Map<ClassDeclaration, Set<ClassDeclaration>>()
  const built = new Map<ClassDeclaration, Set<ClassDeclaration>>()
  const outsideNamed = new Set<ClassDeclaration>()
  const outsideBuilt = new Set<ClassDeclaration>()
  for (const id of ids) {
    const target = names.get(id.getText())!
    if (!id.getSymbol()?.getDeclarations().includes(target)) continue
    const within = id.getFirstAncestorByKind(SyntaxKind.ClassDeclaration)
    const parent = id.getParent()
    const isNew = Node.isNewExpression(parent) && parent.getExpression() === id && callCondition(parent) !== 'callers not followed'
    const add = (edges: Map<ClassDeclaration, Set<ClassDeclaration>>, outside: Set<ClassDeclaration>) => {
      if (within) edges.set(within, new Set([...(edges.get(within) ?? []), target]))
      else outside.add(target)
    }
    add(named, outsideNamed)
    if (isNew) add(built, outsideBuilt)
  }
  const close = (start: Iterable<ClassDeclaration>, edges: Map<ClassDeclaration, Set<ClassDeclaration>>, decorated: boolean): Set<ClassDeclaration> => {
    const out = new Set(start)
    const stack = [...out]
    for (let c = stack.pop(); c; c = stack.pop()) {
      for (const k of edges.get(c) ?? []) {
        if (out.has(k) || (isDecorated(k) && !decorated)) continue
        out.add(k)
        if (!isDecorated(k)) stack.push(k)
      }
    }
    return out
  }
  const plain = (cs: Set<ClassDeclaration>) => [...cs].filter((c) => base.has(c) || !isDecorated(c))
  const reached = close([...base, ...(outsideNamed)], named, true)
  const constructed = close([...base, ...plain(outsideBuilt)], built, false)
  const helperAncestors = new Set([...constructed].flatMap((c) => [...sameFileAncestors(c)]))
  const owns = (t: RawTarget): boolean => {
    const cls = siteClass(t)
    if (cls === undefined) return !elsewhere(sf, t)
    const decl = names.get(cls)
    if (!decl) return false
    if (base.has(decl)) return true
    if (decl.getStaticMember(t.member!.slice(cls.length + 1)) !== undefined) return reached.has(decl)
    return !isDecorated(decl) && constructed.has(decl) && !ancestors.has(decl)
  }
  const declOf = (t: RawTarget) => { const cls = siteClass(t); return cls === undefined ? undefined : names.get(cls) }
  const inherits = (t: RawTarget) => { const d = declOf(t); return d !== undefined && (ancestors.has(d) || helperAncestors.has(d)) && !owns(t) }
  const viaHelper = (t: RawTarget) => { const d = declOf(t); return d !== undefined && helperAncestors.has(d) && !ancestors.has(d) && !owns(t) }
  return { owns, inherits, viaHelper }
}

/** The node of `sf` at the location of the site `t`. */
function siteNode(sf: SourceFile, t: RawTarget): Node | undefined {
  return sf.getDescendantAtPos(sf.compilerNode.getPositionOfLineAndCharacter(t.loc.line - 1, t.loc.col - 1))
}

/** The classes `cls` extends that are declared in its own file, which the owned baseline of a screen reads with it. */
function sameFileAncestors(cls: ClassDeclaration): Set<ClassDeclaration> {
  const out = new Set<ClassDeclaration>()
  for (let b = cls.getBaseClass(); b && b.getSourceFile() === cls.getSourceFile() && !out.has(b); b = b.getBaseClass()) out.add(b)
  return out
}

/**
 * The router-call sites of `sf` that the component class `owner` owns ({@link siteOwner}) and
 * those outside every class; with `inherited`, instead, those of the classes of its own file it,
 * or a class it constructs, inherits from and does not own, which are its members too but never certain (D8).
 * `elsewhere` is handed to {@link siteOwner}.
 */
function ownRouterTargets(sf: SourceFile, owner?: ClassDeclaration, inherited = false, elsewhere?: RunsElsewhere): RawTarget[] {
  const { owns, inherits } = siteOwner(sf, owner, elsewhere)
  return routerCallTargets(sf).filter((t) => (inherited ? inherits(t) : owns(t)))
}

/**
 * Extract a graph from an already-built ts-morph project (testable in memory). Route collection
 * stops at `projectDir`; scope attribution does not, because a shared library the application
 * renders lives outside it too and its navigations belong to the screens that render it. What
 * attribution refuses outside `projectDir` is only the election of a shell, so a sibling
 * application a tsconfig alias reaches cannot be taken for this one's root. That holds for every
 * way a shell is elected: a component with a `<router-outlet>`, a service the shell injects, and
 * an NgRx effect, which is registered for the whole application and so sits at the shell. An
 * effect outside `projectDir` sits at the shell only when a file inside it registers the effect
 * class by name (`provideEffects([...])`, `EffectsModule.forRoot/forFeature`; registeredEffectFiles),
 * as alfresco registers a workspace library's effect. Any other is reported as unattributed with
 * a note that says the tool could not place it, and never as a class nothing in the application injects.
 *
 * The catch-all an unmatched address goes to (`catchAllFor` below) is looked up by full path.
 * `joinRoutePath` folds `**`, `*` and `/*` into `*` only at the ROOT; inside a feature module the
 * same segment becomes `<parent>/*`, because it catches only the unmatched URLs under that
 * parent, which therefore go to it rather than to the root one. So the one route whose
 * full path is `*` is the application's own catch-all WHENEVER every table was walked under its
 * prefix. A feature table the walk could not reach, and that the root scan therefore read at
 * `/`, puts its own `**` here instead: that is the project-root reading, and
 * it is why the catch-all census is caveated for an application whose route set is a lower
 * bound rather than trusted outright. A catch-all that only redirects is no screen and is absent from this list; it lives
 * in `redirects` instead, under the same full path.
 */
/**
 * The routes that have children and no screen of their own (a componentless or lazy parent), each
 * with the chain down to it, that answer their own address: Angular matches such a route, finds no
 * child for the empty rest and accepts the match (NoLeftoversInUrl, @angular/router 18.2.14
 * recognize), so the address shows no screen. A parent whose empty-path child is a screen or a
 * redirect is not one, since the router goes on into that child.
 */
function noScreenParents(routes: RouteInfo[], redirects: Map<string, Redirect>): { like: RouteLike; levels: RouteLevel[] }[] {
  const screenObjs = new Set(routes.map((r) => r.levels[r.levels.length - 1]?.obj))
  const out: { like: RouteLike; levels: RouteLevel[] }[] = []
  const seen = new Set<Node>()
  for (const r of routes) {
    for (const [i, l] of r.levels.slice(0, -1).entries()) {
      if (seen.has(l.obj) || screenObjs.has(l.obj) || l.aux !== undefined) continue
      seen.add(l.obj)
      const takesRest = routes.some((o) => o.fullPath === l.path && o.levels.some((x) => x.obj === l.obj)) || [...redirects].some(([at, d]) => at === l.path && d.levels.some((x) => x.obj === l.obj))
      if (!takesRest) out.push({ like: { fullPath: l.path, nodeId: `#noscreen:${out.length}` }, levels: r.levels.slice(0, i + 1) })
    }
  }
  return out
}

/**
 * The addresses a leading slice of the address `path` can stand for (G29): the root and every prefix
 * that ends at a segment boundary, where a slice that ends at a slash stops, and the whole address
 * with its last segment cut, a parameter, where the slash is not found and the slice drops the last
 * character.
 */
function addressPrefixes(path: string): string[] {
  const segs = path.split('/').filter(Boolean)
  const out = ['/', ...segs.map((_, k) => '/' + segs.slice(0, k + 1).join('/'))]
  if (segs.length > 0) out.push('/' + [...segs.slice(0, -1), ':cut'].join('/'))
  return [...new Set(out)]
}

/**
 * An edge's guard text within the store's field limit. The text joins the guard texts of every
 * level a navigation passes, so a deep chain under a table the program changes at run time
 * repeats one unread text per level; past the limit the store refuses the whole graph. A text
 * that fits is kept as it is. A longer one keeps each guard text once, in order, and is cut at
 * the limit with an ellipsis if it is still too long. Only the label changes: the edge is gated
 * either way.
 */
export function fitGuard(guard: string | null): string | null {
  if (guard === null || guard.length <= MAX_FIELD_LEN) return guard
  const once = [...new Set(guard.split(','))].join(',')
  return once.length <= MAX_FIELD_LEN ? once : `${once.slice(0, MAX_FIELD_LEN - 1)}…`
}

/** Extract the screens, controls and navigation edges of the Angular project. */
export function extractGraph(project: Project, projectDir: string, opts: ExtractOptions = {}): ExtractResult {
  const redirects = new Map<string, Redirect>()
  const unreadable: UnreadableRoutes = { paths: new Set(), subtrees: new Set(), unplaced: new Set(), spreads: new Set(), calls: new Set(), outlets: new Set(), changed: new Set() }
  const guarded: RouteLevel[] = []
  const roots = new Set<Node>()
  const routes = collectRoutes(project, redirects, unreadable, projectDir, guarded, roots)
  if (policyWrittenElsewhere(project)) for (const r of routes) for (const l of r.levels) l.always = true
  // A route on an outlet the reader could not fix may be on the primary one, so every guarded level counts as tried where its path matches.
  const auxLevels = guarded.filter((l) => l.aux !== undefined)
  const unreadableText = describeUnreadable(unreadable)
  const routeLikes: RouteLike[] = routes.map((r) => ({ fullPath: r.fullPath, nodeId: r.nodeId }))
  const levelsByNodeId = new Map(routes.map((r) => [r.nodeId, r.levels]))
  // Routes with children and no screen of their own that answer their own address when no child takes the empty rest (B2-1).
  const blockers = noScreenParents(routes, redirects)
  for (const b of blockers) levelsByNodeId.set(b.like.nodeId, b.levels)
  const blockerIds = new Set(blockers.map((b) => b.like.nodeId))
  const pathByNodeId = new Map(routes.map((r) => [r.nodeId, r.fullPath]))
  /**
   * The guards Angular runs for a navigation from `from` to `to`, and whether it awaits a
   * resolver. The routes the two screens share, by route object, are reused unless their
   * parameters can change or runGuardsAndResolvers asks otherwise, and a reused route's
   * canActivate and resolvers do not run again. A route's own parameter, and under the default
   * mode a matrix parameter too, can change on any segment the route or one above it consumes,
   * unless the navigation keeps that segment verbatim: `preserved` is how many leading segments of
   * the source's address its path keeps, and `verbatim` how many it keeps unchanged, one fewer when
   * a matrix-parameter object right after the leading dots sets parameters on the last of them. canMatch
   * runs on every route the address is matched through, and with canLoad on every route in
   * `tried`, the routes the router tries on the way whether or not it ends under them;
   * canActivate, canLoad and resolvers on every route the navigation enters; the canActivateChild
   * of every route above the one it enters; canDeactivate on every route it leaves. A route on a
   * named outlet is not on either chain. One the source could have open is matched again on every
   * navigation that keeps it, as a command does, so its canMatch is counted with its canDeactivate;
   * where it asks to run always, or sits under a route whose parameters the navigation may change,
   * its canActivate, the canActivateChild above it and its resolvers are counted too. One the
   * target opens by matching an empty path has all of its guards and resolvers counted. A source
   * that is not a screen of its own shares nothing, the safe side.
   */
  const runningGuards = (from: string | undefined, to: string, preserved = 0, verbatim = preserved, tried: RouteLevel[] = []): { guards: GuardInfo[]; resolves: boolean } => {
    const t = levelsByNodeId.get(to) ?? []
    const s = from !== undefined ? levelsByNodeId.get(from) : undefined
    let k = 0
    let consumed = 0
    while (s && k < t.length && k < s.length) {
      const l = t[k]!
      consumed += l.consumes
      if (l.obj !== s[k]!.obj || l.always || (l.params && consumed > preserved) || (l.matrix && consumed > verbatim)) break
      k += 1
    }
    const entered = t.slice(k)
    const offChain = [...new Map(tried.filter((l) => !t.some((x) => x.obj === l.obj)).map((l) => [l.obj, l])).values()]
    const fromPath = from !== undefined ? pathByNodeId.get(from) : undefined
    const toPath = pathByNodeId.get(to)
    const closing = fromPath === undefined ? [] : auxLevels.filter((l) => overlaps(fromPath, l.aux!, true))
    const rerun = closing.filter((l) => l.always || l.aux !== '/')
    const opening = toPath === undefined ? [] : auxLevels.filter((l) => l.path === l.aux && overlaps(toPath, l.aux, true))
    return {
      guards: [...t.flatMap((l) => l.canMatch), ...entered.flatMap((l) => [...l.canActivate, ...l.canLoad]),
        ...(entered.length > 0 ? t.slice(0, -1).flatMap((l) => l.canActivateChild) : []), ...(s ? s.slice(k).flatMap((l) => l.canDeactivate) : []),
        ...offChain.flatMap((l) => [...l.canMatch, ...l.canLoad]), ...closing.flatMap((l) => [...l.canDeactivate, ...l.canMatch]),
        ...rerun.flatMap((l) => l.canActivate), ...(rerun.length > 0 ? closing.flatMap((l) => l.canActivateChild) : []),
        ...opening.flatMap((l) => [...l.canMatch, ...l.canActivate, ...l.canActivateChild, ...l.canLoad])],
      resolves: entered.some((l) => l.resolve) || opening.some((l) => l.resolve) || rerun.some((l) => l.resolve),
    }
  }
  const redirectOfNode = new Map(routes.flatMap((r) => (r.redirectsTo !== undefined ? [[r.nodeId, r.redirectsTo] as const] : [])))
  const componentByNodeId = new Map(routes.map((r) => [r.nodeId, r.componentFile ? relative(projectDir, r.componentFile.getFilePath()) : null]))
  const keyByNodeId = new Map(routes.map((r) => [r.nodeId, r.componentFile ? routeComponentKey(r) : null]))
  /**
   * Whether the router meets the branch of chain `a` before that of chain `b`: the two part at
   * sibling routes of one table and `a`'s is declared first, so it answers every address it
   * matches before `b`'s is tried. Anywhere else the order is not read, the safe side.
   */
  const before = (a: RouteLevel[], b: RouteLevel[]): boolean => {
    const k = a.findIndex((l, i) => l.obj !== b[i]?.obj)
    const x = a[k]?.obj
    const y = b[k]?.obj
    return x !== undefined && y !== undefined && x.getParent() === y.getParent() && Node.isArrayLiteralExpression(x.getParent()) && x.getStart() < y.getStart()
  }
  /**
   * Whether chains `a` and `b` start in two tables the root scan walked apart, which the
   * application registers apart. The router joins such tables in the order their `ROUTES`
   * providers are registered, an imported module's before the importer's own, and the walk does
   * not read that order, so a catch-all in one is ASSUMED to come after every route of the others:
   * the order Angular's guidance asks for, and the one the corpus keeps (bitwarden imports its
   * WildcardRoutingModule last, k8sdash its feature module before the module that calls forRoot).
   * A table spread into another is not one registered apart, and its order is not read either.
   * Each catch-all dismissed on this assumption is named in the application's `route-order` note.
   */
  const apart = (a: RouteLevel[], b: RouteLevel[]): boolean => {
    const x = a[0]?.obj.getParent()
    const y = b[0]?.obj.getParent()
    return x !== undefined && y !== undefined && x !== y && roots.has(x) && roots.has(y)
  }
  // The catch-alls dismissed only on the assumption `apart` states, by full path, for the application's note.
  const assumedOrder = new Map<string, RouteLevel[]>()
  /**
   * Whether the router meets chain `first` before the route at full path `at` with chain `levels`.
   * A catch-all dismissed only on the assumption `apart` states is recorded in `assumedOrder`, so
   * the application's soundiness notes say that its edges rest on that assumption.
   */
  const metFirst = (first: RouteLevel[] | undefined, at: string, levels: RouteLevel[]): boolean => {
    if (first === undefined) return false
    if (before(first, levels)) return true
    // A measurement switch, not a product option: the measurement counts the must edges that rest on
    // this assumption by extracting again without it.
    if (process.env.UIGRAPH_ROUTE_ORDER === 'unread') return false
    if (!at.endsWith('*') || !apart(first, levels)) return false
    assumedOrder.set(at, levels)
    return true
  }
  /**
   * The redirects the router could meet at an address before chain `first`, the screen or redirect
   * that answers it: one declared at it, at a parameter pattern that matches it, or with
   * `pathMatch: 'prefix'` at a shorter one, a catch-all among them, since Angular tries `**` in
   * declaration order like any route. With `every` the address is a screen's own pattern and only a
   * redirect that answers every address it stands for counts.
   */
  const redirectsAt = (path: string, first: RouteLevel[] | undefined, every = false): [string, Redirect][] =>
    [...redirects].filter(([at, r]) => overlaps(path, at, r.prefix, every) && !metFirst(first, at, r.levels))
  const catchAllScreens = routes.filter((r) => r.fullPath.endsWith('*'))
  /** The catch-all screens the router could meet at an address before chain `first`, on the terms of `redirectsAt`. */
  const catchAllsAt = (path: string, first: RouteLevel[] | undefined, every = false) =>
    catchAllScreens.filter((c) => c.levels !== first && overlaps(path, c.fullPath, true, every) && !metFirst(first, c.fullPath, c.levels))
  /**
   * The catch-all that answers an address no screen and no other redirect answers: the deepest `**`
   * whose parent path matches it, since the router enters that parent before it reaches a catch-all
   * above it, and at one depth a redirect before a screen. A guard on that parent, or a catch-all
   * declared before it, can make the router meet another, which is not read; the edge drawn to it
   * is held at may.
   */
  const catchAllFor = (path: string): { at: string; redirect?: Redirect; screen?: RouteLike } | undefined =>
    [...[...redirects].filter(([at]) => at.endsWith('*')).map(([at, redirect]) => ({ at, redirect })), ...catchAllScreens.map((screen) => ({ at: screen.fullPath, screen }))]
      .filter((c) => overlaps(path, c.at, true))
      .sort((x, y) => y.at.split('/').length - x.at.split('/').length)[0]
  /**
   * The declared route that answers an address, and how many others might instead. Angular tries
   * the routes in declaration order and the first that matches answers (G4, G5), so where the
   * order of the matching routes is read (each of them parts from every other at siblings of one
   * table) that is the route, and a later match is a rival only if a route that precedes it
   * carries `canMatch`, which can turn the address away (G6). Where the order is not read the
   * exact path is taken first, and every other match is a rival. A URL drops its query and
   * fragment first; a command is matched as written.
   */
  const firstAnswer = (path: string, asUrl = true, rejected?: Set<Node>): { route: RouteLike | null; rivals: number; matches: RouteLike[]; blocker?: RouteLike } => {
    const norm = asUrl ? path.split(/[?#]/)[0] ?? path : path
    // A route under a level whose canMatch rejected the address is not tried (G17).
    const tried = (r: RouteLike) => !rejected || !(levelsByNodeId.get(r.nodeId) ?? []).some((l) => rejected.has(l.obj))
    const screens = matchAll(norm, routeLikes).filter(tried)
    const blocks = matchAll(norm, blockers.map((b) => b.like)).filter(tried)
    const chain = (r: RouteLike): RouteLevel[] => levelsByNodeId.get(r.nodeId) ?? []
    const isGated = (m: RouteLike): boolean => chain(m).some((l) => l.canMatch.length > 0)
    const firstOf = (xs: RouteLike[]): RouteLike | undefined => xs.find((m) => xs.every((o) => o === m || before(chain(m), chain(o))))
    // A parent with no screen behind canMatch may turn the address away, so it is a rival and never the answer.
    const open = blocks.filter((b) => !isGated(b))
    let all = [...screens, ...open]
    let first = firstOf(all)
    // A parent the walk cannot order against the screens (a table registered apart) leaves their own order, and is a rival.
    if (!first && open.length > 0) {
      all = screens
      first = firstOf(screens)
    }
    if (!first) return { route: matchLiteral(norm, routeLikes.filter(tried), false), rivals: Math.max(0, screens.length + blocks.length - 1), matches: screens }
    const gated = all.filter(isGated)
    const unplaced = blocks.filter((b) => !all.includes(b) && !before(chain(first!), chain(b))).length
    // A parameter segment the address keeps from its source stands for every value the source took, a literal among them (G4): a route declared earlier whose literal segment sits there may answer instead (G25).
    const t = norm.split('/').filter(Boolean)
    const kept = t.some((x) => x.startsWith(':'))
      ? routeLikes.filter((r) => {
          if (all.includes(r)) return false
          const segs = r.fullPath.split('/').filter(Boolean)
          return segs.length === t.length && segs.every((x, i) => x === t[i] || x.startsWith(':') || t[i]!.startsWith(':')) && before(chain(r), chain(first!))
        }).length
      : 0
    const rivals = all.filter((o) => o !== first && !blockerIds.has(o.nodeId) && gated.some((g) => g !== o && !before(chain(o), chain(g)))).length + unplaced + kept
    // A parent with no screen answers first: the router stops there and shows no screen.
    if (blockerIds.has(first.nodeId)) return { route: null, rivals, matches: screens, blocker: first }
    return { route: first, rivals, matches: screens }
  }
  // The chain from the table's top down to each route level, for a guarded level to be placed in declaration order.
  const chainTo = new Map<Node, RouteLevel[]>()
  for (const c of [...routes.map((r) => r.levels), ...[...redirects.values()].map((r) => r.levels)]) c.forEach((l, i) => { if (!chainTo.has(l.obj)) chainTo.set(l.obj, c.slice(0, i + 1)) })
  /**
   * Whether the router may try the guarded level `l` at an address that chain `first` answers. A
   * route declared after the answering one is never tried (G5), so its `canMatch` or `canLoad`
   * does not hold the edge (M1), unless a route that matches the address, is not below `l` and is
   * not declared after it carries `canMatch`: that can turn the address away and the router goes
   * on to `l` (G6). Where the order is not read the level is counted, the safe side.
   */
  const mayTry = (l: RouteLevel, first: RouteLevel[] | undefined, matches: RouteLike[]): boolean => {
    const above = chainTo.get(l.obj)
    if (!first || !above || !before(first, above)) return true
    return matches.some((m) => {
      const c = levelsByNodeId.get(m.nodeId) ?? []
      return !c.some((x) => x.obj === l.obj) && c.some((x) => x.canMatch.length > 0) && !before(above, c)
    })
  }
  /**
   * Whether the redirect at `at` sends the address `path` to itself (`:id` to `/home`, met at
   * `/home`). Angular repeats it until it hits its cap of absolute redirects: a production build
   * then lands on the screen at the address, but a development build throws INFINITE_REDIRECT
   * (router.mjs:3908-3913) and nothing is displayed. The screen stays the destination, held at may,
   * since the redirect remains a rival of it.
   */
  const sendsBack = (path: string, at: string, r: Redirect): boolean => !r.relative && r.to !== null && redirectAddress(path, at, r.to, r.own, r.relative) === '/' + path.split('/').filter(Boolean).join('/')
  /**
   * The redirect that Angular meets before the screen `answer` at an address: one at a pattern
   * that matches it, no catch-all, with no `canMatch`, declared before `answer` and before every
   * other such redirect (R1), and one whose target the reader can read. A relative redirect is left to the rival handling: its address is matched again in its own table with redirects off, which the walk follows only from a redirect it is already on. The router follows it instead of entering the screen. Where the
   * order is not read there is none, and the screen and the redirects stay rivals. A catch-all
   * redirect declared first is one of them (R1 with G5), and `land` holds that landing at may.
   */
  const redirectFirst = (path: string, answer: RouteLike | null): [string, Redirect] | undefined => {
    if (!answer) return undefined
    const chain = levelsByNodeId.get(answer.nodeId) ?? []
    const ahead = redirectsAt(path, undefined, true).filter(([at, r]) => r.to !== null && !r.relative && !sendsBack(path, at, r) && before(r.levels, chain) && !r.levels.some((l) => l.canMatch.length > 0 || l.aux !== undefined))
    return ahead.find((x) => ahead.every((o) => o === x || before(x[1].levels, o[1].levels)))
  }
  /**
   * The catch-all screen the router meets before the route `answer` at an address, and before the
   * redirect `lead` if there is one (R1 with G5): a `**` declared earlier in the same table, with
   * no `canMatch` and no named outlet, answers every address first. Where the order is not read,
   * as for catch-alls of tables registered apart, there is none and the catch-all stays a rival.
   */
  const wildFirst = (path: string, answer: RouteLike | null, lead: [string, Redirect] | undefined): RouteLike | undefined => {
    if (!answer) return undefined
    const chain = levelsByNodeId.get(answer.nodeId) ?? []
    const ahead = catchAllScreens.filter((c) => overlaps(path, c.fullPath, true) && before(c.levels, chain) && (!lead || before(c.levels, lead[1].levels)) && !c.levels.some((l) => l.canMatch.length > 0 || l.aux !== undefined))
    return ahead.find((x) => ahead.every((o) => o === x || before(x.levels, o.levels)))
  }
  /**
   * Whether chain `a` stays in the table that holds the last route of chain `l`, the one the router
   * matches an address in again after that route's relative redirect, with redirects off at that
   * level (@angular/router 18.2.14 router.mjs:3922-3925, :3896-3899): it shares every route above
   * that one, whose children, or the joined root tables, are that table. With `deeper` it must go
   * on below a route of that table, because a redirect in the table itself is skipped there, while
   * one in a child table is applied (:3967).
   */
  const within = (l: RouteLevel[], a: RouteLevel[], deeper: boolean): boolean => {
    const d = l.length - 1
    return d >= 0 && a.length > d + (deeper ? 1 : 0) && a.slice(0, d).every((x, i) => x.obj === l[i]!.obj)
  }
  /**
   * Where a navigation to `value` lands once every redirect on the way is followed: a redirect
   * route at that address, or, where no screen and no redirect is declared at it, the one redirect
   * at a pattern or shorter prefix that answers it, its parameters filled in, or an empty-path child
   * that redirects the screen matched there. The walk stops at a fixed point or after ten hops.
   * `ambiguous` says that more than one declared route, or a route and a redirect or catch-all,
   * could answer an address on the way, so which one Angular meets first decides it, and so does a
   * redirect the reader cannot follow. `unread` says the walk stopped with no screen at such a
   * redirect, at one Angular rejects because it names a parameter its own route does not bind, or
   * after a relative redirect at an address that its own table does not answer but by a redirect
   * there, which Angular skips: the address is declared, but where it lands is not read. A redirect
   * met after an absolute one makes the landing ambiguous: Angular 18 matches the new address from
   * the root with redirects on (router.mjs:3579, :3797-3799), but before 18 the router applied no
   * redirect after an absolute one, and which version the application runs is not read. `redirected` says a redirect rewrote the address, and `tried` holds the guarded routes
   * whose path matches some address on the way, which the router may try there. A command is
   * matched as written; a redirect's target is a URL.
   */
  function land(value: string, command: boolean, rejected?: Set<Node>): { target: RouteLike | null; ambiguous: boolean; redirected: boolean; tried: RouteLevel[]; unread: boolean } {
    let current = value
    let asUrl = !command
    let ambiguous = false
    let prev: Redirect | undefined
    const tried: RouteLevel[] = []
    for (let hop = 0; hop < 10; hop += 1) {
      const path = asUrl ? current.split(/[?#]/)[0] ?? current : current
      const answered = firstAnswer(path, asUrl, rejected)
      // A redirect or catch-all declared before a parent with no screen is met first; otherwise that parent shows no screen.
      const leading = redirectFirst(path, answered.route ?? answered.blocker ?? null)
      const wild = wildFirst(path, answered.route ?? answered.blocker ?? null, leading)
      if (answered.blocker && !leading && !wild) {
        const chainOf = levelsByNodeId.get(answered.blocker.nodeId) ?? []
        const ahead = redirectsAt(path, chainOf)
        if (ahead.length === 0) return { target: null, ambiguous, redirected: hop > 0, tried, unread: false }
        // A relative redirect met before the parent is followed below; one the walk cannot order against it leaves the landing ambiguous.
        if (ahead.some(([, r]) => !before(r.levels, chainOf))) ambiguous = true
      }
      const lead = wild ? undefined : leading
      if (wild || lead?.[0].endsWith('*')) ambiguous = true
      const target = wild ?? (lead ? null : answered.route)
      const own = target ? redirectOfNode.get(target.nodeId) : undefined
      const exact = lead ? undefined : redirects.get(path)
      const patterned = target || exact || lead ? [] : redirectsAt(path, undefined).filter(([at]) => !at.endsWith('*'))
      const [at, redirect] = target ? [target.fullPath, own] : lead ? lead : exact ? [path, exact] : patterned.length === 1 ? patterned[0]! : [path, undefined]
      const first = target ? levelsByNodeId.get(target.nodeId) : redirect?.levels
      // An empty-path child's redirect is registered at its parent's address as well; it is the
      // same redirect as the screen's own, not a rival to it. Any other redirect there is.
      const rivals = redirectsAt(path, first).filter(([a, r]) => !(target && a === target.fullPath && r.to === own?.to))
      tried.push(...guarded.filter((l) => overlaps(path, l.path, true) && mayTry(l, first, answered.matches)))
      if ((target ? 1 : 0) + (lead ? 0 : answered.rivals) + rivals.length + catchAllsAt(path, first).length > 1) ambiguous = true
      if (prev?.relative && !(first && within(prev.levels, first, !target))) return { target: null, ambiguous: true, redirected: true, tried, unread: true }
      if (prev && !prev.relative && redirect) ambiguous = true
      const next = redirect ? redirect.to && redirectAddress(path, at, redirect.to, redirect.own, redirect.relative) : target || patterned.length < 2 ? undefined : null
      if (next === undefined) return { target, ambiguous, redirected: hop > 0, tried, unread: false }
      // An unread target still hides the screen it redirects; a redirect Angular rejects lands nowhere.
      const kept = redirect?.to === null ? target : null
      if (next === null) return { target: kept, ambiguous: true, redirected: hop > 0, tried, unread: kept === null }
      prev = redirect
      current = next
      asUrl = true
    }
    return { target: null, ambiguous: true, redirected: true, tried, unread: false }
  }
  const routeByNodeId = new Map(routes.map((r) => [r.nodeId, r]))
  /** Whether screen `c` is declared below screen `id`, so Angular renders it inside that screen. */
  const below = (c: (typeof routes)[number], id: string): boolean => {
    for (let p = c.parentNodeId; p !== null; p = routeByNodeId.get(p)?.parentNodeId ?? null) if (p === id) return true
    return false
  }
  /**
   * The screens declared before chain `first`, at a path that matches every address the screen at
   * `path` stands for, with no `canMatch` to turn the address away: Angular answers the screen's
   * address with one of them (G5). Catch-alls are `catchAllsAt`'s, and a route on a named outlet
   * answers no address of the primary one.
   */
  const shadowedBy = (path: string, first: RouteLevel[] | undefined): RouteLevel[][] =>
    first === undefined || first.some((l) => l.aux !== undefined)
      ? []
      : [...routes, ...blockers.map((b) => ({ fullPath: b.like.fullPath, levels: b.levels }))]
          .filter((r) => !r.fullPath.endsWith('*') && overlaps(path, r.fullPath, false, true) && before(r.levels, first) && !r.levels.some((l) => l.aux !== undefined || l.canMatch.length > 0))
          .map((r) => r.levels)
  /**
   * Whether a screen is never displayed at its own address: an empty-path child of it redirects,
   * or a redirect or catch-all the router may meet first answers every address the screen does. A
   * catch-all screen below the screen does not hide it, since it renders inside it; a redirect
   * below it does, since it replaces it.
   */
  const hidden = (id: string): boolean => {
    const path = pathByNodeId.get(id)
    const first = levelsByNodeId.get(id)
    return redirectOfNode.has(id) || (path !== undefined && redirectsAt(path, first, true).length + catchAllsAt(path, first, true).filter((c) => !below(c, id)).length + shadowedBy(path, first).length > 0)
  }
  // Whether a route component or layout renders on a screen only on some executions of it.
  const hiddenWhy = outletHiddenReason(routes, appSourceFiles(project.getSourceFiles()), projectDir)
  const hiddenAbove = (route: RouteInfo, key: string): boolean => hiddenWhy(route, key) !== null
  // The screens a scope anchor stands for, filled as anchors are minted, and every screen, which the shell stands for.
  const screenIds = new Set(routes.map((r) => r.nodeId))
  const anchorMembers = new Map<string, Set<string>>()
  // The screen each scope anchor is the subtree of.
  const anchorRoot = new Map<string, string>()
  /**
   * The screen whose route renders the component in `file` where a site fired from `from` is: the
   * nearest screen at or above `from` (an anchor's root, for an anchor) whose route names that
   * component. Angular resolves a relative link or a call relative to the injected route against
   * that route, not against the screen a child outlet shows below it. Undefined when no such
   * screen is on the chain, as for a component nested in a template or a service. With the
   * component's `key` (a file may hold several components) the route must name that component, not
   * just its file.
   */
  const holderRoute = (from: string, file: string, key?: string): string | undefined => {
    for (let id: string | null | undefined = anchorRoot.get(from) ?? from; id; id = routeByNodeId.get(id)?.parentNodeId) {
      if (key !== undefined ? keyByNodeId.get(id) === key : componentByNodeId.get(id) === file) return id
    }
    return undefined
  }
  /**
   * The address a relative target fired from `from` in `file` resolves against, and whether the
   * reader knows it: the route rendering the site's component (`holderRoute`), or, for the shell,
   * which Angular renders above every outlet with the root route injected, the root (G21).
   * Elsewhere, with no such route on the chain, the base is not known.
   */
  const relativeBase = (from: string, file: string, key?: string): { base: string | undefined; known: boolean } => {
    const holder = holderRoute(from, file, key)
    if (holder !== undefined) return { base: pathByNodeId.get(holder), known: true }
    if (from === SHELL_NODE_ID) return { base: '/', known: true }
    return { base: pathByNodeId.get(from), known: false }
  }

  // A screen is a ROUTE, not a component: one component serving several routes
  // (/login and /register on one AuthComponent) is several states. Label those
  // route-first so the duplicate component name does not read as a duplicate node.
  const routesPerComponent = new Map<string, number>()
  for (const r of routes) if (r.componentName !== null) routesPerComponent.set(r.componentName, (routesPerComponent.get(r.componentName) ?? 0) + 1)
  const nodes: GraphNode[] = routes.map((r) => ({
    id: r.nodeId,
    route: r.fullPath,
    componentPath: r.componentFile ? relative(projectDir, r.componentFile.getFilePath()) : null,
    label: r.componentName === null ? r.fullPath : (routesPerComponent.get(r.componentName) ?? 0) > 1 ? `${r.fullPath} · ${r.componentName}` : r.componentName,
    kind: 'screen',
  }))

  const edges: GraphEdge[] = []
  const soundiness: SoundinessNote[] = []
  // One note per application when the declared route set is incomplete. Any claim of the
  // form "the application declares no route at this path" is void while this note is
  // present, so a consumer can gate on it without parsing another note's prose.
  if (unreadableText) soundiness.push({ kind: 'incomplete-route-set', detail: `${unreadableText}, so the declared route set is a lower bound and no claim that a path is undeclared holds` })
  const edgeById = new Map<string, GraphEdge>()
  const seenAsyncGuards = new Set<string>()

  /**
   * Add the edge one construct produces, or record the construct on the edge it already
   * produces. `reasons` names what holds a may construct at may; it is kept on the witness only
   * under the `UIGRAPH_MAY_REASONS` measurement flag, so the graph is unchanged without it. A may
   * construct no decision point named is recorded as `untagged`, so a gap shows in the census.
   */
  function pushEdge(from: string, to: string, t: RawTarget, modality: GraphEdge['modality'], confidence: number, rawGuard: string | null, file: string, reasons: string[] = []): void {
    const guard = fitGuard(rawGuard)
    const id = edgeId(from, to, t.event, guard)
    const noted = modality === 'may' && process.env.UIGRAPH_MAY_REASONS === '1'
    const w = { source: 'static' as const, file: t.file ?? file, loc: t.loc, ruleId: t.ruleId, modality, ...(noted ? { reasons: reasons.length > 0 ? [...new Set(reasons)].sort() : ['untagged'] } : {}) }
    const e = edgeById.get(id)
    if (!e) {
      edges.push({ id, from, to, event: t.event, guard, effect: t.effect, modality, source: 'static', confidence, witness: w })
      edgeById.set(id, edges[edges.length - 1]!)
      return
    }
    // Record the extra construct instead of dropping it, so every construct that yields an
    // edge stays traceable.
    // Two links on one line are two constructs; only the same construct reached again is one.
    const same = (m: { file?: string; loc?: { line: number; col: number } } | undefined) => m?.file === w.file && m?.loc?.line === w.loc.line && m?.loc?.col === w.loc.col
    if (same(e.witness) || e.mergedWitnesses?.some(same)) return
    // An edge is as certain as the most certain construct that produces it: one construct that
    // reaches the destination on every execution of its code makes the transition certain,
    // whatever else may also reach it. That construct becomes the edge's witness, and every
    // other construct is listed with the modality it earns on its own, so a construct that
    // reaches the destination only through the catch-all, or only under a condition, is never
    // cited as evidence of certainty.
    if (MODALITY_RANK[modality] > MODALITY_RANK[e.modality] || (modality === e.modality && confidence > e.confidence)) {
      if (e.witness) (e.mergedWitnesses ??= []).push(e.witness)
      e.witness = w
      e.modality = modality
      e.confidence = confidence
    } else {
      ;(e.mergedWitnesses ??= []).push(w)
    }
  }

  /** The declared redirects, as routes that match addresses by their path (a catch-all is not one). */
  const redirectLikes = (): RouteLike[] => [...redirects.keys()].filter((at) => !at.endsWith('*')).map((at) => ({ fullPath: at, nodeId: at }))

  /**
   * The addresses a literal target stands for. A hole is any one segment, so a target with holes
   * reaches every route that is the first match for some value of them, one address per such
   * route; with none, or without holes, the address is looked up as written.
   */
  function addressesOf(value: string): string[] {
    if (!value.includes(HOLE)) return [value]
    // Redirects answer addresses like screens do, so each one that a value of the holes can match is an address too, and lands where it sends.
    const found = [...firstMatches(value, routeLikes, (v) => firstAnswer(v).route), ...firstMatches(value, redirectLikes())].map((f) => f.value)
    // The instance with a fresh value at every hole is the catch-all's when nothing declared answers it.
    const fresh = value.replaceAll(HOLE, ':param')
    if (matchAll(fresh, routeLikes).length === 0 && !redirectLikes().some((r) => matchAll(fresh, [r]).length > 0)) found.push(fresh)
    return [...new Set(found)]
  }

  /**
   * The runs of a navigation to `value` in which a `canMatch` turns the address away (G17): the
   * router then goes on to the next route that matches, so each such route is where the navigation
   * may land. One run per rejecting level, the levels rejected so far kept, until the answering
   * route has no `canMatch` above it or nothing answers.
   */
  function fallThroughs(value: string, command: boolean): { value: string; rejected: Set<Node> }[] {
    const out: { value: string; rejected: Set<Node> }[] = []
    const rejected = new Set<Node>()
    for (let n = 0; n < 10; n += 1) {
      const route = firstAnswer(value, !command, rejected).route
      const gate = route ? (levelsByNodeId.get(route.nodeId) ?? []).find((l) => l.canMatch.length > 0) : undefined
      if (!gate) break
      rejected.add(gate.obj)
      out.push({ value, rejected: new Set(rejected) })
    }
    return out
  }

  /**
   * The addresses a relative target reaches only because a parameter it keeps from its base takes
   * a literal route's value (G4, G25): the parameters among its first `keep` segments become holes,
   * and each first-match instance that lands on another route than the target as written is one.
   */
  function keptLiteralAddresses(resolved: string, keep: number): string[] {
    const segs = resolved.split('/').filter(Boolean)
    if (!segs.slice(0, keep).some((x) => x.startsWith(':'))) return []
    const pattern = '/' + segs.map((x, i) => (i < keep && x.startsWith(':') ? HOLE : x)).join('/')
    const plain = firstAnswer(resolved).route
    return [...firstMatches(pattern, routeLikes, (v) => firstAnswer(v).route).filter((f) => f.route !== plain), ...firstMatches(pattern, redirectLikes()).filter((f) => f.value !== resolved).flatMap((f) => {
      // The walk does not follow a relative redirect from an address, so its landing stands for the value.
      const r = redirects.get(f.route.fullPath)
      if (!r?.relative) return [f]
      const sent = r.to === null ? null : redirectAddress(f.value, f.route.fullPath, r.to, r.own, true)
      return sent === null ? [] : [{ ...f, value: sent }]
    })].map((f) => f.value)
  }

  /**
   * The `**` routes a target prefix reaches (G16): those that answer some address the prefix
   * stands for, that is, one of its extensions, which no route declared before them takes. A
   * route of fixed length answers none of the unboundedly many longer extensions, so only a `**`
   * or a `pathMatch: 'prefix'` redirect declared earlier whose parent path every extension passes
   * through keeps a later `**` from being reached. The `**` of a parent the prefix cannot extend
   * is not reached. A `**` screen is returned as it is, a `**` redirect as the screen it lands
   * on; one whose landing is not read, or that Angular rejects, adds its path to `unread` when the
   * reader cannot follow it, as an unread redirect that extends the prefix does.
   */
  function catchAllsReached(prefix: string, open: boolean, unread: string[]): RouteLike[] {
    const pre = segs(prefix)
    const last = open && !prefix.endsWith('/') ? pre.pop() : undefined
    const wilds = [...catchAllScreens.map((screen) => ({ at: screen.fullPath, levels: screen.levels, screen, redirect: undefined as Redirect | undefined })), ...[...redirects].filter(([at]) => at.endsWith('*')).map(([at, redirect]) => ({ at, levels: redirect.levels, screen: undefined, redirect }))]
    const base = (at: string) => segs(at).slice(0, -1)
    const extendable = (b: string[]) => b.every((seg, i) => (i < pre.length ? pre[i] === HOLE || seg.startsWith(':') || seg === pre[i] : i > pre.length || last === undefined || last === HOLE || seg.startsWith(':') || seg.startsWith(last)))
    const passes = (b: string[]) => b.length <= pre.length && b.every((seg, i) => seg.startsWith(':') || seg === pre[i])
    // A `canMatch` on the route or a level above it can turn an address away (G6), so such a route covers nothing.
    const covering = [...wilds.map((w) => ({ levels: w.levels, b: base(w.at) })), ...[...redirects].filter(([at, r]) => r.prefix && !at.endsWith('*')).map(([at, r]) => ({ levels: r.levels, b: segs(at) }))].filter((c) => !c.levels.some((l) => l.canMatch.length > 0))
    const out: RouteLike[] = []
    for (const w of wilds) {
      if (!extendable(base(w.at)) || covering.some((c) => c.levels !== w.levels && before(c.levels, w.levels) && passes(c.b))) continue
      if (w.screen) {
        out.push(w.screen)
        continue
      }
      const to = w.redirect!.to
      if (to === null) {
        unread.push(w.at)
        continue
      }
      const address = '/' + base(w.at).map((seg, i) => (i < pre.length && pre[i] !== HOLE ? pre[i]! : seg.startsWith(':') ? ':param' : seg)).join('/')
      const sent = redirectAddress(address, w.at, to, w.redirect!.own, w.redirect!.relative)
      const landed = sent === null ? undefined : land(sent, false)
      if (landed?.target) out.push(landed.target)
      else if (landed?.unread) unread.push(w.at)
    }
    return out
  }

  /**
   * Whether the router answers the address `route` stands for with `route` for some run (G4, G17):
   * its own segments, except where the prefix fixes a literal, are the best value for it, and the
   * answer is the first route that matches, or the next one when a `canMatch` turns the address away.
   * A `command` value is matched as written, a URL up to its query (G16).
   */
  function firstForSomeExtension(route: RouteLike, prefix: string, open: boolean, command: boolean): boolean {
    const pre = prefix.split('/').filter(Boolean)
    if (open && !prefix.endsWith('/')) pre.pop()
    const own = route.fullPath.split('/').filter(Boolean)
    const value = '/' + own.map((seg, i) => (i < pre.length && pre[i] !== HOLE ? pre[i]! : seg)).join('/')
    return [undefined, ...fallThroughs(value, command).map((f) => f.rejected)].some((rejected) => land(value, command, rejected).target === route)
  }

  /**
   * The screens a prefix target can reach: every declared route that extends the prefix and is
   * first for some extension of it (G16), and where
   * each redirect that extends it lands, since a redirect answers its addresses like a screen does,
   * and the `**` routes some extension of it falls to (`catchAllsReached`, which alone decides them). A redirect that extends
   * it whose landing is not read adds no screen; its path is pushed on `unread` so the site can say
   * so and draw the dynamic target, as a literal answered by such a redirect does.
   */
  function prefixCandidates(prefix: string, open: boolean, unread: string[], command: boolean): RouteLike[] {
    const out = new Map(matchPrefix(prefix, routeLikes, open).filter((r) => !r.fullPath.endsWith('*') && firstForSomeExtension(r, prefix, open, command)).map((r) => [r.nodeId, r]))
    for (const [at] of redirects) {
      if (at.endsWith('*') || matchPrefix(prefix, [{ fullPath: at, nodeId: at }], open).length === 0) continue
      const landed = land(at, false)
      if (landed.target) out.set(landed.target.nodeId, landed.target)
      else if (landed.unread) unread.push(at)
    }
    for (const wild of catchAllsReached(prefix, open, unread)) out.set(wild.nodeId, wild)
    return [...out.values()]
  }

  /**
   * The path of a `pathMatch: 'prefix'` redirect that is at or above a prefix target, or undefined.
   * Such a redirect answers every address under the prefix and sends it somewhere the reader does
   * not follow, so a site that meets one says so.
   */
  function redirectAbove(prefix: string): string | undefined {
    const pre = prefix.split('/').filter((seg) => seg !== '')
    for (const [at, r] of redirects) {
      const segs = at.split('/').filter((seg) => seg !== '')
      if (at.endsWith('*') || !r.prefix || segs.length === 0 || segs.length > pre.length) continue
      if (segs.every((seg, i) => seg.startsWith(':') || pre[i] === HOLE || seg === pre[i])) return at
    }
    return undefined
  }

  /** Whether `t` is a relative target with a leading segment, which resolves against the route that renders its holder. */
  function unbasedRelative(t: RawTarget): boolean {
    const lead = t.ti.kind === 'literal' ? t.ti.value : t.ti.kind === 'template' ? t.ti.staticPrefix : ''
    return t.relative === true && lead !== '' && !lead.startsWith('/')
  }

  /**
   * Emit the edges for one set of navigation targets fired from `from`. `note` records the
   * soundiness note for a site once, so an attributed site that fires from many screens does
   * not report the same approximation once per screen. `capMay` holds the edges at may for a
   * scope the pass is not certain of. A literal no route declares is routed to the catch-all that
   * answers it (`catchAllFor`: a `**` redirect target or a `**` screen, the root's or one under a
   * parent the literal is below) at may, never must. Every note cites
   * the target's own file when it has one: a link parsed out of an external template carries
   * the `.html` path and a line within it, and pairing that line with the component's `.ts` path
   * pointed published dead-link citations at a `.ts` line that holds no link. Each may edge passes
   * the conditions that hold it at may to `pushEdge`, which keeps them under the measurement flag.
   * A relative target is resolved against the route that renders the component holding it
   * (`holderRoute`), which on a child screen is the route above it, not the child's own. A target
   * answered by a redirect the reader does not follow is the dynamic target (with a note), and an
   * empty commands list is an edge from each screen the site is on to itself, held at may.
   */
  function emitTargets(from: string, targets: RawTarget[], file: string, noted: boolean, capMay = false, key?: string): void {
    // A relative target whose component no route on the chain renders has no base to read, so a
    // subtree anchor resolves it against the address of each screen it stands for, at may (G12, D8).
    // The shell is not split: Angular gives a shell component the root route, so its base is read (G21).
    const members = anchorMembers.get(from)
    if (members && holderRoute(from, file, key) === undefined) {
      const unbased = targets.filter(unbasedRelative)
      if (unbased.length > 0) {
        ;[...members].sort().forEach((m, i) => emitTargets(m, unbased, file, noted && i === 0, true, key))
        targets = targets.filter((t) => !unbased.includes(t))
      }
    }
    // A URL that starts with the current address is resolved against each prefix of the address each source screen displays (G29); a source with no address to read reaches the dynamic target.
    const current = targets.filter((t) => t.currentPrefix === true)
    if (current.length > 0) {
      targets = targets.filter((t) => t.currentPrefix !== true)
      const sources = from === SHELL_NODE_ID ? screenIds : anchorMembers.get(from) ?? (screenIds.has(from) ? new Set([from]) : undefined)
      if (!sources) for (const t of current) pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
      else [...sources].sort().forEach((s, i) => {
        const path = routeByNodeId.get(s)?.fullPath
        // The rest may also be dropped: a fragment or an auxiliary outlet in the address keeps the path the source shows, and a slash the parser stops at keeps a boundary prefix.
        if (path === undefined) return
        // No such URL from a screen below the root lands on the root: a slice ending at 0 keeps the rest, and `//x` parses as `/x`.
        const kept = addressPrefixes(path).filter((b) => !b.endsWith(':cut') && (b !== '/' || path.split('/').filter(Boolean).length === 0))
        emitTargets(s, current.flatMap((t) => [...addressPrefixes(path).map((base) => ({ ...t, currentPrefix: undefined, base })), ...kept.map((base) => ({ ...t, ti: { kind: 'literal' as const, value: '' }, currentPrefix: undefined, base }))]), file, noted && i === 0, capMay, key)
      })
    }
    for (const t of targets) {
      if (t.ti.kind === 'same-screen') {
        // An empty commands list keeps the address the source already displays, which is the
        // source screen itself (not the route that renders the component, which may be a
        // parent), held at may as a matter of policy. A scope stands for each screen it holds.
        const sources = from === SHELL_NODE_ID ? screenIds : anchorMembers.get(from)
        // An unplaced origin stands for screens the reader does not know, so the address it keeps is a dynamic target.
        if (!sources && !screenIds.has(from)) {
          pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
          continue
        }
        for (const src of sources ? [...sources].sort() : [from]) pushEdge(src, src, t, 'may', 0.5, null, file, ['same screen', ...(capMay ? ['attribution scope uncertain'] : []), ...conditionReasons(t)])
        continue
      }
      if (t.ti.kind === 'throws') {
        if (noted) soundiness.push({ kind: 'unresolved-target', file: t.file ?? file, loc: t.loc, detail: 'Angular rejects these commands when it builds the navigation (an outlets object before another command, or matrix parameters on the root segment), so nothing navigates' })
        continue
      }
      if (t.ti.kind === 'literal') {
        // Angular resolves a commands array against the current route only when the link is
        // a template one or the call passes `relativeTo`; without that the base is the root.
        // Either way a leading `.` or `..` is resolved — leaving it raw matches nothing.
        const rb = t.base !== undefined ? { base: t.base, known: true } : t.relative ? relativeBase(from, file, key) : undefined
        const base = rb ? rb.base : '/'
        // A URL is parsed as navigateByUrl parses it; a command keeps every character but the slash.
        const parsed = t.url ? urlPath(t.ti.value) : { path: t.ti.value, aux: false }
        if (parsed === null) continue
        // A URL built on the current address keeps `.` and `..` as segments, as navigateByUrl does: it is joined, not resolved.
        const resolved = t.base !== undefined ? (parsed.path === '' ? t.base : `${t.base === '/' ? '' : t.base}/${parsed.path}`) : resolveRelativeTarget(parsed.path, base)
        // A relative target resolves against the route of the component that holds the site; where no screen on the chain renders that component, the base is not known.
        const baseUnknown = !parsed.path.startsWith('/') && (t.baseUnknown === true || (t.relative === true && rb?.known !== true))
        // Angular throws on a command that climbs above the root, so the navigation never runs.
        if (t.relative === true && t.base === undefined && !baseUnknown && climbsAboveRoot(parsed.path, base)) {
          if (noted) soundiness.push({ kind: 'relative-above-root', file: t.file ?? file, loc: t.loc, detail: `relative target "${parsed.path.replaceAll(HOLE, ':param')}" climbs above the root from ${base}, which Angular rejects (NG04005), so it navigates nowhere` })
          continue
        }
        // A pattern that keeps no static segment once resolved, such as a hole below the root, fixes nothing: the dynamic target (G2).
        if (t.ti.holes === true && !hasStaticSegment(resolved)) {
          pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
          if (noted) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `fully dynamic navigation target (event ${t.event})` })
          continue
        }
        /** Only the wildcard-redirect note is kept once per site, because the catch-all's address comes last among a hole target's addresses, where the `vi === 0` test of the other notes never reaches. */
        let wildNoted = false
        const keptHoles = t.relative === true && !baseUnknown ? keptLiteralAddresses(resolved, keptSegments(parsed.path, base)) : []
        const addresses = [...addressesOf(resolved), ...keptHoles]
        const falls = addresses.flatMap((value) => fallThroughs(value, t.url !== true))
        // A hole may take a value that only a route after a rejecting `canMatch` answers (G17), so its first matches are found again under each rejection.
        const holeFalls = resolved.includes(HOLE) ? falls.flatMap(({ rejected }) => firstMatches(resolved, routeLikes, (v) => firstAnswer(v, t.url === true, rejected).route).map((f) => ({ value: f.value, rejected }))) : []
        const runs = [...addresses.map((value) => ({ value, rejected: undefined as Set<Node> | undefined })), ...falls, ...holeFalls]
        for (const [vi, { value, rejected }] of runs.entries()) {
          const landed = land(value, t.url !== true, rejected)
          // An address a redirect answers is declared wherever the redirect sends it, so it is not the catch-all's.
          if (!landed.target && landed.unread) {
            if (noted && vi === 0) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `literal target "${value}" is answered by a redirect the reader does not follow, so where it lands is not read` })
            if (vi === 0) pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
            continue
          }
          let target = landed.target
          // A target no route declares is not nowhere: a `**` route catches it. Either it sends
          // it on (`redirectTo`) or it answers it itself with a catch-all screen (`component`,
          // mifos's and alfresco's NotFound page). The destination is real, but the author almost
          // certainly did not mean to go there, so the edge is held at may and the note says what
          // happened. Following only the redirect flavour left every unmatched literal in an
          // application with a component catch-all reported as reaching nothing.
          let viaWildcard = false
          // The wildcard edge is where Angular actually goes, so it is drawn whatever the state
          // of the route set; what the route set changes is the CLAIM. A gate on the unreadable
          // count was wrong twice over: one unreadable path in an unrelated module withheld a
          // sound edge across the whole application, and it never fired for an application whose
          // route set is complete, which is where the claim mattered most. The note carries both
          // facts instead, once per site.
          if (!target) {
            const wild = catchAllFor(value)
            // A catch-all whose redirect is not read answers the address somewhere unknown, as any redirect not read does.
            if (wild?.redirect && wild.redirect.to === null) {
              if (noted && vi === 0) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `literal target "${value}" matches no declared route and the wildcard route${wild.at === '*' ? '' : ` at ${wild.at}`} redirects it where the reader does not follow, so where it lands is not read` })
              if (vi === 0) pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
              continue
            }
            const wildcardRedirect = wild?.redirect?.to
            const sent = wild?.redirect && wildcardRedirect ? redirectAddress(value, wild.at, wildcardRedirect, wild.redirect.own, wild.redirect.relative) : null
            target = !wild ? null : wild.screen ?? (sent === null ? null : firstAnswer(sent).route)
            viaWildcard = target !== null
            if (viaWildcard && noted && !wildNoted) {
              wildNoted = true
              const caveat = unreadableText ? `, though ${unreadableText}, so it is not claimed that no such route exists` : ''
              // The note records the SITE, and it is recorded whether or not a distinct edge
              // results: `pushEdge` dedupes on (from, to, event, guard), so a catch-all that
              // lands on a screen the same template already links to merges into that edge and
              // contributes only a witness. The site is still a link to an address the
              // application does not declare, which is what the note is for and what the
              // dead-link census counts -- it counts sites, never edges.
              // The target must stay the first double-quoted string: a generator reads it from here.
              const answer = typeof wildcardRedirect === 'string' ? `redirects it to ${wildcardRedirect}` : 'answers it with its own catch-all screen'
              const assumed = baseUnknown ? ', resolved against a base the reader could not fix' : ''
              const where = wild!.at === '*' ? '' : ` at ${wild!.at}`
              // A hole target reaches declared routes for some values of its holes; only the instance where every hole takes an undeclared value is the catch-all's.
              const instance = resolved.includes(HOLE) ? ', the instance where every hole takes a value no route declares,' : ''
              soundiness.push({ kind: 'wildcard-redirect', file: t.file ?? file, loc: t.loc, detail: `literal target "${value}"${instance} matches no declared route${assumed} and the wildcard route${where} ${answer}${caveat}` })
            }
          }
          if (!target) {
            // Only the first address: an all-fresh instance of a hole target that reaches a declared route matches nothing, and that is no dead link.
            if (noted && vi === 0) soundiness.push({ kind: 'unresolved-target', file: t.file ?? file, loc: t.loc, detail: `literal target "${value}" matches no declared route${baseUnknown ? ', resolved against a base the reader could not fix' : ''}` })
            continue
          }
          const conservativeRun = runningGuards(undefined, target.nodeId, 0, 0, landed.tried)
          const conservative = gateFromGuards(conservativeRun.guards)
          // A command resolved against the source's own route keeps the segments it does not climb
          // out of, matrix parameters and all; an absolute one, a URL, and an address a redirect
          // rewrote keep none.
          const preserved = t.relative === true && !baseUnknown && !landed.redirected ? keptSegments(parsed.path, base) : 0
          const verbatim = t.ti.kind === 'literal' && t.ti.matrix === true ? Math.max(0, preserved - 1) : preserved
          noteGuards(conservative, pathByNodeId.get(target.nodeId) ?? target.nodeId, soundiness, seenAsyncGuards)
          // The shell and a scope anchor stand for many screens, the destination possibly among them.
          const members = from === SHELL_NODE_ID ? screenIds : anchorMembers.get(from)
          // A URL naming an auxiliary outlet fails whole when that outlet's route does not match,
          // which is not read; an address several declared routes or a redirect can answer goes to
          // whichever Angular meets first, which the matcher does not decide.
          const commonWhy = [
            ...(capMay ? ['attribution scope uncertain'] : []),
            ...(viaWildcard ? ['catch-all'] : []),
            ...(baseUnknown ? ['relative base unknown'] : []),
            ...(parsed.aux || t.ti.aux === true ? ['auxiliary outlet'] : []),
            ...(landed.ambiguous ? ['ambiguous address'] : []),
            ...conditionReasons(t),
            ...(t.ti.holes === true || keptHoles.includes(value) ? ['target has holes'] : []),
            ...(rejected ? ['canMatch rejects'] : []),
            ...(t.ti.mayChange === true ? [MAY_CHANGE] : []),
          ]
          const common = commonWhy.length > 0
          /**
           * The edge as drawn from one screen. A guard that runs on this navigation, or a resolver it
           * awaits, holds it at may; so does a navigation to the address the screen already displays,
           * which the router ignores or follows only when a parameter or the query differs, and a
           * screen that is never displayed at its own address because a redirect answers it.
           */
          const verdict = (src: string | undefined) => {
            const run = runningGuards(src, target.nodeId, preserved, verbatim, landed.tried)
            const gate = gateFromGuards(run.guards)
            // A measurement switch, not a product option: the measurement counts what would be must if
            // every guard that runs let the navigation through. The guard text stays on the edge.
            const gated = gate.guarded && process.env.UIGRAPH_IGNORE_GUARDS !== '1'
            const why = [
              ...commonWhy,
              ...(gated ? ['guard'] : []),
              ...(run.resolves ? ['resolver'] : []),
              ...(src === target.nodeId ? ['same screen'] : []),
              ...(src !== undefined && hidden(src) ? ['hidden by redirect'] : []),
            ]
            const may = why.length > 0
            return { modality: may ? 'may' as const : 'must' as const, confidence: gate.guarded ? gate.confidence : may ? 0.5 : 1, guardText: gate.guarded ? gate.guardTexts.join(',') : null, why }
          }
          if (members && !common) {
            // Each screen the edge stands for gets its own verdict; the edge stays one anchored edge
            // only when they all agree and the destination is not among them.
            const each = [...members].sort().map((m) => ({ m, v: verdict(m) }))
            const first = each[0]?.v
            if (first && !members.has(target.nodeId) && each.every(({ v }) => v.modality === first.modality && v.guardText === first.guardText)) {
              pushEdge(from, target.nodeId, t, first.modality, first.confidence, first.guardText, file, each.flatMap(({ v }) => v.why))
            } else {
              for (const { m, v } of each) pushEdge(m, target.nodeId, t, v.modality, v.confidence, v.guardText, file, v.why)
            }
            continue
          }
          if (members) {
            // Held at may for a reason every screen shares, so one anchored edge says it for all of them.
            pushEdge(from, target.nodeId, t, 'may', conservative.guarded ? conservative.confidence : 0.5, conservative.guarded ? conservative.guardTexts.join(',') : null, file, [
              ...commonWhy,
              ...(conservative.guarded && process.env.UIGRAPH_IGNORE_GUARDS !== '1' ? ['guard'] : []),
              ...(conservativeRun.resolves ? ['resolver'] : []),
            ])
            continue
          }
          const v = verdict(levelsByNodeId.has(from) ? from : undefined)
          pushEdge(from, target.nodeId, t, v.modality, v.confidence, v.guardText, file, v.why)
        }
      } else if (t.ti.kind === 'template') {
        const resolvedPrefix = resolveRelativeTarget(t.ti.staticPrefix, t.relative ? relativeBase(from, file, key).base : '/')
        // Resolving a relative prefix drops its trailing slash, which says whether the tail continues the last segment.
        const prefix = t.ti.staticPrefix.endsWith('/') && !resolvedPrefix.endsWith('/') ? resolvedPrefix + '/' : resolvedPrefix
        // A prefix with no static segment fixes nothing, so the site is the dynamic target.
        if (!hasStaticSegment(prefix)) {
          pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
          if (noted) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `fully dynamic navigation target (event ${t.event})` })
          continue
        }
        const unread: string[] = []
        const cands = prefixCandidates(prefix, t.ti.concat === true, unread, t.url !== true)
        for (const at of unread) {
          if (noted) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `target prefix "${prefix.replaceAll(HOLE, ':param')}" extends a redirect at "${at}" the reader does not follow, so where it lands is not read` })
        }
        const above = redirectAbove(prefix)
        if (unread.length > 0 || above !== undefined) pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
        if (noted && above !== undefined) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `target prefix "${prefix.replaceAll(HOLE, ':param')}" is answered by a redirect at "${above}" the reader does not follow, so where it lands is not read` })
        if (noted) soundiness.push({ kind: 'over-approximation', file: t.file ?? file, loc: t.loc, detail: `non-literal target prefix "${prefix.replaceAll(HOLE, ':param')}" over-approximated to ${cands.length} route(s)` })
        for (const cand of cands) {
          const gate = gateFromGuards(runningGuards(undefined, cand.nodeId).guards)
          noteGuards(gate, pathByNodeId.get(cand.nodeId) ?? cand.nodeId, soundiness, seenAsyncGuards)
          const guardText = gate.guarded ? gate.guardTexts.join(',') : null
          pushEdge(from, cand.nodeId, t, 'may', gate.guarded ? Math.min(gate.confidence, 0.5) : 0.5, guardText, file, ['over-approximated target', ...(t.ti.aux === true ? ['auxiliary outlet'] : []), ...conditionReasons(t), ...(t.ti.mayChange === true ? [MAY_CHANGE] : []), ...(gate.guarded ? ['guard'] : [])])
        }
      } else if (t.ti.kind === 'aux-outlet') {
        // Commands that name only auxiliary outlets leave the primary outlet where it is, so
        // there is no transition of it to draw. No note either: declaring a loss where there is
        // none is the error the other direction.
        continue
      } else {
        // A target only the run time knows — a value from the backend, a history entry — still
        // leaves a screen by an event. Record it as an edge into that screen's unknown sink
        // rather than dropping it: the transition is then accounted for and auditable, the
        // graph does not claim a destination it cannot know, and `verify` has somewhere to
        // start. Core counts a `u_<screen>` sink as frontier, never as a resolved transition.
        pushEdge(from, unknownSink(from), t, 'unknown', 0, null, file)
        if (noted) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `fully dynamic navigation target (event ${t.event})` })
      }
    }
  }

  /**
   * The router calls in the class code of `cls` and its file, held at may when the component's own
   * template is unread (not a literal, or a text that does not compile): the reader cannot show that
   * Angular creates such a component, so what its own code does is no certain navigation.
   */
  function withOwnTemplateRead(cls: ClassDeclaration | undefined, ts: RawTarget[]): RawTarget[] {
    if (!cls || ts.length === 0 || !hasAngularDecorator(cls, 'Component')) return ts
    const tpl = inlineTemplate(cls.getSourceFile(), cls)
    return tpl && !parsedTemplate(tpl.text).unread ? ts : conditionally(ts, 'template not readable')
  }

  /**
   * The router calls in the class code of `cls`, held at may when the class extends something the
   * reader cannot bring back to a class ({@link baseUnread}): the unread base may run a later
   * constructor step or hook that navigates, which would cancel any of them.
   */
  function withBaseRead(cls: ClassDeclaration | undefined, ts: RawTarget[]): RawTarget[] {
    return cls && ts.length > 0 && baseUnread(cls) ? conditionally(ts, 'base class not read') : ts
  }

  /** The targets held conditional for `reasons`, which join any condition each already carries so the measurement flag can name them all. */
  function conditionally(ts: RawTarget[], ...reasons: string[]): RawTarget[] {
    return ts.map((t) => ({ ...t, conditional: true, why: [...(t.why ?? []), ...reasons] }))
  }

  /** The conditions that make a target conditional, as the measurement flag names them: none when it is not, a bare 'conditional' when its source recorded no reason. */
  function conditionReasons(t: RawTarget): string[] {
    return t.conditional === true ? (t.why?.length ? t.why : ['conditional']) : []
  }

  /** The `u_<screen>` sink that holds the targets only the run time knows, minted on demand. */
  const sinks = new Set<string>()
  function unknownSink(from: string): string {
    const id = `u_${from}`
    if (!sinks.has(id)) {
      sinks.add(id)
      nodes.push({ id, route: null, componentPath: null, label: `dynamic target from ${pathByNodeId.get(from) ?? from}`, kind: 'unknown' })
    }
    return id
  }

  /**
   * The targets of a class a route or a layout names, held at may unless the reader shows it is a
   * component: the router creates only components, so a directive, an undecorated class or a class
   * the reader could not resolve runs no certain navigation there.
   */
  const asRouted = (cls: ClassDeclaration | undefined, ts: RawTarget[]): RawTarget[] => {
    const why = routedWhy(cls)
    return why === null ? ts : conditionally(ts, why)
  }
  /** Why the class a route or a layout names (`RouteInfo.componentClass`: the named class, never another of its file) earns no must, or null when the reader shows it is a component. */
  const routedWhy = (cls: ClassDeclaration | undefined): string | null =>
    !cls ? 'routed class not read' : !hasAngularDecorator(cls, 'Component') ? 'routed class is not a component' : null


  // The attribution is read before any site is emitted: which component owns a helper of its file depends on who calls it.
  const layer = process.env.UIGRAPH_SCOPE_LAYERS
  const attributed = opts.attribution ? attributeScopes(project.getSourceFiles(), routes, projectDir,
    layer === 'owned' || layer === 'nesting' || layer === 'rooted' || layer === 'outlet' || layer === 'class' ? layer : 'full', hiddenAbove) : undefined
  // A guard runs on the routes whose chain names it, so its scope is their screens: the route that
  // names it, and every screen below a componentless or layout route that does (the stand-in for
  // the guard relation T). A factory call in the list (`guard()`) names the function it calls. The
  // stand-in is keyed by the declaration of the guard, not by its file: two guards of one file do
  // not share screens. A guard class runs the members it inherits, so its base classes take its screens.
  // A resolver runs as the router enters the route that names it, so it takes the same screens.
  const guardScreens = new Map<string, Set<string>>()
  for (const r of routes) {
    for (const level of r.levels) {
      const named = [...level.canActivate, ...level.canActivateChild, ...level.canMatch, ...level.canLoad.filter((g) => onLazyRoute(g, level.obj)), ...level.canDeactivate].flatMap((g) => guardPlacement.get(g) ?? [guardExpr.get(g)])
      for (const gd of [...named, ...resolversOf(level.obj)].flatMap((x) => definingDecls(x)).flatMap(withBases)) {
        const id = statementId(gd)
        const set = guardScreens.get(id) ?? new Set<string>()
        set.add(r.nodeId)
        guardScreens.set(id, set)
      }
    }
  }

  /**
   * Whether the module-level declaration that holds `t` runs elsewhere than on the components of
   * `sf`: no code of the file calls it, and the call graph has a caller of it in another file or
   * a route names it as a guard or resolver. It then runs where those callers and routes say.
   */
  const runsElsewhere: RunsElsewhere = (sf, t) => {
    const at = t.member === undefined ? siteNode(sf, t) : undefined
    if (!at || !attributed) return false
    const id = statementId(at)
    const callers = [...(attributed.memberCallers.get(id) ?? [])]
    if (callers.some((k) => k.slice(0, k.lastIndexOf('#')) === sf.getFilePath())) return false
    return callers.length > 0 || (attributed.standIns && guardScreens.has(id))
  }
  for (const route of routes) {
    if (!route.componentFile) {
      soundiness.push({ kind: 'unresolved-component', detail: `route ${route.fullPath} has no resolvable component file` })
      continue
    }
    const file = relative(projectDir, route.componentFile.getFilePath())
    // In controls mode every template routerLink is anchored to the link control that
    // fires it (below), so the screen-level copy would be an undrivable duplicate.
    const cls = route.componentClass
    // A base class of the component's own file holds members the component inherits: they are the component's, but never must.
    const read = [...(opts.controls ? [] : templateTargets(route.componentFile, projectDir, cls)), ...withBaseRead(cls, withOwnTemplateRead(cls, ownRouterTargets(route.componentFile, cls, false, runsElsewhere))), ...conditionally(ownRouterTargets(route.componentFile, cls, true), 'inherited member')]
    // Metadata that is not a shown form may give a template and members other than the ones read, so none of its sites earns must.
    const targets = asRouted(cls, cls && !plainComponent(cls) ? conditionally(read, 'metadata not readable') : read)
    const hiddenBy = hiddenWhy(route, routeComponentKey(route))
    emitTargets(route.nodeId, hiddenBy !== null ? conditionally(targets, hiddenBy) : targets, file, true, false, routeComponentKey(route))
  }

  if (opts.attribution) {
    // A measurement switch, not a product option: the attribution ablation extracts each of its
    // mechanisms on the same corpus, and `all` is the all-screens ceiling beside them. Unset, or
    // set to anything else, means the full analysis, which is the only configuration shipped.
    const layers = process.env.UIGRAPH_SCOPE_LAYERS
    // The all-screens ceiling the ablation measures: the full analysis, and every site it reads but no rule places goes to the shell (every screen).
    const allScreens = layers === 'all'
    /**
     * At the all-screens level, emit `ts` of `file` from the shell at may; a relative target, whose base
     * is the route that renders its holder and so unknown here, is resolved against each screen instead.
     * `key` names the holder, which no route renders, so no route of the same file lends it a base.
     */
    const emitEverywhere = (ts: RawTarget[], file: string, key: string): void => {
      const unbased = ts.filter(unbasedRelative)
      ;[...screenIds].sort().forEach((m, i) => emitTargets(m, unbased, file, i === 0, true, key))
      const before = edges.length
      emitTargets(SHELL_NODE_ID, ts.filter((t) => !unbased.includes(t)), file, true, true, key)
      shellEdges += edges.length - before
    }
    const scopes = attributed!
    soundiness.push(...scopes.notes)
    /** The links and router calls of a component of `sf` (`cls`, or every component of a file that is a layout) and of the classes it owns, held at may when the component's metadata is not a shown form ({@link plainComponent}). */
    const targetsOf = (sf: SourceFile, cls?: ClassDeclaration): RawTarget[] => {
      const read = [...templateTargets(sf, projectDir, cls), ...withBaseRead(cls, withOwnTemplateRead(cls, ownRouterTargets(sf, cls, false, runsElsewhere)))]
      return cls && !plainComponent(cls) ? conditionally(read, 'metadata not readable') : read
    }
    // Anchors: a set of screens that is exactly subtree(r) gets one scope node, and the
    // edge is stored once there instead of once per screen (expanded on query).
    const anchors = new Map<string, string>()
    const anchorNode = (root: string): string => {
      let id = anchors.get(root)
      if (!id) {
        id = `n_scope_subtree__${root}`
        anchors.set(root, id)
        const members = [root, ...[...scopes.subtreeOf.get(root)!].filter((m) => m !== root).sort()]
        anchorMembers.set(id, new Set(members))
        anchorRoot.set(id, root)
        nodes.push({ id, route: null, componentPath: null, label: `subtree of ${pathByNodeId.get(root) ?? root}`, kind: 'scope', scope: { kind: 'subtree', root, members } })
      }
      return id
    }
    const emitOver = (screens: Set<string>, ts: RawTarget[], file: string, key: string): void => {
      const root = subtreeAnchor(screens, scopes.subtreeOf)
      if (root) {
        emitTargets(anchorNode(root), ts, file, false, false, key)
        return
      }
      for (const s of [...screens].sort()) emitTargets(s, ts, file, false, false, key)
    }
    // A route component's template is also rendered on every descendant screen (its outlet):
    // its scope is subtree(r). A layout's is the screens it wraps. On a screen where an outlet
    // above it is conditional, it is rendered only on some executions, as on its own screen.
    for (const [f, extra] of scopes.descendantsOfRouteComponent) {
      // Every key here is a class a route or a layout names; nested directives go through the screensOf loop.
      const { sf, cls } = scopes.routed.get(f)!
      const file = sf.getFilePath()
      const own = routes.filter((r) => r.componentFile && routeComponentKey(r) === f).map((r) => r.nodeId)
      const all = [...new Set([...own, ...extra])]
      const unsure = new Set(all.filter((s) => hiddenAbove(routeByNodeId.get(s)!, f)))
      const sure = new Set(all.filter((s) => !unsure.has(s)))
      const ts = asRouted(cls, targetsOf(sf, cls))
      if (sure.size > 0) emitOver(sure, ts, relative(projectDir, file), f)
      if (unsure.size > 0) emitOver(unsure, conditionally(ts, ...new Set([...unsure].map((s) => hiddenWhy(routeByNodeId.get(s)!, f)!))), relative(projectDir, file), f)
    }
    // Components rendered inside screens: anchored at a subtree when their screen set is one,
    // otherwise one edge per screen that renders them.
    // On a screen where the component is mounted only under a template condition, every site
    // in it runs only on some executions, however unconditional it is in its own template.
    for (const [f, screens] of scopes.screensOf) {
      const c = scopes.components.get(f)
      if (!c) continue
      const ts = targetsOf(c.sf, c.cls)
      if (ts.length === 0) continue
      const firm = scopes.firmScreensOf.get(f) ?? new Set<string>()
      const sure = new Set([...screens].filter((x) => firm.has(x)))
      const unsure = new Set([...screens].filter((x) => !firm.has(x)))
      if (sure.size > 0) emitOver(sure, ts, relative(projectDir, c.file), f)
      if (unsure.size > 0) emitOver(unsure, conditionally(ts, 'mounted under a template condition'), relative(projectDir, c.file), f)
    }
    // The application shell: anchored once at a scope node, expanded on query.
    let shellEdges = 0
    for (const f of [...scopes.shell].sort()) {
      const c = scopes.components.get(f)
      if (!c) continue
      const before = edges.length
      const ts = targetsOf(c.sf, c.cls)
      emitTargets(SHELL_NODE_ID, scopes.firmShell.has(f) ? ts : conditionally(ts, 'mounted under a template condition'), relative(projectDir, c.file), true)
      shellEdges += edges.length - before
    }
    for (const f of [...scopes.indirectShell].sort()) {
      const c = scopes.components.get(f)
      if (!c) continue
      const before = edges.length
      emitTargets(SHELL_NODE_ID, targetsOf(c.sf, c.cls), relative(projectDir, c.file), true, true)
      shellEdges += edges.length - before
    }
    if (scopes.indirectShell.size) soundiness.push({ kind: 'indirect-shell', detail: `${scopes.indirectShell.size} component(s) treated as shell without a visible mounting route; their edges are capped at may` })
    // Navigation in a class that is not a component (a service, facade or store) fires on
    // behalf of whatever calls the member that holds it, so its scope is the join over the
    // screens of those callers, which the call graph gives. Where the call graph reaches no
    // caller, the join is taken over every component that injects the class, which can be wider
    // than the real scope. A member a caller the graph cannot see also reaches (a constructor the
    // injector runs, a guard, an interceptor) runs where that caller does, too, whether the graph
    // places the member or not, and the caller is placed the way an unreached member is: by the
    // join of its own file; an HTTP interceptor or the ErrorHandler the application registers runs for
    // the whole application, so the member it calls is at top. A caller nothing injects and no route
    // names still runs somewhere the graph cannot name (an app initializer, a binding's implementation, a
    // service only another service injects), so it falls back to this class's own join, and to
    // top where the shell injects this class, as before the caller's own join was read. The calls
    // on the way carry conditions the analysis does not follow, so the edges are capped at may. A
    // class nothing reaches has no scope at all and is reported.
    const componentFiles = new Set([...scopes.components.values()].map((c) => c.file))
    // An HTTP interceptor or the application's ErrorHandler runs for the whole application, as an effect does.
    const appWide = scopes.standIns ? appWideDecls(project) : new Set<string>()
    // A layout is placed by the screens it wraps, which a level below `outlet` withholds; there it has no screen at all.
    const placed = new Set<string>([...scopes.screensOf.keys(), ...scopes.shell, ...scopes.indirectShell, ...scopes.descendantsOfRouteComponent.keys(), ...routes.flatMap((r) => (r.componentFile ? [routeComponentKey(r)] : []))])
    for (const sf of project.getSourceFiles()) {
      const f = sf.getFilePath()
      if (/\.(spec|test|stories)\.ts$/.test(f)) continue
      const holdsComponent = componentFiles.has(f)
      const { owns, viaHelper } = holdsComponent ? siteOwner(sf, undefined, runsElsewhere) : { owns: () => false, viaHelper: () => false }
      /** Whether the call graph places the member that holds `t`, on screens or at the shell. */
      const graphPlaces = (t: RawTarget) => t.member !== undefined && ((scopes.memberScreens.get(`${f}#${t.member}`)?.size ?? 0) > 0 || scopes.memberTop.has(`${f}#${t.member}`))
      /** The id of the declaration of this file that holds the call `t`. */
      const ownerOf = (t: RawTarget) => {
        const at = siteNode(sf, t)
        return at ? statementId(at) : f
      }
      /** Whether the call graph reaches the module-level declaration that holds `t`, a site outside every class: from a placed member, or from a caller it cannot see. */
      const graphReaches = (t: RawTarget) => {
        const key = t.member === undefined ? ownerOf(t) : undefined
        return key !== undefined && ((scopes.memberScreens.get(key)?.size ?? 0) > 0 || scopes.memberTop.has(key) || (scopes.memberUnseen.get(key)?.size ?? 0) > 0)
      }
      // In a component's file the component paths place what the components own; any other class is a class of its own, and so is a component class a subclass inherits from, or one no route places that the call graph reaches, which also run on the screens that reach them. A module-level function runs where its callers do, in whatever file they are.
      const ts = routerCallTargets(sf).filter((t) => {
        const cls = siteClass(t)
        if (!holdsComponent) return true
        if (cls === undefined) return !owns(t) || graphReaches(t)
        if (!owns(t)) return !viaHelper(t)
        const decl = sf.getClass(cls)
        return decl !== undefined && isDecorated(decl) && graphPlaces(t) && (derivedClassesOf(decl).length > 0 || !placed.has(componentKey(decl)))
      })
      if (ts.length === 0) continue
      const file = relative(projectDir, f)
      // An NgRx effect is registered with the store for the lifetime of the application, so it
      // can fire on any screen: its scope is top, the same place the shell sits. So is the
      // declaration the application registers as an interceptor or its ErrorHandler, and no other of its file.
      const isEffect = isEffectFile(sf)
      const wide = scopes.standIns && (isInsideDir(f, projectDir) || scopes.registeredEffects.has(f)) ? ts.filter((t) => isEffect || appWide.has(ownerOf(t))) : []
      if (wide.length > 0) {
        const before = edges.length
        emitTargets(SHELL_NODE_ID, wide, file, true, true)
        shellEdges += edges.length - before
      }
      const here = ts.filter((t) => !wide.includes(t))
      if (here.length === 0) continue
      // The call graph places what it reaches, member by member; the rest falls to the join below.
      // A member some caller the graph cannot see also reaches runs wherever that caller's join says, too.
      // The note of a site is recorded on the first screen it is emitted from, once however many follow.
      /** The call-graph key of what holds the call `t`: its class member, or the module-level declaration it is written in. */
      const keyOf = (t: RawTarget) => (t.member !== undefined ? `${f}#${t.member}` : ownerOf(t))
      /** The file of the declaration `id` ({@link statementId}). */
      const fileOf = (id: string) => id.slice(0, id.lastIndexOf('#'))
      /** The screens the class join of the declaration `id` gives: the components that inject the classes of its file, and the routes that name it as a guard. */
      const joinOf = (id: string) => [...(scopes.serviceScreens.get(fileOf(id)) ?? []), ...(scopes.standIns ? guardScreens.get(id) ?? [] : [])]
      const joinTop = scopes.serviceShell.has(f)
      /** The screens the class join gives the call `t`: the components that inject the classes of this file, and the routes that name as a guard the declaration that holds it. A module-level function the call graph reaches runs where its callers do, so it takes the routes that name it and nothing of the file's classes. */
      const joinScreens = (t: RawTarget) => new Set(graphReaches(t) ? (scopes.standIns ? guardScreens.get(ownerOf(t)) ?? [] : []) : joinOf(ownerOf(t)))
      /** The ids of the declarations of the callers the graph cannot see that reach the member holding `t`. */
      const unseenFrom = (t: RawTarget) => [...(scopes.memberUnseen.get(keyOf(t)) ?? [])]
      /** Whether the call graph gives the member holding `t` at least one screen. */
      const placedAt = (t: RawTarget) => (scopes.memberScreens.get(keyOf(t))?.size ?? 0) > 0
      /** Whether nothing places the unseen caller `g`: the shell injects none of the classes of its file, no component injects them, no route names it as a guard and no call in the graph reaches it. */
      const unplacedCaller = (g: string) => !scopes.serviceShell.has(fileOf(g)) && joinOf(g).length === 0 && !scopes.memberCalled.has(g)
      /** The screens the unseen callers of the member holding `t` add: each caller's own join, or this class's join for a caller nothing places. */
      const unseenScreens = (t: RawTarget) => unseenFrom(t).flatMap((g) => (unplacedCaller(g) ? [...joinScreens(t)] : joinOf(g)))
      /** Whether an unseen caller of the member holding `t` runs on every screen: it is an interceptor or the ErrorHandler, the shell injects its class, or nothing places it and the shell injects this one. */
      const unseenTop = (t: RawTarget) => unseenFrom(t).some((g) => appWide.has(g) || scopes.serviceShell.has(fileOf(g)) || (joinTop && unplacedCaller(g)))
      const atTop = here.filter((t) => scopes.memberTop.has(keyOf(t)) || unseenTop(t))
      const byMember = here.filter((t) => !atTop.includes(t) && placedAt(t))
      if (atTop.length > 0) {
        const before = edges.length
        emitTargets(SHELL_NODE_ID, atTop, file, true, true)
        shellEdges += edges.length - before
      }
      for (const t of byMember) {
        const own = scopes.memberScreens.get(keyOf(t))!
        // A module-level function keeps the screens of the routes that name it as a guard beside those of its callers.
        const screens = new Set([...own, ...unseenScreens(t), ...(t.member === undefined ? joinScreens(t) : [])])
        for (const [i, s] of [...screens].sort().entries()) emitTargets(s, [t], file, i === 0, true)
      }
      const rest = here.filter((t) => !atTop.includes(t) && !byMember.includes(t))
      if (rest.length === 0) continue
      const shellRest = joinTop ? rest.filter((t) => !graphReaches(t)) : []
      if (shellRest.length > 0) {
        const before = edges.length
        emitTargets(SHELL_NODE_ID, shellRest, file, true, true)
        shellEdges += edges.length - before
      }
      const placedRest = rest.filter((t) => !shellRest.includes(t))
      const lost = placedRest.filter((t) => joinScreens(t).size === 0 && unseenScreens(t).length === 0)
      if (allScreens && lost.length > 0) emitEverywhere(lost, file, `${f}#unplaced`)
      if (lost.length > 0 && !allScreens) {
        // An effect that reaches here is unplaced, not known to be unused.
        const inFunction = lost.filter((t) => t.member === undefined).length
        if (!isEffect && inFunction > 0) soundiness.push({ kind: 'unattributed-non-component', file, detail: `${inFunction} navigation call(s) in a function nothing the call graph reads calls or names; its scope is empty` })
        const where = !isEffect ? 'a class nothing in the application injects; its scope is empty'
          : isInsideDir(f, projectDir) || scopes.registeredEffects.has(f) ? 'an NgRx effect; the shell stand-in for dispatch applies only at the full attribution level, so its scope could not be placed'
          : 'an NgRx effect outside the application directory that no file of the application registers by name; its scope could not be placed'
        const inClass = isEffect ? lost.length : lost.length - inFunction
        if (inClass > 0) soundiness.push({ kind: 'unattributed-non-component', file, detail: `${inClass} navigation call(s) in ${where}` })
      }
      for (const t of placedRest) {
        const screens = new Set([...joinScreens(t), ...unseenScreens(t)])
        for (const [i, s] of [...screens].sort().entries()) emitTargets(s, [t], file, i === 0, true)
      }
    }
    if (shellEdges > 0 && edges.some((e) => e.from === SHELL_NODE_ID)) nodes.push({ id: SHELL_NODE_ID, route: null, componentPath: null, label: 'application shell (every screen)', kind: 'scope', scope: { kind: 'top' } })

    // An edge needs both ends. The `u_<screen>` sink supplies a destination the run time owns;
    // this supplies a SOURCE the analysis could not place. A component that no route renders
    // and that nothing reaches from a routed component has no screen set, so until now its
    // navigation left no trace at all — even when its destination was perfectly readable.
    // Anchoring it at an unplaced origin keeps the destination, says plainly that the source
    // is unknown, and holds the edges at may.
    for (const [f, c] of scopes.components) {
      if (placed.has(f)) continue
      // A member a subclass inherits is placed on the subclass's screens by the call graph, and is no unplaced origin.
      const ts = [...templateTargets(c.sf, projectDir, c.cls), ...ownRouterTargets(c.sf, c.cls, false, runsElsewhere).filter((t) => t.member === undefined || !((scopes.memberScreens.get(`${c.file}#${t.member}`)?.size ?? 0) > 0 || scopes.memberTop.has(`${c.file}#${t.member}`)))]
      if (ts.length === 0) continue
      const file = relative(projectDir, c.file)
      if (allScreens) {
        emitEverywhere(ts, file, f)
        continue
      }
      // Two unplaced components of one class name in different files keep separate origins (SCOPE-13).
      const named = `o_${c.className ?? file.replace(/[^\w]/g, '_')}`
      const id = nodes.some((n) => n.id === named && n.componentPath !== file) ? `${named}__${file.replace(/[^\w]/g, '_')}` : named
      if (!nodes.some((n) => n.id === id)) {
        nodes.push({ id, route: null, componentPath: file, label: `unplaced origin: ${c.className ?? file}`, kind: 'unknown' })
      }
      emitTargets(id, ts, file, true, true)
    }
    // At the all-screens level the unplaced-component loop above can create the shell's first edge.
    if (allScreens && !nodes.some((n) => n.id === SHELL_NODE_ID) && edges.some((e) => e.from === SHELL_NODE_ID)) nodes.push({ id: SHELL_NODE_ID, route: null, componentPath: null, label: 'application shell (every screen)', kind: 'scope', scope: { kind: 'top' } })
  }

  if (opts.controls) {
    for (const route of routes) {
      if (!route.componentFile) continue
      const sf = route.componentFile
      const file = relative(projectDir, sf.getFilePath())
      const owner = route.componentClass
      const controls = readingTemplateOf(owner, () => parseControls(sf))

      // Assign nth per identical selector so each control's id is stable AND unique.
      const nthBySig = new Map<string, number>()
      for (const c of controls) {
        const sig = `${c.selector.strategy}|${c.selector.value}`
        const nth = nthBySig.get(sig) ?? 0
        nthBySig.set(sig, nth + 1)
        if (nth > 0) c.selector.nth = nth
      }

      const tpl = inlineTemplate(sf, owner)
      const tplFile = tpl?.externalFile !== undefined ? relative(projectDir, tpl.externalFile) : undefined
      for (const c of controls) {
        const cId = controlNodeId(route.nodeId, c.selector)
        const loc = tpl ? templateLoc(sf, tpl, c.index) : { line: 1, col: 1 }
        const controlCondition = tpl ? templateCondition(tpl.text, c.index + 1, sf.getProject(), owner) : null
        const controlWhy = [controlCondition, c.unreadBindings ? 'unreadable template control' : null].filter((r): r is string => r !== null)
        const navEffects = new Set<string>()
        /**
         * Wire one navigation this control fires — from a traced (click) handler or
         * its own routerLink — to the declared route(s): a literal target is must/may
         * per the target's guards, a static-prefix template over-approximates to a may
         * edge per matching route, a dynamic target is a soundiness note, and so is an address
         * only a redirect the reader does not follow answers, which is no dead link. `guard` is a
         * handler-level condition joined with the route gate; `what` names the source
         * in notes. A note cites `t.file` when set, because `t.loc` is then a line in that
         * external template and not in the component's `.ts`. The conditions that make the edge
         * may are passed to `pushEdge` for the measurement flag.
         */
        const wireControlNav = (t: RawTarget, guard: string | null, what: string): void => {
          if (t.ti.kind === 'literal') {
            const parsed = t.url ? urlPath(t.ti.value) : { path: t.ti.value, aux: false }
            if (parsed === null) return
            for (const primary of addressesOf(parsed.path)) {
              const landed = land(primary, t.url !== true)
              const target = landed.target
              if (!target) {
                const said = landed.unread ? 'is answered by a redirect the reader does not follow, so where it lands is not read' : 'matches no declared route'
                soundiness.push({ kind: landed.unread ? 'dynamic-target' : 'unresolved-target', file: t.file ?? file, loc: t.loc, detail: `${what} target "${t.ti.value.replaceAll(HOLE, ':param')}" ${said}` })
                continue
              }
              const run = runningGuards(route.nodeId, target.nodeId, 0, 0, landed.tried)
              const gate = gateFromGuards(run.guards)
              noteGuards(gate, pathByNodeId.get(target.nodeId) ?? target.nodeId, soundiness, seenAsyncGuards)
              const guards = [guard, ...gate.guardTexts].filter((g): g is string => g != null)
              const guarded = guards.length > 0
              // This mode resolves no relative target, so one without a leading slash is matched as
              // written and never trusted; the other demotions are the screen-level ones, including
              // routes below a conditional outlet (hiddenAbove).
              const why = [
                ...(gate.guardTexts.length > 0 ? ['guard'] : []),
                ...(guard != null ? ['handler condition'] : []),
                ...conditionReasons(t),
                ...(!primary.startsWith('/') ? ['relative target not resolved'] : []),
                ...(target.nodeId === route.nodeId ? ['same screen'] : []),
                ...(t.ti.holes === true ? ['target has holes'] : []),
                ...(t.ti.mayChange === true ? [MAY_CHANGE] : []),
                ...(parsed.aux || t.ti.aux === true ? ['auxiliary outlet'] : []),
                ...(landed.ambiguous ? ['ambiguous address'] : []),
                ...(run.resolves ? ['resolver'] : []),
                ...(hidden(route.nodeId) ? ['hidden by redirect'] : []),
                ...[hiddenWhy(route, routeComponentKey(route))].filter((r): r is string => r !== null),
                ...(owner && !plainComponent(owner) ? ['metadata not readable'] : []),
                ...[routedWhy(owner)].filter((r): r is string => r !== null),
              ]
              const uncertain = why.length > 0
              const confidence = gate.guarded ? gate.confidence : guard != null ? 0.6 : uncertain ? 0.5 : 1
              pushEdge(cId, target.nodeId, t, uncertain ? 'may' : 'must', confidence, guarded ? guards.join(',') : null, file, why)
              navEffects.add('navigate')
            }
          } else if (t.ti.kind === 'template' && !hasStaticSegment(t.ti.staticPrefix)) {
            soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `${what} navigates to a fully dynamic target` })
          } else if (t.ti.kind === 'template') {
            const above = redirectAbove(t.ti.staticPrefix)
            if (above !== undefined) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `${what} navigates to a prefix answered by a redirect at "${above}" the reader does not follow, so where it lands is not read` })
            const unread: string[] = []
            const cands = prefixCandidates(t.ti.staticPrefix, t.ti.concat === true, unread, t.url !== true)
            for (const at of unread) soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `${what} navigates to a prefix that extends a redirect at "${at}" the reader does not follow, so where it lands is not read` })
            for (const cand of cands) {
              const gate = gateFromGuards(runningGuards(undefined, cand.nodeId).guards)
              noteGuards(gate, pathByNodeId.get(cand.nodeId) ?? cand.nodeId, soundiness, seenAsyncGuards)
              const guards = [guard, ...gate.guardTexts].filter((g): g is string => g != null)
              pushEdge(cId, cand.nodeId, t, 'may', gate.guarded ? Math.min(gate.confidence, 0.5) : 0.5, guards.length > 0 ? guards.join(',') : null, file, ['over-approximated target', ...(t.ti.aux === true ? ['auxiliary outlet'] : []), ...conditionReasons(t), ...(t.ti.mayChange === true ? [MAY_CHANGE] : []), ...(guard != null ? ['handler condition'] : []), ...(gate.guarded ? ['guard'] : [])])
              navEffects.add('navigate')
            }
          } else if (t.ti.kind === 'throws') {
            soundiness.push({ kind: 'unresolved-target', file: t.file ?? file, loc: t.loc, detail: `${what} places an outlets object before another command, which Angular rejects, so nothing navigates` })
          } else if (t.ti.kind !== 'same-screen' && t.ti.kind !== 'aux-outlet') {
            soundiness.push({ kind: 'dynamic-target', file: t.file ?? file, loc: t.loc, detail: `${what} navigates to a fully dynamic target` })
          }
        }
        for (const { expr, conditional } of c.handlers) {
          const methodName = /([a-zA-Z_$][\w$]*)\s*\(/.exec(expr)?.[1]
          if (methodName === undefined) continue
          const handlerWhy = [...controlWhy, ...(!isBareCall(expr) ? ['handler condition'] : []), ...(conditional ? ['unreadable template event'] : []), ...(owner && baseUnread(owner) ? ['base class not read'] : [])]
          for (const nav of methodNavTargets(sf, methodName, owner)) {
            wireControlNav({ ti: nav.ti, event: nav.event, effect: nav.effect, ruleId: nav.ruleId, loc, file: tplFile, url: nav.effect === 'router.navigateByUrl', conditional: handlerWhy.length > 0 || nav.conditional, why: [...handlerWhy, ...(nav.why ?? [])] }, nav.guard, `control handler ${methodName}()`)
          }
        }
        const link = linkAttrTarget(c.element, sf)
        if (link !== null) {
          const scopeWhy = linkScopeWhy(sf, owner)
          const linkWhy = [...controlWhy, ...(scopeWhy !== null ? [scopeWhy] : []), ...(link.conditional ? ['unreadable template link'] : [])]
          if (link.ti.kind === 'literal' && !link.ti.value.startsWith('/') && linkBindsRelativeTo(c.element)) linkWhy.push('relative target base unknown')
          wireControlNav({ ti: link.ti, event: 'click', effect: 'navigate', ruleId: 'ng.control.router-link', loc, file: tplFile, conditional: linkWhy.length > 0, why: linkWhy }, null, 'control routerLink')
        }

        const name = c.text ?? c.attrs.get('aria-label') ?? c.attrs.get('placeholder') ?? c.attrs.get('name')
        // A nameless generic element is usually a child component with an @Output
        // binding (<app-follow-button (toggle)>): its tag is the only readable handle.
        const fallbackLabel = c.controlType === 'element' ? c.tag.toLowerCase() : c.controlType
        nodes.push({
          id: cId,
          route: null,
          componentPath: file,
          label: name ?? fallbackLabel,
          kind: 'control',
          parent: route.nodeId,
          control: {
            element: c.tag.toLowerCase(),
            controlType: c.controlType,
            selector: c.selector,
            ...(c.input ? { input: c.input } : {}),
            ...(name !== undefined ? { name } : {}),
            ...(c.events.length > 0 ? { events: c.events } : {}),
            ...(navEffects.size > 0 ? { effects: [...navEffects] } : {}),
          },
        })
      }
    }
  }

  const routeObjects = new Map(routes.map((r) => [r.fullPath, r.routeObj as Node]))
  soundiness.push(
    ...analyzeInputBindings(
      project,
      projectDir,
      routes.map((r) => ({ fullPath: r.fullPath, componentFile: r.componentFile })),
      routeObjects,
    ),
  )

  // An anchor whose every edge was drawn per screen stands for nothing in the graph.
  const anchored = new Set(edges.map((e) => e.from))
  const kept = nodes.filter((n) => n.kind !== 'scope' || anchored.has(n.id))
  const graph = {
    version: 0 as const,
    meta: {
      adapter: '@ui-graph/adapter-angular',
      adapterVersion: ADAPTER_VERSION,
      rulesetVersion: opts.rulesetVersion ?? DEFAULT_RULESET,
      ...(opts.commit ? { commit: opts.commit } : {}),
    },
    nodes: kept,
    edges,
  }
  if (assumedOrder.size > 0) {
    const named = [...assumedOrder].map(([at, levels]) => `${at} (${relative(projectDir, levels[levels.length - 1]?.obj.getSourceFile().getFilePath() ?? projectDir)})`)
    soundiness.push({ kind: 'route-order', detail: `the catch-all route(s) at ${named.join(', ')} sit in a route table the application registers apart from its other tables, and are taken to be matched after every route of those, since the order the tables are registered in is not read; any edge such a rival would otherwise hold at may rests on that order` })
  }
  return { graph, soundiness }
}

export { ADAPTER_VERSION, DEFAULT_RULESET }

/**
 * Whether the `canLoad` guard `g` sits on a route that loads its children lazily (`loadChildren`),
 * the only route on which Angular runs `canLoad`. The route is `routeObj`, the literal the level
 * reads, so a `canLoad` that a constant spread into it carries is asked of the route that spreads it
 * and not of the constant (H2); a route a wrapper call builds is asked as the literal that holds the guard.
 */
function onLazyRoute(g: GuardInfo, routeObj: Node): boolean {
  const list = guardExpr.get(g)?.getFirstAncestor((a) => Node.isPropertyAssignment(a) && a.getName() === 'canLoad')
  const route = Node.isObjectLiteralExpression(routeObj) ? routeObj : list?.getParent()
  return list !== undefined && route !== undefined && Node.isObjectLiteralExpression(route) && propNamed(route, 'loadChildren') !== undefined
}

/**
 * The declarations that hold the code a guard or provider expression `expr` runs: the declaration a
 * name resolves to, through `forwardRef`, and what a `const` it names is bound to; for a factory
 * call (`guard()`, `make({})`), the function it calls. A `const` is kept itself, where a callback
 * handed to a factory is written.
 */
function definingDecls(expr: Node | undefined, depth = 0): Node[] {
  if (!expr || depth > 4) return []
  const e = unwrapForwardRef(expr)
  if (Node.isCallExpression(e)) return definingDecls(e.getExpression(), depth + 1)
  return declarationsOf(e).flatMap((d) => {
    const init = Node.isVariableDeclaration(d) ? d.getInitializer() : undefined
    const followed = init && (Node.isCallExpression(init) || Node.isIdentifier(init) || Node.isPropertyAccessExpression(init)) ? definingDecls(init, depth + 1) : []
    // A guard a factory builds from a callback written here runs that callback, so this declaration stays.
    return [d, ...followed]
  })
}

/** The expressions a route object names as resolvers: the values of its `resolve` map, or the map itself where it is not written in place, and a `title` that is not a text. Both members are looked up through the route's spreads of constants (H2), as every route member is. */
function resolversOf(route: Node): Node[] {
  if (!Node.isObjectLiteralExpression(route)) return []
  const value = (name: string) => { const p = propNamed(route, name); return p && Node.isPropertyAssignment(p) ? p.getInitializer() : undefined }
  const map = value('resolve')
  const title = value('title')
  const mapped: (Node | undefined)[] = map && Node.isObjectLiteralExpression(map) ? map.getProperties().flatMap((p) => (Node.isPropertyAssignment(p) ? [p.getInitializer()] : Node.isShorthandPropertyAssignment(p) ? [p.getNameNode()] : [])) : [map]
  return [...mapped, title && !Node.isStringLiteral(title) && !Node.isNoSubstitutionTemplateLiteral(title) ? title : undefined].filter((n): n is Node => n !== undefined)
}

/** The declaration `d` and, for a class, the classes it extends: Angular runs the members a guard or interceptor class inherits as its own. */
function withBases(d: Node): Node[] {
  const out: Node[] = [d]
  for (let c = Node.isClassDeclaration(d) ? d.getBaseClass() : undefined; c && !out.includes(c); c = c.getBaseClass()) out.push(c)
  return out
}

/**
 * The elements of an array expression with spreads of readable arrays replaced by their own
 * elements, so `withInterceptors([...list])` lists what `list` holds. `seen` stops a list that spreads itself.
 */
function flatElements(expr: Node | undefined, seen = new Set<Node>()): Node[] {
  const list = arrayLiteralOf(expr)
  if (!list || !Node.isArrayLiteralExpression(list) || seen.has(list)) return []
  seen.add(list)
  return list.getElements().flatMap((e) => Node.isSpreadElement(e) ? flatElements(e.getExpression(), seen) : [e])
}

/**
 * The class names a provider's `useFactory` or `useValue` constructs with `new`: the whole
 * value when it is a `new X()`, an arrow's expression body, or the operand of a `return` in a
 * function body, inline or a function declaration the factory names (nested functions are not entered).
 */
function constructedBy(init: Node | undefined): Node[] {
  const news = (n: Node | undefined): Node[] => n && Node.isNewExpression(n) ? [n.getExpression()] : []
  if (!init) return []
  if (Node.isIdentifier(init)) {
    const fn = declarationsOf(init).find((d) => Node.isFunctionDeclaration(d))
    if (fn && Node.isFunctionDeclaration(fn)) return (fn.getBody()?.getDescendantsOfKind(SyntaxKind.ReturnStatement) ?? []).filter((r) => r.getFirstAncestor((a) => Node.isFunctionLikeDeclaration(a)) === fn).flatMap((r) => news(r.getExpression()))
  }
  if (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) {
    const body = init.getBody()
    if (!Node.isBlock(body)) return news(body)
    return body.getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .filter((r) => r.getFirstAncestor((a) => Node.isFunctionLikeDeclaration(a)) === init)
      .flatMap((r) => news(r.getExpression()))
  }
  return news(init)
}

/**
 * The ids ({@link statementId}) of the classes and functions Angular runs for the whole application:
 * HTTP interceptors, provided as `{ provide: HTTP_INTERCEPTORS, useClass | useExisting: X }` or listed in
 * `withInterceptors([...])`, and the application's `ErrorHandler` (`{ provide: ErrorHandler, useClass | useExisting: X }`).
 * It is the registered declaration, with the classes it extends, and no other declaration of its file.
 */
function appWideDecls(project: Project): Set<string> {
  const out = new Set<string>()
  const add = (n: Node | undefined) => { for (const d of definingDecls(n).flatMap(withBases)) out.add(statementId(d)) }
  for (const sf of project.getSourceFiles()) {
    if (sf.isDeclarationFile() || sf.isInNodeModules() || !/HTTP_INTERCEPTORS|ErrorHandler|withInterceptors/.test(sf.getFullText())) continue
    for (const obj of sf.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
      const provide = obj.getProperty('provide')
      const token = provide && Node.isPropertyAssignment(provide) ? provide.getInitializer() : undefined
      if (!token || !(isPackageExport(token, '@angular/common/http', 'HTTP_INTERCEPTORS') || isPackageExport(token, '@angular/core', 'ErrorHandler'))) continue
      for (const key of ['useClass', 'useExisting']) {
        const use = obj.getProperty(key)
        if (use && Node.isPropertyAssignment(use)) add(use.getInitializer())
      }
      for (const key of ['useFactory', 'useValue']) {
        const use = obj.getProperty(key)
        if (use && Node.isPropertyAssignment(use)) for (const made of constructedBy(use.getInitializer())) add(made)
      }
    }
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (!isPackageExport(call.getExpression(), '@angular/common/http', 'withInterceptors')) continue
      for (const e of flatElements(call.getArguments()[0])) add(e)
    }
  }
  return out
}

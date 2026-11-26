// Angular route-guard analysis for `canActivate`. Handles three shapes a guard
// element can take: a class reference (`canActivate: [AuthGuard]`), a named
// functional guard (`canActivate: [requireAuth]` where `requireAuth` is a
// `CanActivateFn`/arrow const), and an inline arrow guard
// (`canActivate: [() => inject(X).isAuthenticated.pipe(...)]`). Each guard is
// reduced to stable symbolic text plus a confidence + modality signal. The guard
// id prefers the function NAME (stable across edits and source moves); only when
// a guard is anonymous does it fall back to a hash of the return-expression text
// (NOT the source position) so the same body yields the same id.

import { Node, VariableDeclarationKind } from 'ts-morph'
import type { Expression, Identifier, PropertyAccessExpression, VariableDeclaration } from 'ts-morph'
import { fnv1a } from '@ui-graph/core'
import { arrayLiteralOf } from './resolve'

/**
 * One analyzed `canActivate` guard. `text` is the symbolic guard string put on
 * the edge. `async` flags an Observable/Promise-returning guard (the body cannot
 * be evaluated statically, so confidence drops and a soundiness note is owed).
 * `signal` flags a guard whose decision is read from an Angular signal
 * (`inject(X).isAuthed()` / `.asReadonly()` / a `Signal<boolean>` field): it
 * resolves SYNCHRONOUSLY (unlike an Observable) so confidence is NOT lowered, but
 * the gate is reactive — its value can change between map-time and run-time — so a
 * `signal-guard` soundiness note is owed. `async` and `signal` are mutually
 * exclusive; an Observable wrapper wins (it is the stronger undecidability).
 * `literalBoolean` is set only when the guard body is a literal `true`/`false`,
 * in which case the gate is statically decided and modality need not be demoted.
 */
export interface GuardInfo {
  text: string
  kind: 'class' | 'functional' | 'unreadable'
  async: boolean
  signal?: boolean
  literalBoolean?: boolean
}

const FN_HASH_LEN = 8

/** Whether `e` is an identifier bound by `import * as X`, the only receiver whose members are exports. */
function isNamespaceImport(e: Node): boolean {
  return Node.isIdentifier(e) && (e.getSymbol()?.getDeclarations() ?? []).some(Node.isNamespaceImport)
}

/**
 * The variable an identifier used as a guard (or a member of a namespace import, `G.ok`) is bound to, as the checker binds it at that use:
 * an import or an alias is followed to the declaration it names, and a same-named variable in
 * another file, or another scope, is not mistaken for it. Undefined when the binding is not a
 * variable (a guard class, a function declaration) or the checker does not resolve it.
 */
function boundVariable(id: Identifier | PropertyAccessExpression): VariableDeclaration | undefined {
  if (Node.isPropertyAccessExpression(id) && !isNamespaceImport(id.getExpression())) return undefined
  const sym = Node.isPropertyAccessExpression(id) ? id.getNameNode().getSymbol() : id.getSymbol()
  const target = sym?.isAlias() ? sym.getAliasedSymbol() : sym
  return target?.getDeclarations().find(Node.isVariableDeclaration)
}

/**
 * Whether an expression is (or directly returns) a function — an arrow function
 * or function expression. Used to tell a functional guard const apart from a
 * guard class reference.
 */
function asFunction(expr: Expression | undefined): Node | undefined {
  if (!expr) return undefined
  if (Node.isArrowFunction(expr) || Node.isFunctionExpression(expr)) return expr
  return undefined
}

const ASYNC_BODY_RE = /\.pipe\s*\(|\.subscribe\s*\(|\bObservable\b|\bPromise\b|\basync\b|\.then\s*\(|\btoPromise\s*\(|\bfirstValueFrom\b|\blastValueFrom\b/
const SIGNAL_BODY_RE = /\.asReadonly\s*\(\s*\)|\bsignal\s*<|\bcomputed\s*\(|\bSignal\s*</

/**
 * Classify a guard function's body: detect Observable/Promise-returning guards
 * (async, low-confidence), Angular-signal-reading guards (synchronous but
 * reactive), and literal-boolean guards (statically decided). The async check is
 * textual over the body so it covers `.pipe(...)` chains, explicit
 * `Observable`/`Promise` annotations, and `async`/`.then(...)` forms without a
 * full type-resolution pass. The signal check is likewise textual
 * (`.asReadonly()`, `signal<…>`, `computed(…)`, a `Signal<…>` type hint); it is
 * only reported when the guard is NOT async, since an Observable wrapper is the
 * stronger undecidability and should not be masked by a co-occurring signal read.
 */
function classifyBody(fn: Node): { async: boolean; signal?: boolean; literalBoolean?: boolean } {
  const bodyText = fn.getText()
  const async = ASYNC_BODY_RE.test(bodyText)
  const signal = !async && SIGNAL_BODY_RE.test(bodyText)
  let literalBoolean: boolean | undefined
  if (Node.isArrowFunction(fn)) {
    const body = fn.getBody()
    if (Node.isTrueLiteral(body)) literalBoolean = true
    else if (Node.isFalseLiteral(body)) literalBoolean = false
  }
  return { async, ...(signal ? { signal } : {}), ...(literalBoolean !== undefined ? { literalBoolean } : {}) }
}

/**
 * Stable text for an anonymous functional guard: a short hash of the
 * return-expression text (the arrow body, or the function's text), so the same
 * guard body always yields the same id regardless of where it appears.
 */
function anonymousGuardText(fn: Node): string {
  let basis = fn.getText()
  if (Node.isArrowFunction(fn)) basis = fn.getBody().getText()
  return `fn#${fnv1a(basis.replace(/\s+/g, ' ').trim()).slice(0, FN_HASH_LEN)}`
}

/**
 * Analyze one `canActivate` array element. An inline arrow/function expression is
 * a functional guard named by its body hash; a bare identifier resolves through its binding
 * (imports followed) to either a functional-guard variable (named by the identifier, body
 * inspected) or, if it is bound to no function initializer, a guard class reference (named by
 * the identifier, treated as a class gate). A literal-true or literal-false body counts only
 * for a `const`: a `let` or `var` may hold another function at the time the router runs it.
 * Returns null for shapes we cannot name.
 */
function analyzeElement(el: Node): GuardInfo | null {
  const inlineFn = asFunction(Node.isExpression(el) ? el : undefined)
  if (inlineFn) {
    const { async, signal, literalBoolean } = classifyBody(inlineFn)
    return { text: anonymousGuardText(inlineFn), kind: 'functional', async, ...(signal ? { signal } : {}), ...(literalBoolean !== undefined ? { literalBoolean } : {}) }
  }
  // A member of a namespace import is the exported variable it names; any other property access stays unreadable.
  if (Node.isIdentifier(el) || (Node.isPropertyAccessExpression(el) && boundVariable(el) !== undefined)) {
    const name = el.getText()
    const decl = boundVariable(el)
    const fn = asFunction(decl?.getInitializer())
    if (fn) {
      const { async, signal, literalBoolean } = classifyBody(fn)
      const list = decl?.getParent()
      const decided = literalBoolean !== undefined && Node.isVariableDeclarationList(list) && list.getDeclarationKind() === VariableDeclarationKind.Const
      return { text: name, kind: 'functional', async, ...(signal ? { signal } : {}), ...(decided ? { literalBoolean } : {}) }
    }
    return { text: name, kind: 'class', async: false }
  }
  // A guard factory: `canActivate: [unauthGuardFn()]`. The call returns the guard, so the
  // route IS guarded; the callee is the only name there is for it. Returning null here read
  // the route as unguarded, which published a deterministic edge into a guarded screen ---
  // bitwarden guards its root with `redirectGuard()` and fourteen must edges pointed at it.
  // The factory's own body is not followed, so the gate takes the functional confidence.
  if (Node.isCallExpression(el)) {
    const callee = el.getExpression().getText()
    return { text: `${callee}()`, kind: 'functional', async: false }
  }
  // Anything still unnamed gates the edge anyway. A guard the reader cannot name is a guard,
  // and skipping it is the one error the must tier cannot absorb: refusing to read a guard
  // must never be the reason an edge is called deterministic.
  return { text: `unreadable guard at ${el.getSourceFile().getBaseName()}:${el.getStartLineNumber()}`, kind: 'unreadable', async: false }
}

/**
 * Analyze a route object's `canActivate: [...]` array into per-guard descriptors.
 * Each element is classified independently (class / named-functional /
 * inline-functional); unrecognizable elements are skipped. Each identifier is resolved
 * where it is written, so the array may come from another file than the route's table. A spread
 * stays one guard for gating, since the list it spreads may be filled where the reader does not
 * look; the entries it can read are kept beside it ({@link guardPlacement}) to place their code.
 */
export function analyzeCanActivate(arrayLiteralEls: Node[]): GuardInfo[] {
  const out: GuardInfo[] = []
  for (const el of arrayLiteralEls) {
    const info = analyzeElement(el)
    if (!info) continue
    guardExpr.set(info, el)
    if (Node.isSpreadElement(el)) guardPlacement.set(info, spreadEntries(el.getExpression(), new Set()))
    out.push(info)
  }
  return out
}

/** The entries of a spread guard list the reader can read, nested spreads and `const` arrays flattened; `seen` stops a list that spreads itself. */
function spreadEntries(expr: Node, seen: Set<Node>): Node[] {
  const list = arrayLiteralOf(expr)
  if (!list || !Node.isArrayLiteralExpression(list) || seen.has(list)) return []
  seen.add(list)
  return list.getElements().flatMap((e) => (Node.isSpreadElement(e) ? spreadEntries(e.getExpression(), seen) : [e]))
}

/** The element of the guard list each {@link GuardInfo} was read from, kept beside it so the info stays plain data. */
export const guardExpr = new WeakMap<GuardInfo, Node>()

/** For a spread guard, the entries of the list it spreads, whose code runs as guards there. */
export const guardPlacement = new WeakMap<GuardInfo, Node[]>()

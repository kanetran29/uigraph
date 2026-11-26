// Import + property resolution helpers for the Angular adapter: resolve relative
// import specifiers and imported identifiers to in-project source files, read
// dynamic-import loaders, and read string/identifier properties off route object
// literals. Shared by routes/templates extraction.

import { Node, SyntaxKind, VariableDeclarationKind } from 'ts-morph'
import type { ArrayLiteralExpression, ArrowFunction, BindingElement, CallExpression, ClassDeclaration, ConditionalExpression, EnumDeclaration, FunctionDeclaration, MethodDeclaration, ObjectLiteralElementLike, ObjectLiteralExpression, Decorator, ParameterDeclaration, PropertyAccessExpression, PropertyDeclaration, SourceFile, Type, VariableDeclaration } from 'ts-morph'
import { dirname, join, resolve } from 'node:path'
import { eventBindings, readableList } from './conditions'
import { parsedTemplate, type TemplateExpression } from './template-parser'

// The empty candidate comes last: a `paths` target names its file with the extension
// (`src/public-api.ts`), and trying it earlier could change what a specifier already resolves to.
const RESOLVE_EXTS = ['.ts', '.js', '/index.ts', '/index.js', '']

/**
 * Resolve an import specifier to an in-project source file by trying extensions. A relative
 * specifier is joined to the importing file; any other is a first-party alias or a path under
 * `baseUrl`, so it is looked up in the tsconfig `paths` map first, as TypeScript does, and then
 * against `baseUrl` itself. Without the `paths` step a scoped import of the workspace's own
 * code (`@scope/app/feature`) names no file, and every route behind it is unreachable.
 */
export function resolveRelative(sf: SourceFile, specifier: string): SourceFile | undefined {
  const project = sf.getProject()
  // A workspace that sets tsconfig `baseUrl` imports its own modules without a leading dot
  // (`resource/cluster/module`). Those are first-party files, not packages, so resolve them
  // against baseUrl before giving up — otherwise every lazy route behind one is unreachable.
  // `paths` targets are resolved against `baseUrl` too, which is where TypeScript puts them.
  const { baseUrl, paths } = project.getCompilerOptions()
  const bases = specifier.startsWith('.')
    ? [join(dirname(sf.getFilePath()), specifier)]
    : baseUrl
      ? [...pathsTargets(paths, specifier).map((t) => join(baseUrl, t)), join(baseUrl, specifier)]
      : []
  for (const base of bases) {
    for (const ext of RESOLVE_EXTS) {
      const found = project.getSourceFile(base + ext)
      if (found) return found
    }
  }
  return undefined
}

/**
 * Whether `file` lies inside directory `dir`, tested on a path boundary. Both project-boundary
 * guards used to be a bare `file.startsWith(dir)`, which also accepts a SIBLING whose name merely
 * extends the directory's (`apps/web-extension` against `apps/web`), so the guard that exists to
 * keep another application's files out let that application's files through. `dir` is resolved
 * first so a relative or trailing-slash directory compares the way the absolute file paths do.
 */
export function isInsideDir(file: string, dir: string): boolean {
  const root = resolve(dir)
  return file.startsWith(root.endsWith('/') ? root : `${root}/`)
}

/**
 * The targets a tsconfig `paths` alias sends `specifier` to, with whatever a `*` captured
 * substituted into each. An exact key wins; otherwise the `*` key with the longest literal
 * prefix does, which is TypeScript's own rule, so `@scope/lib/sub` reaches its own entry rather
 * than the `@scope/lib/*` one beside it. Returns no targets when no key matches.
 */
function pathsTargets(paths: Record<string, string[]> | undefined, specifier: string): string[] {
  let best: string[] = []
  let bestPrefix = -1
  for (const [key, targets] of Object.entries(paths ?? {})) {
    const star = key.indexOf('*')
    if (star < 0) {
      if (key === specifier) return targets
      continue
    }
    const prefix = key.slice(0, star)
    const suffix = key.slice(star + 1)
    if (prefix.length <= bestPrefix) continue
    if (specifier.length < prefix.length + suffix.length || !specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue
    const captured = specifier.slice(prefix.length, specifier.length - suffix.length)
    best = targets.map((t) => t.replace('*', () => captured))
    bestPrefix = prefix.length
  }
  return best
}

/** Resolve a component/guard identifier to its backing source file via imports. */
export function resolveImportedFile(sf: SourceFile, name: string): SourceFile | undefined {
  for (const imp of sf.getImportDeclarations()) {
    const matches =
      imp.getDefaultImport()?.getText() === name ||
      imp.getNamedImports().some((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name)
    if (!matches) continue
    return imp.getModuleSpecifierSourceFile() ?? resolveRelative(sf, imp.getModuleSpecifierValue())
  }
  return undefined
}

/**
 * The id of the module-level declaration of its file that holds `n`: `<file>#<start of the
 * declaration>`, the top-level statement, or the one variable of it that holds `n` when the
 * statement declares variables. It names the declaration a navigation call or a guard belongs to,
 * as an exported function, constant or class, so two of them in one file, or in one `const`
 * statement, are two ids. A member of a module-level object literal is a declaration of its own,
 * `<id of the variable>.<member>`: calling one method of the object runs no other.
 */
export function statementId(n: Node): string {
  let top = n
  let variable: VariableDeclaration | undefined
  for (let p = top.getParent(); p && !Node.isSourceFile(p); p = top.getParent()) {
    if (Node.isVariableDeclaration(top)) variable = top
    top = p
  }
  const file = n.getSourceFile().getFilePath()
  if (!Node.isVariableStatement(top) || !variable) return `${file}#${top.getStart()}`
  const member = n === variable ? undefined : moduleObjectOf(variable)?.getProperties().find((m) => m.getPos() <= n.getPos() && n.getEnd() <= m.getEnd())
  const name = member && !Node.isSpreadAssignment(member) ? member.getName() : undefined
  return `${file}#${variable.getStart()}${name === undefined ? '' : `.${name}`}`
}

/** The object literal the variable `decl` is bound to, through `as`, `satisfies` and parentheses. */
export function moduleObjectOf(decl: VariableDeclaration): ObjectLiteralExpression | undefined {
  let init = decl.getInitializer()
  while (init && (Node.isAsExpression(init) || Node.isSatisfiesExpression(init) || Node.isParenthesizedExpression(init))) init = init.getExpression()
  return init && Node.isObjectLiteralExpression(init) ? init : undefined
}

/**
 * The declarations a name denotes, followed through import aliases and re-exports to where they
 * are written. Resolving by the name's text instead names every class that shares it, in every
 * file, which is how a call in one class came to land on another's members. Anything that is not
 * a bare, dotted or qualified name (a call, a conditional, `forwardRef(...)`) denotes nothing.
 */
export function declarationsOf(node: Node | undefined): Node[] {
  const id = node && Node.isPropertyAccessExpression(node) ? node.getNameNode() : node && Node.isQualifiedName(node) ? node.getRight() : node
  if (!id || !Node.isIdentifier(id)) return []
  let sym = id.getSymbol()
  if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym
  return sym?.getDeclarations() ?? []
}

/**
 * The function a lazy loader property runs: the arrow written in place, or the function a name
 * refers to, declared as `function load() {}` or as a never-reassigned `const load = () => {}`,
 * in this file or one it imports. Angular calls either the same way; reading only the arrow
 * written in place left a loader given by name with no file, so its routes were minted at the root.
 */
function loaderOf(init: Node | undefined): ArrowFunction | FunctionDeclaration | undefined {
  if (init && Node.isArrowFunction(init)) return init
  if (!init || !Node.isIdentifier(init)) return undefined
  for (const decl of declarationsOf(init)) {
    if (Node.isFunctionDeclaration(decl)) return decl
    const value = Node.isVariableDeclaration(decl) && isFixedBinding(decl) ? decl.getInitializer() : undefined
    if (value && Node.isArrowFunction(value)) return value
  }
  return undefined
}

/**
 * Every string `import()` specifier a lazy loader's body names, in order and without repeats:
 * the files Angular may load through it. A loader that is not a function the reader can see
 * names none.
 */
export function lazyImportSpecifiers(prop: ObjectLiteralExpression, name: string): string[] {
  const p = propNamed(prop, name)
  if (!p || !Node.isPropertyAssignment(p)) return []
  const init = loaderOf(p.getInitializer())
  const named = new Set<string>()
  for (const call of init?.getDescendantsOfKind(SyntaxKind.CallExpression) ?? []) {
    if (call.getExpression().getKind() !== SyntaxKind.ImportKeyword) continue
    const arg = call.getArguments()[0]
    if (arg && (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))) named.add(arg.getLiteralValue())
  }
  return [...named]
}

/**
 * Whether a loader finishes only through its one `import()`: that call is the only one in the
 * function, there is one `return`, and no conditional expression, `if`, `switch`, `try`, `&&`, `||`
 * or `??` lies on the way to it. Any other loader can finish without that file (an empty table, a
 * second file), so Angular may mount something else and no file can be named for it. A branch
 * inside a callback that does not hold the import (`.then((m) => m.A ?? m.B)`) is not on the way.
 */
function finishesThroughOneImport(init: ArrowFunction | FunctionDeclaration): boolean {
  const imports = init.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => c.getExpression().getKind() === SyntaxKind.ImportKeyword)
  if (imports.length !== 1) return false
  const call = imports[0]!
  const ownerOf = (n: Node) => n.getFirstAncestor((a) => Node.isArrowFunction(a) || Node.isFunctionExpression(a) || Node.isFunctionDeclaration(a) || Node.isMethodDeclaration(a))
  const mine = (n: Node) => ownerOf(n) === init
  if (init.getDescendantsOfKind(SyntaxKind.ReturnStatement).filter(mine).length > 1) return false
  const branches = [SyntaxKind.ConditionalExpression, SyntaxKind.IfStatement, SyntaxKind.SwitchStatement, SyntaxKind.TryStatement]
  const logical = [SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken]
  return !init.getDescendants().some((n) => {
    const branch = branches.includes(n.getKind()) || (Node.isBinaryExpression(n) && logical.includes(n.getOperatorToken().getKind()))
    return branch && (mine(n) || n.containsRange(call.getPos(), call.getEnd()))
  })
}

/**
 * The source file that holds a lazy loader's function: the file an `import()` specifier inside it
 * is relative to. A loader given by name can live in another file than the route table, and
 * resolving its specifier against the table's file named a file Angular never loads.
 */
export function lazyLoaderFile(sf: SourceFile, prop: ObjectLiteralExpression, name: string): SourceFile {
  const p = propNamed(prop, name)
  const init = p && Node.isPropertyAssignment(p) ? loaderOf(p.getInitializer()) : undefined
  return init?.getSourceFile() ?? sf
}

/**
 * The import specifier of a lazy loader such as `() => import('./x.component')`, or null when
 * the initializer is not a recognizable dynamic-import loader or it can finish without that one
 * file (`finishesThroughOneImport`): which file Angular mounts is then not read, so none is named
 * and the subtree stays unread.
 */
export function lazyImportSpecifier(prop: ObjectLiteralExpression, name: string): string | null {
  const named = lazyImportSpecifiers(prop, name)
  const p = propNamed(prop, name)
  const init = p && Node.isPropertyAssignment(p) ? loaderOf(p.getInitializer()) : undefined
  return named.length === 1 && init && finishesThroughOneImport(init) ? named[0]! : null
}

/**
 * The file a `loadChildren` arrow names WITHOUT a dynamic import — `() => VaultModule`, which
 * Angular also accepts. Returning only `import()` specifiers left every route behind such a
 * loader unreachable, and with it the whole subtree. The name is resolved by the imports of the
 * file the loader is written in, which is not the route array's file when the route object or
 * the loader comes from another file.
 */
export function lazyIdentifierTarget(prop: ObjectLiteralExpression, name: string): SourceFile | undefined {
  const p = propNamed(prop, name)
  if (!p || !Node.isPropertyAssignment(p)) return undefined
  const init = loaderOf(p.getInitializer())
  if (!init) return undefined
  const body = init.getBody()
  const id = Node.isIdentifier(body) ? body.getText() : null
  return id ? resolveImportedFile(init.getSourceFile(), id) : undefined
}

/** Pick the @Component-decorated class name of a source file (default export or first), or null. */
export function componentClassName(sf: SourceFile): string | null {
  for (const cls of sf.getClasses()) {
    if (hasAngularDecorator(cls, 'Component')) return cls.getName() ?? null
  }
  return null
}

/**
 * The property of `obj` called `name`, whether the key is written bare, quoted or as a computed
 * key fixed to a string constant. `getProperty(name)` compares against `getName()`, which keeps a
 * quoted key's quotes and a computed key's brackets, so it answers undefined for
 * `{ "path": 'quoted' }`: that route was neither minted nor counted as unreadable, so the route
 * set claimed a completeness it did not have and a live link into the address was published as a
 * dead one.
 *
 * A computed key is decided by the VALUE its expression is fixed to, never by how that expression
 * is spelled. Stripping the brackets off the text read `{ [path]: 'ghost' }`, where
 * `const path = 'redirectTo'`, as a route at /ghost and minted a node and a must edge into an
 * address the application does not mount; and it missed `{ [KEY]: '/a' }` with
 * `const KEY = 'path'`, the one computed form that should match. Vue's and React's readers of the
 * same hazard decide by value, and this one differing from them was the whole of the defect.
 *
 * It is not every read: `lazyImportSpecifier` and `lazyIdentifierTarget` below and the guard-scope
 * read in `extract.ts` take their property through this too, but a reader added without it would
 * be invisible to the walk for one spelling of a key and not another, which is the shape of the
 * bug to watch for.
 *
 * A route object is the object JavaScript builds (H2). A spread of an object literal that a fixed
 * binding holds carries that literal's members ({@link spreadSource}), and members apply in order,
 * so the property is the last member that carries the name, looked up through spreads recursively.
 * A spread the reader cannot read contributes nothing here; {@link unreadSpread} says whether a
 * route has one, and the walk then declares its path or outlet unread. `seen` stops a cycle of
 * spreads, which {@link unreadSpread} counts as unread.
 */
export function propNamed(obj: ObjectLiteralExpression, name: string, seen = new Set<Node>()): ObjectLiteralElementLike | undefined {
  const props = obj.getProperties()
  if (!props.some((p) => Node.isSpreadAssignment(p))) return ownProp(obj, name)
  if (seen.has(obj)) return undefined
  seen.add(obj)
  // JS applies the members in order, so the last one that carries the name gives the value.
  for (let i = props.length - 1; i >= 0; i--) {
    const p = props[i]!
    if (Node.isSpreadAssignment(p)) {
      const src = spreadSource(p)
      const found = src ? propNamed(src, name, seen) : undefined
      if (found) return found
    } else if (namesKey(p, name)) return p
  }
  return undefined
}

/**
 * The object literal a spread member `...x` carries: one written in place, or the one a name is
 * bound to through imports, casts and `Object.freeze` ({@link objectLiteralOf}). Undefined for
 * anything else (a call, a parameter, a member access), for an object that spreads itself, and for
 * a variable whose object the program writes, since the spread then copies what the program made
 * of the literal and not the literal (H2).
 */
function spreadSource(p: Node): ObjectLiteralExpression | undefined {
  if (!Node.isSpreadAssignment(p)) return undefined
  const e = p.getExpression()
  if (!Node.isIdentifier(e) && !Node.isObjectLiteralExpression(e)) return undefined
  const lit = objectLiteralOf(e)
  if (!lit || lit === (p.getParent() as Node)) return undefined
  if (Node.isIdentifier(e)) {
    const sym = e.getSymbol()
    const decl = (sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []).find((d) => Node.isVariableDeclaration(d))
    if (decl && Node.isVariableDeclaration(decl) && objectUseOf(decl) === 'written') return undefined
  }
  return lit
}

/**
 * Whether some spread of `obj`, or of an object it spreads, is one {@link spreadSource} cannot
 * read, so a member of the route may come from a value the reader does not see (H2). An object
 * met a second time, as in a cycle of spreads, counts as unread; `seen` stops the walk.
 */
export function unreadSpread(obj: ObjectLiteralExpression, seen = new Set<Node>()): boolean {
  if (seen.has(obj)) return true
  seen.add(obj)
  return obj.getProperties().some((p) => {
    if (!Node.isSpreadAssignment(p)) return false
    const src = spreadSource(p)
    return !src || unreadSpread(src, seen)
  })
}

/** Whether `p` is a plain or shorthand member keyed `name`, written bare, quoted or as a computed key fixed to that string. */
function namesKey(p: Node, name: string): boolean {
  if (!Node.isPropertyAssignment(p) && !Node.isShorthandPropertyAssignment(p)) return false
  const key = p.getNameNode()
  if (Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key)) return key.getLiteralValue() === name
  if (!Node.isComputedPropertyName(key)) return key.getText() === name
  return constKeyValue(key.getExpression()) === name
}

/** The member of `obj` itself called `name`, no spread read: what {@link propNamed} answers for an object without spreads. */
function ownProp(obj: ObjectLiteralExpression, name: string) {
  return obj.getProperty((p) => namesKey(p, name))
}

/**
 * The string a computed key's expression is fixed to, or null. An identifier is followed through
 * its SYMBOL and not by looking its name up in the file: the file lookup answers with the
 * module-level declaration even where a function-scoped one shadows it, so a key written inside a
 * factory was read with the outer constant's value and a route minted at an address the inner one
 * never names.
 */
export function constKeyValue(expr: Node): string | null {
  if (Node.isParenthesizedExpression(expr)) return constKeyValue(expr.getExpression())
  if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) return expr.getLiteralValue()
  if (!Node.isIdentifier(expr)) return null
  const sym = expr.getSymbol()
  const decl = (sym?.getAliasedSymbol() ?? sym)?.getValueDeclaration()
  if (!decl || !Node.isVariableDeclaration(decl)) return null
  // `const` only: a `let` initialised to 'path' and reassigned to 'redirectTo' is not fixed to
  // its initializer, and reading it as one minted a node and a must edge at an address the
  // application does not mount.
  if (decl.getVariableStatement()?.getDeclarationKind() !== 'const') return null
  const init = decl.getInitializer()
  if (!init || (!Node.isStringLiteral(init) && !Node.isNoSubstitutionTemplateLiteral(init))) return null
  return init.getLiteralValue()
}

/** Whether this object carries a computed key the reader could not fix to a string, so what it declares is unknown. */
export function keyUnreadable(obj: ObjectLiteralExpression): boolean {
  return obj.getProperties().some((p) => {
    // An accessor or a method is a member whose value no static read of this object can give,
    // so a `get path()` is a path the walk could not read rather than a record without one.
    if (Node.isGetAccessorDeclaration(p) || Node.isSetAccessorDeclaration(p) || Node.isMethodDeclaration(p)) return true
    if (!Node.isPropertyAssignment(p) && !Node.isShorthandPropertyAssignment(p)) return false
    const key = p.getNameNode()
    return Node.isComputedPropertyName(key) && constKeyValue(key.getExpression()) === null
  })
}

/** Read a string-literal property value from a route object literal, or null. */
export function stringProp(obj: ObjectLiteralExpression, name: string): string | null {
  const prop = propNamed(obj, name)
  if (!prop || !Node.isPropertyAssignment(prop)) return null
  const init = prop.getInitializer()
  if (!init) return null
  if (Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init)) return init.getLiteralValue()
  return constantString(init)
}

/**
 * The string the property `name` of decorator metadata `obj` is written as, when it is a string
 * literal (listed form 5, G20): the one reader of `selector`, `template` and `templateUrl`. A
 * constant, a concatenation or a call is not shown, so it gives `null` and the caller treats it as unread.
 */
export function literalProp(obj: ObjectLiteralExpression, name: string): string | null {
  const prop = propNamed(obj, name)
  const init = prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined
  return init && (Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init)) ? init.getLiteralValue() : null
}

/**
 * Whether the reads below are for a navigation target. A target the program writes is not read,
 * and one that is not shown constant is read as declared but marked (decision G15), so the write
 * and escape guards apply to it; a route table is read as declared (assumption A1) and must
 * not be refused because something else refers to it.
 */
let targetGuards = false

/**
 * Set while a target is read when its value came through something no write was found for but
 * that is not shown constant (an escaping object, a field that is not readonly, a base class
 * that cannot be resolved, a second component in the file). The value is read as declared and
 * the site is held at may (decision G15); the caller takes the mark with {@link takeMayChange}.
 */
let targetMayChange = false

/** Read and clear the mark that a target read passed through a value the program may change. */
export function takeMayChange(): boolean {
  const mark = targetMayChange
  targetMayChange = false
  return mark
}

/** Put the mark back to `mark`, for a reader that took it before a nested read and must keep what it had. */
export function restoreMayChange(mark: boolean): void {
  targetMayChange = mark
}

/**
 * Whether a member of an object literal can replace the property `name` that stands before it: a
 * spread can, and so can a computed key that is not a constant string naming another property.
 */
function mayOverride(member: Node, name: string): boolean {
  if (Node.isSpreadAssignment(member)) return true
  if (!Node.isPropertyAssignment(member) && !Node.isMethodDeclaration(member) && !Node.isGetAccessorDeclaration(member) && !Node.isSetAccessorDeclaration(member)) return false
  const key = member.getNameNode()
  if (!Node.isComputedPropertyName(key)) return false
  const value = constKeyValue(key.getExpression())
  return value === null || value === name
}

/** The property `name` of an object literal, or undefined; for a target, also undefined when a later spread or computed key can override it. */
function propertyOf(obj: ObjectLiteralExpression | undefined, name: string) {
  const prop = obj?.getProperty(name)
  if (!prop || !targetGuards) return prop
  return obj!.getProperties().some((p) => p.getStart() > prop.getStart() && mayOverride(p, name)) ? undefined : prop
}

/** Wrap a reader so that it runs with the target guards on, whoever calls it and however deep it recurses. */
function forTarget<A extends unknown[], R>(read: (...args: A) => R): (...args: A) => R {
  return (...args) => {
    const before = targetGuards
    targetGuards = true
    try {
      return read(...args)
    } finally {
      targetGuards = before
    }
  }
}

/**
 * Follow an identifier or property-access chain to the string constant it names, so a route
 * declared as `path: internalRoutes.account.path` reads the same as `path: 'account'`. A
 * workspace that keeps its route paths in one table is otherwise invisible: the route object
 * has no literal path, so no screen is minted for it at all. A template literal reads as the
 * concatenation of its parts when each substitution is itself such a string: bitwarden declares
 * `path: `:vaultId/${MY_ITEMS_ROUTE}``, and without that branch the three routes written that
 * way are unreadable, which is what made its node coverage read as 100%. One span that is not a
 * constant string makes the whole template unreadable, never a guess. Returns null for anything
 * that is not a compile-time string reachable from the files in the project.
 */
export function constantString(expr: Node | undefined): string | null {
  if (!expr) return null
  if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) return expr.getLiteralValue()
  if (Node.isAsExpression(expr) || Node.isParenthesizedExpression(expr) || Node.isSatisfiesExpression(expr)) return constantString(expr.getExpression())
  // `$localize`:kebab-case@@routes.about:about`` is a constant with a metadata block in front
  // of it; the path is the message that follows. Angular writes route segments this way when
  // they are translated, and reading only plain literals loses the whole route.
  if (Node.isTaggedTemplateExpression(expr) && /(^|\.)\$localize$/.test(expr.getTag().getText())) {
    const tpl = expr.getTemplate()
    // Both forms are needed: the RAW source says where the metadata block ends, because
    // getLiteralValue() has already turned `\\:` into `:` and the block can no longer be told
    // from the message; the COOKED value is what the message actually is, because that is
    // what Angular hands the translator.
    if (Node.isNoSubstitutionTemplateLiteral(tpl)) {
      const msg = stripI18nMeta(tpl.getText().replace(/^`|`$/g, ''), tpl.getLiteralValue())
      // A segment holding a space, a colon or an `@@` is not a path; reading it as one would
      // mint a screen at an address the application cannot have.
      return /[\s:]|@@/.test(msg) ? null : msg
    }
  }
  if (Node.isTemplateExpression(expr)) {
    let text = expr.getHead().getLiteralText()
    for (const span of expr.getTemplateSpans()) {
      const value = constantString(span.getExpression())
      if (value === null) return null
      text += value + span.getLiteral().getLiteralText()
    }
    return text
  }
  if (Node.isBinaryExpression(expr) && expr.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    const left = constantString(expr.getLeft())
    const right = left === null ? null : constantString(expr.getRight())
    return right === null ? null : left! + right
  }
  if (Node.isIdentifier(expr)) return followInitializer('constantString', expr, constantString, null)
  if (Node.isPropertyAccessExpression(expr)) {
    const obj = objectLiteralOf(expr.getExpression())
    const prop = propertyOf(obj, expr.getName())
    if (prop && Node.isPropertyAssignment(prop)) return followOnce('constantString', prop.getInitializer(), constantString, null)
    const held = memberInitializer(expr.getExpression(), expr.getName())
    if (held) return followOnce('constantString', held, constantString, null)
    // A route table is as often an enum as an object: `path: AuthRoute.Login`.
    const member = enumDeclarationOf(expr.getExpression())?.getMember(expr.getName())
    const value = member?.getValue()
    return typeof value === 'string' ? value : constantString(member?.getInitializer())
  }
  return null
}

/**
 * The initializer of `Name.member` where `Name` is a class, for a static field that nothing writes
 * ({@link staticFieldInitializer}), or a namespace import (`import * as C`), for a fixed variable
 * the module exports: the two places a route path kept in a constant can live besides an object or
 * an enum. Undefined for anything else, so a field the program may change is not read as a path.
 * A route path is read as declared whether or not the field is readonly (H4, A1); a navigation
 * target read through a field that is not readonly, or that holds a container, keeps the may mark
 * (G15).
 */
function memberInitializer(base: Node, member: string): Node | undefined {
  if (!Node.isIdentifier(base)) return undefined
  const sym = base.getSymbol()
  const target = sym?.getAliasedSymbol() ?? sym
  for (const decl of target?.getDeclarations() ?? []) {
    if (!Node.isClassDeclaration(decl)) continue
    // The field read marks a target it may change; a route path is read as declared, so outside a target read the mark is put back.
    const kept = targetMayChange
    const init = staticFieldInitializer(decl, member)
    if (!targetGuards) targetMayChange = kept
    return init
  }
  const exported = target?.getExport(member)
  for (const decl of (exported?.isAlias() ? exported.getAliasedSymbol() : exported)?.getDeclarations() ?? []) {
    if (Node.isVariableDeclaration(decl) && isFixedBinding(decl)) return decl.getInitializer()
  }
  return undefined
}

/**
 * Drop Angular's i18n metadata block from a `$localize` message, given the raw source text. The
 * block opens with a leading colon and closes at the first colon that is not escaped
 * (`:kebab-case@@routes.about:about` leaves `about`); an escaped colon (`\:`) stays inside it.
 * The scan is Angular's own `findEndOfBlock`: walk forward and, on a backslash, skip the
 * character it escapes. Testing the previous character instead misreads the closing colon of
 * `:meta\\:text` as escaped, because there the backslash escapes another backslash, so the scan
 * ran past it and returned a shorter, wrong message. A block that never closes is returned
 * whole; it holds a colon, and the caller refuses a segment that does.
 */
function stripI18nMeta(raw: string, cooked: string): string {
  if (!cooked.startsWith(':')) return cooked
  // Angular's findEndOfBlock walks the cooked and raw strings in step: a backslash in RAW
  // skips the next raw character, and the block marker is tested on COOKED. Both halves
  // matter. Testing the raw string instead closed the block in the wrong place when an
  // escaped backslash preceded the real closing colon; returning the raw remainder instead
  // of the cooked one minted `/ab\\ncd` for a message that is really two lines, which the
  // caller would have refused as a path had it been given what Angular produces.
  for (let c = 1, r = 1; c < cooked.length; c++, r++) {
    if (raw[r] === '\\') r++
    else if (cooked[c] === ':') return cooked.slice(c + 1)
  }
  // No closing colon at all: the whole literal is a malformed block, not a path.
  return cooked
}

/** The enum an identifier names, following imports within the project, or undefined. */
function enumDeclarationOf(expr: Node): EnumDeclaration | undefined {
  if (!Node.isIdentifier(expr)) return undefined
  const sym = expr.getSymbol()
  for (const decl of sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []) {
    if (Node.isEnumDeclaration(decl)) return decl
  }
  return undefined
}

/**
 * The string array an identifier or property-access chain ultimately names, or null. A route
 * table commonly ships the link beside the path (`routerLink: ['/blog']`), and a component
 * binds its template to that field, so the link is only readable through the chain.
 */
export function constantStringArray(expr: Node | undefined): string[] | null {
  if (!expr) return null
  if (Node.isAsExpression(expr) || Node.isParenthesizedExpression(expr) || Node.isSatisfiesExpression(expr)) return constantStringArray(expr.getExpression())
  if (Node.isIdentifier(expr)) return targetGuards && !identifierReadable(expr) ? null : followInitializer('constantStringArray', expr, constantStringArray, null)
  if (Node.isPropertyAccessExpression(expr)) {
    const obj = objectLiteralOf(expr.getExpression())
    const prop = propertyOf(obj, expr.getName())
    return prop && Node.isPropertyAssignment(prop) ? followOnce('constantStringArray', prop.getInitializer(), constantStringArray, null) : null
  }
  if (!Node.isArrayLiteralExpression(expr)) return null
  const out: string[] = []
  for (const el of expr.getElements()) {
    const v = constantString(el)
    if (v === null) return null
    out.push(v)
  }
  return out
}

/**
 * Resolve a dotted name as a template or a call writes it — `cancelRoute`,
 * `publicRoutes.blog.routerLink`, `AuthRoute.Login`, `this.previewLocation` — to the constant
 * it names, as a string or an array of segments. The head is looked for among the component's
 * own fields, the file's module constants and its imports; each further segment is read off an
 * object literal or an enum. Returns null for a name whose value is only known at run time.
 */
export function constantForName(sf: SourceFile, text: string, site?: Node): string[] | string | null {
  const viaThis = text.startsWith('this.')
  const parts = text.replace(/^this\./, '').split('.')
  const head = parts.shift()
  if (!head || !/^[A-Za-z_$][\w$]*$/.test(head)) return null
  let node = headInitializer(sf, head, viaThis, site)
  for (const seg of parts) {
    if (!node) return null
    if (Node.isClassDeclaration(node)) {
      node = staticFieldInitializer(node, seg)
      continue
    }
    const obj = objectLiteralOf(node)
    const prop = propertyOf(obj, seg)
    if (prop && Node.isPropertyAssignment(prop)) {
      node = prop.getInitializer()
      continue
    }
    const member = Node.isEnumDeclaration(node) ? node.getMember(seg) : undefined
    if (!member) return null
    const v = member.getValue()
    if (typeof v === 'string') return v
    node = member.getInitializer()
  }
  return constantStringArray(node) ?? constantString(node)
}

/**
 * The expression a route-table builder returns. A table that ships the link beside the path
 * commonly ships it as a function of the parameter —
 * `routerLink: (id) => ['/account', 'access', id, 'update']` — so the destination is written
 * out in full and only the parameter is unknown. Resolves `X.y.routerLink` through the
 * constant chain to that arrow and hands back what it returns.
 */
export function builderReturn(expr: Node | undefined): Node | undefined {
  if (!expr) return undefined
  let fn: Node | undefined
  if (Node.isIdentifier(expr)) fn = declaredInitializer(expr) ?? functionNamed(expr)
  else if (Node.isPropertyAccessExpression(expr)) {
    const obj = objectLiteralOf(expr.getExpression())
    const prop = obj?.getProperty(expr.getName())
    fn = prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : staticMethod(expr)
  }
  if (!fn) return undefined
  if (Node.isMethodDeclaration(fn) || Node.isFunctionDeclaration(fn)) {
    const block = fn.getBody()
    if (!block || !Node.isBlock(block)) return undefined
    const rets = block.getDescendantsOfKind(SyntaxKind.ReturnStatement)
    return rets.length === 1 ? rets[0]?.getExpression() : undefined
  }
  if (!(Node.isArrowFunction(fn) || Node.isFunctionExpression(fn))) return undefined
  const body = fn.getBody()
  if (!Node.isBlock(body)) return body
  const returns = body.getDescendantsOfKind(SyntaxKind.ReturnStatement)
  return returns.length === 1 ? returns[0]?.getExpression() : undefined
}

/** The function declaration a name refers to, for a helper written `function f() {}`. */
function functionNamed(id: Node): Node | undefined {
  const sym = id.getSymbol()
  for (const decl of sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []) {
    if (Node.isFunctionDeclaration(decl)) return decl
  }
  return undefined
}

/**
 * The static method a `Class.name` access refers to. A route-table wrapper is as often written as
 * a static method as as an arrow (mifos declares `Route.withShell`), and a reader that cannot
 * follow one cannot tell what prefix the wrapper mounts its argument under.
 */
function staticMethod(access: Node): Node | undefined {
  if (!Node.isPropertyAccessExpression(access)) return undefined
  const target = access.getExpression()
  if (!Node.isIdentifier(target)) return undefined
  const sym = target.getSymbol()
  for (const decl of sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []) {
    if (!Node.isClassDeclaration(decl)) continue
    const method = decl.getStaticMethod(access.getName())
    if (method) return method
  }
  return undefined
}

/** The initializer of a variable declaration, only when the binding is never written again and, for a navigation target, its object is not written either. */
function fixedInitializer(decl: VariableDeclaration | undefined): Node | undefined {
  return decl && isFixedBinding(decl) && !(targetGuards && !objectReadable(decl)) ? decl.getInitializer() : undefined
}

/** Where a name can come from: a member of the component, which ends the search once the class declares one, else (for a bare name, not a `this.` one) a module constant or an import. */
function headInitializer(sf: SourceFile, name: string, viaThis: boolean, site: Node | undefined): Node | undefined {
  const member = classMember(sf, name, site, viaThis || !site)
  if (member.found || viaThis) return member.init
  const own = fixedInitializer(sf.getVariableDeclaration(name))
  if (own) return own
  const localEnum = sf.getEnum(name) ?? sf.getClass(name)
  if (localEnum) return localEnum
  for (const imp of sf.getImportDeclarations()) {
    const named = imp.getNamedImports().find((nn) => (nn.getAliasNode()?.getText() ?? nn.getName()) === name)
    if (!named) continue
    const dep = imp.getModuleSpecifierSourceFile() ?? resolveRelative(sf, imp.getModuleSpecifierValue())
    if (!dep) continue
    const real = named.getName()
    const init = fixedInitializer(dep.getVariableDeclaration(real)) ?? dep.getEnum(real) ?? dep.getClass(real)
    if (init) return init
  }
  return undefined
}

/** What a navigation target can know of a field's value: the program changes it, no change is found but constancy is not shown, or it is shown constant. */
type FieldValue = 'changes' | 'unshown' | 'constant'

/**
 * Whether a field holds the value it is declared with (decision G15), as the class `reader`
 * sees it: `prop` is declared by `decl`, which is `reader` or a base of it. It `changes` when
 * Angular or the program writes it: a decorator (input, query, host binding) on the property
 * in any class of the chain, so an inherited input stays one when the reader redeclares it, a name in the
 * `inputs` of any component or directive up the chain, a write by any class of the chain, or a
 * write or two-way binding in the reader's template, or code elsewhere in the project that
 * assigns it (`c.dest = …`, `Object.assign(c, …)`, a write through a structural alias; see
 * {@link propertyWritten}, which also finds these for a readonly field). It is `unshown` when nothing writes it that
 * was found but nothing shows it constant either: it is not readonly (any code outside the class
 * can write it), a base above the declaration declares the name or cannot be resolved, or the
 * file holds more than one component and the reader is not paired with its class, by the site or
 * the template being read. Otherwise it is `constant`. The analysis reads other values with the target guards on, so the mark it may
 * set on the way is dropped.
 */
function fieldValue(sf: SourceFile, reader: ClassDeclaration, decl: ClassDeclaration, prop: PropertyDeclaration, name: string, paired: boolean): FieldValue {
  const kept = targetMayChange
  try {
    const found = memberChanges(reader, prop)
    if (found === 'changes') return 'changes'
    const use = fieldUseOf(reader, prop, name)
    if (use === 'written') return 'changes'
    return aboveDeclares(decl, name) || !paired || found === 'unreadable' || use === 'escapes' || !prop.isReadonly() ? 'unshown' : 'constant'
  } finally {
    targetMayChange = kept
  }
}

/**
 * The part of decision G15 that decides a field `changes`, shared by {@link fieldValue} and the
 * own-route test of nav.ts: `member` (a field or constructor parameter property of `reader` or a
 * base of it) is `changes` when a decorator sits on the name in any class of the chain, an `inputs`
 * entry up the chain names it, a class of the chain writes it, the project assigns it
 * ({@link propertyWritten}), or the reader's template writes or two-way binds it. It is `unreadable`
 * when some `inputs` metadata in the chain or the template cannot be read, and `no` otherwise.
 */
export function memberChanges(reader: ClassDeclaration, member: PropertyDeclaration | ParameterDeclaration): 'changes' | 'unreadable' | 'no' {
  const name = member.getName()
  const chain = classChain(reader)
  if (chain.some((c) => c.getProperty(name)?.getDecorators().length || c.getConstructors().some((k) => k.getParameter(name)?.getDecorators().length))) return 'changes'
  let declared: 'unreadable' | 'no' = 'no'
  for (const c of chain) {
    const found = metadataInput(c, name)
    if (found === 'yes') return 'changes'
    if (found === 'unreadable') declared = 'unreadable'
  }
  for (const c of chain) {
    const written = writtenNames(c)
    if (written === 'all' || written.has(name)) return 'changes'
  }
  if (propertyWritten(member)) return 'changes'
  const text = templateTextOf(reader)
  if (templateUseOf(text, name, undefined) === 'written') return 'changes'
  const events = eventBindings(reader).map(({ expr }) => ({ kind: 'event' as const, source: expr }))
  if (events.some(({ source }) => source.includes("'") && source.includes('"'))) return 'changes'
  if (expressionsUseOf(events, name, undefined) === 'written') return 'changes'
  return text === null || parsedTemplate(text).unread ? 'unreadable' : declared
}

/**
 * Whether `call` is a `Router.navigate` or `Router.navigateByUrl` call, the model's navigation
 * sites: a property call of that name whose member the project does not declare
 * itself. A member the project declares, a component's or a service's own method, runs its own
 * body, which the reader follows instead. A member whose declaration does not resolve, as the
 * router's does not where its package is not installed, is taken for the router's.
 */
export function isRouterNavigation(call: CallExpression): boolean {
  const e = call.getExpression()
  if (!Node.isPropertyAccessExpression(e) || !/^navigate(ByUrl)?$/.test(e.getName())) return false
  const sym = e.getNameNode().getSymbol()
  const decls = (sym?.getAliasedSymbol() ?? sym)?.getDeclarations() ?? []
  return decls.length === 0 || decls.some((d) => d.getSourceFile().isDeclarationFile() || d.getSourceFile().isInNodeModules())
}

/**
 * Whether every reference to `decl` anywhere in the project (its own name aside) sits where
 * `allowed` accepts a read (decision G20). One shared test for every value or body the tool trusts
 * for a must edge: an argument, an alias, an element access, a spread, a write, an `Object.assign`
 * target, the receiver of a mutating call or a return value is not a position `allowed` accepts,
 * so it makes `decl` untrusted without a finder for each form.
 */
export function onlyReadsAt(decl: ClassDeclaration | VariableDeclaration, allowed: (ref: Node) => boolean): boolean {
  return decl.findReferencesAsNodes().every((ref) => ref.getParent() === decl || allowed(ref))
}

/** Every class derived from `cls` anywhere in the project, transitively. */
export function derivedClassesOf(cls: ClassDeclaration): ClassDeclaration[] {
  const seen = new Set<ClassDeclaration>()
  const queue = [cls]
  for (let c = queue.pop(); c; c = queue.pop()) {
    for (const d of c.getDerivedClasses()) {
      if (seen.has(d)) continue
      seen.add(d)
      queue.push(d)
    }
  }
  return [...seen]
}

/** Whether the template of `cls` is declared but cannot be read, so a write in it cannot be ruled out. */
export function templateUnreadable(cls: ClassDeclaration): boolean {
  const text = templateTextOf(cls)
  return text === null || parsedTemplate(text).unread
}

/**
 * Whether code anywhere in the project assigns the property `prop` (decision G15, also for a
 * readonly field, which only a receiver typed as something else can write). Found by the
 * references of the declaration (`c.dest = …`, `Host.DEST = …`, an element access with its name, a
 * compound form, `++`, a destructuring target), which a readonly field has none to find, and by
 * {@link writtenStructurally}. A write the types do not reach (a receiver cast to `any`) is not found.
 * `prop` may also be a constructor parameter property, which is a field of its class.
 */
export function propertyWritten(prop: PropertyDeclaration | ParameterDeclaration): boolean {
  const byReference = !prop.isReadonly() && prop.findReferencesAsNodes().some((ref) => {
    const access = ref.getParent()
    const used = (Node.isPropertyAccessExpression(access) && access.getNameNode() === ref) || (Node.isElementAccessExpression(access) && access.getArgumentExpression() === ref) ? access : undefined
    return used !== undefined && isWriteReference(used, prop)
  })
  return byReference || writtenStructurally(prop)
}

/**
 * Whether code replaces the instance member `m` of a class at run time (G20): a write to a field
 * (see {@link propertyWritten}), or, for a method, any write the types reach (`this.go = …`,
 * `Object.assign(this, { go })`, see {@link writtenStructurally}), after which a call runs the
 * new value and not the declared body.
 */
export function memberReplaced(m: MethodDeclaration | PropertyDeclaration): boolean {
  return (Node.isPropertyDeclaration(m) ? propertyWritten(m) : writtenStructurally(m)) || definedOver(m)
}

const defineCallsCache = new WeakMap<object, CallExpression[]>()

/** Every `Object.defineProperty` and `Object.defineProperties` call of the project, found by binding. */
function defineCalls(sf: SourceFile): CallExpression[] {
  const project = sf.getProject()
  const known = defineCallsCache.get(project)
  if (known) return known
  const out: CallExpression[] = []
  for (const file of project.getSourceFiles()) {
    if (file.isDeclarationFile()) continue
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression()
      if (Node.isPropertyAccessExpression(callee) && /^definePropert(y|ies)$/.test(callee.getName()) && callee.getExpression().getType().getSymbol()?.getName() === 'ObjectConstructor') out.push(call)
    }
  }
  defineCallsCache.set(project, out)
  return out
}

/**
 * The `this` keywords `e` may name (G20): `this` itself, or through a variable, every value
 * (after casts) its initialiser or a later `=` assignment gives it, followed the same way. These
 * name an instance whatever the variable's declared type.
 */
function thisNamed(e: Node, depth = 0): Node[] {
  const x = withoutCasts(e)
  if (x.getKind() === SyntaxKind.ThisKeyword) return [x]
  if (depth > 4 || !Node.isIdentifier(x)) return []
  const decl = x.getSymbol()?.getValueDeclaration()
  if (!decl || !Node.isVariableDeclaration(decl)) return []
  const assigned = decl.findReferencesAsNodes().flatMap((ref) => {
    const parent = ref.getParent()
    return Node.isBinaryExpression(parent) && parent.getLeft() === ref && parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken ? [parent.getRight()] : []
  })
  return [decl.getInitializer(), ...assigned].flatMap((v) => (v ? thisNamed(v, depth + 1) : []))
}

/**
 * Whether an `Object.defineProperty` or `Object.defineProperties` call may define the instance
 * member `m` (G20): its target is a value of a type the class can be (`this` among them; a plain
 * `{}`, `object`, `unknown` or `any` is searched only when it names a `this` whose class the class
 * can be), and its key names the member or is not a constant, or its descriptor map names it or
 * cannot be read.
 */
function definedOver(m: MethodDeclaration | PropertyDeclaration): boolean {
  const cls = m.getParent()
  if (!Node.isClassDeclaration(cls)) return false
  const name = m.getName()
  const held = cls.getType()
  const fits = (node: Node): boolean => {
    const seen = node.getType()
    // `this` is a type parameter whose constraint is the class.
    const type = seen.isTypeParameter() ? (seen.getConstraint() ?? seen) : seen
    return held.isAssignableTo(type) || type.getSymbol() === cls.getSymbol()
  }
  return defineCalls(m.getSourceFile()).some((call) => {
    const [target, key] = call.getArguments()
    if (!target) return false
    const seen = withoutCasts(target).getType()
    const type = seen.isTypeParameter() ? (seen.getConstraint() ?? seen) : seen
    const loose = type.isAny() || ['{}', 'object', 'unknown'].includes(type.getText())
    if (loose ? !thisNamed(target).some(fits) : !fits(withoutCasts(target))) return false
    if (/defineProperty$/.test(call.getExpression().getText())) {
      const k = key ? constKeyValue(key) : null
      return k === null || k === name
    }
    const map = key ? withoutCasts(key) : undefined
    return !map || !Node.isObjectLiteralExpression(map) || map.getProperties().some((p) => !Node.isPropertyAssignment(p) && !Node.isShorthandPropertyAssignment(p) && !Node.isMethodDeclaration(p)) || map.getProperty(name) !== undefined
  })
}

/** What a project assigns through: every property-name write by the name it writes, every element write whose key is not a constant (it may write any name), every `Object.assign` call, and every cast (`as`, `<T>`). */
interface ProjectWrites { named: Map<string, Node[]>; keyed: Node[]; assigns: CallExpression[]; casts: Node[]; unreadableAssign: boolean }

const projectWritesCache = new WeakMap<object, ProjectWrites>()

/** The writes of a project, collected in one walk of its files and kept for the run. */
function projectWrites(sf: SourceFile): ProjectWrites {
  const project = sf.getProject()
  const known = projectWritesCache.get(project)
  if (known) return known
  const found: ProjectWrites = { named: new Map(), keyed: [], assigns: [], casts: [], unreadableAssign: false }
  for (const file of project.getSourceFiles()) {
    file.forEachDescendant((node) => {
      if (Node.isAsExpression(node) || Node.isTypeAssertion(node)) found.casts.push(node)
      let name: string | null = null
      if (Node.isPropertyAccessExpression(node)) name = node.getName()
      else if (Node.isElementAccessExpression(node)) name = node.getArgumentExpression() ? constKeyValue(node.getArgumentExpression()!) : null
      if (isObjectAssignRef(node)) {
        const call = node.getParent()
        if (Node.isCallExpression(call) && call.getExpression() === node) found.assigns.push(call)
        else found.unreadableAssign = true
      }
      if (name !== null && isWriteReference(node, node)) found.named.set(name, [...(found.named.get(name) ?? []), node])
      else if (name === null && Node.isElementAccessExpression(node) && isWriteReference(node, node)) found.keyed.push(node)
    })
  }
  projectWritesCache.set(project, found)
  return found
}

/**
 * Whether `node` is a reference to the `assign` member of `ObjectConstructor`, found by binding and
 * not by spelling: `Object.assign` through any receiver (`globalThis.Object`, an alias of `Object`),
 * an element access with the key `'assign'`, or a destructured `assign`.
 */
function isObjectAssignRef(node: Node): boolean {
  if (Node.isElementAccessExpression(node)) return mayNameKey(node, 'assign') && node.getExpression().getType().getSymbol()?.getName() === 'ObjectConstructor'
  const named = Node.isPropertyAccessExpression(node) ? node.getNameNode() : Node.isBindingElement(node) ? (node.getPropertyNameNode() ?? node.getNameNode()) : undefined
  if (!named || !Node.isIdentifier(named) || named.getText() !== 'assign') return false
  const member = Node.isBindingElement(node) ? node.getParent().getType().getProperty('assign') : named.getSymbol()
  return (member?.getDeclarations() ?? []).some((d) => Node.isMethodSignature(d) && d.getSourceFile().isDeclarationFile() && d.getParent().getSymbol()?.getName() === 'ObjectConstructor')
}

/** Whether the key of the element write `access` can be the name `name`: not when its type is a number, or string literals that do not include it. */
function mayNameKey(access: Node, name: string): boolean {
  const key = Node.isElementAccessExpression(access) ? access.getArgumentExpression() : undefined
  if (!key) return true
  const type = key.getType()
  const parts = type.isUnion() ? type.getUnionTypes() : [type]
  return parts.some((part) => (part.isStringLiteral() ? part.getLiteralValue() === name : !part.isNumber() && !part.isNumberLiteral()))
}

/** The expression with every wrapper that only changes its static type removed: parentheses, `as`, `<T>`, `satisfies` and `!`. */
function withoutCasts(node: Node): Node {
  let cur = node
  while (Node.isParenthesizedExpression(cur) || Node.isAsExpression(cur) || Node.isTypeAssertion(cur) || Node.isSatisfiesExpression(cur) || Node.isNonNullExpression(cur)) cur = cur.getExpression()
  return cur
}

/**
 * Whether code writes the property `prop` through a receiver the references of its declaration do
 * not reach, because its type is another one the class is assignable to: an assignment to a
 * property of that name through such a receiver (`const H: { DEST: string } = Host; H.DEST = …`), an
 * element write with a key that is not a constant, which may write any property, or an
 * `Object.assign` to such a target (a plain `object` or `{}` included, which takes the call without
 * a cast) whose source names the key (or cannot be read, when the target has the property), or a
 * cast of the class itself to `unknown`, `object`, `{}` or a map type, through which any name can be written. A receiver is taken both as written and with its casts removed, so `(c as
 * unknown as Record<string, string>)['dest'] = …` writes through `c`; a receiver with an index
 * signature is a dictionary, not the class; one typed as a type
 * parameter, `unknown` or `object` can be the class, except a `this` type, which TypeScript bounds by
 * the class it is written in: it can be the class only when the class is assignable to that one
 * (`this` in an unrelated class never is). The class stands as its instance, or as itself
 * for a static field. The property of another class that happens to share the name is a different
 * field, and a receiver typed `any` is not searched.
 */
export function writtenStructurally(prop: PropertyDeclaration | ParameterDeclaration | MethodDeclaration): boolean {
  const owner = prop.getParent()
  const cls = Node.isConstructorDeclaration(owner) ? owner.getParent() : owner
  if (!Node.isClassDeclaration(cls)) return false
  const isStatic = (Node.isPropertyDeclaration(prop) || Node.isMethodDeclaration(prop)) && prop.isStatic()
  const name = prop.getName()
  const held = isStatic ? cls.getSymbol()?.getTypeAtLocation(cls) : cls.getType()
  if (!held) return false
  /** Whether a receiver of type `type` can hold the class: its instance, or the class itself for a static member. */
  const canBe = (type: Type, depth = 0): boolean => {
    // A map type (an index signature) is a dictionary the program fills, not the class; an unresolved import makes its values `any`, which every class is assignable to.
    if (type.isAny() || type.getStringIndexType() !== undefined || type.getNumberIndexType() !== undefined || otherClassField(type, name, cls)) return false
    if (type.isUnknown()) return true
    if (type.isTypeParameter()) {
      const self = type.getSymbol()?.getDeclarations()[0]
      if (self && (Node.isClassDeclaration(self) || Node.isClassExpression(self))) return held.isAssignableTo(self.getType())
      const bound = type.getConstraint()
      return !bound || (depth < 4 && canBe(bound, depth + 1))
    }
    return held.isAssignableTo(type)
  }
  // `{}`, `object` and `unknown`, optional or not, hold no property to write, so a write compiles through one only after a cast; written plainly it is a type the reader could not resolve.
  const reaches = (receiver: Node, plainOk = false): boolean => {
    const bare = withoutCasts(receiver)
    return [receiver, bare].some((node) => {
      const raw = node.getType()
      const present = raw.isUnion() ? raw.getUnionTypes().filter((t) => !t.isNull() && !t.isUndefined()) : [raw]
      const type = present.length === 1 ? present[0]! : raw
      return (plainOk || bare !== receiver || !['{}', 'object', 'unknown'].includes(type.getText())) && canBe(type)
    })
  }
  const writes = projectWrites(prop.getSourceFile())
  if (writes.unreadableAssign) return true
  const receiverOf = (w: Node): Node => (Node.isPropertyAccessExpression(w) || Node.isElementAccessExpression(w) ? w.getExpression() : w)
  // A cast of the class itself to a type that holds anything lets code write through the result by any name.
  const clsSymbol = cls.getSymbol()?.compilerSymbol
  const escapes = writes.casts.some((cast) => {
    const type = cast.getType()
    if (!['unknown', 'object', '{}'].includes(type.getText()) && type.getStringIndexType() === undefined && type.getNumberIndexType() === undefined) return false
    const inner = withoutCasts(cast).getType()
    return inner.getSymbol()?.compilerSymbol === clsSymbol && (inner.getConstructSignatures().length > 0) === isStatic
  })
  if (escapes) return true
  if ([...(writes.named.get(name) ?? []), ...writes.keyed.filter((w) => mayNameKey(w, name))].some((w) => reaches(receiverOf(w)))) return true
  return writes.assigns.some((call) => {
    const [target, ...sources] = call.getArguments()
    if (target === undefined) return false
    const bare = withoutCasts(target)
    if (Node.isObjectLiteralExpression(bare) || Node.isArrayLiteralExpression(bare) || !reaches(target, true)) return false
    const has = bare.getType().getProperty(name) !== undefined || target.getType().getProperty(name) !== undefined
    return sources.some((src) => mayAssignKey(src, name, !has))
  })
}

/** Whether the property `name` of `type` is declared as a field of a class other than `cls`: a field of its own, not an alias of the one `cls` declares. */
function otherClassField(type: Type, name: string, cls: ClassDeclaration): boolean {
  const decls = type.getProperty(name)?.getDeclarations() ?? []
  return decls.length > 0 && decls.every((d) => (Node.isPropertyDeclaration(d) || Node.isGetAccessorDeclaration(d) || Node.isSetAccessorDeclaration(d) || (Node.isParameterDeclaration(d) && d.isParameterProperty())) && d.getFirstAncestorByKind(SyntaxKind.ClassDeclaration) !== cls)
}

/** Whether the source of an `Object.assign` may set the key `name`: it names it, or its keys cannot be read (which only `named` rules out). */
function mayAssignKey(src: Node, name: string, named = false): boolean {
  const obj = Node.isObjectLiteralExpression(src) ? src : objectLiteralOf(src)
  if (!obj || !Node.isObjectLiteralExpression(obj)) return !named
  return obj.getProperties().some((p) => {
    if (!Node.isPropertyAssignment(p) && !Node.isShorthandPropertyAssignment(p) && !Node.isMethodDeclaration(p)) return !named
    const key = p.getNameNode()
    if (Node.isComputedPropertyName(key)) return constKeyValue(key.getExpression()) === null ? !named : constKeyValue(key.getExpression()) === name
    return (Node.isStringLiteral(key) ? key.getLiteralValue() : key.getText()) === name
  })
}

/**
 * The initializer of the static field `name` of `cls`, for a navigation target or a route path
 * written `Class.name` (decision G15, H4): none when the field is not a plain property, carries a decorator
 * or is assigned anywhere in the project; otherwise the declared value, with the target marked as
 * one the program may change unless the field is readonly and holds a plain value and the class
 * does not escape ({@link classEscapes}). A template cannot name a static field, so only code is searched.
 */
function staticFieldInitializer(cls: ClassDeclaration, name: string): Node | undefined {
  const prop = cls.getStaticProperty(name)
  if (!prop || !Node.isPropertyDeclaration(prop) || prop.getDecorators().length > 0 || propertyWritten(prop)) return undefined
  const init = prop.getInitializer()
  const literal = init ? containerOf(init) : undefined
  // A mutator or an element write on the array or object it holds changes the field's value as a write to the field does.
  if (literal && !analysing.has(prop) && staticContainerWritten(prop, literal)) return undefined
  if (init && (!prop.isReadonly() || literal || classEscapes(cls))) targetMayChange = true
  return init
}

const classEscapeCache = new WeakMap<ClassDeclaration, boolean>()
const REFLECTIVE_WRITE = /^(Object\.(defineProperty|defineProperties)|Reflect\.(set|defineProperty))$/

/**
 * Whether the class `cls` escapes as a value (G15, review of 24 Nov): a reference outside a spec,
 * through casts and parentheses, initializes another binding or is assigned (`const K: any = C`), or
 * is the target of a reflective write (`Object.defineProperty(C, …)`, `Reflect.set(C, …)`). The
 * reader does not follow writes through such an alias or call, so a target read through one of the
 * class's static fields is at most may. A class handed to a function the reader can read is left to
 * the write analysis of that function's parameter ({@link writtenStructurally}).
 */
function classEscapes(cls: ClassDeclaration): boolean {
  const known = classEscapeCache.get(cls)
  if (known !== undefined) return known
  const name = cls.getNameNode()
  const found = name !== undefined && name.findReferencesAsNodes().some((ref) => {
    if (ref === name || /\.(spec|test|stories|cy)\.[tj]s$/.test(ref.getSourceFile().getFilePath())) return false
    let v: Node = ref
    for (let p = v.getParent(); p && (Node.isParenthesizedExpression(p) || Node.isAsExpression(p) || Node.isSatisfiesExpression(p) || Node.isNonNullExpression(p) || Node.isTypeAssertion(p)); p = v.getParent()) v = p
    const parent = v.getParent()
    if (Node.isVariableDeclaration(parent)) return parent.getInitializer() === v
    if (Node.isBinaryExpression(parent)) return parent.getRight() === v && parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    return Node.isCallExpression(parent) && parent.getArguments()[0] === v && REFLECTIVE_WRITE.test(parent.getExpression().getText())
  })
  classEscapeCache.set(cls, found)
  return found
}

/** Whether code writes the array or object `literal` held by the static field `prop`, as {@link fieldUseOf} judges an instance field's. */
function staticContainerWritten(prop: PropertyDeclaration, literal: Container | undefined): boolean {
  const kept = targetMayChange
  analysing.add(prop)
  try {
    return codeUseOf(prop, literal) === 'written'
  } finally {
    targetMayChange = kept
    analysing.delete(prop)
  }
}

/** The expression `forwardRef(() => X)` defers to, or `e` itself. */
export function unwrapForwardRef(e: Node): Node {
  if (!Node.isCallExpression(e) || !isPackageExport(e.getExpression(), '@angular/core', 'forwardRef')) return e
  const fn = e.getArguments()[0]
  const body = fn && Node.isArrowFunction(fn) ? fn.getBody() : undefined
  return body && !Node.isBlock(body) ? body : e
}

/**
 * Whether the object literal `obj` is metadata in the form the reader shows (G20): written directly,
 * with no `as`, `satisfies`, `<T>`, `!` or parenthesis around it, and every member `name: value`
 * under an identifier or string key written without escapes, no name twice, no `__proto__` and not
 * both `template` and `templateUrl` (Angular reads the file and the inline text is never shown).
 * Anything else (a spread, a computed key, a shorthand member, a wrapper) is read but never shown:
 * Angular may evaluate it to something the reader did not see.
 */
export function plainObject(obj: ObjectLiteralExpression): boolean {
  const parent = obj.getParent()
  if (Node.isAsExpression(parent) || Node.isSatisfiesExpression(parent) || Node.isTypeAssertion(parent) || Node.isNonNullExpression(parent) || Node.isParenthesizedExpression(parent)) return false
  const seen = new Set<string>()
  return obj.getProperties().every((p) => {
    if (!Node.isPropertyAssignment(p)) return false
    const n = p.getNameNode()
    const written = n.getEnd() - n.getStart()
    const name = Node.isIdentifier(n) && written === n.compilerNode.text.length ? n.compilerNode.text : Node.isStringLiteral(n) && written === n.getLiteralValue().length + 2 ? n.getLiteralValue() : undefined
    if (name === undefined || name === '__proto__' || seen.has(name)) return false
    seen.add(name)
    return true
  }) && !(seen.has('template') && seen.has('templateUrl'))
}

/** Whether the `Component` or `Directive` metadata of `cls` is shown ({@link plainObject}); a class with no metadata argument has nothing to misread. */
export function plainComponent(cls: ClassDeclaration): boolean {
  const arg = (angularDecorator(cls, 'Component') ?? angularDecorator(cls, 'Directive'))?.getArguments()[0]
  return arg === undefined || (Node.isObjectLiteralExpression(arg) && plainObject(arg))
}

/** The object literal decorator metadata `arg` is, through parentheses and `as`, `satisfies`, `<T>` or `!` wrappers around the whole object, or `undefined` when it is not one. */
export function metadataObject(arg: Node | undefined): ObjectLiteralExpression | undefined {
  if (!arg) return undefined
  if (Node.isParenthesizedExpression(arg) || Node.isAsExpression(arg) || Node.isSatisfiesExpression(arg) || Node.isTypeAssertion(arg) || Node.isNonNullExpression(arg)) return metadataObject(arg.getExpression())
  return Node.isObjectLiteralExpression(arg) ? arg : undefined
}

/**
 * The values decorator metadata `obj` gives `key`, as Angular's AOT compiler reads it: the last
 * property whose key is a plain name, string or number. Metadata that is not plain
 * ({@link plainObject}) may evaluate to something else, so it gives `'unknown'` as well: what is
 * read still places its edges, and what it leaves out is never taken for absent.
 */
export function metadataReadings(obj: ObjectLiteralExpression, key: string): (Node | 'unknown' | undefined)[] {
  const byKey = readingsCache.get(obj) ?? new Map<string, (Node | 'unknown' | undefined)[]>()
  readingsCache.set(obj, byKey)
  const known = byKey.get(key)
  if (known) return known
  const found = readMetadata(obj, key)
  byKey.set(key, found)
  return found
}

const readingsCache = new WeakMap<ObjectLiteralExpression, Map<string, (Node | 'unknown' | undefined)[]>>()

/** The uncached step of {@link metadataReadings}. */
function readMetadata(obj: ObjectLiteralExpression, key: string): (Node | 'unknown' | undefined)[] {
  let read: Node | undefined
  for (const p of obj.getProperties()) {
    if (Node.isShorthandPropertyAssignment(p) && p.getNameNode().compilerNode.text === key) read = p.getNameNode()
    if (!Node.isPropertyAssignment(p)) continue
    const n = p.getNameNode()
    const name = Node.isIdentifier(n) ? n.compilerNode.text : Node.isStringLiteral(n) || Node.isNumericLiteral(n) ? String(n.getLiteralValue()) : undefined
    if (name === key) read = p.getInitializer()
  }
  return plainObject(obj) ? [read] : [read, 'unknown']
}

/**
 * Whether the `@Component` or `@Directive` metadata of `cls` names `name` among its `inputs`:
 * `yes` when a readable entry does (a name, `'name: alias'` or `{ name }`, through a constant or
 * a spread of a readable object), `unreadable` when a spread or an `inputs` value cannot be read
 * and so may declare it, `no` otherwise. Angular's own evaluator reads every one of these forms,
 * so a text match on the property would miss them.
 */
function metadataInput(cls: ClassDeclaration, name: string): 'yes' | 'unreadable' | 'no' {
  const arg = (angularDecorator(cls, 'Component') ?? angularDecorator(cls, 'Directive'))?.getArguments()[0]
  if (!arg) return 'no'
  const obj = metadataObject(arg)
  return obj ? inputsIn(obj, name) : 'unreadable'
}

/** The object-literal step of {@link metadataInput}: `yes` when some reading of `inputs` ({@link metadataReadings}) names it, else `unreadable` when one cannot be read, else `no`. */
function inputsIn(obj: ObjectLiteralExpression, name: string): 'yes' | 'unreadable' | 'no' {
  const states = metadataReadings(obj, 'inputs').map((v) => inputsValueNames(v, name))
  return states.includes('yes') ? 'yes' : states.includes('unreadable') ? 'unreadable' : 'no'
}

/** Whether the `inputs` value `value` names `name`: `yes`, `unreadable` when an entry or the value is not a shown form ({@link readableList}), or `no`. */
function inputsValueNames(value: Node | 'unknown' | undefined, name: string): 'yes' | 'unreadable' | 'no' {
  if (value === undefined) return 'no'
  const list = value === 'unknown' ? undefined : readableList(value)
  if (!list) return 'unreadable'
  let state: 'unreadable' | 'no' = 'no'
  for (const el of list.getElements()) {
    const entry = Node.isObjectLiteralExpression(el) ? stringProp(el, 'name') : constantString(el)
    if (entry === null) state = 'unreadable'
    else if (entry.split(':')[0]!.trim() === name) return 'yes'
  }
  return state
}

/** The initializer of a field read as `fieldValue` allows, marking the target when constancy is not shown; undefined when the field changes. */
function readField(sf: SourceFile, reader: ClassDeclaration, decl: ClassDeclaration, prop: PropertyDeclaration, name: string, paired: boolean): Node | undefined {
  const value = fieldValue(sf, reader, decl, prop, name, paired)
  if (value === 'changes') return undefined
  if (value === 'unshown') targetMayChange = true
  return prop.getInitializer()
}

/**
 * Whether the class a name is read in ({@link readingClass}) is known to be the right one: the
 * class around `site`, or the component whose template is read, or the only component of the file.
 * With several components and neither, the first is a guess and a field it holds is not shown constant.
 */
function readerIsPaired(sf: SourceFile, site: Node | undefined): boolean {
  return site?.getFirstAncestorByKind(SyntaxKind.ClassDeclaration) !== undefined || templateOwnerIn(sf) !== undefined || sf.getClasses().filter((c) => hasAngularDecorator(c, 'Component')).length <= 1
}

/** The class a name is read in: the one around `site`, else the component whose template is being read, else the file's first `@Component`. */
export function readingClass(sf: SourceFile, site: Node | undefined): ClassDeclaration | undefined {
  return site?.getFirstAncestorByKind(SyntaxKind.ClassDeclaration) ?? templateOwnerIn(sf) ?? sf.getClasses().find((c) => hasAngularDecorator(c, 'Component'))
}

/** `cls` and every base class up from it that can be resolved, nearest first. */
function classChain(cls: ClassDeclaration): ClassDeclaration[] {
  const out: ClassDeclaration[] = []
  for (let c: ClassDeclaration | undefined = cls; c && !out.includes(c); c = c.getBaseClass()) out.push(c)
  return out
}

/**
 * The member a name refers to as the reading class sees it (see {@link readingClass}), and the
 * initializer of it a navigation target may read. The lookup walks the reading class and its base
 * chain and ends at the first class that declares a member of that name (decision G15): a
 * property without an initializer, an accessor, a method or a constructor parameter property
 * gives no initializer, and so does a property that changes; so does any member found on a base
 * class rather than on the reading class itself, because the value evaluator never reads a value
 * through a base class (decision D8); the name is never looked for in an
 * unrelated class of the file or, once found, in a module binding. A base that cannot be resolved
 * before the member is found may declare it, which ends the lookup too when `strict` (a `this.`
 * name, or a template name), since a bare name in code is a module binding that the base cannot
 * hide.
 */
function classMember(sf: SourceFile, name: string, site: Node | undefined, strict: boolean): { found: boolean; init: Node | undefined } {
  const reader = readingClass(sf, site)
  if (!reader) return { found: false, init: undefined }
  const seen = new Set<ClassDeclaration>()
  for (let cls: ClassDeclaration | undefined = reader; cls && !seen.has(cls); cls = cls.getBaseClass()) {
    seen.add(cls)
    const prop = cls.getProperty(name)
    if (prop) {
      const plain = cls === reader && Node.isPropertyDeclaration(prop) && prop.getInitializer() !== undefined
      return { found: true, init: plain ? readField(sf, reader, cls, prop, name, readerIsPaired(sf, site)) : undefined }
    }
    const held = cls.getMember(name) !== undefined || cls.getConstructors().some((c) => c.getParameters().some((p) => p.isParameterProperty() && p.getName() === name))
    if (held) return { found: true, init: undefined }
    if (cls.getExtends() && !cls.getBaseClass()) return { found: strict, init: undefined }
  }
  return { found: false, init: undefined }
}

/**
 * The initializer of a property of the class that contains `site` (else the file's component),
 * by name, for a navigation target to read. A property that only a base class declares gives
 * none (decision D8); the base chain is still searched, to know where the lookup ends. A field a program or
 * Angular writes gives none; one nothing writes is read as declared, and the target is marked as
 * one the program may change unless the field is shown constant (see {@link fieldValue}). A field
 * seeded with a literal (`tag = 'x'`) that is not readonly used to give none; it is now read and
 * held at may, as the reported extractor read it.
 */
export function classPropertyInitializer(sf: SourceFile, name: string, site?: Node): Node | undefined {
  return classMember(sf, name, site, true).init
}

/** The component whose template a reader is reading, when a file holds several; see {@link readingTemplateOf}. */
let templateOwner: ClassDeclaration | undefined

/**
 * Run `read` with `cls` as the component whose template is being read, so that every reader of
 * that template (the template itself, the names it declares, the fields it reads) takes it from
 * `cls` and not from the first component of its file.
 */
export function readingTemplateOf<T>(cls: ClassDeclaration | undefined, read: () => T): T {
  const kept = templateOwner
  templateOwner = cls
  try {
    return read()
  } finally {
    templateOwner = kept
  }
}

/** The component the template being read belongs to when it is in `sf`, undefined otherwise. */
export function templateOwnerIn(sf: SourceFile): ClassDeclaration | undefined {
  return templateOwner?.getSourceFile() === sf ? templateOwner : undefined
}

/**
 * The initializer of a field a template can read: an instance field of the `@Component` class
 * itself, judged with its base chain (see {@link fieldValue}); a field only a base declares is not
 * the component's own and gives none. A static member is invisible to a template, so it gives
 * none; any other field is read as {@link fieldValue} allows, with a field that is not readonly,
 * or that a base declares, read at may and one that is an input, a query or written given none.
 */
export function templateFieldInitializer(sf: SourceFile, name: string): Node | undefined {
  const cls = templateOwnerIn(sf) ?? sf.getClasses().find((c) => hasAngularDecorator(c, 'Component'))
  const prop = cls?.getProperty(name)
  if (!cls || !prop || !Node.isPropertyDeclaration(prop) || prop.isStatic()) return undefined
  return readField(sf, cls, cls, prop, name, readerIsPaired(sf, undefined))
}

/**
 * Whether a class above `decl` declares a member of `name`, or `decl` or a class above it names
 * a base that cannot be resolved, so the base constructor and its methods run around the
 * subclass's initializer.
 */
function aboveDeclares(decl: ClassDeclaration, name: string): boolean {
  const seen = new Set<Node>()
  for (let c: ClassDeclaration | undefined = decl; c && !seen.has(c); c = c.getBaseClass()) {
    seen.add(c)
    if (c !== decl && c.getMember(name)) return true
    if (c.getExtends() && !c.getBaseClass()) return true
  }
  return false
}

/** The array literal an identifier or property-access chain ultimately names, or undefined. */
export function arrayLiteralOf(expr: Node | undefined): Node | undefined {
  if (!expr) return undefined
  if (Node.isAsExpression(expr) || Node.isParenthesizedExpression(expr) || Node.isSatisfiesExpression(expr)) return arrayLiteralOf(expr.getExpression())
  if (Node.isArrayLiteralExpression(expr)) return expr
  // A table chosen between by a build constant (`oidc ? zitadelRoutes : mifosRoutes`) is one
  // table in the build that is read, and which one is not a guess: the constant is declared in
  // the sources this reader is given. Where the condition cannot be read the whole conditional
  // is left unresolved, so the caller declares the subtree unread rather than taking an arm.
  if (Node.isConditionalExpression(expr)) {
    const truth = staticTruth(expr.getCondition())
    return truth === undefined ? undefined : arrayLiteralOf(truth ? expr.getWhenTrue() : expr.getWhenFalse())
  }
  if (Node.isIdentifier(expr)) return targetGuards && !identifierReadable(expr) ? undefined : followInitializer('arrayLiteralOf', expr, arrayLiteralOf, undefined)
  if (Node.isPropertyAccessExpression(expr)) {
    const obj = objectLiteralOf(expr.getExpression())
    const prop = obj?.getProperty(expr.getName())
    return prop && Node.isPropertyAssignment(prop) ? followOnce('arrayLiteralOf', prop.getInitializer(), arrayLiteralOf, undefined) : undefined
  }
  return undefined
}

/**
 * The route arrays both arms of a conditional name, whether or not the condition can be read.
 * The arm the build does not take is mounted NOWHERE, so a caller that claims only the selected
 * one leaves the other to a root scan, which mints it unprefixed: `/legacy` beside the real
 * `/users/modern`, at an address the application mounts nothing at.
 */
export function conditionalArrayArms(expr: Node | undefined): Node[] {
  const cond = conditionalOf(expr)
  if (!cond) return []
  const out: Node[] = []
  for (const arm of [cond.getWhenTrue(), cond.getWhenFalse()]) {
    const arr = arrayLiteralOf(arm)
    if (arr && Node.isArrayLiteralExpression(arr) && !out.includes(arr)) out.push(arr)
  }
  return out
}

/** The conditional an expression ultimately names, through names and casts only. */
function conditionalOf(expr: Node | undefined): ConditionalExpression | undefined {
  if (!expr) return undefined
  if (Node.isAsExpression(expr) || Node.isParenthesizedExpression(expr) || Node.isSatisfiesExpression(expr)) return conditionalOf(expr.getExpression())
  if (Node.isConditionalExpression(expr)) return expr
  if (Node.isIdentifier(expr)) return followInitializer('conditionalOf', expr, conditionalOf, undefined)
  return undefined
}

/**
 * The truth value of a condition the sources fix, or undefined when nothing here reads it. Only
 * what a build constant can be: a boolean literal, a name or property chain that resolves to one,
 * and a negation of either. Anything that depends on run-time state answers undefined, because a
 * reader that guessed would place a table the build does not mount.
 */
function staticTruth(expr: Node | undefined): boolean | undefined {
  if (!expr) return undefined
  if (Node.isAsExpression(expr) || Node.isParenthesizedExpression(expr) || Node.isSatisfiesExpression(expr)) return staticTruth(expr.getExpression())
  if (Node.isTrueLiteral(expr)) return true
  if (Node.isFalseLiteral(expr)) return false
  if (Node.isPrefixUnaryExpression(expr) && expr.getOperatorToken() === SyntaxKind.ExclamationToken) {
    const inner = staticTruth(expr.getOperand())
    return inner === undefined ? undefined : !inner
  }
  if (Node.isIdentifier(expr)) return followInitializer('staticTruth', expr, staticTruth, undefined)
  if (Node.isPropertyAccessExpression(expr)) {
    const obj = objectLiteralOf(expr.getExpression())
    const prop = obj?.getProperty(expr.getName())
    return prop && Node.isPropertyAssignment(prop) ? followOnce('staticTruth', prop.getInitializer(), staticTruth, undefined) : undefined
  }
  return undefined
}

/**
 * The object literal an identifier or property-access chain ultimately names, or undefined. A
 * call is followed only when its callee is a freeze: the one wrapper known to hand its argument
 * back unchanged, which is what lets a route table written `Object.freeze({...})` be read at all.
 * A shared route table is often wrapped that way (bitwarden writes
 * `export const AuthRoute = Object.freeze({...})`), the wrapper is transparent for reading a path
 * out of the table, and not following it left 27 of bitwarden's declared paths as unresolvable
 * expressions (`AuthRoute.Login`) when the literal was one call away, in both tools, so they
 * agreed about screens neither could see. Following any one-argument call instead is wrong,
 * because `f(x)` returns whatever f builds from x and not x itself: `writtenNames` reads the
 * argument of `Object.assign(this, f(x))` through this function, so following `f` would read x's
 * keys as the fields written and leave the field `f` actually writes untrusted-as-state, which
 * draws a must edge to a stale initializer. The callee's name therefore decides, and nothing but
 * a freeze is followed. For a navigation target an identifier whose object the program writes
 * gives no literal and one whose object escapes gives it with the target marked as one the
 * program may change; a route table is read as declared. `Class.field` names the object a static
 * field nothing writes holds, as `OBJ.key` names a member (H4).
 */
export function objectLiteralOf(expr: Node): ObjectLiteralExpression | undefined {
  if (Node.isCallExpression(expr)) {
    const args = expr.getArguments()
    const only = args[0]
    return args.length === 1 && only && FREEZE_CALLEE.test(expr.getExpression().getText()) ? objectLiteralOf(only) : undefined
  }
  if (Node.isAsExpression(expr) || Node.isParenthesizedExpression(expr) || Node.isSatisfiesExpression(expr)) return objectLiteralOf(expr.getExpression())
  if (Node.isObjectLiteralExpression(expr)) return expr
  if (Node.isIdentifier(expr)) {
    if (targetGuards && !identifierReadable(expr)) return undefined
    return followInitializer('objectLiteralOf', expr, (init) => (init ? objectLiteralOf(init) : undefined), undefined)
  }
  if (Node.isPropertyAccessExpression(expr)) {
    const obj = objectLiteralOf(expr.getExpression())
    const prop = propertyOf(obj, expr.getName())
    // With no object literal before the dot, `Class.field` names the object a static field holds (H4).
    const init = prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : obj ? undefined : memberInitializer(expr.getExpression(), expr.getName())
    return followOnce('objectLiteralOf', init, (x) => (x ? objectLiteralOf(x) : undefined), undefined)
  }
  return undefined
}

/** How the program uses the object a variable holds: it writes it, lets it escape, or only reads properties off it. */
type ObjectUse = 'written' | 'escapes' | 'constant'

/** The calls that write the object they are given as first argument; any other call that is given it is an escape. */
const WRITING_CALLEE = /^Object\.(assign|defineProperty|defineProperties|setPrototypeOf)$/

/**
 * Whether a navigation target may be read off the object an identifier names: false when the
 * program writes it, true otherwise, and then the target is marked as one the program may change
 * when the object escapes (decision G15; a write is a definite change, an escape only a possible one).
 */
function identifierReadable(id: Node): boolean {
  const sym = id.getSymbol()
  const decl = (sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []).find((d) => Node.isVariableDeclaration(d))
  return decl === undefined || !Node.isVariableDeclaration(decl) || objectReadable(decl)
}

/**
 * Whether a name written in code, an identifier or a dotted chain headed by one, stands for a
 * binding of the module (a constant, an import, an enum or a class) and not for a local one. The
 * readers look a name up by its text among the module's bindings, so a parameter, a local or a
 * loop or catch binding of the same name must not be read as the module's value: its value is only
 * known at run time. A chain headed by `this` is a member of the class, which the text lookup
 * reads as such. A name the checker cannot resolve is left to the text lookup.
 */
export function namesModuleBinding(node: Node): boolean {
  let head: Node = node
  while (Node.isPropertyAccessExpression(head)) head = head.getExpression()
  if (!Node.isIdentifier(head)) return true
  const sym = head.getSymbol()
  const decls = sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []
  return decls.length === 0 || decls.some((d) => d.getFirstAncestor((a) => Node.isFunctionLikeDeclaration(a)) === undefined)
}

/** The declaration form of {@link identifierReadable}. */
function objectReadable(decl: VariableDeclaration): boolean {
  const use = objectUseOf(decl)
  if (use === 'escapes') targetMayChange = true
  return use !== 'written'
}

/** The object or array literal a value is, followed through names and casts; what a use analysis tracks. */
type Container = ObjectLiteralExpression | ArrayLiteralExpression

/** The container `init` ultimately names, or undefined when it is a string, a number, a function or something not read. */
function containerOf(init: Node): Container | undefined {
  const obj = objectLiteralOf(init)
  if (obj) return obj
  const arr = arrayLiteralOf(init)
  return arr && Node.isArrayLiteralExpression(arr) ? arr : undefined
}

const namespaceEscapeCache = new WeakMap<SourceFile, boolean>()

/**
 * Whether the namespace object of module `sf` reaches code that can write through it without
 * naming an export (G15 rule 2): a namespace import (`import * as K`) used other than as the
 * receiver of a member access (`export const x = K`, an argument, a spread), a namespace
 * re-export (`export * as K from`), or either of these for a barrel that re-exports the module.
 * Every export of the module then escapes.
 */
function namespaceEscapes(sf: SourceFile): boolean {
  const known = namespaceEscapeCache.get(sf)
  if (known !== undefined) return known
  namespaceEscapeCache.set(sf, false)
  const found = sf.getReferencingNodesInOtherSourceFiles().some((n) => {
    // A re-export (`export * from`) makes the module's exports the barrel's too, so they escape wherever the barrel's do.
    if (Node.isExportDeclaration(n)) return n.getNamespaceExport() !== undefined || namespaceEscapes(n.getSourceFile())
    const ns = Node.isImportDeclaration(n) ? n.getNamespaceImport() : undefined
    if (!ns) return false
    return ns.findReferencesAsNodes().some((ref) => {
      if (ref === ns) return false
      const parent = ref.getParent()
      return !(Node.isPropertyAccessExpression(parent) && parent.getExpression() === ref) && !Node.isQualifiedName(parent) && !Node.isTypeQuery(parent)
    })
  })
  namespaceEscapeCache.set(sf, found)
  return found
}

/**
 * How the program uses the object or array a variable holds, over every reference to it in the
 * project: `written` when a property or element of it is an assignment, `++`/`--`, `delete`,
 * destructuring or loop target, an array mutator is called on it, or it is the first argument of
 * `Object.assign` and its kin; `escapes` when it is used in any other way than reading a property
 * or element off it (model: a target is constant only when nothing can change it); `constant`
 * otherwise. A string or template initializer holds nothing to write. The analysis reads other
 * values with the target guards on, so the mark it may set on the way is dropped: only the result
 * marks the target.
 */
function objectUseOf(decl: VariableDeclaration): ObjectUse {
  const init = decl.getInitializer()
  const name = decl.getNameNode()
  if (!init || Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init) || !Node.isIdentifier(name)) return 'constant'
  if (analysing.has(decl)) return 'constant'
  if (decl.isExported() && namespaceEscapes(decl.getSourceFile())) return 'escapes'
  analysing.add(decl)
  const kept = targetMayChange
  try {
    return worstUse(name.findReferencesAsNodes().map((ref) => referenceUse(ref, decl, containerOf(init))))
  } finally {
    targetMayChange = kept
    analysing.delete(decl)
  }
}

/** The declarations whose uses are being analysed now; a use that leads back to one of them adds nothing the outer analysis does not already see. */
const analysing = new Set<Node>()

/** The worst of several uses: a write over an escape over a constant read. */
function worstUse(uses: ObjectUse[]): ObjectUse {
  return uses.includes('written') ? 'written' : uses.includes('escapes') ? 'escapes' : 'constant'
}

/** The worst use that code in the project makes of the array or object `literal` that the field `prop` holds. */
function codeUseOf(prop: PropertyDeclaration, literal: Container | undefined): ObjectUse {
  return worstUse(prop.findReferencesAsNodes().map((ref) => {
    const access = ref.getParent()
    const used = (Node.isPropertyAccessExpression(access) && access.getNameNode() === ref) || (Node.isElementAccessExpression(access) && access.getArgumentExpression() === ref) ? access : ref
    return referenceUse(used, prop, literal)
  }))
}

/**
 * How the program uses the field `prop` as the class `reader` sees it, over every reference to
 * it in the project and the template of `reader`, inline or external (decision G15: `readonly`
 * fixes the reference, not what it points at). A template that assigns through the field, binds
 * it two-way or calls a mutator on it writes it, whatever the field holds; for an object or array
 * the other uses in the template are judged as the code's are.
 */
function fieldUseOf(reader: ClassDeclaration, prop: PropertyDeclaration, name: string): ObjectUse {
  const init = prop.getInitializer()
  if (analysing.has(prop)) return 'constant'
  analysing.add(prop)
  const kept = targetMayChange
  try {
    const literal = init ? containerOf(init) : undefined
    const inTemplate = templateUseOf(templateTextOf(reader), name, literal)
    if (inTemplate === 'written') return 'written'
    if (!literal) return inTemplate === 'escapes' ? 'escapes' : 'constant'
    return worstUse([inTemplate, codeUseOf(prop, literal)])
  } finally {
    targetMayChange = kept
    analysing.delete(prop)
  }
}

/**
 * The text of the template of a component: the inline `template`, or the `templateUrl` file read
 * from the project or its disk. `''` when the component has no metadata or its metadata names no
 * template, and `null` when the template cannot be shown (metadata that is not plain, a value that
 * is not a string, a file the reader cannot read), so nothing is known of what it does.
 */
function templateTextOf(cls: ClassDeclaration): string | null {
  const arg = angularDecorator(cls, 'Component')?.getArguments()[0]
  if (!arg) return ''
  if (!Node.isObjectLiteralExpression(arg) || !plainObject(arg)) return null
  const inline = literalProp(arg, 'template')
  if (inline !== null) return inline
  const url = literalProp(arg, 'templateUrl')
  if (url !== null) return readExternalTemplate(cls.getSourceFile(), url)
  return propNamed(arg, 'template') || propNamed(arg, 'templateUrl') ? null : ''
}

/**
 * What the template text of a component does to the field `name` (decision G15). `written` when an
 * event binding assigns it or a chain off it (`=`, a compound form, `++`/`--`, `delete`), calls an
 * array mutator on such a chain, or when a two-way binding names it. For an object or array
 * `literal`, any other use is judged as a use in code is: a read that ends in a plain value is
 * `constant`, and the container handed on (an argument, a child input, a pipe) is `escapes`;
 * `[routerLink]` bound to the whole container only reads it. A template that cannot be read gives
 * `escapes`, whatever the field holds, since what it does to it is not known.
 */
function templateUseOf(text: string | null, name: string, literal: Container | undefined): ObjectUse {
  if (text === null) return 'escapes'
  const parsed = parsedTemplate(text)
  return parsed.unread ? 'escapes' : expressionsUseOf(parsed.expressions, name, literal)
}

/** The worst use of a field in expressions from a parsed template or component host bindings. */
function expressionsUseOf(expressions: Pick<TemplateExpression, 'attr' | 'kind' | 'source'>[], name: string, literal: Container | undefined): ObjectUse {
  const chain = new RegExp(`(?:(?<![\\w$.])|(?<=\\bthis\\.))${name.replace(/\$/g, '\\$')}(?![\\w$])((?:\\s*[?!]*\\.\\s*[\\w$]+|\\s*[?!]*\\.?\\s*\\[[^\\]]*\\])*)`, 'g')
  const uses: ObjectUse[] = []
  for (const expr of expressions) {
    for (const m of expr.source.matchAll(chain)) {
      const segs = [...m[1]!.matchAll(/\.\s*([\w$]+)|\[\s*(?:(\d+)|'([^']*)'|"([^"]*)")?[^\]]*\]/g)].map((x) => x[1] ?? x[2] ?? x[3] ?? x[4] ?? null)
      const before = expr.source.slice(0, m.index)
      const after = expr.source.slice(m.index + m[0].length)
      const last = segs[segs.length - 1]
      const writes = /^\s*(?:=(?![=>])|\+\+|--|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=)/.test(after) || /(?:\+\+|--|\bdelete)\s*$/.test(before) || (typeof last === 'string' && new RegExp(`^(${MUTATORS})$`).test(last) && /^\s*\(/.test(after))
      if (expr.kind === 'twoWay' || (expr.kind === 'event' && writes)) return 'written'
      if (!literal) continue
      const whole = expr.attr?.toLowerCase() === 'routerlink' && expr.source.trim() === m[0].trim()
      uses.push(chainUse(literal, segs, /^\s*\(/.test(after), () => (whole ? 'constant' : 'escapes')))
    }
  }
  return worstUse(uses)
}

/**
 * Whether a call only reads the container `leaf` it is given: `Object.keys` always does, but
 * `Object.values` and `Object.entries` hand out its values, so they read it only when none of
 * them is an object, an array or anything else a write could go through (see {@link isInert}).
 */
function onlyReads(call: Node | undefined, leaf: Node | undefined): boolean {
  if (call === undefined || !Node.isCallExpression(call)) return false
  const callee = call.getExpression().getText()
  if (callee === 'Object.keys') return true
  if (!/^Object\.(values|entries)$/.test(callee)) return false
  const values = leaf && Node.isObjectLiteralExpression(leaf) ? leaf.getProperties().map((p) => (Node.isPropertyAssignment(p) ? p.getInitializer() : undefined)) : leaf && Node.isArrayLiteralExpression(leaf) ? leaf.getElements() : undefined
  return values !== undefined && values.every((v) => v !== undefined && isInert(unwrapped(v)))
}

/** The array methods that change the array they are called on. */
const MUTATORS = 'push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin'

/** The calls that read the address they are given as first argument: the Router's. */
const NAV_CALLEE = /\.(navigate|navigateByUrl|createUrlTree)$/

/**
 * How a use of the whole container (no property or element taken off it) treats it: a type query,
 * an import or export, `Object.values/keys/entries` and the Router call that reads it as its
 * address only read it; any other use hands it on, which is an escape. An array a readonly field
 * of a class is initialised with is judged by the uses of that field, which are all found, so a
 * route table read through `readonly dest = table.home.routerLink` stays constant while the
 * template only reads it; an object handed on that way is still an escape.
 */
function bareUse(node: Node, parent: Node | undefined, leaf: Node | undefined): ObjectUse {
  const fieldCls = Node.isPropertyDeclaration(parent) ? parent.getParent() : undefined
  if (Node.isPropertyDeclaration(parent) && parent.getInitializer() === node && Node.isClassDeclaration(fieldCls) && Node.isArrayLiteralExpression(unwrapped(containerOf(node) ?? node))) return fieldUseOf(fieldCls, parent, parent.getName())
  const reads = Node.isTypeQuery(parent) || Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent) || Node.isImportClause(parent) || onlyReads(parent, leaf) ||
    (Node.isCallExpression(parent) && parent.getArguments()[0] === node && NAV_CALLEE.test(parent.getExpression().getText()))
  return reads ? 'constant' : 'escapes'
}

/**
 * How a chain `rest` taken off an array literal is used: a mutator call writes it; an element
 * read (`P[i]`, `P.length`) leaves it as it is, and so does a read below an element when every
 * element is a constant string; any other method or access hands it on.
 */
function arrayUse(arr: ArrayLiteralExpression, rest: (string | null)[], called: boolean): ObjectUse {
  const first = rest[0]
  if (typeof first === 'string' && rest.length === 1 && called && new RegExp(`^(${MUTATORS})$`).test(first)) return 'written'
  const element = first === null || first === 'length' || (typeof first === 'string' && /^\d+$/.test(first))
  if (!element || called) return 'escapes'
  return rest.length === 1 || arr.getElements().every((el) => constantString(el) !== null) ? 'constant' : 'escapes'
}

/**
 * How one reference uses the container `literal` its variable or field holds. An allow-list,
 * because a blacklist of writes misses every route by which it is changed elsewhere: an alias, an
 * argument, a method, a destructured or nested alias, a field. The container stays constant only
 * when each reference is a read chain (`O.a`, `O.a.b`, `O['a']`, `P[0]`, `P.length`) that ends in
 * a plain value or an arrow function, or the Router call that reads it (`Object.values/keys/entries(o)`
 * only read too); a chain that ends in another object, or in an array that is handed on, is an
 * escape, and so is a chain that is called (an arrow is the one callee allowed, it has no `this`
 * of its own to write through). A chain that is written or deleted, at any depth, or an array
 * that a mutator is called on, is a write. With no literal there is nothing to escape, only writes.
 * A reference written through a namespace import (`K.O.s = …`) is read as the access it is part of.
 */
function referenceUse(ref: Node, decl: Node, literal: Container | undefined): ObjectUse {
  let node: Node = ref
  let parent = node.getParent()
  // A reference through a namespace import (`K.O`) is the access, whose uses are the variable's.
  if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === ref) {
    node = parent
    parent = node.getParent()
  }
  if ((Node.isVariableDeclaration(parent) || Node.isPropertyDeclaration(parent)) && parent.getNameNode() === ref) return 'constant'
  const segs: (string | null)[] = []
  while (parent && (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) && parent.getExpression() === node) {
    const key = Node.isPropertyAccessExpression(parent) ? parent.getName() : parent.getArgumentExpression()
    segs.push(typeof key === 'string' ? key : key && (Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key)) ? key.getLiteralValue() : null)
    node = parent
    parent = node.getParent()
    if (Node.isDeleteExpression(parent) || isWriteReference(node, decl)) return 'written'
  }
  if (Node.isCallExpression(parent) && parent.getArguments()[0] === node && WRITING_CALLEE.test(parent.getExpression().getText())) return 'written'
  if (!literal) return 'constant'
  return chainUse(literal, segs, Node.isCallExpression(parent) && parent.getExpression() === node, (leaf) => bareUse(node, parent, leaf))
}

/**
 * How a read chain `segs` off the container `literal` is used, in code or in a template: it stays
 * constant when it ends in a plain value or an arrow function that is not called (an arrow has no
 * `this` of its own to write through), and is an escape when it leaves the literal, ends in
 * something else or is called. A chain that ends in a container is judged by `bare`.
 */
function chainUse(literal: Container, segs: (string | null)[], called: boolean, bare: (leaf: Node) => ObjectUse): ObjectUse {
  let leaf: Node = literal
  for (const [i, seg] of segs.entries()) {
    const arr = unwrapped(leaf)
    if (Node.isArrayLiteralExpression(arr)) return arrayUse(arr, segs.slice(i), called)
    const prop: Node | undefined = seg === null ? undefined : propertyOf(objectLiteralOf(leaf), seg)
    const next: Node | undefined = prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined
    if (!next) return 'escapes'
    leaf = next
  }
  const value = unwrapped(leaf)
  if (Node.isArrayLiteralExpression(value) || Node.isObjectLiteralExpression(value)) return bare(value)
  if (!isInert(value)) return 'escapes'
  if (called) return Node.isArrowFunction(value) ? 'constant' : 'escapes'
  return 'constant'
}

/** Whether a value cannot be written through: an arrow function (no `this` of its own), a number, a boolean or a constant string. */
function isInert(value: Node): boolean {
  return Node.isArrowFunction(value) || Node.isNumericLiteral(value) || Node.isTrueLiteral(value) || Node.isFalseLiteral(value) || constantString(value) !== null
}

/** An expression without the casts and parentheses around it. */
function unwrapped(expr: Node): Node {
  let value = expr
  while (Node.isAsExpression(value) || Node.isParenthesizedExpression(value) || Node.isSatisfiesExpression(value)) value = value.getExpression()
  return value
}

/**
 * Whether a variable keeps the value it is declared with: a `const`, or a `let`/`var` nothing
 * assigns again anywhere in the project. A binding that is written again is state, so its
 * initializer is not a constant the reader may take as the value (model: a target is read only
 * when it is constant).
 */
export function isFixedBinding(decl: VariableDeclaration): boolean {
  if (decl.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const) return true
  const name = decl.getNameNode()
  if (!Node.isIdentifier(name)) return false
  return !name.findReferencesAsNodes().some((ref) => isWriteReference(ref, decl))
}

/**
 * Whether a reference to a variable writes it: the left side of an assignment operator, the operand of
 * `++`/`--`, a target of a destructuring assignment (`[s] = …`, `({ s } = …)`, `({ a: s } = …)`, a
 * rest, spread or default inside the pattern), the variable of a `for…in`/`for…of`, or a second
 * `var` declaration of it. The pattern is climbed through every wrapper that keeps the reference a
 * target, because listing spellings one at a time is how this guard went wrong the first time.
 */
function isWriteReference(ref: Node, decl: Node): boolean {
  const first = ref.getParent()
  if (Node.isVariableDeclaration(first)) return first !== decl && first.getNameNode() === ref
  // A name bound again by a pattern (`var [s] = …`, `for (var [s] of …)`) is a second declaration of it.
  if (Node.isBindingElement(first) && first.getNameNode() === ref) return first !== decl && first.getFirstAncestorByKind(SyntaxKind.VariableDeclaration) !== decl
  if ((Node.isPrefixUnaryExpression(first) || Node.isPostfixUnaryExpression(first)) && /(\+\+|--)/.test(first.getText())) return true
  let node: Node = ref
  for (let parent = node.getParent(); parent; node = parent, parent = node.getParent()) {
    if (Node.isBinaryExpression(parent) && parent.getLeft() === node) return /^(\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=$/.test(parent.getOperatorToken().getText())
    if ((Node.isForInStatement(parent) || Node.isForOfStatement(parent)) && parent.getInitializer() === node) return true
    const inPattern =
      Node.isParenthesizedExpression(parent) || Node.isNonNullExpression(parent) || Node.isAsExpression(parent) ||
      Node.isTypeAssertion(parent) || Node.isSatisfiesExpression(parent) || Node.isArrayLiteralExpression(parent) || Node.isObjectLiteralExpression(parent) ||
      Node.isSpreadElement(parent) || Node.isSpreadAssignment(parent) || Node.isShorthandPropertyAssignment(parent) ||
      (Node.isPropertyAssignment(parent) && parent.getInitializer() === node)
    if (!inPattern) return false
  }
  return false
}

/** The initializer of the variable an identifier resolves to, following imports within the project. */
const following = new Map<string, Set<Node>>()

/**
 * `read` applied to the initializer of the variable `id` names (see `declaredInitializer`), unless
 * the reader `key` is already following that initializer further up: a cyclic initializer
 * (`const k = k`, `var a = b; var b = a`, `const o = { s: o.s }`) holds undefined or throws at run
 * time, and following it again would never end, so it gives `cyclic`, an unread value.
 */
function followInitializer<T>(key: string, id: Node, read: (init: Node | undefined) => T, cyclic: T): T {
  return followOnce(key, declaredInitializer(id), read, cyclic)
}

/** `read` applied to `init`, a value a reader follows a name or a property to, unless reader `key` is already following it (see {@link followInitializer}). */
function followOnce<T>(key: string, init: Node | undefined, read: (init: Node | undefined) => T, cyclic: T): T {
  if (!init) return read(undefined)
  const active = following.get(key) ?? new Set<Node>()
  following.set(key, active)
  if (active.has(init)) return cyclic
  active.add(init)
  try {
    return read(init)
  } finally {
    active.delete(init)
  }
}

function declaredInitializer(id: Node): Node | undefined {
  const sym = id.getSymbol()
  for (const decl of sym?.getAliasedSymbol()?.getDeclarations() ?? sym?.getDeclarations() ?? []) {
    if (Node.isVariableDeclaration(decl)) return isFixedBinding(decl) ? decl.getInitializer() : undefined
    if (Node.isExportSpecifier(decl) || Node.isImportSpecifier(decl)) {
      const nameNode = decl.getNameNode()
      if (nameNode !== id) return declaredInitializer(nameNode)
    }
    // The key of a shorthand property (`{ path: 'x', children }`) is a reference to a binding,
    // but the key's OWN symbol is the property's, so the value is reached through the checker.
    // Reading it as an ordinary identifier answered with nothing: the table the key names went
    // unwalked and unclaimed, and the root scan minted it unprefixed.
    if (Node.isShorthandPropertyAssignment(decl)) {
      const value = decl.getValueSymbol()
      const target = ((value?.getAliasedSymbol() ?? value)?.getDeclarations() ?? []).find((d) => Node.isVariableDeclaration(d))
      if (target) return target.getInitializer()
    }
    // `const { update } = internalRoutes.account.subRoutes` names a property of the object it
    // destructures, so the value is that property, not the declaration's own initializer.
    if (Node.isBindingElement(decl)) {
      const pattern = decl.getParent()
      const vd = pattern?.getParent()
      // Only when the element keeps the value it is declared with: a const, or a name nothing writes.
      const list = vd?.getParent()
      const fixed = Node.isVariableDeclarationList(list) && list.getDeclarationKind() === VariableDeclarationKind.Const
      const name = decl.getNameNode()
      if (!fixed && !(Node.isIdentifier(name) && !name.findReferencesAsNodes().some((ref) => isWriteReference(ref, decl)))) return undefined
      const init = vd && Node.isVariableDeclaration(vd) ? vd.getInitializer() : undefined
      const key = decl.getPropertyNameNode()
      // A renamed element (`{ a: s }`) reads the property before the colon; a computed one names none.
      const prop = init && !(key && Node.isComputedPropertyName(key)) ? propertyOf(objectLiteralOf(init), key ? key.getText().replace(/^['"]|['"]$/g, '') : decl.getName()) : undefined
      if (prop && Node.isPropertyAssignment(prop)) return prop.getInitializer()
    }
  }
  return undefined
}

/** Read an identifier property value (e.g. `component: HomeComponent`), or null. */
export function identifierProp(obj: ObjectLiteralExpression, name: string): string | null {
  const prop = propNamed(obj, name)
  if (!prop || !Node.isPropertyAssignment(prop)) return null
  const init = prop.getInitializer()
  if (init && Node.isIdentifier(init)) return init.getText()
  return null
}

/**
 * Every property name a class assigns to, by any spelling: `this.x = …` and each compound form
 * of it (`+=`, `??=`, `||=`, `&&=`), the same through a local that holds `this`
 * (`const self = this`), a destructuring target that contains `this.x`, and
 * `Object.assign(this, { x })` with the key written bare, quoted or as a constant computed
 * name. A name in this set is state and its initializer says nothing about what the field holds
 * when a template reads it. A write whose target cannot be named, such as a computed key known
 * only at run time, taints the whole class ('all'): it writes some field and which one is
 * unknown, so a lost edge is the price and a wrong must edge is not.
 */
function writtenNames(cls: Node): Set<string> | 'all' {
  const out = new Set<string>()
  const aliases = new Set<string>()
  const aliasFields = new Set<string>()
  /**
   * Whether `e` is the instance itself: `this`, a parenthesised or cast `this`, a local
   * declared as one, or a field the class assigned `this` to (`this.me = this`).
   */
  const isThis = (e: Node | undefined): boolean => {
    if (!e) return false
    if (e.getKind() === SyntaxKind.ThisKeyword) return true
    if (Node.isParenthesizedExpression(e) || Node.isAsExpression(e) || Node.isSatisfiesExpression(e)) return isThis(e.getExpression())
    if (Node.isPropertyAccessExpression(e)) return aliasFields.has(e.getName()) && isThis(e.getExpression())
    return Node.isIdentifier(e) && aliases.has(e.getText())
  }
  /** The string a computed key or element index names, or the UNREADABLE sentinel when only run time knows it. */
  const keyOf = (e: Node | undefined): string => {
    // A `let` or `var` can hold a different string by the time the write runs, so only a
    // binding that cannot be reassigned may be read as the one field this writes.
    if (e && Node.isIdentifier(e)) {
      const decl = e.getSymbol()?.getDeclarations()?.find((d) => Node.isVariableDeclaration(d))
      if (decl && Node.isVariableDeclaration(decl) && decl.getVariableStatement()?.getDeclarationKind() !== VariableDeclarationKind.Const) return UNREADABLE
    }
    return constantString(e) ?? UNREADABLE
  }
  /** Record every name that an assignment or destructuring target writes on the instance. */
  const fromTarget = (node: Node): void => {
    if (Node.isPropertyAccessExpression(node)) {
      if (isThis(node.getExpression())) out.add(node.getName())
      return
    }
    // `this['dest'] = …` writes the field as surely as `this.dest = …` does.
    if (Node.isElementAccessExpression(node)) {
      if (isThis(node.getExpression())) out.add(keyOf(node.getArgumentExpression()))
      return
    }
    if (Node.isObjectLiteralExpression(node)) {
      for (const p of node.getProperties()) {
        if (Node.isPropertyAssignment(p)) {
          const init = p.getInitializer()
          if (init) fromTarget(init)
        } else if (Node.isShorthandPropertyAssignment(p)) out.add(p.getName())
        // `({ ...this.dest } = cfg)` writes the field with whatever is left over.
        else if (Node.isSpreadAssignment(p)) fromTarget(p.getExpression())
      }
      return
    }
    if (Node.isArrayLiteralExpression(node)) {
      for (const el of node.getElements()) fromTarget(Node.isSpreadElement(el) ? el.getExpression() : el)
    }
  }
  // Matched by name and not by scope: a shadowing local of the same name only taints more, never less.
  for (const d of cls.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    if (isThis(d.getInitializer())) aliases.add(d.getName())
  }
  // A field can hold the instance too (`this.me = this`), and a write through it is a write.
  // Collected before the assignment walk below so that `this.me.dest = …` is seen as a write
  // of `dest` rather than of nothing.
  for (const b of cls.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const left = b.getLeft()
    if (b.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue
    if (Node.isPropertyAccessExpression(left) && isThis(left.getExpression()) && isThis(b.getRight())) aliasFields.add(left.getName())
  }
  // `for (this.dest of xs)` and `for (this.dest in o)` assign the field on every iteration
  // without ever being an assignment expression.
  for (const kind of [SyntaxKind.ForOfStatement, SyntaxKind.ForInStatement] as const) {
    for (const loop of cls.getDescendantsOfKind(kind)) {
      const init = loop.getInitializer()
      if (!Node.isVariableDeclarationList(init)) fromTarget(init)
    }
  }
  for (const b of cls.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    // Every assignment operator writes: `=`, the arithmetic forms, and the logical `??=`, `||=` and `&&=`.
    const op = b.getOperatorToken().getKind()
    if (op < SyntaxKind.FirstAssignment || op > SyntaxKind.LastAssignment) continue
    fromTarget(b.getLeft())
  }
  for (const call of cls.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    // Any call that takes `this` as its first argument can write any field of it. Matching
    // the literal text `Object.assign` missed an alias, and giving up quietly when the source
    // object could not be read let the initializer be trusted again -- both of which the
    // guard exists to prevent. An unreadable write of this shape means no field of the class
    // can be trusted, which is the safe answer rather than the convenient one.
    const [first, ...rest] = call.getArguments()
    if (!isThis(first)) continue
    if (rest.length === 0) continue
    for (const arg of rest) {
      const obj = Node.isObjectLiteralExpression(arg) ? arg : objectLiteralOf(arg)
      if (!obj || !Node.isObjectLiteralExpression(obj)) return 'all'
      for (const p of obj.getProperties()) {
        if (Node.isShorthandPropertyAssignment(p)) out.add(p.getName())
        else if (Node.isPropertyAssignment(p)) {
          // `getName()` keeps a quoted key's quotes and a computed key's brackets, so read the key off its name node.
          const key = p.getNameNode()
          if (Node.isComputedPropertyName(key)) out.add(keyOf(key.getExpression()))
          else out.add(Node.isStringLiteral(key) ? key.getLiteralValue() : key.getText())
        } else return 'all'
      }
    }
  }
  if (out.has(UNREADABLE)) return 'all'
  return out
}

/** The callee names `objectLiteralOf` follows: a freeze returns the object it was given. */
const FREEZE_CALLEE = /^(Object\.freeze|freeze|deepFreeze)$/

/** Stands for a write whose target name could not be read; it taints the whole class. */
const UNREADABLE = '\u0000unreadable'

/** What a lazy loader yields: an export of the module it imports, named; the module itself; or a value the reader cannot show (unread). */
export type LazyMember = { kind: 'member'; name: string } | { kind: 'module' } | { kind: 'unread' }

/** `node` with what passes its value on taken off: parentheses, `await`, `as`, `<T>`, `satisfies`, `!` and a trailing `.finally(...)`. */
function passedOn(node: Node): Node {
  for (;;) {
    if (Node.isParenthesizedExpression(node) || Node.isAwaitExpression(node) || Node.isAsExpression(node) || Node.isTypeAssertion(node) || Node.isSatisfiesExpression(node) || Node.isNonNullExpression(node)) node = node.getExpression()
    else if (Node.isCallExpression(node) && Node.isPropertyAccessExpression(node.getExpression()) && (node.getExpression() as PropertyAccessExpression).getName() === 'finally' && node.getArguments().length <= 1) node = (node.getExpression() as PropertyAccessExpression).getExpression()
    else return node
  }
}

/** The expression a function gives as its result, with what passes it on taken off: its expression body, or the expression of a block body that is one `return`; undefined otherwise. */
function resultOf(fn: Node): Node | undefined {
  if (!Node.isArrowFunction(fn) && !Node.isFunctionExpression(fn) && !Node.isFunctionDeclaration(fn)) return undefined
  const body = fn.getBody()
  if (!body) return undefined
  if (!Node.isBlock(body)) return passedOn(body)
  const [only, ...rest] = body.getStatements()
  const e = only && rest.length === 0 && Node.isReturnStatement(only) ? only.getExpression() : undefined
  return e ? passedOn(e) : undefined
}

/** The export a destructuring element reads: its property name, a quoted key's text, or its own name. */
function bindingKey(element: BindingElement): string {
  const key = element.getPropertyNameNode()
  return key ? (Node.isStringLiteral(key) ? key.getLiteralValue() : key.getText()) : element.getName()
}

/** Whether `node` is a dynamic `import(...)` call. */
function isImportCall(node: Node): boolean {
  return Node.isCallExpression(node) && node.getExpression().getKind() === SyntaxKind.ImportKeyword
}

/** The export a read of `param` names (`m.X`, `m['X']`), or undefined when `read` is no such read. */
function memberOf(read: Node, param: string): string | undefined {
  if (Node.isPropertyAccessExpression(read) && Node.isIdentifier(read.getExpression()) && read.getExpression().getText() === param) return read.getName()
  if (Node.isElementAccessExpression(read) && Node.isIdentifier(read.getExpression()) && read.getExpression().getText() === param) {
    const key = read.getArgumentExpression()
    return key && Node.isStringLiteral(key) ? key.getLiteralValue() : undefined
  }
  return undefined
}

/** The member a block names that binds the awaited import once and returns a read of it (`const m = await import(...); return m.X`, or a destructured `X`); undefined for any other body. */
function boundImportMember(fn: Node): string | undefined {
  if (!Node.isArrowFunction(fn) && !Node.isFunctionExpression(fn) && !Node.isFunctionDeclaration(fn)) return undefined
  const body = fn.getBody()
  if (!body || !Node.isBlock(body)) return undefined
  const [decl, ret, ...rest] = body.getStatements()
  if (!decl || !ret || rest.length > 0 || !Node.isVariableStatement(decl) || !Node.isReturnStatement(ret) || decl.getDeclarationKind() !== VariableDeclarationKind.Const) return undefined
  const [d, ...more] = decl.getDeclarations()
  const init = d?.getInitializer()
  const value = ret.getExpression()
  if (!d || more.length > 0 || !init || !Node.isAwaitExpression(init) || !isImportCall(passedOn(init.getExpression())) || !value) return undefined
  const out = passedOn(value)
  const nn = d.getNameNode()
  if (Node.isIdentifier(nn)) return memberOf(out, nn.getText())
  if (!Node.isObjectBindingPattern(nn) || !Node.isIdentifier(out)) return undefined
  const element = nn.getElements().find((e) => e.getName() === out.getText())
  return element ? (bindingKey(element)) : undefined
}

/**
 * What the loader `name` of a route object yields. Its result (the expression body, or a block
 * that is one `return`) is read: a name (`() => VaultModule`) names that member; the `import()`
 * call itself yields the module, whose default export Angular takes (router.mjs
 * maybeUnwrapDefaultExport); `(await import()).X` names X; `import().then(cb)` with one callback
 * whose own result is `m.X`, `m['X']` or a destructured `X` names X, and so does a block that binds
 * the awaited import once and returns such a read of it. Anything else is unread: a
 * later `then` or a `catch`, a rejection handler, a call or an operator around the result, a
 * callback given by name, a block of several statements. So "no member" is never a guess, and a
 * consumer reads unread as a value it cannot show, never as the module.
 */
export function lazyMember(prop: ObjectLiteralExpression, name: string): LazyMember {
  const unread: LazyMember = { kind: 'unread' }
  const p = propNamed(prop, name)
  const init = p && Node.isPropertyAssignment(p) ? loaderOf(p.getInitializer()) : undefined
  const r = init ? resultOf(init) : undefined
  if (!r) {
    const bound = init ? boundImportMember(init) : undefined
    return bound ? { kind: 'member', name: bound } : unread
  }
  if (Node.isIdentifier(r)) {
    // A name an import binds stands for the export it imports, under that export's name.
    const d = r.getSymbol()?.getDeclarations()[0]
    return { kind: 'member', name: d && Node.isImportSpecifier(d) ? d.getName() : d && Node.isImportClause(d) ? 'default' : r.getText() }
  }
  if (isImportCall(r)) return { kind: 'module' }
  if ((Node.isPropertyAccessExpression(r) || Node.isElementAccessExpression(r)) && isImportCall(passedOn(r.getExpression()))) {
    const m = Node.isPropertyAccessExpression(r) ? r.getName() : (() => { const k = r.getArgumentExpression(); return k && Node.isStringLiteral(k) ? k.getLiteralValue() : undefined })()
    return m ? { kind: 'member', name: m } : unread
  }
  if (!Node.isCallExpression(r) || r.getArguments().length !== 1) return unread
  const callee = r.getExpression()
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'then' || !isImportCall(passedOn(callee.getExpression()))) return unread
  const cb = r.getArguments()[0]!
  if (!Node.isArrowFunction(cb) && !Node.isFunctionExpression(cb)) return unread
  const [param, ...more] = cb.getParameters()
  const out = resultOf(cb)
  if (!param || more.length > 0 || !out) return unread
  const pn = param.getNameNode()
  if (Node.isIdentifier(pn)) {
    const m = memberOf(out, pn.getText())
    return m ? { kind: 'member', name: m } : unread
  }
  if (Node.isObjectBindingPattern(pn) && Node.isIdentifier(out)) {
    const element = pn.getElements().find((e) => e.getName() === out.getText())
    if (element) return { kind: 'member', name: bindingKey(element) }
  }
  return unread
}

/**
 * The class among `decls`, or the one a never-reassigned binding among them stands for
 * (`const Alias = A`), followed through import aliases and re-exports. Undefined when none of
 * them is shown to be a class: a call's result, a conditional, a binding written again.
 */
export function classDeclarationOf(decls: Node[], depth = 0): ClassDeclaration | undefined {
  for (const d of decls) {
    if (Node.isClassDeclaration(d)) return d
    const cls = depth < 5 && Node.isVariableDeclaration(d) && isFixedBinding(d) ? classDeclarationOf(declarationsOf(d.getInitializer()), depth + 1) : undefined
    if (cls) return cls
  }
  return undefined
}

/** The readers a navigation target is read with: the same as above, under the object write and escape guards. */
export const targetString = forTarget(constantString)
export const targetStringArray = forTarget(constantStringArray)
export const targetForName = forTarget(constantForName)
export const targetBuilderReturn = forTarget(builderReturn)
export const targetClassProperty = forTarget(classPropertyInitializer)
export const targetArrayLiteral = forTarget(arrayLiteralOf)

/**
 * The initializer of the variable an identifier names, for a navigation target to be read as the
 * expression it stands for: none when the binding or the object it holds is written, and the
 * target is marked as one the program may change when the object escapes (decision G15).
 */
export const targetVariableInitializer = forTarget((id: Node): Node | undefined => (identifierReadable(id) ? declaredInitializer(id) : undefined))
export const targetTemplateField = forTarget(templateFieldInitializer)

/** Resolve a templateUrl relative to the component file into an absolute path. */
export function resolveTemplatePath(sf: SourceFile, url: string): string {
  return join(dirname(sf.getFilePath()), url)
}

/**
 * Read an external HTML template's contents, preferring a source file already
 * registered at that path (covers in-memory projects) and falling back to the
 * project filesystem (covers on-disk projects). Returns null when unavailable.
 */
export function readExternalTemplate(sf: SourceFile, url: string): string | null {
  const path = resolveTemplatePath(sf, url)
  const project = sf.getProject()
  const registered = project.getSourceFile(path)
  if (registered) return registered.getFullText()
  const fs = project.getFileSystem()
  try {
    if (!fs.fileExistsSync(path)) return null
    return fs.readFileSync(path)
  } catch {
    return null
  }
}

/**
 * Whether the identifier `id` is the export `name` of the package `pkg`, by its binding and not its
 * spelling: an import of `name` from `pkg` (renamed or not, resolved or not), a name that resolves
 * to the declaration in that package, or `ns.name` where `ns` is a namespace import of `pkg`. A
 * project class, token or function of the same name is not.
 */
export function isPackageExport(id: Node, pkg: string, name: string): boolean {
  if (Node.isPropertyAccessExpression(id)) {
    const ns = id.getExpression()
    if (id.getName() !== name || !Node.isIdentifier(ns)) return false
    return ns.getSymbol()?.getDeclarations().some((d) => Node.isNamespaceImport(d) && d.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)?.getModuleSpecifierValue() === pkg) ?? false
  }
  if (!Node.isIdentifier(id)) return false
  const symbol = id.getSymbol()
  const spec = symbol?.getDeclarations().find(Node.isImportSpecifier)
  if (spec?.getImportDeclaration().getModuleSpecifierValue() === pkg) return spec.getName() === name
  const target = spec ? symbol?.getAliasedSymbol()?.getDeclarations()[0] : undefined
  const named = target as (Node & { getName?: () => string | undefined }) | undefined
  return named !== undefined && named.getName?.() === name && named.getSourceFile().getFilePath().includes(`/${pkg}/`)
}

/** Whether `cls` carries the Angular decorator `name` (`Component` or `Directive`), by the binding of the decorator and not its spelling. */
export function hasAngularDecorator(cls: ClassDeclaration, name: 'Component' | 'Directive'): boolean {
  return angularDecorator(cls, name) !== undefined
}

/** The Angular decorator `name` (`Component` or `Directive`) on `cls`, found by its binding and not its spelling. */
export function angularDecorator(cls: ClassDeclaration, name: 'Component' | 'Directive' | 'NgModule'): Decorator | undefined {
  return cls.getDecorators().find((d) => isPackageExport(d.getCallExpression()?.getExpression() ?? d.getNameNode(), '@angular/core', name))
}

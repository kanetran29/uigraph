import { Node, SyntaxKind } from 'ts-morph'
import type { CallExpression, ClassDeclaration, ObjectLiteralElementLike, ObjectLiteralExpression, SourceFile, SpreadAssignment, VariableDeclaration } from 'ts-morph'
import { ImplicitReceiver, PropertyRead, RecursiveAstVisitor, SafePropertyRead, ThisReceiver } from '@angular/compiler'
import type { Call } from '@angular/compiler'
import { declarationsOf, hasAngularDecorator, isPackageExport, moduleObjectOf, statementId } from './resolve'
import { parsedTemplate } from './template-parser'
import { inlineTemplate } from './templates'

/** A member of a class: `<file>#<Class>.<member>`, with `constructor` for the constructor; or a module-level declaration, by its id ({@link statementId}). */
export type MemberKey = string

export interface MemberScopes {
  /** Screens each member runs on, for every member the graph reaches from a component. */
  screens: Map<MemberKey, Set<string>>
  /** Members reached from the shell, which run on every screen. */
  top: Set<MemberKey>
  /**
   * Members a caller the graph cannot see may also reach, each with the ids ({@link statementId}) of
   * the top-level declarations of those callers: whatever runs from a member that nothing seeded,
   * nothing in the graph and no template calls (a constructor the injector runs, a guard or
   * interceptor the router runs, a function that injects a service by itself), and whatever those
   * call in turn. Their scope is at least what the graph gives, and may also be wherever those
   * declarations' own code runs.
   */
  unseen: Map<MemberKey, Set<string>>
  /** The ids of the module-level functions some call in the graph reaches: such a function runs where its callers do, and is no caller nothing places. */
  called: Set<string>
  /** The members and module-level declarations that call each callee directly. */
  callers: Map<MemberKey, Set<MemberKey>>
  /**
   * How the calls on an application-declared type were resolved, for the call-graph
   * measurement: to the class itself, through a provider binding, or to the subclasses of an
   * abstract class; and, apart, those on a type nothing implements. A call is counted only where
   * it lands on a member some application class declares: a method a framework class supplies
   * (an `HttpClient` bound to a subclass that adds none) is no call the graph followed.
   */
  resolved: { direct: number; bound: number; subclass: number; unresolved: number }
}

/** Calls on bare field receivers in a template expression, including optional property access. */
class TemplateCalls extends RecursiveAstVisitor {
  readonly calls: { field: string; method: string }[] = []

  /** Record `field.method(...)` or `field?.method(...)` and visit nested calls. */
  override visitCall(call: Call): void {
    const method = call.receiver
    if (method instanceof PropertyRead || method instanceof SafePropertyRead) {
      const field = method.receiver
      if (field instanceof PropertyRead && field.receiver instanceof ImplicitReceiver && !(field.receiver instanceof ThisReceiver)
        && [field.name, method.name].every((name) => /^[A-Za-z_$][\w$]*$/.test(name))) {
        this.calls.push({ field: field.name, method: method.name })
      }
    }
    super.visitCall(call, undefined)
  }
}

/**
 * Call sites in the template of `cls` whose receiver can be a component field. A template local
 * hides a field only where it is in scope. An unread template keeps its recovered calls: they
 * only add may edges through the call graph, which never gives a site must.
 */
function templateCalls(cls: ClassDeclaration): TemplateCalls['calls'] {
  const tpl = inlineTemplate(cls.getSourceFile(), cls)
  if (!tpl) return []
  const calls: TemplateCalls['calls'] = []
  for (const expr of parsedTemplate(tpl.text).expressions) {
    const visitor = new TemplateCalls()
    expr.ast.visit(visitor)
    calls.push(...visitor.calls.filter(({ field }) => !expr.scope.has(field)))
  }
  return calls
}

/** The members of a class a call can land on, by name. */
function memberNames(cls: ClassDeclaration): string[] {
  const out: string[] = cls.getConstructors().length > 0 ? ['constructor'] : []
  for (const m of cls.getMembers()) {
    if (Node.isMethodDeclaration(m) || Node.isPropertyDeclaration(m) || Node.isGetAccessorDeclaration(m) || Node.isSetAccessorDeclaration(m)) out.push(m.getName())
  }
  return out
}

/** The name a type annotation writes, `Foo` for `Foo<Bar>` and for `Foo | null`; an array or any other shape names no class. */
function typeRefName(t: Node | undefined): Node | undefined {
  if (!t) return undefined
  if (Node.isTypeReference(t)) return t.getTypeName()
  if (Node.isParenthesizedTypeNode(t)) return typeRefName(t.getTypeNode())
  if (Node.isUnionTypeNode(t)) return t.getTypeNodes().map(typeRefName).find((n) => n !== undefined)
  return undefined
}

/** Whether `n` is a call of Angular's `inject`, by the binding of the name and not its spelling. */
function isInjectCall(n: Node | undefined): n is CallExpression {
  return n !== undefined && Node.isCallExpression(n) && isPackageExport(n.getExpression(), '@angular/core', 'inject')
}

/**
 * Member scopes for every class in `files`. `seeds` gives each component's screens, null for a
 * component the shell renders; every member of a component runs on its screens. The result is
 * the least fixpoint of the join along the call edges.
 *
 * Every name is resolved to the declaration it denotes, through imports and re-exports, never by
 * its text: two classes of one name in different files are two classes, a call in one never lands
 * on the other, and a type is never taken for a sibling application's namesake. `loaded`, when
 * given, is the set of files the application loads; a call, a provider binding or an
 * implementation of an abstract class written in any other file is not read, since nothing there
 * runs, unless the file is a seed. `routeObjects` are the route objects of the read route tables,
 * whose guard and resolver properties name functions the guard stand-in places.
 */
export function memberScopes(files: SourceFile[], seeds: Map<string, Set<string> | null>, loaded?: ReadonlySet<string>, routeObjects: ReadonlySet<Node> = new Set()): MemberScopes {
  const inApp = new Set(files.map((sf) => sf.getFilePath()))
  /** Whether the application loads the file `cls` is declared in. */
  const isLoaded = (cls: ClassDeclaration) => !loaded || loaded.has(cls.getSourceFile().getFilePath())
  /** Whether code in `sf` runs: the application loads it, or it is a seed. */
  const runs = (sf: SourceFile) => !loaded || loaded.has(sf.getFilePath()) || [...seeds.keys()].some((k) => k === sf.getFilePath() || k.startsWith(`${sf.getFilePath()}#`))
  /** Whether `d` is a class some file of the application declares, not a framework's. */
  const appClass = (d: Node): d is ClassDeclaration => Node.isClassDeclaration(d) && inApp.has(d.getSourceFile().getFilePath())
  /** The application classes `n` denotes. */
  const classesNamed = (n: Node | undefined): ClassDeclaration[] => declarationsOf(n).filter(appClass)
  /** What `n` stands for as an injection token: its class when it is one, else its declaration (an `InjectionToken` constant). */
  const tokenOf = (n: Node | undefined): Node | undefined => {
    const d = declarationsOf(n)
    return d.find((x) => Node.isClassDeclaration(x)) ?? d[0]
  }
  const callerOfKey = new Map<MemberKey, string>()
  /** The key of the member `member` of `cls`, remembering the top-level declaration it belongs to. */
  const keyOf = (cls: ClassDeclaration, member: string): MemberKey => {
    const key = `${cls.getSourceFile().getFilePath()}#${cls.getName()}.${member}`
    callerOfKey.set(key, statementId(cls))
    return key
  }

  const classes = files.flatMap((sf) => sf.getClasses().filter((c) => c.getName()))
  const bases = new Map<ClassDeclaration, ClassDeclaration | undefined>()
  /** The application class `cls` extends. */
  const baseOf = (cls: ClassDeclaration): ClassDeclaration | undefined => {
    if (!bases.has(cls)) bases.set(cls, classesNamed(cls.getExtends()?.getExpression())[0])
    return bases.get(cls)
  }

  // A binding whose value is no application class (`forwardRef(...)`, a conditional, a framework
  // class) is not read, so the token falls back to its own class and its subclasses.
  const bindings = new Map<Node, Set<ClassDeclaration>>()
  for (const sf of files) {
    if (loaded && !loaded.has(sf.getFilePath())) continue
    for (const el of sf.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
      const value = (key: string) => { const x = el.getProperty(key); return x && Node.isPropertyAssignment(x) ? x.getInitializer() : undefined }
      const token = tokenOf(value('provide'))
      if (!token) continue
      for (const key of ['useClass', 'useExisting']) {
        const impl = classesNamed(value(key))[0]
        if (impl) bindings.set(token, new Set([...(bindings.get(token) ?? []), impl]))
      }
    }
  }
  const subclasses = new Map<Node, Set<ClassDeclaration>>()
  for (const cls of classes) {
    const base = isLoaded(cls) ? baseOf(cls) : undefined
    if (base) subclasses.set(base, new Set([...(subclasses.get(base) ?? []), cls]))
  }

  /** Every application class that extends `t`, directly or through other classes. */
  const descendants = (t: Node): ClassDeclaration[] => {
    const subs = new Set<ClassDeclaration>()
    const stack = [...(subclasses.get(t) ?? [])]
    while (stack.length) { const s = stack.pop()!; if (!subs.has(s)) { subs.add(s); stack.push(...(subclasses.get(s) ?? [])) } }
    return [...subs]
  }

  /** The classes a value whose declared token is `t` can be, and how that was decided. */
  const candidates = (t: Node): { classes: ClassDeclaration[]; how: 'direct' | 'bound' | 'subclass' } | null => {
    const own = appClass(t) && !t.isAbstract() ? [t] : []
    const bound = [...(bindings.get(t) ?? [])]
    // A binding can be overridden below the place it is written, so the token's own class stays a candidate.
    if (bound.length > 0) return { classes: [...new Set([...bound, ...own])], how: 'bound' }
    if (own.length > 0) return { classes: own, how: 'direct' }
    const subs = descendants(t)
    return subs.length > 0 ? { classes: subs, how: 'subclass' } : null
  }

  /** The member a call to `name` on `cls` lands on, walking up `extends`; with `isStatic`, a static member only, which a subclass inherits. */
  const lookup = (cls: ClassDeclaration, name: string, isStatic = false, seen = new Set<ClassDeclaration>()): MemberKey[] => {
    if (seen.has(cls)) return []
    seen.add(cls)
    if (memberNames(cls).includes(name) && (!isStatic || cls.getStaticMember(name) !== undefined)) return [keyOf(cls, name)]
    const base = baseOf(cls)
    return base ? lookup(base, name, isStatic, seen) : []
  }

  /** The member `name` as a call on `this` in `cls` lands on it: the one it inherits or declares, and every override a subclass declares, since `this` may be an instance of any of them. */
  const lookupThis = (cls: ClassDeclaration, name: string): MemberKey[] =>
    [...lookup(cls, name), ...descendants(cls).flatMap((d) => (memberNames(d).includes(name) ? [keyOf(d, name)] : []))]

  /** Declared tokens of a class's fields: constructor parameters, typed fields, `inject(T)` fields. */
  const fieldTypes = (cls: ClassDeclaration, seen = new Set<ClassDeclaration>()): Map<string, Node> => {
    seen.add(cls)
    const base = baseOf(cls)
    const out = base && !seen.has(base) ? new Map(fieldTypes(base, seen)) : new Map<string, Node>()
    for (const ctor of cls.getConstructors()) for (const p of ctor.getParameters()) {
      const t = tokenOf(p.getDecorator('Inject')?.getArguments()[0]) ?? tokenOf(typeRefName(p.getTypeNode()))
      if (t) out.set(p.getName(), t)
    }
    for (const prop of cls.getProperties()) {
      const init = prop.getInitializer()
      const t = (isInjectCall(init) ? tokenOf(init.getArguments()[0]) : undefined) ?? tokenOf(typeRefName(prop.getTypeNode()))
      if (t) out.set(prop.getName(), t)
    }
    for (const g of cls.getGetAccessors()) {
      const returns = g.getDescendantsOfKind(SyntaxKind.ReturnStatement)
      const t = returns.length === 1 ? receiverToken(returns[0]!.getExpression(), out) : undefined
      if (t) out.set(g.getName(), t)
    }
    return out
  }

  /** `n` without the parentheses, `!`, `as`, `satisfies` and angle-bracket casts around it: none of them changes which value it is. */
  const unwrap = (n: Node): Node =>
    Node.isParenthesizedExpression(n) || Node.isNonNullExpression(n) || Node.isAsExpression(n) || Node.isSatisfiesExpression(n) || Node.isTypeAssertion(n) ? unwrap(n.getExpression()) : n

  /**
   * The token a call's receiver is typed by: a field of the class (read through `!`, `as` and
   * parentheses, a getter that returns one, an alias of one, or a destructuring of `this`),
   * `inject(T)`, or a local or parameter initialised with it or declared of that type.
   */
  const receiverToken = (expr: Node | undefined, types: Map<string, Node>, depth = 0): Node | undefined => {
    if (!expr || depth > 4) return undefined
    const recv = unwrap(expr)
    if (Node.isPropertyAccessExpression(recv) && unwrap(recv.getExpression()).getKind() === SyntaxKind.ThisKeyword) return types.get(recv.getName())
    if (isInjectCall(recv)) return tokenOf(recv.getArguments()[0])
    if (!Node.isIdentifier(recv)) return undefined
    const decl = recv.getSymbol()?.getValueDeclaration()
    if (decl && Node.isBindingElement(decl)) {
      const pattern = decl.getParent()
      const source = Node.isObjectBindingPattern(pattern) ? pattern.getParentIfKind(SyntaxKind.VariableDeclaration)?.getInitializer() : undefined
      return source && unwrap(source).getKind() === SyntaxKind.ThisKeyword && !decl.getDotDotDotToken() ? types.get(decl.getPropertyNameNode()?.getText() ?? decl.getName()) : undefined
    }
    if (!decl || !(Node.isVariableDeclaration(decl) || Node.isParameterDeclaration(decl))) return undefined
    const init = Node.isVariableDeclaration(decl) ? decl.getInitializer() : undefined
    return (isInjectCall(init) ? tokenOf(init.getArguments()[0]) : undefined) ?? tokenOf(typeRefName(decl.getTypeNode())) ?? receiverToken(init, types, depth + 1)
  }

  const edges = new Map<MemberKey, Set<MemberKey>>()
  const resolved = { direct: 0, bound: 0, subclass: 0, unresolved: 0 }
  /** Add a call edge from `from` to each of `targets`. */
  const link = (from: MemberKey, targets: MemberKey[]): void => {
    if (targets.length === 0) return
    const set = edges.get(from) ?? new Set<MemberKey>()
    for (const t of targets) set.add(t)
    edges.set(from, set)
  }
  /** Record a call to `callee` on a value of token `t`, made from `from`. */
  const callOn = (from: MemberKey, t: Node, callee: string): void => {
    const c = candidates(t)
    if (!c) { if (appClass(t)) resolved.unresolved += 1; return }
    const targets = c.classes.flatMap((k) => lookup(k, callee))
    if (targets.length === 0) return
    resolved[c.how] += 1
    link(from, targets)
  }
  const moduleDecls = new Set<MemberKey>()
  /** The key of the module-level declaration `d` as a callee, the id of its declaration ({@link statementId}), remembered as a caller of its own. */
  const moduleKey = (d: Node): MemberKey => {
    const key = statementId(d)
    callerOfKey.set(key, key)
    moduleDecls.add(key)
    return key
  }
  /** The module-level variable declaration of the application that declares `d`: `d` itself, or the declaration whose binding pattern holds the binding `d`. */
  const moduleVariable = (d: Node): VariableDeclaration | undefined => {
    const v = Node.isBindingElement(d) ? d.getFirstAncestorByKind(SyntaxKind.VariableDeclaration) : d
    return v && Node.isVariableDeclaration(v) && Node.isSourceFile(v.getVariableStatement()?.getParent()) && inApp.has(v.getSourceFile().getFilePath()) ? v : undefined
  }
  /** The named members of an object literal: every one that is not a spread. */
  const namedMembers = (obj: ObjectLiteralExpression) => obj.getProperties().filter((m): m is Exclude<ObjectLiteralElementLike, SpreadAssignment> => !Node.isSpreadAssignment(m))
  /**
   * The node of the module-level variable `v` as a callee: the id of its declaration. Whatever its
   * initializer names is called from it (the caller loop below), so a reference passes through a
   * const that names a function, a call handed one, a list or a spread. An object literal's node
   * calls each of its members, which are nodes of their own.
   */
  const objectNodes = new Set<MemberKey>()
  const variableNode = (v: VariableDeclaration): MemberKey => {
    const key = moduleKey(v)
    const obj = objectNodes.has(key) ? undefined : moduleObjectOf(v)
    objectNodes.add(key)
    if (obj) link(key, namedMembers(obj).map(moduleKey))
    return key
  }
  /**
   * A fast path that removes no edge: every name by which a module-level declaration of the
   * application can be referred to. A reference resolves by its symbol to a declaration that is
   * spelled as it is declared, as an alias spells it (a default import, a renamed import, a
   * renamed export), or `default`; an identifier spelled otherwise refers to none, and is not
   * handed to the checker. A namespace is never a callee, so its name is not one of them.
   */
  const referableNames = new Set<string>(['default'])
  for (const sf of files) {
    for (const imp of sf.getImportDeclarations()) for (const n of [imp.getDefaultImport(), ...imp.getNamedImports().map((x) => x.getAliasNode())]) if (n) referableNames.add(n.getText())
    for (const exp of sf.getExportDeclarations()) for (const n of exp.getNamedExports().map((x) => x.getAliasNode())) if (n) referableNames.add(n.getText())
    for (const d of [...sf.getFunctions(), ...sf.getClasses()]) if (d.getName()) referableNames.add(d.getName()!)
    for (const d of sf.getVariableDeclarations()) for (const n of [d.getNameNode(), ...d.getNameNode().getDescendantsOfKind(SyntaxKind.Identifier)]) if (Node.isIdentifier(n)) referableNames.add(n.getText())
  }
  const building = new Set<ClassDeclaration>()
  /**
   * What constructing the application class `cls` runs, as call-graph keys: the instance field
   * initialisers of the class and of the classes it extends, its constructor or the nearest one
   * inherited, and, where a class of the chain extends something that is no class declaration (a
   * class expression, a mixin call), whatever that expression names: the reader does not read
   * what a mixin builds, and a class handed to it is possibly constructed.
   */
  const constructionOf = (cls: ClassDeclaration): MemberKey[] => {
    if (building.has(cls)) return []
    building.add(cls)
    const out = lookup(cls, 'constructor')
    for (let c: ClassDeclaration | undefined = cls, seen = new Set<ClassDeclaration>(); c && !seen.has(c); c = baseOf(c)) {
      seen.add(c)
      for (const p of c.getProperties()) if (!p.isStatic() && p.getInitializer()) out.push(keyOf(c, p.getName()))
      const base = baseOf(c) ? undefined : c.getExtends()?.getExpression()
      if (base) out.push(...[base, ...base.getDescendantsOfKind(SyntaxKind.Identifier)].flatMap(calleesOf))
    }
    building.delete(cls)
    return out
  }
  /** What `new X(...)` runs of the application class declaration `X` ({@link constructionOf}); a class expression bound to a const is reached as a reference to that const. */
  const construction = (made: Node): MemberKey[] => {
    const cls = Node.isNewExpression(made) ? classesNamed(made.getExpression())[0] : undefined
    return cls ? constructionOf(cls) : []
  }
  /**
   * The module-level callees of the application the name `id` refers to, by its symbol and
   * through every alias (an import, an export specifier, a re-export), whatever holds the name
   * (`X.fn` on the result of an `import()`, a field, a local): a function, a default
   * export, a variable (a destructured binding is its declaration), a member of a module-level
   * object literal, and, in an `extends` clause, the construction of a class. `X.m` on a variable
   * `X` is the member `m` its object literal shows, whatever type annotates it, and the whole
   * variable where the literal shows none. The name of a declaration, of an import or an export,
   * and of a type query refers to none.
   */
  function calleesOf(id: Node): MemberKey[] {
    const parent = id.getParent()
    if (!Node.isIdentifier(id) || !parent) return []
    if (!referableNames.has(id.getText())) return []
    if (Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent) || Node.isImportClause(parent) || Node.isNamespaceImport(parent) || Node.isExportAssignment(parent) || Node.isTypeQuery(parent)) return []
    const member = Node.isPropertyAccessExpression(parent) && parent.getExpression() === id ? parent.getName() : undefined
    // A shorthand member names two things, the member and the value it takes; as a reference it is the value.
    const value = Node.isShorthandPropertyAssignment(parent) ? parent.getValueSymbol() : undefined
    const decls = value ? (value.getAliasedSymbol() ?? value).getDeclarations() : declarationsOf(id)
    return decls.flatMap((d) => {
      if (d === parent || !inApp.has(d.getSourceFile().getFilePath())) return []
      if (Node.isFunctionDeclaration(d)) return Node.isSourceFile(d.getParent()) ? [moduleKey(d)] : []
      if (Node.isExportAssignment(d)) return [moduleKey(d)]
      if (Node.isClassDeclaration(d)) return id.getFirstAncestorByKind(SyntaxKind.HeritageClause) ? constructionOf(d) : []
      const v = moduleVariable(d)
      if (!v) return []
      const shown = member !== undefined && Node.isVariableDeclaration(d) ? moduleObjectOf(v)?.getProperty(member) : undefined
      return [shown && !Node.isSpreadAssignment(shown) ? moduleKey(shown) : variableNode(v)]
    })
  }
  /** The route properties whose functions the router runs as guards and resolvers of the routes that name them. */
  const GUARD_PROPERTIES = new Set(['canActivate', 'canActivateChild', 'canDeactivate', 'canMatch', 'canLoad', 'resolve', 'title'])
  /** Whether `id` is written in a guard or resolver property of a route object of a read route table, outside any function written there: the guard stand-in places what a route names so, by the screens of that route. The same property name on any other object is an ordinary reference. */
  const namedAsGuard = (id: Node): boolean => {
    for (let a = id.getParent(); a && !Node.isFunctionLikeDeclaration(a); a = a.getParent()) if (Node.isPropertyAssignment(a) && GUARD_PROPERTIES.has(a.getName()) && routeObjects.has(a.getParent())) return true
    return false
  }
  /**
   * Record, as calls made from `from`, the module-level callees the names `ids` refer to. A
   * reference is a possible call: whatever form hands the function on (an argument, a conditional,
   * a member of a literal, `.call`, a default), something may call it where `from` runs, and a
   * wider may is sound where a lost edge is not.
   */
  const followRefs = (from: MemberKey, ids: Node[]): void => {
    for (const id of ids) {
      const callees = calleesOf(id)
      if (callees.length > 0 && !namedAsGuard(id)) link(from, callees.filter((k) => k !== from))
    }
  }
  /**
   * Record the calls of `calls` made from `from`: on `this` when `owner` is the class (to the member it inherits or declares and to the
   * overrides of its subclasses), on `super` (to the member of the base, and `super(...)` to the
   * base constructor), on a class named by its own name (to its static member), and on the
   * receivers `types` names.
   */
  const follow = (from: MemberKey, calls: CallExpression[], owner: ClassDeclaration | undefined, types: Map<string, Node>): void => {
    for (const call of calls) {
      const e = call.getExpression()
      const base = owner ? baseOf(owner) : undefined
      if (e.getKind() === SyntaxKind.SuperKeyword) { if (base) link(from, lookup(base, 'constructor')); continue }
      const key = Node.isElementAccessExpression(e) ? e.getArgumentExpression() : undefined
      const name = Node.isPropertyAccessExpression(e) ? e.getName() : key && (Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key)) ? key.getLiteralText() : undefined
      if (name === undefined || !(Node.isPropertyAccessExpression(e) || Node.isElementAccessExpression(e))) continue
      const recv = unwrap(e.getExpression())
      if (recv.getKind() === SyntaxKind.ThisKeyword) { if (owner) link(from, lookupThis(owner, name)); continue }
      if (recv.getKind() === SyntaxKind.SuperKeyword) { if (base) link(from, lookup(base, name)); continue }
      const named = Node.isIdentifier(recv) ? classesNamed(recv)[0] : undefined
      if (named) { link(from, lookup(named, name, true)); continue }
      const t = receiverToken(recv, types)
      if (t) callOn(from, t, name)
    }
  }

  for (const cls of classes.filter((c) => runs(c.getSourceFile()))) {
    const types = fieldTypes(cls)
    for (const member of cls.getMembers().filter((m) => Node.isMethodDeclaration(m) || Node.isPropertyDeclaration(m) || Node.isGetAccessorDeclaration(m) || Node.isSetAccessorDeclaration(m) || Node.isConstructorDeclaration(m))) {
      const from = keyOf(cls, Node.isConstructorDeclaration(member) ? 'constructor' : (member as { getName(): string }).getName())
      follow(from, member.getDescendantsOfKind(SyntaxKind.CallExpression), cls, types)
      followRefs(from, member.getDescendantsOfKind(SyntaxKind.Identifier))
      for (const made of member.getDescendantsOfKind(SyntaxKind.NewExpression)) link(from, construction(made))
    }
    // A template calls a service by its field name; every member of a component runs on the
    // component's screens, so one member stands for the template.
    const entry = memberNames(cls)[0]
    // What the class's own decorator names (a provider's factory) runs with the class.
    if (entry !== undefined) followRefs(keyOf(cls, entry), cls.getDecorators().flatMap((d) => d.getDescendantsOfKind(SyntaxKind.Identifier)))
    if (entry === undefined || !hasAngularDecorator(cls, 'Component')) continue
    for (const { field, method } of templateCalls(cls)) {
      const token = types.get(field)
      if (token) callOn(keyOf(cls, entry), token, method)
    }
  }
  // Code outside any class (a functional guard, an interceptor, a helper) calls a service it injects or is handed; each top-level statement is a caller of its own.
  for (const sf of files.filter(runs)) {
    for (const n of sf.getDescendants()) {
      if (!(Node.isCallExpression(n) || Node.isNewExpression(n) || Node.isIdentifier(n)) || n.getFirstAncestorByKind(SyntaxKind.ClassDeclaration)) continue
      const key = statementId(n)
      callerOfKey.set(key, key)
      if (Node.isCallExpression(n)) follow(key, [n], undefined, new Map())
      else if (Node.isNewExpression(n)) link(key, construction(n))
      else followRefs(key, [n])
    }
  }

  /**
   * The classes a seed gives its screens to: the components and directives of a file that holds
   * any, since another class in the file takes only the scope its callers give it, and each of
   * their base classes, whose members run on the subclass's screens too. A file with no component
   * (an effect) seeds every class in it.
   */
  const seededClasses = (sf: SourceFile | undefined, only?: string): ClassDeclaration[] => {
    const all = sf?.getClasses().filter((c) => c.getName()) ?? []
    const decorated = all.filter((c) => hasAngularDecorator(c, 'Component') || hasAngularDecorator(c, 'Directive'))
    const out = new Set<ClassDeclaration>()
    for (const c of only !== undefined ? all.filter((x) => x.getName() === only) : decorated.length > 0 ? decorated : all) for (let k: ClassDeclaration | undefined = c; k && !out.has(k); k = baseOf(k)) out.add(k)
    return [...out]
  }
  /** The classes a seed key names: a file, or `file#Class` for one component of a file that declares several. */
  const seedClasses = (seed: string): ClassDeclaration[] => {
    const at = seed.lastIndexOf('#')
    return byFile.has(seed) || at < 0 ? seededClasses(byFile.get(seed)) : seededClasses(byFile.get(seed.slice(0, at)), seed.slice(at + 1))
  }
  const screens = new Map<MemberKey, Set<string>>()
  const top = new Set<MemberKey>()
  const seeded = new Set<MemberKey>()
  const work: MemberKey[] = []
  const byFile = new Map<string, SourceFile>(files.map((sf) => [sf.getFilePath(), sf]))
  for (const [seed, s] of seeds) for (const cls of seedClasses(seed)) for (const m of memberNames(cls)) {
    const key = keyOf(cls, m)
    if (s === null) top.add(key)
    else screens.set(key, new Set([...(screens.get(key) ?? []), ...s]))
    seeded.add(key)
    work.push(key)
  }
  while (work.length) {
    const from = work.pop()!
    for (const to of edges.get(from) ?? []) {
      if (top.has(to)) continue
      if (top.has(from)) { top.add(to); screens.delete(to); work.push(to); continue }
      const have = screens.get(to) ?? new Set<string>()
      const before = have.size
      for (const s of screens.get(from) ?? []) have.add(s)
      if (have.size !== before || !screens.has(to)) { screens.set(to, have); work.push(to) }
    }
  }

  // A member nothing calls and nothing seeds runs by a path the graph does not follow, and so
  // does everything it calls: its callees are reached from a scope that is not in `screens`.
  const called = new Set<MemberKey>([...edges.values()].flatMap((tos) => [...tos]))
  const unseen = new Map<MemberKey, Set<string>>()
  // A module-level function something calls is still a caller of its own: the framework may run it by reference (a guard a route names), which no call shows.
  for (const root of [...edges.keys()].filter((k) => !seeded.has(k) && (!called.has(k) || moduleDecls.has(k)))) {
    const caller = callerOfKey.get(root)!
    const stack = [root]
    while (stack.length) for (const to of edges.get(stack.pop()!) ?? []) {
      const from = unseen.get(to) ?? new Set<string>()
      if (from.has(caller)) continue
      unseen.set(to, from.add(caller))
      stack.push(to)
    }
  }
  const callers = new Map<MemberKey, Set<MemberKey>>()
  for (const [from, tos] of edges) for (const to of tos) callers.set(to, (callers.get(to) ?? new Set<MemberKey>()).add(from))
  return { screens, top, unseen, callers, called: new Set([...moduleDecls].filter((k) => called.has(k))), resolved }
}

// Navigation extraction for the Angular adapter: classify a nav argument as
// literal / template-prefix / dynamic, parse routerLink / [routerLink] out of a
// component template, parse `Router.navigate` / `navigateByUrl` calls, and trace a
// component method's navigations together with the enclosing if/ternary/&& guard
// (and loop/branch/early-return conditions that demote a nav to `may`).

import { Node, SyntaxKind, VariableDeclarationKind } from 'ts-morph'
import { ASTWithSource, BindingType, Interpolation, TmplAstElement, TmplAstTextAttribute } from '@angular/compiler'
import type { TmplAstBoundAttribute, TmplAstTemplate } from '@angular/compiler'
import { callCondition, linkDirectiveScope, readableList, templateCondition } from './conditions'
import { targetString, targetStringArray, targetForName, targetBuilderReturn, targetClassProperty, targetTemplateField, targetArrayLiteral, targetVariableInitializer, namesModuleBinding, memberChanges, constKeyValue, isFixedBinding, templateUnreadable, onlyReadsAt, derivedClassesOf, takeMayChange, restoreMayChange, readingTemplateOf, isPackageExport, readingClass, templateOwnerIn, angularDecorator, hasAngularDecorator, isRouterNavigation, metadataReadings, metadataObject, unwrapForwardRef, declarationsOf, memberReplaced } from './resolve'
import type { ClassDeclaration, ObjectLiteralExpression, SourceFile, TemplateExpression, VariableDeclaration } from 'ts-morph'
import { relative } from 'node:path'
import { EMPTY_SEGMENT, HOLE } from './matcher'
import { inlineTemplate, type ComponentTemplate } from './templates'
import { parsedTemplate } from './template-parser'

export type TargetInfo =
  // `mayChange` marks a value read through something the program may change but that nothing was
  // found to write (G15), so every edge of the site is held at may.
  // `matrix` marks a matrix-parameter object right after the leading `.` and `..` commands, which Angular attaches to the last segment those commands keep.
  | { kind: 'literal'; value: string; holes?: boolean; mayChange?: true; aux?: true; matrix?: true }
  | { kind: 'template'; staticPrefix: string; concat?: true; mayChange?: true; aux?: true }
  | { kind: 'dynamic' }
  // `navigate([], { queryParams })` with no commands stays on the route it is already on, so
  // it is not a transition between screens. Classifying it as dynamic drew an edge into the
  // unknown sink for all 28 such sites in the corpus, which reported a navigation that
  // changes no screen as a transition to a screen only the run time knows.
  | { kind: 'same-screen' }
  // A commands array carrying an `outlets:` object addresses a secondary outlet, which the
  // model admits no screens for (Section on the node set). It is not a transition between
  // primary screens either way, but it was only recognised as one when its first element was
  // a literal: where the array began with a spread or a variable the target read as dynamic
  // and drew an unknown-sink edge, so the same construct left the denominator or did not
  // depending on how its author wrote the first element.
  | { kind: 'aux-outlet' }
  // Commands Angular rejects when it builds the navigation (an `outlets` object that is not the
  // last command, or a second one): nothing navigates, so there is no edge, only a note.
  | { kind: 'throws' }

/**
 * Read a text whose interpolations are HOLE marks as a navigation target. Each interpolation is
 * one path segment whatever its value, so a segment holding one becomes a HOLE segment and the
 * static segments around it stay. With `open` the text ends in a part the reader could not fix, so
 * what it read is a prefix. A target with no static segment anywhere (the root, the empty string
 * and a climb are none) fixes nothing and is the dynamic target, unless it is entirely constant.
 */
function targetFromText(text: string, open: boolean): TargetInfo {
  const pieces = text.split('/').map((piece) => (piece.includes(HOLE) ? HOLE : piece))
  const fixes = pieces.some((piece) => piece !== '' && piece !== '.' && piece !== '..' && piece !== HOLE)
  // A fully constant target that spells the root is the literal root; only an unresolved part makes it dynamic.
  if (!fixes && (open || pieces.includes(HOLE))) return { kind: 'dynamic' }
  const value = pieces.join('/')
  if (open) return { kind: 'template', staticPrefix: value, concat: true }
  return pieces.includes(HOLE) ? { kind: 'literal', value, holes: true } : { kind: 'literal', value }
}

/**
 * Run a target reader and mark its result `mayChange` when the value it read passed through
 * something the program may change (decision G15). Readers nest, so the mark the caller had so
 * far is kept, and a result the caller discards (a dynamic one) leaves no mark behind.
 */
function marked(read: () => TargetInfo): TargetInfo {
  const outer = takeMayChange()
  const ti = read()
  const mine = takeMayChange() && (ti.kind === 'literal' || ti.kind === 'template')
  restoreMayChange(outer || mine)
  return mine ? { ...ti, mayChange: true } : ti
}

/** Whether a path segment is a static one: neither empty, a dot, a climb nor a hole. */
function isStaticSegment(seg: string): boolean {
  return seg !== '' && seg !== '.' && seg !== '..' && seg !== HOLE
}

/** The text of a template literal expression, each interpolation a HOLE mark unless the reader can fix its value. */
function templateText(expr: TemplateExpression): string {
  let text = expr.getHead().getLiteralText()
  for (const span of expr.getTemplateSpans()) text += (targetString(span.getExpression()) ?? HOLE) + span.getLiteral().getLiteralText()
  return text
}

/** The operands of `a + b + c`, in order: it parses as `(a + b) + c`, so the left spine is walked. */
function plusOperands(expr: Node): Node[] {
  const operands: Node[] = []
  let spine: Node = expr
  while (Node.isBinaryExpression(spine) && spine.getOperatorToken().getText() === '+') {
    operands.unshift(spine.getRight())
    spine = spine.getLeft()
  }
  operands.unshift(spine)
  return operands
}

/** The text a concatenation operand is fixed to, by the binding it names in scope, or null when it is not fixed. */
function operandText(op: Node): string | null {
  return Node.isTemplateExpression(op) ? templateText(op) : targetString(op)
}

/**
 * The target a concatenation reads as, from its operands in order, each the text it is fixed to
 * or null when it is not fixed. The constant leading operands are the static part; the first
 * operand that is not fixed opens an unresolved tail, so the static part is then a prefix.
 */
function concatTarget(parts: (string | null)[], url = false): TargetInfo {
  const lead: string[] = []
  for (const part of parts) {
    if (part === null) break
    lead.push(part)
  }
  const text = lead.join('')
  // A URL's query and fragment take no part in matching, so an unfixed operand after one leaves the path closed.
  if (url && /[?#]/.test(text)) return targetFromText(urlPathText(text), false)
  return targetFromText(text, lead.length < parts.length)
}

/** The path of a URL text: what stands before its query or fragment. */
function urlPathText(text: string): string {
  return text.replace(/[?#][\s\S]*$/, '')
}

/**
 * The text a concatenation operand written in a template is fixed to, with HOLE marks for
 * interpolations, or null. A bare name is read only as a field of the component, and not when the
 * template declares the same name itself (`@let`, `let-x`, `let x of`, `as x`), because a template
 * sees neither module constants nor imports and its own declaration hides the field.
 */
function concatOperand(p: string, sf: SourceFile | undefined): string | null {
  const lit = /^'([^']*)'$/.exec(p) ?? /^"([^"]*)"$/.exec(p)
  if (lit) return lit[1] ?? ''
  const tpl = templateCommand(p)
  if (tpl !== null) return tpl
  const name = /^(this\.)?([A-Za-z_$][\w$]*)$/.exec(p)
  if (!sf || !name) return null
  const field = name[2]!
  if (!name[1] && declaredInTemplate(sf, field)) return null
  const init = targetTemplateField(sf, field)
  return init ? targetString(init) : null
}

/** Whether the component's template declares `name` itself: `@let`, `@for`, `let-name`, `let name`, `as name`, or a reference variable (`#name`, `ref-name`). */
function declaredInTemplate(sf: SourceFile, name: string): boolean {
  const text = inlineTemplate(sf)?.text
  if (text === undefined) return false
  const parsed = parsedTemplate(text)
  return parsed.unread || parsed.locals.has(name)
}

/**
 * Whether a name a template expression reads is one the template declares itself, so that it is a
 * run-time value and not a field of the component. A name written through `this.` is the field's.
 */
function shadowedInTemplate(sf: SourceFile, text: string): boolean {
  return !text.startsWith('this.') && declaredInTemplate(sf, /^[\w$]+/.exec(text)?.[0] ?? text)
}

/**
 * Classify a navigation argument expression as literal / template-prefix / dynamic. A call is
 * followed one hop into the method it names, because a component that builds its links
 * (`getLogsHref()` -> `this.state.href('log', name)`) still fixes the leading segment; what the
 * run time supplies is only the tail, which is what the prefix tier is for. `depth` bounds that
 * descent, so a helper calling a helper does not walk the program. A variable no constant read
 * fixes is read through its initializer as the expression it stands for, unless the program
 * writes the binding or what it holds (D10).
 */
export function classifyTarget(expr: Node | undefined, depth = 0, url = false): TargetInfo {
  return marked(() => classifyTargetRead(expr, depth, url))
}

/** The reading behind {@link classifyTarget}, without the mark. */
function classifyTargetRead(expr: Node | undefined, depth: number, url: boolean): TargetInfo {
  if (!expr) return { kind: 'dynamic' }
  if (depth < 2 && Node.isCallExpression(expr)) {
    const callee = expr.getExpression()
    const name = Node.isIdentifier(callee) ? callee.getText() : Node.isPropertyAccessExpression(callee) ? callee.getName() : null
    const ret = name ? methodReturnExpression(expr.getSourceFile(), name, callee) : undefined
    if (ret) {
      const ti = classifyTarget(ret, depth + 1, url)
      if (ti.kind !== 'dynamic') return ti
    }
    // A lookup table built in a computed — `accessDialogRouterLinks().get(id)` — puts every
    // value in through one `.set(key, value)`, so the destination is in that value, not in
    // the lookup. Follow the container to where it is filled.
    if (name === 'get' && Node.isPropertyAccessExpression(callee)) {
      const owner = callee.getExpression()
      const ownerName = Node.isCallExpression(owner)
        ? owner.getExpression().getText().replace(/^this\./, '')
        : Node.isPropertyAccessExpression(owner)
          ? owner.getName()
          : Node.isIdentifier(owner)
            ? owner.getText()
            : null
      const container = ownerName ? targetClassProperty(expr.getSourceFile(), ownerName, expr) : undefined
      const value = container ? mapSetValue(container) : undefined
      if (value) {
        const ti = classifyTarget(value, depth + 1, url)
        if (ti.kind !== 'dynamic') return ti
      }
    }
    // A builder on a shared route table writes the destination out as a function of its
    // parameter; read its return array as the pattern it is.
    const built = targetBuilderReturn(callee)
    if (built && Node.isArrayLiteralExpression(built)) {
      const ti = classifyCommandParts(built.getElements().map((el) => el.getText()), built.getSourceFile(), built.getElements())
      if (ti.kind !== 'dynamic') return ti
    }
    // A path builder of the shape `href(state, ...) { return `/${state}/...` }` fixes its
    // leading segment to one of its own parameters, so the prefix follows from binding that
    // parameter to the argument at the call site. Guessing it from the first string argument
    // instead — an earlier version of this function did — invents a prefix from an argument
    // that may mean anything, and a red-team panel reproduced a wrong edge from exactly that.
    const bound = boundLeadingSegment(expr)
    if (bound !== null) return { kind: 'template', staticPrefix: '/' + bound.replace(/^\/+/, '') + '/' }
    return { kind: 'dynamic' }
  }
  if (Node.isStringLiteral(expr)) return { kind: 'literal', value: expr.getLiteralValue() }
  if (Node.isNoSubstitutionTemplateLiteral(expr)) return { kind: 'literal', value: expr.getLiteralValue() }
  if (Node.isTemplateExpression(expr)) return targetFromText(url ? urlPathText(templateText(expr)) : templateText(expr), false)
  if (Node.isBinaryExpression(expr) && expr.getOperatorToken().getText() === '+') {
    return concatTarget(plusOperands(expr).map(operandText), url)
  }
  // `navigate(publicRoutes.demo.routerLink)` or `navigate(this.cancelRoute)` names the
  // destination instead of writing it. Follow the chain, then the name in the component's own
  // scope; a value assigned at run time resolves to nothing and stays dynamic, as it should.
  const direct = targetStringArray(expr)
  if (direct && direct.length > 0) return { kind: 'literal', value: joinResolved(direct) }
  const directStr = targetString(expr)
  if (directStr !== null) return { kind: 'literal', value: directStr }
  if (Node.isIdentifier(expr) || Node.isPropertyAccessExpression(expr)) {
    const r = namesModuleBinding(expr) ? targetForName(expr.getSourceFile(), expr.getText(), expr) : null
    if (Array.isArray(r) && r.length > 0) return { kind: 'literal', value: joinResolved(r) }
    if (typeof r === 'string') return { kind: 'literal', value: r }
  }
  if (Node.isIdentifier(expr) && depth < 4) {
    const init = targetVariableInitializer(expr)
    const arr = url ? undefined : targetArrayLiteral(expr)
    if (arr && Node.isArrayLiteralExpression(arr)) return classifyCommandParts(arr.getElements().map((el) => el.getText()), arr.getSourceFile(), arr.getElements())
    if (init) return classifyTarget(init, depth + 1, url)
  }
  return { kind: 'dynamic' }
}

export interface RawTarget {
  ti: TargetInfo
  event: string
  effect: string
  ruleId: string
  loc: { line: number; col: number }
  file?: string
  /**
   * Whether a target without a leading slash is resolved against the screen it fires from.
   * A template `routerLink` always is. `router.navigate([...])` is only when the call passes
   * `relativeTo`; without it Angular resolves from the root, and `navigateByUrl` takes a URL,
   * so both are absolute.
   */
  relative?: boolean
  /**
   * Whether the base a relative target resolves against cannot be read from the call: its
   * options are not an object literal, or they pass `relativeTo` a value other than the
   * component's own injected route, such as `this.route.parent`. The target is then resolved as
   * well as the reader can, and the edge is never must.
   */
  baseUnknown?: boolean
  /** Whether the target is a URL string, as `navigateByUrl` takes, rather than a command, as `routerLink` and `navigate` take. */
  url?: boolean
  /**
   * Whether the URL starts with the router's current address or a leading slice of it (G29): the
   * target's path is then the rest, resolved against each prefix of the address the source screen
   * displays, since the reader does not know where the slice ends.
   */
  currentPrefix?: boolean
  /** The address a relative target is resolved against when it is fixed by the caller rather than read from the holder's route (one prefix of a {@link currentPrefix} target). */
  base?: string
  /**
   * The member of the class that holds a navigation call, as `Class.member`: a method, a field
   * holding a function, an accessor, or `constructor`. Attribution places a call in a service by the callers of this
   * member rather than by everything that injects the class.
   */
  member?: string
  /**
   * Whether the navigation runs only on some executions of the code that holds it: under a
   * template control-flow block or structural directive, under a branch, inside a callback an
   * asynchronous result invokes, or after an await a rejection would skip. A must edge promises
   * the navigation occurs whenever its code runs, so a conditional site is placed on may.
   */
  conditional?: boolean
  /**
   * The conditions that make `conditional` true, as the condition readers name them. Read only by
   * the may-reason measurement flag; `conditional` alone decides the modality.
   */
  why?: string[]
}

/**
 * Read an interpolation as a route pattern, taking its literal parts and expression spans from
 * Angular. A dynamic expression opens one path segment and no fixed part gives a dynamic target.
 */
function interpolatedLinkTarget(ast: Interpolation, source: string, sf: SourceFile): TargetInfo {
  return marked(() => {
    let value = ast.strings[0] ?? ''
    for (const [i, expr] of ast.expressions.entries()) {
      value += (interpolationValue(source.slice(expr.span.start, expr.span.end).trim(), sf) ?? HOLE) + (ast.strings[i + 1] ?? '')
    }
    return targetFromText(value, false)
  })
}

/** Words the template parser reads as literals before it looks for a field of that name. */
const ANGULAR_LITERALS = new Set(['undefined', 'null', 'true', 'false', 'this'])

/** The value of a template interpolation when it is a constant: a string literal, or a bare name of the component that the program is shown not to change (G15, G18). Null when it is not known. */
function interpolationValue(expr: string, sf?: SourceFile): string | null {
  const lit = /^'([^'\\]*)'$/.exec(expr) ?? /^"([^"\\]*)"$/.exec(expr)
  if (lit) return lit[1] ?? ''
  if (!sf || !/^[A-Za-z_$][\w$]*$/.test(expr) || ANGULAR_LITERALS.has(expr) || shadowedInTemplate(sf, expr)) return null
  const named = targetForName(sf, expr)
  return typeof named === 'string' && !named.includes(HOLE) ? named : null
}

type LinkAttribute = TmplAstTextAttribute | TmplAstBoundAttribute

/** The RouterLink inputs on an element or an explicit template. */
function routerLinkAttributes(element: TmplAstElement | TmplAstTemplate): LinkAttribute[] {
  return [...element.attributes, ...element.inputs.filter((a) => a.type === BindingType.Property || a.type === BindingType.TwoWay)].filter((a) => a.name === 'routerLink')
}

/** Whether Angular binds the route used to interpret a relative RouterLink. */
export function linkBindsRelativeTo(element: TmplAstElement | TmplAstTemplate): boolean {
  return element.inputs.some((a) => a.name === 'relativeTo' && (a.type === BindingType.Property || a.type === BindingType.TwoWay))
}

/** The forms the reader already supported, checked only on a RouterLink attribute confirmed by Angular. */
function listedLink(attr: LinkAttribute, controls: boolean): boolean {
  const syntax = attr.sourceSpan.toString()
  if (!syntax.startsWith('routerLink') && !syntax.startsWith('[routerLink]')) return false
  if (!attr.valueSpan) return controls && attr instanceof TmplAstTextAttribute
  const quote = syntax[attr.valueSpan.fullStart.offset - attr.sourceSpan.start.offset - 1]
  return quote === '"' || (controls && quote === "'")
}

/** The target of an Angular RouterLink attribute and whether parser decoding changes its spelling. */
function readLinkAttribute(attr: LinkAttribute, sf: SourceFile): { ti: TargetInfo; changed: boolean } {
  const span = attr.valueSpan
  const raw = span ? span.start.file.content.slice(span.fullStart.offset, span.end.offset) : ''
  if (attr instanceof TmplAstTextAttribute) return { ti: { kind: 'literal', value: attr.value }, changed: attr.value !== raw || raw.includes('{{') }
  if (!(attr.value instanceof ASTWithSource) || attr.value.source === null) return { ti: { kind: 'dynamic' }, changed: false }
  const { ast, source } = attr.value
  if (ast instanceof Interpolation) {
    const changed = source !== raw || ast.expressions.some((expr) => source.slice(expr.span.start, expr.span.end).includes('}}')) || ast.strings.some((s) => s.includes('{{'))
    return { ti: interpolatedLinkTarget(ast, source, sf), changed }
  }
  return { ti: classifyBoundLink(source, sf), changed: source !== raw }
}

/** Whether the routerLink was written with brackets, as opposed to text or an interpolation. */
function bracketLink(attr: LinkAttribute): boolean {
  return attr.sourceSpan.toString().startsWith('[routerLink]')
}

/**
 * Parse routerLink / [routerLink] attributes out of a component's template
 * (inline or external). Each target's witness loc is its line within the
 * template text; for an external template the witness file is the html path. A link under a
 * template condition also carries `why`, for the may-reason measurement flag.
 */
export function templateTargets(sf: SourceFile, projectDir: string, cls?: ClassDeclaration): RawTarget[] {
  return readingTemplateOf(cls, () => templateTargetsOf(sf, projectDir, cls))
}

/**
 * Why a `routerLink` in the template of `cls`, or of the first component of `sf`, is held at may for
 * its directive: the router's link directive is not in the template's compilation scope, or that
 * scope is not read. `null` when the directive is shown to be in scope. Every reader of a link asks it.
 */
export function linkScopeWhy(sf: SourceFile, cls: ClassDeclaration | undefined): string | null {
  const owner = cls ?? templateOwnerIn(sf) ?? sf.getClasses().find((c) => hasAngularDecorator(c, 'Component'))
  const scope = owner ? linkDirectiveScope(owner) : 'maybe'
  return scope === 'yes' ? null : scope === 'no' ? 'link directive not in the template scope' : 'link directive scope not read'
}

/** The links of the template of `cls`, or of the first component of the file ({@link templateTargets}); a link whose directive is not in the template's compilation scope, or whose scope is not read, is held at may, and an unreadable link beside it keeps its own reason. */
function templateTargetsOf(sf: SourceFile, projectDir: string, cls: ClassDeclaration | undefined): RawTarget[] {
  const tpl = inlineTemplate(sf, cls)
  if (!tpl) return []
  const out: RawTarget[] = []
  const file = tpl.externalFile ? relative(projectDir, tpl.externalFile) : undefined
  const rebindsRoute = projectMayProvide(sf)
  const scopeWhy = linkScopeWhy(sf, cls)
  const links = parsedTemplate(tpl.text).elements
    .filter((el) => el instanceof TmplAstElement || (el.tagName === 'ng-template' && el.templateAttrs.length === 0))
    .flatMap((el) => {
      const attrs = routerLinkAttributes(el)
      return attrs.filter((attr) => listedLink(attr, false)).map((attr) => ({ el, attr, several: attrs.length > 1 }))
    })
  links.sort((a, b) => Number(bracketLink(a.attr)) - Number(bracketLink(b.attr)) || a.attr.sourceSpan.start.offset - b.attr.sourceSpan.start.offset)
  for (const { el, attr, several } of links) {
    const offset = attr.sourceSpan.start.offset
    const { ti, changed } = readLinkAttribute(attr, sf)
    const cond = templateCondition(tpl.text, offset, sf.getProject(), cls)
    const why = cond !== null ? [cond] : [scopeWhy, changed || several ? 'unreadable template link' : null].filter((r): r is string => r !== null)
    out.push({ ti, event: 'click:routerLink', effect: 'navigate', ruleId: 'ng.router-link', loc: templateLoc(sf, tpl, offset), file, relative: true, baseUnknown: linkBindsRelativeTo(el) || rebindsRoute, conditional: why.length > 0, why: why.length > 0 ? why : undefined })
  }
  return out
}

/** Witness loc for a position inside a template: a line within an external html file, or the .ts offset for inline templates. */
export function templateLoc(sf: SourceFile, tpl: ComponentTemplate, index: number): { line: number; col: number } {
  if (tpl.externalFile) {
    const before = tpl.text.slice(0, index)
    return { line: before.split('\n').length, col: index - before.lastIndexOf('\n') }
  }
  // An inline template is a string literal in the .ts file, so a match inside it is at the
  // literal's start plus the match offset (+1 for the opening backtick). Reporting the
  // decorator's own line instead put every link in a long inline template on one line, where
  // nothing could tell them apart or check them against the source.
  const lc = sf.getLineAndColumnAtPos(tpl.start + 1 + index)
  return { line: lc.line, col: lc.column }
}

/**
 * The supported RouterLink target on an interactive element, with uncertainty when several
 * inputs bind the same directive or the compiler decodes a spelling the reader did not accept.
 */
export function linkAttrTarget(element: TmplAstElement, sf: SourceFile): { ti: TargetInfo; conditional: boolean } | null {
  const attrs = routerLinkAttributes(element)
  const attr = attrs.find((a) => listedLink(a, true))
  if (!attr) return null
  const { ti, changed } = readLinkAttribute(attr, sf)
  return { ti, conditional: changed || attrs.length > 1 }
}

/** Whether a supported RouterLink supplies an interactive control. */
export function hasControlLink(element: TmplAstElement): boolean {
  return routerLinkAttributes(element).some((attr) => listedLink(attr, true))
}

/**
 * Classify a bound [routerLink] expression's textual value. Handles bare string
 * literals ("'/x'" -> literal), string concatenation ("'/x/' + id" -> prefix
 * "/x/"), and array forms ("['/tag', tag]" -> prefix "/tag/"; "['/about']" ->
 * literal "/about"). Anything else over-approximates to dynamic, and so does a bare name the
 * template declares itself, which is a run-time value and not the component's field.
 */
function classifyBoundLink(expr: string, sf?: SourceFile): TargetInfo {
  return marked(() => classifyBoundLinkRead(expr, sf))
}

/**
 * The reading behind {@link classifyBoundLink}, without the mark. A binding that is a call of a
 * component method is read through that method's single return expression, as the same expression
 * written in the binding is read: a commands array by the commands reader, with each name read in
 * the method's own scope (a parameter is a run-time value), and any other expression by the code
 * target reader.
 */
function classifyBoundLinkRead(expr: string, sf?: SourceFile): TargetInfo {
  const trimmed = expr.trim()
  const literalOnly = /^'([^']*)'$/.exec(trimmed) ?? /^"([^"]*)"$/.exec(trimmed)
  if (literalOnly) return { kind: 'literal', value: literalOnly[1] ?? '' }
  const operands = splitTopLevel(trimmed, '+')
  if (operands.length > 1) return hasLooserOperator(trimmed) ? { kind: 'dynamic' } : concatTarget(operands.map((op) => concatOperand(op.trim(), sf)))
  // `['/a'].concat(rest)` starts like an array and is not one: only a lone array literal is read.
  if (trimmed.startsWith('[')) return closesAtEnd(trimmed) ? classifyLinkArray(trimmed, sf) : { kind: 'dynamic' }
  // `[routerLink]="routerLinkBlog"` binds to a field of the component, which commonly holds
  // the link from a shared route table (`publicRoutes.blog.routerLink`). Follow the field to
  // that constant rather than calling the whole site dynamic.
  // `[routerLink]="getLogsHref()"` names a builder on the component; read it the same way.
  const call = sf ? /^(this\.)?([A-Za-z_$][\w$]*)\s*\(/.exec(trimmed) : null
  // A name the template declares (`@let`, `let-`, `#ref`) hides the method of that name.
  // The call must be the whole binding: a pipe, a conditional or a member access after it changes the value.
  if (call && closesAtEnd(trimmed.slice(call[0].length - 1)) && (call[1] !== undefined || !shadowedInTemplate(sf!, call[2]!))) {
    const ret = methodReturnExpression(sf!, call[2] ?? '')
    if (ret) {
      const ti = Node.isArrayLiteralExpression(ret) ? classifyCommandParts(ret.getElements().map((el) => el.getText()), ret.getSourceFile(), ret.getElements()) : classifyTarget(ret, 1)
      if (ti.kind !== 'dynamic') return ti
    }
  }
  if (sf && /^(this\.)?[A-Za-z_$][\w$.]*$/.test(trimmed) && !shadowedInTemplate(sf, trimmed)) {
    const r = targetForName(sf, trimmed)
    if (Array.isArray(r) && r.length > 0) return { kind: 'literal', value: joinResolved(r) }
    if (typeof r === 'string') return { kind: 'literal', value: r }
  }
  return { kind: 'dynamic' }
}


/** Whether the bracket that opens `text` is closed by its last character, quotes respected. */
function closesAtEnd(text: string): boolean {
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (quote) { if (ch === quote && text[i - 1] !== '\\') quote = null; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '[' || ch === '(' || ch === '{') depth += 1
    else if ((ch === ']' || ch === ')' || ch === '}') && --depth === 0) return i === text.length - 1
  }
  return false
}

/**
 * A command that is not the first one of its array, as one URL segment. Angular gives only the
 * first command a meaning for slashes, `.`, `..` and the empty string (computeNavigation); a later
 * one is a segment of its own, so its slashes and dots are encoded and an empty one is kept as
 * {@link EMPTY_SEGMENT}. Only a parameter route answers any of them.
 */
function laterSegment(seg: string): string {
  if (seg === '') return EMPTY_SEGMENT
  if (seg === '.' || seg === '..') return seg.replace(/\./g, '%2E')
  return seg.replace(/\//g, '%2F')
}

/**
 * Join resolved command segments as Angular joins a commands array. The leading form is kept:
 * `['/blog']` stays absolute and `['./general']` stays relative, so relative resolution against
 * the firing screen still has something to work with.
 */
function joinCommands(segs: string[]): string {
  return segs.join('/').replace(/\/+/g, '/')
}

/**
 * Join the elements of a resolved constant array as Angular reads a commands array: only the first
 * is split on its slashes, and every later one is a single segment with its slashes encoded, which
 * no route segment but a parameter answers.
 */
function joinResolved(segs: string[]): string {
  return joinCommands(segs.map((seg, i) => (i === 0 ? seg : laterSegment(seg))))
}

/**
 * Classify a commands array from its already-separated parts, resolving any part that is a
 * name rather than a literal and reading a template literal by its static text. All parts static
 * is a literal. Each hole is one segment (a first command is read as the model reads an
 * interpolation), so an array with holes stays a pattern, unless its first command is wholly unknown (G24); only a first command that is a
 * concatenation with an unfixed operand is a prefix. Nothing static is dynamic, a lone bound command
 * included (G3, G14): `[x]` is the same target as `['./', x]`. A spread of a constant array is
 * the elements it holds, and one the reader cannot read may add any number of commands, so what
 * stands before it is a prefix that the route equal to it also answers. An `outlets` object ends
 * the commands, as it does in Angular, and is replaced by the commands of its primary outlet, each
 * one segment; the result is marked as reaching an auxiliary outlet when the object names another.
 * A name that is a parameter or a local, or that the template declares itself, is a run-time
 * value, and a later command keeps its slashes in its one segment.
 */
function classifyCommandParts(parts: string[], sf: SourceFile | undefined, elements?: (Node | undefined)[]): TargetInfo {
  return marked(() => classifyCommandPartsRead(parts, sf, elements, false))
}

/**
 * The reading behind {@link classifyCommandParts}, without the mark. `tail` says no command is the
 * first one of the array, because the commands are those of an outlet: each is one segment, with no
 * absolute, `.` or `..` meaning of its own.
 */
function classifyCommandPartsRead(parts: string[], sf: SourceFile | undefined, elements: (Node | undefined)[] | undefined, tail: boolean): TargetInfo {
  let open = false
  if (elements?.some((el) => el !== undefined && Node.isSpreadElement(el))) {
    const flat = flattenSpreads(elements, 0)
    elements = flat.els
    parts = elements.map((el) => el?.getText() ?? '')
    open = flat.open
  }
  if (parts.length === 0) return open ? { kind: 'dynamic' } : { kind: 'same-screen' }
  if (outletsMisplaced(parts, open)) return { kind: 'throws' }
  const outlets = outletsAt(parts)
  if (outlets >= 0) {
    const cut = cutAtOutlets(parts, outlets, elements)
    if (!cut) return { kind: 'dynamic' }
    if (cut.parts.length === 0) return { kind: 'aux-outlet' }
    return markAux(classifyCommandPartsRead(cut.parts, sf, cut.elements, tail || outlets === 0), cut.aux)
  }
  const segs: string[] = []
  let holes = 0
  let statics = 0
  let matrix = false
  // A first command whose whole value is unknown: Angular splits it on its slashes, so it may be absolute and the commands after it are not placed (G24).
  let leadUnknown = false
  for (const [i, p] of parts.entries()) {
    const later = i > 0 || tail
    // Matrix parameters (`{ page: 2 }`) belong to the segment before them and add none.
    if (later && /^\{[\s\S]*\}$/.test(p.trim())) {
      // An object whose keys the reader cannot list may be an outlets object, which extends the commands before it.
      if (objectKeysUnread(p)) { open = true; break }
      const climb = segs.every((s) => s.split('/').every((x) => x === '.' || x === '..' || x === ''))
      // Angular rejects matrix parameters on the root segment (ROOT_SEGMENT_MATRIX_PARAMS): an absolute first command that names no segment; a `.` after its first piece is a segment.
      const pieces = segs.join('/').split('/')
      if (i === 1 && !tail && pieces[0] === '' && pieces.slice(1).every((x) => x === '' || x === '..')) return { kind: 'throws' }
      if (!tail && segs.length > 0 && climb) matrix = true
      continue
    }
    let tpl = templateCommand(p)
    // A first command that is a concatenation: its constant leading part is a prefix when an unfixed operand follows, and the whole text when none does.
    let opValues: (string | null)[] = []
    if (!later && tpl === null) {
      const el = elements?.[0]
      if (el) {
        // A call's element is read by the bindings it names, as navigateByUrl's argument is.
        if (Node.isBinaryExpression(el) && el.getOperatorToken().getText() === '+') opValues = plusOperands(el).map(operandText)
      } else {
        const ops = splitTopLevel(p, '+')
        if (ops.length > 1) {
          if (hasLooserOperator(p)) return { kind: 'dynamic' }
          opValues = ops.map((op) => concatOperand(op.trim(), sf))
        }
      }
    }
    if (opValues.length > 1) {
      const joined = concatTarget(opValues)
      if (joined.kind === 'template') return joined
      if (joined.kind === 'literal') tpl = joined.value
    }
    if (tpl !== null && !later) {
      if (tpl === HOLE) leadUnknown = true
      for (const piece of tpl.split('/')) {
        if (piece.includes(HOLE)) { segs.push(HOLE); holes++ }
        else { segs.push(piece); if (isStaticSegment(piece)) statics++ }
      }
      continue
    }
    if (tpl !== null && !tpl.includes(HOLE)) {
      segs.push(laterSegment(tpl))
      if (isStaticSegment(tpl)) statics++
      continue
    }
    const lit = /^'([^']*)'$/.exec(p) ?? /^"([^"]*)"$/.exec(p)
    if (lit) {
      // Angular splits only the first command on slashes; a later string is one segment, its
      // slashes encoded, which no route segment but a parameter answers.
      segs.push(!later ? lit[1] ?? '' : laterSegment(lit[1] ?? ''))
      if (!later ? (lit[1] ?? '').split('/').some(isStaticSegment) : isStaticSegment(lit[1] ?? '')) statics++
      continue
    }
    // A name in code is read as a module binding only when the checker says it is one, in the file its element is written in.
    const el = elements?.[i]
    const named = sf && /^(this\.)?[A-Za-z_$][\w$.]*$/.test(p) && !(elements === undefined && shadowedInTemplate(sf, p)) && (el === undefined || namesModuleBinding(el))
    const resolved = named ? targetForName(el?.getSourceFile() ?? sf, p, el) : null
    if (resolved === null) {
      // A commands array is a PATTERN, not a prefix: `['view', row.id, 'edit']` fixes the
      // segments around the hole as firmly as the ones before it, and a declared route is a
      // pattern too, so the two match segment by segment. Standing the hole in as one HOLE
      // segment keeps what comes after it instead of throwing the tail away.
      if (!later) leadUnknown = true
      segs.push(HOLE)
      holes++
      continue
    }
    for (const [j, seg] of (Array.isArray(resolved) ? resolved : [resolved]).entries()) {
      const split = !later && j === 0
      segs.push(split ? seg : laterSegment(seg))
      if (split ? seg.split('/').some(isStaticSegment) : isStaticSegment(seg)) statics++
    }
  }
  // A first command that is a known climb (`./`, `../`) is relative: the base it resolves against may supply the static segments, so the caller judges the target once resolved (G2). An unknown first command stays dynamic, since Angular splits it on its slashes (G3).
  const relativeLead = !tail && segs.length > 0 && ['.', '..'].includes(segs[0]!.split('/')[0]!)
  if (leadUnknown) return { kind: 'dynamic' }
  if (open) return statics === 0 && !relativeLead ? { kind: 'dynamic' } : { kind: 'template', staticPrefix: withTrailingSlash(joinCommands(segs)), concat: true }
  // Only the root or the empty string is known: no static segment, so the target is the dynamic one (G2, G14).
  if (statics === 0 && holes > 0 && !relativeLead) return { kind: 'dynamic' }
  const path = joinCommands(segs)
  const kept = matrix ? { matrix: true as const } : {}
  if (holes === 0) return { kind: 'literal', value: path, ...kept }
  // Each hole is one segment, so what holds holes is a pattern; the declared routes it can reach
  // are offered at may, never must.
  return { kind: 'literal', value: path, holes: true, ...kept }
}

/** `path` with a trailing slash, which says the commands that follow it are further segments. */
function withTrailingSlash(path: string): string {
  return path.endsWith('/') ? path : path + '/'
}

/**
 * The commands of an array with each spread of a constant array replaced by that array's
 * elements, followed through nested spreads. `open` says a spread the reader cannot read ended the
 * list there: the commands after it are not known, so what comes before is a prefix.
 */
function flattenSpreads(elements: (Node | undefined)[], depth: number): { els: (Node | undefined)[]; open: boolean } {
  const els: (Node | undefined)[] = []
  for (const el of elements) {
    if (el === undefined || !Node.isSpreadElement(el)) {
      els.push(el)
      continue
    }
    const arr = depth < 3 ? targetArrayLiteral(el.getExpression()) : undefined
    if (!arr || !Node.isArrayLiteralExpression(arr)) return { els, open: true }
    const inner = flattenSpreads(arr.getElements(), depth + 1)
    els.push(...inner.els)
    if (inner.open) return { els, open: true }
  }
  return { els, open: false }
}

/**
 * Whether the commands hold an `outlets` object that Angular's Navigation constructor rejects
 * (MISPLACED_OUTLETS_COMMAND): one that is not the last command, a second one, or one followed by
 * commands the reader could not read (`open`). Nothing navigates then.
 */
function outletsMisplaced(parts: string[], open: boolean): boolean {
  const at = parts.flatMap((p, i) => (outletsAt([p]) >= 0 ? [i] : []))
  return at.length > 0 && (at.length > 1 || at[0] !== parts.length - 1 || open)
}

/**
 * Whether an object command holds a key the reader cannot list: a spread, a computed key, a
 * shorthand or a method, any of which may make it an `outlets` object at run time, or a
 * `segmentPath`, which Angular reads as a segment.
 */
function objectKeysUnread(p: string): boolean {
  const inner = p.trim().slice(1, -1)
  return splitTopLevel(inner).some((entry) => {
    const e = entry.trim()
    if (e === '') return false
    const colon = e.indexOf(':')
    return e.startsWith('...') || e.startsWith('[') || colon < 0 || /^['"]?segmentPath['"]?$/.test(e.slice(0, colon).trim())
  })
}

/** The index of the part that is an `{ outlets: ... }` object, or -1. */
function outletsAt(parts: string[]): number {
  return parts.findIndex((p) => /^\{[\s\S]*(?:\boutlets|(['"])outlets\1)\s*:/.test(p.trim()))
}

/** The value of the property `name` of an object literal, or undefined. */
function objectProp(obj: Node | undefined, name: string): Node | undefined {
  if (!obj || !Node.isObjectLiteralExpression(obj)) return undefined
  const prop = obj.getProperties().find((p) => Node.isPropertyAssignment(p) && p.getNameNode().getText().replace(/^['"]|['"]$/g, '') === name)
  return prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined
}

/**
 * The commands of an array cut at its `{ outlets: { ... } }` part: what stands before it, then the
 * commands the primary outlet is given, if any. The object is the last command (a caller has ruled out
 * any other place, where Angular throws); Angular keeps each
 * command of a primary array as one segment, and splits a primary string on its slashes. `aux` says
 * the object names an outlet other than the primary one, so the URL has an auxiliary part. The
 * elements, when the parts have them, are cut alongside, and the primary commands carry theirs.
 * Null when the object cannot be read, or it names a primary outlet whose value is neither an array
 * without spreads, a plain string, nor null: the commands are then not known, so the target is the
 * dynamic one. A primary that is null or an empty array leaves nothing to follow.
 */
function cutAtOutlets(parts: string[], at: number, elements: (Node | undefined)[] | undefined): { parts: string[]; elements: (Node | undefined)[] | undefined; aux: boolean } | null {
  const body = /^\{\s*(?:outlets|'outlets'|"outlets")\s*:\s*\{([\s\S]*)\}\s*,?\s*\}$/.exec(parts[at]!.trim())
  if (!body) return null
  let aux = false
  let primary: string[] = []
  let primaryEls: (Node | undefined)[] | undefined
  for (const entry of splitTopLevel(body[1]!)) {
    const colon = entry.indexOf(':')
    const rawKey = (colon < 0 ? entry : entry.slice(0, colon)).trim()
    // A spread or a computed key may name the primary outlet, and a shorthand `primary` is a value not read.
    if (rawKey.startsWith('...') || rawKey.startsWith('[')) return null
    const key = rawKey.replace(/^['"]|['"]$/g, '')
    const value = entry.slice(colon + 1).trim()
    if (key !== 'primary') { aux = true; continue }
    if (colon < 0) return null
    if (value === 'null' || value === 'undefined') { primary = []; primaryEls = []; continue }
    if (value.startsWith('[') && closesAtEnd(value)) {
      primary = splitTopLevel(value.slice(1, -1))
      if (primary.some((p) => p.startsWith('...'))) return null
      const arr = objectProp(objectProp(elements?.[at], 'outlets'), 'primary')
      const nodes = arr && Node.isArrayLiteralExpression(arr) ? arr.getElements() : undefined
      primaryEls = nodes?.length === primary.length ? nodes : primary.map(() => undefined)
      continue
    }
    const str = /^'([^'\\"]*)'$/.exec(value) ?? /^"([^'\\"]*)"$/.exec(value)
    const pieces = str?.[1]?.split('/')
    if (!pieces) return null
    primary = pieces.map((piece) => `'${piece}'`)
    primaryEls = pieces.map(() => undefined)
  }
  return {
    parts: [...parts.slice(0, at), ...primary],
    elements: elements ? [...elements.slice(0, at), ...(primaryEls ?? [])] : undefined,
    aux,
  }
}

/** The result of reading commands, marked as reaching an auxiliary outlet when `aux` says it does. */
function markAux(ti: TargetInfo, aux: boolean): TargetInfo {
  return aux && (ti.kind === 'literal' || ti.kind === 'template') ? { ...ti, aux: true } : ti
}

/**
 * The constants an expression can hold when the reader shows it is one of a few (G28): a string
 * literal; a conditional whose arms are such expressions; a name bound once, never written again, to
 * one. Undefined for anything else, which stays a hole. A value holding a quote, a backtick, a
 * backslash or a brace is not taken, as the substituted command text could not hold it.
 */
function constantChoices(expr: Node, depth = 0): string[] | undefined {
  if (Node.isParenthesizedExpression(expr)) return constantChoices(expr.getExpression(), depth)
  if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) {
    const v = expr.getLiteralValue()
    return /['"`\\{}]/.test(v) ? undefined : [v]
  }
  if (Node.isConditionalExpression(expr)) {
    const a = constantChoices(expr.getWhenTrue(), depth)
    const b = constantChoices(expr.getWhenFalse(), depth)
    return a && b ? [...new Set([...a, ...b])] : undefined
  }
  if (!Node.isIdentifier(expr) || depth >= 3) return undefined
  const [d, ...more] = declarationsOf(expr)
  const init = d && more.length === 0 && Node.isVariableDeclaration(d) && isFixedBinding(d) ? d.getInitializer() : undefined
  return init ? constantChoices(init, depth + 1) : undefined
}

/**
 * Whether `expr` is the current address of the router `router` (its text, as the call names it) or a
 * leading slice of it: `router.url`, its `slice(0, i)` or `substring(0, i)` where `i` is the index of a
 * text starting with a slash ({@link slashIndex}), a conditional whose arms are such, or a name bound
 * once, never written again, to one (G29).
 */
function currentAddress(expr: Node, router: string, depth = 0): boolean {
  if (Node.isParenthesizedExpression(expr)) return currentAddress(expr.getExpression(), router, depth)
  if (Node.isPropertyAccessExpression(expr)) return expr.getName() === 'url' && expr.getExpression().getText() === router
  if (Node.isCallExpression(expr)) {
    const callee = expr.getExpression()
    const first = expr.getArguments()[0]
    const end = expr.getArguments()[1]
    return Node.isPropertyAccessExpression(callee) && /^(slice|substring)$/.test(callee.getName()) && first !== undefined && Node.isNumericLiteral(first) && first.getLiteralValue() === 0 && end !== undefined && slashIndex(end, router) && currentAddress(callee.getExpression(), router, depth)
  }
  if (Node.isConditionalExpression(expr)) return currentAddress(expr.getWhenTrue(), router, depth) && currentAddress(expr.getWhenFalse(), router, depth)
  if (!Node.isIdentifier(expr) || depth >= 3) return false
  const [d, ...more] = declarationsOf(expr)
  const init = d && more.length === 0 && Node.isVariableDeclaration(d) && isFixedBinding(d) ? d.getInitializer() : undefined
  return init !== undefined && currentAddress(init, router, depth + 1)
}

/**
 * Whether `expr` is the index of a text starting with a slash in the current address of `router`
 * (`router.url.indexOf('/transactions')`, `lastIndexOf`), or a name bound once to one: a slice that
 * ends there ends at a segment boundary, or, where the text is absent (-1), drops the last character.
 */
function slashIndex(expr: Node, router: string, depth = 0): boolean {
  if (Node.isParenthesizedExpression(expr)) return slashIndex(expr.getExpression(), router, depth)
  if (Node.isCallExpression(expr)) {
    const callee = expr.getExpression()
    const text = expr.getArguments()[0]
    return Node.isPropertyAccessExpression(callee) && /^(lastIndexOf|indexOf)$/.test(callee.getName()) && text !== undefined && Node.isStringLiteral(text) && text.getLiteralValue().startsWith('/') && currentAddress(callee.getExpression(), router, depth + 3)
  }
  if (!Node.isIdentifier(expr) || depth >= 3) return false
  const [d, ...more] = declarationsOf(expr)
  const init = d && more.length === 0 && Node.isVariableDeclaration(d) && isFixedBinding(d) ? d.getInitializer() : undefined
  return init !== undefined && slashIndex(init, router, depth + 1)
}

/**
 * The rest of a URL template that starts with the current address of `router` and a slash
 * (`` `${accountUrl}/actions/${name}` ``), as a relative literal with HOLE marks (`actions/<hole>`);
 * null for any other argument.
 */
function currentAddressRest(arg: Node | undefined, router: string): TargetInfo | null {
  if (!arg || !Node.isTemplateExpression(arg) || arg.getHead().getLiteralText() !== '') return null
  const [first, ...rest] = arg.getTemplateSpans()
  if (!first || !currentAddress(first.getExpression(), router) || !first.getLiteral().getLiteralText().startsWith('/')) return null
  const text = templateCommand('`' + first.getLiteral().getLiteralText().slice(1) + rest.map((sp) => `\${${sp.getExpression().getText()}}${sp.getLiteral().getLiteralText()}`).join('') + '`')
  return text === null ? null : { kind: 'literal', value: text, holes: text.includes(HOLE) }
}

/** At most this many substituted readings of one commands array; beyond it the interpolations stay holes. */
const MAX_CHOICES = 16

/**
 * The commands arrays a written one stands for once each expression the reader shows is one of a few
 * constants ({@link constantChoices}) is substituted: a whole command, or an interpolation of a
 * template-literal command. One name is one value wherever it is used, so a reading assigns each
 * distinct expression one of its constants. The array itself when no expression is such, or when the
 * readings would exceed MAX_CHOICES.
 */
function choiceReadings(elements: Node[]): string[][] {
  const choices = new Map<string, string[]>()
  const consider = (e: Node): void => {
    const k = e.getText()
    if (choices.has(k)) return
    const v = constantChoices(e)
    if (v) choices.set(k, v)
  }
  for (const el of elements) {
    if (Node.isTemplateExpression(el)) for (const span of el.getTemplateSpans()) consider(span.getExpression())
    else if (Node.isIdentifier(el) || Node.isConditionalExpression(el) || Node.isParenthesizedExpression(el)) consider(el)
  }
  let assignments: Map<string, string>[] = [new Map()]
  for (const [k, values] of choices) {
    assignments = assignments.flatMap((a) => values.map((v) => new Map([...a, [k, v]])))
    if (assignments.length > MAX_CHOICES) return [elements.map((e) => e.getText())]
  }
  return assignments.map((a) => elements.map((el) => {
    if (!Node.isTemplateExpression(el)) {
      const v = a.get(el.getText())
      return v !== undefined ? `'${v}'` : el.getText()
    }
    const spans = el.getTemplateSpans().map((span) => {
      const v = a.get(span.getExpression().getText())
      return `\${${v !== undefined ? `'${v}'` : span.getExpression().getText()}}${span.getLiteral().getLiteralText()}`
    })
    return '`' + el.getHead().getLiteralText() + spans.join('') + '`'
  }))
}

/**
 * The text of a template literal command, each interpolation replaced by a HOLE mark (a string literal by its text), or null when the
 * command is not a template literal the reader can split. Angular splits only the first command
 * on slashes, so there a segment holding an interpolation is a parameter and the rest is static
 * (`actions/${name}` -> `actions/:param`); a later command is one segment whatever it holds.
 */
function templateCommand(p: string): string | null {
  if (!/^`[^`]*`$/.test(p)) return null
  const text = p.slice(1, -1).replace(/\$\{([^{}]*)\}/g, (_m, e: string) => /^\s*(['"])[^'"\\`]*\1\s*$/.exec(e)?.[0].trim().slice(1, -1) ?? HOLE)
  return text.includes('${') ? null : text
}

/**
 * Classify an array commands expression `['/seg', ...]`. A single static element
 * is a literal; a leading static element followed by more elements is a template
 * whose prefix is the static segments joined with trailing slash. A non-literal
 * first element is dynamic.
 */
function classifyLinkArray(arr: string, sf?: SourceFile): TargetInfo {
  const inner = arr.slice(1, arr.lastIndexOf(']'))
  const parts = splitTopLevel(inner)
  return sf ? classifyCommandParts(parts, sf) : classifyLiteralCommands(parts)
}

/**
 * The reading of a commands array when no source file is at hand: its leading literals only. As in
 * {@link classifyCommandParts}, only the first command is split on its slashes, an `outlets`
 * object ends the commands, and `tail` says the commands are those of an outlet.
 */
function classifyLiteralCommands(parts: string[], tail = false): TargetInfo {
  if (parts.length === 0) return { kind: 'same-screen' }
  if (outletsMisplaced(parts, false)) return { kind: 'throws' }
  const outlets = outletsAt(parts)
  if (outlets >= 0) {
    const cut = cutAtOutlets(parts, outlets, undefined)
    if (!cut) return { kind: 'dynamic' }
    return cut.parts.length === 0 ? { kind: 'aux-outlet' } : markAux(classifyLiteralCommands(cut.parts, tail || outlets === 0), cut.aux)
  }
  const lits: string[] = []
  for (const p of parts) {
    const lit = /^'([^']*)'$/.exec(p) ?? /^"([^"]*)"$/.exec(p)
    if (!lit) break
    lits.push(lit[1] ?? '')
  }
  if (lits.length === 0) return { kind: 'dynamic' }
  const staticPath = joinCommands(lits.map((lit, i) => (i === 0 && !tail ? lit : laterSegment(lit))))
  if (lits.length < parts.length && !staticPath.split('/').some((seg) => seg !== '')) return { kind: 'dynamic' }
  if (lits.length === parts.length) return { kind: 'literal', value: staticPath }
  return { kind: 'template', staticPrefix: staticPath.endsWith('/') ? staticPath : staticPath + '/' }
}

/**
 * Whether an expression holds, outside quotes and brackets, an operator that binds looser than
 * `+` (a conditional, `??`, `||`, `&&`, a comparison or a pipe), so splitting it at its `+` reads
 * a part of it as the whole value.
 */
function hasLooserOperator(expr: string): boolean {
  let depth = 0
  let quote = ''
  for (const [i, ch] of [...expr].entries()) {
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '[' || ch === '(' || ch === '{') depth++
    else if (ch === ']' || ch === ')' || ch === '}') depth--
    else if (depth === 0 && /[|&=<>]/.test(ch)) return true
    else if (depth === 0 && ch === '?' && !(expr[i + 1] === '.' && !/\d/.test(expr[i + 2] ?? ''))) return true
  }
  return false
}

/** Split an expression list at top level on `sep` (a comma by default), ignoring separators inside quotes and brackets. */
function splitTopLevel(s: string, sep = ','): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''
  for (const ch of s) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = ''
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[' || ch === '(' || ch === '{') depth++
    else if (ch === ']' || ch === ')' || ch === '}') depth--
    if (ch === sep && depth === 0) {
      const t = cur.trim()
      if (t.length > 0) out.push(t)
      cur = ''
      continue
    }
    cur += ch
  }
  const t = cur.trim()
  if (t.length > 0) out.push(t)
  return out
}

/** Whether a `const` is declared with `const` (a `let` or `var` can be reassigned, so its value is not read). */
function isConstDeclaration(decl: VariableDeclaration): boolean {
  return decl.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const
}

/**
 * Whether a reference to a const sits in a plain read position of a providers list: the value of
 * `providers`, `viewProviders` or `provide`, a spread, or an element of a literal array that is one
 * of these, a spread or a const's initialiser. A write, a call argument or a mutating call is not.
 */
function providersRefIsRead(ref: Node): boolean {
  const parent = ref.getParent()
  if (Node.isSpreadElement(parent) || Node.isShorthandPropertyAssignment(parent)) return true
  if (Node.isPropertyAssignment(parent)) return parent.getInitializer() === ref && ['providers', 'viewProviders', 'provide'].includes(parent.getName())
  if (!Node.isArrayLiteralExpression(parent)) return false
  const holder = parent.getParent()
  return Node.isSpreadElement(holder) || Node.isVariableDeclaration(holder) || (Node.isPropertyAssignment(holder) && ['providers', 'viewProviders'].includes(holder.getName()))
}

/**
 * Whether the providers expression `e` (an array, a const naming one, a spread, or one element) may
 * provide `ActivatedRoute`. Resolved, not matched by text: identifiers follow their `const`
 * initialisers (an alias of the token included), an object counts by its `provide` value, a class
 * reference counts only when it is `ActivatedRoute`, and a string or a `new` token (an `InjectionToken`) never does. What the reader cannot read counts as providing it:
 * a call, a `let` or `var`, a project import that does not resolve (a third-party token that does not resolve cannot be the router's class), an object with no `provide`, any other expression.
 */
function providersMayProvide(e: Node, depth = 0): boolean {
  if (depth > 8) return true
  if (Node.isParenthesizedExpression(e) || Node.isAsExpression(e) || Node.isNonNullExpression(e) || Node.isSatisfiesExpression(e)) return providersMayProvide(e.getExpression(), depth + 1)
  if (Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e) || Node.isNumericLiteral(e) || Node.isNewExpression(e)) return false
  if (Node.isArrayLiteralExpression(e)) return e.getElements().some((x) => providersMayProvide(x, depth + 1))
  if (Node.isSpreadElement(e)) return providersMayProvide(e.getExpression(), depth + 1)
  if (Node.isObjectLiteralExpression(e)) {
    // A spread may override `provide`, and a computed or quoted key hides it from the reader.
    if (e.getProperties().some((p) => Node.isSpreadAssignment(p) || (!Node.isShorthandPropertyAssignment(p) && !Node.isIdentifier(p.getNameNode())))) return true
    const provide = e.getProperty('provide')
    if (!provide) return true
    if (Node.isShorthandPropertyAssignment(provide)) return providersMayProvide(provide.getNameNode(), depth + 1)
    return Node.isPropertyAssignment(provide) && provide.getInitializer() !== undefined ? providersMayProvide(provide.getInitializer()!, depth + 1) : true
  }
  if (Node.isIdentifier(e)) {
    const symbol = e.getSymbol()
    const target = symbol?.getAliasedSymbol() ?? symbol
    const decl = target?.getValueDeclaration()
    if (!decl) {
      const imported = symbol?.getDeclarations()[0]
      // An import that does not resolve can only be `ActivatedRoute` if it is named so or comes from the router or a project file.
      if (!imported || !Node.isImportSpecifier(imported)) return true
      const from = imported.getImportDeclaration().getModuleSpecifierValue()
      return imported.getName() === 'ActivatedRoute' || from === '@angular/router' || from.startsWith('.')
    }
    if (Node.isClassDeclaration(decl)) return decl.getName() === 'ActivatedRoute'
    if (Node.isVariableDeclaration(decl)) {
      const init = decl.getInitializer()
      if (!isConstDeclaration(decl) || init === undefined) return true
      const literal = Node.isObjectLiteralExpression(init) || Node.isArrayLiteralExpression(init)
      return (literal && !onlyReadsAt(decl, providersRefIsRead)) || providersMayProvide(init, depth + 1)
    }
    return true
  }
  return true
}

/** Whether the `Component` or `Directive` decorator argument of `cls`, or a `hostDirectives` class of it, may provide `ActivatedRoute` through `providers` or `viewProviders` ({@link providersMayProvide}) in any reading of its keys ({@link metadataReadings}: the one the reader sees, and `'unknown'` for metadata that is not a shown form, G20). */
function classMayProvide(cls: ClassDeclaration, depth = 0): boolean {
  const dec = angularDecorator(cls, 'Component') ?? angularDecorator(cls, 'Directive')
  if (!dec) return false
  const arg = metadataObject(dec.getArguments()[0])
  if (!arg) return dec.getArguments().length > 0
  for (const key of ['providers', 'viewProviders'])
    if (metadataReadings(arg, key).some((value) => value === 'unknown' || (value !== undefined && providersMayProvide(value)))) return true
  return metadataReadings(arg, 'hostDirectives').some((list) => listMayProvide(list, depth))
}

/** Whether a `hostDirectives` value `list` holds a class that may provide `ActivatedRoute` ({@link classMayProvide}), or anything the reader does not show: only a shown list ({@link readableList}) is read. */
function listMayProvide(list: Node | 'unknown' | undefined, depth: number): boolean {
  if (list === undefined) return false
  const arr = list === 'unknown' || depth > 4 ? undefined : readableList(list)
  if (!arr) return true
  return arr.getElements().some((x) => {
    if (Node.isSpreadElement(x)) return listMayProvide(x.getExpression(), depth + 1)
    const entry = metadataObject(x)
    const refs = entry ? metadataReadings(entry, 'directive') : [x]
    return refs.some((ref) => {
      if (ref === undefined) return false
      const target = ref === 'unknown' ? undefined : declarationsOf(unwrapForwardRef(ref))
      return !target || target.length === 0 || target.some((d) => !Node.isClassDeclaration(d) || classMayProvide(d, depth + 1))
    })
  })
}

const projectProvidesCache = new WeakMap<object, boolean>()

/**
 * Whether any component or directive of the project may provide `ActivatedRoute` ({@link classMayProvide}).
 * A template link's injector also sees the directives on its element and ancestors, which the reader does
 * not match by selector, so one such class anywhere leaves every template link's base unknown.
 */
function projectMayProvide(sf: SourceFile): boolean {
  const project = sf.getProject()
  const cached = projectProvidesCache.get(project)
  if (cached !== undefined) return cached
  const found = project.getSourceFiles().some((f) => !f.isDeclarationFile() && !f.isInNodeModules() && f.getClasses().some((c) => (hasAngularDecorator(c, 'Component') || hasAngularDecorator(c, 'Directive')) && classMayProvide(c)))
  projectProvidesCache.set(project, found)
  return found
}

/**
 * Whether `cls` has a derived class anywhere in the project (transitively) that makes the field `name`
 * unreadable: any derived class at all when the field is a constructor parameter property (`super`
 * decides it), or one that redeclares the name as a property or parameter property when it is an
 * `inject` field. A derived class that only inherits an `inject` field leaves it readable.
 */
function derivedOverrides(cls: ClassDeclaration, name: string, viaConstructor: boolean): boolean {
  return derivedClassesOf(cls).some((d) => viaConstructor || d.getProperty(name) || d.getConstructors().some((k) => k.getParameter(name)?.isParameterProperty()))
}

/**
 * Whether `cls` lets its instance out of sight of the write finder: `this` used as anything but the
 * receiver of a property access or of an element access with a string-literal key (passed as an
 * argument, aliased, spread), so code the reader does not follow can write any field through it.
 */
function thisEscapes(cls: ClassDeclaration): boolean {
  return cls.getDescendantsOfKind(SyntaxKind.ThisKeyword).some((t) => {
    const parent = t.getParent()
    if (Node.isPropertyAccessExpression(parent)) return false
    const key = Node.isElementAccessExpression(parent) ? parent.getArgumentExpression() : undefined
    return !(key && Node.isStringLiteral(key))
  })
}

/** Whether `id` is the router's `ActivatedRoute` ({@link isPackageExport}). */
function isRouterActivatedRoute(id: Node): boolean {
  return isPackageExport(id, '@angular/router', 'ActivatedRoute')
}

/**
 * Whether `expr` names the component's own injected route and nothing can have changed it: `this.name`,
 * where `name` is a field of the class that holds `expr`, initialised by `inject(ActivatedRoute)` or
 * declared as a constructor parameter property typed `ActivatedRoute`; no write to it is found by the
 * finder decision G15 uses ({@link memberChanges}, a readable template included); the instance does not escape ({@link thisEscapes});
 * and neither the class, a class derived from it, nor their host directives may provide `ActivatedRoute` ({@link classMayProvide}). A
 * field no derived class can change ({@link derivedOverrides}) stays readable. Anything else, a field holding `this.route.parent`
 * among them, may be another route, so a target relative to it has a base the reader does not know.
 */
function isOwnRoute(expr: Node | undefined): boolean {
  if (!expr || !Node.isPropertyAccessExpression(expr) || expr.getExpression().getKind() !== SyntaxKind.ThisKeyword) return false
  const decl = expr.getSymbol()?.getValueDeclaration()
  if (!decl) return false
  const cls = decl.getFirstAncestorByKind(SyntaxKind.ClassDeclaration)
  if (!cls || cls !== expr.getFirstAncestorByKind(SyntaxKind.ClassDeclaration)) return false
  const type = Node.isParameterDeclaration(decl) ? decl.getTypeNode() : undefined
  const init = Node.isPropertyDeclaration(decl) ? decl.getInitializer() : undefined
  const own = Node.isParameterDeclaration(decl)
    ? decl.isParameterProperty() && Node.isConstructorDeclaration(decl.getParent()) && type !== undefined && Node.isTypeReference(type) && isRouterActivatedRoute(type.getTypeName())
    : init !== undefined && Node.isCallExpression(init) && isPackageExport(init.getExpression(), '@angular/core', 'inject') && init.getArguments().length === 1 && isRouterActivatedRoute(init.getArguments()[0]!)
  if (!own || !(Node.isParameterDeclaration(decl) || Node.isPropertyDeclaration(decl))) return false
  return memberChanges(cls, decl) === 'no' && !templateUnreadable(cls) && !thisEscapes(cls) && !classMayProvide(cls) && !derivedClassesOf(cls).some((d) => classMayProvide(d)) && !derivedOverrides(cls, decl.getName(), Node.isParameterDeclaration(decl))
}

/** The class member that holds `node`, as `Class.member` (`Class.constructor`), or undefined outside a named class. */
export function enclosingMember(node: Node): string | undefined {
  for (let a: Node | undefined = node.getParent(); a; a = a.getParent()) {
    const cls = a.getParent()
    if (!Node.isClassDeclaration(cls) || !cls.getName()) continue
    if (Node.isConstructorDeclaration(a)) return `${cls.getName()}.constructor`
    if (Node.isMethodDeclaration(a) || Node.isPropertyDeclaration(a) || Node.isGetAccessorDeclaration(a) || Node.isSetAccessorDeclaration(a)) return `${cls.getName()}.${a.getName()}`
  }
  return undefined
}

/** Parse `this.router.navigate([...])` and `this.router.navigateByUrl(...)` calls; a conditional call carries the condition `callCondition` names as `why`. */
export function routerCallTargets(sf: SourceFile): RawTarget[] {
  const out: RawTarget[] = []
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression()
    if (!Node.isPropertyAccessExpression(expr) || !isRouterNavigation(call)) continue
    const member = expr.getName()
    const lc = sf.getLineAndColumnAtPos(call.getStart())
    const loc = { line: lc.line, col: lc.column }
    const cond = callCondition(call)
    const why = cond === null ? undefined : [cond]
    if (member === 'navigateByUrl') {
      const arg0 = call.getArguments()[0]
      // A URL that starts with the current address keeps its rest, resolved against the source's own address (G29); where the slice ends is not read, so it is may.
      const rest = currentAddressRest(arg0, expr.getExpression().getText())
      if (rest !== null) out.push({ ti: rest, event: 'navigate', effect: 'router.navigateByUrl', ruleId: 'ng.navigate-by-url', loc, url: true, relative: true, currentPrefix: true, member: enclosingMember(call), conditional: true, why: [...(why ?? []), 'over-approximated target'] })
      else out.push({ ti: classifyTarget(arg0, 0, true), event: 'navigate', effect: 'router.navigateByUrl', ruleId: 'ng.navigate-by-url', loc, url: true, member: enclosingMember(call), conditional: cond !== null, why })
    } else {
      const arg0 = call.getArguments()[0]
      // `navigate(x)` takes a commands array. Written out, every element counts, not only the
      // first: `['/clients', id]` is a prefix, not the literal `/clients`.
      const { extras, touched } = constObjectLiteral(call.getArguments()[1])
      const relativeTo = extras && Node.isObjectLiteralExpression(extras) ? extras.getProperty('relativeTo') : undefined
      const relative = relativeTo !== undefined
      const baseUnknown = extras !== undefined && (touched || !Node.isObjectLiteralExpression(extras) || overridesBase(extras) ||
        (relativeTo !== undefined && !(Node.isPropertyAssignment(relativeTo) && isOwnRoute(relativeTo.getInitializer()))))
      // An interpolation that is one of a few constants gives one reading per constant (G28); when several, each runs only on some executions.
      const tis =
        arg0 && Node.isArrayLiteralExpression(arg0)
          ? choiceReadings(arg0.getElements()).map((parts) => classifyCommandParts(parts, sf, arg0.getElements()))
          : [classifyTarget(arg0)]
      // Readings that come out the same target are one (a spread drops what was substituted in it).
      const distinct = [...new Map(tis.map((ti) => [JSON.stringify(ti), ti])).values()]
      const several = distinct.length > 1
      for (const ti of distinct) out.push({ ti, event: 'navigate', effect: 'router.navigate', ruleId: 'ng.navigate', loc, relative, baseUnknown, member: enclosingMember(call), conditional: cond !== null || several, why: several ? [...(why ?? []), 'under a branch'] : why })
    }
  }
  return out
}

/**
 * Whether an extras literal has a member after `relativeTo` that can override it at run time: a
 * spread, or a computed key after `relativeTo` that is not a constant other than `'relativeTo'`. A computed
 * key before `relativeTo` is overwritten by it.
 */
function overridesBase(extras: ObjectLiteralExpression): boolean {
  const props = extras.getProperties()
  const at = props.findIndex((p) => Node.isPropertyAssignment(p) && p.getName() === 'relativeTo')
  return props.some((p, i) => {
    if (Node.isSpreadAssignment(p)) return true
    const key = Node.isPropertyAssignment(p) ? p.getNameNode() : undefined
    if (!key || !Node.isComputedPropertyName(key) || i < at) return false
    const value = constKeyValue(key.getExpression())
    return value === null || value === 'relativeTo'
  })
}

/**
 * The navigation options a call passes: the expression itself, or, when it names a `const`
 * initialised with an object literal (`const extras: NavigationExtras = { relativeTo: this.route }`),
 * that literal, which the name holds on every execution. `touched` is set when some other reference
 * to that const is not the extras argument of a `navigate` call ({@link onlyReadsAt}): a write, an
 * `Object.assign`, a helper call or an alias may then change `relativeTo`, so the base is unknown.
 */
function constObjectLiteral(expr: Node | undefined): { extras: Node | undefined; touched: boolean } {
  if (!expr || !Node.isIdentifier(expr)) return { extras: expr, touched: false }
  const decl = expr.getSymbol()?.getDeclarations()[0]
  if (!decl || !Node.isVariableDeclaration(decl)) return { extras: expr, touched: false }
  const init = decl.getInitializer()
  const isConst = decl.getVariableStatement()?.getDeclarationKind() === 'const'
  if (!isConst || !init || !Node.isObjectLiteralExpression(init)) return { extras: expr, touched: false }
  const isExtrasArg = (ref: Node) => {
    const call = ref.getParent()
    return Node.isCallExpression(call) && call.getArguments()[1] === ref && /\.navigate$/.test(call.getExpression().getText())
  }
  return { extras: init, touched: !onlyReadsAt(decl, isExtrasArg) }
}

/** Nearest enclosing if/ternary/&& condition as symbolic text, or null. */
function getGuard(node: Node): string | null {
  let cur: Node = node
  for (;;) {
    const parent = cur.getParent()
    if (!parent) return null
    if (Node.isIfStatement(parent)) {
      const cond = parent.getExpression().getText()
      const then = parent.getThenStatement()
      if (then && node.getStart() >= then.getStart() && node.getEnd() <= then.getEnd()) return cond
      const els = parent.getElseStatement()
      if (els && node.getStart() >= els.getStart() && node.getEnd() <= els.getEnd()) return `!(${cond})`
    } else if (Node.isConditionalExpression(parent)) {
      if (within(parent.getWhenTrue(), node)) return parent.getCondition().getText()
      if (within(parent.getWhenFalse(), node)) return `!(${parent.getCondition().getText()})`
    } else if (Node.isBinaryExpression(parent) && parent.getOperatorToken().getText() === '&&') {
      if (within(parent.getRight(), node)) return parent.getLeft().getText()
    }
    cur = parent
  }
}

/** Whether `node` lies within `container`'s source span. */
function within(container: Node, node: Node): boolean {
  return node.getStart() >= container.getStart() && node.getEnd() <= container.getEnd()
}

/** A loop/switch/catch/iteration/early-return context that demotes a nav to may, or null. */
function extraConditionGuard(node: Node): string | null {
  let cur: Node = node
  for (;;) {
    const parent = cur.getParent()
    if (!parent) break
    if (Node.isForStatement(parent) || Node.isForOfStatement(parent) || Node.isForInStatement(parent) || Node.isWhileStatement(parent) || Node.isCaseClause(parent) || Node.isCatchClause(parent)) return 'loop/branch'
    if ((Node.isArrowFunction(cur) || Node.isFunctionExpression(cur)) && Node.isCallExpression(parent)) {
      const callee = parent.getExpression()
      if (Node.isPropertyAccessExpression(callee) && /^(map|forEach|filter|reduce|find|some|every|flatMap)$/.test(callee.getName())) return 'iteration'
    }
    cur = parent
  }
  // a preceding early-return/throw in the same block
  const block = node.getFirstAncestorByKind(SyntaxKind.Block)
  if (block) {
    for (const stmt of block.getStatements()) {
      if (stmt.getEnd() > node.getStart()) break
      if (Node.isIfStatement(stmt) && /return|throw/.test(stmt.getThenStatement()?.getText() ?? '')) return 'early-return'
    }
  }
  return null
}

/** Navigations a component method performs: trace `methodName` to its method in `owner`, or in the first class of the file that has it, collect router.navigate/navigateByUrl with guards and, when conditional, the condition as `why`. */
export function methodNavTargets(sf: SourceFile, methodName: string, owner?: ClassDeclaration): { ti: TargetInfo; event: string; effect: string; ruleId: string; loc: { line: number; col: number }; guard: string | null; conditional: boolean; why?: string[] }[] {
  const out: { ti: TargetInfo; event: string; effect: string; ruleId: string; loc: { line: number; col: number }; guard: string | null; conditional: boolean; why?: string[] }[] = []
  for (const cls of owner ? [owner] : sf.getClasses()) {
    const method = cls.getMethod(methodName)
    if (!method) continue
    for (const call of method.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression()
      if (!Node.isPropertyAccessExpression(expr) || !isRouterNavigation(call)) continue
      const member = expr.getName()
      const lc = sf.getLineAndColumnAtPos(call.getStart())
      const loc = { line: lc.line, col: lc.column }
      const guard = getGuard(call) ?? extraConditionGuard(call)
      const cond = callCondition(call)
      const why = cond === null ? undefined : [cond]
      if (member === 'navigateByUrl') {
        out.push({ ti: classifyTarget(call.getArguments()[0], 0, true), event: 'click', effect: 'router.navigateByUrl', ruleId: 'ng.control.navigate-by-url', loc, guard, conditional: cond !== null, why })
      } else {
        const arg0 = call.getArguments()[0]
        const ti = arg0 && Node.isArrayLiteralExpression(arg0) ? classifyCommandParts(arg0.getElements().map((e) => e.getText()), sf, arg0.getElements()) : classifyTarget(arg0)
        out.push({ ti, event: 'click', effect: 'router.navigate', ruleId: 'ng.control.navigate', loc, guard, conditional: cond !== null, why })
      }
    }
    return out
  }
  return out
}

/**
 * The expression a method returns when its body is that one return statement, read only from the class
 * that reads it ({@link readingClass}: the class around the call, else the template's component)
 * and only when that class declares the method itself. In code the callee must be `this.m` or
 * resolve to a method of that class; a base's method (D8), another class's, a free function and
 * a method a subclass of the reader overrides, or the program replaces at run time ({@link memberReplaced}), give no
 * value, because the call may reach another body.
 */
function methodReturnExpression(sf: SourceFile, name: string, callee?: Node): Node | undefined {
  const reader = readingClass(sf, callee)
  if (!reader) return undefined
  const onThis = callee !== undefined && Node.isPropertyAccessExpression(callee) && callee.getExpression().getKind() === SyntaxKind.ThisKeyword
  if (callee && !onThis && callee.getSymbol()?.getValueDeclaration()?.getParent() !== reader) return undefined
  const m = reader.getMethod(name)
  // A method the program replaces at run time (`this.m = ...`) is called in its place.
  if (!m || derivedClassesOf(reader).some((d) => d.getMethod(name)) || memberReplaced(m)) return undefined
  // Only a body that is the return alone: a return under a condition, or after other statements, may not be the value.
  const body = m.getStatements()
  return body.length === 1 && Node.isReturnStatement(body[0]) ? body[0].getExpression() : undefined
}

/** The value expression of the single `.set(key, value)` inside a container's initializer. */
function mapSetValue(container: Node): Node | undefined {
  const sets = container.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => /\.set$/.test(c.getExpression().getText()))
  if (sets.length !== 1) return undefined
  const args = sets[0]?.getArguments() ?? []
  return args[args.length - 1]
}

/**
 * The leading path segment a builder call fixes, when the builder returns a template literal
 * that opens with one of its parameters and the call passes a constant for it. Returns null
 * whenever any link in that chain is missing, which is most of the time and is the point.
 */
function boundLeadingSegment(call: Node): string | null {
  if (!Node.isCallExpression(call)) return null
  const callee = call.getExpression()
  const name = Node.isPropertyAccessExpression(callee) ? callee.getName() : Node.isIdentifier(callee) ? callee.getText() : null
  if (!name) return null
  const decl = call.getSourceFile().getProject().getSourceFiles()
    .flatMap((f) => f.getClasses())
    .flatMap((c) => {
      const m = c.getMethod(name)
      return m ? [m] : []
    })[0]
  if (!decl) return null
  const returns = decl.getDescendantsOfKind(SyntaxKind.ReturnStatement)
  if (returns.length !== 1) return null
  const body = returns[0]?.getExpression()
  if (!body || !Node.isTemplateExpression(body)) return null
  if (body.getHead().getLiteralText() !== '/') return null
  const first = body.getTemplateSpans()[0]?.getExpression()
  if (!first || !Node.isIdentifier(first)) return null
  const idx = decl.getParameters().findIndex((p) => p.getName() === first.getText())
  if (idx < 0) return null
  return targetString(call.getArguments()[idx])
}

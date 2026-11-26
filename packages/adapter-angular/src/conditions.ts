// Whether a navigation runs on every execution of the code that holds it.
//
// The must modality promises that a must edge corresponds to a navigation that occurs for every input
// on which the enclosing code executes. A guard on the target route is one way a navigation
// can fail to occur; this module reads the others, at the site itself: a template control-flow
// block, a structural directive or an `<ng-template>` around a link, and, around a call, a
// branch, a loop, a catch clause, a function something else has to call, or an await or an
// early exit earlier in the same code. A site found conditional is demoted to may by the caller.
import { ASTWithSource, BindingType, createCssSelectorFromNode, CssSelector, Interpolation, SelectorMatcher, TmplAstTemplate } from '@angular/compiler'
import type { TmplAstContent } from '@angular/compiler'
import { Node, SyntaxKind, VariableDeclarationKind } from 'ts-morph'
import type { ArrayLiteralExpression, CallExpression, ClassDeclaration, ClassExpression, NewExpression, FunctionDeclaration, MethodDeclaration, ObjectLiteralExpression, Project, PropertyDeclaration, SourceFile, VariableDeclaration } from 'ts-morph'
import { parsedTemplate, type TemplateElement } from './template-parser'
import { inlineTemplate } from './templates'
import { angularDecorator, declarationsOf, hasAngularDecorator, isPackageExport, isRouterNavigation, memberReplaced, metadataObject, metadataReadings, literalProp, onlyReadsAt, plainObject, propNamed, writtenStructurally } from './resolve'

// Library containers that render their content only once the user opens or selects them.
const LAZY_CONTAINERS = new Set(['mat-menu', 'mat-tab'])
const LIFECYCLE = new Set(['ngOnInit', 'ngOnChanges', 'ngDoCheck', 'ngAfterContentInit', 'ngAfterContentChecked', 'ngAfterViewInit', 'ngAfterViewChecked', 'ngOnDestroy'])
// The parser keeps these elements' contents as text, so a tag written inside does not render.
const RAW_TEXT = new Set(['textarea', 'title', 'script'])
// A disabled form control cannot receive a user click (G22).
const DISABLEABLE = new Set(['button', 'input', 'select', 'textarea', 'option', 'optgroup', 'fieldset'])

/** Why the element itself might not render or receive a click whenever its view does. */
function elementCondition(node: TemplateElement, name: string): string | null {
  if (name === 'ng-template') return 'ng-template'
  if (node instanceof TmplAstTemplate) return 'structural directive'
  if (LAZY_CONTAINERS.has(name)) return 'lazy container'
  if (node.inputs.some((input) => input.type === BindingType.Property && ['ngIf', 'ngForOf'].includes(input.name))) return 'structural directive'
  if (DISABLEABLE.has(name) && (
    node.attributes.some((attr) => attr.name.toLowerCase() === 'disabled') ||
    node.inputs.some((input) => input.name.toLowerCase() === 'disabled' && (input.type === BindingType.Property || input.type === BindingType.TwoWay || input.type === BindingType.Attribute))
  )) return 'disabled element'
  return null
}

/**
 * The condition at a source position, including control flow, embedded views, disabled controls
 * and descendants projected into a possible component with no unconditional default slot.
 */
export function templateCondition(text: string, offset: number, project?: Project, owner?: ClassDeclaration, recipients?: ClosedRecipient[]): string | null {
  const parsed = parsedTemplate(text)
  if (parsed.unread) return 'unreadable template'
  const regions = parsed.regions.filter((r) => r.start <= offset && offset < r.end)
  if (regions.some((r) => r.condition === 'unreadable template')) return 'unreadable template'
  if (regions.length > 0) return regions[0]!.condition
  const closed = recipients ? recipientMatcher(recipients, owner) : project ? closedMatcherFor(project, owner) : undefined
  for (const node of parsed.elements) {
    if (node.sourceSpan.start.offset > offset) break
    if (parsed.elementEnds.get(node)! <= offset) continue
    const name = ((node instanceof TmplAstTemplate ? node.tagName : node.name) ?? '').toLowerCase()
    const condition = elementCondition(node, name)
    if (condition) return condition
    if (offset < node.startSourceSpan.end.offset) continue
    if (RAW_TEXT.has(name)) return 'raw text'
    if (closed && isClosedHost(closed, node)) return 'projected into no slot'
  }
  return null
}

/** The older projection reading folded element and attribute names to lowercase. */
function foldSelector(selector: CssSelector): CssSelector {
  if (selector.element) selector.element = selector.element.toLowerCase()
  for (let i = 0; i < selector.attrs.length; i += 2) selector.attrs[i] = selector.attrs[i]!.toLowerCase()
  for (const excluded of selector.notSelectors) foldSelector(excluded)
  return selector
}

/** Whether any component without a default slot can receive this element's children. */
function isClosedHost(closed: SelectorMatcher, node: TemplateElement): boolean {
  const selector = foldSelector(createCssSelectorFromNode(node))
  if (closed.match(selector, null)) return true
  const value = node.inputs.find((input) => input.name === 'class' && input.type === BindingType.Property)?.value
  if (!(value instanceof ASTWithSource) || !(value.ast instanceof Interpolation)) return false
  // Static classes in an interpolated attribute previously prevented a projection proof.
  for (const part of value.ast.strings) for (const name of part.split(/\s+/)) if (name) selector.addClassName(name)
  return closed.match(selector, null)
}

/** A scope answer: shown (`yes`), shown not (`no`), or not decidable by the reader (`maybe`). */
export type Scope = 'yes' | 'maybe' | 'no'

/** `yes` when every answer is `yes`, `no` when every one is `no`, else `maybe`. */
function every(answers: Scope[]): Scope {
  return answers.every((a) => a === 'yes') ? 'yes' : answers.every((a) => a === 'no') ? 'no' : 'maybe'
}

/**
 * Whether the component or directive `comp` is in the compilation scope of the template of `owner`,
 * where Angular may match it (a rendering condition): `yes` when shown, `no` when shown otherwise, `maybe` when
 * the reader cannot tell. A standalone `owner` takes what its `imports` names, by binding, directly
 * or through an NgModule's exports; a module-declared one what its NgModule declares or imports.
 * Every metadata reading counts ({@link metadataReadings}).
 */
export function templateScope(owner: ClassDeclaration, comp: ClassDeclaration): Scope {
  const byOwner = scopeCache.get(owner) ?? new Map<ClassDeclaration, Scope>()
  scopeCache.set(owner, byOwner)
  const known = byOwner.get(comp)
  if (known !== undefined) return known
  const found = readScope(owner, comp)
  byOwner.set(comp, found)
  return found
}

const scopeCache = new WeakMap<ClassDeclaration, Map<ClassDeclaration, Scope>>()

/** The uncached step of {@link templateScope}. */
function readScope(owner: ClassDeclaration, comp: ClassDeclaration): Scope {
  if (owner === comp) return 'yes'
  const arg = metadataObject(angularDecorator(owner, 'Component')?.getArguments()[0])
  if (!arg) return 'maybe'
  const standalone = every(metadataReadings(arg, 'standalone').map((f) => standaloneFlag(f, owner.getSourceFile())))
  const imports = every(metadataReadings(arg, 'imports').map((l) => listHolds(l, comp)))
  if (standalone === 'yes') return imports
  const declared = moduleScope(owner, comp)
  return standalone === 'no' ? declared : imports === 'yes' && declared === 'yes' ? 'yes' : 'maybe'
}

/**
 * Whether the router's link directive is in the compilation scope of the template of `owner`, read
 * as {@link templateScope} reads a component: a standalone `owner` takes what its `imports` name, a
 * declared one what its NgModule imports, an NgModule giving what it exports. `maybe` when the
 * scope cannot be read, which holds a link at may, never drops it.
 */
export function linkDirectiveScope(owner: ClassDeclaration): Scope {
  const arg = metadataObject(angularDecorator(owner, 'Component')?.getArguments()[0])
  if (!arg) return 'maybe'
  const standalone = every(metadataReadings(arg, 'standalone').map((f) => standaloneFlag(f, owner.getSourceFile())))
  const imports = every(metadataReadings(arg, 'imports').map((l) => provision(l).link))
  if (standalone === 'yes') return imports
  const declared = moduleLinkScope(owner)
  if (standalone === 'no') return declared
  // A component whose standalone flag is unknown is standalone when its `imports` hold the directive and declared when its module does; Angular rejects `imports` on a declared one.
  return imports === 'yes' || declared === 'yes' ? 'yes' : imports === 'no' && declared === 'no' ? 'no' : 'maybe'
}

/** Whether the router's link directive is in the scope of every NgModule declaring `owner`, through the lists those modules import; `maybe` where no module is found for it or one may declare it unseen. */
function moduleLinkScope(owner: ClassDeclaration): Scope {
  const index = moduleIndex(owner.getProject())
  const mods = index.declares.get(owner) ?? []
  if (index.open || index.unsure.has(owner) || mods.length === 0) return 'maybe'
  return every(mods.map((m) => every(metadataReadings(m, 'imports').map((l) => provision(l).link))))
}

/** Whether `comp` may be in the compilation scope of `owner`'s template ({@link templateScope} is not `no`). */
export function inTemplateScope(owner: ClassDeclaration, comp: ClassDeclaration): boolean {
  return templateScope(owner, comp) !== 'no'
}

/**
 * Whether a reading `flag` of the `standalone` metadata makes the template standalone: `true` does,
 * `false` does not, another value is not decidable, and an absent flag takes the default of the
 * Angular the project installs, standalone from Angular 19 on and not decidable when unknown.
 */
function standaloneFlag(flag: Node | 'unknown' | undefined, sf: SourceFile): Scope {
  if (flag === undefined) {
    const major = angularMajor(sf)
    return major === undefined ? 'maybe' : major >= 19 ? 'yes' : 'no'
  }
  if (flag === 'unknown') return 'maybe'
  return flag.getKind() === SyntaxKind.TrueKeyword ? 'yes' : flag.getKind() === SyntaxKind.FalseKeyword ? 'no' : 'maybe'
}

const majorCache = new WeakMap<Project, Map<string, number | undefined>>()

/**
 * The lowest major version of `@angular/core` that any `package.json` from `sf`'s directory up
 * installs (its `dependencies` or `devDependencies`; a peer range only states what a library
 * accepts), or `undefined` when none does or one names a version the reader does not show
 * ({@link shownMajor}).
 */
function angularMajor(sf: SourceFile): number | undefined {
  const project = sf.getProject()
  const cache = majorCache.get(project) ?? new Map<string, number | undefined>()
  majorCache.set(project, cache)
  const start: string = sf.getDirectoryPath()
  if (cache.has(start)) return cache.get(start)
  let lowest: number | undefined
  let bounded = true
  for (let dir = start; ;) {
    const spec = installedAngular(project, `${dir === '/' ? '' : dir}/package.json`)
    if (spec !== undefined) {
      const major = shownMajor(spec)
      if (major === undefined) bounded = false
      else lowest = Math.min(lowest ?? major, major)
    }
    const up = dir.replace(/\/[^/]*$/, '') || '/'
    if (up === dir) break
    dir = up
  }
  const found = bounded ? lowest : undefined
  cache.set(start, found)
  return found
}

/** The version of `@angular/core` the `package.json` at `path` installs, from `dependencies` or `devDependencies`, `'overridden'` when another field, or the other of those two with another spec, may install another one, or `undefined` when it names none or cannot be read. */
function installedAngular(project: Project, path: string): string | undefined {
  const fs = project.getFileSystem()
  try {
    if (!fs.fileExistsSync(path)) return undefined
    const pkg = JSON.parse(fs.readFileSync(path)) as Record<string, Record<string, unknown> | undefined>
    // Another field of the manifest may install another version (npm lets optionalDependencies override dependencies), so the version is not shown.
    const pnpm = pkg.pnpm as { overrides?: Record<string, unknown> } | undefined
    if ([pkg.optionalDependencies, pkg.overrides, pkg.resolutions, pnpm?.overrides].some((o) => o !== undefined && o !== null && '@angular/core' in o)) return 'overridden'
    const prod = pkg.dependencies?.['@angular/core']
    const dev = pkg.devDependencies?.['@angular/core']
    // npm lets a devDependencies edge take over from a dependencies edge of the same name, so two different specs name no one version.
    if (prod !== undefined && dev !== undefined && String(prod) !== String(dev)) return 'overridden'
    const version = prod ?? dev
    return version === undefined ? undefined : String(version)
  } catch {
    return undefined
  }
}

/**
 * The major version of the version specifier `spec` when it is shown: an exact, `^` or `~` version
 * `x.y.z`, which admits nothing below its own major. `undefined` for anything else (a range, a
 * prerelease, a tag, an alias, a path or a URL), which the reader does not bound (G20).
 */
function shownMajor(spec: string): number | undefined {
  const m = /^[\^~]?(\d+)\.\d+\.\d+$/.exec(spec.trim())
  return m ? Number(m[1]) : undefined
}

/** What a list value makes available: each class with how surely ({@link Scope}), `rest` for any other class, `maybe` when something in the list is left unread, and `link` for the router's link directive (`RouterLink`, `RouterModule`), which a package declares and the project may not hold. */
interface Provision { held: Map<ClassDeclaration, Scope>; rest: Scope; link: Scope }

const NOTHING: Provision = { held: new Map(), rest: 'no', link: 'no' }
const UNREAD: Provision = { held: new Map(), rest: 'maybe', link: 'maybe' }
const provisionCache = new WeakMap<Node, Provision>()
const moduleProvisionCache = new WeakMap<ClassDeclaration, Provision>()

/** `a` widened by `b`: a class `yes` in either stays `yes`, else `maybe` in either stays `maybe`, and the link directive is `yes` when either holds it. */
function merge(a: Provision, b: Provision): void {
  for (const [c, s] of b.held) if (a.held.get(c) !== 'yes') a.held.set(c, s === 'yes' ? 'yes' : 'maybe')
  if (b.rest === 'maybe') a.rest = 'maybe'
  if (b.link === 'yes') a.link = 'yes'
}

/** The provisions of several readings combined, a class and the link directive held only as surely as every reading holds them ({@link every}). */
function everyReading(readings: Provision[]): Provision {
  const out: Provision = { held: new Map(), rest: every(readings.map((r) => r.rest)), link: every(readings.map((r) => r.link)) }
  for (const c of new Set(readings.flatMap((r) => [...r.held.keys()]))) out.held.set(c, every(readings.map((r) => r.held.get(c) ?? r.rest)))
  return out
}

/**
 * What the `imports`, `exports` or `declarations` value `list` makes available: the classes a shown
 * list ({@link readableList}) names by identifier, spreads and `const` arrays flattened, an NgModule
 * giving what its `exports` give, also when it is imported with providers ({@link moduleWithProviders}). A list that is not shown, an element that is not an identifier
 * naming one class (a `forwardRef`, a nested literal, a call) and a list that holds itself leave
 * the rest `maybe`, never `no` (G20). The router's link directive is tracked apart ({@link bringsLinkDirective}),
 * and a library NgModule read only from its declaration file leaves it `maybe`: its exports are not read.
 * Computed once per list, whatever the order of the questions.
 */
function provision(list: Node | 'unknown' | undefined): Provision {
  if (list === undefined) return NOTHING
  const arr = list === 'unknown' ? undefined : readableList(list)
  if (!arr) return UNREAD
  const known = provisionCache.get(arr)
  if (known) return known
  provisionCache.set(arr, UNREAD)
  const out: Provision = { held: new Map(), rest: 'no', link: 'no' }
  let libraryModule = false
  for (const e of arr.getElements()) {
    const inner = Node.isSpreadElement(e) ? e.getExpression() : e
    // The router's own exports hold no project component, so a package that is not read (no `node_modules`) leaves the rest of the list as sure as one that is.
    if (bringsLinkDirective(inner)) { out.link = 'yes'; continue }
    const decls = Node.isIdentifier(inner) ? declarationsOf(inner) : []
    const only = decls.length === 1 ? decls[0]! : undefined
    const mod = moduleWithProviders(inner)
    if (mod) {
      out.held.set(mod, 'yes')
      merge(out, moduleProvision(mod))
    } else if (only && Node.isClassDeclaration(only) && !Node.isSpreadElement(e)) {
      out.held.set(only, 'yes')
      if (angularDecorator(only, 'NgModule')) merge(out, moduleProvision(only))
      // A compiled library class that is not shown to be a component, directive or pipe may be an NgModule that exports the router's.
      else if (only.getSourceFile().isDeclarationFile() && !['ɵcmp', 'ɵdir', 'ɵpipe'].some((k) => only.getStaticMember(k) !== undefined)) libraryModule = true
    } else if (only && Node.isVariableDeclaration(only)) merge(out, provision(inner))
    else out.rest = 'maybe'
  }
  if (out.link !== 'yes') out.link = libraryModule ? 'maybe' : out.rest
  provisionCache.set(arr, out)
  return out
}

/** The router exports whose presence in a compilation scope makes `routerLink` a directive. */
const LINK_EXPORTS = ['RouterLink', 'RouterLinkWithHref', 'RouterModule', 'ROUTER_DIRECTIVES']

/** Whether the list element `n` brings in the router's link directive: one of {@link LINK_EXPORTS} by its binding, `RouterModule.forRoot(...)` and `forChild(...)`, or a `const` bound to one of these. */
function bringsLinkDirective(n: Node, depth = 0): boolean {
  const call = Node.isCallExpression(n) ? n.getExpression() : undefined
  if (call && Node.isPropertyAccessExpression(call)) return isPackageExport(call.getExpression(), '@angular/router', 'RouterModule')
  if (LINK_EXPORTS.some((name) => isPackageExport(n, '@angular/router', name))) return true
  const decls = Node.isIdentifier(n) ? declarationsOf(n) : []
  const decl = decls.length === 1 ? decls[0] : undefined
  const init = decl && Node.isVariableDeclaration(decl) && decl.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const ? decl.getInitializer() : undefined
  return init !== undefined && depth < 4 && bringsLinkDirective(init, depth + 1)
}

/**
 * The NgModule the list element `n` imports with providers: `X.forRoot(...)` or `X.forChild(...)`
 * where `X` is an NgModule of the application whose static method of that name hands back
 * `{ ngModule: X }` and names no other module. Angular then imports `X` as if it were listed.
 */
function moduleWithProviders(n: Node): ClassDeclaration | undefined {
  const callee = Node.isCallExpression(n) ? n.getExpression() : undefined
  if (!callee || !Node.isPropertyAccessExpression(callee) || !['forRoot', 'forChild'].includes(callee.getName())) return undefined
  const decls = declarationsOf(callee.getExpression())
  const cls = decls.length === 1 ? decls[0] : undefined
  if (!cls || !Node.isClassDeclaration(cls) || !angularDecorator(cls, 'NgModule')) return undefined
  const named = cls.getStaticMethod(callee.getName())?.getDescendantsOfKind(SyntaxKind.PropertyAssignment).filter((p) => p.getName() === 'ngModule') ?? []
  return named.length > 0 && named.every((p) => declarationsOf(p.getInitializer()).every((d) => d === cls) && declarationsOf(p.getInitializer()).length === 1) ? cls : undefined
}

/**
 * The array literal the list value `list` is, when the reader shows it (listed form 3, G20): an
 * array literal written in place, or a `const` naming one whose every reference only reads it
 * ({@link listRefIsRead}), either under `as const`, which changes no element. `undefined` for anything else: a `let`, a list in an object property, a
 * call, a conditional, or a `const` the program mutates or passes on.
 */
export function readableList(list: Node): ArrayLiteralExpression | undefined {
  if (Node.isAsExpression(list) && list.getTypeNode()?.getText() === 'const') return readableList(list.getExpression())
  if (Node.isArrayLiteralExpression(list)) return list
  if (!Node.isIdentifier(list)) return undefined
  const decls = declarationsOf(list)
  const decl = decls.length === 1 ? decls[0] : undefined
  if (!decl || !Node.isVariableDeclaration(decl) || decl.getVariableStatement()?.getDeclarationKind() !== VariableDeclarationKind.Const) return undefined
  const init = decl.getInitializer()
  const arr = init && Node.isAsExpression(init) && init.getTypeNode()?.getText() === 'const' ? init.getExpression() : init
  return arr && Node.isArrayLiteralExpression(arr) && onlyReadsAt(decl, listRefIsRead) ? arr : undefined
}

/** A file that is a test or a story, and no part of the application. */
const TEST_FILE = /\.(spec|test|stories|cy)\.[tj]s$/

/** Whether the property assignment `prop` is a member of decorator metadata, `@Decorator({ ... })`. */
function inDecoratorMetadata(prop: Node | undefined): boolean {
  const obj = prop && Node.isPropertyAssignment(prop) ? prop.getParent() : undefined
  const call = obj && Node.isObjectLiteralExpression(obj) ? obj.getParent() : undefined
  return call !== undefined && Node.isCallExpression(call) && Node.isDecorator(call.getParent())
}

/** Whether the reference `ref` to a list reads it and nothing more: spread into an array literal, a decorator metadata value or an element of one, imported or exported; a test or story is not the application. */
function listRefIsRead(ref: Node): boolean {
  if (TEST_FILE.test(ref.getSourceFile().getFilePath())) return true
  const parent = ref.getParent()
  if (Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent) || Node.isImportClause(parent)) return true
  if (Node.isSpreadElement(parent)) return Node.isArrayLiteralExpression(parent.getParent())
  if (Node.isPropertyAssignment(parent)) return parent.getInitializer() === ref && inDecoratorMetadata(parent)
  return Node.isArrayLiteralExpression(parent) && inDecoratorMetadata(parent.getParent())
}

/** What the NgModule `d` exports, in every reading of its metadata ({@link provision}); computed once per module. */
function moduleProvision(d: ClassDeclaration): Provision {
  const known = moduleProvisionCache.get(d)
  if (known) return known
  moduleProvisionCache.set(d, UNREAD)
  const dec = angularDecorator(d, 'NgModule')
  const mod = dec ? metadataObject(dec.getArguments()[0]) : undefined
  const found = !dec ? NOTHING : !mod ? (dec.getArguments().length > 0 ? UNREAD : NOTHING) : everyReading(metadataReadings(mod, 'exports').map((l) => provision(l)))
  moduleProvisionCache.set(d, found)
  return found
}

/** Whether the list value `list` makes `comp` available ({@link provision}). */
function listHolds(list: Node | 'unknown' | undefined, comp: ClassDeclaration): Scope {
  const p = provision(list)
  return p.held.get(comp) ?? p.rest
}

/** The NgModules of a project by the classes their `declarations` surely list, and whether one may declare a class the reader cannot name. */
interface ModuleIndex { declares: Map<ClassDeclaration, ObjectLiteralExpression[]>; unsure: Set<ClassDeclaration>; open: boolean }

const moduleIndexCache = new WeakMap<Project, ModuleIndex>()

/** The {@link ModuleIndex} of `project`, built once: a class is surely declared by an NgModule when every reading of its `declarations` lists it. An `@NgModule()` without metadata declares nothing. */
function moduleIndex(project: Project): ModuleIndex {
  const known = moduleIndexCache.get(project)
  if (known) return known
  const index: ModuleIndex = { declares: new Map(), unsure: new Set(), open: false }
  for (const f of project.getSourceFiles()) {
    if (f.isDeclarationFile() || f.isInNodeModules()) continue
    for (const c of f.getClasses()) {
      const dec = angularDecorator(c, 'NgModule')
      if (dec === undefined || dec.getArguments().length === 0) continue
      const mod = metadataObject(dec.getArguments()[0])
      if (!mod) { index.open = true; continue }
      const declared = everyReading(metadataReadings(mod, 'declarations').map((l) => provision(l)))
      if (declared.rest === 'maybe') index.open = true
      for (const [cls, s] of declared.held) {
        if (s === 'yes') index.declares.set(cls, [...(index.declares.get(cls) ?? []), mod])
        else index.unsure.add(cls)
      }
    }
  }
  moduleIndexCache.set(project, index)
  return index
}

/** Whether `comp` is in the scope of every NgModule declaring `owner`: `yes` when each declares it or imports something exporting it, in every reading; `maybe` when none is found, one may declare `owner` unseen, or one cannot be shown to. */
function moduleScope(owner: ClassDeclaration, comp: ClassDeclaration): 'yes' | 'maybe' {
  const index = moduleIndex(owner.getProject())
  const mods = index.declares.get(owner) ?? []
  if (index.open || index.unsure.has(owner) || mods.length === 0) return 'maybe'
  return mods.every((m) => ['declarations', 'imports'].some((k) => every(metadataReadings(m, k).map((l) => listHolds(l, comp))) === 'yes')) ? 'yes' : 'maybe'
}

interface ClosedRecipient { cls: ClassDeclaration; parts: CssSelector[] }

const closedCache = new WeakMap<Project, ClosedRecipient[]>()
const closedMatcherCache = new WeakMap<Project, Map<ClassDeclaration | undefined, SelectorMatcher>>()

/** The selectors of recipients the owner's compilation scope may contain. */
function recipientMatcher(recipients: ClosedRecipient[], owner: ClassDeclaration | undefined): SelectorMatcher {
  const matcher = new SelectorMatcher()
  for (const { cls, parts } of recipients) {
    if (!owner || inTemplateScope(owner, cls)) matcher.addSelectables(parts)
  }
  return matcher
}

/** The cached projection matcher for one owner, after classifying the project's recipients. */
function closedMatcherFor(project: Project, owner: ClassDeclaration | undefined): SelectorMatcher {
  const byOwner = closedMatcherCache.get(project) ?? new Map<ClassDeclaration | undefined, SelectorMatcher>()
  closedMatcherCache.set(project, byOwner)
  const known = byOwner.get(owner)
  if (known) return known
  const matcher = recipientMatcher(closedRecipients(project), owner)
  byOwner.set(owner, matcher)
  return matcher
}

/** A component with an unread selector could be selected at any site. */
function recipientSelectors(text: string | null, dynamic: boolean): CssSelector[] {
  if (!dynamic) {
    try {
      return CssSelector.parse(text || 'ng-component').map(foldSelector)
    } catch {
      return anyElementSelector()
    }
  }
  return anyElementSelector()
}

/** Match every element when the component selector is unread. */
function anyElementSelector(): CssSelector[] {
  const selector = new CssSelector()
  selector.setElement('*')
  return [selector]
}

/** An unconditional wildcard retains the prior proof only with a literal default selector. */
function isDefaultSlot(slot: TmplAstContent): boolean {
  if (slot.selector !== '*') return false
  return slot.attributes.every((attr) => {
    const name = attr.name
    if (!attr.valueSpan || !/(?:^|[^\w])select$/.test(name)) return true
    return /^[^=]+=\s*(?:"\*"|'\*')$/.test(attr.sourceSpan.toString())
  })
}

/**
 * Components that may leave projected content unattached. Angular can create projected nodes
 * without attaching them, so a control in that content may be unreachable. Showing that content
 * renders requires an unconditional default slot (no `select`, or `select="*"`) and no conditional
 * slot that could take the content first. A selecting slot alone only covers matching content.
 * Unreadable metadata or templates leave projection uncertain (G20).
 */
function closedRecipients(project: Project): ClosedRecipient[] {
  const known = closedCache.get(project)
  if (known) return known
  const closed: ClosedRecipient[] = []
  const open: (ClosedRecipient & { text: string; slots: TmplAstContent[] })[] = []
  for (const sf of project.getSourceFiles()) {
    // Test and story files can declare stand-ins the application does not render.
    if (sf.isDeclarationFile() || /\.(spec|test|stories|cy)\.[tj]s$/.test(sf.getFilePath())) continue
    for (const cls of sf.getClasses()) {
      const decoratorArg = angularDecorator(cls, 'Component')?.getArguments()[0]
      if (!decoratorArg) continue
      const arg = metadataObject(decoratorArg)
      if (!arg || !plainObject(arg)) { closed.push({ cls, parts: recipientSelectors(null, true) }); continue }
      const selector = literalProp(arg, 'selector')
      // An unread selector could match any element. Angular defaults an absent or empty one to ng-component.
      const parts = recipientSelectors(selector, selector === null && !!propNamed(arg, 'selector'))
      const tpl = inlineTemplate(sf, cls)
      const parsed = tpl ? parsedTemplate(tpl.text) : undefined
      if (!tpl || !parsed || parsed.unread) { closed.push({ cls, parts }); continue }
      open.push({ cls, parts, text: tpl.text, slots: parsed.slots })
    }
  }
  // Closing a host can leave its enclosing component's slot unattached, so iterate until stable.
  for (let grew = true; grew; ) {
    grew = false
    for (const c of [...open]) {
      const held = c.slots.some((s) => templateCondition(c.text, s.startSourceSpan.start.offset + 1, undefined, c.cls, closed) !== null)
      if (!held && c.slots.some(isDefaultSlot)) continue
      // Either component sharing a selector may render, so one without a definite slot is enough.
      closed.push({ cls: c.cls, parts: c.parts })
      open.splice(open.indexOf(c), 1)
      grew = true
    }
  }
  closedCache.set(project, closed)
  return closed
}

/**
 * Whether a template event binding is a single call and nothing else, `go()` or `this.go(x);`,
 * so the method runs whenever the event fires. A binding that guards the call, chains it or
 * branches around it runs it only on some events.
 */
export function isBareCall(binding: string): boolean {
  const m = /^\s*(?:this\.)?[A-Za-z_$][\w$]*\s*\(/.exec(binding)
  if (!m) return false
  let depth = 0
  let quote: string | null = null
  for (let i = m[0].length - 1; i < binding.length; i += 1) {
    const ch = binding[i]!
    if (quote) { if (ch === quote && binding[i - 1] !== '\\') quote = null; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '(') depth += 1
    else if (ch === ')' && --depth === 0) return /^\s*;?\s*$/.test(binding.slice(i + 1))
  }
  return false
}

/** Whether a class carries the decorator of a component or a directive, the code the framework runs on its own. */
function isComponentClass(cls: ClassDeclaration): boolean {
  return hasAngularDecorator(cls, 'Component') || hasAngularDecorator(cls, 'Directive')
}

/**
 * Whether a file declares more than one component or directive. Each has its own template, host
 * listeners and members, and the graph keys it apart; a function declared at the top of the file
 * or a static member belongs to no one of them, though, and runs when whichever component calls
 * it, so a path that reads the callers of one (a helper, a static member) would give another
 * component's screen a must edge it does not have, and keeps its old reason there.
 */
function declaresSeveralComponents(sf: SourceFile): boolean {
  return sf.getClasses().filter(isComponentClass).length > 1
}

/**
 * The event bindings that call into a component, each as the expression it runs and whether it is
 * held under a template condition (a thunk, since only a bare call needs the scan): the bindings
 * of its template, written with either quote, and the `'(event)': 'call()'` entries of the `host`
 * object its decorator carries, which the framework registers on the host element whatever the
 * template holds. A binding is read only from the attributes of an open tag, never from the text
 * of a node or the value of another attribute.
 */
export function eventBindings(cls: ClassDeclaration): { expr: string; conditional: () => boolean }[] {
  const out: { expr: string; conditional: () => boolean }[] = []
  const tpl = inlineTemplate(cls.getSourceFile(), cls)
  if (tpl) {
    const parsed = parsedTemplate(tpl.text)
    for (const node of parsed.elements) {
      if (node instanceof TmplAstTemplate && node.templateAttrs.length > 0) continue
      for (const event of node.outputs) {
        const source = event.sourceSpan.toString()
        if (!/^(?:\([\w.:-]+\)|on-[\w.:-]+)\s*=\s*["']/.test(source)) continue
        const span = event.handlerSpan
        const expr = tpl.text.slice(span.fullStart.offset, span.end.offset)
        out.push({ expr, conditional: () => templateCondition(tpl.text, event.sourceSpan.start.offset, cls.getProject(), cls) !== null })
      }
    }
  }
  const arg = cls.getDecorators().find((d) => ['Component', 'Directive'].some((n) => isPackageExport(d.getCallExpression()?.getExpression() ?? d.getNameNode(), '@angular/core', n)))?.getArguments()[0]
  const host = arg && Node.isObjectLiteralExpression(arg) ? arg.getProperty('host') : undefined
  const hostObj = host && Node.isPropertyAssignment(host) ? host.getInitializer() : undefined
  if (hostObj && Node.isObjectLiteralExpression(hostObj)) {
    for (const p of hostObj.getProperties()) {
      if (!Node.isPropertyAssignment(p)) continue
      const key = p.getNameNode()
      const value = p.getInitializer()
      if (!Node.isStringLiteral(key) || !/^\(.+\)$/.test(key.getLiteralText())) continue
      if (value && (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value))) out.push({ expr: value.getLiteralText(), conditional: () => false })
    }
  }
  return out
}

/**
 * The members of a component or directive that run whenever the event that triggers them fires,
 * and none of a class that is no Angular component or directive, whose constructor, fields and hook-named members the
 * framework never calls: a lifecycle
 * hook, the constructor, a member @HostListener registers, and a member the component's
 * template or host metadata binds to an event as a bare call outside any template condition. Any
 * other member, one another decorator wraps among them, runs only when one of these calls it.
 */
function handlersOf(cls: ClassDeclaration): Set<string> {
  if (!isComponentClass(cls)) return new Set()
  const out = new Set<string>(LIFECYCLE)
  for (const m of cls.getMembers()) {
    if ((Node.isMethodDeclaration(m) || Node.isPropertyDeclaration(m)) && m.getDecorators().some((d) => isPackageExport(d.getCallExpression()?.getExpression() ?? d.getNameNode(), '@angular/core', 'HostListener'))) out.add(m.getName())
  }
  for (const b of eventBindings(cls)) {
    if (!isBareCall(b.expr) || b.conditional()) continue
    const name = /^\s*(?:this\.)?([A-Za-z_$][\w$]*)/.exec(b.expr)?.[1]
    if (name) out.add(name)
  }
  return out
}

/**
 * How the component's bindings bind a member to an event when `handlersOf` does not count it a
 * handler: 'conditional' when a bare call to it sits under a template condition, 'unread' when
 * a binding calls it inside a longer expression (`flag && go()`, `a(); go()`), null when no
 * binding names it. A conditional binding wins, since it is the application's own condition.
 */
function bindingOf(cls: ClassDeclaration, name: string): 'conditional' | 'unread' | null {
  const calls = new RegExp(`(?<![\\w$.])(?:this\\.)?${name.replace(/\$/g, '\\$')}\\s*\\(`)
  let found: 'conditional' | 'unread' | null = null
  for (const b of eventBindings(cls)) {
    if (!calls.test(b.expr)) continue
    if (isBareCall(b.expr) && b.conditional()) return 'conditional'
    if (!isBareCall(b.expr)) found = 'unread'
  }
  return found
}

/**
 * The condition a member of a class runs under: null when it is a handler, or when some caller
 * in the same class calls it unconditionally from a handler; otherwise the reason it may not
 * run, which names the cause. 'handler bound under a template condition' is the application's
 * own condition; 'all callers conditional' is its control flow (a cycle of calls counts, since
 * no caller in it is unconditional); 'handler not read' and 'callers not followed' are limits of
 * the reader, which does not parse a binding that is more than a bare call and does not follow a
 * call from another class. A member code replaces at run time may not run its declared body
 * (G20), and ngOnDestroy runs only as another navigation leaves the screen or the application
 * ends (G23); Angular calls the other hooks from the prototype, which an instance write does not
 * change. `seen` stops a cycle of calls between members; `done` says the
 * navigation this member holds finishes before a caller that awaits the member goes on.
 */
function memberCondition(cls: ClassDeclaration, name: string, seen: Set<string>, done: boolean): string | null {
  const member = cls.getInstanceMember(name)
  if (!LIFECYCLE.has(name) && (Node.isMethodDeclaration(member) || Node.isPropertyDeclaration(member)) && memberReplaced(member)) return 'member replaced at run time'
  // Angular calls ngOnDestroy while another navigation leaves the screen, after the router has moved to that navigation's target, or at teardown, when the router is disposed (G23).
  if (name === 'ngOnDestroy') return 'on destroy'
  if (handlersOf(cls).has(name)) return null
  if (seen.has(name)) return 'all callers conditional'
  seen.add(name)
  const callers = cls.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => {
    const e = c.getExpression()
    return Node.isPropertyAccessExpression(e) && e.getName() === name && e.getExpression().getKind() === SyntaxKind.ThisKeyword
  })
  for (const c of callers) {
    if (callCondition(c, seen, done) === null) return null
  }
  const bound = bindingOf(cls, name)
  if (bound === 'conditional') return 'handler bound under a template condition'
  if (bound === 'unread') return 'handler not read'
  return callers.length > 0 ? 'all callers conditional' : 'callers not followed'
}

/**
 * The condition a module-level function, or a static member, runs under: null when some call to
 * it in `callers` is itself unconditional (see `callCondition`), so the function runs whenever
 * that call does; otherwise `otherwise`, which names what the reader did not establish. A name
 * already being followed is a cycle of calls, and no caller in a cycle is unconditional. `done`
 * is as for `memberCondition`.
 */
function callersCondition(callers: (CallExpression | NewExpression)[], key: string, seen: Set<string>, otherwise: string, done: boolean): string | null {
  if (seen.has(key)) return otherwise
  seen.add(key)
  for (const c of callers) {
    if (callCondition(c, seen, done) === null && inFrameworkCode(c)) return null
  }
  return otherwise
}

/**
 * Whether a call that `callCondition` found unconditional sits in code the framework runs: a
 * member or constructor of a component or directive, or a function or static member whose own
 * callers `callCondition` has already followed to one. A call at module top level, or in a member
 * of any other class, runs when something the reader does not see calls it. A static member counts
 * only from inside a function of its own, never from its initializer, which runs at class definition.
 */
function inFrameworkCode(call: Node): boolean {
  for (let a: Node | undefined = call.getParent(); a; a = a.getParent()) {
    if (Node.isClassDeclaration(a)) {
      const member = call.getAncestors().find((x) => x.getParent() === a)
      if ((Node.isMethodDeclaration(member) || Node.isPropertyDeclaration(member)) && member.isStatic()) return Node.isMethodDeclaration(member) || call.getAncestors().some((x) => (Node.isArrowFunction(x) || Node.isFunctionExpression(x)) && x.getParent() === member)
      return !Node.isDecorator(member) && isComponentClass(a)
    }
    if (Node.isFunctionDeclaration(a) && Node.isSourceFile(a.getParent())) return true
    if ((Node.isArrowFunction(a) || Node.isFunctionExpression(a)) && Node.isVariableDeclaration(a.getParent()) && isModuleConst(a.getParent()!)) return true
  }
  return false
}

/** Whether `decl` is a `const` declared at the top of a module, so the function it holds is the one that runs. */
function isModuleConst(decl: Node): boolean {
  const statement = Node.isVariableDeclaration(decl) ? decl.getVariableStatement() : undefined
  return statement !== undefined && Node.isSourceFile(statement.getParent()) && statement.getDeclarationKind() === VariableDeclarationKind.Const
}

/**
 * The calls that reach `decl`, a function declared at the top of a module or a static member of
 * a class, found as the checker binds every reference to it (an alias followed, so a shadowed
 * name is not one and `this.run` or `Sub.run` is); null when some reference is not the callee of
 * a call in the file of `decl` (the declaration's own name aside), such as an alias, a callback, a `.bind` or an import, since those
 * may run it from code the reader does not see.
 */
function callsTo(decl: FunctionDeclaration | VariableDeclaration | MethodDeclaration | PropertyDeclaration): CallExpression[] | null {
  const calls: CallExpression[] = []
  for (const ref of decl.findReferencesAsNodes()) {
    if (ref.getParent() === decl) continue
    if (ref.getSourceFile() !== decl.getSourceFile()) return null
    const access = ref.getParentIfKind(SyntaxKind.PropertyAccessExpression)
    const callee = access && access.getNameNode() === ref ? access : ref
    const call = callee.getParentIfKind(SyntaxKind.CallExpression)
    if (!call || call.getExpression() !== callee) return null
    calls.push(call)
  }
  return calls
}

/** The condition a function declared at the top of a module runs under: that of the calls to it in its own file, the reader following no other. */
function helperCondition(decl: FunctionDeclaration | VariableDeclaration, name: string, seen: Set<string>, done: boolean): string | null {
  if (declaresSeveralComponents(decl.getSourceFile())) return 'in a helper function'
  const callers = callsTo(decl)
  if (!callers) return 'callers not followed'
  return callersCondition(callers, `${decl.getSourceFile().getFilePath()}#${name}`, seen, 'in a helper function', done)
}

/**
 * Whether a reference to a class leaves its static members as declared: the receiver of a member
 * access, an import or export of the name, a type position, a heritage clause, a `new`, a decorator
 * argument (a module's lists) or a route's `component`. Any other, an argument, an alias, an
 * element access or a spread, may replace a member from code the reader does not see.
 */
function classRefIsInert(ref: Node): boolean {
  const parent = ref.getParent()
  if (Node.isPropertyAccessExpression(parent)) return parent.getExpression() === ref
  if (Node.isNewExpression(parent)) return parent.getExpression() === ref
  if (Node.isPropertyAssignment(parent)) return parent.getName() === 'component' && parent.getInitializer() === ref
  return Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent) || Node.isImportClause(parent) || Node.isTypeReference(parent) || Node.isTypeQuery(parent) ||
    Node.isExpressionWithTypeArguments(parent) || ref.getFirstAncestorByKind(SyntaxKind.Decorator) !== undefined
}

/**
 * Whether the call's receiver is the class itself, by binding, or `this` inside a static member
 * of the class that is itself reached only through such receivers (so `this` is the class, not a
 * subclass, whether a declaration or an expression, whose own member may run instead). Any other
 * receiver, a variable, a parameter, an element or a call result, may hold a subclass.
 */
function receiverIsClassOrStaticThis(call: CallExpression, cls: ClassDeclaration, seen = new Set<Node>()): boolean {
  const callee = call.getExpression()
  if (!Node.isPropertyAccessExpression(callee)) return false
  const recv = callee.getExpression()
  if (Node.isIdentifier(recv)) {
    const sym = recv.getSymbol()
    return sym !== undefined && (sym.getAliasedSymbol() ?? sym) === cls.getSymbol()
  }
  if (recv.getKind() !== SyntaxKind.ThisKeyword) return false
  for (let a: Node | undefined = recv.getParent(); a; a = a.getParent()) {
    if (Node.isArrowFunction(a)) continue
    if (Node.isMethodDeclaration(a) || Node.isPropertyDeclaration(a)) {
      if (!a.isStatic() || a.getParent() !== cls) return false
      if (seen.has(a)) return true
      seen.add(a)
      const callers = onlyReadsAt(cls, classRefIsInert) && !writtenStructurally(a) ? callsTo(a) : null
      return callers !== null && callers.every((c) => receiverIsClassOrStaticThis(c, cls, seen))
    }
    if (Node.isFunctionLikeDeclaration(a) || Node.isClassDeclaration(a) || Node.isClassExpression(a) || Node.isClassStaticBlockDeclaration(a)) return false
  }
  return false
}

/**
 * The condition a static member of a class runs under: that of the calls to it, found by
 * `callsTo`. The body is trusted only when every reference to the class in the project is inert
 * ({@link classRefIsInert}) and every call's receiver is the class itself or a static `this` that
 * is the class ({@link receiverIsClassOrStaticThis}), since any other value may hold a subclass. A write the
 * references do not reach (`c.constructor`, a route's `component`) is found by type
 * ({@link writtenStructurally}).
 */
function staticCondition(cls: ClassDeclaration, name: string, seen: Set<string>, done: boolean): string | null {
  if (declaresSeveralComponents(cls.getSourceFile())) return memberCondition(cls, name, seen, done)
  const member = cls.getStaticMember(name)
  const callers = member && (Node.isMethodDeclaration(member) || Node.isPropertyDeclaration(member)) && onlyReadsAt(cls, classRefIsInert) && !writtenStructurally(member) ? callsTo(member) : null
  if (!callers) return 'callers not followed'
  if (!callers.every((c) => receiverIsClassOrStaticThis(c, cls))) return 'callers not followed'
  return callersCondition(callers, `${cls.getName()}.${name}`, seen, callers.length > 0 ? 'all callers conditional' : 'callers not followed', done)
}

/** Whether a break or continue in an earlier statement can skip what follows it: one whose target encloses that statement. */
function leavesBlock(x: Node, stmt: Node): boolean {
  const label = Node.isBreakStatement(x) || Node.isContinueStatement(x) ? x.getLabel()?.getText() : undefined
  for (let a: Node | undefined = x.getParent(); a && a !== stmt.getParent(); a = a.getParent()) {
    if (Node.isFunctionLikeDeclaration(a)) return false
    if (label !== undefined && Node.isLabeledStatement(a) && a.getLabel().getText() === label) return false
    if (label === undefined && (Node.isIterationStatement(a) || (Node.isSwitchStatement(a) && Node.isBreakStatement(x)))) return false
  }
  return true
}

/**
 * Whether `x` belongs to the code of `stmt` itself rather than to a function declared inside it,
 * which runs only when called: a return there leaves only that function, and an await there
 * suspends only it. A statement that is itself a function declaration owns nothing.
 */
function ownedBy(x: Node, stmt: Node): boolean {
  for (let a: Node | undefined = x.getParent(); a; a = a.getParent()) {
    if (Node.isFunctionLikeDeclaration(a)) return false
    if (a === stmt) return true
  }
  return false
}

/** How an earlier statement can stop the next one running: an await on a promise that may reject, or a return or throw. */
function interruption(stmt: Node): string | null {
  const owned = (k: SyntaxKind) => stmt.getDescendantsOfKind(k).some((x) => ownedBy(x, stmt))
  if (owned(SyntaxKind.AwaitExpression) || (Node.isForOfStatement(stmt) && stmt.isAwaited()) || stmt.getDescendantsOfKind(SyntaxKind.ForOfStatement).some((x) => x.isAwaited() && ownedBy(x, stmt))) return 'after await'
  if (Node.isReturnStatement(stmt) || Node.isThrowStatement(stmt) || owned(SyntaxKind.ReturnStatement) || owned(SyntaxKind.ThrowStatement)) return 'after early exit'
  const jumps = [...stmt.getDescendantsOfKind(SyntaxKind.BreakStatement), ...stmt.getDescendantsOfKind(SyntaxKind.ContinueStatement)]
  if (Node.isBreakStatement(stmt) || Node.isContinueStatement(stmt) || jumps.some((x) => leavesBlock(x, stmt))) return 'after early exit'
  return null
}

/** Whether `c` is a router navigation call ({@link isRouterNavigation}); a `new` expression never is. */
const navigates = (c: Node): boolean => Node.isCallExpression(c) && isRouterNavigation(c)

/** The members of a promise chain that run after the promise settles and hand back a promise that settles after they have run. */
const PROMISE_CHAIN = new Set(['then', 'catch', 'finally'])

/**
 * Whether the statement `stmt` holds an await that is evaluated before `call`, which sits in it:
 * an earlier element of the same literal, an earlier argument of the same call, and one in the
 * call's own receiver or arguments, which run before the navigation starts. An await that
 * encloses the call is not before it, since the call is evaluated first, and one inside a
 * function declared in the statement runs only when that function does.
 */
function awaitedBefore(stmt: Node, call: Node): boolean {
  const inside = (x: Node) => x.getStart() >= call.getStart() && x.getEnd() <= call.getEnd()
  return stmt.getDescendantsOfKind(SyntaxKind.AwaitExpression).some((x) => ownedBy(x, stmt) && (x.getEnd() <= call.getStart() || (x !== call && inside(x))))
}

/**
 * Whether the promise a call returns is awaited by the function that holds it, directly, through
 * parentheses, or through a chain of `.then`, `.catch` and `.finally`, each of which returns a
 * promise that settles only after the call's has and its callback has run.
 */
function isAwaited(call: Node): boolean {
  let node: Node = call
  for (let parent = node.getParent(); parent; node = parent, parent = node.getParent()) {
    if (Node.isAwaitExpression(parent)) return true
    if (Node.isParenthesizedExpression(parent) || Node.isNonNullExpression(parent)) continue
    const outer = parent.getParent()
    const chained = Node.isPropertyAccessExpression(parent) && parent.getExpression() === node && PROMISE_CHAIN.has(parent.getName()) && Node.isCallExpression(outer) && outer.getExpression() === parent
    if (!chained) return false
    node = parent
    parent = parent.getParent()!
  }
  return false
}

/** A class written as a declaration or as an expression. */
type ClassLike = ClassDeclaration | ClassExpression

/** The class of the application's source the name `n` denotes: a class declaration, or a `const` bound to a class expression. */
function classNamed(n: Node | undefined): ClassLike | undefined {
  for (const d of declarationsOf(n)) {
    if (d.getSourceFile().isDeclarationFile()) continue
    if (Node.isClassDeclaration(d)) return d
    const init = Node.isVariableDeclaration(d) ? d.getInitializer() : undefined
    if (init && Node.isClassExpression(init)) return init
  }
  return undefined
}

/** `cls` and the classes it extends, nearest first. */
function classChain(cls: ClassLike): ClassLike[] {
  const out: ClassLike[] = []
  for (let c: ClassLike | undefined = cls; c && !out.includes(c); c = classNamed(c.getExtends()?.getExpression())) out.push(c)
  return out
}

/**
 * Whether what constructing `cls` runs is not all read: a class of its chain extends something the
 * reader cannot bring back to a class (a mixin call, any other expression). A library class is one,
 * read as a call into a library. Unread construction may navigate.
 */
function constructionUnread(cls: ClassLike | undefined): boolean {
  const base = cls ? classChain(cls).at(-1)?.getExtends()?.getExpression() : undefined
  return base !== undefined && classNamed(base) === undefined && !declarationsOf(base).some((d) => Node.isClassDeclaration(d))
}

/**
 * Whether the class `cls` extends, directly or through the classes it extends, something the
 * reader cannot bring back to a class: what constructing it runs and the members it inherits are
 * then not all read, and an unread base can add a constructor step or a hook that navigates.
 */
export function baseUnread(cls: ClassDeclaration): boolean {
  return constructionUnread(cls)
}

/** The class a `new` or a `super(...)` constructs, where the reader can name it: the class named, or the one the class around the `super` extends. */
function constructedClass(call: Node): ClassLike | undefined {
  if (Node.isNewExpression(call)) return classNamed(call.getExpression())
  const cls = Node.isCallExpression(call) && call.getExpression().getKind() === SyntaxKind.SuperKeyword ? enclosingClass(call) : undefined
  return cls ? classChain(cls)[1] : undefined
}

/** Whether `c` is a `new` or a `super(...)` of a class whose construction is not all read ({@link constructionUnread}). */
function buildsUnread(c: Node): boolean {
  return constructionUnread(constructedClass(c))
}

/** The class a node is written in, a declaration or an expression. */
function enclosingClass(n: Node): ClassLike | undefined {
  return n.getFirstAncestor((a): a is ClassLike => Node.isClassDeclaration(a) || Node.isClassExpression(a))
}

/**
 * What constructing `cls` runs, as Angular and the language run it: the instance field initialisers
 * of the class and of every class it extends (a function value is not run), and its constructor, or
 * the nearest one a base class declares. A `super(...)` in that constructor is a call of its own.
 */
function constructedBodies(cls: ClassLike | undefined): Node[] {
  if (!cls) return []
  const chain = classChain(cls)
  const out: Node[] = chain.flatMap((c) => c.getProperties()).flatMap((m) => {
    const init = m.isStatic() ? undefined : m.getInitializer()
    return init && !Node.isArrowFunction(init) && !Node.isFunctionExpression(init) ? [init] : []
  })
  const ctor = chain.map((c) => c.getConstructors()[0]).find((c) => c !== undefined)
  return ctor ? [...out, ctor] : out
}

/**
 * The bodies a call can run, where the reader can name them: a member the class of the call declares
 * or inherits, or a function or member the checker resolves to the application's source; for
 * `new X(...)`, what constructing `X` runs, and for `super(...)`, what constructing the base class
 * runs ({@link constructedBodies}).
 */
function calleeBodies(call: CallExpression | NewExpression): Node[] {
  const e = call.getExpression()
  if (Node.isNewExpression(call) || e.getKind() === SyntaxKind.SuperKeyword) return constructedBodies(constructedClass(call))
  const cls = enclosingClass(call)
  let decls: Node[] = []
  if (Node.isPropertyAccessExpression(e) && e.getExpression().getKind() === SyntaxKind.ThisKeyword) {
    const member = cls ? classChain(cls).map((c) => c.getMember(e.getName())).find((m) => m !== undefined) : undefined
    if (member) decls = [member]
  } else if (Node.isPropertyAccessExpression(e) || Node.isIdentifier(e)) {
    const sym = (Node.isPropertyAccessExpression(e) ? e.getNameNode() : e).getSymbol()
    decls = (sym?.getAliasedSymbol() ?? sym)?.getDeclarations() ?? []
  }
  const out: Node[] = []
  for (const d of decls) {
    if (d.getSourceFile().isDeclarationFile()) continue
    const fn = Node.isPropertyDeclaration(d) || Node.isVariableDeclaration(d) ? d.getInitializer() : d
    const body = fn && (Node.isMethodDeclaration(fn) || Node.isFunctionDeclaration(fn) || Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)) ? fn.getBody() : undefined
    if (body) out.push(body)
  }
  return out
}

/**
 * Whether running `node` may start a navigation: a navigation call anywhere in it, a callback
 * included, or a call to a body the reader can name that may, the constructor a `new` runs
 * included, and a construction that is not all read ({@link buildsUnread}). A call it cannot name,
 * into a library for one, is taken not to navigate, a declared approximation.
 */
function mayNavigate(node: Node, seen: Set<Node>): boolean {
  const calls = [node, ...node.getDescendants()].filter((n): n is CallExpression | NewExpression => Node.isCallExpression(n) || Node.isNewExpression(n))
  for (const c of calls) {
    if (navigates(c) || buildsUnread(c)) return true
    for (const body of calleeBodies(c)) {
      if (seen.has(body)) continue
      seen.add(body)
      if (mayNavigate(body, seen)) return true
    }
  }
  return false
}

/** The order in which Angular calls a component's constructor and lifecycle hooks when it creates it. */
const CREATION_ORDER = ['constructor', 'ngOnChanges', 'ngOnInit', 'ngDoCheck', 'ngAfterContentInit', 'ngAfterContentChecked', 'ngAfterViewInit', 'ngAfterViewChecked']

/** Whether `e` evaluates to the promise of the call `start` or of a `.then`, `.catch` or `.finally` chained on it, which settles only once `start`'s has. */
function chainedOn(e: Node, start: Node): boolean {
  const x = Node.isParenthesizedExpression(e) || Node.isNonNullExpression(e) ? e.getExpression() : e
  if (x === start) return true
  const callee = Node.isCallExpression(x) ? x.getExpression() : undefined
  return callee !== undefined && Node.isPropertyAccessExpression(callee) && PROMISE_CHAIN.has(callee.getName()) && chainedOn(callee.getExpression(), start)
}

/** Whether code `node` evaluates after its child `child` may start a navigation: the rest of the expression they belong to, or the branches and the body of a statement whose condition `child` is. `start` is the call the walk began at. */
function laterInExpression(node: Node, child: Node, seen: Set<Node>, start: Node): boolean {
  const after = (list: Node[]) => list.slice(list.indexOf(child) + 1).some((n) => mayNavigate(n, seen))
  if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
    const args = node.getArguments()
    // A callee runs after its arguments, so its body, or the navigation it is itself, is code that follows each of them.
    const runs = () => navigates(node) || buildsUnread(node) || calleeBodies(node).some((b) => mayNavigate(b, seen))
    if (args.includes(child as never)) return after(args) || runs()
    // The arguments, and then the call itself, run after its callee expression, a receiver within it included; a callback chained on the call's own promise runs once it has settled.
    if (node.getExpression() === child) return !(Node.isPropertyAccessExpression(child) && PROMISE_CHAIN.has(child.getName()) && chainedOn(child.getExpression(), start)) && (args.some((a) => mayNavigate(a, seen)) || runs())
    return false
  }
  if (Node.isBinaryExpression(node)) return node.getLeft() === child && mayNavigate(node.getRight(), seen)
  if (Node.isConditionalExpression(node)) return node.getCondition() === child && (mayNavigate(node.getWhenTrue(), seen) || mayNavigate(node.getWhenFalse(), seen))
  if (Node.isIfStatement(node)) return node.getExpression() === child && [node.getThenStatement(), node.getElseStatement()].some((b) => b !== undefined && mayNavigate(b, seen))
  // A do-while condition runs after each pass of its body, and the body again after a true condition.
  if (Node.isDoStatement(node)) return mayNavigate(node.getExpression() === child ? node.getStatement() : node.getExpression(), seen)
  if (Node.isWhileStatement(node) || Node.isForOfStatement(node) || Node.isForInStatement(node)) return node.getExpression() === child && mayNavigate(node.getStatement(), seen)
  if (Node.isForStatement(node)) return after([node.getInitializer(), node.getCondition(), node.getIncrementor(), node.getStatement()].flatMap((n) => (n ? [n as Node] : [])))
  if (Node.isSwitchStatement(node)) return node.getExpression() === child && mayNavigate(node.getCaseBlock(), seen)
  // Every initializer of a declaration list runs in order, so the later ones start after the earlier ones.
  if (Node.isVariableDeclarationList(node)) return after(node.getDeclarations())
  if (Node.isArrayLiteralExpression(node)) return after(node.getElements())
  if (Node.isObjectLiteralExpression(node)) return after(node.getProperties())
  if (Node.isTemplateExpression(node)) return after(node.getTemplateSpans())
  return false
}

/** The member `name` of a class as Angular calls it: the one the class itself declares, or else the nearest base class's. */
function hookOf(cls: ClassDeclaration, name: string): Node | undefined {
  for (let c: ClassDeclaration | undefined = cls; c; c = c.getBaseClass()) {
    const member = c.getMember(name)
    if (member) return member
  }
  return undefined
}

/**
 * Whether code that runs once the function holding a navigation returns may start another: what
 * each caller in the class does after calling it, and, for a constructor or lifecycle hook, the
 * hooks Angular calls after it as it creates the component, those a base class defines included.
 * `seen` stops a cycle of calls. A caller that awaits the call goes on only once the navigation
 * has finished, when `awaited` says the function holding it awaited it: that caller's later code
 * does not cancel it (see `supersededAt`); Angular does not wait for a hook that returns a promise.
 */
function laterAfterReturn(fn: Node, seen: Set<Node>, awaited: boolean): boolean {
  if (seen.has(fn)) return false
  seen.add(fn)
  const holder = Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) ? fn.getParent() : fn
  if (!holder) return false
  const cls = holder.getParentIfKind(SyntaxKind.ClassDeclaration)
  if (!cls) {
    const name = Node.isFunctionDeclaration(holder) && Node.isSourceFile(holder.getParent()) ? holder.getName() : Node.isVariableDeclaration(holder) && isModuleConst(holder) ? holder.getName() : undefined
    if (name === undefined) return false
    const callers = callsTo(holder as FunctionDeclaration | VariableDeclaration)
    return callers === null || callers.some((c) => supersededAt(c, seen, awaited))
  }
  const name = Node.isConstructorDeclaration(holder) ? 'constructor' : Node.isMethodDeclaration(holder) || Node.isPropertyDeclaration(holder) ? holder.getName() : undefined
  if (name === undefined) return false
  const isStatic = (Node.isMethodDeclaration(holder) || Node.isPropertyDeclaration(holder)) && holder.isStatic()
  if (isStatic && !declaresSeveralComponents(cls.getSourceFile())) {
    const callers = callsTo(holder as MethodDeclaration | PropertyDeclaration)
    return callers === null || callers.some((c) => supersededAt(c, seen, awaited))
  }
  const step = CREATION_ORDER.indexOf(name)
  if (step >= 0) {
    for (const later of CREATION_ORDER.slice(step + 1)) {
      const body = hookOf(cls, later)
      if (body && mayNavigate(body, seen)) return true
    }
  }
  const callers = cls.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => {
    const e = c.getExpression()
    return Node.isPropertyAccessExpression(e) && e.getName() === name && e.getExpression().getKind() === SyntaxKind.ThisKeyword
  })
  return callers.some((c) => supersededAt(c, seen, awaited))
}

/**
 * Whether code that Angular runs after the field initialiser `prop` while it creates the component
 * may start a navigation: the later instance field initialisers (a function value is not run at
 * construction), the constructor body, and the lifecycle hooks, a base class's included.
 */
function laterAfterField(prop: PropertyDeclaration, seen: Set<Node>): boolean {
  const cls = prop.getParentIfKind(SyntaxKind.ClassDeclaration)
  if (!cls) return false
  const members = cls.getMembers()
  const later = members.slice(members.indexOf(prop) + 1).flatMap((m) => {
    const init = Node.isPropertyDeclaration(m) && !m.isStatic() ? m.getInitializer() : undefined
    return init && !Node.isArrowFunction(init) && !Node.isFunctionExpression(init) ? [init] : []
  })
  if (later.some((n) => mayNavigate(n, seen))) return true
  return CREATION_ORDER.some((name) => {
    const body = name === 'constructor' ? cls.getConstructors()[0] : hookOf(cls, name)
    return body !== undefined && mayNavigate(body, seen)
  })
}

/**
 * Whether code that runs after `call`, before the event that triggered it has been handled, may
 * start a navigation: the rest of the expression and the statement that hold it, the statements
 * after it in its block and in every block around it up to its function, a finally block around
 * it, and then whatever runs once that function returns (`laterAfterReturn`); for a field initialiser, whatever
 * Angular runs after it while creating the component (`laterAfterField`). A navigation started
 * there begins before the one `call` makes can finish, and the router cancels the first. A
 * navigation call that is awaited has finished before anything after it in its function runs, and
 * before the code of a caller that awaits that function; a caller that does not await it goes on
 * at the function's first await. A call to anything else is not taken to cover the navigations it
 * makes, which it may not return, unless `done` says it is one that stands behind a finished
 * navigation and it is awaited.
 */
function supersededAt(call: CallExpression | NewExpression, seen = new Set<Node>(), done = false): boolean {
  const awaited = (done || navigates(call)) && isAwaited(call)
  let node: Node = call
  for (let parent = node.getParent(); parent; node = parent, parent = node.getParent()) {
    if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
      // A callback runs when something calls it; only a class member's callers are followed.
      return Node.isPropertyDeclaration(parent) || (Node.isVariableDeclaration(parent) && isModuleConst(parent)) ? laterAfterReturn(node, seen, awaited) : false
    }
    if (Node.isFunctionLikeDeclaration(node)) return laterAfterReturn(node, seen, awaited)
    if (Node.isPropertyDeclaration(node) && !node.isStatic() && Node.isClassDeclaration(parent)) return laterAfterField(node, seen)
    if (awaited) continue
    if (laterInExpression(parent, node, seen, call)) return true
    if (Node.isBlock(parent) || Node.isSourceFile(parent) || Node.isCaseClause(parent) || Node.isDefaultClause(parent)) {
      const stmts = parent.getStatements()
      if (stmts.slice(stmts.indexOf(node as never) + 1).some((s) => mayNavigate(s, seen))) return true
    }
    if (Node.isTryStatement(parent) && parent.getFinallyBlock() !== node) {
      const fin = parent.getFinallyBlock()
      if (fin && mayNavigate(fin, seen)) return true
    }
  }
  return false
}

/**
 * Whether `bin`, an `=` expression, is an element of a destructuring assignment target with a
 * default (`[a = x] = o`, `({ k: a = x } = o)`), whose right side runs only when the value read is
 * undefined.
 */
function isPatternDefault(bin: Node): boolean {
  if (!Node.isBinaryExpression(bin) || bin.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) return false
  let node: Node = bin
  for (let parent = node.getParent(); parent; node = parent, parent = node.getParent()) {
    if (node !== bin && Node.isBinaryExpression(parent) && parent.getLeft() === node) return parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    if (node !== bin && (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) && parent.getInitializer() === node) return true
    if (!(Node.isArrayLiteralExpression(parent) || Node.isObjectLiteralExpression(parent) || Node.isParenthesizedExpression(parent) || Node.isSpreadElement(parent) || (Node.isPropertyAssignment(parent) && parent.getInitializer() === node))) return false
  }
  return false
}

/** The `@angular/core` decorators whose classes the framework builds. */
const FRAMEWORK_BUILT = ['Component', 'Directive', 'Pipe', 'Injectable', 'NgModule']

/**
 * The condition the constructor and field initializers of `cls` run under: null for a class with an
 * Angular decorator (by binding: a project decorator of the same spelling is not one), which the
 * framework builds, and for a plain class that some `new` of its own file
 * builds unconditionally from code the framework runs (see `callersCondition`); otherwise the
 * reason it may not be built, since no handler calls a constructor and a class nothing builds
 * never runs.
 */
function constructionCondition(cls: ClassDeclaration, seen: Set<string>, done: boolean): string | null {
  if (cls.getDecorators().some((d) => FRAMEWORK_BUILT.some((n) => isPackageExport(d.getCallExpression()?.getExpression() ?? d.getNameNode(), '@angular/core', n)))) return null
  const builds = cls.findReferencesAsNodes().flatMap((ref) => {
    const parent = ref.getParent()
    return Node.isNewExpression(parent) && parent.getExpression() === ref && parent.getSourceFile() === cls.getSourceFile() ? [parent] : []
  })
  return callersCondition(builds, `${cls.getName()}#new`, seen, builds.length > 0 ? 'all callers conditional' : 'callers not followed', done)
}

/**
 * The condition a navigation call runs under, or null when it runs on every execution of the
 * handler that holds it. The walk climbs from the call and reports a branch, a loop body, a catch
 * clause, an optional call, a default parameter value, or an earlier statement that can return,
 * throw, break out or await, in any enclosing block. A function on the way up --- a callback
 * passed to subscribe, tap or setTimeout, a member of an observer object, a function declared
 * inside another --- runs only if and when something calls it. A member of a class is a handler
 * only when the template or the framework calls it directly (see `handlersOf`); any other member
 * runs when a handler calls it, so the walk continues from each call to it in the class and
 * reports a condition unless one of those calls is itself unconditional. A function declared at
 * the top of a module is a helper too, and so is a static member: each runs when a call to it in
 * its own file runs, and the reader follows no other.
 * A navigation that code after it may follow with another, before its function returns, is
 * superseded: the router cancels the first when the second starts (see `supersededAt`). `done`
 * says the call is one a navigation that finished stands behind: an awaited call to a function
 * whose navigation is awaited, so that the caller's later code does not cancel it.
 */
export function callCondition(call: CallExpression | NewExpression, seen = new Set<string>(), done = false): string | null {
  if (/\?\./.test(call.getExpression().getText())) return 'under a branch'
  if (supersededAt(call, new Set(), done)) return 'superseded by a later navigation'
  const finished = (done || navigates(call)) && isAwaited(call)
  let firstStatement = true
  let node: Node = call
  for (let parent = node.getParent(); parent; node = parent, parent = node.getParent()) {
    // Code that runs once, when the class is defined, is no handler's call.
    if (Node.isDecorator(node) || Node.isClassStaticBlockDeclaration(node) || (Node.isPropertyDeclaration(node) && node.isStatic())) return 'at class definition'
    // Calling a generator returns an iterator and runs none of its body.
    if ((Node.isFunctionExpression(node) || Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node)) && node.isGenerator()) return 'in a generator'
    if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
      const body = Node.isArrowFunction(node) ? node.getBody() : undefined
      if (body && !Node.isBlock(body) && (Node.isPropertyDeclaration(parent) || Node.isVariableDeclaration(parent)) && awaitedBefore(body, call)) return 'after await'
      if (Node.isVariableDeclaration(parent) && Node.isSourceFile(parent.getVariableStatement()?.getParent())) return isModuleConst(parent) ? helperCondition(parent, parent.getName(), seen, finished) : 'in a helper function'
      const cls = Node.isPropertyDeclaration(parent) ? parent.getParentIfKind(SyntaxKind.ClassDeclaration) : undefined
      if (!cls || !Node.isPropertyDeclaration(parent)) return 'in a callback'
      return parent.isStatic() ? staticCondition(cls, parent.getName(), seen, finished) : memberCondition(cls, parent.getName(), seen, finished)
    }
    if (Node.isFunctionDeclaration(node)) {
      if (!Node.isSourceFile(parent)) return 'in a callback'
      const fnName = node.getName()
      return fnName ? helperCondition(node, fnName, seen, finished) : 'in a helper function'
    }
    // Angular builds no class expression, so its members run only when code the reader does not follow calls them.
    if (Node.isClassExpression(parent) && (Node.isMethodDeclaration(node) || Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node) || Node.isConstructorDeclaration(node) || Node.isPropertyDeclaration(node))) return 'in a class expression'
    if (Node.isMethodDeclaration(node) || Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node)) {
      if (Node.isObjectLiteralExpression(parent)) return 'in a callback'
      if (!Node.isClassDeclaration(parent)) return null
      return Node.isMethodDeclaration(node) && node.isStatic() ? staticCondition(parent, node.getName(), seen, finished) : memberCondition(parent, node.getName(), seen, finished)
    }
    if (Node.isConstructorDeclaration(node) && Node.isClassDeclaration(parent)) return constructionCondition(parent, seen, finished)
    if (Node.isPropertyDeclaration(node) && Node.isClassDeclaration(parent) && !node.isStatic()) return constructionCondition(parent, seen, finished)
    if (Node.isIfStatement(parent) && parent.getExpression() !== node) return 'under a branch'
    if (Node.isConditionalExpression(parent) && parent.getCondition() !== node) return 'under a branch'
    if (Node.isCaseClause(parent) || Node.isDefaultClause(parent)) return 'under a branch'
    if (Node.isCatchClause(parent)) return 'in a catch clause'
    if (Node.isForStatement(parent) && parent.getInitializer() !== node) return 'in a loop'
    if ((Node.isForOfStatement(parent) || Node.isForInStatement(parent)) && parent.getExpression() !== node) return 'in a loop'
    if (Node.isWhileStatement(parent) && parent.getExpression() !== node) return 'in a loop'
    if ((Node.isParameterDeclaration(parent) || Node.isBindingElement(parent)) && parent.getInitializer() === node) return 'under a branch'
    if (Node.isShorthandPropertyAssignment(parent) && parent.getObjectAssignmentInitializer() === node) return 'under a branch'
    if (Node.isBinaryExpression(parent) && parent.getRight() === node && isPatternDefault(parent)) return 'under a branch'
    // A finally block runs once its try block has finished, after any await there.
    if (Node.isTryStatement(parent) && parent.getFinallyBlock() === node && [parent.getTryBlock(), parent.getCatchClause()?.getBlock()].some((b) => b !== undefined && interruption(b) === 'after await')) return 'after await'
    if (Node.isCallExpression(parent) && parent.getArguments().includes(node as never) && /\?\./.test(parent.getExpression().getText())) return 'under a branch'
    if (Node.isBinaryExpression(parent) && parent.getRight() === node) {
      const op = parent.getOperatorToken().getKind()
      if ([SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken,
        SyntaxKind.AmpersandAmpersandEqualsToken, SyntaxKind.BarBarEqualsToken, SyntaxKind.QuestionQuestionEqualsToken].includes(op)) return 'under a branch'
    }
    if (Node.isBlock(parent) || Node.isSourceFile(parent) || Node.isCaseClause(parent)) {
      if (firstStatement && awaitedBefore(node, call)) return 'after await'
      firstStatement = false
      const stmts = parent.getStatements()
      for (const s of stmts.slice(0, stmts.indexOf(node as never))) {
        const why = interruption(s)
        if (why !== null) return why
      }
    }
  }
  return null
}

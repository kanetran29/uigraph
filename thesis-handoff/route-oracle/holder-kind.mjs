import { ts } from 'ts-morph'

const GUARD_INTERFACES = new Set(['CanActivate', 'CanActivateChild', 'CanDeactivate', 'CanMatch', 'CanLoad'])
const GUARD_METHODS = new Set(['canActivate', 'canActivateChild', 'canDeactivate', 'canMatch', 'canLoad'])
const GUARD_FUNCTIONS = new Set(['CanActivateFn', 'CanActivateChildFn', 'CanDeactivateFn', 'CanMatchFn', 'CanLoadFn'])

/** The names a class lists after `implements` or `extends`, without type arguments. */
function heritageNames(cls, sf) {
  return (cls.heritageClauses ?? []).flatMap((h) => h.types.map((t) => t.expression.getText(sf)))
}

/** The names of the decorators of a node, `Injectable` for `@Injectable({ ... })`. */
function decoratorNames(node, sf) {
  return (ts.getDecorators?.(node) ?? []).map((d) => (ts.isCallExpression(d.expression) ? d.expression.expression : d.expression).getText(sf))
}

/** Whether the class declares an NgRx effect: a `createEffect(...)` call or an `@Effect()` member. */
function declaresEffect(cls, sf) {
  let found = false
  const visit = (n) => {
    if (found) return
    if (ts.isCallExpression(n) && n.expression.getText(sf) === 'createEffect') found = true
    if (ts.canHaveDecorators(n) && decoratorNames(n, sf).includes('Effect')) found = true
    ts.forEachChild(n, visit)
  }
  visit(cls)
  return found
}

/**
 * The kind of holder a navigation construct outside every component sits in, read from the syntax
 * tree of its file and not from the file's name: a router guard (a class that implements a guard
 * interface or declares a `can*` method, or a function typed as a guard), an HTTP interceptor, an
 * ErrorHandler, an NgRx effect, an abstract base class, a directive, or otherwise a service. The
 * thesis counts how many of each attribution recovers, and a file's name says what the author
 * called it, not what the class is. `line` is 1-based and names the line the construct starts on.
 */
export function holderKind(src, line) {
  const sf = ts.createSourceFile('holder.ts', src, ts.ScriptTarget.Latest, true)
  const lines = src.split('\n')
  const start = sf.getPositionOfLineAndCharacter(Math.min(line, lines.length) - 1, 0)
  const pos = start + (lines[line - 1] ?? '').search(/\S|$/)
  let cls = null
  // The declared types around the construct: a variable's, or a function's return type (a guard factory returns CanActivateFn).
  const types = []
  const visit = (n) => {
    if (pos < n.getStart(sf) || pos >= n.getEnd()) return
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) cls = n
    if ((ts.isVariableDeclaration(n) || ts.isFunctionLike(n)) && n.type) types.push(n.type.getText(sf))
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (!cls) {
    if (types.some((x) => GUARD_FUNCTIONS.has(x))) return 'guard'
    if (types.includes('HttpInterceptorFn')) return 'interceptor'
    return 'service'
  }
  const heritage = heritageNames(cls, sf)
  const methods = cls.members.map((m) => m.name?.getText(sf))
  if (heritage.some((h) => GUARD_INTERFACES.has(h)) || methods.some((m) => GUARD_METHODS.has(m))) return 'guard'
  if (heritage.includes('HttpInterceptor')) return 'interceptor'
  if (heritage.includes('ErrorHandler')) return 'ErrorHandler'
  if (declaresEffect(cls, sf)) return 'effect'
  if (cls.modifiers?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) return 'base class'
  if (decoratorNames(cls, sf).includes('Directive')) return 'directive'
  return 'service'
}

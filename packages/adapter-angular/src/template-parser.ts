import {
  ASTWithSource, BindingType, Expansion, HtmlParser, parseTemplate, TmplAstBoundText, TmplAstContent,
  TmplAstDeferredBlock, TmplAstElement, TmplAstForLoopBlock, TmplAstIcu, TmplAstIfBlock,
  TmplAstLetDeclaration, TmplAstSwitchBlock, TmplAstTemplate,
} from '@angular/compiler'
import type { AST, TmplAstNode } from '@angular/compiler'

export type TemplateElement = TmplAstElement | TmplAstTemplate

/** A template expression and the way it is evaluated or written by Angular. */
export interface TemplateExpression {
  ast: AST
  source: string
  kind: 'event' | 'twoWay' | 'let' | 'other'
  attr?: string
  /** The template locals visible where the expression is evaluated; a field of the same name is hidden only there. */
  scope: ReadonlySet<string>
}

interface TemplateRegion {
  start: number
  end: number
  condition: string
}

interface TemplateReading {
  unread: boolean
  elements: TemplateElement[]
  elementEnds: Map<TemplateElement, number>
  slots: TmplAstContent[]
  locals: Set<string>
  expressions: TemplateExpression[]
  regions: TemplateRegion[]
}

const cache = new Map<string, TemplateReading>()
const parseOptions = { preserveWhitespaces: false, alwaysAttemptHtmlToR3AstConversion: true }

/** Index Angular's template nodes by source order, keeping recoverable nodes as may evidence. */
export function parsedTemplate(text: string): TemplateReading {
  const cached = cache.get(text)
  if (cached) return cached
  const ast = parseTemplate(text, 'template', parseOptions)
  const reading: TemplateReading = {
    unread: !!ast.errors?.length, elements: [], elementEnds: new Map(), slots: [], locals: new Set(), expressions: [], regions: [],
  }

  let current: ReadonlySet<string> = new Set()

  /** An expression's source, with Angular's decoded spelling for parsed attribute values. */
  const expression = (ast: AST | null, kind: TemplateExpression['kind'] = 'other', attr?: string): void => {
    if (!ast) return
    const source = ast instanceof ASTWithSource ? ast.source ?? '' : text.slice(ast.sourceSpan.start, ast.sourceSpan.end)
    reading.expressions.push({ ast, source, kind, scope: current, ...(attr === undefined ? {} : { attr }) })
  }

  /** Record the source range governed by a template construct. */
  const region = (node: TmplAstNode, condition: string): void => {
    reading.regions.push({ start: node.sourceSpan.start.offset, end: node.sourceSpan.end.offset, condition })
  }

  /** Keep the previous unread answer after a block with an escape in its header. */
  const block = (node: TmplAstNode & { startSourceSpan: TmplAstNode['sourceSpan'] }): void => {
    region(node, 'control-flow block')
    if (node.startSourceSpan.toString().includes('\\')) {
      reading.regions.push({ start: node.startSourceSpan.end.offset, end: text.length + 1, condition: 'unreadable template' })
    }
  }

  /**
   * Add to `names` the references and `@let` names that `nodes` declare in their view, as Angular's
   * binder scopes them: a plain element shares its parent's view, so the names its descendants declare
   * count too; a template, a control-flow block or a projection fallback starts a view of its own.
   */
  const viewNames = (nodes: readonly TmplAstNode[], names: Set<string>): void => {
    for (const node of nodes) {
      if (node instanceof TmplAstLetDeclaration) names.add(node.name)
      else if (node instanceof TmplAstElement) {
        for (const ref of node.references) names.add(ref.name)
        viewNames(node.children, names)
      } else if (node instanceof TmplAstTemplate && node.templateAttrs.length === 0) {
        for (const ref of node.references) names.add(ref.name)
      }
    }
  }

  /**
   * Visit view nodes, including fallback views, without treating expression strings as markup.
   * `extra` names the locals a construct declares for these nodes (a loop item, a template variable);
   * the references and `@let` names of the nodes themselves are visible among them.
   */
  const visit = (nodes: readonly TmplAstNode[], parentEnd = text.length, extra: Iterable<string> = []): void => {
    const outer = current
    const names = new Set([...outer, ...extra])
    viewNames(nodes, names)
    current = names
    for (const node of nodes) {
      if (node instanceof TmplAstElement || node instanceof TmplAstTemplate) {
        reading.elements.push(node)
        const closed = node.endSourceSpan || node.isSelfClosing || (node instanceof TmplAstElement && node.isVoid)
        reading.elementEnds.set(node, closed ? node.sourceSpan.end.offset : parentEnd)
        const structural = node instanceof TmplAstTemplate && node.templateAttrs.length > 0
        if (!structural) {
          for (const ref of node.references) reading.locals.add(ref.name)
          for (const input of node.inputs) expression(input.value, input.type === BindingType.TwoWay ? 'twoWay' : 'other', input.name)
          for (const output of node.outputs) expression(output.handler, 'event', output.name)
        }
        if (node instanceof TmplAstTemplate) {
          for (const variable of node.variables) reading.locals.add(variable.name)
          for (const input of node.templateAttrs) if ('type' in input) expression(input.value, 'other', input.name)
        }
        // Angular copies the host's attributes onto the synthetic template for a star directive.
        if (structural || !node.attributes.some((attr) => attr.name === 'ngNonBindable')) visit(node.children, node.endSourceSpan?.start.offset ?? parentEnd, node instanceof TmplAstTemplate ? node.variables.map((v) => v.name) : [])
      } else if (node instanceof TmplAstContent) {
        reading.slots.push(node)
        reading.regions.push({ start: node.startSourceSpan.end.offset, end: node.sourceSpan.end.offset, condition: 'projection fallback' })
        visit(node.children, node.endSourceSpan?.start.offset ?? parentEnd)
      } else if (node instanceof TmplAstIfBlock) {
        for (const branch of node.branches) {
          block(branch)
          expression(branch.expression)
          if (branch.expressionAlias) reading.locals.add(branch.expressionAlias.name)
          visit(branch.children, parentEnd, branch.expressionAlias ? [branch.expressionAlias.name] : [])
        }
      } else if (node instanceof TmplAstForLoopBlock) {
        block(node)
        expression(node.expression)
        const loop = [node.item.name, ...node.contextVariables.map((v) => v.name)]
        const header = current
        current = new Set([...header, ...loop])
        expression(node.trackBy)
        current = header
        reading.locals.add(node.item.name)
        for (const variable of node.contextVariables) reading.locals.add(variable.name)
        visit(node.children, parentEnd, loop)
        if (node.empty) visit(node.empty.children, parentEnd)
      } else if (node instanceof TmplAstSwitchBlock) {
        block(node)
        expression(node.expression)
        for (const branch of node.cases) {
          block(branch)
          expression(branch.expression)
          visit(branch.children, parentEnd)
        }
      } else if (node instanceof TmplAstDeferredBlock) {
        block(node)
        expression(node.triggers.when?.value ?? null)
        expression(node.prefetchTriggers.when?.value ?? null)
        expression(node.hydrateTriggers.when?.value ?? null)
        visit(node.children, parentEnd)
        for (const fallback of [node.placeholder, node.loading, node.error]) if (fallback) visit(fallback.children, parentEnd)
      } else if (node instanceof TmplAstLetDeclaration) {
        reading.locals.add(node.name)
        expression(node.value, 'let')
      } else if (node instanceof TmplAstBoundText) {
        expression(node.value)
      } else if (node instanceof TmplAstIcu) {
        region(node, 'ICU case')
        for (const value of [...Object.values(node.vars), ...Object.values(node.placeholders)]) {
          if (value instanceof TmplAstBoundText) expression(value.value)
        }
        // Render-3 ICU placeholders flatten the case markup. The HTML parser retains each
        // case body's span, which can be parsed as a view with offsets in the original text.
        const { start, end } = node.sourceSpan
        const [expansion] = new HtmlParser().parse(text, 'template', {
          tokenizeExpansionForms: true, tokenizeBlocks: true, tokenizeLet: true,
          range: { startPos: start.offset, startLine: start.line, startCol: start.col, endPos: end.offset },
        }).rootNodes
        if (!(expansion instanceof Expansion)) continue
        for (const { expSourceSpan } of expansion.cases) {
          const { start, end } = expSourceSpan
          const caseEnd = end.offset - 1
          const body = parseTemplate(text, 'template', {
            ...parseOptions,
            range: { startPos: start.offset + 1, startLine: start.line, startCol: start.col + 1, endPos: caseEnd },
          })
          visit(body.nodes, caseEnd)
        }
      }
    }
    current = outer
  }

  visit(ast.nodes)
  if (cache.size >= 4096) cache.clear()
  cache.set(text, reading)
  return reading
}

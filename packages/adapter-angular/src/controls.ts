// Control extraction for the Angular adapter (parity with React): parse a
// component's inline template HTML for interactive elements (button/input/select/
// form/…), classify each control's type/role/events/handlers, derive a stable
// selector (testid -> role+name -> label -> text -> structural) and any input
// constraints. Nav wiring from a control's handler lives in extract.ts.

import type { SourceFile } from 'ts-morph'
import type { ControlInput, ControlSelector } from '@ui-graph/core'
import { ASTWithSource, ParsedEventType, TmplAstElement, TmplAstText } from '@angular/compiler'
import type { TmplAstBoundEvent, TmplAstNode } from '@angular/compiler'
import { hasControlLink } from './nav'
import { parsedTemplate } from './template-parser'
import { inlineTemplate } from './templates'

/** A control parsed out of an Angular template. */
export interface NgControl {
  tag: string
  element: TmplAstElement
  controlType: string
  /** Offset of the element's open tag within the template text — the witness position of anything the element itself declares (its routerLink). */
  index: number
  attrs: Map<string, string>
  text: string | undefined
  events: string[]
  handlers: { expr: string; conditional: boolean }[]
  unreadBindings: boolean
  selector: ControlSelector
  input: ControlInput | undefined
}

/** Classify the element as a control from its tag, attributes and event bindings. */
function ngControlType(element: TmplAstElement, attrs: Map<string, string>, events: TmplAstBoundEvent[]): string | null {
  const lower = element.name.toLowerCase()
  if (lower === 'button') return 'button'
  if (lower === 'input') {
    const t = (attrs.get('type') ?? 'text').toLowerCase()
    if (t === 'checkbox' || t === 'radio') return 'checkbox'
    if (t === 'submit' || t === 'button') return 'button'
    if (t === 'file') return 'file'
    return 'input'
  }
  if (lower === 'textarea') return 'richtext'
  if (lower === 'select') return 'select'
  if (lower === 'form') return 'form'
  if (hasControlLink(element)) return 'link'
  return events.length > 0 ? 'element' : null
}

/** The plain `(event)` bindings the reader uses for control event names. */
function controlEvents(el: TmplAstElement): TmplAstBoundEvent[] {
  return el.outputs.filter((e) => e.type === ParsedEventType.Regular && /^[a-zA-Z]+$/.test(e.name) && e.sourceSpan.toString().startsWith(`(${e.name})`))
}

/** Expressions for the event kinds whose handlers are followed for navigation. */
function controlHandlers(events: TmplAstBoundEvent[]): NgControl['handlers'] {
  const out: NgControl['handlers'] = []
  for (const event of events) {
    if (!/^(click|submit|keydown|keyup|keypress|change)$/.test(event.name)) continue
    const span = event.handlerSpan
    const raw = span.start.file.content.slice(span.fullStart.offset, span.end.offset)
    const quote = event.sourceSpan.toString()[span.fullStart.offset - event.sourceSpan.start.offset - 1]
    if ((quote !== '"' && quote !== "'") || (quote === "'" && /[<>]/.test(raw))) continue
    const expr = event.handler instanceof ASTWithSource ? event.handler.source : null
    if (expr) out.push({ expr, conditional: expr !== raw || events.some((other) => other !== event && other.name === event.name) })
  }
  return out
}

/** Whether an attribute value could hide a control binding from the previous reader. */
function controlBindingsUnread(el: TmplAstElement): boolean {
  return [...el.attributes, ...el.inputs, ...el.outputs, ...el.references].some((attr) => {
    const source = attr.sourceSpan.toString()
    const value = 'handlerSpan' in attr ? attr.handlerSpan : attr.valueSpan
    if (!value) return false
    const raw = value.toString()
    const quote = source[value.fullStart.offset - attr.sourceSpan.start.offset - 1]
    return raw.includes('>') || (raw.includes('<') && quote !== '"')
  })
}

/** The ARIA role a control exposes, from an explicit role attr or its tag/type. */
function ngRole(tag: string, attrs: Map<string, string>, controlType: string): string | undefined {
  const explicit = attrs.get('role')
  if (explicit !== undefined) return explicit
  if (tag.toLowerCase() === 'a') return 'link'
  switch (controlType) {
    case 'button':
      return 'button'
    case 'checkbox':
      return (attrs.get('type') ?? '').toLowerCase() === 'radio' ? 'radio' : 'checkbox'
    case 'richtext':
      return 'textbox'
    case 'select':
      return 'combobox'
    case 'form':
      return 'form'
    case 'input':
      return (attrs.get('type') ?? 'text').toLowerCase() === 'search' ? 'searchbox' : 'textbox'
    default:
      return undefined
  }
}

/** Stable selector: data-testid -> role+name -> formControlName/id/name -> text -> structural (tag plus its static classes, a CSS locator). */
function ngSelector(tag: string, attrs: Map<string, string>, controlType: string, text: string | undefined): ControlSelector {
  const testid = attrs.get('data-testid') ?? attrs.get('data-test-id')
  if (testid !== undefined) return { strategy: 'testid', value: testid }
  const role = ngRole(tag, attrs, controlType)
  const accName = attrs.get('aria-label') ?? attrs.get('placeholder') ?? (text !== undefined && text.length > 0 ? text : undefined) ?? attrs.get('name')
  if (role !== undefined && accName !== undefined) return { strategy: 'role-name', value: `${role}|${accName}` }
  const label = attrs.get('formControlName') ?? attrs.get('id') ?? attrs.get('name')
  if (label !== undefined) return { strategy: 'label', value: label }
  if (text !== undefined && text.length > 0) return { strategy: 'text', value: text }
  const classes = (attrs.get('class') ?? '').split(/\s+/).filter((c) => c.length > 0 && !c.includes('{{'))
  return { strategy: 'structural', value: [tag.toLowerCase(), ...classes].join('.') }
}

/** Input constraints (type/required/pattern) for a field control. */
function ngInput(attrs: Map<string, string>, controlType: string): ControlInput | undefined {
  if (!['input', 'checkbox', 'richtext', 'select'].includes(controlType)) return undefined
  const type = attrs.get('type')
  const pattern = attrs.get('pattern')
  const required = attrs.has('required')
  if (type === undefined && pattern === undefined && !required) return undefined
  return { ...(type !== undefined ? { type } : {}), ...(required ? { required: true } : {}), ...(pattern !== undefined ? { pattern } : {}) }
}

/** The static text of an element, including text nested in child elements. */
function staticControlText(children: TmplAstNode[]): string | undefined {
  const parts: string[] = []
  for (const child of children) {
    if (child instanceof TmplAstText) parts.push(child.value)
    else if (child instanceof TmplAstElement) {
      const childText = staticControlText(child.children)
      if (childText === undefined) return undefined
      parts.push(childText)
    } else return undefined
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/** Parse interactive controls out of a component's Angular template, including link-only controls. */
export function parseControls(sf: SourceFile): NgControl[] {
  const tpl = inlineTemplate(sf)
  if (!tpl) return []
  const out: NgControl[] = []
  for (const element of parsedTemplate(tpl.text).elements) {
    if (!(element instanceof TmplAstElement)) continue
    const tag = element.name
    const attrs = new Map(element.attributes.map((a) => [a.name, a.value]))
    const events = controlEvents(element)
    const controlType = ngControlType(element, attrs, events)
    if (controlType === null) continue
    const index = element.startSourceSpan.start.offset
    const text = element.endSourceSpan ? staticControlText(element.children) || undefined : undefined
    out.push({ tag, element, controlType, index, attrs, text, events: [...new Set(events.map((e) => e.name))], handlers: controlHandlers(events), unreadBindings: controlBindingsUnread(element), selector: ngSelector(tag, attrs, controlType, text), input: ngInput(attrs, controlType) })
  }
  return out
}

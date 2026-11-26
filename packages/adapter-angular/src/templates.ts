// Component template reading for the Angular adapter: pull a component's template
// text from an inline `@Component({ template })` string or an external
// `templateUrl` sibling, carrying the witness position (a `.ts` offset for inline
// templates, or the html file path for external ones).

import { Node } from 'ts-morph'
import type { ClassDeclaration, SourceFile } from 'ts-morph'
import { literalProp, resolveTemplatePath, readExternalTemplate, templateOwnerIn, isPackageExport, metadataObject } from './resolve'

/** A component's template text, with the witness position: an offset into `sf`, or an external HTML file path. */
export interface ComponentTemplate {
  text: string
  start: number
  externalFile?: string
}

/**
 * Read a component's template, from an inline `@Component({ template })` string
 * or, failing that, an external `templateUrl: './x.html'` sibling resolved
 * relative to the component file. Inline templates carry their `.ts` offset;
 * external ones carry the html file path so witnesses point at the real source.
 * The template is that of `cls` when it is given or being read
 * ({@link readingTemplateOf} in resolve.ts), else of the first component of the file.
 */
export function inlineTemplate(sf: SourceFile, cls?: ClassDeclaration): ComponentTemplate | null {
  const only = cls ?? templateOwnerIn(sf)
  for (const candidate of only ? [only] : sf.getClasses()) {
    for (const dec of candidate.getDecorators()) {
      if (!isPackageExport(dec.getCallExpression()?.getExpression() ?? dec.getNameNode(), '@angular/core', 'Component')) continue
      const arg = metadataObject(dec.getArguments()[0])
      if (!arg) continue
      const inline = literalProp(arg, 'template')
      if (inline !== null) {
        const prop = arg.getProperty('template')
        const init = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined
        return { text: inline, start: init ? init.getStart() : arg.getStart() }
      }
      const url = literalProp(arg, 'templateUrl')
      if (url !== null) {
        const html = readExternalTemplate(sf, url)
        if (html !== null) return { text: html, start: 0, externalFile: resolveTemplatePath(sf, url) }
      }
    }
  }
  return null
}

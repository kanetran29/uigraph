import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'
import { validateGraphShape } from '@ui-graph/core'

/*
 * An edge's guard field is the guard texts of the levels a navigation passes, joined. A deep
 * chain under a route table the program changes at run time repeats one unread text per level,
 * which on PeerTube passed the store's field limit, so the CLI refused the whole graph.
 */

const IMPORTS = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'\n`
const leaf = (n: string, tpl = `<p>${n}</p>`) => `${IMPORTS}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class ${n} {}`

/** A route table changed at run time whose screen `/l0/.../l59` sits 60 levels deep, and a link to it from A. */
function deepApp(): Record<string, string> {
  let child = `{ path: 'end', component: B }`
  for (let i = 59; i >= 0; i--) child = `{ path: 'l${i}', children: [${child}] }`
  const deep = Array.from({ length: 60 }, (_, i) => `l${i}`).join('/')
  return {
    '/app/a.ts': leaf('A', `<a routerLink="/${deep}/end">deep</a>`),
    '/app/b.ts': leaf('B'),
    '/app/app.routes.ts': `import { A } from './a'\nimport { B } from './b'\nexport const routes: any[] = [ { path: 'a', component: A }, ${child} ]\nroutes.push({ path: 'x', component: A })`,
  }
}

describe('the guard field of an edge stays within the store limit', () => {
  it('fits a chain of repeated unread guard texts into the field, so the store accepts the graph', () => {
    const p = new Project({ useInMemoryFileSystem: true })
    for (const [k, v] of Object.entries(deepApp())) p.createSourceFile(k, v)
    const { graph } = extractGraph(p, '/app', { attribution: true })
    expect(graph.edges.some((e) => e.guard)).toBe(true)
    expect(validateGraphShape(graph)).toEqual([])
  })
})

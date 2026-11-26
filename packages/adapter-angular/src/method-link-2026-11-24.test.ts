import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

const IMPORTS = `import { Component } from '@angular/core'\nimport { RouterLink } from '@angular/router'\n`

/** A standalone component `n` with the given template, class body and text before the body (an `extends` clause). */
const leaf = (n: string, tpl = `<p>${n}</p>`, body = '', heritage = '') => `${IMPORTS}@Component({ selector: 'x-${n.toLowerCase()}', standalone: true, imports: [RouterLink], template: \`${tpl}\` })\nexport class ${n} ${heritage}{ ${body} }`
const ROUTES = `import { A } from './a'\nimport { B } from './b'\nexport const routes = [ { path: 'a', component: A }, { path: 'b', component: B }, { path: 'c/:name', component: B }, { path: 'c/:name/edit', component: B } ]`

/** The edges of an application whose screen `a` has the template `tpl` and class body `body`, with the files `extra` beside it or in its place, as `from -> to modality`, each end named by its route or else its kind. */
function edgesOf(tpl: string, body: string, extra: Record<string, string> = {}): string[] {
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries({ '/app/app.routes.ts': ROUTES, '/app/b.ts': leaf('B'), '/app/a.ts': leaf('A', tpl, body), ...extra })) p.createSourceFile(k, v)
  const { graph } = extractGraph(p, '/app', { attribution: true })
  const name = new Map(graph.nodes.map((n) => [n.id, n.route ?? n.kind]))
  return graph.edges.map((e) => `${name.get(e.from)} -> ${name.get(e.to)} ${e.modality}`).sort()
}

const HOLE_EDGE = ['/a -> /c/:name may']

describe('F1: a link bound to a method is read through its single return expression as the binding reads that expression', () => {
  it('M4c control: the commands array written in the binding is the pattern /c/:name, at may', () => {
    expect(edgesOf(`<a [routerLink]="['/c', ch.name]">x</a>`, 'ch: any')).toEqual(HOLE_EDGE)
  })
  it('M4: a method returning a commands array whose second command is its parameter reads the same pattern', () => {
    expect(edgesOf('<a [routerLink]="getLink(c)">x</a>', `c: any; getLink(ch: any) { return [ '/c', ch.nameWithHost ] }`)).toEqual(HOLE_EDGE)
  })
  it('M4b: a method returning a commands array whose second command is a field of the component reads the same pattern', () => {
    expect(edgesOf('<a [routerLink]="getLink()">x</a>', `ch: any; getLink() { return [ '/c', this.ch.name ] }`)).toEqual(HOLE_EDGE)
  })
  it('a parameter that shares its name with a constant field stays a hole: in the method the name is the parameter', () => {
    expect(edgesOf('<a [routerLink]="getLink(\'x\')">x</a>', `seg = 'edit'; getLink(seg: string) { return [ '/c', seg ] }`)).toEqual(HOLE_EDGE)
  })
  it('M6: a method with a guard clause before its return has no single return expression, so the target stays dynamic', () => {
    const edges = edgesOf('<a [routerLink]="getLink()">x</a>', `ch: any; getLink() { if (!this.ch) return null\n return [ '/c', this.ch.name ] }`)
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatch(/^\/a -> unknown /)
  })
})

describe('F5: a write through `this` reaches only instances of the class it is written in (G20, the `this` type is bounded by its class)', () => {
  const LINK = '<a [routerLink]="getUrl()">x</a>'
  const GET = `getUrl() { return '/b' }`
  const KEYED = 'load(o: Record<string, unknown>) { for (const k of Object.keys(o)) (this as any)[k] = o[k] }'
  it('PeerTube Q1: a keyed write through `this` in an unrelated class leaves the method read, so the link is /b at must', () => {
    expect(edgesOf(LINK, GET, { '/app/model.ts': `export class Model { name = ''; ${KEYED} }` })).toEqual(['/a -> /b must'])
  })
  it('control: the same write in the component itself may replace the method, so the target stays dynamic', () => {
    expect(edgesOf(LINK, `${GET}; ${KEYED}`)).toEqual([expect.stringMatching(/^\/a -> unknown /)])
  })
  it('control: the same write in a base class of the component reaches it, so the target stays dynamic', () => {
    const a = `import { Base } from './base'\n${leaf('A', LINK, GET, 'extends Base ')}`
    expect(edgesOf(LINK, GET, { '/app/a.ts': a, '/app/base.ts': `export class Base { ${KEYED} }` })).toEqual([expect.stringMatching(/^\/a -> unknown /)])
  })
  it('control: a keyed write through an unconstrained type parameter may reach any class, so the target stays dynamic', () => {
    expect(edgesOf(LINK, GET, { '/app/put.ts': 'export function put<T>(o: T, k: string, v: unknown) { (o as any)[k] = v }' })).toEqual([expect.stringMatching(/^\/a -> unknown /)])
  })
})

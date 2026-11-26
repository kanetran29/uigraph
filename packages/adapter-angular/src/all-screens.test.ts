import { afterEach, describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import { extractGraph } from './extract'

/*
 * The all-screens level (UIGRAPH_SCOPE_LAYERS=all): the ceiling the ablation measures beside the
 * ladder. It is the full analysis, and every navigation the reader reads but no rule places goes
 * to the shell, which every screen is a member of. Unset, or at any other value, nothing changes.
 */

const IMPORTS = `import { Component, Injectable } from '@angular/core'\nimport { Router } from '@angular/router'\n`
const FILES: Record<string, string> = {
  '/app/app.routes.ts': `import { A } from './a'\nexport const routes = [ { path: 'home', component: A } ]`,
  '/app/a.ts': `${IMPORTS}@Component({ selector: 'x-a', standalone: true, template: '<p>a</p>' })\nexport class A {}`,
  '/app/orphan.service.ts': `${IMPORTS}@Injectable({ providedIn: 'root' })\nexport class Orphan { constructor(private router: Router) {} go() { this.router.navigate(['/home']) } }`,
  '/app/stray.ts': `${IMPORTS}@Component({ selector: 'x-stray', standalone: true, template: '<p>s</p>' })\nexport class Stray { constructor(private router: Router) {} ngOnInit() { this.router.navigate(['/home']) } }`,
}

/** The `from -> to` lines of the edges to /home whose witnesses cite `file`, at scope level `layers`. */
function cited(layers: string | undefined, file: string): string[] {
  if (layers === undefined) delete process.env.UIGRAPH_SCOPE_LAYERS
  else process.env.UIGRAPH_SCOPE_LAYERS = layers
  const p = new Project({ useInMemoryFileSystem: true })
  for (const [k, v] of Object.entries(FILES)) p.createSourceFile(k, v)
  const { graph } = extractGraph(p, '/app', { attribution: true })
  return graph.edges
    .filter((e) => e.to === 'n_home' && [e.witness, ...(e.mergedWitnesses ?? [])].some((w) => w?.file === file))
    .map((e) => `${e.from} -> ${e.to} ${e.modality}`)
}

describe('the all-screens level', () => {
  afterEach(() => { delete process.env.UIGRAPH_SCOPE_LAYERS })
  it('(control) the full analysis leaves a service nothing injects unplaced and a component no route renders at its own origin', () => {
    expect(cited(undefined, 'orphan.service.ts')).toEqual([])
    expect(cited(undefined, 'stray.ts').every((e) => e.startsWith('o_Stray'))).toBe(true)
    expect(cited(undefined, 'stray.ts').length).toBeGreaterThan(0)
  })
  it('places both at the shell, at may', () => {
    expect(cited('all', 'orphan.service.ts')).toEqual(['n_scope_shell -> n_home may'])
    expect(cited('all', 'stray.ts')).toEqual(['n_scope_shell -> n_home may'])
  })
})

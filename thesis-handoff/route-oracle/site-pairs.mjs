import { scopeMembers } from '@ui-graph/core'

/**
 * The (site, screen) pairs a graph asserts: one per source construct, per screen it fires from. A
 * site is `file:line` of a static witness; a screen is a node with a route that starts with `/`.
 * An edge from a scope node counts once for each screen of the scope. Returns the pairs
 * (`site NUL screen`), the screens each site is placed on, and the counts the ablation table
 * prints.
 */
export function pairsOfGraph(g) {
  const byId = new Map(g.nodes.map((n) => [n.id, n]))
  const screens = new Set(g.nodes
    .filter((n) => n.kind === 'screen' && typeof n.route === 'string' && n.route.startsWith('/'))
    .map((n) => n.id))
  const pairs = new Set()
  const sites = new Set()
  const siteScreens = new Map()
  for (const e of g.edges) {
    const from = byId.get(e.from)
    if (!from) continue
    const srcs = (from.kind === 'scope' ? scopeMembers(g, from) : [e.from]).filter((s) => screens.has(s))
    if (!srcs.length) continue
    for (const w of [e.witness, ...(e.mergedWitnesses || [])]) {
      if (!w || w.source !== 'static' || !w.file) continue
      const site = `${w.file}:${w.loc?.line ?? '?'}`
      sites.add(site)
      if (!siteScreens.has(site)) siteScreens.set(site, new Set())
      for (const s of srcs) { pairs.add(`${site}\u0000${s}`); siteScreens.get(site).add(s) }
    }
  }
  return { pairs, sites, siteScreens, screens: screens.size, edges: g.edges.length, nodes: g.nodes.length }
}

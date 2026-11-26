#!/usr/bin/env node
// Why does a construct that was lost to attribution stay lost after attribution?
// For each such construct: was its owner component given a scope, and does its target
// resolve to a node in the graph?
// Usage: node diagnose-attribution.mjs <appDir> <after-L.json> <before-L.json> <uigraph.db>
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pairsOfGraph } from './site-pairs.mjs'
import { outcomeOf, serviceReason } from './rq3-figures.mjs'
// The adapter is imported from source, resolved beside this script, so the tool does not
// depend on a build existing at a path from one machine. Run it under tsx.
const ADP = process.env.UIGRAPH_ADAPTER ||
  path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../packages/adapter-angular/src/index.ts')
const { buildProject, attributeScopes, collectRoutes } = await import(ADP)
const [appDir, afterL, beforeL, dbp] = process.argv.slice(2)
const project = buildProject(path.resolve(appDir))
const routes = collectRoutes(project)
const sc = attributeScopes(project.getSourceFiles(), routes)
const after = new Map(JSON.parse(fs.readFileSync(afterL, 'utf8')).rows.map((r) => [r.at, r]))
const before = JSON.parse(fs.readFileSync(beforeL, 'utf8')).rows
const g = JSON.parse(new DatabaseSync(dbp).prepare("select json from docs where key='graph'").get().json)
const placement = pairsOfGraph(g)
const routesSet = g.nodes.filter((n) => n.route).map((n) => n.route.split('/').filter(Boolean))
const resolves = (t) => {
  const lits = [...t.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2])
  const raw = t.trim().startsWith('[') ? lits.join('/') : t.trim().replace(/^\//, '')
  const want = raw.split('/').filter(Boolean)
  if (!t.trim().startsWith('[') && /[{}()]/.test(t)) return 'dynamic'
  if (t.trim().startsWith('[') && lits.length === 0) return 'dynamic'
  return routesSet.some((h) => want.every((s, i) => h[i] === s || (h[i] || '').startsWith(':'))) ? 'resolves' : 'target-missing'
}
// _byClass counts each classified construct by the class the ledger gives it after attribution, and
// _serviceWidth the number of screens each recovered service-class construct is placed on, so that
// compare.mjs can check the table against the ledgers and state how wide the recovered ones are.
const tally = { _byClass: { dynamic: 0, unplaced: 0, lost: 0 }, _serviceWidth: { screens: placement.screens, recovered: [] } }
for (const r of before) {
  if (!/^ATTRIBUTION/.test(r.cls)) continue
  const a = after.get(r.at)
  if (/^CONVERTED/.test(a?.cls)) {
    if (r.cls === 'ATTRIBUTION_SERVICE') tally._serviceWidth.recovered.push(placement.siteScreens.get(r.at)?.size ?? 0)
    continue
  }
  const owner = r.owner && path.resolve(appDir, r.owner)
  let why
  if (r.cls === 'ATTRIBUTION_SERVICE') why = serviceReason(a?.cls)
  else if (!sc.screensOf.has(owner) && !sc.shell.has(owner) && !sc.indirectShell?.has(owner)) why = 'no scope: component not reached from any route component or shell'
  else why = `scoped; target ${resolves(r.target)}`
  tally[why] = (tally[why] || 0) + 1
  tally._byClass[outcomeOf(a?.cls)] += 1
}
console.log(JSON.stringify(tally)); if (process.argv[6]) fs.writeFileSync(process.argv[6], JSON.stringify(tally))

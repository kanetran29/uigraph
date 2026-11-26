/**
 * Fourth pass (post hoc, 24 Nov 2026): the head-to-head re-scored on the final extractor's graphs, the
 * third pass (results-v3/, extractor a9d29df) staying the primary result.
 *
 * Their pairs are formed exactly as in the third pass (pairs.mjs with results-v3/route-decls.json and the
 * mount rule); ours come from the final graphs, read where pairs.mjs reads them. The new strata are those
 * of pairs.mjs: both, theirs only, ours only, the last read in two parts by the shell above SPLIT pairs.
 * Each new stratum is post-stratified by where its pairs stood in the third pass, as v3.mjs did: a
 * third-pass part (both, theirs, ours, oursShell, oursOther, oursMoved) whose seeded sample still has a
 * pair in this stratum forms a part "<stratum>/<third-pass part>", whose third-pass readings carry over;
 * every other pair (new to the pool, or from a third-pass part none of whose sampled pairs is here)
 * forms the part "<stratum>/fresh". Each part is topped up to CAP readings, or read in full when smaller,
 * by a draw with the fixed seed over the sorted list of its pairs not carried over. A drawn pair
 * read in an earlier pass keeps that reading (as in the second pass); the others form the blind list.
 *
 * The third pass's pool is rebuilt from the a9d29df graphs in --old and checked against
 * results-v3/strata.json and the labels of results-v3/reading.json; any difference stops the script.
 *
 * Usage: node v4.mjs --work <work dir> --old results-v4/graphs-a9d29df --out results-v4
 * Writes strata.json, reading.json (the whole sample, labelled by part), reading-todo.json (the pairs
 * to read, blind: app, pair, every cited site) and parts.txt (per part: size, carried, drawn, to read).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { norm } from '../../e2e-nav/score.mjs'
import { sample } from '../adjudication-input.mjs'
import { CAP, SEED, SPLIT, ourPairs, theirPairs } from './pairs.mjs'

const route = (r) => '/' + String(r).split('/').filter(Boolean).join('/')
const wild = (r) => r.split('/').some((s) => s === '**' || s === '*')
const key = (s, t) => `${norm(s)}\u0000${norm(t)}`
const gz = (f) => JSON.parse(gunzipSync(readFileSync(f)).toString())

/**
 * Their pair keys as the second pass formed them, before the third pass's mount rule (pairs.mjs at
 * results-v2): needed only to tell which of mifos's third-pass only-ours pairs formed its "oursMoved" part.
 */
function secondPassKeys(workflows, routes, decls) {
  // ponytail: copy of theirPairs's mount lookup and loop minus the mount rule; pairs.mjs stays untouched (v1-v3 frozen).
  const mounts = (r) => {
    const ms = decls && r.origin ? decls[`${r.origin.file}:${r.origin.startLine}`] : undefined
    if (!ms || ms.length === 0) return [route(r.fullPath)]
    const own = norm(route(r.fullPath))
    const same = ms.filter((x) => norm(route(x)) === own)
    if (same.length) return same.map(route)
    const tail = ms.filter((x) => norm(route(x)).endsWith(own))
    return (tail.length ? tail : ms).map(route)
  }
  const paths = new Map(routes.map((r) => [r.id, mounts(r)]))
  const out = new Set()
  for (const w of workflows) {
    const navigates = (w.steps ?? []).some((x) => x.kind === 'WIDGET_NAVIGATES_ROUTE' || x.kind === 'COMPONENT_NAVIGATES_ROUTE')
    if (!navigates || w.meta?.unresolvedTargets?.length) continue
    for (const t of paths.get(w.terminalNodeId) ?? [])
      for (const id of w.startRouteIds ?? [])
        for (const s of paths.get(id) ?? []) if (!wild(t) && !wild(s) && norm(s) !== norm(t)) out.add(key(s, t))
  }
  return out
}

/** Every reading of an earlier pass, by application and pair key, keeping the pair's spelling there. */
function priorReadings(here) {
  const out = new Map()
  for (const f of ['results/raw.json', 'results-v2/raw-new.json']) {
    const raw = JSON.parse(readFileSync(join(here, f), 'utf8'))
    for (const x of (raw.result ?? raw).readers) out.set(`${x.slug}\u0000${key(x.from, x.to)}`, { from: x.from, to: x.to })
  }
  return out
}

/** Builds the fourth pass's strata, sample and blind reading list for every application of apps.txt. */
function main() {
  const a = {}
  for (let i = 2; i < process.argv.length; i += 2) a[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
  const here = new URL('.', import.meta.url).pathname
  const decls = JSON.parse(readFileSync(join(here, 'results-v3', 'route-decls.json'), 'utf8'))
  const v3strata = JSON.parse(readFileSync(join(here, 'results-v3', 'strata.json'), 'utf8'))
  const v3reading = JSON.parse(readFileSync(join(here, 'results-v3', 'reading.json'), 'utf8'))
  const prior = priorReadings(here)
  const strata = {}, reading = {}, todo = {}
  const table = ['app'.padEnd(26) + 'part'.padEnd(28) + 'size'.padStart(8) + 'carried'.padStart(9) + 'drawn'.padStart(7) + 'earlier'.padStart(9) + 'toRead'.padStart(8)]
  for (const line of readFileSync(join(here, 'apps.txt'), 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const [slug, dir] = line.split(/\s+/)
    const appDir = join(a.work, dir)
    const t = join(a.work, 'rima', 'theirs', slug)
    const wf = JSON.parse(readFileSync(join(t, 'a2-workflows.json'), 'utf8')).workflows
    const routes = JSON.parse(readFileSync(join(t, 'json', 'routes.json'), 'utf8')).routes
    const theirs = theirPairs(wf, routes, appDir, decls[slug] ?? null)
    const final = join(here, '..', 'graphs-repaired', `${slug}.full.json.gz`)
    const ours = ourPairs(existsSync(final) ? gz(final) : JSON.parse(new DatabaseSync(join(appDir, 'uigraph.db')).prepare("select json from docs where key='graph'").get().json))
    const old = ourPairs(gz(join(a.old, `${slug}.json.gz`)))

    // The third pass's part of a pair: its stratum, the only-ours one split as results-v3/strata.json splits it.
    const v3 = v3strata[slug]
    const moved = v3.oursParts?.some(([n]) => n === 'oursMoved') ? secondPassKeys(wf, routes, decls[slug]) : null
    const v3part = (k) => {
      if (theirs.has(k)) return old.has(k) ? 'both' : 'theirs'
      if (!old.has(k)) return null
      if (moved?.has(k)) return 'oursMoved'
      return v3.oursShell === undefined ? 'ours' : old.get(k).shellOnly ? 'oursShell' : 'oursOther'
    }
    const sizes = {}
    for (const k of new Set([...theirs.keys(), ...old.keys()])) sizes[v3part(k)] = (sizes[v3part(k)] ?? 0) + 1
    const want = { both: v3.both, theirs: v3.theirsOnly, ...Object.fromEntries(v3.oursParts ?? (v3.oursShell === undefined ? [['ours', v3.oursOnly]] : [['oursShell', v3.oursShell], ['oursOther', v3.oursOther]])) }
    for (const [p, n] of Object.entries(want)) if ((sizes[p] ?? 0) !== n) throw new Error(`${slug}: third-pass part ${p} rebuilt with ${sizes[p] ?? 0} pairs, results-v3 has ${n}`)
    const carried = new Map()
    for (const p of v3reading[slug].pairs) {
      const k = key(p.from, p.to)
      if (v3part(k) !== p.stratum) throw new Error(`${slug}: ${p.from} -> ${p.to} is labelled ${p.stratum} in results-v3 but rebuilt as ${v3part(k)}`)
      carried.set(k, p)
    }

    // The new strata, as pairs.mjs forms them from the final graph.
    const pool = new Map()
    for (const [k, p] of theirs) pool.set(k, { from: p.from, to: p.to, sites: new Set([...p.sites, ...(ours.get(k)?.sites ?? [])]), stratum: ours.has(k) ? 'both' : 'theirs' })
    const oursOnly = [...ours].filter(([k]) => !theirs.has(k))
    const split = oursOnly.length > SPLIT
    for (const [k, p] of oursOnly) pool.set(k, { from: p.from, to: p.to, sites: p.sites, stratum: split ? (p.shellOnly ? 'oursShell' : 'oursOther') : 'ours' })
    const count = (s) => [...pool.values()].filter((p) => p.stratum === s).length
    strata[slug] = { both: count('both'), theirsOnly: count('theirs'), oursOnly: oursOnly.length, theirs: theirs.size, ours: ours.size }
    if (split) Object.assign(strata[slug], { oursShell: count('oursShell'), oursOther: count('oursOther') })

    // Post-stratify: a third-pass part keeps its own part where one of its sampled pairs stayed in the stratum.
    const kept = new Set([...carried.keys()].filter((k) => pool.has(k)).map((k) => `${pool.get(k).stratum}/${v3part(k)}`))
    const parts = new Map()
    for (const [k, p] of pool) {
      const name = kept.has(`${p.stratum}/${v3part(k)}`) ? `${p.stratum}/${v3part(k)}` : `${p.stratum}/fresh`
      if (!parts.has(name)) parts.set(name, [])
      parts.get(name).push({ k, ...p })
    }
    const pairs = [], toRead = []
    for (const name of [...parts.keys()].sort()) {
      const members = parts.get(name)
      const have = members.filter((p) => carried.has(p.k))
      const rest = members.filter((p) => !carried.has(p.k))
      const need = Math.min(CAP, members.length) - have.length
      const drawn = need > 0 ? sample(rest, need, SEED) : []
      let earlier = 0
      for (const p of have) pairs.push({ from: carried.get(p.k).from, to: carried.get(p.k).to, sites: [...p.sites].sort(), stratum: name })
      for (const p of drawn) {
        const r = prior.get(`${slug}\u0000${p.k}`)
        if (r) earlier++
        else toRead.push({ from: p.from, to: p.to, sites: [...p.sites].sort() })
        pairs.push({ from: r?.from ?? p.from, to: r?.to ?? p.to, sites: [...p.sites].sort(), stratum: name })
      }
      table.push(slug.padEnd(26) + name.padEnd(28) + String(members.length).padStart(8) + String(have.length).padStart(9) + String(drawn.length).padStart(7) + String(earlier).padStart(9) + String(drawn.length - earlier).padStart(8))
    }
    const listOf = (s) => [...parts.keys()].filter((n) => n.startsWith(`${s}/`)).sort().map((n) => [n, parts.get(n).length])
    Object.assign(strata[slug], { bothParts: listOf('both'), theirsParts: listOf('theirs'), oursParts: [...listOf('ours'), ...listOf('oursShell'), ...listOf('oursOther')] })
    const dropped = [...carried.keys()].filter((k) => !pool.has(k)).length
    if (dropped) table.push(slug.padEnd(26) + '(carried, left the pool)'.padEnd(36) + String(dropped).padStart(9))
    const byPair = (x, y) => `${x.from} ${x.to}`.localeCompare(`${y.from} ${y.to}`)
    reading[slug] = { appDir, pairs: pairs.sort(byPair) }
    if (toRead.length) todo[slug] = { appDir, pairs: toRead.sort(byPair) }
    console.log(slug.padEnd(26), JSON.stringify({ ...strata[slug], bothParts: undefined, theirsParts: undefined, oursParts: undefined }), 'to read', toRead.length)
  }
  const total = (f) => Object.values(f).reduce((x, v) => x + v.pairs.length, 0)
  table.push(`sample ${total(reading)} pairs, of which ${total(todo)} to read blind`)
  writeFileSync(join(a.out, 'strata.json'), JSON.stringify(strata, null, 1) + '\n')
  writeFileSync(join(a.out, 'reading.json'), JSON.stringify(reading, null, 1) + '\n')
  writeFileSync(join(a.out, 'reading-todo.json'), JSON.stringify(todo, null, 1) + '\n')
  writeFileSync(join(a.out, 'parts.txt'), table.join('\n') + '\n')
  console.log(table.join('\n'))
}

main()

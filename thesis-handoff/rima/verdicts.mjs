/**
 * Merges the source readings M3 and M4 (a reader's verdict per pair, overridden
 * by the final gate's where the gate re-checked it) and writes the counts as LaTeX macros.
 *
 * Usage: node verdicts.mjs --raw a.json[,b.json:slug] --input adjudication-input.json --out adjudication.json --causes spurious-causes.json --corrections corrections.json --results results.json --gt <gt dir> --graphs <frozen graphs dir> --tex out.tex
 * Each raw file is a workflow result { readers: [...], gate: [{ items }] | { items } }; a ':slug' suffix
 * names the subject of a file whose items carry none.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { referencePairs } from './score.mjs'
import { edgesByPair } from './adjudication-input.mjs'
import { norm } from '../e2e-nav/score.mjs'
import { wilson } from './head2head/score.mjs'

const key = (x) => [x.slug, x.kind, x.from, x.to].join('\u0000')

/**
 * Returns one final verdict per input pair: the gate's when the gate re-checked the pair, else the
 * reader's. `runs` are { slug?, readers, gateItems }; a run without slugs on its items supplies one.
 * Throws when a pair of `input` has no reading, so a dropped batch cannot pass unnoticed.
 */
export function merge(runs, input) {
  const readers = new Map()
  const gate = new Map()
  for (const r of runs) {
    for (const x of r.readers) readers.set(key({ slug: r.slug, ...x }), { slug: r.slug, ...x })
    for (const x of r.gateItems) gate.set(key({ slug: r.slug, kind: 'extra', ...x }), { slug: r.slug, kind: 'extra', ...x })
  }
  const out = []
  for (const [slug, v] of Object.entries(input))
    for (const p of [...v.misses.map((m) => ({ ...m, kind: 'miss' })), ...v.extras.map((x) => ({ ...x, kind: 'extra' }))]) {
      const k = key({ slug, kind: p.kind, from: p.from, to: p.to })
      const r = readers.get(k)
      if (!r) throw new Error(`no reading for ${slug} ${p.kind} ${p.from} -> ${p.to}`)
      const g = gate.get(k)
      out.push({ slug, kind: p.kind, from: p.from, to: p.to, top: p.top ?? null, readerVerdict: r.verdict, verdict: g ? g.verdict : r.verdict, gated: !!g, site: g ? g.site : r.site, reason: g ? g.reason : r.reason })
    }
  return out
}

/**
 * Replaces the verdict, site and reason of each pair named in `corrections` (keys "slug kind from to"),
 * marking it corrected ('verdict' when the verdict changes, 'site' when only the evidence does).
 * Throws on a key that names no pair.
 */
export function applyCorrections(final, corrections) {
  for (const [k, c] of Object.entries(corrections)) {
    if (k.startsWith('_')) continue
    const x = final.find((y) => `${y.slug} ${y.kind} ${y.from} ${y.to}` === k)
    if (!x) throw new Error(`correction for an unknown pair: ${k}`)
    Object.assign(x, { corrected: x.verdict !== c.verdict ? 'verdict' : 'site', verdict: c.verdict, site: c.site, reason: c.reason })
  }
  return final
}

/**
 * The must tier on the frozen graphs of the subjects, `graphs` being { slug: graph }: the must edges,
 * their distinct witness sites, the subjects holding one, the distinct pairs they support, and among the read extra pairs of `final`
 * those a must edge supports, how many were read and how many judged real.
 */
export function mustTier(graphs, final) {
  const sites = new Set()
  let edges = 0, subjects = 0, pairs = 0, read = 0, real = 0
  for (const [slug, g] of Object.entries(graphs)) {
    const must = g.edges.filter((e) => e.modality === 'must')
    if (must.length) subjects++
    edges += must.length
    for (const e of must) sites.add(`${slug}\u0000${e.witness?.file}:${e.witness?.loc?.line}`)
    const byPair = edgesByPair(g)
    for (const es of byPair.values()) if (es.some((e) => e.modality === 'must')) pairs++
    for (const x of final.filter((y) => y.slug === slug && y.kind === 'extra')) {
      if (!(byPair.get(`${norm(x.from)}\u0000${norm(x.to)}`) ?? []).some((e) => e.modality === 'must')) continue
      read++
      if (x.verdict === 'real') real++
    }
  }
  return { edges, sites: sites.size, subjects, pairs, read, real }
}

/**
 * Bounds on the share of real pairs among ALL the extra pairs of the subjects, from the pairs read.
 * A subject read in full (as many readings as pairs) is exact; a subject whose pairs were sampled
 * (seeded draw of the per-subject cap) gets its size times a Wilson 95 % interval of the real
 * readings, the way head2head/score.mjs bounds a stratum. The subjects' bounds are summed, so they
 * are conservative, not a joint interval. An unclear reading counts as not real. Throws for a subject
 * with more readings than pairs or none read of a non-empty subject, where no bound is defined.
 * Returns the population and the low and high shares, as fractions.
 */
export function realShareBounds(input, final) {
  let low = 0, high = 0, population = 0
  for (const [slug, v] of Object.entries(input)) {
    const read = final.filter((x) => x.slug === slug && x.kind === 'extra')
    const size = v.extrasTotal
    if (read.length > size) throw new Error(`${slug}: ${read.length} readings of ${size} pairs; more readings than pairs`)
    if (size > 0 && read.length === 0) throw new Error(`${slug}: no reading of its ${size} pairs`)
    const real = read.filter((x) => x.verdict === 'real').length
    population += size
    if (read.length === size) { low += real; high += real; continue }
    const [lo, hi] = wilson(real, read.length)
    low += size * lo; high += size * hi
  }
  return { population, low: low / population, high: high / population }
}

/** Reads every raw workflow result into runs for merge(). */
function runsOf(files) {
  return files.map((spec) => {
    const [f, slug] = spec.split(':')
    const d = JSON.parse(readFileSync(f, 'utf8'))
    const gates = Array.isArray(d.gate) ? d.gate : [d.gate]
    return { slug, readers: d.readers, gateItems: gates.flatMap((g) => g?.items ?? []) }
  })
}

/** Merges the raw files given and writes adjudication.json and the macros. */
function main() {
  const a = {}
  for (let i = 2; i < process.argv.length; i += 2) a[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
  const input = JSON.parse(readFileSync(a.input, 'utf8'))
  const runs = runsOf(a.raw.split(','))
  const final = merge(runs, input)
  // Corrections made after the gate, each with its reason (corrections.json); they are counted apart.
  applyCorrections(final, a.corrections ? JSON.parse(readFileSync(a.corrections, 'utf8')) : {})
  writeFileSync(a.out, JSON.stringify(final, null, 1) + '\n')
  const n = (f) => final.filter(f).length
  const extra = (v) => n((x) => x.kind === 'extra' && x.verdict === v)
  const m = {
    Judged: n((x) => x.kind === 'extra'),
    JudgedReal: extra('real'),
    JudgedSpurious: extra('spurious'),
    JudgedUnclear: extra('unclear'),
    Gated: n((x) => x.gated),
    GateChanged: n((x) => x.gated && !x.corrected && x.verdict !== x.readerVerdict),
    Corrected: n((x) => x.corrected === 'verdict'),
    Recited: n((x) => x.corrected === 'site'),
    Missed: n((x) => x.kind === 'miss'),
    ...Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((c) => ['Miss' + c.toUpperCase(), n((x) => x.kind === 'miss' && x.verdict === c)])),
  }
  // Hand-recorded causes of the spurious pairs; they must name exactly the pairs judged spurious.
  const causes = JSON.parse(readFileSync(a.causes, 'utf8'))
  const spurious = final.filter((x) => x.kind === 'extra' && x.verdict === 'spurious').map((x) => `${x.slug} ${x.from} ${x.to}`).sort()
  const named = Object.keys(causes).filter((k) => !k.startsWith('_')).sort()
  if (spurious.join('|') !== named.join('|')) throw new Error(`spurious-causes.json does not match the spurious pairs: ${spurious.join(', ')}`)
  m.SpuriousAttribution = named.filter((k) => causes[k] === 'attribution').length
  m.SpuriousTarget = named.filter((k) => causes[k] === 'target').length
  // Reference pairs the source shows to be wrong (class e) leave the denominator of the corrected recall.
  const results = JSON.parse(readFileSync(a.results, 'utf8'))
  const wrong = new Set(final.filter((x) => x.kind === 'miss' && x.verdict === 'e').map((x) => `${x.slug} ${x.from} ${x.to}`))
  const pairs = Object.values(results).reduce((s, r) => s + r.pairs, 0)
  m.PairsValid = pairs - wrong.size
  for (const l of ['noattr', 'rooted', 'outlet', 'full']) {
    let hit = 0
    for (const [slug, r] of Object.entries(results)) {
      const missed = new Set(r.levels[l].missed.map((x) => `${slug} ${x.from} ${x.to}`))
      hit += r.levels[l].hit
      for (const w of wrong) if (w.startsWith(slug + ' ') && !missed.has(w)) hit--
    }
    const L = l.charAt(0).toUpperCase() + l.slice(1)
    m['HitValid' + L] = hit
    m['RecallValid' + L] = `${((100 * hit) / m.PairsValid).toFixed(1)}\\,\\%`
  }
  // A spurious pair with a must edge would be a soundness failure of the must tier; the input lists
  // at most six edges per pair, so a pair at the cap could hide one and is refused.
  const edgesOf = (x) => input[x.slug].extras.find((y) => y.from === x.from && y.to === x.to).edges
  const spuriousPairs = final.filter((x) => x.kind === 'extra' && x.verdict === 'spurious')
  if (spuriousPairs.some((x) => edgesOf(x).length >= 6)) throw new Error('a spurious pair lists six edges; its modality cannot be read from the input')
  m.SpuriousMust = spuriousPairs.filter((x) => edgesOf(x).some((e) => e.modality === 'must')).length
  // Real extra pairs whose target no reference pair reaches: destinations the reference does not cover.
  const p = (r) => r.split('/').map((x) => (x.startsWith(':') ? ':_' : x)).join('/')
  const terminals = Object.fromEntries(Object.keys(input).map((slug) => [slug, new Set(referencePairs(JSON.parse(readFileSync(join(a.gt, `${slug}.json`), 'utf8'))).pairs.map(([, t]) => p(t)))]))
  m.RealNewTarget = n((x) => x.kind === 'extra' && x.verdict === 'real' && !terminals[x.slug].has(p(x.to)))
  const bounds = realShareBounds(input, final)
  const pcent = (x) => `${(100 * x).toFixed(1)}\\,\\%`
  m.JudgedRealLow = pcent(bounds.low)
  m.JudgedRealHigh = pcent(bounds.high)
  const macroName = (slug) => slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('')
  for (const slug of Object.keys(input)) {
    const N = macroName(slug)
    m[N + 'Real'] = n((x) => x.slug === slug && x.kind === 'extra' && x.verdict === 'real')
    m[N + 'Spurious'] = n((x) => x.slug === slug && x.kind === 'extra' && x.verdict === 'spurious')
    m[N + 'Judged'] = n((x) => x.slug === slug && x.kind === 'extra')
  }
  const graphs = Object.fromEntries(Object.keys(input).map((slug) => [slug, JSON.parse(gunzipSync(readFileSync(join(a.graphs, `${slug}.full.json.gz`))).toString())]))
  const must = mustTier(graphs, final)
  Object.assign(m, { MustEdges: must.edges, MustSites: must.sites, MustSubjects: must.subjects, MustPairs: must.pairs, MustRead: must.read, MustReal: must.real })
  let tex = '% Generated by rima/verdicts.mjs from the source readings. Do not edit.\n'
  for (const [k, v] of Object.entries(m)) tex += `\\newcommand{\\Rima${k}}{${v}}\n`
  writeFileSync(a.tex, tex)
  console.log(m)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()

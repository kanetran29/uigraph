/**
 * Scores the head-to-head comparison: merges the blind readings (the gate's
 * verdict where it re-read a pair, else the reader's), estimates each stratum's real pairs from its
 * sample, and derives each tool's precision and relative recall per application and pooled over
 * groups of applications. An unclear verdict counts as not real. Writes the result and LaTeX macros.
 *
 * Usage: node score.mjs --reading results/reading.json --strata results/strata.json \
 *          --raw <workflow result json> [--corrections results/corrections.json] --json results/score.json --tex <out.tex> \
 *          [--prefix HHFinal]   (macro name prefix, default HH)
 *          [--causes results-v4/causes.json]   (a cause for each sampled spurious pair of the only-ours strata)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const RIMA = ['posts-users-ui-ng', 'heroes-angular', 'airbus-inventory', 'spring-petclinic-angular', 'ever-traduora', 'angular-jumpstart', 'event-booking-mean']
export const CORPUS = ['realworld', 'alfresco', 'ghostfolio', 'k8sdash', 'bitwarden', 'mifos']
const groups = { Rima: RIMA, Corpus: CORPUS, CorpusNoMifos: CORPUS.filter((x) => x !== 'mifos'), All: [...RIMA, ...CORPUS] }

const key = (slug, from, to) => `${slug}\u0000${from}\u0000${to}`

/**
 * One verdict per sampled pair: the gate's where it re-read the pair, else the reader's. Throws when a
 * sampled pair has no reading, so a dropped batch cannot pass unnoticed.
 */
export function mergeReadings(reading, readers, gateItems, corrections = {}) {
  // A pair read in an earlier pass keeps that reading; `readers` and `gateItems` may join several passes.
  const r = new Map(readers.map((x) => [key(x.slug, x.from, x.to), x]))
  const g = new Map(gateItems.map((x) => [key(x.slug, x.from, x.to), x]))
  // A hand correction (corrections.json, "slug|from|to") takes precedence over both readings.
  const c = new Map(Object.entries(corrections).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [key(...k.split('|')), v]))
  const out = []
  for (const [slug, v] of Object.entries(reading))
    for (const p of v.pairs) {
      const k = key(slug, p.from, p.to)
      const x = c.get(k) ?? g.get(k) ?? r.get(k)
      if (!x) throw new Error(`no reading for ${slug} ${p.from} -> ${p.to}`)
      out.push({ slug, from: p.from, to: p.to, stratum: p.stratum, verdict: x.verdict, gated: g.has(k), corrected: c.has(k), readerVerdict: r.get(k)?.verdict ?? null, site: x.site, reason: x.reason })
    }
  return out
}

/** Wilson 95 % interval of k successes in n trials. */
export function wilson(k, n) {
  if (n === 0) return [0, 1]
  const z = 1.96
  const p = k / n
  const d = 1 + (z * z) / n
  const c = p + (z * z) / (2 * n)
  const h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return [(c - h) / d, (c + h) / d]
}

/**
 * Per stratum of one application: its size, the sample read, the real ones among it and the estimated
 * real pairs; then each tool's pairs, estimated real pairs, precision and relative recall. An unclear
 * verdict counts as not real, or as real with `unclearAsReal` (the sensitivity scenario). Any of the
 * three strata may be given as parts (bothParts, theirsParts, oursParts: [name, size] lists), each
 * estimated from the readings labelled with its name.
 */
export function scoreApp(strata, verdicts, { unclearAsReal = false } = {}) {
  const st = {}
  // An only-ours stratum split in two (oursShell, oursOther) is estimated part by part.
  const ourParts = strata.oursParts ?? (strata.oursShell !== undefined ? [['oursShell', strata.oursShell], ['oursOther', strata.oursOther]] : [['ours', strata.oursOnly]])
  const bothParts = strata.bothParts ?? [['both', strata.both]]
  const theirParts = strata.theirsParts ?? [['theirs', strata.theirsOnly]]
  for (const [name, size] of [...bothParts, ...theirParts, ...ourParts]) {
    const read = verdicts.filter((v) => v.stratum === name)
    const real = read.filter((v) => v.verdict === 'real' || (unclearAsReal && v.verdict === 'unclear')).length
    const ci = wilson(real, read.length)
    st[name] = { size, read: read.length, real, unclear: read.filter((v) => v.verdict === 'unclear').length, est: read.length ? (size * real) / read.length : 0, lo: size * ci[0], hi: size * ci[1], ci }
  }
  const [bothNames, theirNames, ourNames] = [bothParts, theirParts, ourParts].map((ps) => ps.map(([n]) => n))
  const sum = (names, f) => names.reduce((x, n) => x + (st[n][f] ?? 0), 0)
  const tool = (names) => ({ pairs: sum([...bothNames, ...names], 'size'), real: sum([...bothNames, ...names], 'est'), lo: sum([...bothNames, ...names], 'lo'), hi: sum([...bothNames, ...names], 'hi') })
  const theirs = tool(theirNames)
  const ours = tool(ourNames)
  const own = { theirs: { lo: sum(theirNames, 'lo'), hi: sum(theirNames, 'hi') }, ours: { lo: sum(ourNames, 'lo'), hi: sum(ourNames, 'hi') }, both: { lo: sum(bothNames, 'lo'), hi: sum(bothNames, 'hi') } }
  const all = sum([...bothNames, ...theirNames, ...ourNames], 'est')
  return { strata: st, all, theirs, ours, own }
}

/**
 * Bounds on each tool's precision and relative recall over a group, setting every sampled stratum's
 * real rate to the end of its Wilson interval that is worst, then best, for that tool. These are
 * conservative bounds, not a joint confidence interval.
 */
export function bounds(apps) {
  const s = (f) => apps.reduce((x, a) => x + f(a), 0)
  const pairs = { theirs: s((a) => a.theirs.pairs), ours: s((a) => a.ours.pairs) }
  const B = { lo: s((a) => a.own.both.lo), hi: s((a) => a.own.both.hi) }
  const T = { lo: s((a) => a.own.theirs.lo), hi: s((a) => a.own.theirs.hi) }
  const O = { lo: s((a) => a.own.ours.lo), hi: s((a) => a.own.ours.hi) }
  const r = (mine, other, lo) => (lo ? (B.lo + mine.lo) / (B.lo + mine.lo + other.hi) : (B.hi + mine.hi) / (B.hi + mine.hi + other.lo))
  return {
    theirs: { precision: [(B.lo + T.lo) / pairs.theirs, Math.min(1, (B.hi + T.hi) / pairs.theirs)], recall: [r(T, O, true), r(T, O, false)] },
    ours: { precision: [(B.lo + O.lo) / pairs.ours, Math.min(1, (B.hi + O.hi) / pairs.ours)], recall: [r(O, T, true), r(O, T, false)] },
  }
}

/** Precision and relative recall from summed pairs and estimated real pairs. */
export function rates(t, all) {
  return { precision: t.pairs ? t.real / t.pairs : null, recall: all ? t.real / all : null }
}

/**
 * A table cell: a rate as an integer per cent followed by the ends of its bounds, `67 (39--86)`;
 * `--` when the rate does not exist.
 */
export function cell(rate, [lo, hi]) {
  if (rate === null) return '--'
  const c = (x) => Math.round(100 * x)
  return `${c(rate)} (${c(lo)}--${c(hi)})`
}

/**
 * A rate and its bounds as plain numbers in per cent to one decimal (no unit), the form a plot
 * reads: [point, low, high], or null when the rate does not exist.
 */
export function plain(rate, [lo, hi]) {
  return rate === null ? null : [rate, lo, hi].map((x) => (100 * x).toFixed(1))
}

/** How each application is named in running text, where the slug is not what the thesis calls it. */
const SHORT = { 'spring-petclinic-angular': 'petclinic', 'ever-traduora': 'traduora', 'angular-jumpstart': 'jumpstart', 'event-booking-mean': 'event-booking', 'posts-users-ui-ng': 'posts-users', 'heroes-angular': 'heroes', k8sdash: 'k8s dashboard' }

/**
 * Per application, whether this extractor's point estimate of precision, and of relative recall, is at
 * least the other tool's (a tie counts), over the applications named in `slugs`. Returns how many
 * applications there are, how many pass each measure, and the names of those that do not. Relative
 * recall shares one denominator, so it compares the estimated real pairs. An application where a tool
 * proposes no pair has no precision and is an exception for that measure.
 */
export function atLeastByApp(apps, slugs) {
  const eps = 1e-9
  const rows = slugs.map((slug) => {
    const a = apps[slug]
    const pt = rates(a.theirs, a.all), po = rates(a.ours, a.all)
    return { name: SHORT[slug] ?? slug, precision: po.precision !== null && pt.precision !== null && po.precision >= pt.precision - eps, recall: po.recall !== null && pt.recall !== null && po.recall >= pt.recall - eps }
  })
  const miss = (k) => rows.filter((r) => !r[k]).map((r) => r.name)
  return { n: rows.length, precision: rows.length - miss('precision').length, recall: rows.length - miss('recall').length, precisionExceptions: miss('precision'), recallExceptions: miss('recall') }
}

/** The causes a sampled spurious pair may be given, in the order the macros list them (D.2 of the final-pass review). */
export const CAUSES = ['standin', 'condition', 'hole', 'prefix', 'notStayed', 'misread']

/**
 * Counts the sampled spurious pairs of the only-ours strata by cause, from a causes file keyed
 * `slug|from|to`. Throws on a spurious pair with no entry, an entry with a cause outside CAUSES, and
 * an entry for a pair that is not a sampled spurious only-ours pair, so the file cannot go stale
 * against the readings. Returns the total, the count per cause and the count per cause per application.
 */
export function causeCounts(verdicts, causes) {
  const entries = new Map(Object.entries(causes).filter(([k]) => !k.startsWith('_')))
  const spurious = verdicts.filter((v) => v.stratum.startsWith('ours') && v.verdict === 'spurious')
  const zero = () => Object.fromEntries(CAUSES.map((c) => [c, 0]))
  const byCause = zero(), byApp = {}
  const seen = new Set()
  for (const v of spurious) {
    const k = `${v.slug}|${v.from}|${v.to}`
    const e = entries.get(k)
    if (!e) throw new Error(`no cause for ${v.slug} ${v.from} -> ${v.to}`)
    if (!CAUSES.includes(e.cause)) throw new Error(`unknown cause "${e.cause}" for ${k}`)
    seen.add(k)
    byCause[e.cause]++
    ;(byApp[v.slug] ??= zero())[e.cause]++
  }
  for (const k of entries.keys()) if (!seen.has(k)) throw new Error(`${k} has a cause but is not a sampled spurious pair of the only-ours strata`)
  return { total: spurious.length, byCause, byApp }
}

/** Sums application scores over a group. */
export function pool(apps) {
  const s = { theirs: { pairs: 0, real: 0 }, ours: { pairs: 0, real: 0 }, all: 0 }
  for (const a of apps) {
    s.all += a.all
    for (const t of ['theirs', 'ours']) { s[t].pairs += a[t].pairs; s[t].real += a[t].real }
  }
  return s
}

/**
 * The LaTeX macros of a scored comparison: per group and per application each tool's pairs, precision
 * and relative recall with their bounds, the reading counts, and the mifos shell stratum when it has
 * one. Every name starts with `prefix`, so a post hoc pass can sit beside the frozen one. With a
 * causes file (see causeCounts) it also gives the sampled spurious count and the count per cause.
 */
export function texMacros(apps, appsUnclearReal, verdicts, strata, prefix = 'HH', causes = null) {
  const pct = (x) => (x === null ? '--' : `${(100 * x).toFixed(1)}\\,\\%`)
  const name = (s) => s.replace(/\d/g, (d) => ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][d]).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('')
  let tex = '% Generated by rima/head2head/score.mjs from the blind readings. Do not edit.\n'
  const m = (k, v) => { tex += `\\newcommand{\\${prefix}${k}}{${v}}\n` }
  /** Emits Point, Low and High macros of a rate for a plot; none when the rate does not exist. */
  const mPlain = (k, rate, bnd) => { const v = plain(rate, bnd); if (v) ['Point', 'Low', 'High'].forEach((s, i) => m(`${k}${s}`, v[i])) }
  for (const [g, list] of Object.entries(groups)) {
    const p = pool(list.map((s) => apps[s]))
    const b = bounds(list.map((s) => apps[s]))
    for (const t of ['theirs', 'ours']) {
      const r = rates(p[t], p.all)
      const T = t === 'theirs' ? 'Theirs' : 'Ours'
      m(`${g}${T}Pairs`, p[t].pairs)
      m(`${g}${T}Real`, Math.round(p[t].real))
      m(`${g}${T}Precision`, pct(r.precision))
      m(`${g}${T}Recall`, pct(r.recall))
      m(`${g}${T}PrecisionRange`, `${pct(b[t].precision[0])}--${pct(b[t].precision[1])}`)
      m(`${g}${T}RecallRange`, `${pct(b[t].recall[0])}--${pct(b[t].recall[1])}`)
      m(`${g}${T}PrecisionCell`, cell(r.precision, b[t].precision))
      m(`${g}${T}RecallCell`, cell(r.recall, b[t].recall))
      mPlain(`${g}${T}Precision`, r.precision, b[t].precision)
      mPlain(`${g}${T}Recall`, r.recall, b[t].recall)
      const u = pool(list.map((s) => appsUnclearReal[s]))
      const ru = rates(u[t], u.all)
      m(`${g}${T}PrecisionUnclearReal`, pct(ru.precision))
      m(`${g}${T}RecallUnclearReal`, pct(ru.recall))
    }
  }
  for (const [slug, s] of Object.entries(apps)) {
    const N = name(slug)
    for (const t of ['theirs', 'ours']) {
      const r = rates(s[t], s.all)
      const T = t === 'theirs' ? 'Theirs' : 'Ours'
      m(`${N}${T}Pairs`, s[t].pairs)
      m(`${N}${T}Precision`, pct(r.precision))
      m(`${N}${T}Recall`, pct(r.recall))
      const b = bounds([s])[t]
      m(`${N}${T}PrecisionCell`, cell(r.precision, b.precision))
      m(`${N}${T}RecallCell`, cell(r.recall, b.recall))
      mPlain(`${N}${T}Precision`, r.precision, b.precision)
      mPlain(`${N}${T}Recall`, r.recall, b.recall)
    }
    m(`${N}Both`, strata[slug].both)
  }
  for (const [label, list] of [['Apps', Object.keys(apps)], ['CorpusApps', CORPUS.filter((x) => apps[x])]]) {
    const c = atLeastByApp(apps, list)
    m(label, c.n)
    m(`${label}PrecisionAtLeast`, c.precision)
    m(`${label}RecallAtLeast`, c.recall)
    m(`${label}PrecisionExceptions`, c.precisionExceptions.join(', ') || 'none')
    m(`${label}RecallExceptions`, c.recallExceptions.join(', ') || 'none')
  }
  if (causes) {
    const c = causeCounts(verdicts, causes)
    const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1)
    m('SpuriousSampled', c.total)
    for (const k of CAUSES) m(`SpuriousCause${cap(k)}`, c.byCause[k])
    for (const [slug, by] of Object.entries(c.byApp)) {
      m(`Spurious${name(slug)}`, Object.values(by).reduce((x, y) => x + y, 0))
      for (const k of CAUSES) m(`Spurious${name(slug)}${cap(k)}`, by[k])
    }
  }
  const shell = apps.mifos.strata.oursShell
  if (shell) {
    m('MifosShellSize', shell.size)
    m('MifosShellRead', shell.read)
    m('MifosShellReal', shell.real)
    m('MifosShellUnclear', shell.unclear)
  }
  const n = (f) => verdicts.filter(f).length
  m('Read', verdicts.length)
  m('ReadReal', n((v) => v.verdict === 'real'))
  m('ReadSpurious', n((v) => v.verdict === 'spurious'))
  m('ReadUnclear', n((v) => v.verdict === 'unclear'))
  m('Gated', n((v) => v.gated))
  m('GateChanged', n((v) => v.gated && !v.corrected && v.readerVerdict !== v.verdict))
  m('Corrected', n((v) => v.corrected))
  return tex
}

/** Reads the inputs, scores every application and group, and writes the json and the macros. */
function main() {
  const a = {}
  for (let i = 2; i < process.argv.length; i += 2) a[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
  const reading = JSON.parse(readFileSync(a.reading, 'utf8'))
  const strata = JSON.parse(readFileSync(a.strata, 'utf8'))
  const runs = a.raw.split(',').map((f) => { const raw = JSON.parse(readFileSync(f, 'utf8')); return raw.result ?? raw })
  const readers = runs.flatMap((r) => r.readers)
  const gateItems = runs.flatMap((r) => r.gate.flatMap((g) => g.items.map((x) => ({ slug: g.slug, ...x }))))
  const verdicts = mergeReadings(reading, readers, gateItems, a.corrections ? JSON.parse(readFileSync(a.corrections, 'utf8')) : {})
  const apps = {}
  const appsUnclearReal = {}
  for (const slug of Object.keys(reading)) {
    apps[slug] = scoreApp(strata[slug], verdicts.filter((v) => v.slug === slug))
    appsUnclearReal[slug] = scoreApp(strata[slug], verdicts.filter((v) => v.slug === slug), { unclearAsReal: true })
  }
  writeFileSync(a.json, JSON.stringify({ apps, verdicts }, null, 1) + '\n')
  writeFileSync(a.tex, texMacros(apps, appsUnclearReal, verdicts, strata, a.prefix, a.causes ? JSON.parse(readFileSync(a.causes, 'utf8')) : null))
  for (const [g, list] of Object.entries(groups)) {
    const p = pool(list.map((s) => apps[s]))
    console.log(g, 'theirs', JSON.stringify(rates(p.theirs, p.all)), p.theirs.pairs, '| ours', JSON.stringify(rates(p.ours, p.all)), p.ours.pairs)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()

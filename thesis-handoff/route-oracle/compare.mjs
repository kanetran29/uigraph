#!/usr/bin/env node
// Before/after comparison for RQ3. Joins two harness runs construct by construct.
//
// Usage: node compare.mjs <before-dir> <after-dir> [--tex out.tex] [--json out.json]
//
// For every construct (identified by file:line) it reads the class in the before run
// and in the after run. "Recovered" means: an attribution class before, converted after.
// "Regressed" means: converted before, not converted after (should be zero). "Demoted" means
// the construct stayed converted but moved from the must class to the may class, which lowers the
// deterministic conversion ratio that RQ1 reports without leaving the converted classes.

import fs from 'node:fs'
import path from 'node:path'
import { conversion } from './report-counts.mjs'
import { isLiteralTarget } from './literal-target.mjs'
import { APP_TAG, HOLDER_KINDS, SERVICE_REASONS, outcomeOf, pc } from './rq3-figures.mjs'
import { pct1 } from './report-counts.mjs'

// One line naming the run a generated table came from, so two tables made from different
// runs cannot be read as one measurement.
function provLine(p, note) {
  const e = (p && p.extractor) || {}
  const sha = e.sha ? e.sha.slice(0, 8) : 'unrecorded'
  return '% Extractor ' + sha + (e.source ? ' (' + e.source + ')' : '') +
    ', harness ' + ((p && p.harnessVersion) || 'unrecorded') +
    ((p && p.label) ? ', label ' + p.label : '') + (note ? ', ' + note : '') + '.'
}

const [beforeDir, afterDir] = process.argv.slice(2)
const arg = (f) => { const i = process.argv.indexOf(f); return i > -1 ? process.argv[i + 1] : null }
const load = (d) => JSON.parse(fs.readFileSync(path.join(d, 'results.json'), 'utf8'))
const B = load(beforeDir), A = load(afterDir)
const raw = (d, slug) => JSON.parse(fs.readFileSync(path.join(d, 'raw', `${slug}.L.json`), 'utf8'))
// An edge whose destination the check cannot read is neither a pass nor a failure, so the must
// columns count the edges read and passed, not the edges without a detected failure.
const mustRead = (d, slug, t) => {
  const f = path.join(d, 'raw', `${slug}.B.json`)
  const unread = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).mustUnread : undefined
  if (t.mustEdges && unread === undefined) throw new Error(`${slug}: no mustUnread in ${f}, so the read must edges cannot be counted`)
  return [t.mustClean - (unread ?? 0), t.mustEdges]
}

const conv = (c) => c === 'CONVERTED_MUST' || c === 'CONVERTED_MAY'
const attr = (c) => c === 'ATTRIBUTION_SHARED' || c === 'ATTRIBUTION_SERVICE'
// RQ3 compares two runs of one commit over the same inputs, so the population the two
// columns are ratios OF has to be the same population. The classes that leave the
// denominator are decided by the construct's own text --- a navigation that only changes the
// query, one that targets a named outlet, one that names no destination --- and none of them
// can depend on what the graph did. When they did, a site that attribution gave an edge to
// escaped a bucket the text had put it in, and the after column was a ratio over 24 more
// sites than the before column. The comparison refuses rather than quietly reporting it.
const OUT_OF_SCOPE = ['QUERY_ONLY', 'EXCLUDED_NAMED_OUTLET', 'EXCLUDED_NO_COMMANDS']
for (const b of B.results) {
  const was = new Map(raw(beforeDir, b.slug).rows.map((r) => [r.at, r.cls]))
  const now = new Map(raw(afterDir, b.slug).rows.map((r) => [r.at, r.cls]))
  const moved = [...was].filter(([at, cls]) => OUT_OF_SCOPE.includes(cls) && now.has(at) && now.get(at) !== cls)
  const joined = [...now].filter(([at, cls]) => OUT_OF_SCOPE.includes(cls) && was.has(at) && was.get(at) !== cls)
  if (moved.length || joined.length) {
    const show = [...moved, ...joined].slice(0, 3).map(([at, cls]) => `${at} (${cls})`).join('; ')
    throw new Error(`${b.slug}: ${moved.length + joined.length} construct(s) change their out-of-denominator class between the two runs, so the two columns are ratios over different populations -- ${show}`)
  }
}

const rows = []
for (const b of B.results) {
  const a = A.results.find((x) => x.slug === b.slug)
  const lb = raw(beforeDir, b.slug).rows, la = raw(afterDir, b.slug).rows
  const after = new Map(la.map((r) => [r.at, r.cls]))
  let attrBefore = 0, recoveredMust = 0, recoveredMay = 0, regressed = 0, demoted = 0
  const stillLost = {}
  for (const r of lb) {
    const ac = after.get(r.at)
    if (attr(r.cls)) {
      attrBefore++
      if (ac === 'CONVERTED_MUST') recoveredMust++
      else if (ac === 'CONVERTED_MAY') recoveredMay++
      else stillLost[ac] = (stillLost[ac] || 0) + 1
    }
    if (conv(r.cls) && !conv(ac)) regressed++
    if (r.cls === 'CONVERTED_MUST' && ac === 'CONVERTED_MAY') demoted++
  }
  rows.push({
    slug: b.slug,
    constructs: b.totalConstructs,
    convBefore: conversion(b), convAfter: conversion(a),
    mustBefore: b.testB ? mustRead(beforeDir, b.slug, b.testB) : null,
    mustAfter: a.testB ? mustRead(afterDir, a.slug, a.testB) : null,
    edgesBefore: b.graph?.edges, edgesAfter: a.graph?.edges,
    attrBefore, recoveredMust, recoveredMay, regressed, demoted, stillLost,
  })
}

/**
 * A conversion cell, and the change between two of them in percentage points. Both take
 * percentages from the ledgers' counts (report-counts.mjs), so these tables, to-latex.mjs and the
 * figure round a conversion alike, and a fall of less than the four places results.json keeps is
 * still a fall.
 */
const pct = (v) => (v == null ? '--' : `${v.toFixed(1)}\\%`)
const pp = (a, b) => (a == null || b == null ? '--' : `${b - a >= 0 ? '+' : ''}${(b - a).toFixed(1)}`)
const frac = (x) => (x && x[1] ? `${x[0]}/${x[1]}` : '--')
const NAME = { realworld: 'realworld', alfresco: 'alfresco', ghostfolio: 'ghostfolio', k8sdash: 'k8s dashboard', bitwarden: 'bitwarden', mifos: 'mifos' }

if ((B.provenance?.extractor?.sha) !== (A.provenance?.extractor?.sha)) {
  throw new Error(`the two runs are of different extractors (${B.provenance?.extractor?.sha} and ${A.provenance?.extractor?.sha}); RQ3 requires one commit run twice`)
}
let tex = `% Generated by compare.mjs. Do not edit by hand.\n${provLine(A.provenance, 'attribution off against on, same commit')}\n\\newcommand{\\TabBeforeAfter}{%\n\\begin{tabular}{@{}lrrrrrrrr@{}}\n\\toprule\n`
// RQ3 asks about recovery, so the attribution columns lead; must conversion, RQ1's measure, follows.
tex += ` & \\multicolumn{3}{c}{Attribution losses, recovered} & \\multicolumn{3}{c}{Must conversion (RQ1)} & \\multicolumn{2}{c}{Must, read and passed} \\\\\n\\cmidrule(lr){2-4}\\cmidrule(lr){5-7}\\cmidrule(lr){8-9}\n`
tex += `Application & Lost & must & may & Before & After & pp & Before & After \\\\\n\\midrule\n`
for (const r of rows) tex += `${NAME[r.slug]} & ${r.attrBefore} & ${r.recoveredMust} & ${r.recoveredMay} & ${pct(r.convBefore)} & ${pct(r.convAfter)} & ${pp(r.convBefore, r.convAfter)} & ${frac(r.mustBefore)} & ${frac(r.mustAfter)} \\\\\n`
const sum = (k) => rows.reduce((s, r) => s + r[k], 0)
tex += `\\midrule\nAll & ${sum('attrBefore')} & ${sum('recoveredMust')} & ${sum('recoveredMay')} & & & & & \\\\\n\\bottomrule\n\\end{tabular}}\n`

console.log('app            conv before -> after     must-tier before -> after   attribution: lost  recovered (must/may)  regressed  still lost as')
for (const r of rows) {
  console.log(`${r.slug.padEnd(14)} ${pct(r.convBefore).replace('\\', '').padStart(6)} -> ${pct(r.convAfter).replace('\\', '').padStart(6)}   ${frac(r.mustBefore).padStart(7)} -> ${frac(r.mustAfter).padEnd(9)}      ${String(r.attrBefore).padStart(4)}  ${String(r.recoveredMust).padStart(4)}/${String(r.recoveredMay).padEnd(4)}           ${r.regressed}        ${JSON.stringify(r.stillLost)}`)
}
// held back until every check below has passed; see the single write at the end
if (arg('--json')) fs.writeFileSync(arg('--json'), JSON.stringify({ before: B.provenance, after: A.provenance, rows }, null, 2))

// Why the remaining attribution losses stay lost (from diagnose-attribution.mjs output).
const DIAG = [
  ['no scope: component not reached from any route component or shell', 'Owner component not reached from any screen'],
  [SERVICE_REASONS.dynamic, 'Outside components, target known only at run time'],
  [SERVICE_REASONS.unplaced, 'Outside components, origin not placed'],
  [SERVICE_REASONS.lost, 'Outside components, no edge'],
  ['scoped; target target-missing', 'Scope found, target screen has no node'],
  ['scoped; target dynamic', 'Scope found, target fully dynamic'],
  ['scoped; target resolves', 'Scope found, not explained'],
]
// The one row of the table above that gives no reason: the scope was found and the target
// resolves, and the diagnosis stops there.
const UNEXPLAINED = 'scoped; target resolves'
// A missing diagnosis file used to read as an empty object, so the table printed a column
// of zeros and said that nothing stays lost. Refuse instead: a zero here is a claim.
const diag = B.results.map((b) => {
  const p = path.join(afterDir, 'raw', `${b.slug}.diag.json`)
  if (!fs.existsSync(p)) throw new Error(`${b.slug}: no ${p}; run diagnose-attribution.mjs for every application before this table is written`)
  return JSON.parse(fs.readFileSync(p, 'utf8'))
})
/**
 * TabRemaining is written from diagnose-attribution.mjs, which reads the adapter; the other
 * remaining-loss macros are written from the ledgers. Refuses unless the two agree construct class
 * by class: for every application, the constructs the diagnosis found unrecovered, by the class
 * the ledger gives them (dynamic, unplaced, lost), and its three rows for the service class, must
 * equal what the ledgers hold.
 */
B.results.forEach((b, i) => {
  const d = diag[i]
  if (!d._byClass) throw new Error(`${b.slug}.diag.json records no class per construct, so TabRemaining cannot be reconciled with the ledgers; run diagnose-attribution.mjs again`)
  const after = new Map(raw(afterDir, b.slug).rows.map((r) => [r.at, r.cls]))
  const all = { dynamic: 0, unplaced: 0, lost: 0 }
  const service = { dynamic: 0, unplaced: 0, lost: 0 }
  for (const r of raw(beforeDir, b.slug).rows) {
    if (!attr(r.cls)) continue
    const o = outcomeOf(after.get(r.at))
    if (o === 'recovered') continue
    all[o] += 1
    if (r.cls === 'ATTRIBUTION_SERVICE') service[o] += 1
  }
  const check = (what, got, want) => {
    if (got !== want) throw new Error(`${b.slug}: TabRemaining does not reconcile with the ledgers on ${what}: the diagnosis counts ${got}, the ledgers ${want}`)
  }
  for (const o of Object.keys(all)) check(o, d._byClass[o], all[o])
  for (const o of Object.keys(service)) check(SERVICE_REASONS[o], d[SERVICE_REASONS[o]] || 0, service[o])
})
let tex2 = `\\newcommand{\\TabRemaining}{%\n\\begin{tabular}{@{}l${'r'.repeat(B.results.length)}r@{}}\n\\toprule\nReason & ${B.results.map((r) => ({ realworld: 'rw', alfresco: 'alf', ghostfolio: 'gf', k8sdash: 'k8s', bitwarden: 'bw', mifos: 'mif' })[r.slug]).join(' & ')} & Total \\\\\n\\midrule\n`
for (const [k, label] of DIAG) { const v = diag.map((d) => d[k] || 0); tex2 += `${label} & ${v.join(' & ')} & ${v.reduce((a, b) => a + b, 0)} \\\\\n` }
tex2 += `\\bottomrule\n\\end{tabular}}\n`
// held back until every check below has passed; see the single write at the end

// Which baseline category did each construct that attribution converted come out of? The
// loss rules assign a construct to one category, so a conversion out of a node category means
// the categories are not independent and the attribution category is not an upper bound.
const ATTR_CLS = ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SERVICE']
const NODE_CLS = ['LAZY_BOUNDARY', 'CONSTANT_PATH', 'COMPONENT_UNLINKED', 'NODE_MISS', 'CONSTANT_TARGET']
const moves = {}
for (const b of B.results) {
  const lb = raw(beforeDir, b.slug).rows, la = raw(afterDir, b.slug).rows
  const after = new Map(la.map((r) => [r.at, r.cls]))
  for (const r of lb) {
    const ac = after.get(r.at)
    if (!ac || !conv(ac) || conv(r.cls)) continue
    moves[r.cls] ||= { must: 0, may: 0 }
    moves[r.cls][ac === 'CONVERTED_MUST' ? 'must' : 'may']++
  }
}
const group = (c) => (ATTR_CLS.includes(c) ? 'attribution' : NODE_CLS.includes(c) ? 'node' : 'other')
// A conversion out of a class in neither group was printed in no row and counted in no total,
// while a row labelled "All conversions gained" sat beneath it. The third group is now printed.
const OTHER_CLS = Object.keys(moves).filter((c) => group(c) === 'other')
const CLS_LABEL = {
  ATTRIBUTION_SHARED: 'Attribution, shared component', ATTRIBUTION_SERVICE: 'Attribution, outside components',
  LAZY_BOUNDARY: 'Lazy boundary', CONSTANT_PATH: 'Constant path',
  COMPONENT_UNLINKED: 'Component unlinked', NODE_MISS: 'Node missing', CONSTANT_TARGET: 'Constant target',
  EXCLUDED_NO_COMMANDS: 'Excluded in the baseline: named no destination',
  OTHER: 'Other, no category rule applied',
}
let tex3 = `\n\\newcommand{\\TabRecoverySource}{%\n\\begin{tabular}{@{}lrrr@{}}\n\\toprule\nBaseline category of the construct & must & may & total \\\\\n\\midrule\n`
const gt = { attribution: { must: 0, may: 0 }, node: { must: 0, may: 0 }, other: { must: 0, may: 0 } }
for (const g of ['attribution', 'node']) {
  for (const [cls, v] of Object.entries(moves).filter(([c]) => group(c) === g).sort((a, b2) => (b2[1].must + b2[1].may) - (a[1].must + a[1].may))) {
    tex3 += `${CLS_LABEL[cls] || cls} & ${v.must} & ${v.may} & ${v.must + v.may} \\\\\n`
    gt[g].must += v.must; gt[g].may += v.may
  }
  tex3 += `\\addlinespace\n`
}
for (const cls of OTHER_CLS) {
  const v = moves[cls]
  tex3 += `${CLS_LABEL[cls] || cls} & ${v.must} & ${v.may} & ${v.must + v.may} \\\\\n`
  gt.other.must += v.must; gt.other.may += v.may
}
if (OTHER_CLS.length) tex3 += `\\addlinespace\n`
tex3 += `\\midrule\nOut of the attribution categories & ${gt.attribution.must} & ${gt.attribution.may} & ${gt.attribution.must + gt.attribution.may} \\\\\n`
tex3 += `Out of the node categories & ${gt.node.must} & ${gt.node.may} & ${gt.node.must + gt.node.may} \\\\\n`
if (OTHER_CLS.length) tex3 += `Out of the remaining categories & ${gt.other.must} & ${gt.other.may} & ${gt.other.must + gt.other.may} \\\\\n`
{
  const m = gt.attribution.must + gt.node.must + gt.other.must
  const y = gt.attribution.may + gt.node.may + gt.other.may
  const seen = Object.values(moves).reduce((a, v) => a + v.must + v.may, 0)
  if (m + y !== seen) throw new Error(`the recovery table prints ${m + y} conversions and the ledger holds ${seen}; a baseline class has no row`)
  tex3 += `All conversions gained & ${m} & ${y} & ${m + y} \\\\\n`
}
tex3 += `\\bottomrule\n\\end{tabular}}\n`
// held back until every check below has passed; see the single write at the end

// The inline macros for the figures the chapter states in prose, so no RQ3 number is typed
// by hand. The closure is asserted here rather than left to the reader: every construct the
// loss rules assigned to attribution is either recovered or classified in TabRemaining, and a
// generator that cannot show that refuses to write the macros at all. Classified is not
// explained: the row that gives no reason is counted as AttrRemainingUnexplained.
const T = {
  lost: rows.reduce((a, r) => a + r.attrBefore, 0),
  must: rows.reduce((a, r) => a + r.recoveredMust, 0),
  may: rows.reduce((a, r) => a + r.recoveredMay, 0),
  regressed: rows.reduce((a, r) => a + r.regressed, 0),
  remaining: diag.reduce((a, d) => a + DIAG.reduce((b, [k]) => b + (d[k] || 0), 0), 0),
  edgesBefore: rows.reduce((a, r) => a + r.edgesBefore, 0),
  edgesAfter: rows.reduce((a, r) => a + r.edgesAfter, 0),
  mustBefore: rows.reduce((a, r) => a + r.mustBefore[1], 0),
  mustAfter: rows.reduce((a, r) => a + r.mustAfter[1], 0),
  gained: rows.filter((r) => r.convAfter > r.convBefore).length,
  fell: rows.filter((r) => r.convAfter < r.convBefore).length,
  fellWhere: rows.filter((r) => r.convAfter < r.convBefore).map((r) => NAME[r.slug]).join(', ') || 'none',
  demoted: rows.reduce((a, r) => a + r.demoted, 0),
  unexplained: diag.reduce((a, d) => a + (d[UNEXPLAINED] || 0), 0),
  // The same constructs by the outcome the round-two accounting gives them: recorded as dynamic, as unplaced, or still in an attribution class.
  stillDynamic: rows.reduce((a, r) => a + (r.stillLost.ACCOUNTED_DYNAMIC || 0), 0),
  stillUnplaced: rows.reduce((a, r) => a + (r.stillLost.ACCOUNTED_UNPLACED || 0), 0),
}
T.stillLost = T.remaining - T.stillDynamic - T.stillUnplaced
// The loss rules test ownership before the target, so a construct with no owning screen is filed
// as attribution whatever its target. Count those whose target is not literal, and the
// applications on which testing the target first would make the target class (every attribution
// or node-class construct with a non-literal target) larger than what attribution keeps.
const order = B.results.map((b) => {
  const lost = raw(beforeDir, b.slug).rows.filter((r) => ATTR_CLS.includes(r.cls) || NODE_CLS.includes(r.cls))
  const nonLit = lost.filter((r) => !isLiteralTarget(r))
  const attrNonLit = nonLit.filter((r) => ATTR_CLS.includes(r.cls)).length
  const attrKept = lost.filter((r) => ATTR_CLS.includes(r.cls)).length - attrNonLit
  return { slug: b.slug, attrNonLit, flips: nonLit.length > attrKept }
})
T.nonLiteral = order.reduce((a, o) => a + o.attrNonLit, 0)
// Navigation inside a service is the class no level below the full analysis can place: count it
// at the baseline and how many of those constructs attribution converts.
T.serviceLost = B.results.reduce((a, b) => a + raw(beforeDir, b.slug).rows.filter((r) => r.cls === 'ATTRIBUTION_SERVICE').length, 0)
T.serviceRecovered = (moves.ATTRIBUTION_SERVICE?.must ?? 0) + (moves.ATTRIBUTION_SERVICE?.may ?? 0)
T.orderFlips = order.filter((o) => o.flips).length
T.orderFlipWhere = order.filter((o) => o.flips).map((o) => NAME[o.slug]).join(' and ') || 'none'
// The corpus share is dominated by the largest application, so state how many applications
// recover under half of their attribution losses and what the share is without mifos.
const rec = (r) => r.recoveredMust + r.recoveredMay
T.underHalf = rows.filter((r) => r.attrBefore > 0 && rec(r) * 2 < r.attrBefore).length
// Per-application recovery shares: the median is the primary summary, the pooled share is dominated by mifos.
const shares = rows.filter((r) => r.attrBefore > 0).map((r) => rec(r) / r.attrBefore).sort((a, b) => a - b)
const mid = shares.length >> 1
T.recMedian = shares.length % 2 ? shares[mid] : (shares[mid - 1] + shares[mid]) / 2
T.recMin = shares[0]
T.recMax = shares[shares.length - 1]
const noMifos = rows.filter((r) => r.slug !== 'mifos')
T.noMifosRec = noMifos.reduce((a, r) => a + rec(r), 0)
T.noMifosLost = noMifos.reduce((a, r) => a + r.attrBefore, 0)
const recovered = T.must + T.may
if (recovered + T.remaining !== T.lost) {
  throw new Error(`attribution losses do not close: ${recovered} recovered + ${T.remaining} classified != ${T.lost} assigned. One of the two tables is measuring a different population.`)
}
/**
 * The recovered share of an application's ledger: the constructs converted to a must or may edge
 * over those left in the denominator (not query-only, named-outlet or command-less), which is the
 * definition \RoundTwoRecovered is printed from. Returns the two counts, not the ratio.
 */
function recoveredCounts(rowsOf) {
  const inScope = rowsOf.filter((r) => !OUT_OF_SCOPE.includes(r.cls))
  return [inScope.filter((r) => conv(r.cls)).length, inScope.length]
}
const share2 = rows.map((r) => ({
  slug: r.slug,
  before: recoveredCounts(raw(beforeDir, r.slug).rows),
  after: recoveredCounts(raw(afterDir, r.slug).rows),
}))
/**
 * With --round2 <dir>, the per-application figure after attribution is held against the one
 * Table tab:round2acct prints, which round2-to-latex.mjs takes from <slug>.fin.L.json; the two
 * must agree to the printed digit, so the before column is measured by the rule the table uses.
 */
if (arg('--round2')) {
  for (const x of share2) {
    const l = JSON.parse(fs.readFileSync(path.join(arg('--round2'), `${x.slug}.fin.L.json`), 'utf8'))
    const mine = pct1(...x.after), table = pct1(l.recovered, l.inScope)
    if (mine !== table) throw new Error(`${x.slug}: the recovered share after attribution is ${mine} % here and ${table} % in the round-two accounting table (${l.recovered}/${l.inScope}); the before column would be measured by another rule`)
  }
}
const pooled = (xs, k) => [xs.reduce((a, x) => a + x[k][0], 0), xs.reduce((a, x) => a + x[k][1], 0)]
const sh = (c) => `${pct1(...c)}\\,\\%`
const share2Macros = [
  ...share2.flatMap((x) => [[`RecoveredShareBefore${APP_TAG[x.slug]}`, sh(x.before)], [`RecoveredShareAfter${APP_TAG[x.slug]}`, sh(x.after)]]),
  ['RecoveredShareBeforeAll', sh(pooled(share2, 'before'))], ['RecoveredShareAfterAll', sh(pooled(share2, 'after'))],
  ['RecoveredShareBeforeNoMifos', sh(pooled(share2.filter((x) => x.slug !== 'mifos'), 'before'))],
  ['RecoveredShareAfterNoMifos', sh(pooled(share2.filter((x) => x.slug !== 'mifos'), 'after'))],
  ['RecoveredShareAppsRaised', share2.filter((x) => x.after[0] * x.before[1] > x.before[0] * x.after[1]).length],
]
let tex4 = '\n% Recovered share (RQ1 measure), per application, before and after attribution; post-review addition.\n'
for (const [k, v] of share2Macros) tex4 += `\\newcommand{\\${k}}{${v}}\n`
tex4 += '\n% RQ3 inline figures.\n'
for (const [k, v] of [
  ['AttrLost', T.lost], ['AttrRecovered', recovered], ['AttrRecoveredShare', pc(recovered, T.lost)],
  ['AttrRecoveredMust', T.must], ['AttrRecoveredMay', T.may], ['AttrRegressed', T.regressed],
  ['AttrRemaining', T.remaining], ['AttrRemainingUnexplained', T.unexplained], ['AttrRemainingDynamic', T.stillDynamic], ['AttrRemainingUnplaced', T.stillUnplaced], ['AttrRemainingLost', T.stillLost], ['AttrEdgesBefore', T.edgesBefore], ['AttrEdgesAfter', T.edgesAfter],
  ['AttrMustBefore', T.mustBefore], ['AttrMustAfter', T.mustAfter], ['AttrAppsGained', T.gained],
  ['AttrAppsFell', T.fell], ['AttrFellWhere', T.fellWhere], ['AttrDemoted', T.demoted],
  ['AttrNonLiteral', T.nonLiteral], ['AttrOrderFlips', T.orderFlips], ['AttrOrderFlipWhere', T.orderFlipWhere],
  ['AttrUnderHalfApps', T.underHalf], ['AttrRecoveredShareNoMifos', pc(T.noMifosRec, T.noMifosLost)],
  ['AttrRecoveredMedian', pc(T.recMedian, 1)], ['AttrRecoveredRange', `${pc(T.recMin, 1)}--${pc(T.recMax, 1)}`],
  ['AttrServiceLost', T.serviceLost], ['AttrServiceRecovered', T.serviceRecovered], ['AttrServiceRecoveredShare', pc(T.serviceRecovered, T.serviceLost)],
]) tex4 += `\\newcommand{\\${k}}{${v}}\n`
// held back until every check below has passed; see the single write at the end

// Post hoc figures: computed after the results were seen, so the thesis marks them with a dagger.
let tex5 = '\n% Post hoc: figures computed after the results of the run were seen, not fixed beforehand; the thesis marks them with a dagger.\n'
{
  const P = { sharedLost: 0, sharedRec: 0, inScope: 0, inScopeAfter: 0, unrecBefore: 0, unrecAfter: 0, mustBefore: 0, mustAfter: 0 }
  const kinds = Object.fromEntries(HOLDER_KINDS.map(([k]) => [k, { lost: 0, recovered: 0 }]))
  const mustDelta = []
  for (const b of B.results) {
    const lb = raw(beforeDir, b.slug).rows, la = raw(afterDir, b.slug).rows
    const after = new Map(la.map((r) => [r.at, r.cls]))
    let mb = 0, ma = 0, noHolder = 0
    for (const r of lb) {
      if (!OUT_OF_SCOPE.includes(r.cls)) { P.inScope++; if (!conv(r.cls)) P.unrecBefore++ }
      if (r.cls === 'CONVERTED_MUST') mb++
      if (r.cls === 'ATTRIBUTION_SHARED') { P.sharedLost++; if (conv(after.get(r.at))) P.sharedRec++ }
      if (r.cls === 'ATTRIBUTION_SERVICE') {
        if (!kinds[r.holder]) { noHolder++; continue }
        kinds[r.holder].lost++
        if (conv(after.get(r.at))) kinds[r.holder].recovered++
      }
    }
    if (noHolder) throw new Error(`${b.slug}: ${noHolder} service-class construct(s) carry no holder in the baseline ledger (or one this script does not know), so they cannot be counted by kind; run loss-breakdown.mjs again`)
    for (const r of la) {
      if (!OUT_OF_SCOPE.includes(r.cls)) { P.inScopeAfter++; if (!conv(r.cls)) P.unrecAfter++ }
      if (r.cls === 'CONVERTED_MUST') ma++
    }
    P.mustBefore += mb; P.mustAfter += ma
    mustDelta.push([b.slug, ma - mb])
  }
  if (P.inScope !== P.inScopeAfter) throw new Error(`the two runs have ${P.inScope} and ${P.inScopeAfter} constructs in scope; the unrecovered shares would be over different populations`)
  const width = diag.flatMap((d) => d._serviceWidth.recovered.map((k) => [k, d._serviceWidth.screens]))
  if (width.length !== T.serviceRecovered) throw new Error(`the diagnosis found ${width.length} recovered service-class constructs and the ledgers ${T.serviceRecovered}`)
  // No scope: attribution found no screens for the construct's holder, whether a component no route reaches or a class outside components that nothing places or reads.
  const noScope = diag.reduce((a, d) => a + [DIAG[0][0], SERVICE_REASONS.unplaced, SERVICE_REASONS.lost].reduce((b, k) => b + (d[k] || 0), 0), 0)
  const fromShared = P.sharedRec, fromService = recovered - P.sharedRec
  const kv = [
    ['PostHocAttrSharedLost', P.sharedLost], ['PostHocAttrSharedRecovered', P.sharedRec], ['PostHocAttrSharedRecoveredRate', pc(P.sharedRec, P.sharedLost)],
    ['PostHocAttrRecoveredFromSharedShare', pc(fromShared, recovered)], ['PostHocAttrRecoveredFromServiceShare', pc(fromService, recovered)],
    ['PostHocInScope', P.inScope],
    ['PostHocAttrUnrecoveredBefore', T.lost], ['PostHocAttrUnrecoveredBeforeShare', pc(T.lost, P.inScope)],
    ['PostHocAttrUnrecoveredAfter', T.remaining], ['PostHocAttrUnrecoveredAfterShare', pc(T.remaining, P.inScope)],
    ['PostHocAttrUnrecoveredNoScope', noScope], ['PostHocAttrUnrecoveredNoScopeShare', pc(noScope, P.inScope)],
    ['PostHocAllUnrecoveredBefore', P.unrecBefore], ['PostHocAllUnrecoveredBeforeShare', pc(P.unrecBefore, P.inScope)],
    ['PostHocAllUnrecoveredAfter', P.unrecAfter], ['PostHocAllUnrecoveredAfterShare', pc(P.unrecAfter, P.inScope)],
    ['PostHocSvcRecovered', width.length],
    ['PostHocSvcRecoveredAtTop', width.filter(([k, n]) => k === n).length],
    ['PostHocSvcRecoveredOnNinetyFivePercent', width.filter(([k, n]) => k >= 0.95 * n).length],
    ...HOLDER_KINDS.flatMap(([k, name]) => [[`PostHocHolder${name}Lost`, kinds[k].lost], [`PostHocHolder${name}Recovered`, kinds[k].recovered]]),
    ['PostHocMustConstructsBefore', P.mustBefore], ['PostHocMustConstructsAfter', P.mustAfter], ['PostHocMustConstructsDelta', P.mustAfter - P.mustBefore],
    ...mustDelta.map(([slug, d]) => [`PostHocMustDelta${APP_TAG[slug]}`, d]),
  ]
  for (const [k, v] of kv) tex5 += `\\newcommand{\\${k}}{${v}}\n`
}
console.log(`\nRQ3: ${recovered} of ${T.lost} recovered (${T.must} must, ${T.may} may), ${T.remaining} classified (${T.unexplained} unexplained), ${T.regressed} regressed, ${T.demoted} demoted from must to may (conversion fell on ${T.fell}: ${T.fellWhere}); edges ${T.edgesBefore} -> ${T.edgesAfter}, must ${T.mustBefore} -> ${T.mustAfter}`)
console.log(`conversions gained, by baseline class: ${JSON.stringify(moves)}`)
console.log(`  out of attribution classes: ${gt.attribution.must} must, ${gt.attribution.may} may`)
console.log(`  out of node classes:        ${gt.node.must} must, ${gt.node.may} may`)

// Everything is written in one go, after the closure assertion above. Writing each table as it
// was built meant the refusal fired only once the file had already been replaced by the output
// that failed it, which left no good file on disk and a partial one in its place.
if (arg('--tex')) fs.writeFileSync(arg('--tex'), tex + tex2 + tex3 + tex4 + tex5)

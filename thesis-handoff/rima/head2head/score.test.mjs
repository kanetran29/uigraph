/**
 * Checks the head-to-head estimators on a built application.
 * Run: node --test score.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CORPUS, RIMA, bounds, causeCounts, cell, mergeReadings, pool, rates, scoreApp, texMacros, wilson } from './score.mjs'

/** The macro names and values of a generated LaTeX file. */
const macrosOf = (tex) => Object.fromEntries([...tex.matchAll(/\\newcommand\{\\([A-Za-z]+)\}\{([^}]*)\}/g)].map((x) => [x[1], x[2]]))

test('a stratum is estimated from its sample and each tool counts the shared stratum', () => {
  // 10 shared pairs (all 4 read real), 20 only theirs (1 of 4 read real), 40 only ours (3 of 4 real).
  const v = (stratum, verdict) => ({ stratum, verdict })
  const verdicts = [
    ...Array(4).fill(v('both', 'real')),
    v('theirs', 'real'), v('theirs', 'spurious'), v('theirs', 'spurious'), v('theirs', 'unclear'),
    v('ours', 'real'), v('ours', 'real'), v('ours', 'real'), v('ours', 'spurious'),
  ]
  const s = scoreApp({ both: 10, theirsOnly: 20, oursOnly: 40 }, verdicts)
  assert.equal(s.strata.theirs.est, 5)
  assert.equal(s.strata.ours.est, 30)
  assert.deepEqual([s.theirs.pairs, s.theirs.real], [30, 15])
  assert.deepEqual([s.ours.pairs, s.ours.real], [50, 40])
  assert.equal(s.all, 45)
  assert.deepEqual(rates(s.theirs, s.all), { precision: 0.5, recall: 15 / 45 })
  assert.deepEqual([pool([s, s]).ours.pairs, pool([s, s]).ours.real], [100, 80])
})

test('an empty stratum estimates nothing, and a missing reading is an error', () => {
  const s = scoreApp({ both: 0, theirsOnly: 0, oursOnly: 3 }, [{ stratum: 'ours', verdict: 'real' }])
  assert.equal(s.theirs.pairs, 0)
  assert.equal(rates(s.theirs, s.all).precision, null)
  assert.throws(() => mergeReadings({ a: { pairs: [{ from: '/x', to: '/y', stratum: 'both' }] } }, [], []), /no reading/)
  const [lo, hi] = wilson(5, 10)
  assert.ok(lo < 0.5 && hi > 0.5)
})

test('a hand correction supplies a reading the readers mislabelled', () => {
  const reading = { a: { pairs: [{ from: '/x', to: '/y', stratum: 'ours' }] } }
  const out = mergeReadings(reading, [{ slug: 'a', from: '/z', to: '/y', verdict: 'real' }], [], { _note: '', 'a|/x|/y': { verdict: 'spurious', site: 's:1', reason: 'r' } })
  assert.equal(out[0].verdict, 'spurious')
  assert.equal(out[0].corrected, true)
})

test('a split only-ours stratum is estimated part by part, and bounds bracket the estimate', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const s = scoreApp({ both: 4, theirsOnly: 4, oursOnly: 30, oursShell: 20, oursOther: 10 }, [
    v('both', 'real'), v('both', 'real'), v('theirs', 'real'), v('theirs', 'spurious'),
    v('oursShell', 'spurious'), v('oursShell', 'spurious'), v('oursOther', 'real'), v('oursOther', 'real'),
  ])
  assert.equal(s.ours.pairs, 34)
  assert.equal(s.ours.real, 4 + 0 + 10)
  const b = bounds([s])
  const r = rates(s.ours, s.all).recall
  assert.ok(b.ours.recall[0] <= r && r <= b.ours.recall[1])
  assert.ok(b.theirs.precision[0] <= rates(s.theirs, s.all).precision)
})

test('with unclearAsReal an unclear verdict counts as real, for the sensitivity scenario', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const verdicts = [v('both', 'real'), v('theirs', 'real'), v('theirs', 'unclear'), v('theirs', 'spurious'), v('theirs', 'spurious'), v('ours', 'unclear')]
  const strata = { both: 2, theirsOnly: 20, oursOnly: 10 }
  assert.equal(scoreApp(strata, verdicts).strata.theirs.est, 5)
  const s = scoreApp(strata, verdicts, { unclearAsReal: true })
  assert.equal(s.strata.theirs.est, 10)
  assert.equal(s.strata.ours.est, 10)
  assert.equal(s.strata.theirs.unclear, 1)
})

test('a table cell is an integer per cent with its bounds, and a missing rate is a dash', () => {
  assert.equal(cell(0.666, [0.39, 0.861]), '67 (39--86)')
  assert.equal(cell(1, [0.731, 1]), '100 (73--100)')
  assert.equal(cell(null, [0, 1]), '--')
})

test('the shared and only-theirs strata may be split into parts, each estimated from its own readings', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const strata = { both: 10, theirsOnly: 6, oursOnly: 4, bothParts: [['both/both', 8], ['both/fresh', 2]], theirsParts: [['theirs/theirs', 6]], oursParts: [['ours/ours', 4]] }
  const s = scoreApp(strata, [v('both/both', 'real'), v('both/both', 'spurious'), v('both/fresh', 'real'), v('both/fresh', 'real'), v('theirs/theirs', 'spurious'), v('ours/ours', 'real')])
  assert.equal(s.strata['both/both'].est, 4)
  assert.equal(s.strata['both/fresh'].est, 2)
  assert.deepEqual([s.theirs.pairs, s.theirs.real], [16, 6])
  assert.deepEqual([s.ours.pairs, s.ours.real], [14, 10])
  assert.equal(s.own.both.hi, s.strata['both/both'].hi + s.strata['both/fresh'].hi)
  assert.equal(s.all, 10)
})

test('the macros take a name prefix, and the mifos shell macros need a shell part', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const strata = {}, apps = {}
  for (const slug of [...RIMA, ...CORPUS]) {
    strata[slug] = { both: 1, theirsOnly: 0, oursOnly: 0 }
    apps[slug] = scoreApp(strata[slug], [v('both', 'real')])
  }
  const verdicts = [{ slug: 'mifos', stratum: 'both', verdict: 'real', gated: false, corrected: false, readerVerdict: 'real' }]
  const names = (tex) => [...tex.matchAll(/\\newcommand\{\\([A-Za-z]+)\}/g)].map((x) => x[1])
  const plain = names(texMacros(apps, apps, verdicts, strata))
  const final = names(texMacros(apps, apps, verdicts, strata, 'HHFinal'))
  assert.ok(plain.length > 0 && plain.every((n) => n.startsWith('HH') && !n.startsWith('HHFinal')))
  assert.deepEqual(final, plain.map((n) => 'HHFinal' + n.slice(2)))
  assert.ok(plain.includes('HHMifosBoth') && !plain.some((n) => n.startsWith('HHMifosShell')))
})

test('per application, counts where our point precision and recall are at least theirs, and names the exceptions (C.4)', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const strata = {}, apps = {}
  // Everyone: one shared real pair, one real pair only each tool proposes (precision and recall tie).
  for (const slug of [...RIMA, ...CORPUS]) {
    strata[slug] = { both: 1, theirsOnly: 1, oursOnly: 1 }
    apps[slug] = scoreApp(strata[slug], [v('both', 'real'), v('theirs', 'real'), v('ours', 'real')])
  }
  // mifos: our only pair is spurious, so precision 1/2 against 1 and recall below theirs.
  apps.mifos = scoreApp(strata.mifos, [v('both', 'real'), v('theirs', 'real'), v('ours', 'spurious')])
  const verdicts = [{ slug: 'mifos', stratum: 'both', verdict: 'real', gated: false, corrected: false, readerVerdict: 'real' }]
  const macros = (tex) => Object.fromEntries([...tex.matchAll(/\\newcommand\{\\([A-Za-z]+)\}\{([^}]*)\}/g)].map((x) => [x[1], x[2]]))
  const m = macros(texMacros(apps, apps, verdicts, strata, 'HHX'))
  assert.equal(m.HHXApps, '13')
  assert.equal(m.HHXAppsPrecisionAtLeast, '12')
  assert.equal(m.HHXAppsPrecisionExceptions, 'mifos')
  assert.equal(m.HHXAppsRecallAtLeast, '12')
  assert.equal(m.HHXAppsRecallExceptions, 'mifos')
  assert.equal(m.HHXCorpusApps, '6')
  assert.equal(m.HHXCorpusAppsPrecisionAtLeast, '5')
  // Nothing excepted reads as the word none, never as an empty argument.
  const all = macros(texMacros(Object.fromEntries(Object.keys(apps).map((s) => [s, apps.alfresco])), apps, verdicts, strata, 'HHX'))
  assert.equal(all.HHXAppsPrecisionExceptions, 'none')
})

test('every precision and recall cell has plain numeric point, low and high macros in per cent, per group and per application, for the forest plot', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const strata = {}, apps = {}
  for (const slug of [...RIMA, ...CORPUS]) {
    strata[slug] = { both: 1, theirsOnly: 1, oursOnly: 1 }
    apps[slug] = scoreApp(strata[slug], [v('both', 'real'), v('theirs', 'real'), v('ours', 'spurious')])
  }
  const verdicts = [{ slug: 'mifos', stratum: 'both', verdict: 'real', gated: false, corrected: false, readerVerdict: 'real' }]
  const m = Object.fromEntries([...texMacros(apps, apps, verdicts, strata, 'HHX').matchAll(/\\newcommand\{\\([A-Za-z]+)\}\{([^}]*)\}/g)].map((x) => [x[1], x[2]]))
  const a = apps.alfresco, b = bounds([a])
  const one = (x) => (100 * x).toFixed(1)
  for (const [T, t] of [['Theirs', 'theirs'], ['Ours', 'ours']]) {
    const r = rates(a[t], a.all)
    assert.equal(m[`HHXAlfresco${T}PrecisionPoint`], one(r.precision))
    assert.equal(m[`HHXAlfresco${T}PrecisionLow`], one(b[t].precision[0]))
    assert.equal(m[`HHXAlfresco${T}PrecisionHigh`], one(b[t].precision[1]))
    assert.equal(m[`HHXAlfresco${T}RecallPoint`], one(r.recall))
    assert.equal(m[`HHXAlfresco${T}RecallLow`], one(b[t].recall[0]))
    assert.equal(m[`HHXAlfresco${T}RecallHigh`], one(b[t].recall[1]))
  }
  const p = pool(CORPUS.map((s) => apps[s])), pb = bounds(CORPUS.map((s) => apps[s]))
  assert.equal(m.HHXCorpusOursPrecisionPoint, one(rates(p.ours, p.all).precision))
  assert.equal(m.HHXCorpusOursRecallHigh, one(pb.ours.recall[1]))
  assert.equal(m.HHXCorpusNoMifosTheirsRecallLow !== undefined, true)
  assert.match(m.HHXAllTheirsPrecisionPoint, /^\d+\.\d$/)
})

test('every sampled spurious pair of the only-ours strata needs one listed cause, and the causes are counted per cause and per application (C.9)', () => {
  const sp = (slug, from, stratum = 'ours/fresh', verdict = 'spurious') => ({ slug, from, to: '/t', stratum, verdict })
  const verdicts = [sp('alfresco', '/a'), sp('alfresco', '/b'), sp('mifos', '/c', 'oursOther/fresh'), sp('mifos', '/d', 'oursOther/fresh', 'unclear'), sp('mifos', '/e', 'both/both', 'spurious'), sp('mifos', '/f', 'oursOther/fresh', 'real')]
  const causes = { _note: 'post hoc', 'alfresco|/a|/t': { cause: 'standin' }, 'alfresco|/b|/t': { cause: 'standin', note: 'x' }, 'mifos|/c|/t': { cause: 'hole' } }
  const c = causeCounts(verdicts, causes)
  assert.equal(c.total, 3)
  assert.deepEqual([c.byCause.standin, c.byCause.hole, c.byCause.misread], [2, 1, 0])
  assert.deepEqual(c.byApp.alfresco, { standin: 2, condition: 0, hole: 0, prefix: 0, notStayed: 0, misread: 0 })
  // A pair with no cause, an unknown cause and a cause for a pair that is not sampled spurious are all refused.
  assert.throws(() => causeCounts(verdicts, { 'alfresco|/a|/t': { cause: 'standin' }, 'mifos|/c|/t': { cause: 'hole' } }), /no cause for alfresco \/b -> \/t/)
  assert.throws(() => causeCounts(verdicts, { ...causes, 'mifos|/c|/t': { cause: 'bad' } }), /unknown cause "bad"/)
  assert.throws(() => causeCounts(verdicts, { ...causes, 'mifos|/f|/t': { cause: 'hole' } }), /not a sampled spurious pair/)
})

test('the macros give the sampled spurious count and one count per cause, summing to it (C.9)', () => {
  const v = (stratum, verdict) => ({ stratum, verdict })
  const strata = {}, apps = {}
  for (const slug of [...RIMA, ...CORPUS]) {
    strata[slug] = { both: 1, theirsOnly: 0, oursOnly: 1 }
    apps[slug] = scoreApp(strata[slug], [v('both', 'real'), v('ours', 'spurious')])
  }
  const verdicts = [{ slug: 'alfresco', from: '/a', to: '/t', stratum: 'ours', verdict: 'spurious', gated: false, corrected: false, readerVerdict: 'spurious' }]
  const m = Object.fromEntries([...texMacros(apps, apps, verdicts, strata, 'HHFinal', { 'alfresco|/a|/t': { cause: 'standin' } }).matchAll(/\\newcommand\{\\([A-Za-z]+)\}\{([^}]*)\}/g)].map((x) => [x[1], x[2]]))
  assert.equal(m.HHFinalSpuriousSampled, '1')
  assert.equal(m.HHFinalSpuriousCauseStandin, '1')
  assert.equal(m.HHFinalSpuriousCauseNotStayed, '0')
  assert.equal(m.HHFinalSpuriousAlfresco, '1')
  assert.equal(m.HHFinalSpuriousAlfrescoStandin, '1')
  assert.equal(m.HHFinalSpuriousAlfrescoHole, '0')
  // Without a causes file the other macros are as before and these are absent.
  assert.equal(macrosOf(texMacros(apps, apps, verdicts, strata, 'HHFinal')).HHFinalSpuriousSampled, undefined)
})

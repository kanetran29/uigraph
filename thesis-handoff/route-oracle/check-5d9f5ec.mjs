#!/usr/bin/env node
// Checks the harness against the values an AI analyst (a separate AI session) computed after the fact, with Python scripts, on
// the per-level graphs and ledgers of extractor 5d9f5ec (rq3-estimates-2026-11-22/levels-5d9f5ec,
// and report-5d9f5ec.txt beside it). The harness reads the same inputs through its own code
// (scope-ablation.mjs --levels-dir, score-ground-truth.mjs, loss-breakdown.mjs, diagnose-attribution.mjs
// and compare.mjs) and every figure the analyst reported must come out equal.
//
//   pnpm -s exec tsx check-5d9f5ec.mjs [--quick] [--work <dir>]
//
// --quick checks the ablation ladder, the all-screens level, the fair baseline and the all-screens
// row of the ground truth, which read graphs and ledgers only. Without it the compare.mjs figures are
// checked too: it re-reads the ctrl ledgers with the current loss-breakdown.mjs (to record the holder
// of each construct) and the remaining losses with the adapter of 5d9f5ec (git archive into the work
// directory), then runs compare.mjs on the official raw data of the run. It prints one line per figure
// and exits 1 when any differs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HERE = import.meta.dirname
const argv = process.argv.slice(2)
const flag = (n, d) => { const i = argv.indexOf(n); return i > -1 ? argv[i + 1] : d }
const HOME = os.homedir()
const LEVELS = flag('--levels', path.join(HOME, 'personal/uigraph-work/rq3-estimates-2026-11-22/levels-5d9f5ec'))
const B11 = flag('--b11', path.join(HOME, 'personal/uigraph-work/remeasure-b11/round'))
const CORPUS = flag('--corpus', path.join(HOME, 'personal/uigraph-corpus'))
const WORK = path.resolve(flag('--work', path.join(HOME, 'personal/uigraph-work/rq3-harness-check')))
const quick = argv.includes('--quick')
const REPO = path.resolve(HERE, '..', '..')
const APPS = JSON.parse(fs.readFileSync(path.join(HERE, 'corpus.json'), 'utf8')).repos.map((r) => [r.slug, r.appDir])
fs.mkdirSync(WORK, { recursive: true })

const tsx = (script, args, opts = {}) => execFileSync('pnpm', ['-s', 'exec', 'tsx', path.join(HERE, script), ...args], { cwd: HERE, encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 28, ...opts })
const macros = (tex) => Object.fromEntries([...tex.matchAll(/\\newcommand\{\\([A-Za-z]+)\}\{([^\n]*)\}$/gm)].map((m) => [m[1], m[2]]))
const rows = []
/** Records one figure: the macro (or label), the analyst's value, the harness's. */
const expect = (name, analyst, got) => rows.push({ name, analyst: String(analyst), got: String(got) })
const pcs = (v) => `${v}\\,\\%`

// ------------------------------------------------------------------ ablation ladder, all-screens, fair baseline
const ablOut = path.join(WORK, 'ablation')
tsx('scope-ablation.mjs', ['--corpus', CORPUS, '--out', ablOut, '--levels-dir', LEVELS, '--all-screens', '--tex', path.join(WORK, 'ablation.tex')])
const A = macros(fs.readFileSync(path.join(WORK, 'ablation.tex'), 'utf8'))

expect('PostHocLadderLost', 454, A.PostHocLadderLost)
const ladder = {
  Owned: [0, 0, 0, 24], Nesting: [190, 242, 0, 24], Rooted: [300, 360, 0, 26], Outlet: [306, 366, 0, 36],
  Class: [326, 394, 20, 36], Full: [331, 402, 25, 36], All: [361, 454, 33, 36],
}
for (const [l, [rec, placed, svc, must]] of Object.entries(ladder)) {
  expect(`PostHocLadder${l}Recovered`, rec, A[`PostHocLadder${l}Recovered`])
  expect(`PostHocLadder${l}Placed`, placed, A[`PostHocLadder${l}Placed`])
  expect(`PostHocLadder${l}ServiceRecovered`, svc, A[`PostHocLadder${l}ServiceRecovered`])
  expect(`PostHocLadder${l}Must`, must, A[`PostHocLadder${l}Must`])
}
expect('PostHocAttrShareOfAllScreens', pcs('91.7'), A.PostHocAttrShareOfAllScreens)
expect('PostHocAttrShareOfAllScreensMedian', pcs('83.4'), A.PostHocAttrShareOfAllScreensMedian)
expect('PostHocAttrShareOfAllScreensNoMifos', pcs('80.3'), A.PostHocAttrShareOfAllScreensNoMifos)
expect('PostHocFairAttributedPairs', 51518, A.PostHocFairAttributedPairs)
expect('PostHocFairAllScreensPairs', 157966, A.PostHocFairAllScreensPairs)
expect('PostHocFairShare', pcs('32.6'), A.PostHocFairShare)
expect('PostHocFairFactor', '3.07', A.PostHocFairFactor)
expect('PostHocFairFactorNoMifos', '1.78', A.PostHocFairFactorNoMifos)
expect('PostHocFairFactorMedian', '1.47', A.PostHocFairFactorMedian)
expect('PostHocFairFactorMin', '1.36', A.PostHocFairFactorMin)
expect('PostHocFairFactorMax', '3.36', A.PostHocFairFactorMax)
// The ablation table the analyst's ablation.py printed, unchanged by this work.
for (const [l, s, p] of [['Owned', 1372, 1774], ['Nesting', 1644, 2688], ['Rooted', 1773, 43892], ['Outlet', 1789, 50489], ['Full', 1838, 53292], ['Class', 1828, 52882]]) {
  expect(`Ablation${l}Sites`, s, A[`Ablation${l}Sites`])
  expect(`Ablation${l}Pairs`, p, A[`Ablation${l}Pairs`])
}
expect('AblationCallGraphNetSites', 10, A.AblationCallGraphNetSites)
expect('AblationCallGraphNetPairs', 410, A.AblationCallGraphNetPairs)
expect('BaselineFactorMin', '1.7', A.BaselineFactorMin)
expect('BaselineFactorMax', '18.4', A.BaselineFactorMax)

// ------------------------------------------------------------------ all-screens row of the ground truth
for (const [app, prefix, prec] of [['alfresco', 'GTAlf', '41.8'], ['realworld', 'GT', '48.2']]) {
  const tex = path.join(WORK, `gt-${app}.tex`)
  tsx('score-ground-truth.mjs', ['--truth', path.join(HERE, 'ground-truth', `${app}.json`), '--prefix', prefix, '--db', `full=${path.join(LEVELS, `${app}.full.db`)}`, '--tex', tex])
  const G = macros(fs.readFileSync(tex, 'utf8'))
  expect(`${prefix}TrivialPrecision (${app})`, pcs(prec), G[`${prefix}TrivialPrecision`])
  expect(`${prefix}TrivialRecall (${app})`, pcs('100.0'), G[`${prefix}TrivialRecall`])
}

// ------------------------------------------------------------------ compare.mjs on the official raw data
if (!quick) {
  const SRC = path.join(WORK, 'src-5d9f5ec')
  if (!fs.existsSync(path.join(SRC, 'packages'))) {
    fs.mkdirSync(SRC, { recursive: true })
    execFileSync('bash', ['-c', `git -C ${REPO} archive 5d9f5ec packages package.json pnpm-workspace.yaml tsconfig.base.json | tar -x -C ${SRC}`])
    // The archive holds no node_modules; the workspace's own are linked in, package by package, as the analyst's setup-src.sh does.
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(SRC, 'node_modules'))
    for (const p of fs.readdirSync(path.join(SRC, 'packages'))) {
      const from = path.join(REPO, 'packages', p, 'node_modules')
      if (!fs.existsSync(from)) continue
      const to = path.join(SRC, 'packages', p, 'node_modules')
      fs.mkdirSync(path.join(to, '@ui-graph'), { recursive: true })
      for (const e of fs.readdirSync(from, { withFileTypes: true })) {
        if (e.name === '@ui-graph') continue
        fs.symlinkSync(fs.realpathSync(path.join(from, e.name)), path.join(to, e.name))
      }
      if (fs.existsSync(path.join(from, '@ui-graph'))) {
        for (const e of fs.readdirSync(path.join(from, '@ui-graph'))) {
          fs.symlinkSync(path.join(SRC, 'packages', path.basename(fs.realpathSync(path.join(from, '@ui-graph', e)))), path.join(to, '@ui-graph', e))
        }
      }
    }
  }
  const before = path.join(WORK, 'before'), after = path.join(WORK, 'after')
  fs.rmSync(before, { recursive: true, force: true }); fs.rmSync(after, { recursive: true, force: true })
  fs.mkdirSync(path.join(before, 'raw'), { recursive: true }); fs.mkdirSync(path.join(after, 'raw'), { recursive: true })
  fs.copyFileSync(path.join(B11, 'ctrl', 'results.json'), path.join(before, 'results.json'))
  fs.copyFileSync(path.join(B11, 'fin', 'results.json'), path.join(after, 'results.json'))
  let same = 0
  for (const [slug, appDir] of APPS) {
    const app = path.join(CORPUS, slug, appDir)
    for (const k of ['B']) {
      fs.copyFileSync(path.join(B11, 'ctrl', 'raw', `${slug}.${k}.json`), path.join(before, 'raw', `${slug}.${k}.json`))
      fs.copyFileSync(path.join(B11, 'fin', 'raw', `${slug}.${k}.json`), path.join(after, 'raw', `${slug}.${k}.json`))
    }
    fs.copyFileSync(path.join(B11, 'fin', 'raw', `${slug}.L.json`), path.join(after, 'raw', `${slug}.L.json`))
    const ctrl = path.join(before, 'raw', `${slug}.L.json`)
    execFileSync('node', ['--max-old-space-size=6144', path.join(HERE, 'loss-breakdown.mjs'), app, path.join(LEVELS, `${slug}.ctrl.db`), '--routes', path.join(B11, 'ctrl', 'raw', `${slug}.C.json`), '--json', ctrl], { cwd: HERE, stdio: 'pipe', maxBuffer: 1 << 28 })
    // The regenerated ctrl ledger must be the official one, the holder aside.
    const strip = (f) => JSON.stringify(JSON.parse(fs.readFileSync(f, 'utf8')).rows.map(({ holder, ...r }) => r))
    if (strip(ctrl) === strip(path.join(B11, 'ctrl', 'raw', `${slug}.L.json`))) same += 1
    execFileSync('pnpm', ['-s', 'exec', 'tsx', path.join(HERE, 'diagnose-attribution.mjs'), app, path.join(after, 'raw', `${slug}.L.json`), ctrl, path.join(LEVELS, `${slug}.full.db`), path.join(after, 'raw', `${slug}.diag.json`)],
      { cwd: HERE, stdio: 'pipe', maxBuffer: 1 << 28, env: { ...process.env, UIGRAPH_ADAPTER: path.join(SRC, 'packages/adapter-angular/src/index.ts') } })
  }
  expect('ctrl ledgers regenerated equal the official ones (holder aside)', `${APPS.length} of ${APPS.length}`, `${same} of ${APPS.length}`)
  const texFile = path.join(WORK, 'before-after.tex')
  execFileSync('node', [path.join(HERE, 'compare.mjs'), before, after, '--tex', texFile], { cwd: HERE, stdio: 'pipe', maxBuffer: 1 << 26 })
  const tex = fs.readFileSync(texFile, 'utf8')
  const C = macros(tex)
  const remaining = (label) => new RegExp(`${label} & .* & (\\d+) \\\\\\\\`).exec(tex)?.[1]
  expect('TabRemaining: outside components, target known only at run time', 11, remaining('Outside components, target known only at run time'))
  expect('TabRemaining: outside components, origin not placed', 3, remaining('Outside components, origin not placed'))
  expect('TabRemaining: outside components, no edge', 9, remaining('Outside components, no edge'))
  for (const [k, v] of [['AttrLost', 454], ['AttrRecovered', 331], ['AttrRemaining', 123], ['AttrRemainingDynamic', 71], ['AttrRemainingUnplaced', 43], ['AttrRemainingLost', 9], ['AttrServiceLost', 48], ['AttrServiceRecovered', 25],
    ['PostHocAttrSharedLost', 406], ['PostHocAttrSharedRecovered', 306], ['PostHocInScope', 1775],
    ['PostHocAttrUnrecoveredBefore', 454], ['PostHocAttrUnrecoveredAfter', 123], ['PostHocAttrUnrecoveredNoScope', 52],
    ['PostHocAllUnrecoveredBefore', 608], ['PostHocAllUnrecoveredAfter', 272],
    ['PostHocSvcRecovered', 25], ['PostHocSvcRecoveredAtTop', 2], ['PostHocSvcRecoveredOnNinetyFivePercent', 3],
    ['PostHocMustConstructsBefore', 24], ['PostHocMustConstructsAfter', 36], ['PostHocMustConstructsDelta', 12],
    ['PostHocMustDeltaRealworld', 2], ['PostHocMustDeltaKdash', 2], ['PostHocMustDeltaMifos', 8],
    ['PostHocMustDeltaAlfresco', 0], ['PostHocMustDeltaGhostfolio', 0], ['PostHocMustDeltaBitwarden', 0],
  ]) expect(k, v, C[k])
  for (const [k, v] of [['PostHocAttrSharedRecoveredRate', '75.4'], ['AttrServiceRecoveredShare', '52.1'], ['PostHocAttrRecoveredFromSharedShare', '92.4'], ['PostHocAttrRecoveredFromServiceShare', '7.6'],
    ['PostHocAttrUnrecoveredBeforeShare', '25.6'], ['PostHocAttrUnrecoveredAfterShare', '6.9'], ['PostHocAttrUnrecoveredNoScopeShare', '2.9'],
    ['PostHocAllUnrecoveredBeforeShare', '34.3'], ['PostHocAllUnrecoveredAfterShare', '15.3']]) expect(k, pcs(v), C[k])
  // The analyst classified the holder by file name; this reads it from the syntax tree.
  const kinds = { Service: [23, 16], Guard: [12, 7], BaseClass: [4, 2], Directive: [3, 0], Effect: [2, 0], Interceptor: [2, 0], ErrorHandler: [2, 0] }
  for (const [k, [lost, rec]] of Object.entries(kinds)) {
    expect(`PostHocHolder${k}Lost`, lost, C[`PostHocHolder${k}Lost`])
    expect(`PostHocHolder${k}Recovered`, rec, C[`PostHocHolder${k}Recovered`])
  }
}

const w = Math.max(...rows.map((r) => r.name.length))
let bad = 0
for (const r of rows) {
  const ok = r.analyst === r.got
  if (!ok) bad += 1
  console.log(`${ok ? 'match   ' : 'MISMATCH'}  ${r.name.padEnd(w)}  analyst ${r.analyst.padEnd(10)} harness ${r.got}`)
}
console.log(`${rows.length} figures, ${bad} mismatches`)
process.exit(bad ? 1 : 0)

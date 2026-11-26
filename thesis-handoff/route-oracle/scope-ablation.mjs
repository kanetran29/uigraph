#!/usr/bin/env node
// The attribution ablation: what each mechanism of Section 3 contributes, on the same corpus.
//
// The width table compares the computed attribution with the widest attribution there is. That
// says how much narrower the analysis is than doing nothing, but not whether its extra
// mechanisms earn their place against a simpler analysis. This harness answers that by
// extracting every application once per level, each level withholding every mechanism above
// it, and reporting what each one recovers and how wide its scopes are. The width table is
// read from the `full` rows of the same measurement (a script of its own once measured it from
// whatever graph was last on disk, and went stale when the extractor changed), so the two
// tables cannot disagree about the computed attribution:
//
//   owned    the routed component's own file only -- direct ownership.
//   nesting  plus component containment.
//   rooted   plus the shell rule: what Oshima and Kishi (2018) reach, since they assemble
//            page information from the root component as well as the components beneath it.
//   outlet   plus router-outlet descent.
//   full     plus the injected-service join: the proposed analysis.
//
// `full` is not re-extracted: the level that produced the published graph is the graph on
// disk, so the corpus is extracted LEVELS.length - 1 times per application.
//
// `class` is measured beside the chain: `full` with the per-class service join of the earlier
// version in place of the call graph. `full` minus `outlet` is therefore what the service join,
// the call graph and the guard and effect stand-ins earn together, and only `full` minus `class`
// is the call graph's own contribution, which is emitted as \AblationCallGraph* in sites, in
// pairs, and as the site sets that differ in each direction.
//
// The levels are nested by construction (attribute.ts withholds results rather than computing
// them differently), and that is checked here on the real graphs rather than assumed: a level
// whose (site, screen) set is not a subset of the next one's is a defect in the switch, and
// this harness refuses to emit a table in that case.
//
// Usage: pnpm exec tsx scope-ablation.mjs --corpus <dir> --out <dir> [--tex <file>] [--apps a,b,c]
//        [--keep <slug>]  which application's per-level databases to keep (default realworld)
//        [--from <ablation.json>]  write --tex from counts an earlier run recorded, extracting nothing
import { DatabaseSync } from 'node:sqlite'
import { execFileSync, execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { extractorStamp } from './provenance.mjs'
import { pairsOfGraph } from './site-pairs.mjs'
import { ladderOf, median, nestedProblem, pc } from './rq3-figures.mjs'

const LEVELS = ['owned', 'nesting', 'rooted', 'outlet', 'full']
// Measured beside the chain, not in it: `full` with the per-class join of the earlier version in
// place of the call graph, so what the call graph changes can be counted pair by pair.
const BESIDE = ['class']
/** The levels in the order the ladder of recovered constructs reads them: each recovers a superset of the one before it. */
const LADDER = ['owned', 'nesting', 'rooted', 'outlet', 'class', 'full']
const LOSS_BREAKDOWN = path.join(import.meta.dirname, 'loss-breakdown.mjs')
const EXTRACTOR = path.resolve(path.join(import.meta.dirname, '..', '..'))
const CLI = `pnpm -s --dir ${EXTRACTOR} exec tsx ${path.join(EXTRACTOR, 'packages', 'cli', 'src', 'cli.ts')}`

const argv = process.argv.slice(2)
const flag = (n, d) => { const i = argv.indexOf(n); return i > -1 ? argv[i + 1] : d }
const corpus = flag('--corpus')
const outDir = flag('--out')
const levelsDir = flag('--levels-dir')
const from = flag('--from')
if ((!corpus && !levelsDir && !from) || !outDir) {
  console.error('usage: pnpm exec tsx scope-ablation.mjs --corpus <dir> --out <dir> [--tex <file>] [--apps a,b,c]\n' +
    '         [--baseline <dir of <app>.ctrl.L.json>] [--routes <dir of <app>.C.json>] [--all-screens]\n' +
    '       or --levels-dir <dir of <app>.<level>.db and <app>.<level>.L.json, ctrl being the baseline> instead of extracting')
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

// Where each application's database lives under the corpus. The same layout the other
// harnesses use; a workspace application keeps its database beside the project it maps.
/** Display name of a corpus application in the generated LaTeX. */
const display = (s) => (s === 'k8sdash' ? 'k8s dashboard' : s)
const APPS = {
  realworld: '.',
  alfresco: 'projects/aca-content',
  ghostfolio: 'apps/client',
  k8sdash: 'modules/web',
  bitwarden: 'apps/web',
  mifos: '.',
}
const only = flag('--apps') ? flag('--apps').split(',') : Object.keys(APPS)
/** The one application whose per-level databases are kept, for scoring against a ground truth. */
const keep = flag('--keep', 'realworld')

/** The (site, screen) pairs a database's graph asserts (see site-pairs.mjs). */
function pairsOf(dbPath) {
  const db = new DatabaseSync(dbPath)
  return pairsOfGraph(JSON.parse(db.prepare("select json from docs where key='graph'").get().json))
}

/** The graph document of a database, as one string, to tell two levels' graphs apart. */
const graphText = (dbPath) => new DatabaseSync(dbPath).prepare("select json from docs where key='graph'").get().json

/**
 * The width macros (the table's two columns, mean scope and all-screens pairs, are in the ablation
 * table), from the `full` rows: how many (site, screen) pairs the
 * computed attribution asserts against the pairs of the widest attribution there is, which
 * assigns every site to every screen. The ratio is the factor by which the analysis is narrower;
 * near one it discriminates little. Refuses an application with no site or no screen, for which
 * no ratio exists, and one that attributes more pairs than the widest attribution, which a set
 * of pairs cannot.
 */
function baselineTex(rows) {
  const b = rows.map((r) => ({ slug: r.slug, screens: r.screens, sites: r.levels.full.sites, attributed: r.levels.full.pairs,
    trivial: r.levels.full.sites * r.screens }))
  const empty = b.filter((r) => !r.sites || !r.screens)
  if (empty.length) throw new Error(`${empty.map((r) => r.slug).join(', ')} yielded no site or no screen, so no ratio can be formed for them`)
  const broken = b.filter((r) => r.attributed > r.trivial)
  if (broken.length) throw new Error(`${broken.map((r) => r.slug).join(', ')} attributed more (site, screen) pairs than the all-screens baseline, which is impossible`)
  const fac = (r) => r.trivial / r.attributed
  const sharpest = b.reduce((a, r) => (fac(r) > fac(a) ? r : a))
  const bluntest = b.reduce((a, r) => (fac(r) < fac(a) ? r : a))
  let out = ''
  const mean = (r) => r.attributed / r.sites
  out += `\\newcommand{\\BaselineApps}{${b.length}}\n`
  out += `\\newcommand{\\BaselineFactorMin}{${fac(bluntest).toFixed(1)}}\n`
  out += `\\newcommand{\\BaselineFactorMax}{${fac(sharpest).toFixed(1)}}\n`
  out += `\\newcommand{\\BaselineBluntest}{${display(bluntest.slug)}}\n`
  out += `\\newcommand{\\BaselineBluntestScope}{${mean(bluntest).toFixed(1)}}\n`
  out += `\\newcommand{\\BaselineBluntestScreens}{${bluntest.screens}}\n`
  out += `\\newcommand{\\BaselineBluntestShare}{${((mean(bluntest) / bluntest.screens) * 100).toFixed(0)}\\,\\%}\n`
  out += `\\newcommand{\\BaselineSharpest}{${display(sharpest.slug)}}\n`
  out += `\\newcommand{\\BaselineSharpestAttributed}{${sharpest.attributed}}\n`
  out += `\\newcommand{\\BaselineSharpestTrivial}{${sharpest.trivial}}\n`
  out += `\\newcommand{\\BaselineMeanScopeMin}{${Math.min(...b.map(mean)).toFixed(1)}}\n`
  out += `\\newcommand{\\BaselineMeanScopeMax}{${Math.max(...b.map(mean)).toFixed(1)}}\n`
  return out + fairBaselineTex(rows)
}

/**
 * The fair baseline: the all-screens assignment that keeps the owned sites on their own screens,
 * which every level asserts, and puts every other site on every screen. The width macros above
 * divide by an assignment no analysis would make (an owned site is on one screen by construction);
 * this divides the pairs attribution adds by the pairs the same sites would be given without it.
 * Refuses an application with no site beyond the owned ones, or that attributes no pair beyond
 * them, for which no ratio exists. These macros are post hoc.
 */
function fairBaselineTex(rows) {
  const f = rows.map((r) => ({ slug: r.slug, attributed: r.levels.full.pairs - r.levels.owned.pairs, trivial: (r.levels.full.sites - r.levels.owned.sites) * r.screens }))
  const none = f.filter((r) => r.trivial <= 0)
  if (none.length) throw new Error(`${none.map((r) => r.slug).join(', ')} has no site beyond the owned ones, so the fair ratio does not exist for it`)
  const flat = f.filter((r) => r.attributed <= 0)
  if (flat.length) throw new Error(`${flat.map((r) => r.slug).join(', ')} attributes no pair beyond the owned ones, so the fair ratio does not exist for it`)
  const broken = f.filter((r) => r.attributed > r.trivial)
  if (broken.length) throw new Error(`${broken.map((r) => r.slug).join(', ')} attributed more pairs beyond the owned ones than the fair baseline, which is impossible`)
  const sum = (xs, k) => xs.reduce((a, r) => a + r[k], 0)
  const ratio = (xs) => (xs.length ? (sum(xs, 'trivial') / sum(xs, 'attributed')).toFixed(2) : 'n/a')
  const factors = f.map((r) => r.trivial / r.attributed)
  const kv = [
    ['PostHocFairAttributedPairs', sum(f, 'attributed')], ['PostHocFairAllScreensPairs', sum(f, 'trivial')],
    ['PostHocFairShare', pc(sum(f, 'attributed'), sum(f, 'trivial'))], ['PostHocFairFactor', ratio(f)],
    ['PostHocFairFactorNoMifos', ratio(f.filter((r) => r.slug !== 'mifos'))],
    ['PostHocFairFactorMedian', median(factors).toFixed(2)], ['PostHocFairFactorMin', Math.min(...factors).toFixed(2)], ['PostHocFairFactorMax', Math.max(...factors).toFixed(2)],
  ]
  return kv.map(([k, v]) => `\\newcommand{\\${k}}{${v}}\n`).join('')
}

/**
 * The ladder macros: for each level, the constructs of the baseline ledger's attribution classes it
 * recovers, those it places (recovered, or placed with a target only the run time knows), the service-class
 * ones it recovers, and the constructs that earn must; and, when the all-screens level was
 * measured, the share of what it recovers that attribution recovers. Post hoc.
 */
function ladderTex(rows) {
  const have = rows.filter((r) => r.ladder)
  if (!have.length) return ''
  if (have.length !== rows.length) throw new Error(`${rows.filter((r) => !r.ladder).map((r) => r.slug).join(', ')} were measured before the ladder of recovered constructs was recorded; run the ablation again`)
  const levels = Object.keys(rows[0].ladder)
  if (rows.some((r) => Object.keys(r.ladder).join() !== levels.join())) throw new Error('the applications were measured at different levels, so the ladder cannot be summed')
  const total = (l, f) => rows.reduce((a, r) => a + f(r.ladder[l]), 0)
  let out = '\n% Post hoc: figures computed after the results of the run were seen, not fixed beforehand; the thesis marks them with a dagger.\n'
  out += `\\newcommand{\\PostHocLadderLost}{${rows.reduce((a, r) => a + r.attrLost, 0)}}\n`
  for (const l of levels) {
    const cap = l[0].toUpperCase() + l.slice(1)
    out += `\\newcommand{\\PostHocLadder${cap}Recovered}{${total(l, (v) => v.recovered.length)}}\n`
    out += `\\newcommand{\\PostHocLadder${cap}Placed}{${total(l, (v) => v.placed)}}\n`
    out += `\\newcommand{\\PostHocLadder${cap}ServiceRecovered}{${total(l, (v) => v.serviceRecovered)}}\n`
    out += `\\newcommand{\\PostHocLadder${cap}Must}{${total(l, (v) => v.must)}}\n`
  }
  if (levels.includes('all')) {
    const share = (xs) => (xs.length ? pc(xs.reduce((a, r) => a + r.ladder.full.recovered.length, 0), xs.reduce((a, r) => a + r.ladder.all.recovered.length, 0)) : 'n/a')
    const per = rows.filter((r) => r.ladder.all.recovered.length).map((r) => r.ladder.full.recovered.length / r.ladder.all.recovered.length)
    out += `\\newcommand{\\PostHocAttrShareOfAllScreens}{${share(rows)}}\n`
    out += `\\newcommand{\\PostHocAttrShareOfAllScreensMedian}{${per.length ? pc(median(per), 1) : 'n/a'}}\n`
    out += `\\newcommand{\\PostHocAttrShareOfAllScreensNoMifos}{${share(rows.filter((r) => r.slug !== 'mifos'))}}\n`
  }
  return out
}

const rows = []
// Re-emitting the table from counts already measured, so the wording or the layout can be
// changed without extracting the corpus twenty-four times again.
if (from) rows.push(...JSON.parse(readFileSync(from, 'utf8')).rows)
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'))
const { UIGRAPH_SCOPE_LAYERS: _unset, ...ENV_DEFAULT } = process.env
const allScreens = argv.includes('--all-screens')
/** The levels measured beyond the ladder: the all-screens ceiling, which only an extractor that implements UIGRAPH_SCOPE_LAYERS=all can give (see ALL-SCREENS-PATCH.md). */
const CEILING = allScreens ? ['all'] : []
/**
 * The extractor ignores a UIGRAPH_SCOPE_LAYERS value it does not know and runs the full analysis, so
 * the all-screens graph of every application being equal to its full graph means it does not
 * implement the level. One application may differ by nothing (realworld has no site to add), so
 * the refusal is on all of them together.
 */
const allSameAsFull = []
function noteAllLevel(slug, allGraph, fullGraph) {
  if (allGraph === fullGraph) allSameAsFull.push(slug)
}

for (const slug of from ? [] : only) {
  if (!APPS[slug]) { console.error(`  ${slug}: not a corpus application, skipped`); continue }
  const measured = {}
  const ledgers = {}
  let baseline

  if (levelsDir) {
    const need = (f) => { if (!existsSync(f)) throw new Error(`${slug}: ${f} does not exist, and the levels directory must hold every level's database and ledger`); return f }
    for (const level of [...LEVELS, ...BESIDE, ...CEILING]) {
      const dbFile = need(path.join(levelsDir, `${slug}.${level}.db`))
      if (!CEILING.includes(level)) measured[level] = pairsOf(dbFile)
      ledgers[level] = readJson(need(path.join(levelsDir, `${slug}.${level}.L.json`)))
    }
    const base = path.join(levelsDir, `${slug}.ctrl.L.json`)
    if (!existsSync(base)) throw new Error(`no baseline ledger for ${slug}: ${base}`)
    baseline = readJson(base)
    if (allScreens) noteAllLevel(slug, graphText(path.join(levelsDir, `${slug}.all.db`)), graphText(path.join(levelsDir, `${slug}.full.db`)))
  } else {
    const appPath = path.join(corpus, slug, APPS[slug])
    const db = path.join(appPath, 'uigraph.db')
    if (!existsSync(db)) { console.error(`  ${slug}: no uigraph.db at ${db}, skipped`); continue }
    const routes = flag('--routes') ? path.join(flag('--routes'), `${slug}.C.json`) : null
    /** The loss ledger of `snap`, a database of this application, written to <out>/<slug>.<name>.L.json. */
    const ledgerOf = (snap, name) => {
      const out = path.join(outDir, `${slug}.${name}.L.json`)
      execFileSync('node', ['--max-old-space-size=6144', LOSS_BREAKDOWN, appPath, snap, ...(routes && existsSync(routes) ? ['--routes', routes] : []), '--json', out], { stdio: 'pipe', maxBuffer: 1 << 28 })
      return readJson(out)
    }

    // The published figures are measured on this database, so it is restored byte for byte
    // before this harness returns, and the restore is verified by hash.
    const backup = path.join(outDir, `${slug}.full.uigraph.db`)
    copyFileSync(db, backup)
    const before = createHash('sha256').update(readFileSync(db)).digest('hex')

    try {
      for (const level of [...LEVELS, ...BESIDE, ...CEILING]) {
        if (level === 'full') {
          // Not re-extracted: the level that produced the published graph is the graph on disk.
          measured.full = pairsOf(backup)
          ledgers.full = ledgerOf(backup, 'full')
          continue
        }
        execSync(`${CLI} map ${appPath} --adapter angular --attribution`, {
          stdio: 'pipe', env: { ...process.env, UIGRAPH_SCOPE_LAYERS: level },
        })
        const snap = path.join(outDir, `${slug}.${level}.uigraph.db`)
        copyFileSync(db, snap)
        if (CEILING.includes(level)) noteAllLevel(slug, graphText(snap), graphText(backup))
        else measured[level] = pairsOf(snap)
        ledgers[level] = ledgerOf(snap, level)
        // Only the application scored against a ground truth needs its databases afterwards.
        // Keeping one per level for every application is several gigabytes of derived data
        // whose only published form is the counts below.
        if (keep !== slug) rmSync(snap, { force: true })
      }
      // The baseline is the same extractor without attribution, which the ladder is read against.
      if (flag('--baseline')) {
        const dirB = flag('--baseline')
        baseline = readJson([`${slug}.ctrl.L.json`, `${slug}.L.json`].map((f) => path.join(dirB, f)).find(existsSync) ?? path.join(dirB, `${slug}.ctrl.L.json`))
      } else {
        execSync(`${CLI} map ${appPath} --adapter angular`, { stdio: 'pipe', env: ENV_DEFAULT })
        baseline = ledgerOf(db, 'ctrl')
      }
    } finally {
      copyFileSync(backup, db)
      if (keep !== slug) rmSync(backup, { force: true })
      const after = createHash('sha256').update(readFileSync(db)).digest('hex')
      if (after !== before) throw new Error(`${slug}: the corpus database was not restored (${before.slice(0, 12)} -> ${after.slice(0, 12)})`)
    }
  }

  // Nested by construction; checked, because a switch that is not nested makes every
  // comparison below meaningless and the defect would otherwise be invisible.
  for (let i = 1; i < LEVELS.length; i += 1) {
    const lo = measured[LEVELS[i - 1]].pairs, hi = measured[LEVELS[i]].pairs
    const escaped = [...lo].filter((p) => !hi.has(p))
    if (escaped.length) {
      throw new Error(`${slug}: ${escaped.length} (site, screen) pairs are in ${LEVELS[i - 1]} but not in ${LEVELS[i]}, ` +
        `so the levels are not nested; first: ${escaped[0].replace('\u0000', ' @ ')}`)
    }
  }

  const row = { slug, screens: measured.full.screens, levels: {},
    // Pairs only one of the two service treatments asserts: what the call graph drops from the
    // per-class join, and what it reaches that the join never did (a service another calls).
    classOnly: [...measured.class.pairs].filter((x) => !measured.full.pairs.has(x)).length,
    fullOnly: [...measured.full.pairs].filter((x) => !measured.class.pairs.has(x)).length,
    // The same two differences on the sites themselves, which is what coverage counts.
    classOnlySites: [...measured.class.sites].filter((x) => !measured.full.sites.has(x)).length,
    fullOnlySites: [...measured.full.sites].filter((x) => !measured.class.sites.has(x)).length }
  for (const l of [...LEVELS, ...BESIDE]) {
    const m = measured[l]
    row.levels[l] = { pairs: m.pairs.size, sites: m.sites.size, edges: m.edges, nodes: m.nodes,
      mean: m.sites.size ? m.pairs.size / m.sites.size : 0 }
  }
  // The recovered constructs, level by level, against the baseline ledger: post hoc figures.
  row.ladder = {}
  for (const l of [...LADDER, ...CEILING]) {
    const r = ladderOf(baseline, ledgers[l])
    row.attrLost = r.lost
    row.ladder[l] = { recovered: r.recovered, placed: r.placed, serviceRecovered: r.serviceRecovered, must: r.must }
  }
  const unnested = nestedProblem(Object.entries(row.ladder).map(([level, v]) => ({ level, recovered: v.recovered })))
  if (unnested) throw new Error(`${slug}: ${unnested}, so the levels' recovered constructs are not nested`)
  rows.push(row)
  console.error(`  ${slug.padEnd(11)} screens=${String(row.screens).padStart(3)} ` +
    LEVELS.map((l) => `${l}=${row.levels[l].pairs}/${row.levels[l].sites}`).join(' '))
}

if (allScreens && !from && rows.length && allSameAsFull.length === rows.length) {
  throw new Error(`UIGRAPH_SCOPE_LAYERS=all gave the graph of the full level on every application (${allSameAsFull.join(', ')}), so the extractor does not implement the all-screens level (see ALL-SCREENS-PATCH.md)`)
}

writeFileSync(path.join(outDir, 'ablation.json'), JSON.stringify({ levels: LEVELS, beside: BESIDE, rows }, null, 2))

const tex = flag('--tex')
if (tex) {
  if (!rows.length) throw new Error('no application was measured, so the ablation table would be empty')
  const sum = (l, k) => rows.reduce((a, r) => a + r.levels[l][k], 0)
  let out = '% Generated by scope-ablation.mjs. Do not edit by hand.\n' + extractorStamp() + '\n'
  // One column per level, holding sites and pairs together: a column pair per level is
  // twelve columns and does not fit the text width.
  // The two columns after the levels are the full level's mean scope and the all-screens pairs (sites times screens), the width comparison.
  out += '\\newcommand{\\TabAblation}{%\n\\begin{tabular}{@{}lr' + 'r'.repeat(LEVELS.length) + 'rr@{}}\n\\toprule\n'
  out += ' & & \\multicolumn{' + LEVELS.length + '}{c@{}}{sites / (site, screen) pairs} & \\multicolumn{2}{c@{}}{full level} \\\\\n'
  out += `\\cmidrule(l){3-${LEVELS.length + 2}}\\cmidrule(l){${LEVELS.length + 3}-${LEVELS.length + 4}}\n`
  out += 'Application & Screens & ' + LEVELS.join(' & ') + ' & \\shortstack[r]{Mean\\\\scope} & \\shortstack[r]{All-screens\\\\pairs} \\\\\n\\midrule\n'
  for (const r of rows) {
    const f = r.levels.full
    out += `${display(r.slug)} & ${r.screens} & ` + LEVELS.map((l) => `${r.levels[l].sites}\\,/\\,${r.levels[l].pairs}`).join(' & ')
    out += ` & ${(f.pairs / f.sites).toFixed(2)} & ${f.sites * r.screens} \\\\\n`
  }
  out += '\\midrule\nAll & ' + rows.reduce((a, r) => a + r.screens, 0) + ' & '
  out += LEVELS.map((l) => `${sum(l, 'sites')}\\,/\\,${sum(l, 'pairs')}`).join(' & ') + ' & -- & -- \\\\\n'
  out += '\\bottomrule\n\\end{tabular}}\n'
  out += `\\newcommand{\\AblationApps}{${rows.length}}\n`
  out += `\\newcommand{\\AblationLevels}{${LEVELS.length}}\n`
  // What a level ADDS over the one below it. The share of the full count that a level
  // reaches is a different quantity, and for `full` it is trivially 100 per cent, so a
  // sentence about what the last mechanisms contribute needs this one. The count of
  // applications where a level adds no site is emitted too, because a sentence saying a
  // mechanism widens scopes without placing a new site has to say on how many it holds.
  for (let i = 1; i < LEVELS.length; i += 1) {
    const cap = LEVELS[i][0].toUpperCase() + LEVELS[i].slice(1)
    const added = sum(LEVELS[i], 'sites') - sum(LEVELS[i - 1], 'sites')
    const same = rows.filter((r) => r.levels[LEVELS[i]].sites === r.levels[LEVELS[i - 1]].sites).length
    out += `\\newcommand{\\Ablation${cap}AddedSites}{${added}}\n`
    out += `\\newcommand{\\Ablation${cap}AddedShare}{${((added / sum('full', 'sites')) * 100).toFixed(1)}\\,\\%}\n`
    out += `\\newcommand{\\Ablation${cap}SameSitesApps}{${same}}\n`
  }
  // Everything above the shell rule together, the figure a sentence comparing with earlier work needs.
  const aboveRooted = sum('full', 'sites') - sum('rooted', 'sites')
  out += `\\newcommand{\\AblationAboveRootedSites}{${aboveRooted}}\n`
  out += `\\newcommand{\\AblationAboveRootedShare}{${((aboveRooted / sum('full', 'sites')) * 100).toFixed(1)}\\,\\%}\n`
  out += `\\newcommand{\\AblationClassOnlyPairs}{${rows.reduce((a, r) => a + r.classOnly, 0)}}\n`
  out += `\\newcommand{\\AblationFullOnlyPairs}{${rows.reduce((a, r) => a + r.fullOnly, 0)}}\n`
  out += `\\newcommand{\\AblationClassChangedApps}{${rows.filter((r) => r.classOnly + r.fullOnly > 0).length}}\n`
  // The call graph's own contribution is `full` against `class`, never against `outlet`: both keep
  // the service join and the stand-ins, and differ only in how a service navigation is placed.
  if (rows.some((r) => !Number.isInteger(r.classOnlySites) || !Number.isInteger(r.fullOnlySites))) {
    throw new Error('the rows were measured before the site sets of full and class were compared, so the call graph\'s contribution cannot be stated; run the ablation again')
  }
  const cgAdded = rows.reduce((a, r) => a + r.fullOnlySites, 0), cgRemoved = rows.reduce((a, r) => a + r.classOnlySites, 0)
  const netSites = sum('full', 'sites') - sum('class', 'sites')
  if (netSites !== cgAdded - cgRemoved) throw new Error(`full has ${netSites} more sites than class, but ${cgAdded} sites only full places less ${cgRemoved} only class places is ${cgAdded - cgRemoved}`)
  out += `\\newcommand{\\AblationCallGraphNetSites}{${netSites}}\n`
  out += `\\newcommand{\\AblationCallGraphNetShare}{${((netSites / sum('full', 'sites')) * 100).toFixed(1)}\\,\\%}\n`
  out += `\\newcommand{\\AblationCallGraphNetPairs}{${sum('full', 'pairs') - sum('class', 'pairs')}}\n`
  out += `\\newcommand{\\AblationCallGraphAddedSites}{${cgAdded}}\n`
  out += `\\newcommand{\\AblationCallGraphRemovedSites}{${cgRemoved}}\n`
  out += baselineTex(rows)
  out += ladderTex(rows)
  for (const l of [...LEVELS, ...BESIDE]) {
    const S = sum(l, 'sites'), P = sum(l, 'pairs')
    const cap = l[0].toUpperCase() + l.slice(1)
    out += `\\newcommand{\\Ablation${cap}Sites}{${S}}\n`
    out += `\\newcommand{\\Ablation${cap}Pairs}{${P}}\n`
    out += `\\newcommand{\\Ablation${cap}Mean}{${S ? (P / S).toFixed(1) : 'n/a'}}\n`
    out += `\\newcommand{\\Ablation${cap}SiteShare}{${sum('full', 'sites') ? ((S / sum('full', 'sites')) * 100).toFixed(1) : '0'}\\,\\%}\n`
  }
  writeFileSync(tex, out)
  console.error(`wrote ${tex}`)
}

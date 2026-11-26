#!/usr/bin/env node
// Test B — automated witness verification (edge PRECISION).
//
// The IR spec asserts a golden invariant: no edge enters the base graph without a
// deterministic witness. This checks that the invariant actually holds, mechanically.
// For every static edge it re-opens the witness file at the claimed line and asks three
// questions, in order of severity:
//
//   1. Is there a navigation construct there at all?        -> NO_CONSTRUCT / OFF_BY_N
//   2. Is it the KIND of construct the ruleId claims?       -> MISLABELLED
//   3. Does its target agree with the edge's `to` node?     -> TARGET_MISMATCH
//
// Question 3 is the one that matters most and the one a human audit found broken: an
// edge claimed to reach /profile/:u/favorites while its witness line held a link to
// /profile/:u. The witness pointed at a real construct, just the wrong one.
//
// A site on which question 3 cannot be asked, because the construct names no address this check
// can read or the edge's destination is no address, is TARGET_UNREAD whatever its modality: it is
// neither clean nor a failure, and the report counts it out of the sites it judged. It used to be
// counted clean unless it was a must site, which let the unread may and unknown sites inflate the
// clean share.
//
// Unlike an LLM audit this is reproducible and re-runnable, which is what thesis
// evidence has to be.
//
// Usage: node witness-check.mjs <appDir> <uigraph.db> [--window N] [--json out.json]

import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

const appDir = path.resolve(process.argv[2])
const dbPath = path.resolve(process.argv[3])
const wIdx = process.argv.indexOf('--window')
const WINDOW = wIdx > -1 ? parseInt(process.argv[wIdx + 1], 10) : 3
const jIdx = process.argv.indexOf('--json')
const jsonOut = jIdx > -1 ? process.argv[jIdx + 1] : null
const rIdx = process.argv.indexOf('--routes')
const routesFile = rIdx > -1 ? process.argv[rIdx + 1] : null

const db = new DatabaseSync(dbPath)
const graph = JSON.parse(db.prepare("select json from docs where key='graph'").get()?.json || '{}')
const nodes = new Map((graph.nodes || []).map((n) => [n.id, n]))
const edges = graph.edges || []

// ---------------------------------------------------------------- construct detection

/**
 * The elements of a commands array written between its brackets, split at the commas that are
 * outside a string and outside a call or an object (a `]` ends the text the caller captured, so
 * a bracket cannot be nested in it); null when a string is left open, which this check cannot
 * read. Empty elements (a trailing comma) are dropped.
 */
function arrayElements(inner) {
  const out = []
  let cur = ''
  let depth = 0
  let quote = null
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (quote) {
      cur += ch
      if (ch === '\\') cur += inner[(i += 1)] ?? ''
      else if (ch === quote) quote = null
    } else if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else {
      if (ch === "'" || ch === '"' || ch === '`') quote = ch
      else if ('({'.includes(ch)) depth += 1
      else if (')}'.includes(ch)) depth -= 1
      cur += ch
    }
  }
  if (quote) return null
  out.push(cur.trim())
  return out.filter(Boolean)
}

/** The text of an element that is exactly one plain quoted string, or null when it is anything else. */
function stringLiteral(element) {
  const m = /^(?:'([^'\\]*)'|"([^"\\]*)")$/.exec(element)
  return m ? (m[1] ?? m[2]) : null
}

/**
 * The address a commands array names, read from the text between its brackets in the order
 * Angular reads the commands (@angular/router 18.2.14, fesm2022/router.mjs): only the first
 * command is split on `/`, a leading `/` makes it absolute, a leading `.` is skipped and a leading
 * `..` goes up (computeNavigation, lines 963-1007); every later command is one segment as written
 * (createNewSegmentGroup, lines 1178-1185), an object after a segment is its matrix parameters
 * (1172-1185) and one with `outlets` opens a named outlet (1167-1169); a command that is not a
 * string literal is one `:param` segment.
 *
 * Null, which the caller reports as TARGET_UNREAD, when the array cannot be read as an address:
 *  - its first command is not a string literal, since it is a string only at run time and Angular
 *    splits it on `/`, so it may be absolute, relative or climb (`[base, 'edit']`);
 *  - it names no literal segment and holds a `:param` (`[target]`, `['/', id]`, `['./', id]`,
 *    `['../', id]`): `/:param` alone agrees with any one-segment destination, so reading it as an
 *    address passed a must witness against a destination whose target was never read;
 *  - a later command holds a `/`, is empty or is a dot segment, or the array carries a named
 *    outlet, none of which is a plain segment.
 * A command object without `outlets` is matrix parameters, which add no segment. A dynamic command
 * is assumed to be one segment, as a number or a string without a `/`; that is the one residual
 * assumption of the reading.
 */
function arrayTarget(inner) {
  const els = arrayElements(inner)
  const head = els?.length ? stringLiteral(els[0]) : null
  if (!head) return null
  const absolute = head.startsWith('/')
  const dots = []
  const segs = []
  for (const [i, p] of head.split('/').entries()) {
    if (p === '' || (i === 0 && p === '.')) continue
    if (p === '..' && !segs.length && !absolute) dots.push(p)
    else if (p === '.' || p === '..') return null
    else segs.push(p)
  }
  let dyn = 0
  for (const e of els.slice(1)) {
    const lit = stringLiteral(e)
    if (lit !== null) {
      if (lit === '' || lit === '.' || lit === '..' || lit.includes('/')) return null
      segs.push(lit)
    } else if (e.startsWith('{')) {
      if (/\boutlets\b/.test(e)) return null
    } else {
      dyn += 1
      segs.push(':param')
    }
  }
  if (dyn > 0 && segs.length === dyn) return null
  const body = [...dots, ...segs].join('/')
  return absolute ? '/' + body : body || '.'
}

// Each rule says how to recognise its construct on a line, and how to read its target.
const RULES = {
  'ng.router-link': {
    ext: '.html',
    detect: (l) => /\[?routerLink\]?\s*=/.test(l),
    /**
     * The address a routerLink names: a plain attribute, a commands array (see arrayTarget: a
     * segment that is not a literal becomes a `:param`), or a bound string literal. Null for
     * anything else, a method call, an expression or an array arrayTarget cannot read, which this
     * check cannot read and says so (TARGET_UNREAD).
     */
    target: (l) => {
      // routerLink="/a/b"  |  [routerLink]="['/a', x]"  |  [routerLink]="['/a', x, 'b']"
      // The leading form is kept: a link without a slash is relative to the screen, and the
      // caller resolves it there. Forcing a slash here read every relative link as absolute.
      const plain = l.match(/routerLink\s*=\s*"([^"]*)"/)
      if (plain) return plain[1]
      const arr = l.match(/\[routerLink\]\s*=\s*"\[([^\]]*)\]"/)
      if (!arr) {
        // A bound string literal, `[routerLink]="'/x'"`, names the address as plainly as `routerLink="/x"`.
        const lit = l.match(/\[routerLink\]\s*=\s*(?:"\s*'([^']*)'\s*"|'\s*"([^"]*)"\s*')/)
        return lit ? (lit[1] ?? lit[2]) : null
      }
      return arrayTarget(arr[1])
    },
  },
  'ng.navigate': {
    ext: '.ts',
    detect: (l) => /[Rr]outer[\w$]*\s*\.\s*navigate(ByUrl)?\s*\(/.test(l) || /\.navigate(ByUrl)?\(\s*\[/.test(l),
    target: (l) => {
      const url = l.match(/navigateByUrl\(\s*['"`]([^'"`]+)/)
      if (url) return url[1].split('?')[0]
      const arr = l.match(/navigate\(\s*\[([^\]]*)\]/)
      return arr ? arrayTarget(arr[1]) : null
    },
  },
}

RULES['ng.navigate-by-url'] = RULES['ng.navigate']

/**
 * The component file that holds a construct: the file itself for a `.ts` file, and for a template
 * the `.ts` beside it whose `templateUrl` names it, read from the sources. Null when none does.
 */
function holdingComponent(file) {
  if (file.endsWith('.ts')) return file
  const dirAbs = path.join(appDir, path.dirname(file))
  const re = new RegExp(`templateUrl\\s*:\\s*['"\`]\\.?/?${path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`)
  let names = []
  try { names = fs.readdirSync(dirAbs).filter((n) => n.endsWith('.ts')) } catch { return null }
  const ts = names.find((n) => re.test(fs.readFileSync(path.join(dirAbs, n), 'utf8')))
  return ts ? path.join(path.dirname(file), ts) : null
}

/**
 * The route a relative construct resolves against, as Angular resolves it: the route of the
 * component that holds the construct, which a child outlet renders below. That is the longest
 * screen route that is a prefix of the source screen's route (the source's own included) whose
 * component is the holder; without one, the source screen's own route.
 */
function holderRoute(fromRoute, file) {
  const holder = file ? holdingComponent(file) : null
  if (!fromRoute || !holder) return fromRoute
  const segs = fromRoute.split('/').filter(Boolean)
  let best = null
  for (const n of nodes.values()) {
    if (n.kind !== 'screen' || n.componentPath !== holder || typeof n.route !== 'string') continue
    const own = n.route.split('/').filter(Boolean)
    if (own.length <= segs.length && own.every((x, i) => x === segs[i]) && (!best || own.length > best.split('/').filter(Boolean).length)) best = n.route
  }
  return best ?? fromRoute
}

/** Resolve a route-relative target against the path of the screen the edge fires from. */
function resolveRelative(target, fromRoute) {
  if (!target || !fromRoute || target.startsWith('/') || target === '*') return target
  const out = fromRoute.split('/').filter(Boolean)
  const rest = target.split('/').filter(Boolean)
  let i = 0
  for (; i < rest.length; i++) {
    if (rest[i] === '.') continue
    if (rest[i] === '..') { out.pop(); continue }
    break
  }
  return '/' + [...out, ...rest.slice(i)].join('/')
}

// Route-pattern comparison: a declared param matches any single concrete segment.
function targetAgrees(found, nodeRoute) {
  if (!found || !nodeRoute) return null // not checkable, do not penalise
  const a = found.split('/').filter(Boolean)
  const b = nodeRoute.split('/').filter(Boolean)
  if (a.length !== b.length) return false
  return a.every((seg, i) => b[i].startsWith(':') || seg.startsWith(':') || seg === b[i])
}

// ---------------------------------------------------------------- check

const fileCache = new Map()
function lines(abs) {
  if (!fileCache.has(abs)) {
    try { fileCache.set(abs, fs.readFileSync(abs, 'utf8').split('\n')) }
    catch { fileCache.set(abs, null) }
  }
  return fileCache.get(abs)
}

// An over-approximated edge is one the extractor emitted because it could NOT resolve a
// dynamic target, so it connected the call site to many declared routes. The IR spec is
// explicit that such an edge's witness proves the CALL SITE exists, not that the
// transition fires. Asking "does the witness target match the edge's target" is therefore
// an invalid question for them, and asking it anyway produced a 44.7% "precision" for
// mifos that was pure artefact: 177 of its edges are one fan-out from a single line.
// Fan-out is detected structurally — many edges citing one witness location.
const witnessFanout = new Map()
for (const e of edges) {
  for (const w of [e.witness, ...(e.mergedWitnesses || [])]) {
    if (!w?.file) continue
    const k = `${w.file}:${w.loc?.line}`
    witnessFanout.set(k, (witnessFanout.get(k) || 0) + 1)
  }
}
const FANOUT_THRESHOLD = 3

/**
 * The address a redirect declared at `from` sends the router to: `to` itself when it starts with
 * a slash, else `to` beside `from`'s last segment, as Angular resolves a relative redirectTo
 * against the parent's matched address. Query and fragment are dropped.
 */
function redirectLanding(from, to) {
  const target = to.split(/[?#]/)[0]
  if (target.startsWith('/')) return target
  const parent = from.split('/').filter(Boolean).slice(0, -1)
  return '/' + [...parent, ...target.split('/').filter(Boolean)].join('/')
}

/** Where a navigation to `address` lands once the independent parser's redirects are followed (at most five), or null if it names no redirect. */
function landingOf(address) {
  let at = null
  for (let hop = 0, cur = address; hop < 5 && decl?.redirects.has(cur); hop += 1) cur = at = decl.redirects.get(cur)
  return at
}

const decl = routesFile
  ? (() => {
      const r = JSON.parse(fs.readFileSync(routesFile, 'utf8'))
      const segs = (r.routes || []).map((x) => String(x.path ?? '').split('/').filter(Boolean))
      return {
        // The application root is a declared address like any other, and dropping it because
        // it has no segments made every edge into `/` read as a fictitious destination.
        root: segs.some((d) => d.length === 0),
        routes: segs.filter((d) => d.length),
        blind: (r.blindSpots || []).map((b) => String(b.prefix ?? '').split('/').filter(Boolean)).filter((d) => d.length),
        redirects: new Map((r.routes || []).filter((x) => x.kind === 'REDIRECT' && typeof x.redirectTo === 'string').map((x) => [String(x.path), redirectLanding(String(x.path), x.redirectTo)])),
      }
    })()
  : null

/**
 * Does the independent route set declare an address at `route`? Compared pattern to pattern,
 * a declared param matching any single segment either way, which is the same comparison
 * `targetAgrees` makes one level down.
 *
 * This exists because the three questions above all take the edge's destination NODE for
 * granted and ask only whether the witness agrees with it. A node minted at an address the
 * application never mounts therefore passes every one of them: mifos's reports module was read
 * at the project root, so the graph held `/:filter` and `/run/:name` instead of
 * `/reports/:filter` and `/reports/run/:name`, and edges pointed at those addresses while this
 * check reported the must tier clean. No count of them is given here because the defect is
 * repaired and the graph that carried it is gone, so the figure cannot be re-measured on demand.
 * The soundness lemma is about the destination, so the destination has to be tested too.
 * The test is off unless `--routes` is given: `destinationsChecked` in the output says which of
 * the two this run was, because a run without it judges the must tier by three questions and not
 * by four, and a reader cannot tell the two apart from the verdicts alone.
 *
 * Two things about the comparison itself. Both sides are patterns, so a param may only answer a
 * param: the looser comparison used when matching a concrete URL against a route would excuse
 * the exact defect this test is for, because `/:filter` would match any one-segment route the
 * application happens to declare. And a route inside a subtree the oracle could not open is not
 * evidence of anything, so a blind spot answers for every address beneath it rather than
 * condemning it.
 */
function declaredHere(route) {
  if (!decl) return null
  const t = route.split('/').filter(Boolean)
  if (!t.length) return decl.root
  const seg = (s, i) => s === t[i] || (s.startsWith(':') && t[i].startsWith(':'))
  const same = (d) => d.length === t.length && d.every(seg)
  const covers = (d) => d.length > 0 && d.length <= t.length && d.every(seg)
  if (decl.blind.some(covers)) return true
  return decl.routes.some(same)
}

const findings = []
let ok = 0
// A witness in a file outside the application directory cannot be checked as this
// application's navigation: a shared component library it renders is legitimate, a sibling
// application reached through a workspace alias is not, and the witness alone does not say
// which. Counted and reported rather than judged.
let outsideApp = 0, outsideAppMust = 0

// One pass per cited site. The deduplicating extractor files the second and later citations
// of an identical edge under mergedWitnesses, and judging only e.witness left those sites
// unopened: the 45 must edges of the corpus cite 74 sites between them, so a third of the
// evidence the must tier rests on was never read.
const sites = edges.flatMap((e, i) =>
  [e.witness, ...(e.mergedWitnesses || [])].map((w, n) => ({ i, e, w: w || {}, merged: n > 0 })))
for (const { i, e, w, merged } of sites) {
  // `edgeIndex` is how a finding is matched back to its edge. Matching by the printed endpoints
  // and the witness line instead left a NO_WITNESS finding -- an edge with no witness file at all
  // -- unmatchable, so a must edge that carries no witness was counted clean and the must tier
  // printed "soundness lemma holds" over it. No corpus application has one, so no figure moves.
  // The modality this site earns on its own. An edge is as certain as its most certain site, so a
  // must edge can also cite a site that reaches its destination only through the catch-all, and
  // that site is evidence for may, not for the must tier. A graph written before the extractor
  // recorded it carries none, and every site of a must edge is then judged as must.
  const witnessModality = w.modality ?? e.modality
  const base = { witnessModality, edgeIndex: i, edge: `${nodes.get(e.from)?.route || e.from} -> ${nodes.get(e.to)?.route || e.to}`, event: e.event, ruleId: w.ruleId, at: w.file ? `${w.file}:${w.loc?.line}` : null, ...(merged ? { mergedWitness: true } : {}) }

  // Severity order puts this first: an edge whose destination is not an address of this
  // application is wrong however well its witness reads.
  const dest = nodes.get(e.to)?.route
  if (typeof dest === 'string' && dest.startsWith('/') && declaredHere(dest) === false) {
    if (!merged) findings.push({ ...base, verdict: 'NODE_NOT_DECLARED', modality: e.modality, detail: `destination node sits at ${dest}, which the independent route set does not declare` })
    continue
  }
  if (w.file && !path.resolve(appDir, w.file).startsWith(appDir + path.sep)) { outsideApp++; if (e.modality === 'must') outsideAppMust++ }

  if (e.source !== 'manual' && !w.file) { if (!merged) findings.push({ ...base, verdict: 'NO_WITNESS', detail: 'edge is static/runtime but carries no witness file — golden invariant violated' }); continue }
  if (e.source === 'manual' && !w.file) continue
  const abs = path.isAbsolute(w.file) ? w.file : path.join(appDir, w.file)
  const src = lines(abs)
  if (!src) { findings.push({ ...base, verdict: 'FILE_MISSING', detail: `cannot open ${abs}` }); continue }

  const lineNo = w.loc?.line
  if (!lineNo || lineNo < 1 || lineNo > src.length) { findings.push({ ...base, verdict: 'LINE_OUT_OF_RANGE', detail: `line ${lineNo} of ${src.length}` }); continue }

  const rule = RULES[w.ruleId]
  if (!rule) { findings.push({ ...base, verdict: 'UNKNOWN_RULE', detail: `no checker for ruleId ${w.ruleId}` }); continue }

  const claimed = src[lineNo - 1]
  let hitLine = rule.detect(claimed) ? lineNo : null
  let offBy = 0
  if (hitLine === null) {
    for (let d = 1; d <= WINDOW; d++) {
      if (src[lineNo - 1 + d] !== undefined && rule.detect(src[lineNo - 1 + d])) { hitLine = lineNo + d; offBy = d; break }
      if (src[lineNo - 1 - d] !== undefined && rule.detect(src[lineNo - 1 - d])) { hitLine = lineNo - d; offBy = -d; break }
    }
  }
  if (hitLine === null) {
    const anywhere = src.some((l) => rule.detect(l))
    findings.push({ ...base, verdict: 'NO_CONSTRUCT', detail: anywhere ? `no ${w.ruleId} construct within ±${WINDOW} lines (the file does contain one elsewhere)` : `file contains no ${w.ruleId} construct at all` })
    continue
  }

  const foundRaw = rule.target(src[hitLine - 1])
  const toRoute = nodes.get(e.to)?.route
  // A routerLink without a leading slash is relative to the route that renders the component
  // holding it (holderRoute), so compare it as Angular resolves it. Harness 1.4.0 resolved it against the edge's own source screen;
  // before this the oracle read every bare link as absolute and called 838 correct mifos edges
  // soundness violations.
  // Only a template link is route-relative; `navigate([...])` without `relativeTo` resolves
  // from the root, so a bare target there is absolute.
  const relativeHere = w.ruleId === 'ng.router-link' || src.slice(hitLine - 1, hitLine + 2).some((l) => /relativeTo/.test(l ?? ''))
  const found = !foundRaw ? foundRaw : relativeHere ? resolveRelative(foundRaw, holderRoute(nodes.get(e.from)?.route, w.file)) : foundRaw.startsWith('/') ? foundRaw : '/' + foundRaw
  const direct = targetAgrees(found, toRoute)
  // A link to an address the independent parser records as a redirect lands where the redirect sends it.
  const landing = direct === false && found ? landingOf(found) : null
  const agrees = landing ? targetAgrees(landing, toRoute) : direct
  const fan = witnessFanout.get(`${w.file}:${w.loc?.line}`) || 1

  // Over-approximated edges: the witness is only claimed to prove the call site.
  if (fan >= FANOUT_THRESHOLD && e.modality !== 'must') {
    findings.push({ ...base, verdict: 'OVER_APPROX', modality: e.modality, confidence: e.confidence, detail: `one of ${fan} edges citing this call site; target agreement is not claimed for over-approximated edges` })
    continue
  }

  if (offBy !== 0 && agrees === false) {
    findings.push({ ...base, verdict: 'WRONG_CONSTRUCT', detail: `witness line holds no construct; nearest (${offBy > 0 ? '+' : ''}${offBy}) targets ${found}, but the edge claims ${toRoute}` })
  } else if (offBy !== 0) {
    findings.push({ ...base, verdict: 'OFF_BY_N', detail: `construct is ${offBy > 0 ? '+' : ''}${offBy} lines from the witness` })
  } else if (agrees === false) {
    findings.push({ ...base, verdict: 'TARGET_MISMATCH', detail: `construct at the witness targets ${found}, edge claims ${toRoute}` })
  } else if (agrees === null) {
    // Not a pass, whatever the modality: the construct names no readable destination or the edge's own is no address.
    findings.push({ ...base, verdict: 'TARGET_UNREAD', detail: found ? `the edge's destination (${e.to}) is no address this check can compare ${found} with` : `construct at the witness names no destination this check can read, so ${toRoute ?? e.to} was not compared with it` })
  } else {
    ok++
  }
}

const tally = {}
for (const f of findings) tally[f.verdict] = (tally[f.verdict] || 0) + 1
// The site entries that reached a verdict: one passed (`ok`) or one finding each. The rest
// were skipped before judging --- a merged citation of an edge whose destination is already
// condemned, a manual edge with no witness. This used to be `edges.length`, and when the
// report began calling it `sites` every share computed over it mixed two populations: the
// round-two table published "-69.3 %" of edges clean and "119.8 %" over-approximated,
// because clean counts sites and the denominator counted edges.
const checked = ok + findings.length
const sitesCited = sites.length

console.log(`app:     ${appDir}`)
console.log(`edges:   ${edges.length}`)
console.log(`sites:   ${sitesCited} cited by them (${sites.filter((x) => x.merged).length} merged citations), of which ${checked} judged`)
console.log(`CLEAN:   ${ok}/${checked} = ${checked ? ((ok / checked) * 100).toFixed(1) : 0}%`)
console.log(`issues:  ${JSON.stringify(tally)}`)
// The must-tier is what the soundness lemma protects: report it on its own.
const mustEdges = edges.filter((e) => e.modality === 'must')
const mustIndexes = new Set(edges.flatMap((e, i) => (e.modality === 'must' ? [i] : [])))
// A must edge every witness of which earns only may has nothing behind its tier, which the filter
// below would pass silently; it is a finding of its own. A graph that records no witness modality
// is exempt, since there every witness counts as the edge's.
edges.forEach((e, i) => {
  if (e.modality !== 'must') return
  const ws = [e.witness, ...(e.mergedWitnesses || [])].filter(Boolean)
  if (ws.some((w) => w.modality !== undefined) && !ws.some((w) => w.modality === 'must')) findings.push({ verdict: 'NO_MUST_WITNESS', witnessModality: 'must', edgeIndex: i, edge: `${nodes.get(e.from)?.route || e.from} -> ${nodes.get(e.to)?.route || e.to}`, detail: 'a must edge cites no construct that earns must' })
})
const mustBad = findings.filter((f) => f.verdict !== 'OVER_APPROX' && f.verdict !== 'TARGET_UNREAD' && mustIndexes.has(f.edgeIndex) && f.witnessModality === 'must')
// Counted per edge: one edge can fail at several of the locations it cites.
const mustBadEdges = new Set(mustBad.map((f) => f.edgeIndex)).size
// An unread target is neither a failure nor a pass, so the must edges that cite one are counted apart.
const mustUnread = new Set(findings.filter((f) => f.verdict === 'TARGET_UNREAD' && mustIndexes.has(f.edgeIndex) && f.witnessModality === 'must').map((f) => f.edgeIndex)).size
console.log(`MUST-TIER: ${mustEdges.length - mustBadEdges}/${mustEdges.length} clean` + (mustBad.length ? `  <-- ${mustBadEdges} EDGE(S) FAIL` : '  (no construct whose destination could be read names another)') +
  (mustUnread ? `; ${mustUnread} edge(s) cite a must construct whose destination could not be read, which is neither a pass nor a failure` : ''))
console.log(`witness outside the application directory: ${outsideApp} edge(s), ${outsideAppMust} of them must` + (decl ? '' : '  (pass --routes <C.json> to also test destinations)'))
const order = ['NODE_NOT_DECLARED', 'NO_WITNESS', 'FILE_MISSING', 'LINE_OUT_OF_RANGE', 'NO_CONSTRUCT', 'WRONG_CONSTRUCT', 'TARGET_MISMATCH', 'TARGET_UNREAD', 'OFF_BY_N', 'UNKNOWN_RULE', 'OVER_APPROX']
for (const v of order) {
  const rows = findings.filter((f) => f.verdict === v)
  if (!rows.length) continue
  console.log(`\n${v} (${rows.length}):`)
  for (const r of rows.slice(0, 8)) console.log(`   ${r.edge}\n      ${r.at}  ${r.detail}`)
  if (rows.length > 8) console.log(`   ... ${rows.length - 8} more`)
}

// `mustBad` is written out as well as counted: the soundness violations are the findings the
// thesis describes one by one, and a description read off `findings` would include the may
// and unknown tiers the lemma says nothing about.
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ appDir, dbPath, edges: edges.length, sites: checked, sitesCited, mergedSites: sites.filter((x) => x.merged).length, clean: ok, mustEdges: mustEdges.length, mustClean: mustEdges.length - mustBadEdges, mustUnread, outsideApp, outsideAppMust, destinationsChecked: Boolean(decl), tally, mustBad, findings }, null, 2))

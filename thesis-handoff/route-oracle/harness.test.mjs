// Regression tests for the measurement harness, each pinned to a defect a panel found in it.
//
// The harness scripts are command-line programs that read a corpus, so these tests run them on
// fixtures built in a temporary directory: a graph written to a SQLite database, the source
// lines its witnesses cite, a result file. Each test says which finding it is the proof of.
//
// Run from the repository root, naming the file (a bare `vitest run` would also pick up the two
// older test scripts here, which are not vitest files):
//   pnpm -s exec vitest run thesis-handoff/route-oracle/harness.test.mjs
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { importedFrom, isModuleFile, lostGuard, namedGuards } from './guard-resolve.mjs'
import { adapterSrcTree, extractorStamp } from './provenance.mjs'
import { conversion, judgedSites, mismatchClass, pct1 } from './report-counts.mjs'
import { workersFor } from './ram-workers.mjs'
import { MUTANTS, applyMutant, fastKill, fastShardsFor, hintFile, judge, mutationProblems, sweepRecord, testNamesByFile, unappliedIds } from './sweep-mutants.mjs'
import { readingProblems } from './tier-reading.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-test-'))
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }))

let counter = 0
/** A fresh directory under the test's temporary root. */
function dir(name = 'd') {
  const d = path.join(TMP, `${name}-${counter += 1}`)
  fs.mkdirSync(d, { recursive: true })
  return d
}

/** Writes `files` ({ relative path: text }) under `root`. */
function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
}

/** Writes `graph` to a harness database at `file`, where the scripts read it from. */
function writeGraph(file, graph) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('create table docs (key text primary key, json text)')
  db.prepare('insert into docs values (?, ?)').run('graph', JSON.stringify(graph))
  db.close()
}

/** Runs a harness script under node, or under tsx for the ones that import the TypeScript packages. */
function run(script, args, { tsx = false, cwd = HERE, env = {} } = {}) {
  const [cmd, pre] = tsx ? ['pnpm', ['-s', 'exec', 'tsx']] : ['node', []]
  return execFileSync(cmd, [...pre, path.join(HERE, script), ...args], { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...env } })
}

/** The failure of a script that is expected to refuse: its exit status and everything it printed. */
function refusal(script, args, opts) {
  try {
    run(script, args, opts)
  } catch (e) {
    return { status: e.status, output: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
  return null
}

const macro = (tex, name) => new RegExp(`\\\\newcommand\\{\\\\${name}\\}\\{([^}]*)\\}`).exec(tex)?.[1]

describe('witness-check (code panel 24): a must witness whose destination it cannot read is not clean', () => {
  /** A one-line template per witness, and a must edge from /a to each node the line is said to reach. */
  function fixture() {
    const app = dir('app')
    put(app, {
      'src/a.html': [
        `<a [routerLink]="'/sm-landing'">read as a literal</a>`,
        `<a [routerLink]="getTarget()">a method, unreadable</a>`,
        `<a [routerLink]="'/elsewhere'">a literal that disagrees</a>`,
      ].join('\n'),
    })
    const witness = (line) => ({ file: 'src/a.html', loc: { line }, ruleId: 'ng.router-link', modality: 'must', source: 'static' })
    const edge = (to, line) => ({ from: 'a', to, event: 'click', modality: 'must', source: 'static', witness: witness(line) })
    const graph = {
      nodes: [
        { id: 'a', kind: 'screen', route: '/a' }, { id: 'sm', kind: 'screen', route: '/sm-landing' },
        { id: 'w', kind: 'screen', route: '/workloads' }, { id: 'x', kind: 'screen', route: '/here' },
      ],
      edges: [edge('sm', 1), edge('w', 2), edge('x', 3)],
    }
    const db = path.join(app, 'uigraph.db')
    writeGraph(db, graph)
    const out = path.join(app, 'out.json')
    run('witness-check.mjs', [app, db, '--json', out])
    return JSON.parse(fs.readFileSync(out, 'utf8'))
  }

  it('reads a quoted string literal in a bound [routerLink] and compares it with the edge', () => {
    const r = fixture()
    // The literal that agrees is clean and the one that disagrees is a mismatch; before the
    // literal was read both were skipped and counted clean.
    expect(r.tally.TARGET_MISMATCH).toBe(1)
    expect(r.mustBad.map((f) => f.at)).toEqual(['src/a.html:3'])
  })

  it('records a target it cannot read as its own verdict and counts the edge apart from the failures', () => {
    const r = fixture()
    expect(r.tally.TARGET_UNREAD).toBe(1)
    expect(r.mustUnread).toBe(1)
    // One edge fails; the unread one is neither a failure nor counted as clean by the failure count.
    expect(r.mustEdges).toBe(3)
    expect(r.mustClean).toBe(2)
  })
})

describe('witness-check (review of code panel 24): a commands array with no literal segment names no address', () => {
  /** Four must edges, each citing a dynamic or half-dynamic array, and the result the check writes for them. */
  function fixture() {
    const app = dir('app')
    put(app, {
      'src/a.html': [
        `<a [routerLink]="[target]">no literal at all</a>`,
        `<a [routerLink]="['/', id]">only a root and a parameter</a>`,
        `<a [routerLink]="['/workloads', id]">a literal head</a>`,
      ].join('\n'),
      'src/a.ts': `this.router.navigate([target])\n`,
    })
    const edge = (to, file, line, ruleId) => ({ from: 'a', to, event: 'click', modality: 'must', source: 'static', witness: { file, loc: { line }, ruleId, modality: 'must', source: 'static' } })
    const db = path.join(app, 'uigraph.db')
    writeGraph(db, {
      nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'w', kind: 'screen', route: '/workloads' }, { id: 'wid', kind: 'screen', route: '/workloads/:id' }],
      edges: [edge('w', 'src/a.html', 1, 'ng.router-link'), edge('w', 'src/a.html', 2, 'ng.router-link'), edge('wid', 'src/a.html', 3, 'ng.router-link'), edge('w', 'src/a.ts', 1, 'ng.navigate')],
    })
    const out = path.join(app, 'out.json')
    run('witness-check.mjs', [app, db, '--json', out])
    return JSON.parse(fs.readFileSync(out, 'utf8'))
  }

  it('records such an array as unread instead of letting `/:param` agree with any one-segment destination', () => {
    const r = fixture()
    // `/:param` matched /workloads, so before the fix all four edges passed and none was unread.
    expect(r.tally.TARGET_UNREAD).toBe(3)
    expect(r.mustUnread).toBe(3)
    expect(r.mustBad).toEqual([])
  })

  it('still reads an array with a literal head as an address, and compares it', () => {
    const r = fixture()
    expect(r.findings.filter((f) => f.at === 'src/a.html:3')).toEqual([])
  })
})

describe('witness-check (review of harness 2): a site whose target was not read is not clean, whatever its modality', () => {
  /**
   * Five cited sites over one template: a may edge whose construct is a method call, a may edge
   * whose literal agrees, an unknown edge whose destination is a node with no route, and a must
   * edge that cites the agreeing literal as a must site and the method call as a may site.
   */
  function fixture() {
    const app = dir('app')
    put(app, {
      'src/a.html': [
        `<a [routerLink]="getTarget()">a method</a>`,
        `<a [routerLink]="'/b'">a literal</a>`,
        `<a [routerLink]="'/dyn'">a literal to a node that is no address</a>`,
      ].join('\n'),
    })
    const w = (line, modality) => ({ file: 'src/a.html', loc: { line }, ruleId: 'ng.router-link', modality, source: 'static' })
    const edge = (to, modality, witness, more = {}) => ({ from: 'a', to, event: 'click', modality, source: 'static', witness, ...more })
    const db = path.join(app, 'uigraph.db')
    writeGraph(db, {
      nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'b', kind: 'screen', route: '/b' }, { id: 'u', kind: 'dynamic' }],
      edges: [edge('b', 'may', w(1, 'may')), edge('b', 'may', w(2, 'may')), edge('u', 'unknown', w(3, 'unknown')),
        edge('b', 'must', w(2, 'must'), { mergedWitnesses: [w(1, 'may')] })],
    })
    const out = path.join(app, 'out.json')
    run('witness-check.mjs', [app, db, '--json', out])
    return JSON.parse(fs.readFileSync(out, 'utf8'))
  }

  it('records an unread may site and an unknown edge to a node that is no address as TARGET_UNREAD, not as clean', () => {
    const r = fixture()
    // Before, all five sites that were not must were counted clean, and so were the unread ones.
    expect(r.tally).toEqual({ TARGET_UNREAD: 3 })
    expect(r.clean).toBe(2)
    expect(r.findings.filter((f) => f.verdict === 'TARGET_UNREAD').map((f) => `${f.at} ${f.witnessModality}`).sort())
      .toEqual(['src/a.html:1 may', 'src/a.html:1 may', 'src/a.html:3 unknown'])
    // The two causes are told apart: the construct could not be read, or the destination is no address.
    expect(r.findings.find((f) => f.at === 'src/a.html:1').detail).toMatch(/names no destination this check can read/)
    expect(r.findings.find((f) => f.at === 'src/a.html:3').detail).toMatch(/destination \(u\) is no address/)
  })

  it('leaves the judged count to the sites it compared, so the clean share is over those', () => {
    const r = fixture()
    expect(judgedSites(r)).toBe(2)
    expect(r.clean).toBe(judgedSites(r))
  })

  it('counts a must edge as unread only for a must site it cannot read, not for a may site it also cites', () => {
    const r = fixture()
    expect(r.mustEdges).toBe(1)
    expect(r.mustClean).toBe(1)
    expect(r.mustUnread).toBe(0)
  })
})

describe('witness-check (review of harness 2): how a commands array is read', () => {
  /**
   * One must edge from /p/a per case, each citing its own line of a template and reaching the
   * route the case names; the verdict the check gives each line, `clean` when it gives none.
   */
  function verdicts(cases, kind = 'html') {
    const file = kind === 'html' ? 'src/a.html' : 'src/a.ts'
    const ruleId = kind === 'html' ? 'ng.router-link' : 'ng.navigate'
    const app = dir('app')
    put(app, { [file]: cases.map(([link]) => (kind === 'html' ? `<a [routerLink]="${link}">x</a>` : `this.router.navigate(${link})`)).join('\n') })
    const nodes = [{ id: 'a', kind: 'screen', route: '/p/a' }]
    const edges = cases.map(([, to], i) => {
      nodes.push({ id: `n${i}`, kind: 'screen', route: to })
      return { from: 'a', to: `n${i}`, event: 'click', modality: 'must', source: 'static', witness: { file, loc: { line: i + 1 }, ruleId, modality: 'must', source: 'static' } }
    })
    const db = path.join(app, 'uigraph.db')
    writeGraph(db, { nodes, edges })
    const out = path.join(app, 'out.json')
    run('witness-check.mjs', [app, db, '--json', out])
    const r = JSON.parse(fs.readFileSync(out, 'utf8'))
    return cases.map((_, i) => r.findings.find((f) => f.at === `${file}:${i + 1}`)?.verdict ?? 'clean')
  }
  const UNREAD = 'TARGET_UNREAD'

  it('reads a relative array whose only literals are dot segments as unread, since `:param` alone agrees with any one segment', () => {
    expect(verdicts([[`['../', id]`, '/p/settings'], [`['./', id]`, '/p/a/settings'], [`['..', id]`, '/p/settings']])).toEqual([UNREAD, UNREAD, UNREAD])
  })

  it('reads an array whose first command is not a literal as unread, since Angular splits it at run time and it may be absolute', () => {
    expect(verdicts([[`[base, 'edit']`, '/edit/x'], [`['/a/' + id]`, '/a/:id']])).toEqual([UNREAD, UNREAD])
  })

  it('reads the commands in the order written, so a parameter between two literals stays between them', () => {
    // 'x/y/z/:param' (the literals first) disagreed with /p/a/x/:id/y/z at its third segment; 'x/:param/y/z' agrees.
    expect(verdicts([[`['./', 'x', id, 'y', 'z']`, '/p/a/x/:id/y/z']])).toEqual(['clean'])
    expect(verdicts([[`['/a', id, 'b']`, '/a/:i/c']])).toEqual(['TARGET_MISMATCH'])
  })

  it('reads a later command that holds a slash, is empty or is a dot segment as unread, since each is one segment as written', () => {
    expect(verdicts([[`['/a', 'b/c']`, '/a/b/c'], [`['/a', '']`, '/a'], [`['/a', '.']`, '/a'], [`['/a', '..']`, '/p']])).toEqual([UNREAD, UNREAD, UNREAD, UNREAD])
  })

  it('reads a first command that climbs after a segment, steps in place after one or is empty as unread', () => {
    expect(verdicts([[`['/a/../b']`, '/b'], [`['/../a']`, '/a'], [`['a/../b']`, '/p/b'], [`['a/./b']`, '/p/a/a/b'], [`['']`, '/']])).toEqual([UNREAD, UNREAD, UNREAD, UNREAD, UNREAD])
  })

  it('reads an array that names a secondary outlet as unread, and matrix parameters as no segment at all', () => {
    expect(verdicts([[`['/a', { outlets: { x: 'y' } }]`, '/a']])).toEqual([UNREAD])
    expect(verdicts([[`['/a', { q: 1, r: 2 }, id]`, '/a/:id'], [`['/a', { q: 1, r: 2 }]`, '/a']])).toEqual(['clean', 'clean'])
  })

  it('splits the commands at the commas outside strings and brackets only', () => {
    expect(verdicts([[`['/a', f(x, y)]`, '/a/:i'], [`['/a', f(x, y), id]`, '/a/:i/:j'], [`['/a,b', id]`, '/a,b/:id'], [`['/a', \`b,c\`]`, '/a/:id'], [`['/a', id,]`, '/a/:id']])).toEqual(['clean', 'clean', 'clean', 'clean', 'clean'])
    expect(verdicts([[`['/a', 'x\\'y', id]`, '/a/:p/:q']])).toEqual(['clean'])
  })

  it('reads the same arrays in a navigate call, whichever quotes the strings are written in', () => {
    expect(verdicts([[`["/a", id, "b"]`, '/a/:i/b'], [`["/a", "x,y"]`, '/a/x,y'], [`[base, "b"]`, '/b']], 'ts')).toEqual(['clean', 'clean', UNREAD])
  })

  it('reads an array with an open string as unread', () => {
    expect(verdicts([[`['/a', 'b]`, '/a/:id']])).toEqual([UNREAD])
  })

  it('still reads an array of literals only, including one that is all dot segments', () => {
    expect(verdicts([[`['../']`, '/p'], [`['../x']`, '/p/x'], [`['/a', 'b']`, '/a/b'], [`['./']`, '/p/a']])).toEqual(['clean', 'clean', 'clean', 'clean'])
  })
})

describe('must-witness (code panel 24 and 30)', () => {
  const APPS = ['realworld', 'alfresco', 'ghostfolio', 'k8sdash', 'bitwarden', 'mifos']
  function witnessDir() {
    const d = dir('witness')
    for (const app of APPS) {
      const body = { mustEdges: 10, mustClean: 10, mustUnread: app === 'k8sdash' ? 4 : 0, sitesCited: 100, mergedSites: 25, destinationsChecked: true }
      fs.writeFileSync(path.join(d, `${app}.json`), JSON.stringify(body))
    }
    return d
  }

  it('emits the number of unread edges beside the violations', () => {
    const d = witnessDir()
    const tex = path.join(d, 'out.tex')
    run('must-witness.mjs', ['--dir', d, '--tex', tex])
    const out = fs.readFileSync(tex, 'utf8')
    expect(macro(out, 'MustWitnessViolations')).toBe('0')
    expect(macro(out, 'MustWitnessUnread')).toBe('4')
  })

  it('refuses a witness result that did not count its unread edges', () => {
    const d = witnessDir()
    const f = path.join(d, 'mifos.json')
    const r = JSON.parse(fs.readFileSync(f, 'utf8'))
    delete r.mustUnread
    fs.writeFileSync(f, JSON.stringify(r))
    const refused = refusal('must-witness.mjs', ['--dir', d, '--tex', path.join(d, 'out.tex')])
    expect(refused?.output).toMatch(/mifos.*could not read/)
  })

  it('names the merged share for what it counts, which is citations', () => {
    const d = witnessDir()
    const tex = path.join(d, 'out.tex')
    run('must-witness.mjs', ['--dir', d, '--tex', tex])
    const out = fs.readFileSync(tex, 'utf8')
    expect(macro(out, 'WitnessMergedCitationShareAll')).toBe('25.0\\,\\%')
    expect(macro(out, 'WitnessMergedCitationShareMax')).toBe('25.0\\,\\%')
    expect(macro(out, 'WitnessMergedCitationShareRealworld')).toBe('25.0\\,\\%')
    expect(out).not.toMatch(/WitnessMergedShare/)
  })
})

describe('tier-reading gate (code panel 8 and 32)', () => {
  const graph = (to) => ({
    nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'b', kind: 'screen', route: '/b' }, { id: 'c', kind: 'screen', route: '/c' }],
    edges: [
      { from: 'a', to: 'b', modality: 'must', witness: { file: 'x.html', loc: { line: 3 }, modality: 'must' } },
      ...(to ? [{ from: 'a', to, modality: 'must', witness: { file: 'x.html', loc: { line: 3 }, modality: 'must' } }] : []),
    ],
  })
  const reading = (targets, extra = []) => ({
    sites: [{ app: 'app', site: 'x.html:3', targets, verdict: 'must' }, ...extra],
  })

  it('accepts a reading whose targets are the destinations of the must edges citing the construct', () => {
    expect(readingProblems(reading(['/b']), 'app', graph())).toEqual([])
  })

  it('refuses a listed construct that now reaches a destination the reading does not record', () => {
    const problems = readingProblems(reading(['/b']), 'app', graph('c'))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/x\.html:3.*\[\/b\].*\[\/b, \/c\]/)
  })

  it('refuses a recorded target that no must edge reaches', () => {
    expect(readingProblems(reading(['/b', '/c']), 'app', graph())).toHaveLength(1)
  })

  it('refuses a listed construct that no longer earns must, so the reading cannot go stale', () => {
    const stale = reading(['/b'], [{ app: 'app', site: 'gone.html:9', targets: ['/b'], verdict: 'must' }])
    expect(readingProblems(stale, 'app', graph()).join()).toMatch(/gone\.html:9 is listed but earns no must edge/)
  })

  it('refuses a must construct the reading does not list', () => {
    expect(readingProblems({ sites: [] }, 'app', graph()).join()).toMatch(/does not list, e\.g\. x\.html:3/)
  })

  it('on a graph the reading was not made on, tolerates fewer constructs and fewer targets but not more', () => {
    const wider = reading(['/b', '/c'], [{ app: 'app', site: 'gone.html:9', targets: ['/b'], verdict: 'must' }])
    expect(readingProblems(wider, 'app', graph(), { exact: false })).toEqual([])
    expect(readingProblems(reading(['/b']), 'app', graph('c'), { exact: false })).toHaveLength(1)
  })

  describe('a construct that attribution demotes from must to may (review of code panel 8)', () => {
    /** The graph the reading is made on: attribution holds the construct at may, so it earns no must edge. */
    const attributed = () => ({ ...graph(), edges: graph().edges.map((e) => ({ ...e, modality: 'may', witness: { ...e.witness, modality: 'may' } })) })
    const unattributed = { sites: [{ app: 'app', site: 'x.html:3', targets: ['/b'], verdict: 'must-unattributed' }] }

    it('can be listed so that the exact check on the attributed graph and the subset check on the unattributed graph both pass', () => {
      // Listed as `must` the exact check refuses it as earning no must edge, and unlisted the subset check refuses it.
      expect(readingProblems(unattributed, 'app', attributed())).toEqual([])
      expect(readingProblems(unattributed, 'app', graph(), { exact: false })).toEqual([])
      expect(readingProblems(reading(['/b']), 'app', attributed()).join()).toMatch(/x\.html:3 is listed but earns no must edge/)
      expect(readingProblems({ sites: [] }, 'app', graph(), { exact: false }).join()).toMatch(/does not list/)
    })

    it('is refused on the attributed graph if it earns a must edge there after all, and on the subset check if it reaches an unrecorded address', () => {
      expect(readingProblems(unattributed, 'app', graph()).join()).toMatch(/x\.html:3 is listed as must only without attribution but earns a must edge here/)
      expect(readingProblems(unattributed, 'app', graph('c'), { exact: false }).join()).toMatch(/x\.html:3.*\[\/b\].*\[\/b, \/c\]/)
    })

    it('is refused on the subset check when its construct earns no must edge there, so the row cannot outlive the construct (review of harness 2)', () => {
      const gone = { sites: [...unattributed.sites, { app: 'app', site: 'gone.html:9', targets: ['/b'], verdict: 'must-unattributed' }] }
      expect(readingProblems(gone, 'app', graph(), { exact: false }).join()).toMatch(/gone\.html:9 is listed as earning must without attribution but earns no must edge in this graph/)
      // A `must` row may be absent from that graph: attribution can only remove must edges there.
      const mustRow = { sites: [...unattributed.sites, { app: 'app', site: 'gone.html:9', targets: ['/b'], verdict: 'must' }] }
      expect(readingProblems(mustRow, 'app', graph(), { exact: false })).toEqual([])
    })

    it('is checked exactly on the subset check: it may not record an address its construct does not reach', () => {
      const wider = { sites: [{ app: 'app', site: 'x.html:3', targets: ['/b', '/c'], verdict: 'must-unattributed' }] }
      expect(readingProblems(wider, 'app', graph(), { exact: false }).join()).toMatch(/x\.html:3.*\[\/b, \/c\].*\[\/b\]/)
      expect(readingProblems({ sites: [{ ...wider.sites[0], verdict: 'must' }] }, 'app', graph(), { exact: false })).toEqual([])
    })
  })

  describe('a construct that is must in both graphs but reaches a further address without attribution (review of harness 2)', () => {
    const row = (extra) => ({ sites: [{ app: 'app', site: 'x.html:3', targets: ['/b'], verdict: 'must', ...extra }] })

    it('lists the further address as unattributedTargets, which the subset check accepts and the exact check does not', () => {
      // As `targets` it would fail the exact check on the attributed graph; unlisted it fails the subset check.
      expect(readingProblems(row({ unattributedTargets: ['/c'] }), 'app', graph('c'), { exact: false })).toEqual([])
      expect(readingProblems(row(), 'app', graph('c'), { exact: false })).toHaveLength(1)
      expect(readingProblems(row({ unattributedTargets: ['/c'] }), 'app', graph('c'))).toHaveLength(1)
      expect(readingProblems(row({ unattributedTargets: ['/c'] }), 'app', graph())).toEqual([])
    })

    it('refuses an unattributedTargets address that no must edge on the subset graph reaches, or a construct that is gone from it', () => {
      expect(readingProblems(row({ unattributedTargets: ['/c'] }), 'app', graph(), { exact: false }).join()).toMatch(/x\.html:3.*\[\/b, \/c\].*\[\/b\]/)
      const gone = { sites: [{ app: 'app', site: 'gone.html:9', targets: ['/b'], unattributedTargets: ['/c'], verdict: 'must' }] }
      expect(readingProblems(gone, 'app', { nodes: [], edges: [] }, { exact: false }).join()).toMatch(/gone\.html:9 is listed as earning must without attribution but earns no must edge/)
    })
  })
})

describe('graph-census (code panel 8 and 32): the census refuses a tier its reading does not describe', () => {
  const APPS = { realworld: '.', alfresco: 'projects/aca-content', ghostfolio: 'apps/client', k8sdash: 'modules/web', bitwarden: 'apps/web', mifos: '.' }

  /** A corpus of six one-edge graphs, each with the single must construct x.html:3 reaching /b, and the reading that lists them. */
  function corpus({ extraTarget, readingTargets = ['/b'], extraRow } = {}) {
    const root = dir('census')
    for (const [slug, sub] of Object.entries(APPS)) {
      const w = { file: 'x.html', loc: { line: 3 }, modality: 'must' }
      const edges = [{ from: 'a', to: 'b', modality: 'must', witness: w }]
      if (extraTarget && slug === 'k8sdash') edges.push({ from: 'a', to: 'c', modality: 'must', witness: w })
      writeGraph(path.join(root, slug, sub, 'uigraph.db'), {
        nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'b', kind: 'screen', route: '/b' }, { id: 'c', kind: 'screen', route: '/c' }],
        edges,
      })
    }
    const sites = Object.keys(APPS).map((app) => ({ app, site: 'x.html:3', targets: readingTargets, verdict: 'must' }))
    const readingFile = path.join(root, 'reading.json')
    fs.writeFileSync(readingFile, JSON.stringify({ sites: extraRow ? [...sites, extraRow] : sites }))
    return { root, readingFile }
  }
  const census = (c, ...more) => run('graph-census.mjs', ['--corpus', c.root, '--reading', c.readingFile, ...more])

  it('passes when every listed construct reaches the destinations its reading records', () => {
    expect(() => census(corpus())).not.toThrow()
  })

  it('refuses a listed construct that has come to reach another destination', () => {
    const c = corpus({ extraTarget: true })
    const refused = refusal('graph-census.mjs', ['--corpus', c.root, '--reading', c.readingFile])
    expect(refused?.output).toMatch(/k8sdash: x\.html:3: the reading says it reaches \[\/b\] but the must edges citing it reach \[\/b, \/c\]/)
  })

  it('refuses a listed construct that earns no must edge, unless the graph is one the reading was not made on', () => {
    const c = corpus({ extraRow: { app: 'mifos', site: 'gone.html:9', targets: ['/b'], verdict: 'must' } })
    expect(refusal('graph-census.mjs', ['--corpus', c.root, '--reading', c.readingFile])?.output).toMatch(/mifos: gone\.html:9 is listed but earns no must edge/)
    expect(() => census(c, '--reading-subset')).not.toThrow()
  })

  it('passes both censuses for a construct that only the graph without attribution holds at must', () => {
    // Attribution holds x.html:3 at may; without it the construct earns must. One reading has to satisfy the exact
    // census of the attributed corpus and the subset census of the plain one, which a `must` row cannot.
    const build = (modality) => {
      const root = dir('census')
      for (const [slug, sub] of Object.entries(APPS)) {
        const w = { file: 'x.html', loc: { line: 3 }, modality }
        writeGraph(path.join(root, slug, sub, 'uigraph.db'), {
          nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'b', kind: 'screen', route: '/b' }],
          edges: [{ from: 'a', to: 'b', modality, witness: w }],
        })
      }
      return root
    }
    const readingFile = path.join(dir('reading'), 'reading.json')
    fs.writeFileSync(readingFile, JSON.stringify({ sites: Object.keys(APPS).map((app) => ({ app, site: 'x.html:3', targets: ['/b'], verdict: 'must-unattributed' })) }))
    expect(() => run('graph-census.mjs', ['--corpus', build('may'), '--reading', readingFile])).not.toThrow()
    expect(() => run('graph-census.mjs', ['--corpus', build('must'), '--reading', readingFile, '--reading-subset'])).not.toThrow()
    // And the row cannot outlive its construct: a corpus mapped without attribution that no longer holds it is refused.
    const plain = build('may')
    expect(refusal('graph-census.mjs', ['--corpus', plain, '--reading', readingFile, '--reading-subset'])?.output).toMatch(/x\.html:3 is listed as earning must without attribution but earns no must edge in this graph/)
  })

  it('passes both censuses for a must construct that reaches a further address only without attribution, once the row lists it', () => {
    // x.html:3 reaches /b with attribution and /b and /c without. One `targets` list cannot satisfy both censuses.
    const build = (withC) => {
      const root = dir('census')
      for (const [slug, sub] of Object.entries(APPS)) {
        const w = { file: 'x.html', loc: { line: 3 }, modality: 'must' }
        writeGraph(path.join(root, slug, sub, 'uigraph.db'), {
          nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'b', kind: 'screen', route: '/b' }, { id: 'c', kind: 'screen', route: '/c' }],
          edges: [{ from: 'a', to: 'b', modality: 'must', witness: w }, ...(withC ? [{ from: 'a', to: 'c', modality: 'must', witness: w }] : [])],
        })
      }
      return root
    }
    const reading = (row) => {
      const f = path.join(dir('reading'), 'reading.json')
      fs.writeFileSync(f, JSON.stringify({ sites: Object.keys(APPS).map((app) => ({ app, site: 'x.html:3', verdict: 'must', ...row })) }))
      return f
    }
    const listed = reading({ targets: ['/b'], unattributedTargets: ['/c'] })
    expect(() => run('graph-census.mjs', ['--corpus', build(false), '--reading', listed])).not.toThrow()
    expect(() => run('graph-census.mjs', ['--corpus', build(true), '--reading', listed, '--reading-subset'])).not.toThrow()
    const unlisted = reading({ targets: ['/b'] })
    expect(refusal('graph-census.mjs', ['--corpus', build(true), '--reading', unlisted, '--reading-subset'])?.output).toMatch(/\[\/b\] but the must edges citing it reach \[\/b, \/c\]/)
    const recorded = reading({ targets: ['/b', '/c'] })
    expect(refusal('graph-census.mjs', ['--corpus', build(false), '--reading', recorded])?.output).toMatch(/\[\/b, \/c\] but the must edges citing it reach \[\/b\]/)
  })
})

describe('scope-ablation (code panel 25 and prose panel 1)', () => {
  const level = (sites, pairs) => ({ sites, pairs, edges: 0, nodes: 0, mean: 0 })
  const row = (slug, screens, full, cls, extra) => ({
    slug, screens, classOnly: 0, fullOnly: 0, classOnlySites: 0, fullOnlySites: 0, ...extra,
    levels: { owned: level(1, 1), nesting: level(1, 1), rooted: level(1, 1), outlet: level(1, 1), full, class: cls },
  })
  /** The arguments that re-emit the tables from `rows` without extracting anything. */
  function fromArgs(rows) {
    const d = dir('ablation')
    fs.writeFileSync(path.join(d, 'rows.json'), JSON.stringify({ rows }))
    return { args: ['--corpus', d, '--out', path.join(d, 'out'), '--from', path.join(d, 'rows.json'), '--tex', path.join(d, 'out.tex')], tex: path.join(d, 'out.tex') }
  }
  function emit(rows) {
    const { args, tex } = fromArgs(rows)
    run('scope-ablation.mjs', args, { tsx: true })
    return fs.readFileSync(tex, 'utf8')
  }

  it('states the call graph as full against class, in sites, pairs and the site sets that differ', () => {
    const out = emit([
      row('realworld', 10, level(39, 183), level(39, 192), { classOnly: 9 }),
      row('mifos', 605, level(1312, 43113), level(1308, 43000), { fullOnly: 120, classOnly: 7, fullOnlySites: 5, classOnlySites: 1 }),
    ])
    expect(macro(out, 'AblationCallGraphNetSites')).toBe('4')
    expect(macro(out, 'AblationCallGraphNetPairs')).toBe('104')
    expect(macro(out, 'AblationCallGraphAddedSites')).toBe('5')
    expect(macro(out, 'AblationCallGraphRemovedSites')).toBe('1')
    expect(macro(out, 'AblationCallGraphNetShare')).toBe('0.3\\,\\%')
  })

  it('states what every level above rooted adds together, as a share of the full count', () => {
    const r = row('realworld', 10, level(40, 183), level(40, 183))
    r.levels.rooted = level(30, 100)
    r.levels.outlet = level(32, 120)
    const out = emit([r])
    expect(macro(out, 'AblationAboveRootedSites')).toBe('10')
    expect(macro(out, 'AblationAboveRootedShare')).toBe('25.0\\,\\%')
    expect(macro(out, 'AblationOutletAddedSites')).toBe('2')
    expect(macro(out, 'AblationFullAddedSites')).toBe('8')
  })

  it('refuses rows measured before the site sets were compared', () => {
    const r = row('realworld', 10, level(39, 183), level(39, 183))
    delete r.fullOnlySites
    const refused = refusal('scope-ablation.mjs', fromArgs([r]).args, { tsx: true })
    expect(refused?.output).toMatch(/call graph's contribution cannot be stated/)
  })

  it('writes the width table from the full level, so it cannot disagree with the ablation', () => {
    const out = emit([
      row('realworld', 10, level(39, 183), level(39, 192)),
      row('mifos', 605, level(1312, 43113), level(1308, 43113), { fullOnlySites: 4 }),
    ])
    expect(out).toContain('realworld & 10 & 1\\,/\\,1 & 1\\,/\\,1 & 1\\,/\\,1 & 1\\,/\\,1 & 39\\,/\\,183 & 4.69 & 390 \\\\')
    expect(out).toContain('mifos & 605 & 1\\,/\\,1 & 1\\,/\\,1 & 1\\,/\\,1 & 1\\,/\\,1 & 1312\\,/\\,43113 & 32.86 & 793760 \\\\')
    expect(macro(out, 'BaselineApps')).toBe('2')
    expect(macro(out, 'BaselineFactorMax')).toBe('18.4')
    expect(macro(out, 'BaselineFactorMin')).toBe('2.1')
    expect(macro(out, 'BaselineSharpest')).toBe('mifos')
    expect(macro(out, 'BaselineSharpestAttributed')).toBe('43113')
    expect(macro(out, 'BaselineSharpestTrivial')).toBe('793760')
    expect(macro(out, 'BaselineBluntest')).toBe('realworld')
    expect(macro(out, 'BaselineBluntestShare')).toBe('47\\,\\%')
    expect(macro(out, 'BaselineMeanScopeMin')).toBe('4.7')
    expect(macro(out, 'BaselineMeanScopeMax')).toBe('32.9')
    expect(out).not.toContain('TabScopeBaseline')
  })

  describe('post hoc: the ladder of recovered constructs, the all-screens level and the fair baseline', () => {
    /** The graph of a level: screens s1..sN and, for each site [line, screens], one edge from each of its screens. */
    const graphOf = (n, sites) => ({
      nodes: Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, kind: 'screen', route: `/s${i + 1}` })),
      edges: sites.flatMap(([line, from]) => from.map((i) => ({ from: `s${i}`, to: 's1', modality: 'may', witness: { source: 'static', file: 'src/x.ts', loc: { line } } }))),
    })
    const ATS = ['a.ts:1', 'a.ts:2', 'b.ts:3', 'c.ts:4', 'd.ts:9', 'e.ts:10']
    const CTRL = ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SHARED', 'ATTRIBUTION_SERVICE', 'ATTRIBUTION_SHARED', 'CONVERTED_MUST', 'CONVERTED_MAY']
    const UN = 'ACCOUNTED_UNPLACED', MAY = 'CONVERTED_MAY', MUST = 'CONVERTED_MUST', SVC = 'ATTRIBUTION_SERVICE', DYN = 'ACCOUNTED_DYNAMIC'
    const CLASSES = {
      owned: [UN, UN, SVC, UN, MUST, MAY],
      nesting: [MAY, DYN, SVC, UN, MUST, MAY],
      rooted: [MAY, MAY, SVC, UN, MUST, MAY],
      outlet: [MAY, MAY, SVC, UN, MUST, MUST],
      class: [MAY, MAY, MUST, UN, MUST, MUST],
      full: [MAY, MAY, MUST, UN, MUST, MUST],
      all: [MAY, MAY, MUST, MAY, MUST, MUST],
    }
    /** A levels directory laid out as the AI analyst's: <slug>.<level>.db graphs and <slug>.<level>.L.json ledgers, ctrl being the baseline. */
    function levels(over = {}) {
      const L = dir('levels')
      const classes = { ctrl: CTRL, ...CLASSES, ...over }
      for (const [level, cls] of Object.entries(classes)) {
        fs.writeFileSync(path.join(L, `realworld.${level}.L.json`), JSON.stringify({ rows: cls.map((c, i) => ({ at: ATS[i], cls: c })) }))
        if (level !== 'ctrl') writeGraph(path.join(L, `realworld.${level}.db`), graphOf(2, level === 'all' ? [[1, [1]], [2, [1, 2]], [3, [1, 2]]] : level === 'owned' ? [[1, [1]]] : [[1, [1]], [2, [1, 2]]]))
      }
      return L
    }
    const ladderRun = (L, extra = []) => {
      const d = dir('abl')
      const tex = path.join(d, 'out.tex')
      run('scope-ablation.mjs', ['--corpus', d, '--out', path.join(d, 'out'), '--levels-dir', L, '--apps', 'realworld', '--tex', tex, ...extra], { tsx: true })
      return { out: fs.readFileSync(tex, 'utf8'), json: path.join(d, 'out', 'ablation.json'), d }
    }

    it('states for each level the constructs recovered, those placed, the service ones recovered, and the must constructs', () => {
      const { out } = ladderRun(levels())
      expect(macro(out, 'PostHocLadderLost')).toBe('4')
      const got = (l) => ['Recovered', 'Placed', 'ServiceRecovered', 'Must'].map((k) => macro(out, `PostHocLadder${l}${k}`))
      expect(got('Owned')).toEqual(['0', '0', '0', '1'])
      expect(got('Nesting')).toEqual(['1', '2', '0', '1'])
      expect(got('Rooted')).toEqual(['2', '2', '0', '1'])
      expect(got('Outlet')).toEqual(['2', '2', '0', '2'])
      expect(got('Class')).toEqual(['3', '3', '1', '3'])
      expect(got('Full')).toEqual(['3', '3', '1', '3'])
      expect(out).toMatch(/^% Post hoc: .*$/m)
    })

    it('refuses recovered sets that are not nested from level to level, naming the construct', () => {
      const refused = refusal('scope-ablation.mjs', ['--corpus', TMP, '--out', path.join(TMP, 'o1'), '--levels-dir', levels({ rooted: [UN, MAY, SVC, UN, MUST, MAY] }), '--apps', 'realworld', '--tex', path.join(TMP, 'o1.tex')], { tsx: true })
      expect(refused?.output).toMatch(/realworld: a\.ts:1 is recovered at nesting but not at rooted/)
    })

    it('refuses to state a ladder without the baseline ledger it is read against', () => {
      const L = levels()
      fs.rmSync(path.join(L, 'realworld.ctrl.L.json'))
      const refused = refusal('scope-ablation.mjs', ['--corpus', TMP, '--out', path.join(TMP, 'o2'), '--levels-dir', L, '--apps', 'realworld', '--tex', path.join(TMP, 'o2.tex')], { tsx: true })
      expect(refused?.output).toMatch(/no baseline ledger for realworld/)
    })

    it('keeps the ladder in ablation.json, so the table can be written again from the rows alone', () => {
      const first = ladderRun(levels())
      expect(JSON.parse(fs.readFileSync(first.json, 'utf8')).rows[0].ladder.nesting.recovered).toEqual(['a.ts:1'])
      const again = dir('again')
      run('scope-ablation.mjs', ['--corpus', again, '--out', path.join(again, 'o'), '--from', first.json, '--tex', path.join(again, 'x.tex')], { tsx: true })
      expect(macro(fs.readFileSync(path.join(again, 'x.tex'), 'utf8'), 'PostHocLadderRootedRecovered')).toBe('2')
    })

    it('adds an all-screens ceiling level and states the attribution as a share of what it recovers, pooled, per application and without mifos', () => {
      const { out } = ladderRun(levels(), ['--all-screens'])
      expect(macro(out, 'PostHocLadderAllRecovered')).toBe('4')
      expect(macro(out, 'PostHocAttrShareOfAllScreens')).toBe('75.0\\,\\%')
      expect(macro(out, 'PostHocAttrShareOfAllScreensMedian')).toBe('75.0\\,\\%')
      expect(macro(out, 'PostHocAttrShareOfAllScreensNoMifos')).toBe('75.0\\,\\%')
    })

    it('refuses an all-screens level whose graph is the full level\'s on every application, which means the extractor ignored UIGRAPH_SCOPE_LAYERS=all', () => {
      const L = levels()
      fs.rmSync(path.join(L, 'realworld.all.db'))
      writeGraph(path.join(L, 'realworld.all.db'), graphOf(2, [[1, [1]], [2, [1, 2]]]))
      const refused = refusal('scope-ablation.mjs', ['--corpus', TMP, '--out', path.join(TMP, 'o3'), '--levels-dir', L, '--apps', 'realworld', '--all-screens', '--tex', path.join(TMP, 'o3.tex')], { tsx: true })
      expect(refused?.output).toMatch(/UIGRAPH_SCOPE_LAYERS=all gave the graph of the full level on every application \(realworld\)/)
    })

    it('does not state the all-screens macros when the level was not asked for', () => {
      expect(macro(ladderRun(levels()).out, 'PostHocAttrShareOfAllScreens')).toBeUndefined()
    })

    it('states the fair baseline: owned sites keep their screens, every other site goes to every screen', () => {
      const out = emit([
        { ...row('realworld', 10, level(40, 190), level(40, 199)), levels: { ...row('realworld', 10, level(40, 190), level(40, 199)).levels, owned: level(18, 28) } },
        { ...row('mifos', 605, level(1320, 43430), level(1315, 43138), { fullOnlySites: 5 }), levels: { ...row('mifos', 605, level(1320, 43430), level(1315, 43138)).levels, owned: level(1087, 1444) } },
      ])
      // realworld: 162 of 220 non-owned pairs (x1.36); mifos: 41986 of 140965 (x3.36).
      expect(macro(out, 'PostHocFairAttributedPairs')).toBe('42148')
      expect(macro(out, 'PostHocFairAllScreensPairs')).toBe('141185')
      expect(macro(out, 'PostHocFairShare')).toBe('29.9\\,\\%')
      expect(macro(out, 'PostHocFairFactor')).toBe('3.35')
      expect(macro(out, 'PostHocFairFactorNoMifos')).toBe('1.36')
      expect(macro(out, 'PostHocFairFactorMedian')).toBe('2.36')
      expect(macro(out, 'PostHocFairFactorMin')).toBe('1.36')
      expect(macro(out, 'PostHocFairFactorMax')).toBe('3.36')
      // The macros that were there stay.
      expect(macro(out, 'BaselineFactorMax')).toBe('18.4')
    })

    it('refuses an application with no site beyond the owned ones, for which the fair ratio does not exist', () => {
      const r = row('realworld', 10, level(1, 1), level(1, 1))
      const refused = refusal('scope-ablation.mjs', fromArgs([r]).args, { tsx: true })
      expect(refused?.output).toMatch(/realworld has no site beyond the owned ones/)
    })
  })
})

describe('provenance stamp (code panel 31)', () => {
  /** A repository laid out as this one is, with the data files a generator reads committed. */
  function repo() {
    const r = dir('repo')
    const git = (...args) => execFileSync('/usr/bin/git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    put(r, {
      'packages/core/src/a.ts': 'export const a = 1\n',
      'packages/core/package.json': '{"name":"core"}\n',
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'thesis-handoff/route-oracle/run.mjs': 'export {}\n',
      'thesis-handoff/route-oracle/package.json': '{"dependencies":{"ts-morph":"28.0.0"}}\n',
      'thesis-handoff/route-oracle/package-lock.json': '{"lockfileVersion":3}\n',
      'thesis-handoff/route-oracle/results-must/tier-reading.json': '{"sites":[]}\n',
      'thesis-handoff/route-oracle/results-must/review.json': '{}\n',
      'thesis-handoff/route-oracle/results-must/mutation-sweep.json': '{}\n',
      'thesis-handoff/route-oracle/ground-truth/realworld.json': '{}\n',
      'thesis-handoff/route-oracle/corpus.json': '{}\n',
      'thesis-handoff/route-oracle/round-two-graphs/realworld.json.gz': 'x',
    })
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'init')
    return { r, sha: git('rev-parse', '--short', 'HEAD').trim() }
  }
  const stamp = (sha, harness) => `% Extractor ${sha}, packages/ clean, harness ${harness} when generated.`

  it('is clean on a committed tree', () => {
    const { r, sha } = repo()
    expect(extractorStamp(r)).toBe(stamp(sha, 'clean'))
  })

  it.each([
    'results-must/tier-reading.json', 'results-must/review.json', 'results-must/mutation-sweep.json',
    'ground-truth/realworld.json', 'corpus.json', 'round-two-graphs/realworld.json.gz',
    'package.json', 'package-lock.json',
  ])('is dirty when %s, which a generator reads, is edited', (rel) => {
    const { r, sha } = repo()
    fs.appendFileSync(path.join(r, 'thesis-handoff/route-oracle', rel), 'edited')
    expect(extractorStamp(r)).toBe(stamp(sha, 'with uncommitted changes'))
  })

  it('is dirty when a new data file appears in a directory the harness reads', () => {
    const { r, sha } = repo()
    put(r, { 'thesis-handoff/route-oracle/ground-truth/alfresco.json': '{}\n' })
    expect(extractorStamp(r)).toBe(stamp(sha, 'with uncommitted changes'))
  })

  it('is dirty when a script is added in a new directory', () => {
    const { r, sha } = repo()
    put(r, { 'thesis-handoff/route-oracle/new-dir/tool.mjs': 'export {}\n' })
    expect(extractorStamp(r)).toBe(stamp(sha, 'with uncommitted changes'))
  })

  it('stays clean when only a generated result changes', () => {
    const { r, sha } = repo()
    put(r, { 'thesis-handoff/route-oracle/results-census/census.json': '{}\n' })
    expect(extractorStamp(r)).toBe(stamp(sha, 'clean'))
  })

  it('is dirty when a file under packages/ that is not code is edited (review of code panel 31)', () => {
    const { r, sha } = repo()
    fs.appendFileSync(path.join(r, 'packages/core/package.json'), ' ')
    expect(extractorStamp(r)).toBe(`% Extractor ${sha}, packages/ with uncommitted changes, harness clean when generated.`)
  })

  it('is dirty when a new non-code file appears under packages/', () => {
    const { r, sha } = repo()
    put(r, { 'packages/core/vitest.config.json': '{}\n' })
    expect(extractorStamp(r)).toBe(`% Extractor ${sha}, packages/ with uncommitted changes, harness clean when generated.`)
  })

  it.each(['pnpm-lock.yaml', 'pnpm-workspace.yaml'])('is dirty when %s, which pins the ts-morph and typescript the extractor is built from, is edited (review of harness 2)', (file) => {
    const { r, sha } = repo()
    fs.appendFileSync(path.join(r, file), '# edited\n')
    expect(extractorStamp(r)).toBe(`% Extractor ${sha}, packages/ with uncommitted changes, harness clean when generated.`)
  })

  it('stays clean when a run of the extractor leaves a graph database under packages/', () => {
    const { r, sha } = repo()
    put(r, { 'packages/core/uigraph.db': 'x', 'packages/core/test-fixtures/app/uigraph-mutate.db': 'x', 'packages/core/uigraph.db-journal': 'x' })
    expect(extractorStamp(r)).toBe(stamp(sha, 'clean'))
  })
})

describe('REMOVE_GUARD detection (code panel 33)', () => {
  const change = (before, after) => `/a -> /b: guard ${before}->${after}, modality may->may`

  it('reads a factory called with arguments as the name the extractor prints for it', () => {
    expect(namedGuards('canActivate: [organizationPermissionsGuard(canAccessSettingsTab), organizationIsUnmanaged],'))
      .toEqual({ names: ['organizationPermissionsGuard()', 'organizationIsUnmanaged'], complete: true })
    expect(namedGuards('canActivate: [f(a, b), a.b(c)],')).toEqual({ names: ['f()', 'a.b()'], complete: true })
  })

  it('does not call a list complete when an element is written from a hash or a position', () => {
    expect(namedGuards('canActivate: [() => inject(X).ok(), A],')).toEqual({ names: ['A'], complete: false })
  })

  it('does not name a chained call, which the extractor prints with only its last callee (review of code panel 33)', () => {
    // The extractor writes `roleGuard('admin').and(authGuard)` as `roleGuard('admin').and()`; naming it
    // `roleGuard()` would score a real loss of that guard WRONG and exclude the mutant.
    expect(namedGuards(`canActivate: [roleGuard('admin').and(authGuard)],`)).toEqual({ names: [], complete: false })
    expect(namedGuards('canActivate: [factory(a, b).x(c), A],')).toEqual({ names: ['A'], complete: false })
    expect(namedGuards('canActivate: [a.b(c)(d)],')).toEqual({ names: [], complete: false })
  })

  it('tells two component classes of one name apart by the file the routing module imports (bitwarden AccountComponent)', () => {
    const app = '/c/apps/web'
    const file = `${app}/src/app/admin-console/organizations/settings/organization-settings-routing.module.ts`
    const src = `import { NgModule } from "@angular/core";\nimport { AccountComponent } from "./account.component";\nimport { X as Y } from "../y";\n`
    const mod = importedFrom(src, 'AccountComponent', file, app)
    expect(mod).toBe('src/app/admin-console/organizations/settings/account.component')
    expect(isModuleFile('src/app/admin-console/organizations/settings/account.component.ts', mod)).toBe(true)
    expect(isModuleFile('src/app/auth/settings/account/account.component.ts', mod)).toBe(false)
    expect(importedFrom(src, 'Y', file, app)).toBe('src/app/admin-console/organizations/y')
    // A class from a package or declared in the file gives no file to match, so the name alone decides.
    expect(importedFrom(src, 'NgModule', file, app)).toBe(null)
    expect(importedFrom(src, 'Missing', file, app)).toBe(null)
    // A directory specifier whose index re-exports the class.
    expect(isModuleFile('src/app/x/policies/policies.component.ts', 'src/app/x/policies')).toBe(true)
  })

  it('counts the lost guard only when the removed list names it', () => {
    expect(lostGuard([change('x,y', 'x')], ['y'])).toBe(true)
    // The edge lost y; the list removed z. That is some other change, not a detection.
    expect(lostGuard([change('x,y', 'x')], ['z'])).toBe(false)
    expect(lostGuard([change('x,y', 'x')], null)).toBe(true)
  })

  it('still counts guards rather than looking them up', () => {
    expect(lostGuard([change('f(),f(),f()', 'f(),f()')], ['f()'])).toBe(true)
    expect(lostGuard([change('x', 'x,y')], ['y'])).toBe(false)
    expect(lostGuard([change('null', 'x')], ['x'])).toBe(false)
  })

  it('stores every guard change of a mutant and the harness version that stored it', () => {
    // A route five screens link to, so removing its guard changes five edges where 1.7.0 kept four.
    const app = dir('mutapp')
    put(app, {
      'src/app.routes.ts': [
        `import { Routes } from '@angular/router'`,
        `import { HomeComponent } from './home.component'`,
        `import { AdminComponent } from './admin.component'`,
        `import { AdminGuard } from './admin.guard'`,
        `export const routes: Routes = [`,
        ...['', 'a', 'b', 'c', 'd'].map((p) => `  { path: '${p}', component: HomeComponent },`),
        `  { path: 'admin', component: AdminComponent, canActivate: [AdminGuard] },`,
        `]`,
      ].join('\n'),
      'src/home.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: 'app-home', template: '<a routerLink="/admin">admin</a>' })\nexport class HomeComponent {}\n`,
      'src/admin.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: 'app-admin', template: '<a routerLink="/">home</a>' })\nexport class AdminComponent {}\n`,
      'src/admin.guard.ts': `import { Injectable } from '@angular/core'\n@Injectable()\nexport class AdminGuard { canActivate() { return true } }\n`,
    })
    const git = (...args) => execFileSync('/usr/bin/git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'init')
    const out = path.join(app, 'rq4.json')
    const cli = `pnpm -s --dir ${ROOT} exec tsx ${path.join(ROOT, 'packages', 'cli', 'src', 'cli.ts')}`
    run('mutate.mjs', [app, app, '--quota', '8', '--json', out], { env: { UIGRAPH_MAP: cli } })
    const r = JSON.parse(fs.readFileSync(out, 'utf8'))
    const guard = r.results.find((x) => x.kind === 'REMOVE_GUARD')
    // Not '1.9.1' alone: the thesis prints this string as \HarnessVersionMutation.
    expect(r.harnessVersion).toBe('mutate 1.9.2')
    expect(guard.verdict).toBe('DETECTED')
    expect(guard.delta.guardChanged).toHaveLength(5)
  }, 180000)

  it('retargets the whole command array and scores the edited line (review of 2026-11-02, package 2)', () => {
    // A navigation whose array carries a parameter: retargeting only its head would give
    // /b/<id>, which no route declares, and an oracle asking for an edge to /b would call a
    // correct graph wrong. A concatenated target is not mutated at all.
    const app = dir('retargetapp')
    put(app, {
      'src/app.routes.ts': [
        `import { Routes } from '@angular/router'`,
        `import { HomeComponent } from './home.component'`,
        `import { ItemComponent } from './item.component'`,
        `export const routes: Routes = [`,
        `  { path: '', component: HomeComponent },`,
        `  { path: 'b', component: HomeComponent },`,
        `  { path: 'item/:id', component: ItemComponent },`,
        `]`,
      ].join('\n'),
      'src/home.component.ts': [
        `import { Component } from '@angular/core'`,
        `import { Router } from '@angular/router'`,
        `@Component({ selector: 'app-home', template: '<button (click)="go()">go</button>' })`,
        `export class HomeComponent {`,
        `  constructor(private router: Router) {}`,
        `  id = 'x'`,
        `  go() { this.router.navigate(['/item', this.id]) }`,
        `  other() { this.router.navigate(['/item/' + this.id]) }`,
        `}`,
      ].join('\n'),
      'src/item.component.ts': `import { Component } from '@angular/core'\n@Component({ selector: 'app-item', template: '' })\nexport class ItemComponent {}\n`,
    })
    const git = (...args) => execFileSync('/usr/bin/git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'init')
    const out = path.join(app, 'rq4.json')
    const cli = `pnpm -s --dir ${ROOT} exec tsx ${path.join(ROOT, 'packages', 'cli', 'src', 'cli.ts')}`
    run('mutate.mjs', [app, app, '--quota', '8', '--json', out], { env: { UIGRAPH_MAP: cli } })
    const r = JSON.parse(fs.readFileSync(out, 'utf8'))
    const ret = r.results.filter((x) => x.kind === 'CHANGE_NAV_TARGET')
    expect(ret).toHaveLength(1)
    expect(ret[0].line).toBe(7)
    expect(ret[0].verdict).toBe('DETECTED')
  }, 180000)

  describe('scores a removal by whether the lost guard is one the removed list names (review of code panel 33)', () => {
    /**
     * An application whose route file guards /admin with `[AdminGuard]`, mapped by a stand-in for the
     * extractor: with the guard list in the source the edge into /admin carries `before`, and with it
     * removed `after`. The stand-in lets a removal lose a guard other than the one removed, which no
     * route file the real extractor reads makes it do.
     */
    function removal(before, after) {
      const app = dir('guardapp')
      put(app, {
        'src/app.routes.ts': [
          `export const routes: Routes = [`,
          `  { path: 'admin', component: AdminComponent, canActivate: [AdminGuard] },`,
          `]`,
        ].join('\n'),
      })
      const mapper = path.join(dir('mapper'), 'map.mjs')
      put(path.dirname(mapper), {
        'map.mjs': [
          `import { DatabaseSync } from 'node:sqlite'`,
          `import fs from 'node:fs'`,
          `const arg = (n) => process.argv[process.argv.indexOf(n) + 1]`,
          `const guarded = fs.readFileSync(arg('map') + '/src/app.routes.ts', 'utf8').includes('canActivate')`,
          `const graph = {`,
          `  nodes: [{ id: 'home', kind: 'screen', route: '/', label: 'HomeComponent' }, { id: 'admin', kind: 'screen', route: '/admin', label: 'AdminComponent' }],`,
          `  edges: [{ from: 'home', to: 'admin', event: 'click', guard: guarded ? process.env.BEFORE : process.env.AFTER, modality: 'may', witness: { file: 'src/home.html', loc: { line: 1 } } }],`,
          `}`,
          `fs.rmSync(arg('--out'), { force: true })`,
          `const db = new DatabaseSync(arg('--out'))`,
          `db.exec('create table docs (key text primary key, json text)')`,
          `db.prepare('insert into docs values (?, ?)').run('graph', JSON.stringify(graph))`,
          `db.close()`,
        ].join('\n'),
      })
      const git = (...args) => execFileSync('/usr/bin/git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
      git('init', '-q')
      git('add', '-A')
      git('commit', '-q', '-m', 'init')
      const out = path.join(app, 'rq4.json')
      run('mutate.mjs', [app, app, '--quota', '8', '--json', out], { env: { UIGRAPH_MAP: `node ${mapper}`, BEFORE: before, AFTER: after } })
      return JSON.parse(fs.readFileSync(out, 'utf8')).results.find((x) => x.kind === 'REMOVE_GUARD')
    }

    it('calls it WRONG when the edge loses some other guard', () => {
      // The list removed is [AdminGuard]; the edge went from AdminGuard,OtherGuard to AdminGuard, so it lost OtherGuard.
      const guard = removal('AdminGuard,OtherGuard', 'AdminGuard')
      expect(guard.delta.guardChanged).toHaveLength(1)
      expect(guard.verdict).toBe('WRONG')
    })

    it('calls it DETECTED when the edge loses the guard the list names', () => {
      expect(removal('AdminGuard,OtherGuard', 'OtherGuard').verdict).toBe('DETECTED')
    })
  })
})

describe('compare.mjs (prose panel 3 and 6)', () => {
  const RAW_CLASSES = { realworld: ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SHARED'], bitwarden: ['CONVERTED_MUST', 'CONVERTED_MUST', 'CONVERTED_MUST', 'ATTRIBUTION_SHARED'] }
  const AFTER_CLASSES = { realworld: ['CONVERTED_MUST', 'CONVERTED_MAY'], bitwarden: ['CONVERTED_MUST', 'CONVERTED_MAY', 'CONVERTED_MAY', 'ATTRIBUTION_SHARED'] }
  // The reason the diagnosis gives a remaining construct outside the service class (a service construct gets its reason from its ledger class).
  const EXTRA = { bitwarden: { 'scoped; target resolves': 1 } }
  const outcome = (c) => (/^CONVERTED/.test(c) ? 'recovered' : c === 'ACCOUNTED_DYNAMIC' ? 'dynamic' : c === 'ACCOUNTED_UNPLACED' ? 'unplaced' : 'lost')
  const SERVICE_KEY = { dynamic: 'outside components; target dynamic', unplaced: 'outside components; origin unplaced', lost: 'outside components; no edge' }

  /** What diagnose-attribution.mjs writes for one application, from the classes of the two runs. */
  function diagFor(before, after, extra, widths) {
    const d = { ...extra, _byClass: { dynamic: 0, unplaced: 0, lost: 0 }, _serviceWidth: { screens: 10, recovered: [] } }
    let w = 0
    before.forEach((b, i) => {
      if (!/^ATTRIBUTION/.test(b)) return
      const o = outcome(after[i])
      if (o === 'recovered') { if (b === 'ATTRIBUTION_SERVICE') d._serviceWidth.recovered.push(widths?.[w++] ?? 10); return }
      d._byClass[o] += 1
      if (b === 'ATTRIBUTION_SERVICE') d[SERVICE_KEY[o]] = (d[SERVICE_KEY[o]] ?? 0) + 1
    })
    return d
  }

  /**
   * One run directory: results.json, raw/<slug>.L.json for every application, and, when `from` (the
   * classes of the run before) is given, the diagnosis of this run against it.
   */
  function run1(label, classes, from, over = {}) {
    const { unread, holders, widths, extra = EXTRA, ...resultOver } = over
    const d = dir(label)
    const results = Object.entries(classes).map(([slug, cls]) => {
      const must = cls.filter((c) => c === 'CONVERTED_MUST').length
      fs.mkdirSync(path.join(d, 'raw'), { recursive: true })
      fs.writeFileSync(path.join(d, 'raw', `${slug}.L.json`), JSON.stringify({ rows: cls.map((c, i) => ({ at: `f.ts:${i + 1}`, cls: c, ...(c === 'ATTRIBUTION_SERVICE' ? { holder: holders?.[i] ?? 'service' } : {}) })) }))
      fs.writeFileSync(path.join(d, 'raw', `${slug}.B.json`), JSON.stringify({ mustEdges: 1, mustClean: 1, mustUnread: unread ?? 0 }))
      if (from) fs.writeFileSync(path.join(d, 'raw', `${slug}.diag.json`), JSON.stringify(diagFor(from[slug], cls, extra[slug] ?? {}, widths?.[slug])))
      const tally = Object.fromEntries([...new Set(cls)].map((c) => [c, cls.filter((x) => x === c).length]))
      return { slug, totalConstructs: cls.length, conversion: must / cls.length, loss: { constructs: cls.length, tally }, graph: { edges: 10 }, testB: { mustClean: 1, mustEdges: 1 }, ...resultOver }
    })
    fs.writeFileSync(path.join(d, 'results.json'), JSON.stringify({ provenance: { extractor: { sha: 'abc' }, harnessVersion: 'x' }, results }))
    return d
  }
  /** Runs compare.mjs on a pair of run directories and returns the generated LaTeX. */
  function compared(before, after) {
    const tex = path.join(before, 'out.tex')
    run('compare.mjs', [before, after, '--tex', tex])
    return fs.readFileSync(tex, 'utf8')
  }
  /** The run pair of the post hoc scenario: shared and service constructs, one of each kind of holder, a must construct, and one out of scope. */
  const SCENARIO = {
    before: ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SHARED', 'ATTRIBUTION_SERVICE', 'ATTRIBUTION_SERVICE', 'ATTRIBUTION_SERVICE', 'CONVERTED_MUST', 'NODE_MISS', 'QUERY_ONLY'],
    after: ['CONVERTED_MAY', 'ACCOUNTED_DYNAMIC', 'CONVERTED_MUST', 'ACCOUNTED_UNPLACED', 'CONVERTED_MAY', 'CONVERTED_MUST', 'CONVERTED_MAY', 'QUERY_ONLY'],
  }
  const scenario = (afterOver = {}, beforeOver = {}) => {
    const before = run1('before', { realworld: SCENARIO.before }, null, { holders: [, , 'guard', 'directive', 'service'], ...beforeOver })
    const after = run1('after', { realworld: SCENARIO.after }, { realworld: SCENARIO.before }, { extra: { realworld: { 'scoped; target dynamic': 1 } }, widths: { realworld: [10, 6] }, ...afterOver })
    return { before, after }
  }

  it('counts the applications whose conversion falls, names them, and counts the must-to-may moves', () => {
    const before = run1('before', RAW_CLASSES, null)
    const after = run1('after', AFTER_CLASSES, RAW_CLASSES)
    const out = compared(before, after)
    expect(macro(out, 'AttrAppsGained')).toBe('1')
    expect(macro(out, 'AttrAppsFell')).toBe('1')
    expect(macro(out, 'AttrFellWhere')).toBe('bitwarden')
    expect(macro(out, 'AttrDemoted')).toBe('2')
    // Moving from must to may leaves the converted classes, so nothing regressed.
    expect(macro(out, 'AttrRegressed')).toBe('0')
  })

  it('emits the recovered share of each application before and after attribution, pooled and without mifos, and the applications that rose (C.2)', () => {
    // In scope = not out of the denominator; recovered = converted to a must or may edge.
    const bc = { realworld: ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SHARED', 'CONVERTED_MUST', 'QUERY_ONLY'], bitwarden: RAW_CLASSES.bitwarden, mifos: ['CONVERTED_MUST', 'ATTRIBUTION_SHARED'] }
    const ac = { realworld: ['CONVERTED_MUST', 'CONVERTED_MAY', 'CONVERTED_MUST', 'QUERY_ONLY'], bitwarden: AFTER_CLASSES.bitwarden, mifos: ['CONVERTED_MUST', 'CONVERTED_MAY'] }
    const out = compared(run1('before', bc, null), run1('after', ac, bc))
    expect(macro(out, 'RecoveredShareBeforeRealworld')).toBe('33.3\\,\\%')
    expect(macro(out, 'RecoveredShareAfterRealworld')).toBe('100.0\\,\\%')
    expect(macro(out, 'RecoveredShareBeforeBitwarden')).toBe('75.0\\,\\%')
    expect(macro(out, 'RecoveredShareAfterBitwarden')).toBe('75.0\\,\\%')
    expect(macro(out, 'RecoveredShareBeforeMifos')).toBe('50.0\\,\\%')
    // 5 of 9 before and 8 of 9 after over all three; 4 of 7 and 6 of 7 without mifos.
    expect(macro(out, 'RecoveredShareBeforeAll')).toBe('55.6\\,\\%')
    expect(macro(out, 'RecoveredShareAfterAll')).toBe('88.9\\,\\%')
    expect(macro(out, 'RecoveredShareBeforeNoMifos')).toBe('57.1\\,\\%')
    expect(macro(out, 'RecoveredShareAfterNoMifos')).toBe('85.7\\,\\%')
    // Realworld and mifos rose, bitwarden did not.
    expect(macro(out, 'RecoveredShareAppsRaised')).toBe('2')
  })

  it('refuses a recovered share after attribution that differs from the one in the round-two accounting table (C.2)', () => {
    const { before, after } = scenario()
    const r2 = dir('round2')
    // The scenario has 7 constructs in scope and 5 recovered; the table is made to say 4.
    fs.writeFileSync(path.join(r2, 'realworld.fin.L.json'), JSON.stringify({ recovered: 4, inScope: 7 }))
    const refused = refusal('compare.mjs', [before, after, '--round2', r2, '--tex', path.join(before, 'out.tex')])
    expect(refused?.output).toMatch(/realworld: the recovered share after attribution is 71\.4 % here and 57\.1 % in the round-two accounting table/)
    fs.writeFileSync(path.join(r2, 'realworld.fin.L.json'), JSON.stringify({ recovered: 5, inScope: 7 }))
    expect(refusal('compare.mjs', [before, after, '--round2', r2, '--tex', path.join(before, 'out.tex')])).toBeNull()
  })

  it('counts the service-class attribution losses and how many of them attribution recovers', () => {
    const rawClasses = { realworld: ['ATTRIBUTION_SERVICE', 'ATTRIBUTION_SHARED'], bitwarden: RAW_CLASSES.bitwarden }
    const before = run1('before', rawClasses, null)
    const after = run1('after', { realworld: ['CONVERTED_MAY', 'CONVERTED_MUST'], bitwarden: AFTER_CLASSES.bitwarden }, rawClasses)
    const out = compared(before, after)
    expect(macro(out, 'AttrServiceLost')).toBe('1')
    expect(macro(out, 'AttrServiceRecovered')).toBe('1')
  })

  it('prints a conversion from the counts, not from the ratio results.json already rounded (prose 38)', () => {
    // 1 of 26 is 3.846 %: the plot prints 3.8, and rounding the stored 0.0385 a second time gave 3.9 here.
    const same = { realworld: ['CONVERTED_MUST', ...Array(25).fill('LAZY_BOUNDARY')] }
    const before = run1('before', same, null, { conversion: 0.0385 })
    const after = run1('after', same, same, { conversion: 0.0385 })
    const out = compared(before, after)
    // Recovery leads the row; must conversion, RQ1's measure, follows it.
    expect(out).toContain('realworld & 0 & 0 & 0 & 3.8\\% & 3.8\\% & +0.0 &')
    expect(out).not.toContain('3.9')
    expect(pct1(1, 26)).toBe('3.8')
  })

  it('counts the remaining constructs the diagnosis gives no reason for', () => {
    const out = compared(run1('before', RAW_CLASSES, null), run1('after', AFTER_CLASSES, RAW_CLASSES))
    expect(macro(out, 'AttrRemaining')).toBe('1')
    expect(macro(out, 'AttrRemainingUnexplained')).toBe('1')
  })

  it('splits the remaining attribution losses by the outcome the accounting gives them (dynamic, unplaced, lost)', () => {
    const rawClasses = { realworld: ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SHARED', 'ATTRIBUTION_SHARED', 'ATTRIBUTION_SERVICE'] }
    const before = run1('before', rawClasses, null)
    const after = run1('after', { realworld: ['ACCOUNTED_DYNAMIC', 'ACCOUNTED_UNPLACED', 'ACCOUNTED_UNPLACED', 'ATTRIBUTION_SERVICE'] }, rawClasses,
      { extra: { realworld: { 'scoped; target dynamic': 1, 'scoped; target target-missing': 2 } } })
    const out = compared(before, after)
    expect(macro(out, 'AttrRemaining')).toBe('4')
    expect(macro(out, 'AttrRemainingDynamic')).toBe('1')
    expect(macro(out, 'AttrRemainingUnplaced')).toBe('2')
    expect(macro(out, 'AttrRemainingLost')).toBe('1')
  })

  it('counts the attribution-class constructs whose target is not literal, and where a target-first order flips the ranking (review 4 Nov, circularity-01)', () => {
    const before = run1('before', RAW_CLASSES, null)
    const after = run1('after', AFTER_CLASSES, RAW_CLASSES)
    const rich = (slug, targets) => {
      const f = path.join(before, 'raw', `${slug}.L.json`)
      const rows = JSON.parse(fs.readFileSync(f, 'utf8')).rows.map((r, i) => ({ ...r, ...targets[i] }))
      fs.writeFileSync(f, JSON.stringify({ rows }))
    }
    rich('realworld', [{ kind: 'routerLink', target: '/a' }, { kind: 'navigate', target: 'this.next' }])
    rich('bitwarden', [{}, {}, {}, { kind: 'navigate', target: 'this.next' }])
    const out = compared(before, after)
    expect(macro(out, 'AttrNonLiteral')).toBe('2')
    expect(macro(out, 'AttrOrderFlips')).toBe('1')
    expect(macro(out, 'AttrOrderFlipWhere')).toBe('bitwarden')
    // Review 5 Nov, H1: the corpus share is mostly mifos's; say how many applications recover under half, and the share without mifos.
    expect(macro(out, 'AttrUnderHalfApps')).toBe('1')
    expect(macro(out, 'AttrRecoveredShareNoMifos')).toBe('66.7\\,\\%')
  })

  it('counts an unread must edge as neither passed nor failed', () => {
    const out = compared(run1('before', RAW_CLASSES, null), run1('after', AFTER_CLASSES, RAW_CLASSES, { unread: 1 }))
    expect(out).toMatch(/realworld & [^\n]* & 1\/1 & 0\/1 \\\\/)
  })

  describe('the remaining service constructs, by the class the ledger gives them (post hoc item 1)', () => {
    it('writes the service rows of TabRemaining as outside components, split into dynamic target, unplaced origin and no edge', () => {
      const { before, after } = scenario()
      const out = compared(before, after)
      expect(out).not.toContain('not in this version')
      expect(out).not.toMatch(/In a service or guard/)
      expect(out).toContain('Outside components, target known only at run time & 0 & 0 \\\\')
      expect(out).toContain('Outside components, origin not placed & 1 & 1 \\\\')
      expect(out).toContain('Outside components, no edge & 0 & 0 \\\\')
    })

    it('refuses a diagnosis whose per-class count of the remaining constructs differs from the ledgers', () => {
      const { before, after } = scenario()
      const f = path.join(after, 'raw', 'realworld.diag.json')
      const d = JSON.parse(fs.readFileSync(f, 'utf8'))
      d._byClass.dynamic += 1
      fs.writeFileSync(f, JSON.stringify(d))
      const refused = refusal('compare.mjs', [before, after, '--tex', path.join(before, 'out.tex')])
      expect(refused?.output).toMatch(/realworld: TabRemaining does not reconcile with the ledgers on dynamic: the diagnosis counts 2, the ledgers 1/)
    })

    it('refuses a service row the ledgers do not support, though the total of the table still closes', () => {
      const { before, after } = scenario()
      const f = path.join(after, 'raw', 'realworld.diag.json')
      const d = JSON.parse(fs.readFileSync(f, 'utf8'))
      // The unplaced service construct is moved to the no-edge row: same total, different construct class.
      delete d['outside components; origin unplaced']
      d['outside components; no edge'] = 1
      fs.writeFileSync(f, JSON.stringify(d))
      const refused = refusal('compare.mjs', [before, after, '--tex', path.join(before, 'out.tex')])
      expect(refused?.output).toMatch(/realworld: TabRemaining does not reconcile with the ledgers on outside components; origin unplaced: the diagnosis counts 0, the ledgers 1/)
    })

    it('refuses a diagnosis written before it recorded the class of each construct', () => {
      const { before, after } = scenario()
      const f = path.join(after, 'raw', 'realworld.diag.json')
      const d = JSON.parse(fs.readFileSync(f, 'utf8'))
      delete d._byClass
      fs.writeFileSync(f, JSON.stringify(d))
      const refused = refusal('compare.mjs', [before, after, '--tex', path.join(before, 'out.tex')])
      expect(refused?.output).toMatch(/realworld\.diag\.json records no class per construct/)
    })
  })

  describe('post hoc macros of the recovery (items 6 to 8)', () => {
    it('splits the constructs recovered into shared-component and service ones, with each rate and each source share', () => {
      const out = compared(...Object.values(scenario()))
      expect(macro(out, 'PostHocAttrSharedLost')).toBe('2')
      expect(macro(out, 'PostHocAttrSharedRecovered')).toBe('1')
      expect(macro(out, 'PostHocAttrSharedRecoveredRate')).toBe('50.0\\,\\%')
      expect(macro(out, 'AttrServiceRecoveredShare')).toBe('66.7\\,\\%')
      expect(macro(out, 'PostHocAttrRecoveredFromSharedShare')).toBe('33.3\\,\\%')
      expect(macro(out, 'PostHocAttrRecoveredFromServiceShare')).toBe('66.7\\,\\%')
    })

    it('states the unrecovered constructs before and after as shares of the constructs in scope, for the attribution classes and for all', () => {
      const out = compared(...Object.values(scenario()))
      expect(macro(out, 'PostHocInScope')).toBe('7')
      expect(macro(out, 'PostHocAttrUnrecoveredBefore')).toBe('5')
      expect(macro(out, 'PostHocAttrUnrecoveredBeforeShare')).toBe('71.4\\,\\%')
      expect(macro(out, 'PostHocAttrUnrecoveredAfter')).toBe('2')
      expect(macro(out, 'PostHocAttrUnrecoveredAfterShare')).toBe('28.6\\,\\%')
      // The one unplaced service construct has no screens either.
      expect(macro(out, 'PostHocAttrUnrecoveredNoScope')).toBe('1')
      expect(macro(out, 'PostHocAttrUnrecoveredNoScopeShare')).toBe('14.3\\,\\%')
      expect(macro(out, 'PostHocAllUnrecoveredBefore')).toBe('6')
      expect(macro(out, 'PostHocAllUnrecoveredBeforeShare')).toBe('85.7\\,\\%')
      expect(macro(out, 'PostHocAllUnrecoveredAfter')).toBe('2')
      expect(macro(out, 'PostHocAllUnrecoveredAfterShare')).toBe('28.6\\,\\%')
    })

    it('counts the recovered service constructs placed at the top and on at least 95 % of the screens, from the diagnosis', () => {
      const out = compared(...Object.values(scenario()))
      expect(macro(out, 'PostHocSvcRecovered')).toBe('2')
      expect(macro(out, 'PostHocSvcRecoveredAtTop')).toBe('1')
      expect(macro(out, 'PostHocSvcRecoveredOnNinetyFivePercent')).toBe('1')
    })

    it('counts, for each kind of holder, the service-class constructs lost and recovered, from the holder the ledger recorded', () => {
      const out = compared(...Object.values(scenario()))
      expect(macro(out, 'PostHocHolderGuardLost')).toBe('1')
      expect(macro(out, 'PostHocHolderGuardRecovered')).toBe('1')
      expect(macro(out, 'PostHocHolderDirectiveLost')).toBe('1')
      expect(macro(out, 'PostHocHolderDirectiveRecovered')).toBe('0')
      expect(macro(out, 'PostHocHolderServiceLost')).toBe('1')
      expect(macro(out, 'PostHocHolderServiceRecovered')).toBe('1')
      for (const k of ['BaseClass', 'Effect', 'Interceptor', 'ErrorHandler']) expect(macro(out, `PostHocHolder${k}Lost`)).toBe('0')
    })

    it('refuses a ledger whose service construct has no holder, rather than count it as a service', () => {
      const { before, after } = scenario()
      const f = path.join(before, 'raw', 'realworld.L.json')
      const rows = JSON.parse(fs.readFileSync(f, 'utf8')).rows
      delete rows[2].holder
      fs.writeFileSync(f, JSON.stringify({ rows }))
      const refused = refusal('compare.mjs', [before, after, '--tex', path.join(before, 'out.tex')])
      expect(refused?.output).toMatch(/realworld: 1 service-class construct\(s\) carry no holder/)
    })

    it('states the must constructs before and after, and the change in each application', () => {
      const out = compared(...Object.values(scenario()))
      expect(macro(out, 'PostHocMustConstructsBefore')).toBe('1')
      expect(macro(out, 'PostHocMustConstructsAfter')).toBe('2')
      expect(macro(out, 'PostHocMustConstructsDelta')).toBe('1')
      expect(macro(out, 'PostHocMustDeltaRealworld')).toBe('1')
    })

    it('writes the macros under a name the thesis can dagger, and says in a comment that they are post hoc', () => {
      const out = compared(...Object.values(scenario()))
      expect(out).toMatch(/^% Post hoc: .*$/m)
    })
  })
})

describe('expansion-check (prose panel 32)', () => {
  it('counts the applications on which the library materialises a larger set than the query', () => {
    // An edge out of a node that is no screen: the query walks screens only, the library every node.
    const d = dir('exp')
    const db = path.join(d, 'corpus', 'app', 'uigraph.db')
    writeGraph(db, {
      nodes: [{ id: 's', kind: 'screen', route: '/s' }, { id: 't', kind: 'screen', route: '/t' }, { id: 'u', kind: 'unplaced' }],
      edges: [
        { from: 's', to: 't', event: 'click', modality: 'must' },
        { from: 'u', to: 't', event: 'click', modality: 'may' },
      ],
    })
    const tex = run('expansion-check.mts', [db, '--tex'], { tsx: true })
    expect(macro(tex, 'ExpansionApps')).toBe('1')
    expect(macro(tex, 'ExpansionLibraryLarger')).toBe('1')
  })
})

describe('score-ground-truth: the shell sites of the reference', () => {
  it('counts the sites placed on every screen and the pairs they supply', () => {
    const d = dir('gt')
    const truth = path.join(d, 'truth.json')
    fs.writeFileSync(truth, JSON.stringify({
      app: 'demo', screens: ['/a', '/b', '/c'],
      sites: [{ site: 'x.ts:1', screens: 'ALL' }, { site: 'y.ts:2', screens: ['/a'] }],
    }))
    const db = path.join(d, 'full.db')
    writeGraph(db, { nodes: [{ id: 'a', kind: 'screen', route: '/a' }], edges: [] })
    const tex = path.join(d, 'out.tex')
    run('score-ground-truth.mjs', ['--truth', truth, '--db', `full=${db}`, '--tex', tex], { tsx: true })
    const out = fs.readFileSync(tex, 'utf8')
    expect(macro(out, 'GTPairs')).toBe('4')
    expect(macro(out, 'GTShellSites')).toBe('1')
    expect(macro(out, 'GTShellPairs')).toBe('3')
    // The graph places nothing, so recall over the one non-shell pair is zero.
    expect(macro(out, 'GTFullRecallNonShell')).toBe('0.0\\,\\%')
  })
})

describe('score-ground-truth --exact: every pair of the level lies in the reference', () => {
  /** A one-site reference on /a and /b, and a full-level graph that places the site on `screens` and, if `stray`, an unlisted site. */
  const setup = (name, screens, stray = false) => {
    const d = dir(name)
    const truth = path.join(d, 'truth.json')
    fs.writeFileSync(truth, JSON.stringify({ app: 'demo', root: '', screens: ['/a', '/b', '/c'], sites: [{ site: 'x.ts:1', screens: ['/a', '/b'] }] }))
    const db = path.join(d, 'full.db')
    const node = (r) => ({ id: r.slice(1), kind: 'screen', route: r })
    writeGraph(db, {
      nodes: ['/a', '/b', '/c'].map(node),
      edges: [
        ...screens.map((s) => ({ from: s.slice(1), to: 'c', witness: { source: 'static', file: 'x.ts', loc: { line: 1 } } })),
        ...(stray ? [{ from: 'a', to: 'c', witness: { source: 'static', file: 'y.ts', loc: { line: 9 } } }] : []),
      ],
    })
    return ['--truth', truth, '--db', `full=${db}`, '--exact', 'full']
  }
  it('passes when the level places every site only on its reference screens', () => {
    expect(refusal('score-ground-truth.mjs', setup('gtx-ok', ['/a', '/b']), { tsx: true })).toBeNull()
  })
  it('refuses a pair on a screen the reference does not give', () => {
    expect(refusal('score-ground-truth.mjs', setup('gtx-excess', ['/a', '/b', '/c']), { tsx: true })?.output).toMatch(/--exact full/)
  })
  it('refuses a site the reference does not list', () => {
    expect(refusal('score-ground-truth.mjs', setup('gtx-unlisted', ['/a', '/b'], true), { tsx: true })?.output).toMatch(/--exact full/)
  })
})

describe('score-ground-truth: a second application under its own root and macro prefix', () => {
  it('keys sites under the reference root and writes macros under the given prefix', () => {
    const d = dir('gt2')
    const truth = path.join(d, 'truth.json')
    fs.writeFileSync(truth, JSON.stringify({ app: 'second', root: '', screens: ['/a', '/b'], sites: [{ site: 'src/lib/x.html:1', screens: ['/a'] }],
      undetermined: [{ site: 'src/lib/z.ts:3', why: 'no finite caller set' }] }))
    const db = path.join(d, 'full.db')
    writeGraph(db, {
      nodes: [{ id: 'a', kind: 'screen', route: '/a' }, { id: 'b', kind: 'screen', route: '/b' }],
      edges: [
        { from: 'a', to: 'b', witness: { source: 'static', file: 'src/lib/x.html', loc: { line: 1 } } },
        { from: 'b', to: 'a', witness: { source: 'static', file: '../outside/y.html', loc: { line: 2 } } },
        { from: 'b', to: 'b', witness: { source: 'static', file: 'src/lib/z.ts', loc: { line: 3 } } },
      ],
    })
    const tex = path.join(d, 'out.tex')
    run('score-ground-truth.mjs', ['--truth', truth, '--db', `full=${db}`, '--prefix', 'GTSec', '--tex', tex], { tsx: true })
    const out = fs.readFileSync(tex, 'utf8')
    expect(out).toContain('\\newcommand{\\TabGTSec}')
    expect(macro(out, 'GTSecApp')).toBe('second')
    expect(macro(out, 'GTSecFullRecall')).toBe('100.0\\,\\%')
    expect(macro(out, 'GTSecFullPrecision')).toBe('100.0\\,\\%')
    // A site outside the application directory is not the reference's miss.
    expect(macro(out, 'GTSecFullUnlisted')).toBe('0')
    // A site the reference leaves undetermined is neither scored nor counted as its miss.
    expect(macro(out, 'GTSecUndetermined')).toBe('1')
  })
})

describe('score-ground-truth: the all-screens row, computed from the reference alone (post hoc item 5)', () => {
  it('scores the assignment that puts every reference site on every screen: recall 1, precision the reference share', () => {
    const d = dir('gt3')
    const truth = path.join(d, 'truth.json')
    fs.writeFileSync(truth, JSON.stringify({
      app: 'demo', screens: ['/a', '/b', '/c'],
      sites: [{ site: 'x.ts:1', screens: 'ALL' }, { site: 'y.ts:2', screens: ['/a'] }],
    }))
    const db = path.join(d, 'full.db')
    writeGraph(db, { nodes: [{ id: 'a', kind: 'screen', route: '/a' }], edges: [] })
    const tex = path.join(d, 'out.tex')
    const json = path.join(d, 'out.json')
    run('score-ground-truth.mjs', ['--truth', truth, '--db', `full=${db}`, '--tex', tex, '--json', json], { tsx: true })
    const out = fs.readFileSync(tex, 'utf8')
    // 4 reference pairs of the 6 that two sites on three screens make.
    expect(macro(out, 'GTTrivialPrecision')).toBe('66.7\\,\\%')
    expect(macro(out, 'GTTrivialRecall')).toBe('100.0\\,\\%')
    expect(macro(out, 'GTTrivialExcess')).toBe('2')
    expect(macro(out, 'GTTrivialMissing')).toBe('0')
    // It is a reference point, not a level the analysis ran at, so it is never the best.
    expect(macro(out, 'GTBestPrecision')).toBe('full')
    expect(out).toContain('all screens & 4 & 0 & 2 & 66.7\\,\\% & 100.0\\,\\% \\\\')
    expect(JSON.parse(fs.readFileSync(json, 'utf8')).levels.map((l) => l.level)).toEqual(['full', 'trivial'])
  })
})

describe('to-plots (prose panel 38 and 39)', () => {
  const ledger = (tally) => ({ constructs: Object.values(tally).reduce((a, b) => a + b, 0), tally })
  const app = (slug, tally) => ({ slug, totalConstructs: ledger(tally).constructs, conversion: 0, loss: ledger(tally), testC: { coverage: 1 } })
  const write = (name, results) => {
    const f = path.join(dir('plots'), name)
    fs.writeFileSync(f, JSON.stringify({ provenance: { extractor: { sha: 'abc' }, harnessVersion: 'x', label: name }, results }))
    return f
  }

  it('draws a conversion from the counts, so 2 of 1344 is 0.1 and not 0.2', () => {
    const mifos = app('mifos', { CONVERTED_MUST: 2, ATTRIBUTION_SHARED: 1342 })
    // The ratio results.json stores is rounded to four places already; 0.0015 doubles to 0.2 if rounded again.
    mifos.conversion = 0.0015
    const tex = run('to-plots.mjs', [write('b.json', [mifos]), write('a.json', [mifos])])
    expect(tex).toContain('(mifos,0.1)')
    expect(tex).not.toContain('(mifos,0.2)')
    // Supervisor, 4 Nov: the axis is the must conversion, not a generic conversion.
    expect(tex).toContain('ylabel={must conversion (\\%)}')
  })

  it('draws every outcome, so the bars of the loss plot reach 100 per cent', () => {
    const gf = app('ghostfolio', { CONVERTED_MUST: 55, ATTRIBUTION_SHARED: 72, ACCOUNTED_DYNAMIC: 50, EXCLUDED_NAMED_OUTLET: 7, QUERY_ONLY: 14 })
    const tex = run('to-plots.mjs', [write('b.json', [gf]), write('a.json', [gf])])
    const bar = (label) => Number(new RegExp(`\\\\addplot\\[[^\\]]*\\] coordinates \\{\\(([0-9.]+),ghostfolio\\)\\};\\n\\\\addlegendentry\\{${label}\\}`).exec(tex)?.[1])
    const total = ['Converted', 'Attribution', 'Node defects', 'Other losses', 'Dynamic or unplaced', 'Excluded'].map(bar)
    expect(total.every(Number.isFinite)).toBe(true)
    expect(Math.round(total.reduce((a, b) => a + b, 0))).toBe(100)
    expect(bar('Dynamic or unplaced')).toBe(Number((100 * 50 / 198).toFixed(1)))
  })

  it('emits the outcome of every in-scope construct as plain numbers, partitioned and equal to the recovered share', () => {
    const b = app('ghostfolio', { CONVERTED_MUST: 40, CONVERTED_MAY: 3, ATTRIBUTION_SHARED: 60, ATTRIBUTION_SERVICE: 9, NODE_MISS: 7, OTHER: 1, ACCOUNTED_DYNAMIC: 50, ACCOUNTED_UNPLACED: 28, QUERY_ONLY: 14 })
    const a = app('ghostfolio', { CONVERTED_MUST: 99, CONVERTED_MAY: 3, ATTRIBUTION_SHARED: 10, NODE_MISS: 8, ACCOUNTED_DYNAMIC: 50, ACCOUNTED_UNPLACED: 28, QUERY_ONLY: 14 })
    const tex = run('to-plots.mjs', [write('b.json', [b]), write('a.json', [a])])
    const num = (name) => Number(new RegExp(`\\\\newcommand\\{\\\\${name}\\}\\{([0-9.]+)\\}`).exec(tex)?.[1])
    const SEGS = ['Recovered', 'Attribution', 'NodeOther', 'Dynamic', 'Unplaced']
    for (const [which, recovered] of [['Base', 43], ['Attr', 102]]) {
      expect(num(`PlotOutcome${which}NGhostfolio`)).toBe(198)
      const parts = SEGS.map((s) => num(`PlotOutcome${which}${s}Ghostfolio`))
      expect(parts.every(Number.isFinite)).toBe(true)
      expect(Math.round(parts.reduce((x, y) => x + y, 0) * 10)).toBe(1000)
      expect(parts[0]).toBe(Number((100 * recovered / 198).toFixed(1)))
    }
    expect(num('PlotOutcomeBaseAttributionGhostfolio')).toBeCloseTo(100 * 69 / 198, 0)
    expect(num('PlotOutcomeBaseNAll')).toBe(198)
    expect(tex).toMatch(/% \\PlotLoss draws the baseline run/)
  })

  it('refuses a ledger holding an outcome no series draws', () => {
    const odd = app('ghostfolio', { CONVERTED_MUST: 1, SOMETHING_NEW: 2 })
    const refused = refusal('to-plots.mjs', [write('b.json', [odd]), write('a.json', [odd])])
    expect(refused?.output).toMatch(/ghostfolio.*SOMETHING_NEW/)
  })
})

describe('to-latex (prose panel 38): the conversion table rounds the counts once, as the figure does', () => {
  const SLUGS = ['realworld', 'alfresco', 'ghostfolio', 'k8sdash', 'bitwarden', 'mifos']

  /** A results.json of the six applications, each with `must` of `all` constructs converted and a stale stored ratio. */
  function results(must, all, outOfScope = {}) {
    const d = dir('tables')
    fs.mkdirSync(path.join(d, 'raw'))
    const rows = SLUGS.map((slug) => {
      fs.writeFileSync(path.join(d, 'raw', `${slug}.C.json`), JSON.stringify({ comparison: { declaredScreens: 1, graphNodes: 1, matched: 1, coverage: 1, extraNodes: [] }, blindSpots: [] }))
      const off = Object.values(outOfScope).reduce((a, n) => a + n, 0)
      const tally = { CONVERTED_MUST: must, LAZY_BOUNDARY: all - must - off, ...outOfScope }
      return { slug, totalConstructs: all, conversion: +(must / all).toFixed(4), graph: { nodes: 1, must: 1, may: 1 }, loss: { constructs: all, tally } }
    })
    const file = path.join(d, 'results.json')
    fs.writeFileSync(file, JSON.stringify({ provenance: { extractor: { sha: '0123456789abcdef' }, harnessVersion: 'x', startedAt: '2026-01-01T00:00:00Z' }, results: rows }))
    return file
  }

  it('prints 3.8 for 1 of 26, where rounding the stored 0.0385 again printed 3.9', () => {
    const out = run('to-latex.mjs', [results(1, 26)])
    expect(out).toContain('realworld & 26 & 26 & 1 & 1 & 1 & 3.8\\% \\\\')
    expect(out).not.toContain('3.9')
    // Supervisor, 4 Nov: "Conversion" alone is misleading; the column is the must conversion.
    expect(out).toContain('& Must conversion \\\\')
  })

  it('divides by the in-scope constructs, leaving query-only navigations and both exclusions out (review of 2026-11-02, package 1)', () => {
    // 3 of 40 is 7.5; with one query-only construct out of scope it is 3 of 39, 7.7.
    expect(run('to-latex.mjs', [results(3, 40, { QUERY_ONLY: 1 })])).toContain('realworld & 40 & 39 & 1 & 1 & 1 & 7.7\\% \\\\')
    expect(conversion({ loss: { constructs: 10, tally: { CONVERTED_MUST: 1, QUERY_ONLY: 2, EXCLUDED_NAMED_OUTLET: 2, EXCLUDED_NO_COMMANDS: 1 } } }).toFixed(1)).toBe('20.0')
    expect(conversion({ loss: { constructs: 2, tally: { QUERY_ONLY: 2 } } })).toBeNull()
  })
})

describe('mutation sweep: the mutants are data that must apply to the adapter as it stands', () => {
  const SRC = path.join(ROOT, 'packages', 'adapter-angular', 'src')

  it('applies every mutant exactly once, so a rule that moved is found here and not by a run that tests nothing', () => {
    const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8')
    const stale = unappliedIds(MUTANTS, read)
    // The ids first: they are what has to be brought up to the adapter in sweep-mutants.mjs.
    expect(stale, `mutant id(s) ${stale.join(', ')} no longer apply to packages/adapter-angular/src; bring their find strings up to the adapter`).toEqual([])
    expect(mutationProblems(MUTANTS, read)).toEqual([])
  })

  it('refuses a find string that is gone, occurs twice or changes nothing, and an id used twice', () => {
    const files = { 'a.ts': 'x = 1\nx = 1\ny = 2\n' }
    const problems = mutationProblems([
      { id: 'a', rule: 'gone', file: 'a.ts', find: 'z = 3', replace: 'z = 4' },
      { id: 'b', rule: 'twice', file: 'a.ts', find: 'x = 1', replace: 'x = 2' },
      { id: 'c', rule: 'same', file: 'a.ts', find: 'y = 2', replace: 'y = 2' },
      { id: 'c', rule: 'again', file: 'a.ts', find: 'y = 2', replace: 'y = 3' },
    ], (f) => files[f])
    expect(problems).toHaveLength(4)
    expect(problems.join('\n')).toMatch(/gone.*occurs 0 times/)
    expect(problems.join('\n')).toMatch(/twice.*occurs 2 times/)
  })

  it('keeps the mutants of the first sweep (72 less the three retired with the lexical template scan), the three that split a term, and gives each caller and each token its own', () => {
    const ids = MUTANTS.map((m) => m.id)
    // 31 to 33 are retired with the lexical template scan (see the header of sweep-mutants.mjs).
    for (let i = 1; i <= 72; i += 1) if (![31, 32, 33].includes(i)) expect(ids).toContain(String(i))
    expect(ids).toEqual(expect.arrayContaining(['59a', '59b', '59c']))
    expect(MUTANTS.filter((m) => m.rule.startsWith('capMay:'))).toHaveLength(8)
    expect(MUTANTS.filter((m) => m.rule.startsWith('logical assignment:'))).toHaveLength(3)
  })

  it('applies a replacement literally, whatever `$` it holds', () => {
    expect(applyMutant({ find: 'a', replace: '$&b' }, 'a')).toBe('$&b')
    expect(applyMutant({ find: ['a', 'c'], replace: ['1', '2'] }, 'a c')).toBe('1 2')
  })

  it('checks the list from the command line without running a suite', () => {
    // A refusal prints the ids that no longer apply on its first line.
    const refused = refusal('mutation-sweep.mjs', ['--dry-run'])
    expect(refused?.output.split('\n')[0], 'mutation-sweep.mjs --dry-run refused the list').toBeUndefined()
    expect(run('mutation-sweep.mjs', ['--dry-run'])).toMatch(/each applies exactly once/)
  })

  it('names the ids of the mutants that cannot be applied, and only those', () => {
    const files = { 'a.ts': 'x = 1\nx = 1\ny = 2\n' }
    const list = [
      { id: 'ok', rule: 'once', file: 'a.ts', find: 'y = 2', replace: 'y = 3' },
      { id: 'gone', rule: 'gone', file: 'a.ts', find: 'z = 3', replace: 'z = 4' },
      { id: '59b', rule: 'twice', file: 'a.ts', find: 'x = 1', replace: 'x = 2' },
      { id: 'same', rule: 'same', file: 'a.ts', find: 'y = 2', replace: 'y = 2' },
    ]
    expect(unappliedIds(list, (f) => files[f])).toEqual(['gone', '59b', 'same'])
  })

  it('refuses a flag that needs a value and has none, instead of reading it as absent and running the whole sweep', () => {
    // `--only` last on the line used to leave the list unrestricted and the output at the recorded sweep.
    expect(refusal('mutation-sweep.mjs', ['--dry-run', '--only'])?.output).toMatch(/--only needs a value/)
    expect(refusal('mutation-sweep.mjs', ['--dry-run', '--only', '--out', 'x.json'])?.output).toMatch(/--only needs a value/)
    expect(refusal('mutation-sweep.mjs', ['--dry-run', '--out'])?.output).toMatch(/--out needs a value/)
    expect(refusal('mutation-sweep.mjs', ['--dry-run', '--hints'])?.output).toMatch(/--hints needs a value/)
    expect(refusal('mutation-sweep.mjs', ['--dry-run', '--hints', '--out', 'x.json'])?.output).toMatch(/--hints needs a value/)
    expect(refusal('mutation-sweep.mjs', ['--dry-run', '--only', '9999'])?.output).toMatch(/no mutant with the id 9999/)
  })

  describe('a run is read for what the suite said', () => {
    it('counts a run with no Tests line as not killed, and a failed or short run as killed', () => {
      // A timeout or a crash prints no summary: no test failed, so nothing killed the mutant.
      expect(judge('timed out', '380')).toMatchObject({ survived: true, killedBy: null })
      expect(judge('\n RUN v4\n Error: spawn pnpm ENOENT\n', '380').result).toMatch(/no Tests line/)
      expect(judge(' Tests  380 passed (380)\n', '380')).toMatchObject({ survived: true })
      expect(judge(' FAIL  src/a.test.ts > a\n Tests  1 failed | 379 passed (380)\n', '380')).toMatchObject({ survived: false, killedBy: 'src/a.test.ts > a' })
      expect(judge(' Tests  379 passed (379)\n', '380')).toMatchObject({ survived: false })
    })
  })

  describe('a kill from the one hinted file (Opus red-team, 23 Nov)', () => {
    const failed = { survived: false, result: 'Tests  1 failed | 9 passed (10)' }
    it('takes a failed assertion as a kill', () => {
      expect(fastKill(failed, ' FAIL  src/a.test.ts > a\n AssertionError: expected 1 to be 2\n Tests  1 failed | 9 passed (10)\n')).toBe(true)
    })
    it('does not take a test that timed out, or an unhandled error, as a kill', () => {
      expect(fastKill(failed, ' FAIL  src/a.test.ts > a\n Error: Test timed out in 60000ms.\n Tests  1 failed | 9 passed (10)\n')).toBe(false)
      expect(fastKill(failed, ' Tests  1 failed | 9 passed (10)\n Errors  1 error\n')).toBe(false)
    })
    it('does not take a run with no failure as a kill', () => {
      expect(fastKill({ survived: true, result: 'Tests  10 passed (10)' }, ' Tests  10 passed (10)\n')).toBe(false)
    })
  })

  describe('how many mutants try their hinted file at once', () => {
    it('leaves the 6 GB reserve and gives each run about 1.2 GB, at most one per core but one', () => {
      expect(fastShardsFor(18, 14)).toBe(10)
      expect(fastShardsFor(40, 14)).toBe(13)
      expect(fastShardsFor(6.5, 14)).toBe(1)
    })
  })

  describe('the tree a record names', () => {
    it('is the tree of the commit the sweep started at, not of the HEAD it ends at', () => {
      const rec = sweepRecord({ commit: 'abd9831', baseline: 'x', partial: false, mutants: [] })
      expect(rec.srcTree).toBe(adapterSrcTree('abd9831'))
      expect(rec.srcTree).not.toBe(adapterSrcTree('HEAD'))
    })
  })

  describe('the test file a mutant is tried against first', () => {
    const tests = { 'src/a-1.test.ts': ['suite > one', 'suite > two'], 'src/a-2.test.ts': ['suite > three', 'dup > same'], 'src/b.test.ts': ['dup > same'] }

    it('finds the file by the test name, whatever file the earlier sweep named', () => {
      expect(hintFile('src/a.test.ts > suite > one', tests)).toBe('src/a-1.test.ts')
      expect(hintFile('src/a.test.ts > suite > three', tests)).toBe('src/a-2.test.ts')
      expect(hintFile('src/a-1.test.ts > suite > one', tests)).toBe('src/a-1.test.ts')
    })

    it('gives no file for a name two files hold, a name no file holds, or no name', () => {
      expect(hintFile('src/a.test.ts > dup > same', tests)).toBeUndefined()
      expect(hintFile('src/a.test.ts > suite > gone', tests)).toBeUndefined()
      expect(hintFile(null, tests)).toBeUndefined()
      expect(hintFile('src/a.test.ts', tests)).toBeUndefined()
    })

    it('reads the names of a vitest report by file, relative to the package', () => {
      const report = { testResults: [{ name: '/p/src/a.test.ts', assertionResults: [{ ancestorTitles: ['d', 'e'], title: 't' }, { ancestorTitles: [], title: 'top' }] }] }
      expect(testNamesByFile(report, '/p')).toEqual({ 'src/a.test.ts': ['d > e > t', 'top'] })
    })
  })

  describe('the file a sweep writes', () => {
    it('records the tree of the sources it ran on, and marks a partial run', () => {
      const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: HERE, encoding: 'utf8' }).trim()
      const full = sweepRecord({ commit: head, baseline: 'Tests  380 passed (380)', partial: false, mutants: [{ id: '1', survived: false }, { id: '2', survived: true }] })
      expect(full).toMatchObject({ commit: head, srcTree: adapterSrcTree('HEAD') })
      expect(full.srcTree).toMatch(/^[0-9a-f]{40}$/)
      expect(full.partial).toBeUndefined()
      expect(full.note).toMatch(/1 of 2 survived or did not run/)
      expect(sweepRecord({ commit: 'abc1234', baseline: 'b', partial: true, mutants: [] }).partial).toBe(true)
    })
  })

  describe('sweep-to-latex reads what the sweep writes', () => {
    const killed = (id) => ({ id, rule: 'r', file: 'f', result: 'Tests  1 failed | 379 passed (380)', survived: false, killedBy: 't' })
    /** A sweep of the whole current list, every mutant killed, recorded on HEAD's sources unless `extra` says otherwise. */
    const sweep = (extra) => {
      const f = path.join(dir('sweep'), 'sweep.json')
      const file = { commit: 'abc1234', srcTree: adapterSrcTree('HEAD'), baseline: 'Tests  380 passed (380)', mutants: MUTANTS.map((m) => killed(m.id)), ...extra }
      for (const k of Object.keys(file)) if (file[k] === undefined) delete file[k]
      fs.writeFileSync(f, JSON.stringify(file))
      return f
    }
    const sweepOf = (edit) => sweep({ mutants: MUTANTS.map((m, i) => edit(killed(m.id), i)) })

    it('states the counts and the commit when every mutant was killed', () => {
      const out = run('sweep-to-latex.mjs', ['--in', sweep()])
      expect(out).toMatch(new RegExp(`SweepMutants\\}\\{${MUTANTS.length}\\}.*SweepAdded\\}\\{0\\}.*SweepCommit\\}\\{abc1234\\}`))
    })

    it('prints a commit cited before the history rewrite as its commit on main', () => {
      expect(run('sweep-to-latex.mjs', ['--in', sweep({ commit: 'a9d29df' })])).toMatch(/SweepCommit\}\{9617ef8\}/)
    })

    it('refuses a mutant that survived, one with no recorded outcome, and a partial run', () => {
      expect(refusal('sweep-to-latex.mjs', ['--in', sweepOf((m, i) => (i === 1 ? { ...m, survived: true } : m))])?.output).toMatch(/rules no test covers: 2/)
      expect(refusal('sweep-to-latex.mjs', ['--in', sweepOf((m, i) => (i === 1 ? { ...m, survived: null } : m))])?.output).toMatch(/rules no test covers: 2/)
      expect(refusal('sweep-to-latex.mjs', ['--in', sweep({ partial: true })])?.output).toMatch(/partial run/)
    })

    it('refuses a sweep recorded on other sources than HEAD holds, since it says nothing about the rules that are there', () => {
      const refused = refusal('sweep-to-latex.mjs', ['--in', sweep({ srcTree: '0123456789abcdef0123456789abcdef01234567' })])
      expect(refused?.output).toMatch(/recorded on packages\/adapter-angular\/src 0123456789abcdef.* HEAD holds [0-9a-f]{40}.*run mutation-sweep\.mjs again/)
    })

    it('places a sweep that records no tree by its commit: accepts one made at HEAD, refuses one at a commit it cannot find', () => {
      const head = execFileSync('/usr/bin/git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
      expect(run('sweep-to-latex.mjs', ['--in', sweep({ commit: head, srcTree: undefined })])).toMatch(/SweepCommit/)
      expect(refusal('sweep-to-latex.mjs', ['--in', sweep({ commit: '0000000', srcTree: undefined })])?.output).toMatch(/commit 0000000 is not one this repository holds, so it cannot be placed/)
    })

    it('refuses a sweep of another mutant list than the one sweep-mutants.mjs holds', () => {
      expect(refusal('sweep-to-latex.mjs', ['--in', sweep({ mutants: MUTANTS.slice(1).map((m) => killed(m.id)) })])?.output).toMatch(/not swept 1; swept but no longer listed none/)
      expect(refusal('sweep-to-latex.mjs', ['--in', sweep({ mutants: [...MUTANTS.map((m) => killed(m.id)), killed('retired')] })])?.output).toMatch(/not swept none; swept but no longer listed retired/)
    })
  })
})

describe('report-counts (prose panel 38, and the round-two soundness table)', () => {
  it('takes a percentage from the counts and prints it as the figure does', () => {
    // 54,766 of the n/d with d up to 1500 differ between rounding the ratio twice and rounding the counts once.
    expect(pct1(1, 26)).toBe('3.8')
    expect(pct1(14, 17)).toBe('82.4')
    expect(conversion({ loss: { constructs: 26, tally: { CONVERTED_MUST: 1 } } }).toFixed(1)).toBe('3.8')
    expect(conversion({ loss: null })).toBeNull()
  })

  it('leaves out of the judged sites those the check reached no verdict on, so the clean share counts neither as a failure', () => {
    // 10 sites: 4 clean, 3 over-approximated, 2 unread targets, 1 mismatch. The unread were counted as judged and not clean.
    const b = { sites: 10, clean: 4, tally: { OVER_APPROX: 3, TARGET_UNREAD: 2, TARGET_MISMATCH: 1 } }
    expect(judgedSites(b)).toBe(5)
    expect(judgedSites({ sites: 10, tally: {} })).toBe(10)
  })
})

describe('report-counts mismatchClass (review m6): why a cited target differs from the edge target', () => {
  const route = (fullPath, path, redirectTo) => ({ fullPath, path, redirectTo, hasMatcher: false, underMatcher: false, outlet: null })
  const routes = [
    route('/register', 'register', 'signup'),
    route('/clients/:clientId', '', 'general'),
    route('/clients/:clientId/general', 'general', null),
    route('/a', 'a', '/b'),
    route('/b', 'b', 'c'),
    route('/**', '**', 'home'),
  ]
  const cls = (target, edge) => mismatchClass(`construct at the witness targets ${target}, edge claims ${edge}`, routes)
  it('names a catch-all edge target first', () => expect(cls('/x', '*')).toBe('catchAll'))
  it('names a target that is not rooted, or climbs above the root, relative', () => {
    expect(cls('../user', '/')).toBe('relative')
    expect(cls('loan-approval', '/inbox/loan-approval')).toBe('relative')
    expect(cls('/../centers', '/centers')).toBe('relative')
  })
  it('names a redirect when the edge target is where the cited address redirects, through a chain, a relative one or an empty-path child', () => {
    expect(cls('/register', '/signup')).toBe('redirect')
    expect(cls('/clients/:clientId', '/clients/:clientId/general')).toBe('redirect')
    expect(cls('/a', '/c')).toBe('redirect')
    expect(cls('/missing', '/home')).toBe('redirect')
  })
  it('names anything else other', () => expect(cls('/login', '/register')).toBe('other'))
})

describe('round2-to-latex (review of harness 2): the Judged and Clean of judged columns of the soundness table', () => {
  const SLUGS = ['realworld', 'alfresco', 'ghostfolio', 'k8sdash', 'bitwarden', 'mifos']
  /** The round-two inputs of the archived run, extracted once; each test replaces the witness results. */
  let archived
  function archive() {
    if (!archived) {
      archived = dir('final16')
      execFileSync('tar', ['-xzf', path.join(HERE, 'results-round2', 'final16.tgz'), '-C', archived, 'final16/round2'])
    }
    return path.join(archived, 'final16', 'round2')
  }
  /** The generator's output over the archived run with `witness(slug)` as every application's witness-check result. */
  function generate(witness) {
    const d = dir('round2')
    fs.cpSync(archive(), d, { recursive: true })
    for (const slug of SLUGS) fs.writeFileSync(path.join(d, `${slug}.fin.B.json`), JSON.stringify(witness(slug)))
    return run('round2-to-latex.mjs', [d])
  }
  // 20 sites: 8 clean, 5 over-approximated, 3 unread and 4 mismatched (each with a finding), so 12 were judged.
  const witness = () => ({ edges: 10, sites: 20, sitesCited: 20, clean: 8, mustEdges: 4, mustClean: 4, mustUnread: 1, destinationsChecked: true, tally: { OVER_APPROX: 5, TARGET_UNREAD: 3, TARGET_MISMATCH: 4 }, findings: Array.from({ length: 4 }, (_, i) => ({ verdict: 'TARGET_MISMATCH', detail: `targets /a${i}, edge claims /b${i}` })) })

  it('prints the judged count without the unread sites, and the clean share over it', () => {
    const out = generate(witness)
    // Counting the unread as judged gave 15 and 53.3 %; leaving out only the over-approximated is the pre-fix formula.
    // The must cell counts read and passed edges: one of the four is unread.
    expect(out).toMatch(/realworld & 10 & 20 & 12 & 66\.7\\,\\% & 3\/4 &/)
    expect(out).toMatch(/\nAll & 60 & 120 & 72 & 66\.7\\,\\% & 18\/24 &/)
    expect(macro(out, 'RoundTwoJudged')).toBe('72')
    expect(macro(out, 'RoundTwoJudgedClean')).toBe('66.7\\,\\%')
    expect(macro(out, 'RoundTwoUnreadSites')).toBe('18')
  })

  it('still counts every site cited, unread ones included', () => {
    expect(macro(generate(witness), 'RoundTwoSites')).toBe('120')
  })

  it('takes the baseline accounted share over the baseline in-scope sites, not every construct (review of e8ac256)', () => {
    const d = archive()
    let inScope = 0, lost = 0
    for (const slug of SLUGS) {
      const l0 = JSON.parse(fs.readFileSync(path.join(d, `${slug}.ctrl.L.json`), 'utf8'))
      inScope += l0.inScope; lost += l0.lost
    }
    expect(macro(generate(witness), 'RoundTwoBefore')).toBe(`${(100 * (inScope - lost) / inScope).toFixed(1)}\\,\\%`)
  })

  it('prints the count of in-scope constructs converted to must beside their share, so it can be held against the census', () => {
    const d = archive()
    let conv = 0
    for (const slug of SLUGS) conv += JSON.parse(fs.readFileSync(path.join(d, `${slug}.fin.L.json`), 'utf8')).tally.CONVERTED_MUST || 0
    expect(macro(generate(witness), 'RoundTwoMustConvCount')).toBe(String(conv))
  })
})

describe('round2-to-latex: causes of the unplaced and dynamic constructs (D.3, D.4)', () => {
  const SLUGS = ['realworld', 'alfresco', 'ghostfolio', 'k8sdash', 'bitwarden', 'mifos']
  const CAUSES_FILE = (n) => path.join(HERE, n)
  const witness = () => ({ edges: 10, sites: 20, sitesCited: 20, clean: 8, mustEdges: 4, mustClean: 4, mustUnread: 1, destinationsChecked: true, tally: { OVER_APPROX: 5, TARGET_UNREAD: 3, TARGET_MISMATCH: 4 }, findings: Array.from({ length: 4 }, (_, i) => ({ verdict: 'TARGET_MISMATCH', detail: `targets /a${i}, edge claims /b${i}` })) })
  let archived
  /** A copy of the archived round-two inputs with a stand-in witness result, extracted once and copied per test. */
  function inputs() {
    if (!archived) {
      archived = dir('final16c')
      execFileSync('tar', ['-xzf', path.join(HERE, 'results-round2', 'final16.tgz'), '-C', archived, 'final16/round2'])
    }
    const d = dir('round2c')
    fs.cpSync(path.join(archived, 'final16', 'round2'), d, { recursive: true })
    for (const slug of SLUGS) fs.writeFileSync(path.join(d, `${slug}.fin.B.json`), JSON.stringify(witness()))
    return d
  }
  /** round2-to-latex.mjs over the inputs, with the cause files given by flag when `files` names them. */
  const gen = (d, files = {}) => run('round2-to-latex.mjs', [d, ...Object.entries(files).flatMap(([k, v]) => [`--${k}`, v])])
  const readJson = (n) => JSON.parse(fs.readFileSync(CAUSES_FILE(n), 'utf8'))
  const writeTmp = (obj) => { const f = path.join(dir('causes'), 'c.json'); fs.writeFileSync(f, JSON.stringify(obj)); return f }
  const UNPLACED = ['ConditionalTable', 'OutsideTs', 'TwoDeclarations', 'NamedOutlet', 'MatcherOrBuilt', 'Programmatic']
  const DYNAMIC = ['BoundFirstCommand', 'MethodBuilder', 'MethodArray', 'Runtime']

  it('counts the unplaced constructs by cause, and the counts sum to the 85 the ledgers hold', () => {
    const out = gen(inputs())
    const n = UNPLACED.map((c) => Number(macro(out, `UnplacedCause${c}`)))
    // The review counts 35 and 15 by hand; mifos's copilot panel, created with createComponent in the shell, is programmatic and not one of its users route tables.
    expect(n).toEqual([34, 11, 7, 7, 10, 16])
    expect(n.reduce((a, b) => a + b, 0)).toBe(85)
  })

  it('refuses an unplaced construct whose owner file has no cause', () => {
    const causes = readJson('unplaced-causes.json')
    delete causes['src/app/billing/organizations/change-plan-dialog.component.ts']
    const refused = refusal('round2-to-latex.mjs', [inputs(), '--unplaced-causes', writeTmp(causes)])
    expect(refused?.output).toMatch(/no cause for the unplaced owner src\/app\/billing\/organizations\/change-plan-dialog\.component\.ts/)
  })

  it('refuses a cause outside the six, and a cause for an owner with no unplaced construct', () => {
    const causes = readJson('unplaced-causes.json')
    const first = Object.keys(causes).find((k) => !k.startsWith('_'))
    expect(refusal('round2-to-latex.mjs', [inputs(), '--unplaced-causes', writeTmp({ ...causes, [first]: { cause: 'other' } })])?.output).toMatch(/unknown cause "other"/)
    expect(refusal('round2-to-latex.mjs', [inputs(), '--unplaced-causes', writeTmp({ ...causes, 'src/nowhere.ts': { cause: 'outsideTs' } })])?.output).toMatch(/src\/nowhere\.ts has a cause but no unplaced construct/)
  })

  it('counts the dynamic constructs by cause, and the counts sum to the 179 the ledgers hold; no corpus row has the method-array form', () => {
    const out = gen(inputs())
    const n = DYNAMIC.map((c) => Number(macro(out, `DynamicCause${c}`)))
    expect(n).toEqual([83, 45, 0, 51])
    expect(n.reduce((a, b) => a + b, 0)).toBe(179)
  })

  it('moves a dynamic construct named by file and line to the cause given for it, and refuses a line that is not dynamic', () => {
    const causes = readJson('dynamic-causes.json')
    const at = 'src/app/auth/guards/deep-link/deep-link.guard.ts:39'
    const out = gen(inputs(), { 'dynamic-causes': writeTmp({ ...causes, rows: { [at]: { cause: 'methodArray' } } }) })
    expect(macro(out, 'DynamicCauseMethodArray')).toBe('1')
    expect(macro(out, 'DynamicCauseRuntime')).toBe('50')
    const refused = refusal('round2-to-latex.mjs', [inputs(), '--dynamic-causes', writeTmp({ ...causes, rows: { 'src/nowhere.ts:1': { cause: 'runtime' } } })])
    expect(refused?.output).toMatch(/src\/nowhere\.ts:1 has a cause but is not a dynamic construct/)
    expect(refusal('round2-to-latex.mjs', [inputs(), '--dynamic-causes', writeTmp({ ...causes, rules: [{ cause: 'oops', targetPattern: '.' }] })])?.output).toMatch(/unknown cause "oops"/)
  })
})

describe('rq4-to-latex.mjs sample overlap (review 4 Nov, numbers-01)', () => {
  it('counts the final mutants that were in the earlier sample (583a72c), and the earlier misses the final sample lacks', () => {
    const f = (n) => path.join(HERE, 'results-rq4', n)
    const apps = ['realworld', 'alfresco', 'bitwarden']
    const out = run('rq4-to-latex.mjs', [...apps.map((a) => f(`rq4-${a}-attributed.json`)), ...apps.map((a) => f(`rq4base-${a}.json`)), ...apps.map((a) => f(`rq4earlier-${a}.json`))])
    expect(macro(out, 'MutSampled')).toBe('73')
    expect(macro(out, 'MutEarlierSampled')).toBe('70')
    expect(macro(out, 'MutOverlap')).toBe('46')
    expect(macro(out, 'MutOverlapBitwarden')).toBe('8')
    expect(macro(out, 'MutEarlierFailures')).toBe('9')
    expect(macro(out, 'MutEarlierFailuresAbsent')).toBe('6')
  })
})

describe('node-audit.mjs scalar macros (review 4 Nov, numbers-07)', () => {
  it('emits the cells, totals and first-round node counts the appendix prose states', () => {
    const out = run('node-audit.mjs', [path.join(HERE, 'results-before'), '--tex'])
    expect(macro(out, 'NodeAuditUnmatchedAll')).toBe('197')
    expect(macro(out, 'NodeAuditGraphNodesAll')).toBe('338')
    expect(macro(out, 'NodeAuditBlindKdash')).toBe('37')
    expect(macro(out, 'NodeAuditUnmatchedKdash')).toBe('38')
    expect(macro(out, 'NodeAuditNoRouteMifos')).toBe('117')
    expect(macro(out, 'NodeAuditOutsideSAll')).toBe('11')
    expect(macro(out, 'NodeAuditDeclaredMifos')).toBe('610')
    expect(macro(out, 'NodeAuditMatchedMifos')).toBe('58')
    expect(macro(out, 'NodeAuditBlindSpotsMifos')).toBe('1')
  })
})

describe('score-ground-truth --json: every site with a missing pair, for the ceiling', () => {
  it('lists each missed site with its missing pairs and whether the reference places it on every screen', () => {
    const d = dir('gtjson')
    const truth = path.join(d, 'truth.json')
    fs.writeFileSync(truth, JSON.stringify({
      app: 'demo', screens: ['/a', '/b', '/c'],
      sites: [{ site: 'x.ts:1', screens: 'ALL' }, { site: 'y.ts:2', screens: ['/a'] }],
    }))
    const db = path.join(d, 'full.db')
    writeGraph(db, { nodes: [{ id: 'a', kind: 'screen', route: '/a' }], edges: [] })
    const json = path.join(d, 'out.json')
    run('score-ground-truth.mjs', ['--truth', truth, '--db', `full=${db}`, '--json', json], { tsx: true })
    const out = JSON.parse(fs.readFileSync(json, 'utf8'))
    expect(out.app).toBe('demo')
    expect(out.levels[0].level).toBe('full')
    expect(out.levels[0].correct).toBe(0)
    expect(out.levels[0].missedSites).toEqual([
      { site: 'src/app/x.ts:1', missing: 3, shell: true },
      { site: 'src/app/y.ts:2', missing: 1, shell: false },
    ])
  })
})

describe('ceiling: the remaining misses inside and outside the static boundary', () => {
  /** A structural-reference score, an end-to-end result directory with one hit and one miss, and a class file. */
  function fixture(classes) {
    const d = dir('ceil')
    const gt = path.join(d, 'gt.json')
    fs.writeFileSync(gt, JSON.stringify({ app: 'demo', levels: [{ level: 'full', correct: 6, missing: 4,
      missedSites: [{ site: 's1', missing: 3, shell: true }, { site: 's2', missing: 1, shell: false }] }] }))
    const e2e = dir('ceil-e2e')
    const screen = (id, route) => ({ id, route, kind: 'screen', componentPath: `src/${id}.ts` })
    fs.writeFileSync(path.join(e2e, 'graph.json.gz'), zlib.gzipSync(JSON.stringify({ nodes: [screen('a', '/a'), screen('b', '/b'), screen('c', '/c')], edges: [{ from: 'a', to: 'b' }] })))
    fs.writeFileSync(path.join(e2e, 'soundiness.json.gz'), zlib.gzipSync('[]'))
    const log = [{ fromPattern: '/a', url: '/b', urlAfterRedirects: '/b', pattern: '/b' }, { fromPattern: '/a', url: '/c', urlAfterRedirects: '/c', pattern: '/c' }]
      .map((e) => JSON.stringify({ type: 'NavigationEnd', trigger: 'imperative', ...e })).join('\n')
    fs.writeFileSync(path.join(e2e, 'navlog-run1.jsonl'), log)
    fs.writeFileSync(path.join(e2e, 'navlog-run2.jsonl'), log)
    const cls = path.join(d, 'classes.json')
    fs.writeFileSync(cls, JSON.stringify({ misses: classes }))
    return { args: ['--classes', cls, '--gt', `demo=${gt}`, '--e2e', `shop=${e2e}`], d }
  }
  const ALL = [
    { source: 'gt:demo', id: 's1', boundary: 'inside', gap: 'Shell from a library', example: 'lib/shell.ts', fix: 'read node_modules' },
    { source: 'gt:demo', id: 's2', boundary: 'outside', gap: 'Target from the backend', example: 'x.ts', fix: 'none' },
    { source: 'e2e:shop', id: '/a -> /c', boundary: 'inside', gap: 'Shell from a library', example: 'lib/shell.ts', fix: 'read node_modules' },
  ]

  it('counts each source\'s misses by side and the recall a complete static reader would reach', () => {
    const { args, d } = fixture(ALL)
    const tex = path.join(d, 'out.tex')
    run('ceiling.mjs', [...args, '--tex', tex])
    const out = fs.readFileSync(tex, 'utf8')
    expect(macro(out, 'CeilGtDemoMissing')).toBe('4')
    expect(macro(out, 'CeilGtDemoInside')).toBe('3')
    expect(macro(out, 'CeilGtDemoOutside')).toBe('1')
    expect(macro(out, 'CeilGtDemoNow')).toBe('60.0\\,\\%')
    expect(macro(out, 'CeilGtDemoCeiling')).toBe('90.0\\,\\%')
    expect(macro(out, 'CeilEtoEShopMissing')).toBe('1')
    expect(macro(out, 'CeilEtoEShopNow')).toBe('50.0\\,\\%')
    expect(macro(out, 'CeilEtoEShopCeiling')).toBe('100.0\\,\\%')
    expect(macro(out, 'CeilMissing')).toBe('5')
    expect(macro(out, 'CeilInside')).toBe('4')
    expect(macro(out, 'CeilInsideShare')).toBe('80.0\\,\\%')
    expect(out).toContain('\\newcommand{\\TabCeilGaps}')
    expect(out).toContain('Shell from a library')
  })

  it('names the extractor commit on its second line, as the other generators do', () => {
    const { args, d } = fixture(ALL)
    const tex = path.join(d, 'out.tex')
    run('ceiling.mjs', [...args, '--tex', tex])
    expect(fs.readFileSync(tex, 'utf8').split('\n')[1]).toMatch(/^% Extractor [0-9a-f]{7,}, packages\/ /)
  })

  it('counts a pair held on the screen a redirect lands on apart, and never toward the ceiling', () => {
    const held = [ALL[0], ALL[1], { ...ALL[2], boundary: 'held', gap: 'Held on the landed screen' }]
    const { args, d } = fixture(held)
    const tex = path.join(d, 'out.tex')
    run('ceiling.mjs', [...args, '--tex', tex])
    const out = fs.readFileSync(tex, 'utf8')
    expect(macro(out, 'CeilEtoEShopHeld')).toBe('1')
    expect(macro(out, 'CeilEtoEShopInside')).toBe('0')
    expect(macro(out, 'CeilEtoEShopCeiling')).toBe('50.0\\,\\%')
    expect(macro(out, 'CeilHeld')).toBe('1')
    expect(macro(out, 'CeilInside')).toBe('3')
    expect(macro(out, 'CeilInsideShare')).toBe('60.0\\,\\%')
  })

  it('refuses a miss no class names, and a class that names no miss', () => {
    expect(refusal('ceiling.mjs', fixture(ALL.slice(1)).args).output).toMatch(/unclassified/)
    expect(refusal('ceiling.mjs', fixture([...ALL, { source: 'gt:demo', id: 's9', boundary: 'inside', gap: 'g', example: 'e', fix: 'f' }]).args).output).toMatch(/names no miss/)
  })
})

describe('witness-check: a relative link resolves against the route of the component that holds it', () => {
  it('compares a parent template\'s link fired on a child screen against the parent\'s route', () => {
    const app = dir('app')
    put(app, {
      'src/p.component.html': `<a routerLink="requests">tab</a>`,
      'src/p.component.ts': `@Component({ templateUrl: './p.component.html' })\nexport class P {}\n`,
    })
    const witness = { file: 'src/p.component.html', loc: { line: 1 }, ruleId: 'ng.router-link', modality: 'must', source: 'static' }
    const db = path.join(app, 'uigraph.db')
    writeGraph(db, {
      nodes: [
        { id: 'p', kind: 'screen', route: '/p', componentPath: 'src/p.component.ts' },
        { id: 'c', kind: 'screen', route: '/p/inbox', componentPath: 'src/c.component.ts' },
        { id: 'r', kind: 'screen', route: '/p/requests', componentPath: 'src/r.component.ts' },
      ],
      edges: [{ from: 'c', to: 'r', event: 'click', modality: 'must', source: 'static', witness }],
    })
    const out = path.join(app, 'out.json')
    run('witness-check.mjs', [app, db, '--json', out])
    const r = JSON.parse(fs.readFileSync(out, 'utf8'))
    expect(r.mustBad).toEqual([])
    expect(r.mustClean).toBe(1)
  })
})

describe('witness-check: a link to an address the independent parser records as a redirect lands where it redirects', () => {
  /** A must edge /a -> /home witnessed by `<a routerLink="/">`, and a route file whose `/` redirects to `redirectTo`. */
  const check = (name, redirectTo) => {
    const app = dir(name)
    put(app, { 'src/a.component.html': `<a routerLink="/">home</a>`, 'src/a.component.ts': `@Component({ templateUrl: './a.component.html' })\nexport class A {}\n` })
    const witness = { file: 'src/a.component.html', loc: { line: 1 }, ruleId: 'ng.router-link', modality: 'must', source: 'static' }
    const db = path.join(app, 'uigraph.db')
    writeGraph(db, {
      nodes: [{ id: 'a', kind: 'screen', route: '/a', componentPath: 'src/a.component.ts' }, { id: 'h', kind: 'screen', route: '/home', componentPath: 'src/h.component.ts' }],
      edges: [{ from: 'a', to: 'h', event: 'click', modality: 'must', source: 'static', witness }],
    })
    const routes = path.join(app, 'C.json')
    fs.writeFileSync(routes, JSON.stringify({ routes: [{ path: '/', kind: 'REDIRECT', redirectTo }, { path: '/a', kind: 'SCREEN' }, { path: '/home', kind: 'SCREEN' }], blindSpots: [] }))
    const out = path.join(app, 'out.json')
    run('witness-check.mjs', [app, db, '--routes', routes, '--json', out])
    return JSON.parse(fs.readFileSync(out, 'utf8'))
  }
  it('passes the edge to the redirect\'s landing', () => {
    const r = check('wr-ok', 'home')
    expect(r.mustBad).toEqual([])
    expect(r.mustClean).toBe(1)
  })
  it('control: a redirect elsewhere still fails the edge', () => {
    expect(check('wr-bad', 'other').mustBad.length).toBe(1)
  })
})

describe('ram-workers: test workers sized by free RAM', () => {
  it('fits the workers into free RAM above the reserve, within the cores', () => {
    expect(workersFor({ freeGB: 18, cores: 14 })).toBe(13)
    expect(workersFor({ freeGB: 8, cores: 14 })).toBe(2)
    expect(workersFor({ freeGB: 4, cores: 14 })).toBe(1)
  })
  it('lets an explicit setting win, and ignores a malformed one', () => {
    expect(workersFor({ freeGB: 18, cores: 14, env: '3' })).toBe(3)
    expect(workersFor({ freeGB: 8, cores: 14, env: 'many' })).toBe(2)
  })
})

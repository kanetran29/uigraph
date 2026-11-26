#!/usr/bin/env node
// The mutation sweep over the demotion rules, as a script that can be run again.
//
// Each mutant in sweep-mutants.mjs deletes one rule, or one term of a rule, from a scratch copy
// of packages/adapter-angular, and the adapter's whole vitest suite is run against it. A mutant
// is killed when the suite fails and survives when it passes; the thesis claims that no rule can
// be deleted unseen, so sweep-to-latex.mjs refuses a result in which one survives.
//
// The copy is made with rsync into a temporary directory, with the repository's node_modules,
// tsconfig.base.json and packages/core linked beside it, so the repository is never edited and a
// crash cannot leave a mutated file in it. Every mutant is checked to apply exactly once before
// anything runs, and the copy is compared with the repository when the sweep is over.
//
// Usage: node mutation-sweep.mjs [--out <file>] [--only <id,id,...>] [--shards <n>] [--hints <record|none>] [--dry-run]
//   --out      where the result is written; results-must/mutation-sweep.json by default, which a
//              partial run (--only) will not overwrite, so it needs --out
//   --only     run these mutants only; the result is marked partial and sweep-to-latex refuses it
//   --shards   run n mutants at once, each in its own copy, sharing the test workers (1 by default).
//              One test file runs its tests in order, so the suite's wall clock is that of its
//              slowest file (about 100 s on 21 Nov 2026) and more workers per mutant stop helping;
//              mutants in parallel use the idle cores. The record is the same as with one shard.
//   --hints    a sweep record whose `killedBy` test names say which test file to try first: a mutant is
//              run against that one file (one worker, stops at the first failure) and is killed if the
//              file fails; otherwise (it passes, times out, or there is no hint) the whole suite is run
//              and judged as without hints, so a survivor is only ever recorded from a full run.
//              The record at --out, read before it is overwritten, by default; `none` for no hints.
//              A test is found again by its name, so a record from before a test file was split works.
//              Without --shards, the single-file runs use one shard per free worker (at most cores - 1)
//              and the full runs that remain follow, one shard with all the workers.
//   --dry-run  check that every mutant applies once, run nothing, write nothing
// Test workers are sized by free RAM before each mutant (ram-workers.mjs); SWEEP_WORKERS=<n> fixes them.
// A flag that needs a value and is given none is refused: `--only` read as absent ran the whole
// sweep and overwrote the recorded one.
// The sweep describes a commit, so it refuses to run with uncommitted changes under packages/, and
// it records the tree of packages/adapter-angular/src it ran on (srcTree), which sweep-to-latex.mjs
// compares with HEAD's so that a sweep of other rules is not published.
// A full sweep runs the suite once per mutant; on 21 Nov 2026 one run took 70-100 s, the time of its
// slowest test file, which is why --shards exists.
import { freeGB, workersNow } from './ram-workers.mjs'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MUTANTS, applyMutant, fastKill, fastShardsFor, hintFile, judge, mutationProblems, sweepRecord, testNamesByFile, unappliedIds } from './sweep-mutants.mjs'

const REPO = path.resolve(import.meta.dirname, '..', '..')
const PKG = 'packages/adapter-angular'
const SRC = path.join(REPO, PKG, 'src')
const DEFAULT_OUT = path.join(import.meta.dirname, 'results-must', 'mutation-sweep.json')

const argv = process.argv.slice(2)
/**
 * The value following `name` on the command line; undefined if the flag is not given, and an
 * error if it is given with no value after it, which would otherwise read as the flag being absent.
 */
const flag = (name) => {
  const i = argv.indexOf(name)
  if (i === -1) return undefined
  const value = argv[i + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`)
  return value
}
const only = flag('--only')?.split(',')
const out = flag('--out') ?? (only ? undefined : DEFAULT_OUT)
const dryRun = argv.includes('--dry-run')
const shardsFlag = flag('--shards')
const shards = Number(shardsFlag ?? 1)
if (!Number.isInteger(shards) || shards < 1) throw new Error('--shards needs a positive integer')
const hintsFlag = flag('--hints')

/** Runs git in the repository and returns what it printed. */
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' })

/**
 * Runs the adapter's suite in `cwd` and resolves to everything it printed, or 'timed out' after
 * ten minutes. `parallel` is the number of runs going at once; its workers are this run's share of
 * what the free RAM allows now, so the sweep slows down rather than exhausting memory. `extra` are
 * more vitest arguments: a test file to run alone, which also fixes the workers at one, or reporters.
 */
function suite(cwd, parallel, extra = [], oneFile = false) {
  const workers = oneFile ? 1 : Math.max(1, Math.floor(workersNow() / parallel))
  return new Promise((resolve) => {
    // A test that times out under load would read as a kill and could hide a survivor, so the per-test
    // limit is far above any test's time (about 1 s); a mutant is killed by a failed assertion only.
    // A mutant is killed by its first failed assertion, so the suite stops there (--bail=1); a survivor still runs every test.
    // Its own process group, so that a timeout kills vitest and its workers, not only pnpm.
    const child = spawn('pnpm', ['-s', 'exec', 'vitest', 'run', `--maxWorkers=${workers}`, '--bail=1', '--testTimeout=60000', '--hookTimeout=60000', ...extra], { cwd, detached: true })
    let out = '', timedOut = false
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const timer = setTimeout(() => { timedOut = true; process.kill(-child.pid, 'SIGKILL') }, 600000)
    child.on('close', () => { clearTimeout(timer); resolve(timedOut ? 'timed out' : `workers=${workers}\n${out}`) })
  })
}

const unknown = (only ?? []).filter((id) => !MUTANTS.some((m) => m.id === id))
if (unknown.length) throw new Error(`no mutant with the id ${unknown.join(', ')}`)
const chosen = only ? MUTANTS.filter((m) => only.includes(m.id)) : MUTANTS
if (!out && !dryRun) throw new Error('a partial run does not overwrite the recorded sweep: give --out')

// The whole list is checked, not only the chosen mutants, so that a stale find string is found
// by the first run after the adapter changed and not by the one that reaches it.
const problems = mutationProblems(MUTANTS, (f) => fs.readFileSync(path.join(SRC, f), 'utf8'))
if (problems.length) {
  const stale = unappliedIds(MUTANTS, (f) => fs.readFileSync(path.join(SRC, f), 'utf8'))
  console.error(`${stale.length} mutant(s) no longer apply to the adapter, ids: ${stale.join(', ')}\n  ${problems.join('\n  ')}`)
  process.exit(2)
}
console.log(`${MUTANTS.length} mutants, each applies exactly once; ${chosen.length} to run`)
if (dryRun) process.exit(0)

// What the copies are made of: the adapter, the example app its golden tests read, and the base tsconfig.
const INPUTS = ['packages', 'examples/sample-angular-app', 'tsconfig.base.json']
if (git('status', '--porcelain', '-uall', '--', ...INPUTS).trim()) {
  console.error('packages/ (or the example app or tsconfig.base.json) has uncommitted changes; commit before the sweep, which records the commit it ran at')
  process.exit(2)
}
const commit = git('rev-parse', '--short', 'HEAD').trim()
const head = git('rev-parse', 'HEAD').trim()
// Each mutated file as it was when the sweep started; a copy is restored from this, never from the live repository.
const ORIGINAL = new Map([...new Set(chosen.map((m) => m.file))].map((f) => [f, fs.readFileSync(path.join(SRC, f), 'utf8')]))

/**
 * macOS's thermal pressure level: 0 nominal, 1 moderate, 2 heavy, 3 trapping, 4 sleeping; 0 where
 * notifyutil is absent.
 */
function thermalLevel() {
  try {
    return Number(/(\d+)\s*$/.exec(execFileSync('notifyutil', ['-g', 'com.apple.system.thermalpressurelevel'], { encoding: 'utf8' }))?.[1] ?? 0)
  } catch { return 0 }
}

/**
 * Resolves once the machine can take one more mutant: thermal pressure below heavy and RAM free
 * above the 6 GB reserve plus one worker. A running suite is never paused, since a paused test
 * would time out and read as a kill; a shard only waits before it starts its next mutant.
 */
async function roomToRun() {
  for (let waited = false; ; waited = true) {
    const heat = thermalLevel(), free = freeGB()
    if (heat < 2 && free > 6.7) return
    if (!waited) console.log(`  waiting: thermal level ${heat}, ${free.toFixed(1)} GB free`)
    await new Promise((r) => setTimeout(r, 15000))
  }
}

/**
 * Makes one copy of the adapter under `root`, laid out as the repository lays it out, from `base`
 * (the repository, or the first copy, so that every copy holds the same tree), and returns its path.
 */
function makeCopy(root, base = REPO) {
  const copy = path.join(root, PKG)
  fs.mkdirSync(path.dirname(copy), { recursive: true })
  execFileSync('rsync', ['-a', '--exclude', '.vite', '--exclude', 'dist', `${path.join(base, PKG)}/`, `${copy}/`])
  // The golden tests read examples/sample-angular-app, three levels above src/.
  fs.mkdirSync(path.join(root, 'examples'))
  execFileSync('rsync', ['-a', '--exclude', 'node_modules', `${path.join(base, 'examples', 'sample-angular-app')}/`, `${path.join(root, 'examples', 'sample-angular-app')}/`])
  // The package's node_modules are links to ../../../node_modules and ../../../core, relative to the copy.
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'))
  fs.symlinkSync(path.join(REPO, 'tsconfig.base.json'), path.join(root, 'tsconfig.base.json'))
  fs.symlinkSync(path.join(REPO, 'packages', 'core'), path.join(root, 'packages', 'core'))
  return copy
}

/**
 * The `killedBy` names of the earlier sweep that `--hints` (or, by default, the record at --out)
 * points to, by mutant id; empty for `--hints none` or when there is no record yet.
 */
function readHints() {
  const file = hintsFlag ?? out
  if (!file || file === 'none' || (!hintsFlag && !fs.existsSync(file))) return new Map()
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  return new Map(record.mutants.filter((m) => m.killedBy).map((m) => [m.id, m.killedBy]))
}
const hints = readHints()

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-sweep-'))
try {
  const fastShards = shardsFlag ? shards : fastShardsFor(freeGB(), os.cpus().length)
  const fullShards = shards
  const first = makeCopy(path.join(scratch, 'shard-0'))
  const copies = [first, ...Array.from({ length: Math.min(Math.max(fastShards, fullShards), chosen.length) - 1 }, (_, i) => makeCopy(path.join(scratch, `shard-${i + 1}`), path.join(scratch, 'shard-0')))]
  const copy = copies[0]

  const reportFile = path.join(scratch, 'baseline.json')
  const base = judge(await suite(copy, 1, ['--reporter=default', '--reporter=json', `--outputFile=${reportFile}`]), '')
  const baselineTests = /\((\d+)\)\s*$/.exec(base.result)?.[1]
  if (!/passed/.test(base.result) || /failed/.test(base.result) || !baselineTests) {
    throw new Error(`the unmutated suite does not pass in the copy: ${base.result}`)
  }
  console.log(`baseline: ${base.result}`)
  const testsByFile = hints.size ? testNamesByFile(JSON.parse(fs.readFileSync(reportFile, 'utf8')), fs.realpathSync(copy)) : {}

  const mutants = new Array(chosen.length)
  /**
   * Runs the mutant at list position `i` in `copy`: applies it, calls `run(copy)` for the suite's
   * output, restores the file, and returns the output.
   */
  const withMutant = async (copy, i, run) => {
    const m = chosen[i]
    const file = path.join(copy, 'src', m.file)
    const original = ORIGINAL.get(m.file)
    const mutated = applyMutant(m, original)
    if (mutated === original) throw new Error(`${m.id}: the edit does not change ${m.file}`)
    try {
      fs.writeFileSync(file, mutated)
      return await run(copy)
    } finally {
      fs.writeFileSync(file, original)
    }
  }
  /** Records the verdict of the mutant at position `i` and prints it. */
  const record = (i, verdict) => {
    const m = chosen[i]
    const what = [m.find].flat().map((f, k) => `${JSON.stringify(f.trim())} -> ${JSON.stringify([m.replace].flat()[k].trim())}`).join(' ;; ')
    mutants[i] = { id: m.id, rule: m.rule, file: `${PKG}/src/${m.file}`, what, ...verdict }
    console.log(`${m.id.padStart(4)} ${verdict.survived ? 'SURVIVED' : 'killed  '} ${m.rule}  ${verdict.result}`)
  }
  /** Runs `work(copy, i)` over `queue` (list positions), `n` at a time, each in its own copy. */
  const drain = async (queue, n, work) => {
    let next = 0
    const shard = async (copy) => {
      while (next < queue.length) {
        await roomToRun()
        if (next >= queue.length) break
        await work(copy, queue[next++])
      }
    }
    await Promise.all(copies.slice(0, n).map(shard))
  }

  // A mutant with a hint is first run against the one test file that killed it before; only a failure there is a verdict.
  const slow = []
  const fast = []
  chosen.forEach((m, i) => (hintFile(hints.get(m.id), testsByFile) ? fast : slow).push(i))
  console.log(`${fast.length} mutants to try against one test file, ${slow.length} against the whole suite`)
  await drain(fast, fastShards, async (copy, i) => {
    const file = hintFile(hints.get(chosen[i].id), testsByFile)
    const output = await withMutant(copy, i, (c) => suite(c, 1, [file], true))
    const verdict = judge(output, baselineTests)
    if (fastKill(verdict, output)) record(i, verdict)
    else {
      console.log(`${chosen[i].id.padStart(4)} not killed by ${file} (${verdict.result}); runs the whole suite`)
      slow.push(i)
    }
  })
  slow.sort((x, y) => x - y)
  await drain(slow, fullShards, async (copy, i) => record(i, judge(await withMutant(copy, i, (c) => suite(c, fullShards)), baselineTests)))

  const touched = [...new Set(chosen.map((m) => m.file))]
  for (const c of copies) for (const f of touched) {
    if (fs.readFileSync(path.join(c, 'src', f), 'utf8') !== ORIGINAL.get(f)) throw new Error(`${f} was left mutated in a copy`)
  }
  if (git('status', '--porcelain', '-uall', '--', ...INPUTS).trim()) throw new Error('packages/ changed while the sweep ran')
  if (git('rev-parse', 'HEAD').trim() !== head) throw new Error(`HEAD moved from ${commit} while the sweep ran`)

  const survivors = mutants.filter((m) => m.survived)
  if (out) {
    fs.writeFileSync(out, JSON.stringify(sweepRecord({ commit, baseline: base.result, partial: Boolean(only), mutants }), null, 1) + '\n')
    console.log(`wrote ${out}`)
  }
  if (survivors.length) {
    console.error(`survived: ${survivors.map((m) => `${m.id} (${m.rule})`).join(', ')}`)
    process.exitCode = 1
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}

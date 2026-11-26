/**
 * Checks the reader-tier rule and the per-kind tally of score-must.mjs on a small fixture.
 * Run: node --test score-must.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readerTier, compare } from './score-must.mjs'

const SCORER = new URL('score-must.mjs', import.meta.url).pathname
const SHEET = JSON.parse(readFileSync(new URL('must-sheet.json', import.meta.url), 'utf8'))

/** Runs score-must.mjs with the given extra arguments and returns the macros and the comparison it writes. */
function score(args) {
  const dir = mkdtempSync(join(tmpdir(), 'score-must-'))
  execFileSync('node', [SCORER, '--tex', join(dir, 'out.tex'), '--out', join(dir, 'out.json'), ...args(dir)])
  return { tex: readFileSync(join(dir, 'out.tex'), 'utf8'), json: JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')) }
}

test('reader tier: both yes is must, any no is may, otherwise undecided', () => {
  assert.equal(readerTier({ target: 'yes', always: 'yes' }), 'must')
  assert.equal(readerTier({ target: 'yes', always: 'no' }), 'may')
  assert.equal(readerTier({ target: 'unsure', always: 'yes' }), 'undecided')
  assert.equal(readerTier(undefined), 'unanswered')
})

test('must items and decoys are tallied apart', () => {
  const items = [
    { id: 'a', app: 'x', file: 'f.html', line: 1 },
    { id: 'b', app: 'x', file: 'f.html', line: 2 },
    { id: 'c', app: 'x', file: 'g.html', line: 3 },
  ]
  const verdicts = { a: { target: 'yes', always: 'yes' }, b: { target: 'yes', always: 'no' }, c: { target: 'yes', always: 'yes' } }
  const r = compare(items, verdicts, new Set(['x:f.html:1', 'x:f.html:2']))
  assert.deepEqual(r.must, { items: 2, agree: 1, disagree: 1, undecided: 0, unanswered: 0 })
  assert.deepEqual(r.decoy, { items: 1, agree: 0, disagree: 1, undecided: 0, unanswered: 0 })
})

test('without --verdicts and --prefix it scores the author\'s answers into Author macros', () => {
  const { tex } = score(() => [])
  assert.match(tex, /from must-verdicts\.json/)
  assert.match(tex, /\\newcommand\{\\AuthorMustItems\}\{39\}/)
})

test('--verdicts scores another reader\'s file and --prefix names their macros', () => {
  const verdicts = Object.fromEntries(SHEET.items.map((it) => [it.id, { target: 'no', always: 'yes', reason: 'r' }]))
  const { tex, json } = score((dir) => {
    writeFileSync(join(dir, 'must-verdicts-r2.json'), JSON.stringify({ verdicts }))
    return ['--verdicts', join(dir, 'must-verdicts-r2.json'), '--prefix', 'ReaderTwo']
  })
  assert.match(tex, /from must-verdicts-r2\.json/)
  assert.doesNotMatch(tex, /\\Author/)
  assert.match(tex, /\\newcommand\{\\ReaderTwoMustItems\}\{39\}/)
  assert.match(tex, /\\newcommand\{\\ReaderTwoMustMustDisagree\}\{25\}/)
  assert.match(tex, /\\newcommand\{\\ReaderTwoMustDecoyAgree\}\{14\}/)
  assert.equal(json.disagreements.length, 25)
})

test('a prefix that is not letters only is refused, since LaTeX macro names are letters', () => {
  assert.throws(() => score(() => ['--prefix', 'R2']), /--prefix must be letters only/)
})

test('--verdicts without --out is refused, so a reader\'s run never overwrites the author\'s comparison', () => {
  assert.throws(() => execFileSync('node', [SCORER, '--tex', join(mkdtempSync(join(tmpdir(), 'score-must-')), 'out.tex'), '--verdicts', 'must-verdicts.json'], { stdio: 'pipe' }), /--verdicts needs --out/)
})

test('a flag given without a value is refused instead of falling back to the author\'s file', () => {
  assert.throws(() => execFileSync('node', [SCORER, '--tex', join(mkdtempSync(join(tmpdir(), 'score-must-')), 'out.tex'), '--prefix', 'ReaderTwo', '--verdicts'], { stdio: 'pipe' }), /--verdicts needs a value/)
})

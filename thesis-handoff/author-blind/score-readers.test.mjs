/**
 * Checks the completeness rule and the pairwise tier agreement of score-readers.mjs on a small fixture.
 * Run: node --test score-readers.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { incomplete, agreement, allSame, homePaths, sharedTimes } from './score-readers.mjs'

const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]

const AT = '2026-11-20T10:00:00.123Z'

test('an item is incomplete without an entry, without either answer or without a reason', () => {
  const verdicts = {
    a: { target: 'yes', always: 'unsure', reason: 'guard in app.routes.ts', at: AT },
    b: { target: 'yes', always: null, reason: 'x', at: AT },
    c: { target: 'no', always: 'no', reason: '  ', at: AT },
  }
  assert.deepEqual(incomplete(items, verdicts), ['b', 'c', 'd'])
})

test('an item whose time is not in the form serve.mjs writes is incomplete', () => {
  const ok = { target: 'yes', always: 'yes', reason: 'r' }
  const verdicts = { a: { ...ok, at: AT }, b: { ...ok, at: '2026-11-12T08:17:23.123456Z' }, c: { ...ok }, d: { ...ok, at: AT } }
  assert.deepEqual(incomplete(items, verdicts), ['b', 'c'])
})

test('reasons that hold a path from the reader\'s own computer are found', () => {
  const verdicts = {
    a: { reason: 'src/app/app.routes.ts:12 guard' },
    b: { reason: 'see /Users/someone/Downloads/must-sheet-r2/sources/x.ts' },
    c: { reason: 'C:\\Users\\someone\\sources\\x.ts' },
    d: { reason: 'opened /home/someone/sources/x.ts' },
  }
  assert.deepEqual(homePaths(verdicts), ['b', 'c', 'd'])
})

test('two readers agree when both tiers are decided and equal; undecided on either side is apart', () => {
  const x = { a: { target: 'yes', always: 'yes' }, b: { target: 'no', always: 'yes' }, c: { target: 'unsure', always: 'yes' }, d: { target: 'yes', always: 'yes' } }
  const y = { a: { target: 'yes', always: 'yes' }, b: { target: 'yes', always: 'yes' }, c: { target: 'unsure', always: 'yes' }, d: { target: 'yes', always: 'no' } }
  assert.deepEqual(agreement(items, x, y), { same: 1, differ: 2, undecided: 1 })
})

test('all three agree only where every tier is decided and equal', () => {
  const x = { a: { target: 'yes', always: 'yes' }, b: { target: 'no', always: 'no' }, c: { target: 'unsure', always: 'yes' }, d: { target: 'yes', always: 'yes' } }
  const y = { ...x, d: { target: 'no', always: 'yes' } }
  assert.equal(allSame(items, x, y, x), 2)
})

test('answer times shared between two readers\' files are counted, since independent readers never share a millisecond', () => {
  const x = { a: { at: AT }, b: { at: '2026-11-20T10:01:00.000Z' } }
  assert.equal(sharedTimes(x, { a: { at: '2026-11-21T09:00:00.000Z' } }), 0)
  assert.equal(sharedTimes(x, { c: { at: AT } }), 1)
})

test('a scoring run without --out is refused, so nothing is written into the repository by default', () => {
  assert.throws(() => execFileSync('node', [new URL('score-readers.mjs', import.meta.url).pathname, '--tex', '/dev/null'], { stdio: 'pipe' }), /needs --out/)
})

test('--check checks the reader files that have arrived and passes while the other is still missing', () => {
  const out = execFileSync('node', [new URL('score-readers.mjs', import.meta.url).pathname, '--check'], { encoding: 'utf8', stdio: 'pipe' })
  assert.match(out, /^checked: /)
})

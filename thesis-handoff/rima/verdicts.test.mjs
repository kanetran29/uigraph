/**
 * Checks the must-tier count over the frozen graphs of Rima et al.'s subjects: edges, witness sites,
 * subjects with a must edge, the distinct pairs they support, and the read pairs a must edge supports. Run: node --test verdicts.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mustTier } from './verdicts.mjs'

const screen = (id, route) => ({ id, route, kind: 'screen' })
const edge = (from, to, modality, line) => ({ from, to, modality, witness: { file: 'a.html', loc: { line } } })

test('must edges, their distinct sites and subjects, and the read pairs a must edge supports', () => {
  const nodes = [screen('a', '/a'), screen('b', '/b'), screen('c', '/c')]
  const graphs = {
    one: { nodes, edges: [edge('a', 'b', 'must', 3), edge('a', 'b', 'must', 3), edge('b', 'c', 'may', 4), edge('a', 'c', 'must', 5)] },
    two: { nodes, edges: [edge('a', 'b', 'may', 1)] },
  }
  const final = [
    { slug: 'one', kind: 'extra', from: '/a', to: '/b', verdict: 'real' },
    { slug: 'one', kind: 'extra', from: '/b', to: '/c', verdict: 'real' },
    { slug: 'one', kind: 'extra', from: '/a', to: '/c', verdict: 'spurious' },
    { slug: 'two', kind: 'extra', from: '/a', to: '/b', verdict: 'real' },
  ]
  assert.deepEqual(mustTier(graphs, final), { edges: 3, sites: 2, subjects: 1, pairs: 2, read: 2, real: 1 })
})

test('bounds on the real share of the extra pairs sum a Wilson interval per sampled subject and take a subject read in full as exact (C.8)', async () => {
  const { realShareBounds } = await import('./verdicts.mjs')
  const { wilson } = await import('./head2head/score.mjs')
  const input = { full: { extrasTotal: 4, extras: [] }, capped: { extrasTotal: 100, extras: [] } }
  const x = (slug, verdict) => ({ slug, kind: 'extra', verdict })
  const final = [x('full', 'real'), x('full', 'real'), x('full', 'real'), x('full', 'spurious'), ...Array(5).fill(x('capped', 'real')), ...Array(4).fill(x('capped', 'spurious')), x('capped', 'unclear'), { slug: 'capped', kind: 'miss', verdict: 'a' }]
  const [lo, hi] = wilson(5, 10)
  const b = realShareBounds(input, final)
  assert.equal(b.population, 104)
  assert.ok(Math.abs(b.low - (3 + 100 * lo) / 104) < 1e-12)
  assert.ok(Math.abs(b.high - (3 + 100 * hi) / 104) < 1e-12)
  // A subject with more readings than pairs, or none read of a non-empty subject, has no defined bound.
  assert.throws(() => realShareBounds({ s: { extrasTotal: 1, extras: [] } }, [x('s', 'real'), x('s', 'real')]), /more readings/)
  assert.throws(() => realShareBounds({ s: { extrasTotal: 3, extras: [] } }, []), /no reading/)
})

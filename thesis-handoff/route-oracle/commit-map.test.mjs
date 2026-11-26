/**
 * Checks that onMain maps every commit the thesis cited before main's history was rewritten to its
 * content-identical commit on main, in short or longer form, and leaves other commits alone.
 * Run: node --test commit-map.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { onMain } from './commit-map.mjs'

test('cited pre-rewrite commits map to their main equivalents', () => {
  assert.equal(onMain('a9d29df'), '9617ef8')
  assert.equal(onMain('a9d29df4'), '9617ef8')
  assert.equal(onMain('eb9dab80'), '4b105ba')
  assert.equal(onMain('c8eec9b'), '9867418')
  assert.equal(onMain('7d109c7'), 'ec41955')
  assert.equal(onMain('f17a302'), '81dfb43')
})

test('commits already on main pass through unchanged', () => {
  assert.equal(onMain('1eaae6c'), '1eaae6c')
  assert.equal(onMain('abc1234'), 'abc1234')
})

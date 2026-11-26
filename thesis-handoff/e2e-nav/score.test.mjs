/**
 * Checks score.mjs against the redirect rule: a redirected navigation is
 * kept in its own bucket and compared on the target it asked for, not the one it landed on.
 * Run: node --test score.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { score } from './score.mjs'

/**
 * Writes a scorer input directory: a graph with screens /a, /b, /c/:id and /c/:id/general and
 * edges /a->/b and /a->/c/:id/general, an empty ledger, and the same log twice.
 */
function fixture(ends, edges, ledger = []) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-score-'))
  const screen = (id, route) => ({ id, route, kind: 'screen', componentPath: `src/${id}.ts` })
  const graph = {
    nodes: [screen('a', '/a'), screen('b', '/b'), screen('c', '/c/:id'), screen('cg', '/c/:id/general')],
    edges: edges ?? [{ from: 'a', to: 'b' }, { from: 'a', to: 'cg' }],
  }
  writeFileSync(join(dir, 'graph.json.gz'), gzipSync(JSON.stringify(graph)))
  writeFileSync(join(dir, 'soundiness.json.gz'), gzipSync(JSON.stringify(ledger)))
  const log = ends.map((e) => JSON.stringify({ type: 'NavigationEnd', trigger: 'imperative', ...e })).join('\n')
  writeFileSync(join(dir, 'navlog-run1.jsonl'), log)
  writeFileSync(join(dir, 'navlog-run2.jsonl'), log)
  return dir
}

test('a redirected navigation is compared on its pre-redirect target', () => {
  const r = score(fixture([
    { fromPattern: '/a', url: '/b', urlAfterRedirects: '/b', pattern: '/b' },
    { fromPattern: '/a', url: '/c/7', urlAfterRedirects: '/c/7/general', pattern: '/c/:id/general' },
    { fromPattern: '/b', url: '/', urlAfterRedirects: '/a', pattern: '/a' },
  ]))
  assert.equal(r.pairs, 3)
  assert.equal(r.redirect, 2)
  assert.equal(r.hit, 1)
  assert.equal(r.miss, 2)
  assert.equal(r.missRedirect, 1)
  assert.equal(r.other, 1)
  assert.equal(r.hitAfterRedirects, 2)
})

test('a url that differs only in its query is not a redirect', () => {
  const r = score(fixture([
    { fromPattern: '/a', url: '/b?x=1', urlAfterRedirects: '/b', pattern: '/b' },
  ]))
  assert.equal(r.redirect, 0)
  assert.equal(r.hit, 1)
})

test('a comparison graph is scored on the same pairs', () => {
  const dir = fixture([
    { fromPattern: '/a', url: '/b', urlAfterRedirects: '/b', pattern: '/b' },
    { fromPattern: '/a', url: '/c/7/general', urlAfterRedirects: '/c/7/general', pattern: '/c/:id/general' },
  ])
  const screen = (id, route) => ({ id, route, kind: 'screen' })
  const noattr = { nodes: [screen('a', '/a'), screen('b', '/b'), screen('cg', '/c/:id/general')], edges: [{ from: 'a', to: 'b' }] }
  writeFileSync(join(dir, 'graph-noattr.json.gz'), gzipSync(JSON.stringify(noattr)))
  const r = score(dir)
  assert.equal(r.hit, 2)
  assert.deepEqual(r.variants, { noattr: { hit: 1, graphPairs: 1, hitAfterRedirects: 1, chanceHits: 2 * 1 / 16 } })
})

test('a comparison graph is also scored on the address a navigation landed on', () => {
  const dir = fixture([
    { fromPattern: '/a', url: '/c/7', urlAfterRedirects: '/c/7/general', pattern: '/c/:id/general' },
  ])
  const screen = (id, route) => ({ id, route, kind: 'screen' })
  const older = { nodes: [screen('a', '/a'), screen('c', '/c/:id'), screen('cg', '/c/:id/general')], edges: [{ from: 'a', to: 'cg' }] }
  writeFileSync(join(dir, 'graph-older.json.gz'), gzipSync(JSON.stringify(older)))
  const r = score(dir)
  assert.equal(r.variants.older.hit, 0)
  assert.equal(r.variants.older.hitAfterRedirects, 1)
})

test('the graph without over-approximated edges: may edges at a ledger prefix site are dropped, literal links from many screens are kept', () => {
  const w = (file, line) => ({ file, loc: { line } })
  const edge = (from, to, modality, witness) => ({ from, to, modality, witness })
  const ledger = [{ kind: 'over-approximation', file: 'f.ts', loc: { line: 5, col: 1 }, detail: 'prefix over-approximated to 1 route(s)' }]
  const dir = fixture([
    { fromPattern: '/a', url: '/b', urlAfterRedirects: '/b', pattern: '/b' },
    { fromPattern: '/b', url: '/a', urlAfterRedirects: '/a', pattern: '/a' },
  ], [
    edge('a', 'b', 'may', w('f.ts', 5)), edge('c', 'b', 'must', w('f.ts', 5)),
    edge('b', 'a', 'may', w('g.ts', 2)), edge('c', 'a', 'may', w('g.ts', 2)), edge('cg', 'a', 'may', w('g.ts', 2)),
  ], ledger)
  const r = score(dir)
  assert.equal(r.hit, 2)
  assert.equal(r.graphPairs, 5)
  assert.deepEqual(r.literal, { hit: 1, graphPairs: 4, chanceHits: 2 * 4 / 16 })
})

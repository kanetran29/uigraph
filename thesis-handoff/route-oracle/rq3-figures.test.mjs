// Tests for the post hoc RQ3 figures: the holder kind of a construct outside components, the ledger
// ladder over the attribution levels, the reason a remaining service construct stays lost, and the
// check of the harness against the AI analyst's values at extractor 5d9f5ec.
//
// Run from the repository root:
//   pnpm -s exec vitest run --maxWorkers=2 thesis-handoff/route-oracle/rq3-figures.test.mjs
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { holderKind } from './holder-kind.mjs'
import { ladderOf, nestedProblem, outcomeOf, serviceReason } from './rq3-figures.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rq3-test-'))
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }))

/** The 1-based line of the first line of `src` holding `marker`, which is where the construct sits. */
const lineOf = (src, marker) => src.split('\n').findIndex((l) => l.includes(marker)) + 1

describe('holderKind: the kind of class a construct outside a component sits in, read from the syntax tree', () => {
  const kind = (src) => holderKind(src, lineOf(src, 'NAV'))
  it.each([
    ['a plain injectable', "@Injectable({ providedIn: 'root' })\nexport class S {\n  go() { this.router.navigate(['/a']) } // NAV\n}\n", 'service'],
    ['a class with canActivate and no implements clause', "export class AuthGuard {\n  canActivate() { this.router.navigate(['/login']) } // NAV\n}\n", 'guard'],
    ['a class implementing CanActivate', "export class G implements CanActivate {\n  x() { this.router.navigate(['/a']) } // NAV\n}\n", 'guard'],
    ['a class implementing HttpInterceptor', "export class I implements HttpInterceptor {\n  intercept() { this.router.navigate(['/a']) } // NAV\n}\n", 'interceptor'],
    ['a class implementing ErrorHandler', "@Injectable()\nexport class H implements ErrorHandler {\n  handleError() { this.router.navigate(['/e']) } // NAV\n}\n", 'ErrorHandler'],
    ['a class that declares an effect', "@Injectable()\nexport class E {\n  v$ = createEffect(() => a$.pipe(tap(() => this.router.navigate(['/a'])))) // NAV\n}\n", 'effect'],
    ['a directive', "@Directive({ selector: '[a]' })\nexport class D {\n  f() { this.router.navigate(['/a']) } // NAV\n}\n", 'directive'],
    ['an abstract class that components extend', "@Directive()\nexport abstract class B {\n  f() { this.router.navigate(['/a']) } // NAV\n}\n", 'base class'],
    ['a functional guard', "export const authGuard: CanActivateFn = () => {\n  inject(Router).navigate(['/a']) // NAV\n  return true\n}\n", 'guard'],
    ['a function that returns a functional guard', "export function paidOrgGuard(): CanActivateFn {\n  return async () => {\n    inject(Router).navigate(['/a']) // NAV\n    return true\n  }\n}\n", 'guard'],
    ['a class whose name says guard but which holds nothing of one', "export class FooGuardHelper {\n  go() { this.router.navigate(['/a']) } // NAV\n}\n", 'service'],
  ])('reads %s as %s', (_name, src, expected) => {
    expect(kind(src)).toBe(expected)
  })
})

describe('loss-breakdown: a construct outside every component carries the kind of its holder', () => {
  it('writes holder on the rows of a service and a guard, whatever their file names', () => {
    const app = path.join(TMP, 'lb-app')
    fs.mkdirSync(path.join(app, 'src'), { recursive: true })
    fs.writeFileSync(path.join(app, 'src', 'plain.ts'), "export class AuthGuard {\n  canActivate() { this.router.navigate(['/login']) }\n}\n")
    fs.writeFileSync(path.join(app, 'src', 'login.guard.ts'), "@Injectable()\nexport class LoginHelper {\n  go() { this.router.navigate(['/a']) }\n}\n")
    const db = path.join(TMP, 'lb.db')
    const d = new DatabaseSync(db)
    d.exec('create table docs (key text primary key, json text)')
    d.prepare('insert into docs values (?, ?)').run('graph', JSON.stringify({ nodes: [], edges: [] }))
    d.close()
    const out = path.join(TMP, 'lb.json')
    execFileSync('node', [path.join(HERE, 'loss-breakdown.mjs'), app, db, '--json', out], { stdio: 'pipe' })
    const rows = Object.fromEntries(JSON.parse(fs.readFileSync(out, 'utf8')).rows.map((r) => [r.at, r]))
    expect(rows['src/plain.ts:2'].cls).toBe('ATTRIBUTION_SERVICE')
    expect(rows['src/plain.ts:2'].holder).toBe('guard')
    expect(rows['src/login.guard.ts:3'].holder).toBe('service')
  })
})

describe('serviceReason: why a service construct attribution does not recover stays lost, from the ledger class', () => {
  it('says dynamic, unplaced or no edge by the class the construct has after attribution', () => {
    expect(serviceReason('ACCOUNTED_DYNAMIC')).toBe('outside components; target dynamic')
    expect(serviceReason('ACCOUNTED_UNPLACED')).toBe('outside components; origin unplaced')
    expect(serviceReason('ATTRIBUTION_SERVICE')).toBe('outside components; no edge')
    expect(serviceReason(undefined)).toBe('outside components; no edge')
  })
  it('collapses a ledger class into recovered, dynamic, unplaced or lost', () => {
    expect(['CONVERTED_MUST', 'CONVERTED_MAY', 'ACCOUNTED_DYNAMIC', 'ACCOUNTED_UNPLACED', 'NODE_MISS'].map(outcomeOf)).toEqual(['recovered', 'recovered', 'dynamic', 'unplaced', 'lost'])
  })
})

describe('ladderOf: the attribution-class constructs of the baseline ledger, followed to a level ledger', () => {
  const base = { rows: [
    { at: 'a.ts:1', cls: 'ATTRIBUTION_SHARED' }, { at: 'a.ts:2', cls: 'ATTRIBUTION_SHARED' },
    { at: 'b.ts:3', cls: 'ATTRIBUTION_SERVICE' }, { at: 'c.ts:4', cls: 'CONVERTED_MUST' }, { at: 'd.ts:5', cls: 'NODE_MISS' },
  ] }
  it('counts what is recovered, what is placed, the service constructs recovered, and the must constructs of the whole ledger', () => {
    const level = { rows: [
      { at: 'a.ts:1', cls: 'CONVERTED_MAY' }, { at: 'a.ts:2', cls: 'ACCOUNTED_DYNAMIC' },
      { at: 'b.ts:3', cls: 'CONVERTED_MUST' }, { at: 'c.ts:4', cls: 'CONVERTED_MUST' }, { at: 'd.ts:5', cls: 'NODE_MISS' },
    ] }
    expect(ladderOf(base, level)).toEqual({ lost: 3, recovered: ['a.ts:1', 'b.ts:3'], placed: 3, serviceRecovered: 1, must: 2 })
  })
  it('refuses a baseline that lists one construct twice', () => {
    expect(() => ladderOf({ rows: [{ at: 'a.ts:1', cls: 'ATTRIBUTION_SHARED' }, { at: 'a.ts:1', cls: 'ATTRIBUTION_SHARED' }] }, { rows: [] })).toThrow(/twice/)
  })
})

describe('nestedProblem: the recovered sets must grow from level to level', () => {
  it('is empty for nested sets and names the escaped construct otherwise', () => {
    expect(nestedProblem([{ level: 'owned', recovered: [] }, { level: 'nesting', recovered: ['a'] }, { level: 'rooted', recovered: ['a', 'b'] }])).toBeNull()
    expect(nestedProblem([{ level: 'nesting', recovered: ['a', 'b'] }, { level: 'rooted', recovered: ['a'] }])).toMatch(/b is recovered at nesting but not at rooted/)
  })
})

const LEVELS_5D9F5EC = '/Users/kanetran29/personal/uigraph-work/rq3-estimates-2026-11-22/levels-5d9f5ec'
describe.skipIf(!fs.existsSync(LEVELS_5D9F5EC))('the harness reproduces the analyst values at extractor 5d9f5ec', () => {
  it('matches every figure the analyst computed from the per-level graphs and ledgers (check-5d9f5ec.mjs --quick)', () => {
    const out = execFileSync('pnpm', ['-s', 'exec', 'tsx', path.join(HERE, 'check-5d9f5ec.mjs'), '--quick', '--work', path.join(TMP, 'check')], { cwd: HERE, encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 26 })
    expect(out).not.toMatch(/MISMATCH/)
    expect(out).toMatch(/0 mismatches/)
  }, 600000)
})

/**
 * Second readers (PROTOCOL.md): compares the must-sheet tiers of the author, R2 and R3 with each
 * other and writes raw counts as LaTeX macros (\ReadersMust...), plus every item on which the three
 * differ with each reader's reason and when each reader answered. No agreement coefficient. It
 * refuses, with exit code 3, while R2's or R3's file is missing or incomplete (an item lacks an
 * entry, either answer, the one-line reason, or a time in the form serve.mjs writes) or a reason
 * holds a path from the reader's own computer, which could carry a name into the public repository,
 * or the two reader files share an answer time (one file given as both readers).
 * With --check it only runs these checks on the reader files that have arrived and writes nothing,
 * so a received file can be checked before it is committed. Each reader's tiers against the extractor come from score-must.mjs
 * --verdicts <file> --prefix ReaderTwo|ReaderThree --out <file>.
 *
 * Usage: node score-readers.mjs --check
 *        node score-readers.mjs --tex <out.tex> --out <readers-comparison.json>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { readerTier } from './score-must.mjs'

const decided = (t) => t === 'must' || t === 'may'

/** The ids of the items a reader has not fully answered: no entry, an answer or the reason missing, or a time serve.mjs did not write. */
export function incomplete(items, verdicts) {
  return items.filter(({ id }) => {
    const v = verdicts[id]
    return !v || !v.target || !v.always || !v.reason?.trim() || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v.at ?? '')
  }).map(({ id }) => id)
}

const HOME = /\/Users\/|\/home\/|\\Users\\/i

/** The ids of the answers whose reason holds a path under a home directory (macOS, Linux or Windows). */
export function homePaths(verdicts) {
  return Object.entries(verdicts).filter(([, v]) => HOME.test(v.reason ?? '')).map(([id]) => id)
}

/** How many answer times of one reader's file also occur in the other's. */
export function sharedTimes(x, y) {
  const at = new Set(Object.values(x).map((v) => v.at))
  return Object.values(y).filter((v) => at.has(v.at)).length
}

/** Counts the items on which two readers give the same decided tier, different decided tiers, or either is undecided. */
export function agreement(items, x, y) {
  const pairs = items.map(({ id }) => [readerTier(x[id]), readerTier(y[id])])
  return {
    same: pairs.filter(([a, b]) => decided(a) && a === b).length,
    differ: pairs.filter(([a, b]) => decided(a) && decided(b) && a !== b).length,
    undecided: pairs.filter(([a, b]) => !decided(a) || !decided(b)).length,
  }
}

/** Counts the items on which all three readers give the same decided tier. */
export function allSame(items, x, y, z) {
  return items.filter(({ id }) => {
    const t = readerTier(x[id])
    return decided(t) && readerTier(y[id]) === t && readerTier(z[id]) === t
  }).length
}

/** When a reader answered: first and last answer time and how many distinct seconds the answers carry. */
function times(verdicts) {
  const at = Object.values(verdicts).map((v) => v.at).sort()
  return { first: at[0], last: at.at(-1), distinctSeconds: new Set(at.map((t) => t.slice(0, 19))).size }
}

/** Reads the three answer files, refuses on an incomplete reader file, and writes the macros and the comparison. */
function main(argv) {
  const arg = (n) => {
    const i = argv.indexOf(`--${n}`)
    if (i < 0) return null
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--${n} needs a value`)
    return argv[i + 1]
  }
  const here = (f) => new URL(f, import.meta.url)
  const refuse = (msg) => {
    console.error(`refused: ${msg}`)
    process.exit(3)
  }
  const check = argv.includes('--check')
  if (!check && !arg('out')) throw new Error('a scoring run needs --out (regen/second-readers.sh gives it)')
  const { items } = JSON.parse(readFileSync(here('must-sheet.json'), 'utf8'))
  const files = { author: 'must-verdicts.json', r2: 'must-verdicts-r2.json', r3: 'must-verdicts-r3.json' }
  const v = {}
  for (const [who, f] of Object.entries(files)) {
    if (check && who !== 'author' && !existsSync(here(f))) continue
    if (!existsSync(here(f))) refuse(`${f} is missing`)
    const file = JSON.parse(readFileSync(here(f), 'utf8'))
    v[who] = file.verdicts
    // The author's file predates these checks and was written in one go (PROTOCOL.md); only R2 and R3 are held to them.
    if (who === 'author') continue
    const open = incomplete(items, v[who])
    if (open.length) refuse(`${f}: ${open.length} of ${items.length} items lack an answer, a reason or a serve.mjs time`)
    const named = homePaths(v[who])
    if (named.length) refuse(`${f}: the reasons of ${named.join(', ')} hold a home-directory path; return the file to its reader`)
    if (HOME.test(file.sheet ?? '')) refuse(`${f}: its sheet field holds a home-directory path; return the file to its reader`)
  }
  if (v.r2 && v.r3 && sharedTimes(v.r2, v.r3) > 0) refuse('must-verdicts-r2.json and -r3.json share answer times; they are not two readers\' files')
  if (check) return console.log(`checked: ${['r2', 'r3'].filter((r) => v[r]).map((r) => files[r]).join(', ') || 'no reader file yet'}`)
  const pairs = { AuthorTwo: agreement(items, v.author, v.r2), AuthorThree: agreement(items, v.author, v.r3), TwoThree: agreement(items, v.r2, v.r3) }
  const all = allSame(items, v.author, v.r2, v.r3)
  const m = (name, n) => `\\newcommand{\\ReadersMust${name}}{${n}}`
  const lines = ['% Generated by author-blind/score-readers.mjs from must-verdicts{,-r2,-r3}.json. Do not edit.', m('Items', items.length)]
  for (const [p, c] of Object.entries(pairs)) lines.push(m(`${p}Same`, c.same), m(`${p}Differ`, c.differ), m(`${p}Undecided`, c.undecided))
  lines.push(m('AllSame', all))
  writeFileSync(arg('tex'), lines.join('\n') + '\n')
  const answer = (who, id) => ({ tier: readerTier(v[who][id]), reason: v[who][id].reason })
  const differ = items
    .filter(({ id }) => new Set(Object.keys(files).map((who) => readerTier(v[who][id]))).size > 1)
    .map(({ id, app, file, line }) => ({ id, app, site: `${file}:${line}`, author: answer('author', id), r2: answer('r2', id), r3: answer('r3', id) }))
  const out = { pairs, allSame: all, times: { r2: times(v.r2), r3: times(v.r3) }, differ }
  writeFileSync(arg('out'), JSON.stringify(out, null, 1) + '\n')
  console.log(JSON.stringify({ pairs, allSame: all }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))

// Pure functions of the post hoc RQ3 figures, shared by compare.mjs, diagnose-attribution.mjs and
// scope-ablation.mjs so that the three read a ledger class one way.

/** The macro tag of each corpus application (a macro name has no digit, so k8sdash is Kdash). */
export const APP_TAG = { realworld: 'Realworld', alfresco: 'Alfresco', ghostfolio: 'Ghostfolio', k8sdash: 'Kdash', bitwarden: 'Bitwarden', mifos: 'Mifos' }

/** The kinds of holder holderKind names, with the macro name of each. */
export const HOLDER_KINDS = [['service', 'Service'], ['guard', 'Guard'], ['base class', 'BaseClass'], ['directive', 'Directive'], ['effect', 'Effect'], ['interceptor', 'Interceptor'], ['ErrorHandler', 'ErrorHandler']]

/** The ledger classes the baseline files as an attribution loss. */
export const ATTRIBUTION_CLASSES = ['ATTRIBUTION_SHARED', 'ATTRIBUTION_SERVICE']

/** Whether a ledger class is a recovered transition, must or may. */
export const isConverted = (cls) => cls === 'CONVERTED_MUST' || cls === 'CONVERTED_MAY'

/** A ledger class collapsed to what attribution did with the construct: recovered, dynamic (placed, target unknown), unplaced (origin unknown), or lost. */
export function outcomeOf(cls) {
  if (isConverted(cls)) return 'recovered'
  if (cls === 'ACCOUNTED_DYNAMIC') return 'dynamic'
  if (cls === 'ACCOUNTED_UNPLACED') return 'unplaced'
  return 'lost'
}

/** The TabRemaining row of a service-class construct that stays unrecovered, by outcome. */
export const SERVICE_REASONS = {
  dynamic: 'outside components; target dynamic',
  unplaced: 'outside components; origin unplaced',
  lost: 'outside components; no edge',
}

/**
 * The reason an unrecovered service-class construct stays unrecovered, from the class the ledger
 * gives it after attribution. The row used to say "not in this version" for all of them, which
 * was false for most: at 5d9f5ec, of the 23 left unrecovered, 11 are read and placed with a target
 * only the run time knows, 3 are read at an origin nothing places, and only 9 leave no edge.
 */
export const serviceReason = (afterCls) => SERVICE_REASONS[outcomeOf(afterCls)]

/** The `at` of each row of a ledger, refusing a ledger that lists one construct twice. */
function byAt(rows, what) {
  const m = new Map()
  for (const r of rows) {
    if (m.has(r.at)) throw new Error(`${what} lists ${r.at} twice, so a construct cannot be followed from it`)
    m.set(r.at, r.cls)
  }
  return m
}

/**
 * What one attribution level does with the attribution-class constructs of the baseline ledger:
 * how many there are, which are recovered, how many are placed (recovered or placed with a target
 * only the run time knows), how many of the recovered are service-class, and how many constructs of
 * the whole level ledger earn must.
 */
export function ladderOf(base, level) {
  byAt(base.rows, 'the baseline ledger')
  const after = byAt(level.rows, 'the level ledger')
  const attr = base.rows.filter((r) => ATTRIBUTION_CLASSES.includes(r.cls))
  const recovered = attr.filter((r) => outcomeOf(after.get(r.at)) === 'recovered')
  const dynamic = attr.filter((r) => outcomeOf(after.get(r.at)) === 'dynamic').length
  return {
    lost: attr.length,
    recovered: recovered.map((r) => r.at),
    placed: recovered.length + dynamic,
    serviceRecovered: recovered.filter((r) => r.cls === 'ATTRIBUTION_SERVICE').length,
    must: level.rows.filter((r) => r.cls === 'CONVERTED_MUST').length,
  }
}

/** A message naming the first construct recovered at a level and not at the next, or null when the recovered sets only grow. */
export function nestedProblem(levels) {
  for (let i = 1; i < levels.length; i += 1) {
    const hi = new Set(levels[i].recovered)
    const escaped = levels[i - 1].recovered.find((x) => !hi.has(x))
    if (escaped !== undefined) return `${escaped} is recovered at ${levels[i - 1].level} but not at ${levels[i].level}`
  }
  return null
}

/** A share as the thesis prints it: one decimal, rounded once from the counts. */
export const pc = (n, d) => `${(Math.round((n / d) * 1000) / 10).toFixed(1)}\\,\\%`

/** The median of a list of numbers. */
export function median(xs) {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

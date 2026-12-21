import { describe, expect, it } from 'vitest'
import { BudgetLedger, DRAWN_CAP, DRAWN_CEILING, HIGH_CAP, HIGH_CAPS_S2A, NEAR_MAX, NEAR_MIN, NEAR_TREES_FIRST, R0_CELLS, TIER_CAPS, capsFor, nearGrant, sumMix, type CellDemand, type Mix } from './cell-budget'

// S2b plan once: the founder's "trees are changing when approaching"
const want = (bld: number, trees: number, extras = 2_000, cover = 1_000): Mix => ({ bld, trees, life: 2_000, fields: 1_500, extras, cover })
/** A route cell: most of what it asks stands by the route */
const routeCell = (fixed = 30_000, terrain = 20_000, lines = 0): CellDemand => ({ want: want(60_000, 20_000), near: { bld: 40_000, trees: 9_000, life: 0, fields: 0, extras: 2_000, cover: 1_000 }, fixed, terrain, lines })
/** A cell off the route: no near demand */
const farCell = (fixed = 30_000): CellDemand => ({ want: want(60_000, 20_000), fixed, terrain: fixed - 5_000 })

/** Plan the nine cells, the rider's first */
function planNine(l: BudgetLedger, fixed = 30_000): string[] {
  const keys: string[] = []
  for (let i = 0; i < R0_CELLS; i++) {
    const k = `c${i}`
    keys.push(k)
    l.plan(k, i < 5 ? routeCell(fixed) : farCell(fixed))
  }
  return keys
}

describe('S2b plan once', () => {
  it('a cell built again keeps its first plan, whatever the pool says by then', () => {
    const l = new BudgetLedger()
    l.planOnce = true
    const first = l.plan('a', routeCell())
    planNine(l)
    // The frustum ratio is known now: the pool shrinks
    for (let i = 0; i < 40; i++) l.calibrate(0.9 * 1_000_000, 1_000_000)
    const again = l.plan('a', routeCell())
    expect(again).toBe(first)
    expect(again.total).toBe(first.total)
    expect(l.history.some((h) => h.startsWith('a:kept='))).toBe(true)
  })

  it('a re-plan after calibration never cuts a cell the rider is within 300 m of; the cut counter counts the others', () => {
    const l = new BudgetLedger()
    l.planOnce = true
    const keys = planNine(l)
    for (let i = 0; i < 40; i++) l.calibrate(0.95 * 1_000_000, 1_000_000)
    const grants = new Map(keys.map((k) => [k, l.plan(k, routeCell()).total]))
    const cut = l.overspent(undefined, undefined, (k) => k === 'c0' || k === 'c1')
    expect(cut.length).toBeGreaterThan(0)
    expect(cut).not.toContain('c0')
    expect(cut).not.toContain('c1')
    expect(l.cuts).toBe(cut.length)
    // The protected cells planned again still have their first grant
    expect(l.plan('c0', routeCell()).total).toBe(grants.get('c0'))
  })

  it('?w3dpop=off (planOnce false) cuts the rider cell as J13b did', () => {
    const l = new BudgetLedger()
    l.planOnce = false
    const keys = planNine(l, 60_000)
    expect(keys.length).toBe(R0_CELLS)
    for (let i = 0; i < 40; i++) l.calibrate(0.95 * 1_000_000, 1_000_000)
    const cut = l.overspent(undefined, undefined, (k) => k === 'c0')
    expect(cut).toContain('c0')
  })

  it('the near floor comes out of the pool: the route cells to come keep their reserve', () => {
    // Terrain-bound world (Alpe km 9): the pool sits at its floor
    const once = new BudgetLedger()
    once.planOnce = true
    const today = new BudgetLedger()
    today.planOnce = false
    const a = once.plan('r', routeCell(70_000))
    const b = today.plan('r', routeCell(70_000))
    // J13b granted the near ask up to NEAR_MAX outside the pool; plan once gives the rider cell its share of it
    expect(b.total).toBe(NEAR_MAX)
    expect(a.total).toBeLessThan(b.total)
    expect(a.total).toBeGreaterThanOrEqual(NEAR_MIN)
    expect(a.total).toBeLessThanOrEqual(Math.max(NEAR_MIN, a.pool / R0_CELLS + 1))
  })

  it('on a floor pool the five route cells all get NEAR_MIN and the far cells the floor share (J13b: 48k each, then the cut)', () => {
    const l = new BudgetLedger()
    l.planOnce = true
    const g = planNine(l, 60_000).map((k) => l.plan(k, routeCell(60_000)).total)
    expect(g.slice(0, 5)).toEqual([NEAR_MIN, NEAR_MIN, NEAR_MIN, NEAR_MIN, NEAR_MIN])
    for (const t of g.slice(5)) expect(t).toBe(Math.floor(60_000 / R0_CELLS))
  })

  it('the verge trees claim first on a short near grant (Alpe km 9: 0 trees at 12k)', () => {
    const w = want(40_000, 9_000, 4_000, 4_000)
    const near: Mix = { bld: 40_000, trees: 9_000, life: 0, fields: 0, extras: 4_000, cover: 4_000 }
    const before = nearGrant(w, near, NEAR_MIN)
    const after = nearGrant(w, near, NEAR_MIN, true)
    expect(before.trees).toBe(0)
    expect(after.trees).toBeGreaterThanOrEqual(Math.floor(NEAR_MIN * NEAR_TREES_FIRST))
    expect(sumMix(after)).toBeLessThanOrEqual(NEAR_MIN)
    expect(after.bld).toBeGreaterThan(0)
    // An uncapped near grant is the same either way
    const small: Mix = { bld: 2_000, trees: 900, life: 0, fields: 0, extras: 400, cover: 300 }
    expect(nearGrant(w, small, NEAR_MAX, true)).toEqual(nearGrant(w, small, NEAR_MAX))
  })
})

describe('S2b ledger categories', () => {
  it('terrain and lines are counted apart, inside the fixed cost', () => {
    const l = new BudgetLedger()
    l.planOnce = true
    l.plan('a', routeCell(40_000, 25_000, 8_000))
    l.plan('b', routeCell(30_000, 20_000, 4_000))
    const c = l.categories()
    expect(c.terrain).toBe(45_000)
    expect(c.lines).toBe(12_000)
    expect(c.fixed).toBe(70_000 - 45_000 - 12_000)
    expect(c.dressing).toBeGreaterThan(0)
    expect(c.world).toBe(Math.round(l.worldFixed()))
  })
})

describe('S2b High cap row', () => {
  it('High and Ultra ride the S23-proven 564k with no reserve above it; Low and Medium unchanged; ?w3dpop=off is S2a\'s row', () => {
    expect(HIGH_CAP).toBe(564_000)
    expect(capsFor('high')).toEqual({ cap: HIGH_CAP, ceiling: HIGH_CAP })
    expect(capsFor('ultra')).toEqual({ cap: HIGH_CAP, ceiling: HIGH_CAP })
    expect(TIER_CAPS.low).toEqual({ cap: DRAWN_CAP, ceiling: DRAWN_CEILING })
    expect(TIER_CAPS.medium).toEqual({ cap: DRAWN_CAP, ceiling: DRAWN_CEILING })
    expect(capsFor('high', true, false)).toEqual(HIGH_CAPS_S2A)
    expect(capsFor('ultra', true, false)).toEqual({ cap: 480_000, ceiling: 520_000 })
    expect(capsFor('medium', true, false)).toEqual(TIER_CAPS.medium)
    expect(capsFor('high', false, true)).toEqual({ cap: DRAWN_CAP, ceiling: DRAWN_CEILING })
  })
})

describe('S2b route cells known', () => {
  it('the rider cell planned first shares the near reserve with the known route cells only (Paris km 2: 2 route cells, not 9), J13b grant where the pool holds it', () => {
    const guess = new BudgetLedger()
    guess.planOnce = true
    const known = new BudgetLedger()
    known.planOnce = true
    known.routeKeys = () => new Set(['r', 'r2'])
    const g = guess.plan('r', routeCell(30_000))
    const k = known.plan('r', routeCell(30_000))
    expect(k.total).toBeGreaterThanOrEqual(g.total)
    // A pool that holds the near floors gives J13b's grant (no cut would have come)
    expect(k.total).toBe(NEAR_MAX)
  })
  it('with no route cell left to plan a far cell keeps the whole pool left to fill', () => {
    const l = new BudgetLedger()
    l.planOnce = true
    l.routeKeys = () => new Set(['r'])
    l.plan('r', routeCell(30_000))
    const a = l.plan('f', farCell(30_000))
    const m = new BudgetLedger()
    m.planOnce = true
    m.plan('r', routeCell(30_000))
    const b = m.plan('f', farCell(30_000))
    expect(a.total).toBeGreaterThanOrEqual(b.total)
  })
})

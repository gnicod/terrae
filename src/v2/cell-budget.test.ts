import { describe, expect, it } from 'vitest'
import { BudgetLedger, DRAWN_CAP, TARGET_SHARE, NEAR_BLD_FIRST, NEAR_EXTRAS_FIRST, NEAR_COVER_FIRST, NEAR_MAX, NEAR_MIN, POOL_MIN, RESERVE_POOL, VISIBLE_DEFAULT, nearGrant, FIXED_R0_GUESS, VISIBLE_MAX, VISIBLE_MIN, MIX_WEIGHTS, R0_CELLS, R1_CELLS, R1_GUESS, admitR1, r1Estimate, SPARSE_WEIGHTS, sumMix, capsFor, TIER_CAPS, DRAWN_CEILING, splitMix, waterFill, weightsFor, type CellDemand } from './cell-budget'

const demand = (bld: number, trees = 12_000, life = 3_000, fields = 1_500, fixed = 24_000, extras = 0): CellDemand => ({ want: { bld, trees, life, fields, extras }, fixed })

describe('dense-cell budget (J11b)', () => {
  it('both weight sets sum to 1; extras take their share from buildings in a built-up cell and from trees in a sparse one (J12)', () => {
    const sum = (m: typeof MIX_WEIGHTS) => m.bld + m.trees + m.life + m.fields + m.extras + (m.cover ?? 0)
    expect(sum(MIX_WEIGHTS)).toBeCloseTo(1, 9)
    expect(sum(SPARSE_WEIGHTS)).toBeCloseTo(1, 9)
    expect(MIX_WEIGHTS.bld).toBeCloseTo(0.6 - MIX_WEIGHTS.extras, 9)
    expect(SPARSE_WEIGHTS.trees).toBeCloseTo(0.27 - SPARSE_WEIGHTS.extras - (SPARSE_WEIGHTS.cover ?? 0), 9)
    const city = { bld: 30_000, trees: 8_000, life: 3_000, fields: 0, extras: 6_000 }
    const farm = { bld: 3_000, trees: 20_000, life: 3_000, fields: 1_500, extras: 6_000 }
    expect(weightsFor(city)).toBe(MIX_WEIGHTS)
    expect(weightsFor(farm)).toBe(SPARSE_WEIGHTS)
    // Short of triangles the extras get their share, and the buildings of the city / the trees of the farm pay for it
    const c = splitMix(city, 20_000)
    const f = splitMix(farm, 20_000)
    expect(c.extras).toBeGreaterThan(1_300)
    expect(c.extras).toBeLessThan(1_700)
    expect(f.extras).toBeGreaterThan(1_300)
    expect(sumMix(c)).toBeLessThanOrEqual(20_000)
    expect(sumMix(c)).toBeGreaterThan(19_990)
    const noExtras = splitMix({ ...city, extras: 0 }, 20_000)
    expect(noExtras.bld).toBeGreaterThan(c.bld)
    expect(noExtras.bld - c.bld).toBeGreaterThan(noExtras.trees - c.trees)
    expect(splitMix({ ...farm, extras: 0 }, 20_000).trees).toBeGreaterThan(f.trees)
  })

  it('water-filling gives a small demand in full and splits the rest among the big ones', () => {
    const a = waterFill([5, 100, 100], 105)
    expect(a[0]).toBe(5)
    expect(a[1]).toBeCloseTo(50, 6)
    expect(a[2]).toBeCloseTo(50, 6)
    expect(waterFill([10, 20], 1000)).toEqual([10, 20])
    expect(waterFill([10, 20], 0)).toEqual([0, 0])
  })

  it('a mix that fits is untouched; a short one keeps buildings first and thins life', () => {
    const want = { bld: 26_000, trees: 12_000, life: 3_000, fields: 1_500, extras: 0 }
    const tight = splitMix(want, 20_000)
    expect(sumMix(tight)).toBeLessThanOrEqual(20_000)
    expect(sumMix(tight)).toBeGreaterThan(19_990)
    expect(tight.bld).toBeGreaterThan(tight.trees)
    expect(tight.life / want.life).toBeLessThanOrEqual(tight.bld / want.bld + 0.2)
    // A category that wants little gives its weight to the others
    const noLife = splitMix({ ...want, life: 0, fields: 0 }, 20_000)
    expect(noLife.life).toBe(0)
    expect(noLife.bld + noLife.trees).toBeGreaterThan(19_990)
    expect(MIX_WEIGHTS.bld).toBeGreaterThan(MIX_WEIGHTS.trees)
  })

  it('nine dense cells share the pool: what the early ones were granted is committed, the later ones make up', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    l.target = 400_000
    l.ceiling = 400_000
    const pool = 400_000 - 100_000 - R0_CELLS * 24_000
    const out = [] as number[]
    for (let i = 0; i < R0_CELLS; i++) out.push(l.plan(`c${i}`, demand(26_000)).total)
    // The early ones planned before the others' fixed costs were known (a prior of 40k a cell): tighter, and the last gets what is left
    expect(out[0]).toBeLessThanOrEqual(out[R0_CELLS - 1])
    expect(out.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(pool + R0_CELLS)
    expect(out.reduce((a, b) => a + b, 0)).toBeGreaterThan(pool - 2_000)
    expect(Math.min(...out)).toBeGreaterThan(5_000)
    expect(l.pool()).toBeCloseTo(pool, -1)
  })

  it('sparse cells keep their full J11 numbers and leave their share to the dense ones', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 60_000
    l.target = 440_000
    l.ceiling = 440_000
    const sparse = demand(2_000, 2_000, 800, 200, 24_000, 100)
    for (let i = 0; i < 6; i++) {
      const b = l.plan(`s${i}`, sparse)
      expect(b.dense).toBe(false)
      expect(b.mix).toEqual(sparse.want)
    }
    const dense = [0, 1, 2].map((i) => l.plan(`d${i}`, demand(40_000, 20_000, 3_000, 1_500)))
    const last = dense[2]
    expect(last.dense).toBe(true)
    // The pool is 440k - 60k - 9 x 24k = 164k; six sparse cells want 30k of it, the three dense share the other 134k
    // (the first two were planned on a dearer estimate of the fixed costs, so the last makes up a little)
    expect(dense[0].total).toBeGreaterThan(40_000)
    expect(dense[0].total + dense[1].total + last.total).toBeGreaterThan(130_000)
    expect(dense[0].total + dense[1].total + last.total).toBeLessThan(135_000)
    expect(last.total).toBeLessThan(sumMix(demand(40_000, 20_000, 3_000, 1_500).want))
  })

  it('a freed cell gives its demand back; unknown fixed costs use the guess', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 0
    l.target = 440_000
    l.ceiling = 440_000
    expect(l.pool()).toBe(Math.max(60_000, 440_000 - R0_CELLS * FIXED_R0_GUESS))
    l.plan('a', demand(1000))
    expect(l.size).toBe(1)
    l.delete('a')
    expect(l.size).toBe(0)
  })

  it('the target follows what the frustum lets through: a hidden world may build more, a fully seen one less', () => {
    const l = new BudgetLedger()
    const t0 = l.target
    for (let i = 0; i < R0_CELLS; i++) l.plan(`c${i}`, demand(1000))
    for (let i = 0; i < 60; i++) l.calibrate(60_000, 100_000)
    expect(l.visible).toBeCloseTo(0.6, 2)
    expect(l.target).toBeCloseTo(DRAWN_CAP * TARGET_SHARE / 0.6, -2)
    for (let i = 0; i < 60; i++) l.calibrate(1, 100_000)
    expect(l.visible).toBeCloseTo(VISIBLE_MIN, 2)
    for (let i = 0; i < 60; i++) l.calibrate(100_000, 1000)
    expect(l.visible).toBeCloseTo(VISIBLE_MAX, 2)
    l.calibrate(0, 5)
    l.calibrate(5, 0)
    expect(l.visible).toBeCloseTo(VISIBLE_MAX, 2)
    expect(t0).toBeGreaterThan(l.target)
  })

  it('a world that terrain and roads leave too little for spends the reserve, up to the ceiling and no more', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    l.target = 400_000
    l.ceiling = 440_000
    // 9 cells x 40k fixed + 100k = 460k: the soft target leaves nothing, the ceiling none either -> the floor of the plan
    for (let i = 0; i < R0_CELLS; i++) l.set(`c${i}`, demand(26_000, 12_000, 3_000, 1_500, 40_000))
    expect(l.pool(9 * 42_500)).toBe(60_000)
    // 9 x 30k + 100k = 370k: the soft target leaves 90k, the ceiling 150k, KEEP of the ask (9 x 42.5k) is 229k -> the ceiling's 150k
    const m = new BudgetLedger()
    m.worldFixed = () => 100_000
    m.target = 460_000
    m.ceiling = 520_000
    for (let i = 0; i < R0_CELLS; i++) m.set(`c${i}`, demand(26_000, 12_000, 3_000, 1_500, 30_000))
    expect(m.pool(9 * 42_500)).toBe(150_000)
    // The same world asking little (9 x 5k): KEEP of the ask is 27k, under the soft target's 90k -> the soft target
    expect(m.pool(9 * 5_000)).toBe(90_000)
  })

  it('a half-planned world does not calibrate: its frustum ratio would starve the cells still to plan (Alpe, J12)', () => {
    const l = new BudgetLedger()
    for (let i = 0; i < R0_CELLS - 1; i++) l.plan(`c${i}`, demand(1000))
    for (let i = 0; i < 30; i++) l.calibrate(90_000, 100_000)
    expect(l.visible).toBe(0.6)
    l.plan('last', demand(1000))
    for (let i = 0; i < 30; i++) l.calibrate(90_000, 100_000)
    expect(l.visible).toBeGreaterThan(0.85)
  })

  it('a cell short by a few percent is not dense and takes its whole demand', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    // Room for 95 % of the nine cells' ask once the unseen eight are costed 20 % dearer than the first: not dense, the full mix
    l.target = 100_000 + 24_000 + 8 * 24_000 * 1.2 + 0.95 * 9 * 42_500
    l.ceiling = l.target
    const full = l.plan('c0', demand(26_000))
    expect(full.dense).toBe(false)
    expect(full.mix.bld).toBe(26_000)
    // Room for 70 %: dense, and the mix is cut
    const m = new BudgetLedger()
    m.worldFixed = () => 100_000
    m.target = 100_000 + 24_000 + 8 * 24_000 * 1.2 + 0.7 * 9 * 42_500
    m.ceiling = m.target
    const cut = m.plan('c0', demand(26_000))
    expect(cut.dense).toBe(true)
    expect(cut.mix.bld).toBeLessThan(26_000)
  })

  it('the first cell built stands in for the fixed-cost guess while it is alone', () => {
    const light = new BudgetLedger()
    light.worldFixed = () => 0
    light.set('a', demand(1000, 1, 1, 1, 12_000))
    const heavy = new BudgetLedger()
    heavy.worldFixed = () => 0
    heavy.set('a', demand(1000, 1, 1, 1, 60_000))
    // Sparse alpine first cell: the other eight are planned lighter than at the city prior; a heavy first cell (a city) is planned heavier, not at the prior
    const none = new BudgetLedger()
    none.worldFixed = () => 0
    expect(light.fixedTotal() - 12_000).toBeLessThan(none.fixedTotal())
    expect(heavy.fixedTotal() - 60_000).toBeGreaterThan(none.fixedTotal())
  })
})

describe('wooded cell (FR1)', () => {
  it('a cell with no houses and no fields gives its allowance to the trees up to their demand, the weights only decide the contest', () => {
    // Forêt de Chaux: 5 % of the buildings, the trees ask for the fill on top of the J11 caps
    const wood = { bld: 0, trees: 36_000, life: 3_000, fields: 0, extras: 1_500 }
    const g = splitMix(wood, 40_000)
    expect(g.trees).toBeGreaterThan(30_000)
    expect(g.trees + g.life + g.extras).toBeLessThanOrEqual(40_000)
    // Each capped at its demand
    expect(g.life).toBeLessThanOrEqual(3_000)
    expect(g.extras).toBeLessThanOrEqual(1_500)
    // Short of triangles the trees still get the sparse share at least
    const short = splitMix(wood, 12_000)
    expect(short.trees).toBeGreaterThanOrEqual(Math.floor(12_000 * SPARSE_WEIGHTS.trees))
  })
  it('the forest ask is granted by the ledger: the rider\'s wooded cell, planned first, is not shared into nine', () => {
    const plain = 200 * 30 + 450 * 3
    const fill = 560 * 30 + 3200 * 3
    const cell = (wood?: number): CellDemand => ({ want: { bld: 0, trees: plain + fill, life: 3_000, fields: 0, extras: 1_500 }, fixed: 30_000, wood })
    // Without the split of the ask the nine cells are assumed to be forests too: the cell gets its ninth of a short pool
    const shared = new BudgetLedger().plan('a', cell())
    expect(shared.dense).toBe(true)
    // With it the unseen neighbours are plain cells and the wood gets what it asks (the pool is 156k a world of nine)
    const plan = new BudgetLedger().plan('a', cell(fill))
    expect(plan.dense).toBe(false)
    expect(plan.mix.trees).toBe(plain + fill)
    expect(plan.mix.trees).toBeGreaterThan(shared.mix.trees * 1.5)
  })
})

describe('idle ring on the ledger (J13 chore a)', () => {
  it('prices the 5x5 less the 3x3, the rest of the 7x7 is optional', () => {
    expect(R1_CELLS).toBe(5 * 5 - 3 * 3)
  })
  it('prices unbuilt R1 cells at the guess while none is built, then at the mean of the live ones', () => {
    expect(r1Estimate([])).toBe(R1_GUESS * R1_CELLS)
    expect(r1Estimate([2000, 4000])).toBe(6000 + 3000 * (R1_CELLS - 2))
    expect(r1Estimate(new Array<number>(R1_CELLS).fill(2700))).toBe(2700 * R1_CELLS)
  })
  it('gives the pool back as the ring is measured below the guess', () => {
    const ledger = new BudgetLedger()
    ledger.worldFixed = () => 50_000 + r1Estimate([])
    const early = ledger.pool(400_000)
    ledger.worldFixed = () => 50_000 + r1Estimate(new Array<number>(R1_CELLS).fill(1000))
    expect(ledger.pool(400_000)).toBeGreaterThan(early)
  })
  it('admits the priced ring always and the idle growth only under the drawn cap', () => {
    const ring = (n: number, t: number) => new Array<number>(n).fill(t)
    expect(admitR1(900_000, ring(R1_CELLS - 1, 5000), 0.6)).toBe(true)
    // 16 live R1 cells: one more at the mean (5k) fits under 405k drawn at 0.6 only below 670k built
    expect(admitR1(660_000, ring(R1_CELLS, 5000), 0.6)).toBe(true)
    expect(admitR1(680_000, ring(R1_CELLS, 5000), 0.6)).toBe(false)
    // A turn can restore 60k triangles hidden by the current view.
    // Always keep the planned ring and only reserve against optional growth.
    expect(admitR1(900_000, ring(R1_CELLS - 1, 5000), .6, 405_000, 60_000)).toBe(true)
    expect(admitR1(790_000, ring(R1_CELLS, 5000), .5, 405_000, 60_000)).toBe(false)
    expect(admitR1(680_000, ring(R1_CELLS, 5000), .5, 405_000, 60_000)).toBe(true)
    expect(admitR1(680_000, ring(R1_CELLS, 5000), .6, 405_000, -60_000)).toBe(false)
    // the same world seen through a tighter frustum (0.45) has room
    expect(admitR1(680_000, ring(R1_CELLS, 5000), 0.45)).toBe(true)
  })
})

describe('near-route grant (J13b)', () => {
  it('grants the near part first whatever the pool, capped at the want and NEAR_MAX', () => {
    const want = { bld: 30_000, trees: 10_000, life: 1000, fields: 1000, extras: 8000 }
    expect(nearGrant(want, { bld: 0, trees: 0, life: 0, fields: 0, extras: 20_000 }).extras).toBe(8000)
    const big = nearGrant(want, { bld: 30_000, trees: 10_000, life: 0, fields: 0, extras: 8000 })
    expect(big.bld + big.trees + big.extras).toBeLessThanOrEqual(NEAR_MAX)
    // A world whose fixed cost leaves the floor pool: a cell gets POOL_MIN / 9 without the near demand, the near part with it
    const l = new BudgetLedger()
    l.worldFixed = () => 2_000_000
    const plain = l.plan('a', { fixed: 50_000, want })
    expect(plain.total).toBeLessThanOrEqual(Math.ceil(POOL_MIN / R0_CELLS) + 1)
    const m = new BudgetLedger()
    m.worldFixed = () => 2_000_000
    const near = m.plan('a', { fixed: 50_000, want, near: { bld: 0, trees: 0, life: 0, fields: 0, extras: 6000 } })
    expect(near.near.extras).toBe(6000)
    expect(near.mix.extras).toBeGreaterThanOrEqual(6000)
    expect(near.total).toBeGreaterThanOrEqual(6000)
    expect(near.dense).toBe(true)
  })

  it('a short near grant funds the extras ahead of the verge trees (Alpe km 9 rider cell)', () => {
    const want = { bld: 30_000, trees: 40_000, life: 0, fields: 0, extras: 8000 }
    const g = nearGrant(want, { bld: 30_000, trees: 40_000, life: 0, fields: 0, extras: 7000 }, 19_534)
    expect(g.bld).toBe(Math.floor(19_534 * NEAR_BLD_FIRST))
    expect(g.extras).toBe(Math.floor(19_534 * NEAR_EXTRAS_FIRST))
    expect(sumMix(g)).toBeLessThanOrEqual(19_534)
    // extras that ask less than their claim leave the rest to the trees, then the buildings
    const small = nearGrant(want, { bld: 30_000, trees: 40_000, life: 0, fields: 0, extras: 500 }, 19_534)
    expect(small.extras).toBe(500)
    expect(sumMix(small)).toBeGreaterThan(19_534 - 3)
    // no buildings: the trees take what the buildings leave, the extras keep their claim
    const bare = nearGrant(want, { bld: 0, trees: 40_000, life: 0, fields: 0, extras: 7000 }, 19_534)
    expect(bare.extras).toBe(Math.floor(19_534 * NEAR_EXTRAS_FIRST))
    expect(sumMix(bare)).toBeGreaterThan(19_534 - 3)
  })
})

describe('caps at rest (J13b item 4)', () => {
  const want = { bld: 26_000, trees: 22_000, life: 3000, fields: 1500, extras: 7500 }
  it('the near part is a floor under the share, not on top of it', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    l.target = 100_000 + 9 * 40_000 + 9 * 30_000
    l.ceiling = l.target
    const near = { bld: 6000, trees: 6000, life: 0, fields: 0, extras: 4000 }
    const plain = new BudgetLedger()
    plain.worldFixed = l.worldFixed
    plain.target = l.target
    plain.ceiling = l.ceiling
    const a = plain.plan('a', { fixed: 40_000, want })
    const b = l.plan('a', { fixed: 40_000, want, near })
    // The share (about 30k) covers the 16k near part: the cell gets the share, and the near part inside it
    expect(b.total).toBe(a.total)
    expect(b.mix.bld).toBeGreaterThanOrEqual(6000)
    expect(b.mix.extras).toBeGreaterThanOrEqual(4000)
  })
  it('the reserve lifts a short pool to RESERVE_POOL at most and is not spent when the soft target leaves more', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    for (let i = 0; i < R0_CELLS; i++) l.set(`c${i}`, demand(26_000, 22_000, 3000, 1500, 30_000))
    // fixed 370k; soft target leaves 166k, ceiling 211k, KEEP of a big ask more: no reserve (Alpe d'Huez km 9)
    l.target = 370_000 + 166_000
    l.ceiling = 370_000 + 211_000
    expect(l.pool(9 * 60_000)).toBe(166_000)
    // soft target leaves 90k: the reserve takes it to RESERVE_POOL, not to the ceiling's 211k
    l.target = 370_000 + 90_000
    expect(l.pool(9 * 60_000)).toBe(RESERVE_POOL)
  })
  it('after calibration the cells that overspend the pool are planned again, once', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    for (let i = 0; i < R0_CELLS; i++) l.plan(`c${i}`, { fixed: 30_000, want })
    expect(l.visible).toBe(VISIBLE_DEFAULT)
    // Nothing to do while the plan holds
    expect(l.overspent()).toEqual([])
    // The world turns out mostly in view (Alpe d'Huez: 0.79): the target drops, the grants overspend
    for (let i = 0; i < 60; i++) l.calibrate(85_000, 100_000)
    const again = l.overspent()
    expect(again.length).toBeGreaterThan(0)
    expect(l.planned()).toBe(R0_CELLS - again.length)
    for (const k of again) l.plan(k, { fixed: 30_000, want })
    let sum = 0
    for (let i = 0; i < R0_CELLS; i++) sum += l.plan(`c${i}`, { fixed: 30_000, want }).total
    // Every cell planned again: what the nine hold is near the pool, and none is named twice
    expect(sum).toBeLessThanOrEqual(l.poolNow() * 1.2)
    expect(l.overspent()).toEqual([])
  })
  it('cells all at their near floor that overspend are capped from what they spent (not under NEAR_MIN) and planned again', () => {
    const l = new BudgetLedger()
    l.worldFixed = () => 100_000
    const near = { bld: 16_000, trees: 16_000, life: 0, fields: 0, extras: 6000 }
    for (let i = 0; i < R0_CELLS; i++) l.plan(`c${i}`, { fixed: 30_000, want, near })
    // The world is mostly in view: the pool drops under what the nine spent (each 30k of its 36k grant)
    for (let i = 0; i < 60; i++) l.calibrate(85_000, 100_000)
    const pool = l.poolNow()
    expect(9 * 30_000).toBeGreaterThan(pool * 1.05)
    const again = l.overspent(() => 30_000)
    expect(again).toHaveLength(R0_CELLS)
    let sum = 0
    for (const k of again) {
      const b = l.plan(k, { fixed: 30_000, want, near })
      expect(b.total).toBeGreaterThanOrEqual(NEAR_MIN)
      expect(b.total).toBeLessThan(30_000)
      sum += b.total
    }
    // What the nine may spend now fits the pool; and none is named twice
    expect(sum).toBeLessThanOrEqual(pool + R0_CELLS)
    expect(l.overspent(() => 30_000)).toEqual([])
  })
})


describe('near cover (F1)', () => {
  it('keeps the verge cover (kit and flowers) up to its first share when the near grant is capped', () => {
    const want = { bld: 40_000, trees: 40_000, life: 0, fields: 0, extras: 0, cover: 4000 }
    const g = nearGrant(want, { ...want }, 12_000)
    expect(g.cover).toBe(4000)
    expect(g.cover).toBeLessThanOrEqual(Math.floor(12_000 * NEAR_COVER_FIRST))
    const huge = nearGrant({ ...want, cover: 15_000 }, { ...want, cover: 15_000 }, 12_000)
    expect(huge.cover).toBe(Math.floor(12_000 * NEAR_COVER_FIRST))
  })
})

describe('S2 per-tier caps', () => {
  it('rows: low and medium unchanged (the 300k low row is deferred), high 564k (S2b; 480k with ?w3dpop=off), epic 600k', () => {
    expect(capsFor('low')).toEqual({ cap: DRAWN_CAP, ceiling: DRAWN_CEILING })
    expect(capsFor('medium')).toEqual({ cap: DRAWN_CAP, ceiling: DRAWN_CEILING })
    expect(capsFor('high').cap).toBe(564_000)
    expect(capsFor('high', true, false).cap).toBe(480_000)
    expect(capsFor('epic').cap).toBe(600_000)
    for (const t of Object.keys(TIER_CAPS) as Array<keyof typeof TIER_CAPS>) expect(TIER_CAPS[t].ceiling).toBeGreaterThanOrEqual(TIER_CAPS[t].cap)
  })
  it('diet off gives today caps for every tier', () => {
    for (const t of Object.keys(TIER_CAPS) as Array<keyof typeof TIER_CAPS>) expect(capsFor(t, false).cap).toBe(DRAWN_CAP)
  })
  it('the ledger target follows its caps', () => {
    const a = new BudgetLedger()
    const b = new BudgetLedger()
    b.setCaps(capsFor('epic'))
    expect(b.cap).toBe(600_000)
    expect(a.cap).toBe(DRAWN_CAP)
  })
})

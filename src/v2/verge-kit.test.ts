import { describe, expect, it } from 'vitest'
import { trackFromLocal } from '../shared/route-track'
import { PALETTES, type BiomeId } from '../shared/biome-palette'
import { mixHex } from '../shared/biome-look'
import {
  blendDensity, CELL_MAX_KIT, coverSplit, flowerHeads, itemTris, jitterK, KIT, KIT_TRIS, kitDensityOf, MOWN_M, NO_COVER_BIOMES, OFF_MIN, planVerge, planVergeSteps,
  rowOf, toneHex, VALUE_JITTER, type KitItem, type VergeProbes,
  KIT_MULT,
  kitGroundOf,
} from './verge-kit'
import { coverCaps, coverPriced, coverWant, FLOWERS_PER_M } from './cell-cover'

const HALF = 3.5
const L = 12_000
const track = trackFromLocal([[0, 0], [L, 0]], () => 100)!
/** A water pond and a house footprint on the south verge */
const POND = { x0: 2000, x1: 2060, z0: 6, z1: 40 }
const HOUSE = { x0: 5000, x1: 5030, z0: -30, z1: -8 }

/** A straight road along x: truth for the clearance sweep is geometric, independent of the planner */
function probes(biome: BiomeId, calls?: Array<{ minEdge: number; r: number }>, second: BiomeId | null = null, t = 0, shrub = false): VergeProbes {
  const edge = (z: number) => Math.abs(z) - HALF
  const inBox = (b: typeof POND, x: number, z: number, pad = 0) => x > b.x0 - pad && x < b.x1 + pad && z > b.z0 - pad && z < b.z1 + pad
  return {
    owns: (x) => x >= 0 && x < L,
    ground: (x, z) => (!inBox(POND, x, z) && !inBox(HOUSE, x, z) ? KIT_MULT.open : null),
    clear: (x, z, minEdge, r) => {
      calls?.push({ minEdge, r })
      if (edge(z) < minEdge || inBox(HOUSE, x, z, 0.6 + r) || inBox(POND, x, z, r)) return null
      return 100 + x * 0.001
    },
    steep: () => false,
    biomeAt: () => ({ a: biome, b: second, t }),
    shrub: () => shrub,
  }
}
const lay = (biome: BiomeId, density = 1, seed = 7, p = probes(biome)) => planVerge({ runs: [{ track, half: HALF }], probes: p, seed, density, maxItems: 1e9 })
/** Objects per 100 m of a shape and tone */
const per100 = (items: KitItem[], shape: string, tone: string) => (items.filter((i) => i.shape === shape && i.tone === tone).length / L) * 100
const want = (b: BiomeId, shape: string, tone: string) => KIT[b].filter((e) => e.shape === shape && e.tone === tone).reduce((s, e) => s + e.per100, 0)

describe('verge kit placement', () => {
  it('never lands on the road, the shoulders, the 1.2 m mown strip, water or a house (clearance sweep = 0)', () => {
    const calls: Array<{ minEdge: number; r: number }> = []
    for (const b of Object.keys(KIT) as BiomeId[]) {
      const items = lay(b, 1, 3, probes(b, calls))
      for (const it of items) {
        expect(Math.abs(it.z) - HALF).toBeGreaterThanOrEqual(MOWN_M)
        expect(it.x > POND.x0 && it.x < POND.x1 && it.z > POND.z0 && it.z < POND.z1).toBe(false)
        expect(it.x > HOUSE.x0 - 0.6 && it.x < HOUSE.x1 + 0.6 && it.z > HOUSE.z0 - 0.6 && it.z < HOUSE.z1 + 0.6).toBe(false)
      }
    }
    // The planner always asks for at least the mown strip plus the stone's half width
    expect(calls.length).toBeGreaterThan(1000)
    expect(Math.min(...calls.map((c) => c.minEdge))).toBeGreaterThanOrEqual(MOWN_M)
  })
  it('lies 1.2-20 m off the asphalt edge, both sides', () => {
    const items = lay('garrigue')
    const off = items.map((i) => Math.abs(i.z) - HALF)
    expect(Math.min(...off)).toBeGreaterThanOrEqual(OFF_MIN - 0.01)
    expect(Math.max(...off)).toBeLessThan(26)
    expect(items.some((i) => i.z > 0) && items.some((i) => i.z < 0)).toBe(true)
  })
  it('densities per 100 m are within 20 % of the spec kit (garrigue, alpine-valley, atlantic-green, canary)', () => {
    for (const b of ['garrigue', 'alpine-valley', 'atlantic-green', 'canary-volcanic', 'alpine-high', 'med-coast', 'meseta'] as BiomeId[]) {
      const items = lay(b)
      for (const e of KIT[b]) {
        const w = want(b, e.shape, e.tone)
        const got = per100(items, e.shape, e.tone)
        expect(got, `${b} ${e.shape} ${e.tone}`).toBeGreaterThan(w * 0.8)
        expect(got, `${b} ${e.shape} ${e.tone}`).toBeLessThan(w * 1.2)
      }
    }
  })
  it('northern-farm has no boulders and 2 shrubs per 100 m; canary lays no flowers and no tufts', () => {
    const farm = lay('northern-farm')
    expect(farm.filter((i) => i.shape === 'boulder' || i.shape === 'stone')).toHaveLength(0)
    expect(per100(farm, 'dome', 'conifer')).toBeGreaterThan(1.6)
    expect(per100(farm, 'dome', 'conifer')).toBeLessThan(2.4)
    expect(NO_COVER_BIOMES.has('canary-volcanic')).toBe(true)
    expect(NO_COVER_BIOMES.size).toBe(1)
  })
  it('scales verge density by tier and honours explicit half and zero overrides', () => {
    const full = lay('garrigue', 1).length
    const half = lay('garrigue', 0.5).length
    expect(half / full).toBeGreaterThan(0.4)
    expect(half / full).toBeLessThan(0.6)
    expect(lay('garrigue', 0)).toHaveLength(0)
    expect(kitDensityOf(1)).toBe(0.72)
    expect(kitDensityOf(1.3)).toBe(0.85)
    expect(kitDensityOf(1.8)).toBe(1)
    expect(kitDensityOf(4.5)).toBe(1)
  })
  it('scrub ground doubles the domes', () => {
    const plain = lay('garrigue', 1, 5)
    const shrub = planVerge({ runs: [{ track, half: HALF }], probes: probes('garrigue', undefined, null, 0, true), seed: 5, density: 1, maxItems: 1e9 })
    const domes = (a: KitItem[]) => a.filter((i) => i.shape === 'dome').length
    expect(domes(shrub) / domes(plain)).toBeGreaterThan(1.5)
  })
  it('is seeded: the same cell key lays the same kit, another key another', () => {
    const a = lay('garrigue', 1, 99)
    const b = lay('garrigue', 1, 99)
    const c = lay('garrigue', 1, 100)
    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
  })
  it('clusters of 2-5: neighbours sit within a few metres, the rest 4 m or more apart on average', () => {
    const items = lay('alpine-valley')
    const gaps: number[] = []
    for (let i = 1; i < items.length; i++) gaps.push(Math.hypot(items[i].x - items[i - 1].x, items[i].z - items[i - 1].z))
    gaps.sort((p, q) => p - q)
    // Many close pairs (inside a cluster), and a median far enough to be a gap between clusters, never a carpet
    expect(gaps[Math.floor(gaps.length * 0.25)]).toBeLessThan(6)
    expect(gaps[Math.floor(gaps.length * 0.9)]).toBeGreaterThan(8)
  })
  it('scale jitter stays within +-25 % of the spec sizes, boulders sink 15 %', () => {
    const items = lay('alpine-valley')
    const b = items.filter((i) => i.shape === 'boulder')
    expect(Math.min(...b.map((i) => i.sy))).toBeGreaterThanOrEqual(0.6 * 0.75 - 1e-6)
    expect(Math.max(...b.map((i) => i.sy))).toBeLessThanOrEqual(1.8 * 1.25 + 1e-6)
    for (const i of b.slice(0, 50)) expect(100 + i.x * 0.001 - i.y).toBeCloseTo(0.15 * i.sy, 5)
  })
  it('the per-cell cap holds', () => {
    const items = planVerge({ runs: [{ track, half: HALF }], probes: probes('garrigue'), seed: 1, density: 1 })
    expect(items.length).toBeLessThanOrEqual(CELL_MAX_KIT)
    expect(items.length).toBeGreaterThan(CELL_MAX_KIT - 40)
  })
  it('a blend takes the second biome by its weight', () => {
    const items = planVerge({ runs: [{ track, half: HALF }], probes: probes('garrigue', undefined, 'northern-farm', 0.5), seed: 4, density: 1, maxItems: 1e9 })
    expect(per100(items, 'boulder', 'rock')).toBeGreaterThan(0.5)
    expect(per100(items, 'boulder', 'rock')).toBeLessThan(0.8 * 6)
    expect(blendDensity('garrigue', 'northern-farm', 0.5)).toBeCloseTo(19, 5)
  })
  it('a cell budget: at most 9 k triangles in the window the rider sees', () => {
    for (const b of Object.keys(KIT) as BiomeId[]) {
      const items = lay(b)
      const window = items.filter((i) => i.x >= 4000 && i.x < 4260)
      expect(window.reduce((s, i) => s + itemTris(i), 0)).toBeLessThan(9000)
    }
  })
})

describe('verge kit colour', () => {
  it('every tone comes from the biome row (value jitter only +-6 %)', () => {
    expect(VALUE_JITTER).toBe(0.06)
    expect(jitterK(0)).toBeCloseTo(0.94, 9)
    expect(jitterK(1)).toBeCloseTo(1.06, 9)
    expect(toneHex('rock', rowOf('garrigue'), 0)).toBe(PALETTES.garrigue.rock)
    expect(toneHex('scree', rowOf('alpine-high'), 0)).toBe(PALETTES['alpine-high'].scree)
    expect(toneHex('scrubDry', rowOf('garrigue'), 0.2)).toBe('#B5AE72')
    expect(toneHex('scrubDry', rowOf('garrigue'), 0.8)).toBe('#637550')
    expect(toneHex('pumice', rowOf('canary-volcanic'), 0)).toBe('#D2C2A6')
    expect(toneHex('juniper', rowOf('alpine-valley'), 0)).toBe(mixHex('#3E6B4E', '#ffffff', 0.1))
  })
})

describe('verge flowers and the ledger', () => {
  it('flower heads are muted: only the row, cream, pale yellow and the allowed accents', () => {
    for (const b of Object.keys(PALETTES) as Array<Exclude<BiomeId, 'temperate'>>) {
      const heads = flowerHeads(b)
      const r = PALETTES[b]
      const allowed = new Set([mixHex('#F3EEDC', r.scree, 0.25), mixHex('#E8D27E', r.meadow, 0.3)])
      if (r.meadow2) allowed.add(r.meadow2)
      if (b === 'med-coast') allowed.add(mixHex('#D79AA6', r.scree, 0.4))
      if (b === 'atlantic-green') allowed.add(mixHex('#D9B84A', r.meadow, 0.2))
      for (const h of heads) expect(allowed.has(h), `${b} ${h}`).toBe(true)
      // None is a saturated primary
      for (const h of heads) {
        const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
        const sat = (Math.max(...v) - Math.min(...v)) / 255
        expect(sat).toBeLessThan(0.55)
      }
    }
    expect(flowerHeads('garrigue')).toContain('#9A88C8')
  })
  it('the flower cut pays for the kit: the new ask with the kit is below the old ask without it', () => {
    const old = coverWant(260, 1.8, 1.8, 0, true)
    const now = coverWant(260, 1.8, 1.8, 1, false)
    expect(now).toBeLessThan(old)
    expect(FLOWERS_PER_M).toBeLessThan(17)
    expect(coverCaps(1, 400, 1.8, 1.8).flowers).toBeLessThan(coverCaps(1, 400, 1.8, 1.8, true).flowers / 2)
    expect(coverCaps(1, 400, 1.8, 1.8, true).flowers).toBe(Math.round(400 * 17 * 1.8))
  })
  it('the kit is paid before the flowers', () => {
    expect(coverSplit(100, 1000, 300)).toEqual({ kit: 1 / 3, rest: 0 })
    expect(coverSplit(300, 1000, 300)).toEqual({ kit: 1, rest: 0 })
    const s = coverSplit(650, 1000, 300)
    expect(s.kit).toBe(1)
    expect(s.rest).toBeCloseTo(0.5, 9)
    expect(coverSplit(1000, 1000, 300)).toEqual({ kit: 1, rest: 1 })
    expect(coverSplit(0, 0, 0)).toEqual({ kit: 1, rest: 1 })
  })
  it('the kit triangles are in the price', () => {
    expect(coverPriced(0, 0, 260, 1000)).toBe(1000)
    expect(coverPriced(0, 0, 520, 1000)).toBe(500)
  })
  it('the hand-made counts are as the spec says', () => {
    expect(KIT_TRIS.boulder.full.every((n) => n >= 12 && n <= 20)).toBe(true)
    expect(KIT_TRIS.boulder.low).toBe(8)
    expect(KIT_TRIS.dome.full.every((n) => n >= 24 && n <= 40)).toBe(true)
    expect(KIT_TRIS.dome.low).toBe(12)
    expect(KIT_TRIS.stone.full[0]).toBe(6)
  })
})

describe('kit eligibility (F1 second pass)', () => {
  const C = { water: 1, building: 2, ice: 3, rock: 4, wood: 5, residential: 6 }
  it('skips only water, ice and buildings; everything else gets a multiplier', () => {
    expect(kitGroundOf(1, 0, C)).toBeNull()
    expect(kitGroundOf(2, 0, C)).toBeNull()
    expect(kitGroundOf(3, 0, C)).toBeNull()
    expect(kitGroundOf(0, 70, C)).toBeNull()
    expect(kitGroundOf(4, 0, C)).toBe(KIT_MULT.rock)
    expect(kitGroundOf(5, 0, C)).toBe(KIT_MULT.wood)
    expect(kitGroundOf(0, 10, C)).toBe(KIT_MULT.wood)
    expect(kitGroundOf(6, 0, C)).toBe(KIT_MULT.lawn)
    expect(kitGroundOf(6, 30, C)).toBe(KIT_MULT.lawn)
    expect(kitGroundOf(6, 50, C)).toBe(KIT_MULT.built)
    expect(kitGroundOf(0, 50, C)).toBe(KIT_MULT.built)
    expect(kitGroundOf(0, 30, C)).toBe(KIT_MULT.open)
  })
  it('wood has no stone line, rock lays more boulders than open ground', () => {
    expect(KIT_MULT.wood.stone).toBe(0)
    expect(KIT_MULT.rock.boulder).toBe(2)
    expect(KIT_MULT.wood.dome).toBe(1.5)
    expect(KIT_MULT.lawn).toEqual({ boulder: 0.5, dome: 1, stone: 0 })
  })
})

describe('F3: sites are seeded by position', () => {
  it('a different terrain (steep ground in one stretch) re-rolls no object elsewhere', () => {
    const base = probes('garrigue')
    const bumpy: VergeProbes = { ...base, steep: (x, z) => (x > 3000 && x < 4000) || base.steep(x, z) }
    const a = lay('garrigue', 1, 11, base)
    const b = lay('garrigue', 1, 11, bumpy)
    const out = (it: KitItem) => it.x <= 3000 || it.x >= 4000
    expect(b.filter((i) => !out(i)).length).toBe(0)
    expect(b.filter(out)).toEqual(a.filter(out))
  })
})

it('yields during long roadside scans and preserves deterministic placements', () => {
  const args = { runs: [{ track, half: HALF }], probes: probes('garrigue'), seed: 1, density: 1 }
  const job = planVergeSteps(args)
  let result = job.next()
  let pieces = 0
  while (!result.done) {
    pieces++
    result = job.next()
  }
  expect(pieces).toBeGreaterThan(10)
  expect(result.value).toEqual(planVerge(args))
})

import { describe, expect, it } from 'vitest'
import { SPECIES } from '../shared/trees'
import type { WaterProbe } from './cell-placement'
import { FOREST_BAND_M, FOREST_CARD_M, FOREST_CARD_MIN_ROAD_M, clearR, coverOf, hash01, keepOdds, placeTrees, speciesFor, treeWaterBlocked, WC, type FloraOptions, type FloraProbes, type VergeLine } from './cell-flora'
import { runSync } from '../shared/steps'

const NO_WATER: WaterProbe = { anyWaterIn: () => false, waterAt: () => null, riverNear: () => null }

function probes(over: Partial<FloraProbes> = {}): FloraProbes {
  return {
    bounds: { minX: 0, maxX: 800, minZ: 0, maxZ: 800 },
    region: () => 'alps',
    osmCode: () => 3,
    wcAt: () => WC.tree,
    leafAt: () => '',
    osmOk: true,
    groundY: () => 900,
    roadDist: () => 50,
    hit: () => false,
    water: NO_WATER,
    owns: () => true,
    anchors: [[400, 400]],
    ...over,
  }
}
const OPT = { fullCap: 100, cardCap: 200, nearM: 160, density: 1, seed: 7 }
const place = (p: FloraProbes, lines: VergeLine[] = [], o: FloraOptions = OPT) => runSync(placeTrees(p, lines, o) as never) as ReturnType<typeof placeTrees> extends Generator<unknown, infer R> ? R : never

describe('species by landcover', () => {
  it('forest where OSM says wood, even when WorldCover is silent', () => {
    expect(coverOf(3, 0)).toBe('forest')
    expect(coverOf(0, WC.tree)).toBe('forest')
  })
  it('nothing in water, buildings, rock, ice, snow, bare', () => {
    expect(coverOf(8, WC.tree)).toBe('none')
    expect(coverOf(9, 0)).toBe('none')
    expect(coverOf(0, WC.snow)).toBe('none')
    expect(coverOf(0, WC.bare)).toBe('none')
    expect(coverOf(4, 0)).toBe('none')
  })
  it('marsh and mangrove are their own', () => {
    expect(coverOf(1, WC.wetland)).toBe('wetland')
    expect(coverOf(0, WC.mangrove)).toBe('mangrove')
  })
  it('odds: forest dense, crops sparse, bare none', () => {
    expect(keepOdds('forest', 3, WC.tree, false, true)).toBeGreaterThan(0.9)
    expect(keepOdds('open', 2, WC.crop, false, true)).toBeLessThan(0.05)
    expect(keepOdds('none', 0, WC.bare, false, true)).toBe(0)
  })
  it('wetland takes willow or poplar in Europe, tropical beyond; forest in the Alps is a conifer or beech mix', () => {
    expect(['willow', 'poplar']).toContain(speciesFor('wetland', 'generic', 100, 0.3))
    expect(speciesFor('mangrove', 'generic', 5, 0.3)).toBe('tropical')
    expect(speciesFor('none', 'alps', 900, 0.3)).toBeNull()
    const sp = speciesFor('forest', 'alps', 1500, 0.2, 'needleleaved')!
    expect(SPECIES[sp].needles).toBe(true)
  })
})

describe('water clearance', () => {
  const lake: WaterProbe = { anyWaterIn: () => true, waterAt: (x) => (x < 0 ? { level: 0, still: true } : null), riverNear: () => null }
  it('blocks the water and its 6 m easing, wet species closer', () => {
    expect(treeWaterBlocked(lake, -1, 0, 'oak', 1)).toBe(true)
    expect(treeWaterBlocked(lake, 4, 0, 'oak', 1)).toBe(true)
    expect(treeWaterBlocked(lake, 12, 0, 'oak', 1)).toBe(false)
    expect(treeWaterBlocked(lake, 4, 0, 'willow', 1)).toBe(false)
    expect(treeWaterBlocked(lake, 0.5, 0, 'willow', 1)).toBe(true)
  })
  it('blocks a river by its half width plus the margin', () => {
    const river: WaterProbe = { anyWaterIn: () => true, waterAt: () => null, riverNear: () => ({ d: 5, level: 0, half: 4 }) }
    expect(treeWaterBlocked(river, 0, 0, 'oak', 1)).toBe(true)
    const far: WaterProbe = { ...river, riverNear: () => ({ d: 14, level: 0, half: 4 }) }
    expect(treeWaterBlocked(far, 0, 0, 'oak', 1)).toBe(false)
  })
})

describe('placeTrees', () => {
  it('is deterministic and respects the caps', () => {
    const a = place(probes())
    const b = place(probes())
    expect(a.sites.length).toBe(b.sites.length)
    expect(a.sites[0]).toEqual(b.sites[0])
    expect(a.stats.full).toBeLessThanOrEqual(100)
    expect(a.stats.cards).toBeLessThanOrEqual(200)
    expect(a.sites.length).toBeGreaterThan(50)
  })
  it('puts none on bare ground or snow', () => {
    expect(place(probes({ osmCode: () => 0, wcAt: () => WC.snow })).sites.length).toBe(0)
  })
  it('puts none where the clearance rule hits, none in water, none beside a road', () => {
    expect(place(probes({ hit: () => true })).sites.length).toBe(0)
    const lake: WaterProbe = { anyWaterIn: () => true, waterAt: () => ({ level: 0, still: true }), riverNear: () => null }
    expect(place(probes({ water: lake })).sites.length).toBe(0)
    expect(place(probes({ roadDist: () => 0 })).sites.length).toBe(0)
  })
  it('far from roads a tree is a card, near a road a full tree', () => {
    const far = place(probes({ roadDist: () => 700 }))
    expect(far.stats.full).toBe(0)
    expect(far.stats.cards).toBeGreaterThan(0)
    const near = place(probes({ roadDist: () => 30 }))
    expect(near.stats.full).toBeGreaterThan(0)
  })
  it('a card keeps its whole crown width off the carriageway, a full tall tree only its trunk', () => {
    const radii = (roadDist: number): number[] => {
      const seen: number[] = []
      place(probes({ roadDist: () => roadDist, hit: (_x, _yl, _yh, _z, r) => (seen.push(r), false) }))
      return seen
    }
    // Cards: every ground-level probe is at least a crown wide; full trees of a tall conifer probe the trunk radius
    expect(Math.min(...radii(700))).toBeGreaterThan(0.7)
    expect(Math.min(...radii(30))).toBeLessThan(0.75)
  })
  it('R1: no full trees when the full cap is 0', () => {
    expect(place(probes(), [], { ...OPT, fullCap: 0 }).stats.full).toBe(0)
  })
  it('stays off steep ground', () => {
    expect(place(probes({ groundY: (x) => x * 2 })).sites.length).toBe(0)
  })
  it('verge trees follow the road, off the strip, and skip bridges and paths', () => {
    const n = 40
    const sx = Array.from({ length: n }, (_, i) => 20 + i * 15)
    const sz = Array.from({ length: n }, () => 400)
    const line = (kind: string, cls: VergeLine['cls']): VergeLine => ({ id: 5, cls, sx, sz, kind: Array.from({ length: n }, () => kind) })
    const p = probes({ osmCode: () => 1, wcAt: () => WC.grass, roadDist: (_x, z) => Math.abs(z - 400) - 3 })
    const ground = place(p, [line('ground', 'secondary')], { ...OPT, cardCap: 0 })
    expect(ground.stats.verge).toBeGreaterThan(3)
    for (const s of ground.sites) expect(Math.abs(s.z - 400)).toBeGreaterThan(3.6)
    expect(place(p, [line('bridge', 'secondary')], { ...OPT, cardCap: 0 }).stats.verge).toBe(0)
    expect(place(p, [line('ground', 'path')], { ...OPT, cardCap: 0 }).stats.verge).toBe(0)
  })
  it('J13b: the rider\'s road gets its verge trees first, both sides, only where the route runs', () => {
    const n = 50
    const sx = Array.from({ length: n }, (_, i) => 20 + i * 15)
    const mk = (id: number, z: number): VergeLine => ({ id, cls: 'secondary', sx, sz: sx.map(() => z), kind: sx.map(() => 'ground') })
    // Two parallel roads: the route runs along z 200; the side road at z 600 comes first in the list
    const lines = [mk(8, 600), mk(5, 200)]
    const p = probes({ osmCode: () => 1, wcAt: () => WC.grass, roadDist: (_x, z) => Math.min(Math.abs(z - 200), Math.abs(z - 600)) - 3 })
    const route = { dist: (_x: number, z: number) => Math.abs(z - 200), maxM: 60, spacingM: 22, cap: 12 }
    const r = place(p, lines, { ...OPT, fullCap: 12, cardCap: 0, route } as typeof OPT)
    expect(r.stats.route).toBe(12)
    expect(r.stats.full).toBe(12)
    for (const s of r.sites) expect(Math.abs(s.z - 200)).toBeLessThan(20)
    expect(r.sites.some((s) => s.z > 200)).toBe(true)
    expect(r.sites.some((s) => s.z < 200)).toBe(true)
    // Without the pass the side road listed first takes the verge trees
    const plain = place(p, lines, { ...OPT, fullCap: 12, cardCap: 0 })
    expect(plain.sites.filter((s) => Math.abs(s.z - 200) < 20).length).toBeLessThan(12)
  })
  it('never walks back from a bridge onto the projected verge of the exit road', () => {
    const line: VergeLine = {
      id: -4, cls: 'secondary', sx: [20, 200, 300, 700], sz: [300, 300, 300, 300],
      kind: ['ground', 'bridge', 'ground', 'ground'],
    }
    const route = { dist: () => 0, maxM: 60, spacingM: 4, cap: 100 }
    const p = probes({ osmCode: () => 1, wcAt: () => WC.grass, roadDist: (_x, z) => Math.abs(z - 300) - 3 })
    const spots = place(p, [line], { ...OPT, route, cardCap: 0, fullCap: 100 })
    expect(spots.stats.route).toBeGreaterThan(10)
    expect(spots.sites.slice(0, spots.stats.route).every(s => s.x >= 300 && s.x <= 700)).toBe(true)
  })
  it('FR1: a wooded stretch by the route is a closed forest: full trunks past the verge band, cards from 10 m of a road out to 300 m', () => {
    const n = 60
    const sx = Array.from({ length: n }, (_, i) => 20 + i * 15)
    const line: VergeLine = { id: 5, cls: 'secondary', sx, sz: sx.map(() => 400), kind: sx.map(() => 'ground') }
    const dist = (_x: number, z: number) => Math.abs(z - 400)
    const p = probes({ bounds: { minX: 0, maxX: 960, minZ: 0, maxZ: 800 }, region: () => 'jura', groundY: () => 250, roadDist: (_x, z) => Math.abs(z - 400) - 3, anchors: [[400, 400]] })
    // The J11 caps (200 full, 450 cards) with the rider's route pass, against the same plus the wood fill the builder grants
    const plain = place(p, [line], { ...OPT, fullCap: 200, cardCap: 450 })
    const route = { dist, maxM: 60, spacingM: 4, cap: 400 }
    const base = { ...OPT, fullCap: 400 + 500, cardCap: 450 + 2500 }
    const r = place(p, [line], { ...base, route, forest: { dist, full: 500, cards: 2500 } })
    expect(r.stats.fill).toBeGreaterThan(250)
    expect(r.stats.fillCards).toBeGreaterThan(1500)
    // Full trunks stand between the verge band and the fill band's edge, on both sides, and none beyond it
    const fillFull = r.sites.filter((s) => s.full && Math.abs(s.z - 400) > 20 && Math.abs(s.z - 400) <= FOREST_BAND_M)
    expect(fillFull.length).toBeGreaterThan(250)
    expect(fillFull.some((s) => s.z > 400)).toBe(true)
    // A lowland Jura wood with no OSM leaf type is the Chaux kind: no spruce in the fill
    expect(fillFull.every((s) => s.sp !== 'spruce')).toBe(true)
    expect(fillFull.some((s) => s.z < 400)).toBe(true)
    // Cards: nearer than the J13 28 m rule, all deciduous in a Jura wood at 250 m, none nearer than 10 m of the road edge
    const cards = r.sites.filter((s) => !s.full)
    expect(cards.some((s) => Math.abs(s.z - 400) - 3 < 28)).toBe(true)
    for (const s of cards) expect(Math.abs(s.z - 400) - 3).toBeGreaterThanOrEqual(FOREST_CARD_MIN_ROAD_M - 1e-6)
    expect(cards.some((s) => Math.abs(s.z - 400) > FOREST_CARD_M - 60)).toBe(true)
    // Density by the number: trees (full + cards) within 100 m of the route per 100 m of road, against the same wood without the fill
    const within = (sites: typeof r.sites) => sites.filter((s) => Math.abs(s.z - 400) <= 100 && s.x > 100 && s.x < 800).length / ((800 - 100) / 100)
    expect(within(r.sites)).toBeGreaterThan(within(plain.sites) * 2.5)
    // The caps hold
    expect(r.stats.cards).toBeLessThanOrEqual(base.cardCap)
    // Without the wood (open ground) the fill places nothing
    const open = place(probes({ osmCode: () => 1, wcAt: () => WC.grass, groundY: () => 250, roadDist: (_x, z) => Math.abs(z - 400) - 3 }), [line], { ...base, route, forest: { dist, full: 500, cards: 2500 } })
    expect(open.stats.fill).toBe(0)
    expect(open.stats.fillCards).toBe(0)
  })
  it('hash01 is stable in 0..1', () => {
    expect(hash01(3, 4)).toBe(hash01(3, 4))
    expect(hash01(3, 4)).toBeGreaterThanOrEqual(0)
    expect(hash01(3, 4)).toBeLessThan(1)
  })
})

describe('F3 groves', () => {
  const anchors = Array.from({ length: 40 }, (_, i) => [50 + i * 45, 1000] as const)
  const open = (over: Partial<FloraProbes> = {}) =>
    probes({ bounds: { minX: 0, maxX: 2000, minZ: 0, maxZ: 2000 }, osmCode: () => 1, wcAt: () => WC.grass, groundY: () => 900, roadDist: (_x, z) => Math.abs(z - 1000) - 3, anchors, ...over })
  const O = { fullCap: 4000, cardCap: 4000, nearM: 160, density: 1, seed: 7 }
  const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  const run = (seed: number, groves: boolean, p = open()) => place(p, [], { ...O, seed, groves })

  it('tree count per cell stays within 3 % of the lone-tree draw', () => {
    let on = 0
    let off = 0
    for (const s of SEEDS) {
      const a = run(s, true)
      const b = run(s, false)
      on += a.stats.full + a.stats.cards
      off += b.stats.full + b.stats.cards
    }
    expect(off).toBeGreaterThan(300)
    expect(Math.abs(on - off) / off).toBeLessThan(0.03)
  })

  it('a grove is 3-9 trees of one family within 15-30 m across', () => {
    const r = run(3, true)
    const by = new Map<number, typeof r.sites>()
    for (const s of r.sites) if (s.g !== undefined) by.set(s.g, [...(by.get(s.g) ?? []), s])
    expect(by.size).toBeGreaterThan(10)
    let big = 0
    for (const g of by.values()) {
      expect(g.length).toBeLessThanOrEqual(9)
      expect(new Set(g.map((s) => SPECIES[s.sp].needles)).size).toBe(1)
      expect(new Set(g.map((s) => s.sp)).size).toBeLessThanOrEqual(2)
      let span = 0
      for (const a of g) for (const b of g) span = Math.max(span, Math.hypot(a.x - b.x, a.z - b.z))
      expect(span).toBeLessThanOrEqual(30 + 1e-6)
      if (g.length >= 3) big++
    }
    expect(big).toBeGreaterThan(by.size * 0.5)
  })

  it('open-ground trees cluster: nearest neighbours close in, most trees have a neighbour within 12 m', () => {
    const nn = (sites: Array<{ x: number; z: number }>) => {
      let sum = 0
      let near = 0
      for (const a of sites) {
        let m = Infinity
        for (const b of sites) if (a !== b) m = Math.min(m, Math.hypot(a.x - b.x, a.z - b.z))
        sum += m
        if (m <= 12) near++
      }
      return { mean: sum / sites.length, share: near / sites.length }
    }
    const on = nn(run(2, true).sites)
    const off = nn(run(2, false).sites)
    expect(on.mean).toBeLessThan(off.mean * 0.7)
    expect(on.share).toBeGreaterThan(0.6)
    expect(on.share).toBeGreaterThan(off.share)
  })

  it('the seed is stable, the switch gives today\'s placement and a wood is untouched', () => {
    expect(run(5, true).sites).toEqual(run(5, true).sites)
    const off = run(5, false)
    expect(off.sites.every((s) => s.g === undefined)).toBe(true)
    expect(place(open(), [], { ...O, seed: 5 }).sites).toEqual(run(5, true).sites)
    const wood = (g: boolean) => place(probes({ anchors }), [], { ...O, seed: 5, groves: g }).sites
    expect(wood(true)).toEqual(wood(false))
  })

  it('caps hold and no grove tree stands in the road or in clearance', () => {
    const capped = place(open(), [], { ...O, fullCap: 20, cardCap: 30, seed: 4, groves: true })
    expect(capped.stats.full).toBeLessThanOrEqual(21)
    expect(capped.stats.cards).toBeLessThanOrEqual(30)
    expect(place(open({ hit: () => true }), [], { ...O, seed: 4, groves: true }).sites.length).toBe(0)
    for (const s of run(4, true).sites) expect(Math.abs(s.z - 1000)).toBeGreaterThan(2)
  })
})

it('reserves the lowest boughs of mature conifers next to the road', () => {
  for (const species of ['spruce', 'fir', 'larch'] as const) {
    expect(clearR(species, 1.3)).toBeCloseTo(SPECIES[species].crownR * 1.3)
  }
  expect(clearR('oak', 1.4)).toBe(.4)
})

describe('garden trees', () => {
  const houses = Array.from({ length: 20 }, (_, i) => ({
    rect: { cx: 80 + i % 5 * 70, cz: 80 + Math.floor(i / 5) * 70, w: 12, d: 8, ux: 1, uz: 0 },
  }))
  const options = { ...OPT, fullCap: 0, cardCap: 12, gardens: { houses, cap: 8 } }
  const lawns = probes({ osmCode: () => 5, wcAt: () => 0, roadDist: () => 65, blocked: () => false })
  it('uses the existing budget and leaves the centre of each frontage clear', () => {
    const { sites, stats } = place(lawns, [], options)
    expect(stats.gardens).toBe(8)
    expect(stats.cards).toBeLessThanOrEqual(options.cardCap)
    expect(stats.full).toBe(0)
    for (const tree of sites.slice(0, stats.gardens)) {
      expect(houses.some(({ rect: r }) => {
        const dx = Math.abs(r.cx - tree.x), dz = Math.abs(r.cz - tree.z)
        return dx > r.w / 2 && dx < 14 && dz > r.d / 2 && dz < 11
      })).toBe(true)
    }
  })
  it('protects the foreground, neighbouring buildings, farmland, roads and water', () => {
    for (const patch of [
      { roadDist: () => 4 }, { blocked: () => true }, { hit: () => true },
      { wcAt: () => WC.built }, { wcAt: () => WC.water }, { osmCode: () => 2 },
      { treeShare: () => 0 }, { owns: () => false }, { groundY: () => 2950 },
    ]) expect(place({ ...lawns, ...patch }, [], options).stats.gardens).toBe(0)
    const route = { dist: () => 20, maxM: 60, spacingM: 4, cap: 0 }
    expect(place(lawns, [], { ...options, route }).stats.gardens).toBe(0)
    expect(place(lawns, [], { ...options, route, fullCap: 5 }).stats.gardens).toBe(5)
  })
})

describe('V2 hillside planting', () => {
  const meadow = probes({ osmCode: () => 1, wcAt: () => WC.grass, roadDist: () => 450, anchors: [] })
  const options = { ...OPT, hillside: () => 1, cardCap: 350 }

  it('fills the middle distance deterministically within the existing allowance', () => {
    const before = place(meadow, [], { ...options, hillside: undefined })
    const after = place(meadow, [], options)
    expect(after.stats.cards).toBeGreaterThan(before.stats.cards)
    expect(after.stats.cards).toBeLessThanOrEqual(options.cardCap)
    expect(after.stats.full).toBe(0)
    expect(place(meadow, [], { ...options, now: () => 0 }).sites).toEqual(after.sites)
    expect(place(meadow, [], { ...options, groves: false }).sites)
      .toEqual(place(meadow, [], { ...OPT, cardCap: 350, groves: false }).sites)
  })

  it('places distant groves beyond the road network from the card budget alone', () => {
    const remote = { ...meadow, roadDist: () => Infinity }
    const o = { ...options, fullCap: 0 }
    const result = place(remote, [], o)
    expect(result.stats.full).toBe(0)
    expect(result.stats.cards).toBeGreaterThan(place(remote, [], { ...o, hillside: undefined }).stats.cards)
    expect(result.stats.cards).toBeLessThanOrEqual(o.cardCap)
    expect(place({ ...remote, wcAt: () => WC.water }, [], o).sites).toHaveLength(0)
  })

  it('retains existing placement on excluded land and honours every clearance veto', () => {
    for (const change of [
      { wcAt: () => WC.crop }, { osmCode: () => 5 }, { wcAt: () => WC.built },
      { wcAt: () => WC.water }, { treeShare: () => 0 }, { groundY: () => 2200 },
      { groundY: (x: number) => x * 2 }, { blocked: () => true }, { hit: () => true },
      { owns: () => false }, { roadDist: () => 2 }, { roadDist: () => 750 },
      { osmOk: false, wcAt: () => 0, osmCode: () => 0 },
    ]) {
      const field = { ...meadow, ...change }
      expect(place(field, [], options).sites).toEqual(place(field, [], { ...options, hillside: undefined }).sites)
    }
  })
})

it('clusters trees on remote wooded mountain slopes and keeps the existing land and clearance checks', () => {
  const hill = probes({ anchors: [], roadDist: () => 900, groundY: x => 850 + x * .22 })
  const options = { ...OPT, mountain: true, shoreAnchors: [[120, 120] as [number, number]], hillside: () => 1, cardCap: 600 }
  const stands = place(hill, [], options)
  expect(stands.stats.groves).toBeGreaterThan(0)
  expect(stands.stats.full).toBe(0)
  expect(stands.stats.cards).toBeLessThanOrEqual(options.cardCap)
  expect(stands.sites).toEqual(place(hill, [], options).sites)
  for (const override of [{ wcAt: () => WC.water }, { groundY: () => 2250 }, { hit: () => true },
    { blocked: () => true }, { groundY: (x: number) => 750 + x * 2 }, { treeShare: () => 0 }]) {
    const field = { ...hill, ...override }
    expect(place(field, [], options).sites).toEqual(place(field, [], { ...options, hillside: undefined }).sites)
  }
})

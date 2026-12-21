import { describe, expect, it } from 'vitest'
import type { BiomeId } from '../shared/biome-palette'
import { BIOME_IDS } from '../shared/biome-palette'
import {
  canonicalRing, FAR_KINDS, GAP_MIN_M, kindOf, LINE_FAR_M, LINE_NEAR_M, LINE_REACH_M, LINE_TABLE, LineIndex, linesCapFor, planLines, planLineSteps, RUN_MAX_M, ringKey, trisPerM,
  type LinePolygon, type LineRun,
} from './field-lines'

const BOUNDS = { minX: 0, minZ: 0, maxX: 1700, maxZ: 1700 }
const CLIP = { minX: -500, minZ: -500, maxX: 2200, maxZ: 2200 }
/** A big rectangular field, ring closed */
const rect = (x0: number, z0: number, x1: number, z1: number): LinePolygon => ({ ring: [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]], holes: [], clip: CLIP })
const road = (_x: number, z: number) => Math.abs(z - 850)
const plan = (polys: LinePolygon[], biome: BiomeId, o: Partial<Parameters<typeof planLines>[0]> = {}): LineRun[] =>
  planLines({ polys, bounds: BOUNDS, roadDist: road, biomeAt: () => biome, ok: () => true, index: new LineIndex(), ...o })

describe('streaming field boundaries', () => {
  it('pauses inside a long edge and preserves the same gaps, order and holes after resuming', () => {
    const big = rect(10, 10, 1690, 1690)
    const hole = rect(100, 100, 1300, 1300)
    const polys = [{ ...big, holes: [hole.ring] }, hole]
    let samples = 0
    const index = new LineIndex()
    const steps = planLineSteps({ polys, bounds: BOUNDS, index, roadDist: () => { samples++; return 40 },
      biomeAt: () => 'garrigue', ok: () => true })
    let last = 0
    let pauses = 0
    for (;;) {
      const piece = steps.next()
      expect(samples - last).toBeLessThanOrEqual(64)
      last = samples
      if (piece.done) {
        expect(piece.value).toEqual(plan(polys, 'garrigue', { roadDist: () => 40 }))
        break
      }
      pauses++
    }
    expect(pauses).toBeGreaterThan(30)
  })

  it('can cancel the indexing of a long fence before reaching its far end', () => {
    const idx = new LineIndex()
    const steps = idx.addLineSteps([[0, 0], [3000, 0]])
    expect(steps.next().done).toBe(false)
    expect(idx.near(100, 0, 2)).toBe(true)
    expect(idx.near(2100, 0, 2)).toBe(false)
    steps.return()
    expect(idx.near(2100, 0, 2)).toBe(false)
  })
})

describe('field lines table (F4)', () => {
  it('every biome lays 40-70 % of its runs and has a kind', () => {
    for (const b of BIOME_IDS) {
      expect(LINE_TABLE[b].share).toBeGreaterThanOrEqual(0.4)
      expect(LINE_TABLE[b].share).toBeLessThanOrEqual(0.7)
      expect(LINE_TABLE[b].kinds.length).toBeGreaterThan(0)
    }
  })

  it('the line kind per biome matches the table', () => {
    const kinds = (b: BiomeId) => new Set(LINE_TABLE[b].kinds.map((k) => k.kind))
    for (const b of ['northern-farm', 'atlantic-green', 'temperate'] as BiomeId[]) expect(kinds(b).has('hedge')).toBe(true)
    expect([...kinds('northern-farm')]).toEqual(['hedge'])
    expect([...kinds('temperate')]).toEqual(['hedge'])
    expect(kinds('alpine-valley').has('fence')).toBe(true)
    expect(kinds('alpine-valley').has('wall')).toBe(true)
    expect([...kinds('alpine-high')]).toEqual(['stoneline'])
    expect([...kinds('garrigue')]).toEqual(['wall'])
    expect([...kinds('meseta')]).toEqual(['wall'])
    expect(kinds('med-coast').has('wall')).toBe(true)
    expect([...kinds('canary-volcanic')]).toEqual(['wall'])
    // Heights: hedges 1.2-2, garrigue walls 0.6-1.2, stone lines 0.2-0.5
    expect(LINE_TABLE.garrigue.kinds[0].h0).toBe(0.6)
    expect(LINE_TABLE.garrigue.kinds[0].h1).toBe(1.2)
    expect(LINE_TABLE['alpine-high'].kinds[0].h1).toBe(0.5)
    expect(kindOf('atlantic-green', 0).kind).toBe('hedge')
    expect(kindOf('atlantic-green', 0.99).kind).toBe('wall')
  })

  it('what the planner lays follows the table, whatever the field', () => {
    for (const b of BIOME_IDS) {
      const runs = plan([rect(100, 400, 1500, 1300)], b)
      expect(runs.length).toBeGreaterThan(0)
      const allowed = new Set(LINE_TABLE[b].kinds.map((k) => k.kind))
      for (const r of runs) {
        expect(allowed.has(r.kind)).toBe(true)
        expect(r.biome).toBe(b)
      }
    }
  })

  it('tris per cell: none on Low, 4k Medium, 8k High', () => {
    expect(linesCapFor(1)).toBe(0)
    expect(linesCapFor(1.3)).toBe(4000)
    expect(linesCapFor(1.8)).toBe(8000)
    expect(linesCapFor(5)).toBe(8000)
  })
})

describe('field line runs', () => {
  it('runs are 6-80 m, gaps between a ring\'s runs are at least 3 m, and the land is not all lined', () => {
    const runs = plan([rect(100, 400, 1500, 1300)], 'garrigue', { roadDist: () => 50 })
    expect(runs.length).toBeGreaterThan(10)
    for (const r of runs) {
      expect(r.len).toBeGreaterThanOrEqual(6)
      expect(r.len).toBeLessThanOrEqual(RUN_MAX_M + 1)
    }
    // Consecutive pieces of the one ring (same order as walked): a gap of at least GAP_MIN_M between the end of one and the start of the next
    for (let i = 1; i < runs.length; i++) {
      const a = runs[i - 1].pts[runs[i - 1].pts.length - 1]
      const b = runs[i].pts[0]
      const d = Math.hypot(a[0] - b[0], a[1] - b[1])
      if (d < 120) expect(d).toBeGreaterThanOrEqual(GAP_MIN_M - 1e-6)
    }
    const perimeter = 2 * (1400 + 900)
    const lined = runs.reduce((s, r) => s + r.len, 0)
    expect(lined / perimeter).toBeGreaterThan(0.2)
    expect(lined / perimeter).toBeLessThan(0.7)
  })

  it('the share of lined run metres is near the biome\'s share over many rings', () => {
    const polys: LinePolygon[] = []
    for (let i = 0; i < 20; i++) polys.push(rect(60 + i * 80, 100 + (i % 3) * 7, 120 + i * 80, 700 + (i % 5) * 11))
    const runs = plan(polys, 'northern-farm', { roadDist: () => 40 })
    const per = polys.reduce((s, p) => s + 2 * ((p.ring[1][0] - p.ring[0][0]) + (p.ring[2][1] - p.ring[1][1])), 0)
    const lined = runs.reduce((s, r) => s + r.len, 0)
    // Runs cover about 80 % of a ring (the gaps), times the biome's share
    expect(lined / per).toBeGreaterThan(0.2)
    expect(lined / per).toBeLessThan(0.45)
  })

  it('the seed is stable: same input, same runs; the ring written from another vertex or backwards gives the same runs', () => {
    const p = rect(100, 400, 1500, 1300)
    const a = plan([p], 'garrigue')
    const b = plan([p], 'garrigue')
    expect(b).toEqual(a)
    const rot: LinePolygon = { ...p, ring: [...p.ring.slice(2, 4), ...p.ring.slice(0, 2), p.ring[2]] }
    const back: LinePolygon = { ...p, ring: [...p.ring].reverse() }
    const keys = (r: LineRun[]) => r.map((x) => x.key).sort((m, n) => m - n)
    expect(keys(plan([rot], 'garrigue'))).toEqual(keys(a))
    expect(keys(plan([back], 'garrigue'))).toEqual(keys(a))
    expect(ringKey(canonicalRing(p.ring))).toBe(ringKey(canonicalRing(back.ring)))
  })

  it('two cells that share an edge draw it once: the pieces of each cell end at the cell\'s border and together cover the one cell\'s', () => {
    const p = rect(100, 400, 3200, 1300)
    const A = { minX: 0, minZ: 0, maxX: 1700, maxZ: 1700 }
    const B = { minX: 1700, minZ: 0, maxX: 3400, maxZ: 1700 }
    const ownsIn = (bb: typeof A) => (x: number, z: number) => x >= bb.minX && x < bb.maxX && z >= bb.minZ && z < bb.maxZ
    const metres = (bb: typeof A) => {
      const own = ownsIn(bb)
      let m = 0
      for (const r of plan([{ ...p, clip: { minX: -500, minZ: -500, maxX: 4000, maxZ: 2200 } }], 'garrigue', { bounds: bb })) {
        for (let i = 1; i < r.pts.length; i++) {
          const mx = (r.pts[i][0] + r.pts[i - 1][0]) / 2
          const mz = (r.pts[i][1] + r.pts[i - 1][1]) / 2
          if (own(mx, mz)) m += Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1])
        }
      }
      return m
    }
    const whole = metres({ minX: 0, minZ: 0, maxX: 3400, maxZ: 1700 })
    expect(Math.abs(metres(A) + metres(B) - whole)).toBeLessThan(8)
    expect(metres(A)).toBeGreaterThan(0)
    expect(metres(B)).toBeGreaterThan(0)
  })

  it('nothing nearer a lined thing than LINE_NEAR_M, nothing in water or where the cell refuses, none past 300 m of a road', () => {
    const idx = new LineIndex()
    const osm: Array<[number, number]> = [[100, 400], [1500, 400]]
    idx.addLine(osm)
    const wet = (x: number, z: number) => x > 700 && x < 900 && z > 1250
    const runs = plan([rect(100, 400, 1500, 1300)], 'garrigue', { index: idx, ok: (x, z) => !wet(x, z), roadDist: (_x, z) => Math.abs(z - 850) })
    expect(runs.length).toBeGreaterThan(0)
    for (const r of runs) {
      for (const [x, z] of r.pts) {
        expect(Math.abs(z - 400)).toBeGreaterThanOrEqual(LINE_NEAR_M - 0.2)
        expect(wet(x, z)).toBe(false)
        expect(Math.abs(z - 850)).toBeLessThanOrEqual(LINE_REACH_M)
        expect(Math.abs(z - 850) > LINE_FAR_M).toBe(r.far)
      }
    }
    // A road distance beyond the reach lays nothing
    expect(plan([rect(100, 400, 1500, 1300)], 'garrigue', { roadDist: () => 400 })).toHaveLength(0)
  })

  it('two polygons sharing an edge lay it once', () => {
    const a = rect(100, 400, 800, 1300)
    const b = rect(800, 400, 1500, 1300)
    const both = plan([a, b], 'garrigue', { roadDist: () => 60 })
    // Along x = 800 only one of the two lays a line over any stretch
    const onEdge = both.flatMap((r) => r.pts).filter(([x]) => Math.abs(x - 800) < 1.5)
    const distinctZ = new Set(onEdge.map(([, z]) => Math.round(z / 2)))
    expect(onEdge.length).toBeLessThanOrEqual(distinctZ.size * 1.5 + 2)
  })

  it('the S size starts past 150 m and costs less per metre', () => {
    const runs = plan([rect(100, 100, 1500, 1600)], 'northern-farm', { roadDist: (_x, z) => Math.abs(z - 850) })
    expect(runs.some((r) => r.far)).toBe(true)
    expect(runs.some((r) => !r.far)).toBe(true)
    for (const r of runs) expect(r.far).toBe(r.d > LINE_FAR_M)
    expect(trisPerM('hedge', true)).toBeLessThan(trisPerM('hedge', false))
    expect(trisPerM('wall', true)).toBeLessThan(trisPerM('wall', false))
  })
})

describe('S2 far kinds', () => {
  it('past LINE_FAR_M only hedges and walls stay; near runs are untouched', () => {
    const polys = [rect(100, 100, 1600, 1600)]
    for (const biome of ['alpine-valley', 'alpine-high', 'atlantic-green'] as BiomeId[]) {
      const all = plan(polys, biome)
      const diet = plan(polys, biome, { farKinds: FAR_KINDS })
      expect(all.some((r) => r.far)).toBe(true)
      expect(diet.filter((r) => r.far).every((r) => FAR_KINDS.has(r.kind))).toBe(true)
      expect(diet.filter((r) => !r.far).length).toBe(all.filter((r) => !r.far).length)
      expect(diet.length).toBeLessThanOrEqual(all.length)
    }
  })
  it('an alpine fence field loses its far runs and a hedge field keeps them', () => {
    const polys = [rect(100, 100, 1600, 1600)]
    expect(plan(polys, 'alpine-high', { farKinds: FAR_KINDS }).some((r) => r.far)).toBe(false)
    expect(plan(polys, 'temperate', { farKinds: FAR_KINDS }).some((r) => r.far)).toBe(true)
  })
})

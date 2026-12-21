import { describe, expect, it } from 'vitest'
import type { Track } from '../shared/route-track'
import type { FieldPolygon } from '../shared/fields'
import { CELL_MAX_GRASS, CELL_MAX_ROCKS, GRASS_REACH_M, grassWant, keepRocks, rockSites, stripCells, tuftSites, type RockSite } from './cell-epic'

/** A straight 400 m road along +x at z = 0 */
function straight(len = 400, step = 5): Track {
  const n = Math.floor(len / step) + 1
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    s[i] = i * step
    x[i] = i * step
  }
  return { n, s, x, z, y, baseAlt: 0, total: len } as unknown as Track
}

describe('tuftSites', () => {
  const road = [{ track: straight(), half: 3 }]
  // Houses: a built-up block 40 m wide beside the road
  const built = (x: number, z: number) => x > 100 && x < 140 && z > 0
  const ok = (x: number, z: number) => Math.abs(z) > 4.2 && !built(x, z)
  it('stays within reach of the road, off the corridor and off built ground', () => {
    const t = tuftSites(road, { density: 1, seed: 7, ok })
    expect(t.length).toBeGreaterThan(500)
    for (const p of t) {
      expect(Math.abs(p.z)).toBeGreaterThan(4.2)
      expect(Math.abs(p.z)).toBeLessThanOrEqual(3 + 0.9 + GRASS_REACH_M + 1e-6)
      expect(built(p.x, p.z)).toBe(false)
    }
  })
  it('is deterministic and capped', () => {
    const a = tuftSites(road, { density: 1, seed: 3, ok })
    const b = tuftSites(road, { density: 1, seed: 3, ok })
    expect(b).toEqual(a)
    expect(a.length).toBeLessThanOrEqual(grassWant(400, 1))
    expect(grassWant(1e6, 5)).toBe(CELL_MAX_GRASS)
    expect(tuftSites(road, { density: 0, seed: 3, ok })).toEqual([])
  })
})

describe('stripCells', () => {
  const field: FieldPolygon = { kind: 'farmland', ring: [[0, 20], [300, 20], [300, 160], [0, 160]], holes: [], clip: { minX: -1e5, minZ: -1e5, maxX: 1e5, maxZ: 1e5 } }
  // A road along z = 90 through the field
  const road = (_x: number, z: number) => Math.abs(z - 90) < 5
  it('alternates the slot across strips and keeps clear of the road', () => {
    const cells = stripCells(field, (x, z) => !road(x, z))
    expect(cells.length).toBeGreaterThan(20)
    const slots = new Set(cells.map((c) => c.slot))
    expect(slots).toEqual(new Set([0, 1]))
    // Neighbouring strips differ in slot
    const byStrip = new Map<number, number>()
    for (const c of cells) byStrip.set(c.strip, c.slot)
    for (const [k, v] of byStrip) if (byStrip.has(k + 1)) expect(byStrip.get(k + 1)).not.toBe(v)
    for (const c of cells) {
      for (const [x, z] of c.corners) expect(road(x, z)).toBe(false)
      expect(road(c.cx, c.cz)).toBe(false)
    }
  })
  it('lays nothing where nothing is ok', () => {
    expect(stripCells(field, () => false)).toEqual([])
  })
})

describe('rockSites', () => {
  // Two triangles: one flat, one a 70 degree wall
  const P = [0, 0, 0, 40, 0, 0, 0, 0, 40, 100, 0, 0, 100, 40, 0, 100, 0, 40]
  const I = [0, 2, 1, 3, 5, 4]
  const pr = { routeDist: () => 100, owns: () => true, rocky: () => false, groundY: (x: number) => (x > 90 ? x * 2.7 : 0), blocked: () => false }
  it('puts outcrops on steep faces only, and the cap keeps a stable subset', () => {
    const out: RockSite[] = []
    for (let seed = 0; seed < 400; seed++) rockSites(P, I, 0, I.length, pr, seed, out)
    expect(out.length).toBeGreaterThan(20)
    expect(out.every((r) => r.x > 90)).toBe(true)
    expect(keepRocks(out.slice(), CELL_MAX_ROCKS).length).toBe(Math.min(out.length, CELL_MAX_ROCKS))
    expect(keepRocks(out.slice(), 5)).toEqual(keepRocks(out.slice().reverse(), 5))
  })
  it('keeps off the route and off the blocked', () => {
    const out: RockSite[] = []
    for (let seed = 0; seed < 100; seed++) rockSites(P, I, 0, I.length, { ...pr, routeDist: () => 5 }, seed, out)
    for (let seed = 0; seed < 100; seed++) rockSites(P, I, 0, I.length, { ...pr, blocked: () => true }, seed, out)
    expect(out).toEqual([])
  })
})

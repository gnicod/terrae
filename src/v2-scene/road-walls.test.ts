import { describe, expect, it } from 'vitest'
import { RoadClearance } from '../shared/road-clearance'
import type { Track } from '../shared/route-track'
import { bendOutside, BOLLARD_EVERY_M, bollards, fieldEdges, FIELD_WALL_H, KERB_H, KERB_JITTER_M, kerbs, KERB_OFF_M, retainingWalls, slopeWalls, SLOPE_WALL_MAX_M, wallStone, WALL_MAX_M } from './road-walls'

function trackOf(pts: Array<[number, number]>, y = 100): Track {
  const n = pts.length
  const s = new Float64Array(n)
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  return { n, s, x: Float64Array.from(pts.map((p) => p[0])), y: new Float64Array(n).fill(y), z: Float64Array.from(pts.map((p) => p[1])), baseAlt: 0, total: s[n - 1], truncated: false, routeTotal: s[n - 1] }
}

// A road due east (+x) at y 100: its left (side 1, the normal (-tz, tx)) is +z
const straight = trackOf(Array.from({ length: 21 }, (_v, i) => [i * 10, 0] as [number, number]))

/** Normal of a non-indexed triangle */
const normalOf = (p: number[], t: number): [number, number, number] => {
  const a = p.slice(t * 9, t * 9 + 3)
  const b = p.slice(t * 9 + 3, t * 9 + 6)
  const c = p.slice(t * 9 + 6, t * 9 + 9)
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}

describe('retaining walls', () => {
  // Left of travel along +x is +z here ((-tz, tx) = (0, 1)): the hill rises on +z, falls on -z
  const groundY = (_x: number, z: number) => 100 + z * 0.6
  const base = { track: straight, s0: 0, s1: 200, half: 3, groundY, skip: () => false, blocked: () => false, stone: wallStone('ES') }

  it('stands a cut wall on the rising side and a fill face on the falling side, past the 3 m threshold', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const r = retainingWalls(acc, base)
    expect(r.cutM).toBeGreaterThan(150)
    expect(r.fillM).toBeGreaterThan(150)
    expect(r.tris).toBe(acc.p.length / 9)
    // Cut wall vertices on +z, no taller than the cap over the road
    let maxY = -Infinity
    for (let i = 0; i < acc.p.length; i += 3) if (acc.p[i + 2] > 0) maxY = Math.max(maxY, acc.p[i + 1])
    expect(maxY).toBeLessThanOrEqual(100 + WALL_MAX_M + 1e-6)
    expect(maxY).toBeGreaterThan(101)
    // Every vertical face on the cut side looks back at the road (-z), on the fill side out over the drop (-z too)
    for (let t = 0; t < acc.p.length / 9; t++) {
      const [nx, ny, nz] = normalOf(acc.p, t)
      if (Math.abs(ny) > Math.abs(nz)) {
        expect(ny).toBeGreaterThan(0)
        continue
      }
      expect(Math.abs(nx)).toBeLessThan(1e-6)
      expect(nz).toBeLessThan(0)
    }
  })

  it('stands nothing on gentle ground, where the cell does not own the road, or in another road', () => {
    const flat = retainingWalls({ p: [], c: [] }, { ...base, groundY: (_x, z) => 100 + z * 0.2 })
    expect(flat.tris).toBe(0)
    expect(retainingWalls({ p: [], c: [] }, { ...base, skip: () => true }).tris).toBe(0)
    expect(retainingWalls({ p: [], c: [] }, { ...base, blocked: () => true }).tris).toBe(0)
  })
})

describe('kerbs', () => {
  it('buries both faces and closes each exposed end on a sloping verge', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const k = kerbs(acc, {
      track: straight, s0: 0, s1: 5, half: 3, urban: () => true, skip: () => false,
      blocked: () => false, groundY: (_x, z) => 100 - 0.1 * Math.abs(z),
    })
    expect(k.tris).toBe(2 * (6 + 4))
    const buried = new Set<number>()
    for (let i = 0; i < acc.p.length; i += 3) {
      if (acc.p[i + 1] < 99.6) buried.add(acc.p[i + 2])
    }
    expect(buried.size).toBe(4)
  })

  it('leaves a gap for a path between two clear stations but spans a grade-separated crossing', () => {
    const path = trackOf([[2, -10], [2, 10]])
    const build = () => {
      const clearance = new RoadClearance(trackOf([[0, -50], [10, -50]]), [{ track: path, half: 0.6, cars: false }])
      return kerbs({ p: [], c: [] }, {
        track: straight, s0: 0, s1: 9, half: 3, urban: () => true, skip: () => false,
        blocked: (x, y, z) => !!clearance.hit(x, y, z), clearance,
      })
    }
    expect(build().metres).toBe(8)
    path.y.fill(90)
    expect(build().metres).toBe(16)
  })

  it('lines both sides of a built-up stretch, past the corridor, open at a mouth', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const k = kerbs(acc, { track: straight, s0: 0, s1: 200, half: 2.6, skip: () => false, urban: () => true, blocked: (x) => x > 100 && x < 120 })
    // Two sides, 4 m steps, a gap of ~20 m on each side for the mouth
    expect(k.metres).toBeGreaterThan(300)
    expect(k.metres).toBeLessThan(380)
    let minOff = Infinity
    for (let i = 0; i < acc.p.length; i += 3) minOff = Math.min(minOff, Math.abs(acc.p[i + 2]))
    expect(minOff).toBeCloseTo(2.6 + KERB_OFF_M, 5)
    expect(kerbs({ p: [], c: [] }, { track: straight, s0: 0, s1: 200, half: 2.6, skip: () => false, urban: () => false, blocked: () => false }).tris).toBe(0)
  })

  it('jitters the kerb top by a centimetre or so, station by station', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    kerbs(acc, { track: straight, s0: 0, s1: 200, half: 2.6, skip: () => false, urban: () => true, blocked: () => false })
    const tops = new Set<number>()
    for (let i = 1; i < acc.p.length; i += 3) {
      const y = acc.p[i]
      if (y < 100.05) continue
      expect(Math.abs(y - (100.03 + KERB_H))).toBeLessThanOrEqual(KERB_JITTER_M + 1e-6)
      tops.add(Math.round(y * 1e4))
    }
    expect(tops.size).toBeGreaterThan(10)
  })
})

describe('verge kit (J13b)', () => {
  // Tibidabo km 2: a flat bench to 9 m out, then the hillside rises at ~23 degrees on +z (side 1) and falls away on -z
  const bench = (_x: number, z: number) => (z > 8 ? 100 + (z - 8) * 0.42 : z < -8 ? 100 + (z + 8) * 0.42 : 100)
  const base = { track: straight, s0: 0, s1: 200, half: 3, groundY: bench, skip: () => false, blocked: () => false, house: () => false, stone: wallStone('ES') }

  it('stands a slope wall at the foot of the uphill bank only, facing the road', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const r = slopeWalls(acc, base)
    expect(r.metres).toBeGreaterThan(150)
    expect(r.metres).toBeLessThanOrEqual(200)
    expect(r.tris).toBe(acc.p.length / 9)
    expect(r.taken.size).toBeGreaterThan(40)
    for (let i = 0; i < acc.p.length; i += 3) {
      // the foot within a metre of the bench's edge, the top no higher than the cap over the foot
      expect(acc.p[i + 2]).toBeGreaterThan(7)
      expect(acc.p[i + 2]).toBeLessThan(10)
      expect(acc.p[i + 1]).toBeLessThanOrEqual(100.5 + SLOPE_WALL_MAX_M)
    }
    for (let t = 0; t < acc.p.length / 9; t++) {
      const [, ny, nz] = normalOf(acc.p, t)
      if (Math.abs(ny) <= Math.abs(nz)) expect(nz).toBeLessThan(0)
    }
  })

  it('stands no slope wall on gentle ground, in a road, by a house or where the cut wall stands', () => {
    expect(slopeWalls({ p: [], c: [] }, { ...base, groundY: (_x, z) => 100 + Math.max(0, z - 8) * 0.2 }).tris).toBe(0)
    expect(slopeWalls({ p: [], c: [] }, { ...base, blocked: () => true }).tris).toBe(0)
    expect(slopeWalls({ p: [], c: [] }, { ...base, house: () => true }).tris).toBe(0)
    expect(slopeWalls({ p: [], c: [] }, { ...base, skip: () => true }).tris).toBe(0)
    // a cutting (the rise at 9 m past the old threshold) is the retaining wall's
    expect(slopeWalls({ p: [], c: [] }, { ...base, groundY: (_x, z) => 100 + Math.max(0, z) * 0.6 }).tris).toBe(0)
  })

  const flat = () => 100
  const fieldBase = { track: straight, s0: 0, s1: 200, half: 3, groundY: flat, skip: () => false, field: () => true, blocked: () => false, house: () => false, stone: wallStone('ES'), seed: 7, taken: new Set<number>() }

  it('keeps masonry courses aligned to a rising wall through the coordinate wrap', () => {
    const track = trackOf([[0, 0], [300, 0]])
    const acc = { p: [] as number[], c: [] as number[], masonry: [] as number[] }
    const result = fieldEdges(acc, { ...fieldBase, track, s0: 252, s1: 261, groundY: x => 100 + (x - 252) * .1, stoneShare: 1 })
    expect(result.wallM).toBe(16)
    // Each of the two runs has two panels and a cap at each end.
    expect(result.tris).toBe(2 * (2 * 6 + 4))
    expect(acc.masonry.length).toBe(4 * 3 * 6 * 4)
    for (let i = 0; i < acc.masonry.length; i += 24) {
      const along = new Set<number>()
      for (let j = i; j < i + 24; j += 4) {
        const [index, u, depth, tag] = acc.masonry.slice(j, j + 4)
        along.add(u)
        expect(u % 256).toBe(acc.p[index * 3] % 256)
        if (tag === -4) expect(depth).toBe(0)
        else expect(depth === 0 || depth > .9).toBe(true)
      }
      expect(Math.max(...along) - Math.min(...along)).toBe(4)
    }
  })

  it('walls or fences a field edge by the stone share, leaving the stations a slope wall took', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const stone = fieldEdges(acc, { ...fieldBase, stoneShare: 1 })
    expect(stone.wallM).toBeGreaterThan(300)
    expect(stone.fenceM).toBe(0)
    for (let i = 1; i < acc.p.length; i += 3) expect(acc.p[i]).toBeLessThanOrEqual(100 + FIELD_WALL_H * 1.1 + 1e-6)
    const fence = fieldEdges({ p: [], c: [] }, { ...fieldBase, stoneShare: 0 })
    expect(fence.fenceM).toBeGreaterThan(300)
    expect(fence.wallM).toBe(0)
    // a slope wall took side 1 all along: the field edge stands on the other side only
    const taken = new Set<number>()
    for (let k = 0; k <= 50; k++) taken.add(k * 2 + 1)
    const one = fieldEdges({ p: [], c: [] }, { ...fieldBase, stoneShare: 1, taken })
    expect(one.wallM).toBeGreaterThan(150)
    expect(one.wallM).toBeLessThanOrEqual(200)
  })

  it('stands no field edge out of a field, off the road\'s level or by a house', () => {
    expect(fieldEdges({ p: [], c: [] }, { ...fieldBase, stoneShare: 1, field: () => false }).tris).toBe(0)
    expect(fieldEdges({ p: [], c: [] }, { ...fieldBase, stoneShare: 1, groundY: (_x, z) => (Math.abs(z) > 4 ? 98 : 100) }).tris).toBe(0)
    expect(fieldEdges({ p: [], c: [] }, { ...fieldBase, stoneShare: 1, house: () => true }).tris).toBe(0)
  })

  it('stands a bollard every 40 m a side in a built-up stretch, staggered, none out of town', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const bb = { track: straight, s0: 0, s1: 200, half: 3, skip: () => false, urban: () => true, blocked: () => false, house: () => false }
    const r = bollards(acc, bb)
    expect(r.count).toBe(2 * (200 / BOLLARD_EVERY_M))
    expect(r.tris).toBe(r.count * 10)
    const xs = new Set<number>()
    for (let i = 0; i < acc.p.length; i += 3) xs.add(Math.round(acc.p[i] / 10) * 10)
    // the two rows stand half a stride apart
    expect(xs.has(20)).toBe(true)
    expect(xs.has(40)).toBe(true)
    expect(bollards({ p: [], c: [] }, { ...bb, urban: () => false }).count).toBe(0)
    expect(bollards({ p: [], c: [] }, { ...bb, house: () => true }).count).toBe(0)
  })
})

describe('bendOutside', () => {
  const arc = (r: number, left: boolean) =>
    trackOf(Array.from({ length: 40 }, (_v, i) => {
      const a = (i * 4) / r
      // Starts heading +x; a left turn bends toward +z (the left of travel here)
      return [r * Math.sin(a), (left ? 1 : -1) * r * (1 - Math.cos(a))] as [number, number]
    }))

  it('finds the outside of a tight bend and nothing on a gentle one', () => {
    expect(bendOutside(arc(25, true), 40)).toBe(-1)
    expect(bendOutside(arc(25, false), 40)).toBe(1)
    expect(bendOutside(arc(200, true), 40)).toBe(0)
    expect(bendOutside(straight, 100)).toBe(0)
  })
})

import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from './projection'
import { buildTrack, type Track } from './route-track'
import { DistanceField, RouteIndex } from './route-index'
import { CORRIDOR_HALF_WIDTH_M, buildTerrainMeshSteps, type TerrainMesh } from './corridor'
import { AHEAD_M, BEHIND_M, CHUNK_M, ChunkOwners, regionHas, chunkAt, chunkRanges, keptChunks, requiredChunks, startChunks, streamStep, type StreamPlan } from './chunk-plan'
import { mergeRepeatedPasses } from './route-legs'
import { runSync } from './steps'
import { stillWaterBodies, WaterRegistry, type WaterPiece } from './water'

const LNG0 = 6.0485
const LAT0 = 45.0565

function pointsFrom(xz: Array<[number, number, number]>): ElevationPoint[] {
  const proj = localProjection(LNG0, LAT0)
  let d = 0
  return xz.map(([x, z, e], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: e, distance: d }
  })
}

function trackOf(xz: Array<[number, number, number]>): Track {
  const pts = pointsFrom(xz)
  const t = buildTrack(pts, localProjection(pts[0].lng, pts[0].lat), { maxM: Infinity })
  if (!t) throw new Error('no track')
  return t
}

/** A straight road east, `km` long, gently rolling */
function straight(km: number): Track {
  const pts: Array<[number, number, number]> = []
  for (let x = 0; x <= km * 1000; x += 50) pts.push([x, 0, 500 + 30 * Math.sin(x / 1300)])
  return trackOf(pts)
}

/** A circle that finishes where it starts */
function loop(km: number): Track {
  const R = (km * 1000) / (2 * Math.PI)
  const pts: Array<[number, number, number]> = []
  const n = Math.ceil((km * 1000) / 40)
  for (let k = 0; k <= n; k++) {
    const a = (k / n) * Math.PI * 2
    pts.push([R * Math.sin(a), -R + R * Math.cos(a), 600])
  }
  return trackOf(pts)
}

/** Out along a road and back 4 m beside it (the planner's two directions) */
function outAndBack(km: number): Track {
  const pts: Array<[number, number, number]> = []
  for (let x = 0; x <= km * 1000; x += 50) pts.push([x, 0, 400 + x * 0.01])
  for (let x = km * 1000; x >= 0; x -= 50) pts.push([x, 4, 400 + x * 0.01])
  return trackOf(pts)
}

function planOf(track: Track, mergeWeights?: Float32Array): StreamPlan & { owners: ChunkOwners } {
  const ranges = chunkRanges(track.total)
  const owners = new ChunkOwners(track, ranges, undefined, undefined, undefined, mergeWeights)
  const step = track.s[1] - track.s[0]
  return { ranges, owners, at: (s) => { const i = Math.max(0, Math.min(track.n - 1, Math.round(s / step))); return { x: track.x[i], z: track.z[i] } } }
}

describe('chunk ranges', () => {
  it('cuts the route in whole 5 km legs, a short tail joining the last one', () => {
    expect(chunkRanges(11_000).map((r) => [r.s0, r.s1])).toEqual([[0, 5000], [5000, 11_000]])
    expect(chunkRanges(12_000).map((r) => [r.s0, r.s1])).toEqual([[0, 5000], [5000, 10_000], [10_000, 12_000]])
    expect(chunkRanges(13_800).map((r) => [r.s0, r.s1])).toEqual([[0, 5000], [5000, 10_000], [10_000, 13_800]])
    expect(chunkRanges(3000).map((r) => [r.s0, r.s1])).toEqual([[0, 3000]])
    expect(chunkRanges(112_252)).toHaveLength(23)
    for (const r of chunkRanges(112_252)) expect(r.s0 % CHUNK_M).toBe(0)
  })

  it('finds the chunk of a distance, clamped to the route', () => {
    const r = chunkRanges(23_000)
    expect(chunkAt(r, 0)).toBe(0)
    expect(chunkAt(r, 4999)).toBe(0)
    expect(chunkAt(r, 5000)).toBe(1)
    expect(chunkAt(r, 22_999)).toBe(4)
    expect(chunkAt(r, 99_999)).toBe(4)
  })
})

describe('the chunk window', () => {
  const track = straight(60)
  const plan = planOf(track)

  it('builds the next 15 km and the last 3 km, the rider\'s own chunk first, then ahead in order, behind after the next 5 km', () => {
    expect(requiredChunks(plan, 12_000)).toEqual([2, 3, 1, 4, 5])
    // Right after a chunk starts the window still reaches 3 km back into the one before
    expect(requiredChunks(plan, 15_500)).toEqual([3, 4, 2, 5, 6])
    // At the start nothing lies behind
    expect(requiredChunks(plan, 0)).toEqual([0, 1, 2, 3])
    // Near the finish nothing lies ahead
    expect(requiredChunks(plan, 59_000)).toEqual([11])
  })

  it('frees chunks behind the window (with some slack), never the ones ahead', () => {
    const loaded = new Set([0, 1, 2, 3, 4])
    const step = streamStep(plan, 19_000, loaded)
    expect(step.free).toEqual([0, 1, 2])
    expect(step.build).toEqual([5, 6])
    // 600 m of slack: at 18.4 km chunk 2 (10-15 km) is still within 3.6 km and stays
    expect(keptChunks(plan, 18_400).has(2)).toBe(true)
    expect(keptChunks(plan, 18_700).has(2)).toBe(false)
  })

  it('keeps memory flat: never more than five 5 km chunks on a straight road', () => {
    let worst = 0
    for (let s = 0; s < track.total; s += 250) worst = Math.max(worst, keptChunks(plan, s).size)
    expect(worst).toBeLessThanOrEqual(Math.ceil((AHEAD_M + BEHIND_M + 1200) / CHUNK_M) + 1)
  })

  it('starts riding once the ground around the start is built (one chunk mid-chunk, two at a join)', () => {
    expect(startChunks(plan, 2600)).toEqual([0])
    expect(startChunks(plan, 10_000)).toEqual([2, 1])
    expect(startChunks(plan, 4000)).toEqual([0, 1])
  })
})

describe('where the route comes back near itself', () => {
  it('builds the start chunk again near the finish of a loop', () => {
    const track = loop(40)
    const plan = planOf(track)
    expect(requiredChunks(plan, 39_000)).toContain(0)
    expect(startChunks(plan, 39_500)).toContain(0)
    // Halfway round, the start is 12 km away: not needed
    expect(requiredChunks(plan, 20_000)).not.toContain(0)
  })

  it('builds the way out under the way back of an out-and-back', () => {
    const track = outAndBack(30)
    const legs = mergeRepeatedPasses(track)
    const plan = planOf(track, legs.w)
    // 50 km in = back at the out leg's km 10
    const need = requiredChunks(plan, 50_000)
    expect(need).toContain(2)
    expect(need).toContain(chunkAt(plan.ranges, 50_000))
    // The way back owns no ground where it lies on the way out (ties go to the first pass)
    const p = plan.at(50_000)
    expect(plan.owners.ownerAt(p.x, p.z)).toBe(2)
  })
})

describe('ground owners', () => {
  it('gives every point one chunk, the chunk of the nearest road', () => {
    const track = straight(20)
    const plan = planOf(track)
    expect(plan.owners.ownerAt(2500, 300)).toBe(0)
    expect(plan.owners.ownerAt(7500, -800)).toBe(1)
    expect(plan.owners.ownerAt(19_900, 1200)).toBe(3)
    expect(plan.owners.ownerAt(-50_000, 0)).toBe(-1)
  })

  it('grows a chunk\'s region by the margin, around its own ground', () => {
    const track = straight(20)
    const plan = planOf(track)
    const r = plan.owners.region(1, 300)
    expect(r.owns(7500, 0)).toBe(true)
    expect(r.has(4800, 0)).toBe(true)
    expect(r.owns(4800, 0)).toBe(false)
    expect(r.has(4500, 0)).toBe(false)
    expect(r.has(10_250, 900)).toBe(true)
    expect(r.has(11_000, 0)).toBe(false)
  })
})

describe('the worker\'s copies (paint bake off the main thread)', () => {
  it('rebuilds a region\'s grown ground from its mask, point for point', () => {
    const track = straight(20)
    const plan = planOf(track)
    const r = plan.owners.region(1, 300)
    const has = regionHas(r.mask!)
    for (let x = 3000; x <= 12_000; x += 37) for (let z = -2000; z <= 2000; z += 53) expect(has(x, z)).toBe(r.has(x, z))
  })

  it('rebuilds the distance field from its data', () => {
    const track = straight(12)
    const field = new DistanceField(track, CORRIDOR_HALF_WIDTH_M + 300)
    const copy = DistanceField.fromData(structuredClone(field.toData()))
    for (let x = -1000; x <= 13_000; x += 211) for (let z = -1800; z <= 1800; z += 97) expect(copy.at(x, z)).toBe(field.at(x, z))
  })
})

describe('chunk terrain seams', () => {
  /** Two neighbouring chunks' terrain on a bending, climbing road */
  function chunkMeshes(): { a: TerrainMesh; b: TerrainMesh; owners: ChunkOwners } {
    const pts: Array<[number, number, number]> = []
    for (let k = 0; k <= 220; k++) {
      const s = k * 50
      pts.push([s, 400 * Math.sin(s / 1800), 500 + s * 0.04])
    }
    const track = trackOf(pts)
    const ranges = chunkRanges(track.total)
    const owners = new ChunkOwners(track, ranges)
    const index = new RouteIndex(track)
    const field = new DistanceField(track, CORRIDOR_HALF_WIDTH_M + 300)
    const demAt = (x: number, z: number) => 20 * Math.sin(x / 400) + 15 * Math.cos(z / 330) + x * 0.04
    const build = (k: number) => runSync(buildTerrainMeshSteps({ track, index, field, demAt, region: owners.region(k, 300) }))
    return { a: build(0), b: build(1), owners }
  }

  it('meets along the join with the same vertices, heights and normals, no gap and no overlap', () => {
    const { a, b, owners } = chunkMeshes()
    const key = (m: TerrainMesh, v: number) => `${Math.round(m.positions[3 * v] * 100)}:${Math.round(m.positions[3 * v + 2] * 100)}`
    const edges = (m: TerrainMesh) => {
      const count = new Map<string, { n: number; v: [number, number]; tri: number }>()
      for (let t = 0; t < m.indices.length; t += 3) {
        for (let e = 0; e < 3; e++) {
          const v0 = m.indices[t + e]
          const v1 = m.indices[t + ((e + 1) % 3)]
          const k0 = key(m, v0)
          const k1 = key(m, v1)
          const k = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`
          const c = count.get(k)
          if (c) c.n++
          else count.set(k, { n: 1, v: [v0, v1], tri: t })
        }
      }
      return count
    }
    const ea = edges(a)
    const eb = edges(b)
    let facing = 0
    let matched = 0
    let worstH = 0
    let worstN = 0
    for (const [k, e] of ea) {
      if (e.n !== 1) continue
      // Is chunk 1's ground across this border edge?
      const [v0, v1] = e.v
      const t = e.tri
      const cx = (a.positions[3 * a.indices[t]] + a.positions[3 * a.indices[t + 1]] + a.positions[3 * a.indices[t + 2]]) / 3
      const cz = (a.positions[3 * a.indices[t] + 2] + a.positions[3 * a.indices[t + 1] + 2] + a.positions[3 * a.indices[t + 2] + 2]) / 3
      const mx = (a.positions[3 * v0] + a.positions[3 * v1]) / 2
      const mz = (a.positions[3 * v0 + 2] + a.positions[3 * v1 + 2]) / 2
      const len = Math.hypot(mx - cx, mz - cz) || 1
      const ox = mx + ((mx - cx) / len) * 3
      const oz = mz + ((mz - cz) / len) * 3
      if (owners.ownerAt(ox, oz) !== 1) continue
      facing++
      const other = eb.get(k)
      if (!other) continue
      matched++
      // Same heights and normals at both ends
      for (const va of [v0, v1]) {
        const ka = key(a, va)
        const vb = other.v.find((q) => key(b, q) === ka)!
        worstH = Math.max(worstH, Math.abs(a.positions[3 * va + 1] - b.positions[3 * vb + 1]))
        for (let c = 0; c < 3; c++) worstN = Math.max(worstN, Math.abs(a.normals![3 * va + c] - b.normals![3 * vb + c]))
      }
    }
    expect(facing).toBeGreaterThan(50)
    // Every border edge facing the next chunk is that chunk's border edge too (no crack)
    expect(matched / facing).toBeGreaterThan(0.995)
    expect(worstH).toBeLessThan(1e-4)
    expect(worstN).toBeLessThan(1e-4)
    // No triangle is in both
    const tris = (m: TerrainMesh) => {
      const out = new Set<string>()
      for (let t = 0; t < m.indices.length; t += 3) out.add([0, 1, 2].map((q) => key(m, m.indices[t + q])).sort().join('|'))
      return out
    }
    const tb = tris(b)
    let both = 0
    for (const k of tris(a)) if (tb.has(k)) both++
    expect(both).toBe(0)
  })
})

describe('water bodies across chunks', () => {
  /** A lake 6 km long across three z14 tiles: one piece per tile, overlapping by the tile buffer */
  const piece = (x0: number, x1: number, id: string): WaterPiece => ({ id, sea: false, rings: [[[x0, -300], [x1, -300], [x1, 300], [x0, 300]]], cut: [[false, x1 < 5900, false, x0 > 100]] })
  const p1 = piece(0, 2100, '14/1/1#0')
  const p2 = piece(1900, 4100, '14/2/1#0')
  const p3 = piece(3900, 6000, '14/3/1#0')
  // The DEM climbs along the lake: a level from one end differs from a level from the other
  const demAt = (x: number) => 400 + x * 0.01

  it('keeps one level when two chunks each see part of a lake (shared piece)', () => {
    const reg = new WaterRegistry()
    const first = reg.resolve(stillWaterBodies([p1, p2], { demAt, seaY: -1000 }))
    const second = reg.resolve(stillWaterBodies([p2, p3], { demAt, seaY: -1000 }))
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    // On its own the second chunk would level the lake higher
    expect(stillWaterBodies([p2, p3], { demAt, seaY: -1000 })[0].level).toBeGreaterThan(first[0].level + 5)
    expect(second[0].level).toBe(first[0].level)
    expect(reg.size).toBe(1)
  })

  it('keeps one level when the chunks share no piece but the water touches', () => {
    const reg = new WaterRegistry()
    const first = reg.resolve(stillWaterBodies([p1, p2], { demAt, seaY: -1000 }))
    const second = reg.resolve(stillWaterBodies([p3], { demAt, seaY: -1000 }))
    expect(second[0].level).toBe(first[0].level)
    expect(reg.size).toBe(1)
  })

  it('levels a lake it has not seen on its own, and orders pieces the same in every build', () => {
    const reg = new WaterRegistry()
    reg.resolve(stillWaterBodies([p1], { demAt, seaY: -1000 }))
    const far = piece(20_000, 21_000, '14/9/9#0')
    const other = reg.resolve(stillWaterBodies([far], { demAt, seaY: -1000 }))
    expect(other[0].level).toBeGreaterThan(demAt(20_000))
    expect(other[0].level).toBeLessThan(demAt(21_000))
    expect(reg.size).toBe(2)
    expect(stillWaterBodies([p3, p1, p2], { demAt, seaY: -1000 })[0].ids).toEqual(['14/1/1#0', '14/2/1#0', '14/3/1#0'])
  })
})

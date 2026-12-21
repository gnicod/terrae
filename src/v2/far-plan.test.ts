import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { type GridCell, coverRect, R2_CLIP_M, R2_REACH_M, R2_ZOOM, RECENTRE_M, farKey, farPlan, farState, nearCoverage, recentre, tileOfLngLat, tilesInSquare } from './far-plan'

const proj = localProjection(6.13, 45.9)
const geo = { terrainDensity: 1, drawDistance: 1.15 }

describe('farPlan', () => {
  it('holds the z10 cells within 20 km of the rider, nearest first, each about 27 km a side', () => {
    const p = farPlan({ x: 0, z: 0 }, proj, geo)
    expect(p.cells.length).toBeGreaterThanOrEqual(4)
    expect(p.cells.length).toBeLessThanOrEqual(9)
    for (const c of p.cells) {
      expect(c.z).toBe(R2_ZOOM)
      expect(c.key).toBe(farKey(10, c.x, c.y))
      expect(c.maxX - c.minX).toBeGreaterThan(26000)
      expect(c.maxX - c.minX).toBeLessThan(29000)
      // Meets the 20 km square
      expect(c.maxX).toBeGreaterThanOrEqual(-R2_REACH_M)
      expect(c.minX).toBeLessThanOrEqual(R2_REACH_M)
      expect(c.maxZ).toBeGreaterThanOrEqual(-R2_REACH_M)
      expect(c.minZ).toBeLessThanOrEqual(R2_REACH_M)
    }
    const d = p.cells.map((c) => Math.hypot((c.minX + c.maxX) / 2, (c.minZ + c.maxZ) / 2))
    expect([...d].sort((a, b) => a - b)).toEqual(d)
    // The rider's own tile is the first or among the nearest
    const [lng, lat] = proj.toLngLat(0, 0)
    const own = tileOfLngLat(lng, lat, 10)
    expect(p.cells.some((c) => c.x === own.x && c.y === own.y)).toBe(true)
    expect(p.clipM).toBe(R2_CLIP_M)
  })

  it('covers every point of the 20 km square with a cell', () => {
    const p = farPlan({ x: 3000, z: -7000 }, proj, geo)
    for (let x = -17000; x <= 23000; x += 2000) {
      for (let z = -27000; z <= 13000; z += 2000) {
        expect(p.cells.some((c) => x >= c.minX - 1 && x <= c.maxX + 1 && z >= c.minZ - 1 && z <= c.maxZ + 1)).toBe(true)
      }
    }
  })

  it('centres R3 on the rider with the v1 horizon plan, 90 km on a phone tier and 110 km above', () => {
    const p = farPlan({ x: 1200, z: -300 }, proj, geo)
    expect(p.centre).toEqual({ x: 1200, z: -300 })
    expect(p.horizon.reachM).toBe(110000)
    expect(farPlan({ x: 0, z: 0 }, proj, { terrainDensity: 1, drawDistance: 1 }).horizon.reachM).toBe(90000)
  })

  it('follows the rider: another position, another set of cells', () => {
    const a = farPlan({ x: 0, z: 0 }, proj, geo)
    const b = farPlan({ x: 60000, z: -60000 }, proj, geo)
    expect(b.cells.some((c) => !a.cells.some((o) => o.key === c.key))).toBe(true)
    expect(tilesInSquare(60000, -60000, 20000, 10, proj).map((c) => c.key)).toEqual(b.cells.map((c) => c.key))
  })
})

describe('recentre', () => {
  it('is true with no build yet', () => {
    expect(recentre(null, { x: 0, z: 0 }, proj)).toBe(true)
  })

  it('is false while the rider stays within 5 km and no new cell is in reach', () => {
    const s = farState(farPlan({ x: 0, z: 0 }, proj, geo))
    // A rider moving a short way: only cells already held may come into reach (the plan of the centre holds the 20 km square)
    expect(recentre(s, { x: 0, z: 0 }, proj)).toBe(false)
    expect(recentre(s, { x: 100, z: -80 }, proj)).toBe(false)
  })

  it('is true past 5 km, whatever the cells', () => {
    const s = farState(farPlan({ x: 0, z: 0 }, proj, geo))
    expect(recentre(s, { x: RECENTRE_M + 50, z: 0 }, proj)).toBe(true)
    expect(recentre(s, { x: 0, z: -(RECENTRE_M + 50) }, proj)).toBe(true)
    expect(recentre(s, { x: 3000, z: 4100 }, proj)).toBe(true)
  })

  it('is true when a z10 cell the build does not hold comes within 20 km', () => {
    // Stand 21 km west of the nearest cell edge to the east: the plan holds nothing of it
    const east = farPlan({ x: 0, z: 0 }, proj, geo)
    const maxX = Math.max(...east.cells.map((c) => c.maxX))
    const x0 = maxX - R2_REACH_M - 600
    const s = farState(farPlan({ x: x0, z: 0 }, proj, geo))
    expect(recentre(s, { x: x0 + 100, z: 0 }, proj)).toBe(false)
    expect(recentre(s, { x: x0 + 1500, z: 0 }, proj)).toBe(true)
  })

  it('has hysteresis: after a rebuild, wobbling over the same line does not rebuild again', () => {
    const east = farPlan({ x: 0, z: 0 }, proj, geo)
    const maxX = Math.max(...east.cells.map((c) => c.maxX))
    const line = maxX - R2_REACH_M
    // Cross the line: one rebuild; the new state holds the cell
    let s = farState(farPlan({ x: line - 800, z: 0 }, proj, geo))
    let count = 0
    for (let k = 0; k < 40; k++) {
      const x = line + (k % 2 === 0 ? 300 : -300) + k * 5
      if (recentre(s, { x, z: 0 }, proj)) {
        count++
        s = farState(farPlan({ x, z: 0 }, proj, geo))
      }
    }
    expect(count).toBe(1)
  })

  it('rebuilds about every 5 km along a straight 25 km ride, no more', () => {
    let s = farState(farPlan({ x: 0, z: 0 }, proj, geo))
    let n = 0
    for (let x = 0; x <= 25000; x += 50) {
      if (recentre(s, { x, z: 0 }, proj)) {
        n++
        s = farState(farPlan({ x, z: 0 }, proj, geo))
      }
    }
    expect(n).toBeGreaterThanOrEqual(4)
    expect(n).toBeLessThanOrEqual(6)
  })
})

describe('nearCoverage', () => {
  const sq = (x0: number, z0: number, x1: number, z1: number, live = true) => ({ minX: x0, minZ: z0, maxX: x1, maxZ: z1, live })
  it('is the distance to the edge of the wanted square when every cell is live', () => {
    const cells = [sq(-3000, -3000, 0, 0), sq(0, -3000, 3000, 0), sq(-3000, 0, 0, 3000), sq(0, 0, 3000, 3000)]
    expect(nearCoverage({ x: 500, z: 200 }, cells)).toBe(2500)
  })
  it('stops at the border of a cell that is not live yet', () => {
    const cells = [sq(-3000, -3000, 0, 0), sq(0, -3000, 3000, 0), sq(-3000, 0, 0, 3000), sq(0, 0, 3000, 3000, false)]
    expect(nearCoverage({ x: -500, z: -200 }, cells)).toBe(500)
    expect(nearCoverage({ x: 500, z: 200 }, cells)).toBe(0)
  })
  it('is 0 with no cells', () => {
    expect(nearCoverage({ x: 0, z: 0 }, [])).toBe(0)
  })
})

describe('coverRect', () => {
  const grid = (n: number, live: (x: number, y: number) => boolean) => {
    const out: GridCell[] = []
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.push({ x, y, minX: x * 100, maxX: x * 100 + 100, minZ: y * 100, maxZ: y * 100 + 100, live: live(x, y) })
    return out
  }
  it('is the whole square when every cell is live', () => {
    expect(coverRect({ x: 3, y: 3 }, grid(7, () => true))).toEqual({ minX: 0, minZ: 0, maxX: 700, maxZ: 700 })
  })
  it('gives up the front row when it is still building, keeps the rest', () => {
    const r = coverRect({ x: 3, y: 3 }, grid(7, (_x, y) => y !== 0))
    expect(r).toEqual({ minX: 0, minZ: 100, maxX: 700, maxZ: 700 })
  })
  it('cuts a corner by the cheaper side', () => {
    const r = coverRect({ x: 3, y: 3 }, grid(7, (x, y) => !(x === 6 && y === 6)))!
    expect((r.maxX - r.minX) * (r.maxZ - r.minZ)).toBe(600 * 700)
  })
  it('is null when the rider cell is not live', () => {
    expect(coverRect({ x: 3, y: 3 }, grid(7, (x, y) => !(x === 3 && y === 3)))).toBeNull()
  })
})

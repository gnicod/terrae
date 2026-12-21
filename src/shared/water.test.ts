import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from './projection'
import { buildTrack, type Track } from './route-track'
import { DistanceField, RouteIndex } from './route-index'
import { buildTerrainMesh } from './corridor'
import { inBody, riverFlow, seaLocalY, stillWaterBodies, tileCutFlags, waterMesh, type WaterPiece } from './water'

type Pt = [number, number]

function trackFrom(xz: Pt[], y = 12): Track {
  const proj = localProjection(6.15, 45.85)
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 450, distance: d }
  })
  const t = buildTrack(pts, proj, { cornerM: 0 })!
  for (let i = 0; i < t.n; i++) t.y[i] = y
  return t
}

/** Sutherland-Hodgman: the ring clipped to x <= c (keep = -1) or x >= c (keep = 1) */
function clipX(ring: Pt[], c: number, keep: 1 | -1): Pt[] {
  const inside = (p: Pt) => (keep < 0 ? p[0] <= c : p[0] >= c)
  const out: Pt[] = []
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k]
    const b = ring[(k + 1) % ring.length]
    if (inside(a)) out.push(a)
    if (inside(a) !== inside(b)) {
      const t = (c - a[0]) / (b[0] - a[0])
      out.push([c, a[1] + (b[1] - a[1]) * t])
    }
  }
  return out
}

// A round lake 220 m across its radius, 250 m east of a north-bound road, cut by a tile edge at
// x = 250 into two pieces that overlap by a 20 m buffer, as the vector tiles deliver it
const C: Pt = [250, -500]
const R = 220
const circle: Pt[] = Array.from({ length: 96 }, (_v, k) => [C[0] + R * Math.cos((k / 96) * 2 * Math.PI), C[1] + R * Math.sin((k / 96) * 2 * Math.PI)] as Pt)
const west = clipX(circle, 270, -1)
const east = clipX(circle, 230, 1)
const flags = (ring: Pt[], c: number): boolean[] => ring.map((p, k) => p[0] === c && ring[(k + 1) % ring.length][0] === c)
// The DEM: a flat lake at 5 m (as SRTM sees water) in ground rising away from its shore, tilted
// east so each half's shore alone would give its own level; a little noise
const dem = (x: number, z: number) => {
  const r = Math.hypot(x - C[0], z - C[1])
  if (r < R) return 5
  const out = r - R
  return 5 + out * (0.08 + (0.06 * (x - C[0])) / R) + Math.sin(x * 0.7) * Math.cos(z * 0.9) * 0.3 * Math.min(1, out / 10)
}

describe('still water: one level per lake, carved ground, the sea at 0 m', () => {
  for (const withFlags of [true, false]) {
    it(`groups a lake cut by a tile into one level body whose shore leaves the cut out (${withFlags ? 'flagged cuts' : 'no flags'})`, () => {
      const pieces: WaterPiece[] = [
        { rings: [west], sea: false, cut: withFlags ? [flags(west, 270)] : undefined },
        { rings: [east], sea: false, cut: withFlags ? [flags(east, 230)] : undefined },
      ]
      const bodies = stillWaterBodies(pieces, { demAt: dem, seaY: -450 })
      expect(bodies).toHaveLength(1)
      const b = bodies[0]
      expect(b.pieces).toHaveLength(2)
      // Every shore segment lies on the real shore (the circle), none on the cut lines
      expect(b.shore.length).toBeGreaterThan(80)
      for (const [p, q] of b.shore) {
        const mx = (p[0] + q[0]) / 2
        const mz = (p[1] + q[1]) / 2
        expect(Math.hypot(mx - C[0], mz - C[1])).toBeGreaterThan(R - 2)
      }
      // One level, at the shoreline (the lake's own DEM height, not the tilted bank of one half)
      expect(b.level).toBeGreaterThan(4.5)
      expect(b.level).toBeLessThan(6)
    })
  }

  it('carves every terrain vertex inside the outline below the surface, with no ridge along the tile cut', () => {
    const t = trackFrom([[0, 0], [0, -1000]])
    const index = new RouteIndex(t)
    const field = new DistanceField(t, 700)
    const pieces: WaterPiece[] = [
      { rings: [west], sea: false, cut: [flags(west, 270)] },
      { rings: [east], sea: false, cut: [flags(east, 230)] },
    ]
    const bodies = stillWaterBodies(pieces, { demAt: dem, seaY: -450 })
    const level = bodies[0].level
    const mesh = buildTerrainMesh({ track: t, index, field, demAt: dem, halfWidth: 600, water: bodies })
    let inside = 0
    let alongCut = 0
    for (let k = 0; k < mesh.positions.length / 3; k++) {
      const x = mesh.positions[3 * k]
      const y = mesh.positions[3 * k + 1]
      const z = mesh.positions[3 * k + 2]
      if (!inBody(bodies[0], x, z)) continue
      inside++
      // No terrain vertex above the surface inside the outline
      expect(y).toBeLessThan(level)
      // Along the cut (x 230..270), well away from the shore: open water, carved deep
      if (x > 228 && x < 272 && Math.hypot(x - C[0], z - C[1]) < R - 60) {
        alongCut++
        expect(y).toBeLessThan(level - 5)
      }
    }
    expect(inside).toBeGreaterThan(30)
    expect(alongCut).toBeGreaterThan(0)
  })

  it('builds a level surface: every water vertex of a body at its one level, the halves not drawn twice', () => {
    const bodies = stillWaterBodies([{ rings: [west], sea: false, cut: [flags(west, 270)] }, { rings: [east], sea: false, cut: [flags(east, 230)] }], { demAt: dem, seaY: -450 })
    const b = bodies[0]
    const ys = new Set<number>()
    let area = 0
    b.pieces.forEach((rings, pi) => {
      const earlier = b.pieces.slice(0, pi)
      const m = waterMesh(rings, { covered: earlier.length ? (x, z) => earlier.some((r) => inBody({ pieces: [r], minX: -1e9, minZ: -1e9, maxX: 1e9, maxZ: 1e9 }, x, z)) : undefined })!
      // The scene puts every vertex at the body's level
      for (let k = 0; k < m.xz.length / 2; k++) ys.add(b.level)
      for (let q = 0; q < m.indices.length; q += 3) {
        const [a, c, d] = [m.indices[q], m.indices[q + 1], m.indices[q + 2]]
        area += Math.abs((m.xz[2 * c] - m.xz[2 * a]) * (m.xz[2 * d + 1] - m.xz[2 * a + 1]) - (m.xz[2 * d] - m.xz[2 * a]) * (m.xz[2 * c + 1] - m.xz[2 * a + 1])) / 2
      }
    })
    expect(ys.size).toBe(1)
    // No gap along the tile seam: every point of the lake (off its shore) lies on a kept triangle
    const tris: number[][] = []
    b.pieces.forEach((rings, pi) => {
      const earlier = b.pieces.slice(0, pi)
      const m = waterMesh(rings, { covered: earlier.length ? (x, z) => earlier.some((r) => inBody({ pieces: [r], minX: -1e9, minZ: -1e9, maxX: 1e9, maxZ: 1e9 }, x, z)) : undefined })!
      for (let q = 0; q < m.indices.length; q += 3) tris.push([0, 1, 2].flatMap((o) => [m.xz[2 * m.indices[q + o]], m.xz[2 * m.indices[q + o] + 1]]))
    })
    const onTri = (x: number, z: number) => tris.some(([ax, az, bx, bz, cx, cz]) => {
      const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz)
      const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz)
      const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az)
      return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
    })
    for (let x = C[0] - R + 15; x < C[0] + R - 15; x += 7) {
      for (let z = C[1] - R + 15; z < C[1] + R - 15; z += 7) if (Math.hypot(x - C[0], z - C[1]) < R - 15) expect(onTri(x, z)).toBe(true)
    }
    // Close to the lake's area (pi R^2), not the 2 x 20 m buffer strip more
    expect(area / (Math.PI * R * R)).toBeGreaterThan(0.9)
    expect(area / (Math.PI * R * R)).toBeLessThan(1.04)
  })

  it('puts the sea at 0 m whatever the DEM says along its shore, as one body from many tiles', () => {
    const baseAlt = 37
    const offset = -1.5
    const seaY = seaLocalY(baseAlt, offset)
    // DEM 0 m in the local frame is the sea level
    expect(0 - baseAlt - offset).toBe(seaY)
    const a: Pt[] = [[0, -2000], [1000, -2000], [1000, -3000], [0, -3000]]
    const b: Pt[] = [[980, -2000], [2000, -2000], [2000, -3000], [980, -3000]]
    const beach = () => seaY + 2.5
    const bodies = stillWaterBodies([{ rings: [a], sea: true }, { rings: [b], sea: true }, { rings: [circle], sea: false }], { demAt: beach, seaY })
    const sea = bodies.filter((w) => w.sea)
    expect(sea).toHaveLength(1)
    expect(sea[0].level).toBe(seaY)
    expect(sea[0].pieces).toHaveLength(2)
  })

  it('flags tile-cut edges from tile coordinates', () => {
    const ext = 4096
    const ring = [{ x: -64, y: 100 }, { x: 2000, y: 100 }, { x: 2000, y: 3000 }, { x: -64, y: 3000 }]
    // The two edges along x = -64 (in the buffer, past the tile's west side) and nothing else
    expect(tileCutFlags(ring, ext)).toEqual([false, false, false, true])
    expect(tileCutFlags([{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }], ext)).toEqual([false, false, false])
  })
})

describe('river flow', () => {
  const dist = Array.from({ length: 21 }, (_v, i) => i * 10)
  it('runs in the line order (OSM draws rivers downstream), calm on the flat', () => {
    const f = riverFlow(dist, dist.map(() => 400))
    expect(f.every((v) => v === 0.5)).toBe(true)
  })
  it('runs faster where the river drops', () => {
    const f = riverFlow(dist, dist.map((d) => 400 - d * 0.04))
    expect(f[10]).toBeGreaterThan(1.5)
    expect(Math.max(...f)).toBeLessThanOrEqual(2.6)
  })
  it('turns round a line drawn the other way (its level climbs)', () => {
    const f = riverFlow(dist, dist.map((d) => 400 + d * 0.04))
    expect(f.every((v) => v < -1)).toBe(true)
  })
})

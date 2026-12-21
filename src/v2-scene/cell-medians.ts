// World v2 dual-carriageway islands (job J13b, junctions perfect): a kerbed ribbon between two one-way carriageways.
//
// From each carriageway's inner edge a kerb face rises 12 cm to the island surface, which slopes across to the other edge; a skirt
// goes below both so the ground never shows. Where the carriageways differ in height more than a verge allows (medians.ts
// MEDIAN_SLOPE_MAX) the top keeps that slope from the higher one and the lower one's face is a retaining wall. Into the road buffers (same material, aRoad.z = -1: no markings), no extra draw call.
import * as THREE from 'three'
import { islandTop, type Median } from '../v2/medians'
import { SURFACE_ID } from '../shared/surface'
import type { RoadMeshBounds, StripBuf } from './cell-road-mesh'

const GRASS = new THREE.Color('#6f8a4c')
const PAVED = new THREE.Color('#a9a498')
const KERB = new THREE.Color('#bdb9ae')
const WALL = new THREE.Color('#8f8b80')
/** From the carriageway edge surface (crown edge 5 cm) to the island: kerb height */
const RISE_M = 0.05 + 0.12
const SKIRT_M = 1.6
/** Edges closer than this are paved, wider ones grass */
const GRASS_MIN_GAP_M = 2.5

/** The ribbon segments whose midpoint lies in the cell (a segment belongs to one cell only), as quads */
export function addMedian(buf: StripBuf, m: Median, b: RoadMeshBounds): number {
  const pts = m.points
  let built = 0
  const vert = (x: number, y: number, z: number, c: THREE.Color): number => {
    const k = buf.p.length / 3
    buf.p.push(x, y, z)
    buf.c.push(c.r, c.g, c.b)
    buf.r.push(0, 0, -1)
    buf.sf.push(SURFACE_ID.asphalt)
    return k
  }
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i]
    const q = pts[i + 1]
    const mx = (p.ax + p.bx + q.ax + q.bx) / 4
    const mz = (p.az + p.bz + q.az + q.bz) / 4
    if (mx < b.minX || mx >= b.maxX || mz < b.minZ || mz >= b.maxZ) continue
    const gap = Math.hypot(p.bx - p.ax, p.bz - p.az)
    const cap = gap >= GRASS_MIN_GAP_M ? GRASS : PAVED
    const tp = islandTop(p)
    const tq = islandTop(q)
    // Top surface (kerb colour along the edges is the face below; the cap spans the full width)
    const a0 = vert(p.ax, tp.a + RISE_M, p.az, cap)
    const b0 = vert(p.bx, tp.b + RISE_M, p.bz, cap)
    const a1 = vert(q.ax, tq.a + RISE_M, q.az, cap)
    const b1 = vert(q.bx, tq.b + RISE_M, q.bz, cap)
    buf.i.push(a0, b0, a1, b0, b1, a1)
    // Kerb faces (a retaining wall where the top stands above the carriageway) and skirts, both sides, both windings (vertical
    // faces are left alone by orient())
    for (const side of [0, 1] as const) {
      const x0 = side ? p.bx : p.ax
      const z0 = side ? p.bz : p.az
      const y0 = side ? tp.b : tp.a
      const x1 = side ? q.bx : q.ax
      const z1 = side ? q.bz : q.az
      const y1 = side ? tq.b : tq.a
      const tall = y0 - (side ? p.by : p.ay) > 0.3 || y1 - (side ? q.by : q.ay) > 0.3
      const t0 = vert(x0, y0 + RISE_M, z0, tall ? WALL : KERB)
      const t1 = vert(x1, y1 + RISE_M, z1, tall ? WALL : KERB)
      const k0 = vert(x0, Math.min(p.ay, p.by) - SKIRT_M, z0, WALL)
      const k1 = vert(x1, Math.min(q.ay, q.by) - SKIRT_M, z1, WALL)
      buf.i.push(t0, k0, t1, t1, k0, k1, t0, t1, k0, t1, k1, k0)
    }
    // Close the ends of the run
    if (i === 0 || i + 2 === pts.length) {
      const e = i === 0 ? p : q
      const te = i === 0 ? tp : tq
      const t0 = vert(e.ax, te.a + RISE_M, e.az, KERB)
      const t1 = vert(e.bx, te.b + RISE_M, e.bz, KERB)
      const k0 = vert(e.ax, Math.min(e.ay, e.by) - SKIRT_M, e.az, WALL)
      const k1 = vert(e.bx, Math.min(e.ay, e.by) - SKIRT_M, e.bz, WALL)
      buf.i.push(t0, k0, t1, t1, k0, k1, t0, t1, k0, t1, k1, k0)
    }
    built++
  }
  return built
}

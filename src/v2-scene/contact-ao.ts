// World v2 contact pools (L2): the baked shade under crowns and round house walls, in the terrain's aAO attribute, so things sit on the
// ground at every tier even where the sun's shadow is off. v1's discAOSteps (world3d/baked-ao.ts) does the discs; this adds the
// footprint skirt (a rectangle grown by a few metres, dark at the wall and fading out) and does both in one vertex bucketing.
// Worker time only: nothing here runs on the phone's frame.
import { pause, type Steps } from '../shared/steps'
import type { TerrainAO } from '../shared-scene/baked-ao'

/** A crown pool: centre, radius and the darkest share at the trunk (0..1), as v1's disc */
export type PoolDisc = readonly [x: number, z: number, r: number, depth: number]

/** A wall skirt: a house footprint (centre, unit axis u, width along u, depth across), the skirt's reach and its darkest share at the wall */
export interface PoolRect {
  cx: number
  cz: number
  ux: number
  uz: number
  w: number
  d: number
  reach: number
  depth: number
}

/** Crown pools and wall skirts: the radius the pool takes round a tree (1.3 x the crown) and the skirt of a house wall (v1 reached r + 3.5: a vertex a few metres from the wall must still catch it) */
export const POOL_CROWN_K = 1.3
export const POOL_WALL_M = 4.0
export const POOL_CROWN_DEPTH = { tall: 0.56, low: 0.38 } as const
export const POOL_WALL_DEPTH = 0.46

/** The darkening factor of a pool at a vertex: 1 - depth * (1 - d / reach)^2 (v1's falloff) */
export function poolFactor(d: number, reach: number, depth: number): number {
  if (d >= reach) return 1
  const f = 1 - d / reach
  return 1 - depth * f * f
}

/** The distance from (x, z) to the rectangle (0 inside it) */
export function rectDistance(r: PoolRect, x: number, z: number): number {
  const dx = x - r.cx
  const dz = z - r.cz
  const a = Math.abs(dx * r.ux + dz * r.uz) - r.w / 2
  const b = Math.abs(-dx * r.uz + dz * r.ux) - r.d / 2
  return Math.hypot(Math.max(a, 0), Math.max(b, 0))
}

/** Multiply the discs and the skirts into the terrain's aAO (vertices bucketed by 12 m cells once for both) */
export function* contactAOSteps(t: TerrainAO, discs: readonly PoolDisc[], rects: readonly PoolRect[]): Steps<void> {
  if (!discs.length && !rects.length) return
  const p = t.positions
  const cell = 12
  const buckets = new Map<number, number[]>()
  const key = (cx: number, cz: number) => (cx + 50000) * 100000 + (cz + 50000)
  for (let i = 0; i < t.ao.length; i++) {
    if (pause(i, 8000)) yield
    const k = key(Math.floor(p[3 * i] / cell), Math.floor(p[3 * i + 2] / cell))
    let b = buckets.get(k)
    if (!b) buckets.set(k, (b = []))
    b.push(i)
  }
  const each = (x0: number, x1: number, z0: number, z1: number, fn: (i: number) => void) => {
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
      for (let cz = Math.floor(z0 / cell); cz <= Math.floor(z1 / cell); cz++) {
        const b = buckets.get(key(cx, cz))
        if (b) for (const i of b) fn(i)
      }
    }
  }
  for (let n = 0; n < discs.length; n++) {
    if (pause(n, 400)) yield
    const [x, z, r, depth] = discs[n]
    each(x - r, x + r, z - r, z + r, (i) => {
      t.ao[i] *= poolFactor(Math.hypot(p[3 * i] - x, p[3 * i + 2] - z), r, depth)
    })
  }
  for (let n = 0; n < rects.length; n++) {
    if (pause(n, 200)) yield
    const r = rects[n]
    const ext = Math.hypot(r.w, r.d) / 2 + r.reach
    each(r.cx - ext, r.cx + ext, r.cz - ext, r.cz + ext, (i) => {
      t.ao[i] *= poolFactor(rectDistance(r, p[3 * i], p[3 * i + 2]), r.reach, r.depth)
    })
  }
  t.attr.needsUpdate = true
}

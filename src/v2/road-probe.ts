// World v2 road-above probe (job J13), pure: is the DRAWN ground under and beside every road lower than the road?
//
// Walks the profile samples of the lines every `stepM` metres and compares the road height with the drawn terrain's
// height at the centre line and at +-(half width + 1 m). Ground more than ABOVE_TOL_M over the road surface is a
// poke-through ("above"); ground more than FLOAT_M under a ground-level road is a road hanging in the air with
// nothing to meet ("floating"). Skip tunnels. Bridges may have air below them, but terrain must stay below the deck.
import { STRIP_HALF_M } from './cell-terrain'
import type { ProfileClass, ProfileKind } from './road-profile'

/** Ground this much over the road surface (centre crown 0.07) is in the road's way, metres */
export const ABOVE_TOL_M = 0.03
/** A ground-level road this much over the drawn ground has air under it (the skirt reaches 1.5 m down) */
export const FLOAT_M = 1.5
export const PROBE_STEP_M = 5
/** Metres past the carriageway edge the probe also looks (the shoulder) */
export const SHOULDER_M = 1
/**
 * Ground over the road on the shoulder (half width + SHOULDER_M) that still reads as a kerb: the shoulder strip is gravel, and a
 * footway or a neighbouring street at another height (sidewalks profile apart from their street, 0.2 to 0.5 m) owns that ground.
 * The carriageway itself (centre and both edges) has ABOVE_TOL_M
 */
export const SHOULDER_TOL_M = 0.3

export interface ProbeLine {
  half?: Float32Array
  wayId: number
  cls: ProfileClass
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  y: ArrayLike<number>
  kind: ArrayLike<ProfileKind> | ProfileKind[]
}

export interface RoadProbeHit {
  wayId: number
  x: number
  z: number
  /** -1 left edge, 0 centre, 1 right edge, +-2 the shoulder beyond it */
  side: -2 | -1 | 0 | 1 | 2
  /** Ground minus road, metres */
  over: number
  kind: 'above' | 'floating'
  /** The road's own height and kind at the point, and what the nearest road is there (filled by the caller, dev) */
  roadY?: number
  roadKind?: ProfileKind
  why?: unknown
}

export interface RoadProbeResult {
  points: number
  /** Probe points with no terrain triangle under them */
  holes: number
  above: number
  floating: number
  /** Shoulder points more than FLOAT_M over the ground: an embankment under the road's edge (steep fill), not a hanging road; reported apart */
  embankment: number
  /** Poke-throughs hidden under another road's carriageway at the same height (a path under a street): not counted in `above` */
  covered: number
  /** Largest ground-over-road, metres */
  worstAbove: number
  worstFloat: number
  /** The first few offenders, worst first */
  worst: RoadProbeHit[]
  /** Every 200th poke-through over 0.2 m (dev diagnosis of the bulk, not the worst) */
  sample: RoadProbeHit[]
  /** Above counts by where on the road (centre, left edge, right edge), by class and by how far over (0.03, 0.2, 1, 3 m) */
  aboveBy: { side: number[] /* centre, edges, shoulders */; cls: Record<string, number>; bins: number[] }
}

export const emptyProbe = (): RoadProbeResult => ({ points: 0, holes: 0, above: 0, floating: 0, embankment: 0, covered: 0, worstAbove: 0, worstFloat: 0, worst: [], sample: [], aboveBy: { side: [0, 0, 0], cls: {}, bins: [0, 0, 0, 0] } })

export function mergeProbe(into: RoadProbeResult, from: RoadProbeResult, keep = 12): RoadProbeResult {
  into.points += from.points
  into.holes += from.holes
  into.above += from.above
  into.floating += from.floating
  into.embankment += from.embankment
  into.covered += from.covered
  for (let i = 0; i < 3; i++) into.aboveBy.side[i] += from.aboveBy.side[i]
  for (let i = 0; i < 4; i++) into.aboveBy.bins[i] += from.aboveBy.bins[i]
  for (const [k, v] of Object.entries(from.aboveBy.cls)) into.aboveBy.cls[k] = (into.aboveBy.cls[k] ?? 0) + v
  into.sample.push(...from.sample)
  into.worstAbove = Math.max(into.worstAbove, from.worstAbove)
  into.worstFloat = Math.max(into.worstFloat, from.worstFloat)
  into.worst = [...into.worst, ...from.worst].sort((a, b) => Math.abs(b.over) - Math.abs(a.over)).slice(0, keep)
  return into
}

export interface ProbeBounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

const COVER_CELL_M = 16
/** Segments are indexed this far around themselves (the widest strip half width) */
const COVER_PAD_M = 6
/** Another road's strip is this much short of the ground and still hides it (the crown is 0.07 above its edge) */
const COVER_TOL_M = 0.03

/** A grid of the lines' segments: `covers(wayId, x, z, ground)` is true when another way's carriageway stands at or over the ground there */
function coverIndex(lines: readonly ProbeLine[]) {
  const grid = new Map<number, number[]>()
  const segs: number[] = []
  const key = (cx: number, cz: number) => cx * 73856093 + cz * 19349663
  lines.forEach((l, li) => {
    for (let i = 0; i + 1 < l.sx.length; i++) {
      const id = segs.length / 3
      segs.push(li, i, 0)
      const x0 = Math.floor((Math.min(l.sx[i], l.sx[i + 1]) - COVER_PAD_M) / COVER_CELL_M)
      const x1 = Math.floor((Math.max(l.sx[i], l.sx[i + 1]) + COVER_PAD_M) / COVER_CELL_M)
      const z0 = Math.floor((Math.min(l.sz[i], l.sz[i + 1]) - COVER_PAD_M) / COVER_CELL_M)
      const z1 = Math.floor((Math.max(l.sz[i], l.sz[i + 1]) + COVER_PAD_M) / COVER_CELL_M)
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const k = key(cx, cz)
        const a = grid.get(k)
        if (a) a.push(id)
        else grid.set(k, [id])
      }
    }
  })
  return (wayId: number, x: number, z: number, ground: number): boolean => {
    const ids = grid.get(key(Math.floor(x / COVER_CELL_M), Math.floor(z / COVER_CELL_M)))
    if (!ids) return false
    for (const id of ids) {
      const l = lines[segs[3 * id]]
      if (l.wayId === wayId) continue
      const i = segs[3 * id + 1]
      const kind = l.kind[i]
      if (kind === 'tunnel') continue
      const ax = l.sx[i]
      const az = l.sz[i]
      const dx = l.sx[i + 1] - ax
      const dz = l.sz[i + 1] - az
      const len2 = dx * dx + dz * dz
      if (len2 < 1e-9) continue
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2))
      const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u))
      const half = l.half ? l.half[i] + (l.half[i + 1] - l.half[i]) * u : STRIP_HALF_M[l.cls]
      if (d > half) continue
      const y = l.y[i] + (l.y[i + 1] - l.y[i]) * u
      if (y >= ground - COVER_TOL_M) return true
    }
    return false
  }
}

/** Probe the lines inside `bounds` (half open on the max side so two cells never count a point twice) */
export function probeRoads(lines: readonly ProbeLine[], bounds: ProbeBounds, ground: (x: number, z: number) => number, stepM = PROBE_STEP_M, near?: { x: number; z: number; r: number }): RoadProbeResult {
  const out = emptyProbe()
  const covers = coverIndex(lines)
  for (const l of lines) {
    const n = l.sx.length
    if (n < 2) continue
    const nominal = STRIP_HALF_M[l.cls]
    for (let i = 0; i + 1 < n; i++) {
      const ax = l.sx[i]
      const az = l.sz[i]
      const bx = l.sx[i + 1]
      const bz = l.sz[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 1e-6) continue
      const nx = -(bz - az) / len
      const nz = (bx - ax) / len
      const k = Math.max(1, Math.round(len / stepM))
      for (let j = 0; j < k; j++) {
        const u = j / k
        const half = l.half ? l.half[i] + (l.half[i + 1] - l.half[i]) * u : nominal
        const kind = l.kind[u < 0.5 ? i : i + 1]
        if (kind === 'tunnel') continue
        const px = ax + (bx - ax) * u
        const pz = az + (bz - az) * u
        if (px < bounds.minX || px >= bounds.maxX || pz < bounds.minZ || pz >= bounds.maxZ) continue
        if (near && Math.hypot(px - near.x, pz - near.z) > near.r) continue
        const y = l.y[i] + (l.y[i + 1] - l.y[i]) * u
        for (const side of [0, -1, 1, -2, 2] as const) {
          if (kind === 'bridge' && Math.abs(side) === 2) continue
          const off = side === 0 ? 0 : Math.sign(side) * (half + (Math.abs(side) === 2 ? SHOULDER_M : 0))
          const x = px + nx * off
          const z = pz + nz * off
          if (x < bounds.minX || x >= bounds.maxX || z < bounds.minZ || z >= bounds.maxZ) continue
          const gy = ground(x, z)
          // No triangle under the point (a gap in the sampler's bins): not a road defect, counted apart
          if (Number.isNaN(gy)) {
            out.holes++
            continue
          }
          const over = gy - y
          out.points++
          if (over > (Math.abs(side) === 2 ? SHOULDER_TOL_M : ABOVE_TOL_M)) {
            if (covers(l.wayId, x, z, gy)) {
              out.covered++
              continue
            }
            out.above++
            out.aboveBy.side[side === 0 ? 0 : Math.abs(side) === 1 ? 1 : 2]++
            out.aboveBy.cls[l.cls] = (out.aboveBy.cls[l.cls] ?? 0) + 1
            out.aboveBy.bins[over > 3 ? 3 : over > 1 ? 2 : over > 0.2 ? 1 : 0]++
            if (over > 0.2 && over <= 1 && out.aboveBy.bins[1] % 200 === 0) out.sample.push({ wayId: l.wayId, x, z, side, over, kind: 'above', roadY: y, roadKind: kind })
            if (over > out.worstAbove) out.worstAbove = over
            out.worst.push({ wayId: l.wayId, x, z, side, over, kind: 'above', roadY: y, roadKind: kind })
          } else if (-over > FLOAT_M && kind !== 'bridge') {
            if (Math.abs(side) === 2) {
              out.embankment++
              continue
            }
            out.floating++
            if (-over > out.worstFloat) out.worstFloat = -over
            out.worst.push({ wayId: l.wayId, x, z, side, over, kind: 'floating', roadY: y, roadKind: kind })
          }
        }
      }
    }
  }
  out.worst.sort((a, b) => Math.abs(b.over) - Math.abs(a.over))
  out.worst.length = Math.min(out.worst.length, 12)
  return out
}

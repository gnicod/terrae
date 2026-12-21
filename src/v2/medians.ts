// World v2 dual carriageways (job J13b, junctions perfect): the island between two one-way carriageways, pure.
//
// Two one-way ways of a road class that run side by side in opposite directions (a divided road, a slip road beside its main road)
// leave a strip of bare terrain between their edges. That strip becomes a kerbed surface: for every sample of the pair the ribbon
// runs from one carriageway's edge to the other's. This module finds the pairs and the ribbon points; cell-medians.ts builds them.
import { pause, runSync, type Steps } from '../shared/steps'
import { STRIP_HALF_M } from './cell-terrain'
import type { ProfileClass } from './road-profile'

export interface MedianLine {
  wayId: number
  cls: ProfileClass
  /** Direction of travel against the way's vertex order: 1 forward, -1 backward, 0 two-way */
  ow: 1 | -1 | 0
  /** The profile samples: position and surface height */
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  y: ArrayLike<number>
  /** A divided road keeps one name or ref on both carriageways: a pair without it is two streets, not a road with a median */
  name?: string
  ref?: string
}

export interface MedianPoint {
  /** Edge of the first carriageway facing the second, and its surface height */
  ax: number
  az: number
  ay: number
  /** Edge of the second carriageway facing the first */
  bx: number
  bz: number
  by: number
  /** The sample of the first carriageway, and the sample of the second the foot lies after */
  ia?: number
  ib?: number
}

export interface Median {
  a: number
  b: number
  points: MedianPoint[]
  /** Widest edge to edge distance and steepest height change across the ribbon (metres per metre) */
  widest: number
  crossSlope: number
  /** Points where the island needs a retaining wall face (steeper across than MEDIAN_SLOPE_MAX) */
  walls: number
}

/** The classes a divided road comes in (road-network.ts couples the heights of the same pairs) */
export const MEDIAN_CLASSES: ReadonlySet<ProfileClass> = new Set(['motorway', 'primary', 'secondary', 'tertiary'])
/** Centre lines further apart than this are two roads, not a divided one */
export const MEDIAN_MAX_M = 32
/** Edges closer than this are one carriageway (nothing to fill) */
export const MEDIAN_MIN_GAP_M = 0.3
/** A pair must run side by side for this many samples */
export const MEDIAN_MIN_SAMPLES = 3
/** Across a ribbon a height change steeper than this reads as a wall, not a verge: the island top keeps this slope from the
 * higher carriageway and a retaining wall face drops to the lower one (cell-medians.ts) */
export const MEDIAN_SLOPE_MAX = 0.35
/** Carriageways further apart in height than this are two roads on two levels (hairpin legs, a quai over the low quai, a road
 * over its underpass), not a divided road: no island between them, the ground between them is the terrain's */
export const MEDIAN_WALL_MAX_M = 6
const GRID_M = 48

/** Nearest point of the polyline `l` to (px, pz) within samples lo..hi: position, height, segment direction */
function foot(l: MedianLine, px: number, pz: number, lo: number, hi: number): { x: number; z: number; y: number; dx: number; dz: number; d: number; end: boolean; i: number } | null {
  let best: { x: number; z: number; y: number; dx: number; dz: number; d: number; end: boolean; i: number } | null = null
  for (let i = Math.max(1, lo); i <= Math.min(l.sx.length - 1, hi); i++) {
    const ax = l.sx[i - 1]
    const az = l.sz[i - 1]
    const dx = l.sx[i] - ax
    const dz = l.sz[i] - az
    const l2 = dx * dx + dz * dz
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0
    const x = ax + t * dx
    const z = az + t * dz
    const d = Math.hypot(px - x, pz - z)
    if (!best || d < best.d) best = { x, z, y: l.y[i - 1] + (l.y[i] - l.y[i - 1]) * t, dx, dz, d, end: (i === 1 && t === 0) || (i === l.sx.length - 1 && t === 1), i: i - 1 }
  }
  return best
}

export function findMedians(lines: readonly MedianLine[]): Median[] {
  return runSync(findMediansSteps(lines))
}

export function* findMediansSteps(lines: readonly MedianLine[]): Steps<Median[]> {
  const cands = lines.filter((l) => !!l.ow && MEDIAN_CLASSES.has(l.cls) && l.sx.length >= MEDIAN_MIN_SAMPLES)
  if (cands.length < 2) return []
  const grid = new Map<number, Array<{ li: number; i: number }>>()
  const key = (cx: number, cz: number) => (cx + 1e5) * 2e5 + (cz + 1e5)
  let samples = 0
  for (let li = 0; li < cands.length; li++) {
    const l = cands[li]
    for (let i = 0; i < l.sx.length; i++) {
      if (pause(++samples, 512)) yield
      const k = key(Math.floor(l.sx[i] / GRID_M), Math.floor(l.sz[i] / GRID_M))
      let a = grid.get(k)
      if (!a) grid.set(k, (a = []))
      a.push({ li, i })
    }
  }
  const out: Median[] = []
  for (let ai = 0; ai < cands.length; ai++) {
    const A = cands[ai]
    if (!A.name && !A.ref) continue
    const hA = STRIP_HALF_M[A.cls]
    type Partner = { li: number; p: MedianPoint; gap: number }
    const partner: Array<Partner | null> = new Array(A.sx.length).fill(null)
    for (let i = 0; i < A.sx.length; i++) {
      if (pause(++samples, 48)) yield
      const i0 = Math.max(0, i - 1)
      const i1 = Math.min(A.sx.length - 1, i + 1)
      const dax = (A.sx[i1] - A.sx[i0]) * A.ow
      const daz = (A.sz[i1] - A.sz[i0]) * A.ow
      const dal = Math.hypot(dax, daz)
      if (dal < 1e-6) continue
      const cx = Math.floor(A.sx[i] / GRID_M)
      const cz = Math.floor(A.sz[i] / GRID_M)
      const seen = new Map<number, number>()
      for (let u = -1; u <= 1; u++) {
        for (let v = -1; v <= 1; v++) {
          const bucket = grid.get(key(cx + u, cz + v))
          if (!bucket) continue
          for (const e of bucket) {
            if (e.li === ai) continue
            const B = cands[e.li]
            if (!((A.name && A.name === B.name) || (A.ref && A.ref === B.ref))) continue
            const x = B.sx[e.i] - A.sx[i], z = B.sz[e.i] - A.sz[i]
            const d2 = x * x + z * z
            if (d2 < (seen.get(e.li) ?? Infinity)) seen.set(e.li, d2)
          }
        }
      }
      let best: Partner | null = null
      for (const [li, near2] of seen) {
        if (near2 > (MEDIAN_MAX_M + 8) ** 2) continue
        const B = cands[li]
        const f = foot(B, A.sx[i], A.sz[i], 0, B.sx.length)
        if (!f || f.d > MEDIAN_MAX_M || f.end) continue
        // Opposite directions of travel, side by side (the foot is not at an end of B unless B really ends there)
        const dbl = Math.hypot(f.dx, f.dz)
        if (dbl < 1e-6) continue
        const dot = (dax * f.dx * B.ow + daz * f.dz * B.ow) / (dal * dbl)
        if (dot > -0.7) continue
        const hB = STRIP_HALF_M[B.cls]
        const gap = f.d - hA - hB
        if (gap < MEDIAN_MIN_GAP_M) continue
        if (Math.abs(f.y - A.y[i]) > MEDIAN_WALL_MAX_M) continue
        const ux = (f.x - A.sx[i]) / f.d
        const uz = (f.z - A.sz[i]) / f.d
        if (!best || f.d < best.gap + hA + hB) {
          best = { li, gap, p: { ax: A.sx[i] + ux * hA, az: A.sz[i] + uz * hA, ay: A.y[i], bx: f.x - ux * hB, bz: f.z - uz * hB, by: f.y, ia: i, ib: f.i } }
        }
      }
      partner[i] = best
    }
    // Runs of samples with the same partner way; the pair is reported by its lower way id only
    let i = 0
    while (i < partner.length) {
      const p = partner[i]
      if (!p) {
        i++
        continue
      }
      let j = i
      while (j + 1 < partner.length && partner[j + 1] && partner[j + 1]!.li === p.li) j++
      const B = cands[p.li]
      if (A.wayId < B.wayId && j - i + 1 >= MEDIAN_MIN_SAMPLES) {
        const pts = partner.slice(i, j + 1).map((q) => q!.p)
        let widest = 0
        let slope = 0
        let walls = 0
        for (const q of pts) {
          const w = Math.hypot(q.bx - q.ax, q.bz - q.az)
          widest = Math.max(widest, w)
          const sl = Math.abs(q.by - q.ay) / Math.max(w, 0.5)
          slope = Math.max(slope, sl)
          if (sl > MEDIAN_SLOPE_MAX) walls++
        }
        out.push({ a: A.wayId, b: B.wayId, points: pts, widest, crossSlope: slope, walls })
      }
      i = j + 1
    }
  }
  return out
}

export interface MedianStats {
  medians: number
  /** Ribbons steeper across than MEDIAN_SLOPE_MAX somewhere: their island has a retaining wall face there */
  steep: number
}

export const emptyMedianStats = (): MedianStats => ({ medians: 0, steep: 0 })

/**
 * The island top at a ribbon point: the higher edge at its carriageway's height, the lower edge no more than MEDIAN_SLOPE_MAX
 * x width below it (the rest is the wall face down to the lower carriageway)
 */
export function islandTop(p: MedianPoint): { a: number; b: number } {
  const w = Math.max(Math.hypot(p.bx - p.ax, p.bz - p.az), 0.5)
  const drop = MEDIAN_SLOPE_MAX * w
  if (p.ay >= p.by) return { a: p.ay, b: Math.max(p.by, p.ay - drop) }
  return { a: Math.max(p.ay, p.by - drop), b: p.by }
}

export function medianStats(ms: readonly Median[], inBounds: (x: number, z: number) => boolean = () => true): MedianStats {
  const s = emptyMedianStats()
  for (const m of ms) {
    const p = m.points[Math.floor(m.points.length / 2)]
    if (!inBounds(p.ax, p.az)) continue
    s.medians++
    if (m.crossSlope > MEDIAN_SLOPE_MAX) s.steep++
  }
  return s
}

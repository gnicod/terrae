// Bridges and tunnels from OpenMapTiles `brunnel`: which stretches of our route are on a
// bridge or in a tunnel (matched by geometry: a bridge or tunnel way running along our
// road), and how a bridge stands (stone arches for short, low bridges over water, pillars
// for long or high ones). Pure.

import type { RouteIndex } from './route-index'
import type { Track } from './route-track'

export interface Stretch {
  /** Metres along the route */
  s0: number
  s1: number
  kind: 'bridge' | 'tunnel'
}

export interface BrunnelLine {
  points: Array<[number, number]>
  kind: 'bridge' | 'tunnel'
}

/** A bridge or tunnel way is ours when this share of it runs along our road */
const SHARE = 0.6
const NEAR_M = 6
const PARALLEL_COS = 0.85
/** Matches further apart along our route than this are separate passes over the way */
const RUN_GAP_M = 40

/** The stretches of our route on a bridge or in a tunnel, merged and sorted */
export function routeStretches(track: Track, index: RouteIndex, lines: readonly BrunnelLine[]): Stretch[] {
  const out: Stretch[] = []
  for (const line of lines) {
    const pts: Array<[number, number]> = []
    for (let k = 0; k < line.points.length; k++) {
      const [x, z] = line.points[k]
      if (k > 0) {
        const [px, pz] = line.points[k - 1]
        const n = Math.max(1, Math.ceil(Math.hypot(x - px, z - pz) / 4))
        for (let q = 1; q <= n; q++) pts.push([px + ((x - px) * q) / n, pz + ((z - pz) * q) / n])
      } else pts.push([x, z])
    }
    if (pts.length < 2) continue
    const ss: number[] = []
    for (let k = 0; k < pts.length; k++) {
      const near = index.distanceToLine(pts[k][0], pts[k][1], NEAR_M)
      if (near.i < 0) continue
      const a = pts[Math.max(0, k - 1)]
      const b = pts[Math.min(pts.length - 1, k + 1)]
      const dx = b[0] - a[0]
      const dz = b[1] - a[1]
      const j = Math.min(track.n - 2, near.i)
      const rx = track.x[j + 1] - track.x[j]
      const rz = track.z[j + 1] - track.z[j]
      const c = Math.abs(dx * rx + dz * rz) / ((Math.hypot(dx, dz) || 1) * (Math.hypot(rx, rz) || 1))
      if (c >= PARALLEL_COS) ss.push(track.s[near.i])
    }
    if (ss.length < 2 || ss.length < pts.length * SHARE) continue
    // A route that passes the same bridge twice (a loop back to its start, an out-and-back)
    // matches it at two places: one stretch per pass, never one from the first to the last
    ss.sort((a, b) => a - b)
    let a = 0
    for (let k = 1; k <= ss.length; k++) {
      if (k < ss.length && ss[k] - ss[k - 1] <= RUN_GAP_M) continue
      const run = k - a
      const s0 = Math.max(0, ss[a] - 2)
      const s1 = Math.min(track.total, ss[k - 1] + 2)
      if (run >= 2 && s1 - s0 >= 8) out.push({ s0, s1, kind: line.kind })
      a = k
    }
  }
  out.sort((a, b) => a.s0 - b.s0)
  const merged: Stretch[] = []
  for (const st of out) {
    const last = merged[merged.length - 1]
    if (last && last.kind === st.kind && st.s0 <= last.s1 + 2) last.s1 = Math.max(last.s1, st.s1)
    else merged.push({ ...st })
  }
  return merged
}

/** The stretch of a kind containing distance s (with a margin), or null */
export function stretchAt(stretches: readonly Stretch[], s: number, kind?: Stretch['kind'], margin = 0): Stretch | null {
  for (const st of stretches) if ((!kind || st.kind === kind) && s >= st.s0 - margin && s <= st.s1 + margin) return st
  return null
}

export interface SupportPlan {
  kind: 'arches' | 'pillars' | 'none'
  /** Arch spans [from, to] or pillar positions (both in metres along the bridge from its start) */
  spans: Array<[number, number]>
  pillars: number[]
}

/**
 * How a bridge stands: stone arches when it is short (≤ 90 m), low (≤ 20 m over the ground)
 * and over water; pillars every ~30 m otherwise; nothing for a short low deck (≤ 12 m)
 */
export function supportPlan(length: number, height: number, overWater: boolean): SupportPlan {
  if (length <= 12 && height <= 6) return { kind: 'none', spans: [], pillars: [] }
  if (overWater && length <= 90 && height <= 20) {
    const n = Math.max(1, Math.round(length / 18))
    const w = length / n
    return { kind: 'arches', spans: Array.from({ length: n }, (_, k) => [k * w, (k + 1) * w] as [number, number]), pillars: [] }
  }
  const n = Math.max(1, Math.round(length / 30))
  return { kind: 'pillars', spans: [], pillars: Array.from({ length: n - 1 }, (_, k) => ((k + 1) * length) / n) }
}

// A route that rides the same road twice (an out-and-back, a lap, a descent of the climb)
// comes as two lines a few metres apart: the planner's legs for each direction never
// coincide. Drawn as they are, that is two carriageways side by side with a ridge of
// shoulders between. Here a later pass within MERGE_D_M of an earlier one, running along it,
// is moved onto the earlier pass (position and height), easing in and out over BLEND_M, so
// the road is drawn once and both passes ride it. Pure (no three.js).

import { MAX_GRADE, trackAt, type Track } from './route-track'

/** A later pass this close to an earlier one (and running along it) is the same road */
export const MERGE_D_M = 9
/** The two passes must be this far apart along the route (a hairpin's legs are not the same road) */
export const MERGE_GAP_M = 150
/** The later pass eases onto the earlier one over this length */
export const MERGE_BLEND_M = 30
/** Nor a road under or over ours (a hairpin stacked above, a bridge) */
const MERGE_DY_M = 4
const PARALLEL_COS = 0.85

export interface LegMerge {
  /** Per sample: how far it has moved onto an earlier pass (1 = the same road, drawn once) */
  w: Float32Array
  /** Per sample: metres along the route of the earlier pass it lies on (NaN when none) */
  master: Float64Array
  /** Per sample: 1 running the same way as the earlier pass, -1 the other way */
  dir: Int8Array
  /** Any sample merged at all */
  any: boolean
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Move later passes onto earlier ones, in place (x, z, y). Returns the merge per sample */
export function mergeRepeatedPasses(track: Track, { maxD = MERGE_D_M, minGap = MERGE_GAP_M, blendM = MERGE_BLEND_M } = {}): LegMerge {
  const n = track.n
  const w = new Float32Array(n)
  const master = new Float64Array(n).fill(NaN)
  const dir = new Int8Array(n)
  const cell = 12
  const grid = new Map<number, number[]>()
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)
  for (let j = 0; j + 1 < n; j++) {
    const x0 = Math.floor(Math.min(track.x[j], track.x[j + 1]) / cell)
    const x1 = Math.floor(Math.max(track.x[j], track.x[j + 1]) / cell)
    const z0 = Math.floor(Math.min(track.z[j], track.z[j + 1]) / cell)
    const z1 = Math.floor(Math.max(track.z[j], track.z[j + 1]) / cell)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = key(cx, cz)
        let a = grid.get(k)
        if (!a) grid.set(k, (a = []))
        a.push(j)
      }
    }
  }
  // Matches on the original lines: the earlier segment and where on it
  const segOf = new Int32Array(n).fill(-1)
  const uOf = new Float64Array(n)
  const dOf = new Float64Array(n).fill(Infinity)
  // Hysteresis: a run holds while within twice the distance, so a brief split on a bend does not break it
  const holdD = maxD * 2
  for (let i = 1; i + 1 < n; i++) {
    const x = track.x[i]
    const z = track.z[i]
    const hx = track.x[i + 1] - track.x[i - 1]
    const hz = track.z[i + 1] - track.z[i - 1]
    const hl = Math.hypot(hx, hz) || 1
    const r = Math.ceil(holdD / cell)
    const cx = Math.floor(x / cell)
    const cz = Math.floor(z / cell)
    let best = holdD
    for (let a = -r; a <= r; a++) {
      for (let b = -r; b <= r; b++) {
        const arr = grid.get(key(cx + a, cz + b))
        if (!arr) continue
        for (const j of arr) {
          if (track.s[j + 1] > track.s[i] - minGap) continue
          const vx = track.x[j + 1] - track.x[j]
          const vz = track.z[j + 1] - track.z[j]
          const len2 = vx * vx + vz * vz
          if (len2 <= 0) continue
          const u = Math.max(0, Math.min(1, ((x - track.x[j]) * vx + (z - track.z[j]) * vz) / len2))
          const d = Math.hypot(track.x[j] + vx * u - x, track.z[j] + vz * u - z)
          if (d >= best) continue
          const cos = (vx * hx + vz * hz) / (Math.sqrt(len2) * hl)
          if (Math.abs(cos) < PARALLEL_COS) continue
          const y = track.y[j] + (track.y[j + 1] - track.y[j]) * u
          if (Math.abs(y - track.y[i]) > MERGE_DY_M) continue
          best = d
          segOf[i] = j
          uOf[i] = u
          dOf[i] = d
          dir[i] = cos >= 0 ? 1 : -1
        }
      }
    }
  }
  // A pass that finishes on an earlier one (a loop back to the start village) stays on it to
  // the end: easing off there would leave a short stub of road ending in a cap across the
  // earlier pass (the founder's Etrepigney km 0.2 line). The last sample takes the same segment
  if (n >= 3 && segOf[n - 2] >= 0) {
    const j = segOf[n - 2]
    const vx = track.x[j + 1] - track.x[j]
    const vz = track.z[j + 1] - track.z[j]
    const len2 = vx * vx + vz * vz
    const x = track.x[n - 1]
    const z = track.z[n - 1]
    const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - track.x[j]) * vx + (z - track.z[j]) * vz) / len2)) : 0
    const d = Math.hypot(track.x[j] + vx * u - x, track.z[j] + vz * u - z)
    if (d < holdD) {
      segOf[n - 1] = j
      uOf[n - 1] = u
      dOf[n - 1] = Math.min(d, dOf[n - 2])
      dir[n - 1] = dir[n - 2]
    }
  }
  // Runs of matched samples long enough to ease in and out
  let any = false
  for (let i = 0; i < n;) {
    if (segOf[i] < 0) {
      i++
      continue
    }
    let e = i
    while (e + 1 < n && segOf[e + 1] >= 0) e++
    const E = e
    // Trim the run's ends to where the passes are truly close; it must hold a close stretch at all
    while (i <= e && dOf[i] >= maxD) segOf[i++] = -1
    while (e >= i && dOf[e] >= maxD) segOf[e--] = -1
    if (e < i) {
      i = E + 1
      continue
    }
    const s0 = track.s[i]
    const s1 = track.s[e]
    // A run that reaches the route's end holds to it (no easing off)
    const toEnd = e === n - 1
    if (s1 - s0 >= (toEnd ? blendM + 10 : 2 * blendM + 10)) {
      for (let k = i; k <= e; k++) w[k] = Math.min(smoothstep(0, blendM, track.s[k] - s0), toEnd ? 1 : smoothstep(0, blendM, s1 - track.s[k]))
      any = true
    } else for (let k = i; k <= e; k++) segOf[k] = -1
    i = E + 1
  }
  // Apply in route order: an earlier pass is final before a later one moves onto it
  for (let i = 0; i < n; i++) {
    const j = segOf[i]
    if (j < 0) continue
    const u = uOf[i]
    master[i] = track.s[j] + (track.s[j + 1] - track.s[j]) * u
    if (w[i] <= 0) continue
    const tx = track.x[j] + (track.x[j + 1] - track.x[j]) * u
    const tz = track.z[j] + (track.z[j + 1] - track.z[j]) * u
    const ty = track.y[j] + (track.y[j + 1] - track.y[j]) * u
    track.x[i] += (tx - track.x[i]) * w[i]
    track.z[i] += (tz - track.z[i]) * w[i]
    track.y[i] += (ty - track.y[i]) * w[i]
  }
  const legs = { w, master, dir, any }
  if (any) levelJoins(track, legs)
  return legs
}

/** The merge weight at metres along the route (linear between samples) */
export function mergeAt(m: LegMerge, track: Track, s: number): number {
  if (!m.any) return 0
  const step = track.s[1] - track.s[0]
  const i = Math.max(0, Math.min(track.n - 2, Math.floor(s / step)))
  const t = Math.max(0, Math.min(1, (s - track.s[i]) / step))
  return m.w[i] + (m.w[i + 1] - m.w[i]) * t
}

/**
 * Re-pin merged later passes' heights onto their earlier drawn master pass after chunk fine-DEM
 * reprofiling or bridge/tunnel straightening so a return leg never sinks beneath the first pass's road mesh
 */
export function syncMergedPasses(track: Track, m: LegMerge, unlocked?: (i: number) => boolean, canEase = unlocked): void {
  if (!m.any || track.n < 2) return
  for (let i = 0; i < track.n; i++) {
    if (!(m.w[i] > 0) || Number.isNaN(m.master[i])) continue
    if (unlocked && !unlocked(i)) continue
    const ty = trackAt(track, m.master[i]).y
    track.y[i] += (ty - track.y[i]) * m.w[i]
  }
  levelJoins(track, m, canEase)
}

/**
 * The ribbons overlap before their centre lines coincide. At a fork the
 * first parallel sample may already sit on the other road (Étrepigney).
 * Keep the horizontal easing but meet the drawn height at the overlap,
 * easing the grade on the approach instead of through the junction.
 */
function levelJoins(track: Track, m: LegMerge, unlocked?: (i: number) => boolean): void {
  const { n, s, x, z, y } = track
  const { master, w } = m
  // Walk from a fork towards the shared road. A run ending at the finish
  // has no second fork. Skip isolated samples and disconnected matches.
  const join = (edge: number, step: 1 | -1) => {
    let a = edge
    while (a >= 0 && a < n && w[a] < 1 && Number.isFinite(master[a])) {
      const p = trackAt(track, master[a])
      if (Math.hypot(p.x - x[a], p.z - z[a]) <= 6) break
      a += step
    }
    if (!Number.isFinite(master[a]) || w[a] >= 1) return
    let end = a
    while (w[end] < 1) {
      const j = end + step
      if (!Number.isFinite(master[j]) || w[j] <= w[end] || Math.abs(master[j] - master[end]) > 2 * Math.abs(s[j] - s[end])) return
      if (unlocked && !unlocked(end)) return
      end = j
    }
    if (unlocked && !unlocked(end)) return
    const target = trackAt(track, master[a]).y
    // Leave grade-separated roads alone even after a later DEM update.
    const offset = Math.abs(target - y[a])
    if (offset > MERGE_DY_M) return
    // A tight bend can jump several metres along the earlier pass in a
    // single step. Validate the projected grades before pinning any of it.
    let lastY = target
    for (let j = a + step; j !== end + step; j += step) {
      const next = trackAt(track, master[j]).y
      if (Math.abs(next - lastY) > MAX_GRADE * Math.abs(s[j] - s[j - step])) return
      lastY = next
    }
    let start = a
    const approach = Math.min(120, Math.max(48, 68 * Math.sqrt(offset)))
    while (Math.abs(s[start] - s[a]) < approach) {
      const j = start - step
      if (j < 0 || j >= n || (w[j] > 0 && w[j] >= w[start]) || (unlocked && !unlocked(j))) break
      start = j
    }
    const length = Math.abs(s[a] - s[start])
    if (length < 40 || offset > length * 0.06) return
    if (offset < 0.03) {
      // Already joined. Do not smooth the approach again on every sync.
      for (let j = a; j !== end; j += step) y[j] = trackAt(track, master[j]).y
      return
    }
    // A cubic Hermite approach matches the slopes at both ends.
    const from = y[start]
    const slope0 = (y[start + step] - from) / Math.abs(s[start + step] - s[start])
    const slope1 = (trackAt(track, master[a + step]).y - target) / Math.abs(s[a + step] - s[a])
    const height = (j: number) => {
      const t = Math.abs(s[j] - s[start]) / length
      const u = 1 - t
      return from + (target - from) * t * t * (3 - 2 * t) + length * t * u * (slope0 * u - slope1 * t)
    }
    // Keep an unsafe correction out of the ridden gradient.
    let prev = from
    for (let j = start + step; j !== a + step; j += step) {
      const next = height(j)
      if (Math.abs(next - prev) > MAX_GRADE * Math.abs(s[j] - s[j - step])) return
      prev = next
    }
    for (let j = start + step; j !== a; j += step) y[j] = height(j)
    for (let j = a; j !== end; j += step) y[j] = trackAt(track, master[j]).y
  }
  for (let i = 0; i < n; i++) {
    if (w[i] !== 0 || !Number.isFinite(master[i])) continue
    if (w[i + 1] > 0) join(i, 1)
    if (w[i - 1] > 0) join(i, -1)
  }
}

/** Where a point on a merged later pass lies on the road as drawn: the earlier pass's s and side (offset sign) */
export function canonicalS(m: LegMerge, track: Track, s: number, side: 1 | -1): { s: number; side: 1 | -1 } {
  if (!m.any) return { s, side }
  const step = track.s[1] - track.s[0]
  // A third pass lies on the second, which lies on the first
  for (let hop = 0; hop < 4; hop++) {
    const i = Math.max(0, Math.min(track.n - 1, Math.round(s / step)))
    if (!(m.w[i] >= 0.5) || Number.isNaN(m.master[i])) break
    s = m.master[i] + (s - track.s[i]) * m.dir[i]
    side = (side * m.dir[i]) as 1 | -1
  }
  return { s, side }
}

// The route as the 3D world's road: resampled every few metres in the local frame, its
// corners softened a little (a ribbon can't turn on a point), and its heights smoothed along
// the road with the same triangular average Route Check uses (lib/dem-elevation smoothAlong).
// The road and the HUD grade both read these heights, so the grade you see is the road you see.

import type { RoutePoint } from '../engine/route-point'
import { smoothAlong } from '../engine/dem'
import { despike, limitProfileCurvature, ROAD_GRADE_CHANGE_PER_10M, smoothLinearProfile } from './road-grade'
import type { LocalProjection } from './projection'

/** Resampling step along the road, metres */
export const TRACK_STEP_M = 4
/** Half-width of the triangular height average along the road, metres */
export const TRACK_SMOOTH_M = 75
/** Despike: heights further than this from the running median over ±SPIKE_WIN_M are spikes */
export const SPIKE_TOL_M = 4
export const SPIKE_WIN_M = 150
/** How far the profile may stray from its ±300 m trend, metres */
export const TREND_DEV_M = 1
/** Half-width of that trend, metres */
export const TREND_WIN_M = 300
/** The trend clamp works on steep road only (100 m grade from 7% to 11%): a gentle village rise keeps to the ground */
export const TREND_STEEP = [0.07, 0.11] as const
/** No road in the world is steeper than this over a 4 m step (the HUD and the trainer read it) */
export const MAX_GRADE = 0.25
/** Wheel contact lift over road centreline (matches road crown) and wheelbase offsets from bike local origin */
export const RIDER_SURFACE_LIFT_M = 0.07
export const BIKE_FRONT_WHEEL_M = 0.585
export const BIKE_REAR_WHEEL_M = 0.41

/**
 * The road profile the world, the HUD and the trainer all use: DEM spikes at hairpins,
 * cliffs and bridges removed (a symmetric running median over ±150 m; points off it by more than 4 m
 * take the median), then local-linear triangular smoothing along the road (±75 m, preserving true
 * slope right to the ends), kept within 1 m of its ±300 m trend on steep terrain (DEM bumps along
 * gorges and cliffs go, sustained steepness stays), then grade-capped (25%) and curvature-limited
 * so SRTM staircases never turn into steep walls followed by flat shelves
 */
export function cleanProfile(
  s: ArrayLike<number>,
  e: number[],
  { smoothM = TRACK_SMOOTH_M, cap = MAX_GRADE, maxChangePer10m = ROAD_GRADE_CHANGE_PER_10M }: { smoothM?: number; cap?: number; maxChangePer10m?: number } = {},
): number[] {
  const n = e.length
  if (n < 3) return [...e]
  const out = despike(s, e, SPIKE_WIN_M, SPIKE_TOL_M)
  const sm = smoothLinearProfile(s, out, smoothM)
  // A road keeps close to its own trend: within TREND_DEV_M of a ±300 m average. Sustained
  // steepness stays; a DEM bump along a gorge or a cliff (+20 m over 90 m) does not
  const trend = smoothAlong(Array.from(s), sm, TREND_WIN_M)
  // Only where the road is steep (gorges, hairpins: where the DEM lies); on gentle ground the
  // road follows the ground, or a village rise becomes a cut of metres with houses above it
  const g100 = (k: number) => {
    let a = k
    let b = k
    while (a > 0 && s[k] - s[a] < 50) a--
    while (b < n - 1 && s[b] - s[k] < 50) b++
    return s[b] > s[a] ? Math.abs(sm[b] - sm[a]) / (s[b] - s[a]) : 0
  }
  const steep = Array.from({ length: n }, (_, k) => {
    const t = Math.max(0, Math.min(1, (g100(k) - TREND_STEEP[0]) / (TREND_STEEP[1] - TREND_STEEP[0])))
    return t * t * (3 - 2 * t)
  })
  const w = smoothAlong(Array.from(s), steep, 100)
  for (let k = 0; k < n; k++) {
    const clamped = trend[k] + Math.max(-TREND_DEV_M, Math.min(TREND_DEV_M, sm[k] - trend[k]))
    sm[k] = sm[k] + (clamped - sm[k]) * Math.min(1, w[k] * 1.5)
  }
  // The clamp's corners smoothed out again, then bounded in both grade and grade rate-of-change
  const relaxed = smoothLinearProfile(s, sm, 40)
  return limitProfileCurvature(s, relaxed, { cap, maxChangePer10m })
}

/** Bridges and tunnels: a straight grade between their ends (never mutating samples outside [s0, s1] or overshooting below ground) */
export function straightenStretches(track: Track, stretches: ReadonlyArray<{ s0: number; s1: number }>): void {
  if (!stretches.length || track.n < 3) return
  const step = track.s[1] - track.s[0]
  if (!(step > 0)) return
  for (const st of stretches) {
    const i0 = Math.max(0, Math.floor(st.s0 / step))
    const i1 = Math.min(track.n - 1, Math.ceil(st.s1 / step))
    if (i1 - i0 < 2) continue
    const y0 = track.y[i0]
    const y1 = track.y[i1]
    const run = track.s[i1] - track.s[i0]
    for (let k = i0 + 1; k < i1; k++) track.y[k] = y0 + ((y1 - y0) * (track.s[k] - track.s[i0])) / run
  }
}
/** Grade is read over this much road (centred) */
export const GRADE_WINDOW_M = 25

export interface Track {
  /** Number of samples */
  n: number
  /** Distance of each sample from the start, metres */
  s: Float64Array
  x: Float64Array
  z: Float64Array
  /** Smoothed road height, metres above the origin altitude (the drawn 3D road height) */
  y: Float64Array
  /** Optional de-kinked elevation profile for physics/HUD/trainer grade when 3D road geometry holds flat junction mouths (World v2) */
  gradeY?: Float64Array
  /** Altitude of the origin (the route start), metres */
  baseAlt: number
  total: number
  /** True when the route was cut at `maxM` (review and test worlds: ?w3dmaxkm) */
  truncated: boolean
  /** Full route length, metres */
  routeTotal: number
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

/**
 * The route points as a track: resampled every `step` metres (the whole route: the world streams
 * along it in chunks, chunk-plan.ts; `maxM` cuts it for small test worlds), positions
 * averaged over ±`cornerM` (twice) so the ribbon never folds on a vertex, heights smoothed.
 * Null when there is nothing to ride (under 2 points or 0 m)
 */
export function buildTrack(
  points: readonly RoutePoint[],
  proj: LocalProjection,
  { step = TRACK_STEP_M, maxM = Infinity, smoothM = TRACK_SMOOTH_M, cornerM = 10, profiled = false }: { step?: number; maxM?: number; smoothM?: number; cornerM?: number; profiled?: boolean } = {},
): Track | null {
  if (points.length < 2) return null
  // Distances measured in the local frame (the same metres the world is drawn in)
  const px: number[] = []
  const pz: number[] = []
  const pe: number[] = []
  const pd: number[] = []
  let acc = 0
  for (let i = 0; i < points.length; i++) {
    const [x, z] = proj.toLocal(points[i].lng, points[i].lat)
    if (i > 0) {
      const d = Math.hypot(x - px[px.length - 1], z - pz[pz.length - 1])
      if (d < 0.05) continue
      acc += d
    }
    px.push(x)
    pz.push(z)
    pe.push(Number.isFinite(points[i].elevation) ? points[i].elevation : (pe[pe.length - 1] ?? 0))
    pd.push(acc)
  }
  if (px.length < 2 || !(acc > 0)) return null
  const routeTotal = acc
  const total = Math.min(routeTotal, maxM)
  const n = Math.max(2, Math.floor(total / step) + 1)
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  const ele: number[] = []
  let j = 0
  for (let k = 0; k < n; k++) {
    const d = k === n - 1 ? total : k * step
    while (j < pd.length - 2 && pd[j + 1] < d) j++
    const span = pd[j + 1] - pd[j]
    const t = span > 0 ? Math.min(1, Math.max(0, (d - pd[j]) / span)) : 0
    s[k] = d
    x[k] = lerp(px[j], px[j + 1], t)
    z[k] = lerp(pz[j], pz[j + 1], t)
    ele.push(lerp(pe[j], pe[j + 1], t))
  }
  // Soften the corners into smooth B-spline-like curves: three passes of a moving average over ±cornerM, ends pinned
  const w = Math.max(0, Math.round(cornerM / step))
  if (w > 0) {
    const rawX = x.slice()
    const rawZ = z.slice()
    for (let pass = 0; pass < 3; pass++) {
      const ox = Float64Array.from(x)
      const oz = Float64Array.from(z)
      for (let k = 1; k < n - 1; k++) {
        const r = Math.min(w, k, n - 1 - k)
        let sx = 0
        let sz = 0
        for (let q = -r; q <= r; q++) {
          sx += ox[k + q]
          sz += oz[k + q]
        }
        // Three smoothing passes can cut right across a switchback.
        // Taper the correction toward the survey trace as drift grows.
        // Leave the arc-length, height and resistance profiles untouched.
        const dx = sx / (2 * r + 1) - rawX[k]
        const dz = sz / (2 * r + 1) - rawZ[k]
        const scale = 1 / Math.sqrt(1 + (dx * dx + dz * dz) / 4)
        x[k] = rawX[k] + dx * scale
        z[k] = rawZ[k] + dz * scale
      }
    }
    // A broad average reaches the 2 m tether first at the apex. Redistribute
    // that one abrupt change of direction over the adjacent samples, still
    // inside each original survey point's disk. Keep distance and grade exact.
    const cx = new Float64Array(n)
    const cz = new Float64Array(n)
    // Projected descent on squared second differences. The fourth
    // difference has maximum gain 16 on an evenly spaced track.
    for (let pass = 0; pass < 32; pass++) {
      for (let k = 1; k < n - 1; k++) {
        const f = (s[k] - s[k - 1]) / (s[k + 1] - s[k - 1])
        cx[k] = 2 * (lerp(x[k - 1], x[k + 1], f) - x[k])
        cz[k] = 2 * (lerp(z[k - 1], z[k + 1], f) - z[k])
      }
      for (let k = 1; k < n - 1; k++) {
        const dx = x[k] + (2 * cx[k] - cx[k - 1] - cx[k + 1]) / 16 - rawX[k]
        const dz = z[k] + (2 * cz[k] - cz[k - 1] - cz[k + 1]) / 16 - rawZ[k]
        const d2 = dx * dx + dz * dz
        const scale = d2 > 4 ? 2 / Math.sqrt(d2) : 1
        x[k] = rawX[k] + dx * scale
        z[k] = rawZ[k] + dz * scale
      }
    }
  }
  const smooth = profiled ? ele : cleanProfile(s, ele, { smoothM })
  const baseAlt = smooth[0]
  const y = new Float64Array(n)
  for (let k = 0; k < n; k++) y[k] = smooth[k] - baseAlt
  return { n, s, x, z, y, baseAlt, total, truncated: routeTotal > maxM + 1, routeTotal }
}

/** Sample index at or before distance d */
export function indexAt(track: Track, d: number): number {
  if (d <= 0) return 0
  if (d >= track.total) return track.n - 2
  // Uniform steps except the last one
  const step = track.s[1] - track.s[0]
  return Math.min(track.n - 2, Math.max(0, Math.floor(d / step)))
}

/** Position and road height at a distance (clamped) */
export function trackAt(track: Track, d: number): { x: number; y: number; z: number } {
  const dd = Math.max(0, Math.min(track.total, d))
  const i = indexAt(track, dd)
  const span = track.s[i + 1] - track.s[i]
  const t = span > 0 ? Math.min(1, Math.max(0, (dd - track.s[i]) / span)) : 0
  return { x: lerp(track.x[i], track.x[i + 1], t), y: lerp(track.y[i], track.y[i + 1], t), z: lerp(track.z[i], track.z[i + 1], t) }
}

/** Unit direction of travel (x, z) at a distance, averaged over ±half metres */
export function tangentAt(track: Track, d: number, half = 6): [number, number] {
  const a = trackAt(track, d - half)
  const b = trackAt(track, d + half)
  let tx = b.x - a.x
  let tz = b.z - a.z
  let len = Math.hypot(tx, tz)
  if (len < 1e-6) {
    const i = indexAt(track, d)
    tx = track.x[i + 1] - track.x[i]
    tz = track.z[i + 1] - track.z[i]
    len = Math.hypot(tx, tz) || 1
  }
  return [tx / len, tz / len]
}

/** Road grade (rise over run, 0.08 = 8%) at a distance, over GRADE_WINDOW_M centred */
export function gradeAt(track: Track, d: number, window = GRADE_WINDOW_M): number {
  const a = Math.max(0, d - window / 2)
  const b = Math.min(track.total, d + window / 2)
  if (b - a < 1) return 0
  if (track.gradeY) return (sampleYAt(track, track.gradeY, b) - sampleYAt(track, track.gradeY, a)) / (b - a)
  return (trackAt(track, b).y - trackAt(track, a).y) / (b - a)
}

function sampleYAt(track: Track, ys: Float64Array, d: number): number {
  const dd = Math.max(0, Math.min(track.total, d))
  const i = indexAt(track, dd)
  const span = track.s[i + 1] - track.s[i]
  const t = span > 0 ? Math.min(1, Math.max(0, (dd - track.s[i]) / span)) : 0
  return lerp(ys[i], ys[i + 1], t)
}

/** Local visual road pitch (radians) over a short wheelbase-scale span using the drawn road heights `track.y` */
export function visualPitchAt(track: Track, d: number, span = 6): number {
  const a = Math.max(0, d - span / 2)
  const b = Math.min(track.total, d + span / 2)
  if (b - a < 0.5) return 0
  return Math.atan((trackAt(track, b).y - trackAt(track, a).y) / (b - a))
}

/**
 * Bike origin world Y so neither the front wheel (+0.585 m), bottom bracket (0 m), nor rear wheel (-0.41 m)
 * ever dips below the drawn road surface `track.y` on concave dips, while staying exact on flat/steady slopes
 */
export function riderSurfaceY(track: Track, d: number, pitch: number, lift = RIDER_SURFACE_LIFT_M): number {
  const cosP = Math.cos(pitch)
  const sinP = Math.sin(pitch)
  const yMid = trackAt(track, d).y
  const sf = d + BIKE_FRONT_WHEEL_M * cosP
  const sr = d - BIKE_REAR_WHEEL_M * cosP
  const yFront = sf <= track.total ? trackAt(track, sf).y - BIKE_FRONT_WHEEL_M * sinP : yMid
  const yRear = sr >= 0 ? trackAt(track, sr).y + BIKE_REAR_WHEEL_M * sinP : yMid
  return Math.max(yMid, yFront, yRear) + lift
}

/**
 * A track from a polyline already in local metres with a height per point (side roads):
 * resampled every `step` m, corners softened over ±cornerM, DEM spikes off (a running median over
 * ±despikeM, when set), heights smoothed along the road with the same triangular average as ours
 * (smoothAlong) over ±smoothM. Heights are local y
 */
export function trackFromLocal(
  pts: ReadonlyArray<readonly [number, number]>,
  heightAt: (x: number, z: number) => number,
  { step = TRACK_STEP_M, smoothM = TRACK_SMOOTH_M, cornerM = 6, despikeM = 0 }: { step?: number; smoothM?: number; cornerM?: number; despikeM?: number } = {},
): Track | null {
  if (pts.length < 2) return null
  const pd: number[] = [0]
  for (let i = 1; i < pts.length; i++) pd.push(pd[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  const total = pd[pd.length - 1]
  if (!(total > 0.5)) return null
  const n = Math.max(2, Math.ceil(total / step) + 1)
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  let j = 0
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (n - 1)
    while (j < pd.length - 2 && pd[j + 1] < d) j++
    const span = pd[j + 1] - pd[j]
    const t = span > 0 ? Math.min(1, Math.max(0, (d - pd[j]) / span)) : 0
    s[k] = d
    x[k] = lerp(pts[j][0], pts[j + 1][0], t)
    z[k] = lerp(pts[j][1], pts[j + 1][1], t)
  }
  const w = Math.max(0, Math.round(cornerM / (total / (n - 1))))
  if (w > 0) {
    const ox = Float64Array.from(x)
    const oz = Float64Array.from(z)
    for (let k = 1; k < n - 1; k++) {
      const r = Math.min(w, k, n - 1 - k)
      let sx = 0
      let sz = 0
      for (let q = -r; q <= r; q++) {
        sx += ox[k + q]
        sz += oz[k + q]
      }
      x[k] = sx / (2 * r + 1)
      z[k] = sz / (2 * r + 1)
    }
  }
  let raw: number[] = []
  for (let k = 0; k < n; k++) raw.push(heightAt(x[k], z[k]))
  // DEM spikes (a building or a tree crown in a surface model, a cliff edge) off first, as ours (cleanProfile)
  if (despikeM > 0) raw = despike(s, raw, despikeM, SPIKE_TOL_M)
  const y = Float64Array.from(smoothAlong(Array.from(s), raw, smoothM))
  return { n, s, x, z, y, baseAlt: 0, total, truncated: false, routeTotal: total }
}

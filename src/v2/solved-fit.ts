// GS1: a baked way's profile carried onto the way as this session samples it.
//
// A bake works in the frame of the route it baked: the projection's origin is that route's start (bake-core.ts), and a metre
// east is (lng - lng0) * kx(lat0). A session with another origin (the plane, a route that starts elsewhere) sees the same way a
// little stretched east-west, and the way's samples (one every STEP_M, one per node, a grid sample within NODE_SNAP_M of a node
// dropped, the bends rounded in metres) change: the count jumps back and forth by a sample or two with the stretch (measured on
// the Oisans blobs: 452 here for 454 in the blob, 122 for 121), so a profile can no longer be copied sample by sample.
//
// The fit: the stretch nearest 1 under which this way (as held here, smoothed) samples into the blob's count stands for the
// bake's frame; each blob sample is put where it falls on its segment, and the blob's profile is read at this session's
// samples by distance along the way. The bake rounded its bends in its own frame, so the fit is good to a few metres along the
// way (a few dm of height on a steep road): fine from a plane, which is the only user (RoadNetwork.misfitLocal). null when no
// stretch in reach gives the count: the caller profiles that way itself.
import { sampleCount, sampleWay, type WaySamples } from './road-profile'
import type { SolvedWay } from './road-network'

/** The farthest stretch tried: kx(lat) moves about 1.6% a degree at 45 degrees north, so a bake up to about a degree away */
export const FIT_MAX_STRETCH = 0.02
/** The search's step, metres along the way */
const FIT_STEP_M = 0.25
/** At most this many tries a way (a long way gets a coarser step) */
const FIT_MAX_TRIES = 400

function cumulative(x: ArrayLike<number>, z: ArrayLike<number>): Float64Array {
  const c = new Float64Array(x.length)
  for (let i = 1; i < x.length; i++) c[i] = c[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1])
  return c
}

function stretched(x: ArrayLike<number>, r: number): Float64Array {
  const xs = new Float64Array(x.length)
  for (let i = 0; i < xs.length; i++) xs[i] = x[i] * r
  return xs
}

/**
 * The east-west stretch nearest `hint` (1 by default) under which the way samples into `count`, searched outward both ways
 * and never past FIT_MAX_STRETCH from 1, or NaN. A blob's ways share one bake frame: the stretch found for one way is the
 * hint for the next, so most searches end in a few tries
 */
export function nearestStretch(x: ArrayLike<number>, z: ArrayLike<number>, length: number, count: number, hint = 1): number {
  const step = Math.max(FIT_STEP_M / Math.max(length, 1), (2 * FIT_MAX_STRETCH) / FIT_MAX_TRIES)
  const cum = new Float64Array(x.length)
  const lo = 1 - FIT_MAX_STRETCH
  const hi = 1 + FIT_MAX_STRETCH
  const h = Number.isFinite(hint) ? Math.min(hi, Math.max(lo, hint)) : 1
  if (h !== 1 && sampleCount(x, z, h, cum) === count) return h
  for (let k = 1; ; k++) {
    const up = h + k * step
    const down = h - k * step
    if (up > hi && down < lo) return NaN
    if (up <= hi && sampleCount(x, z, up, cum) === count) return up
    if (down >= lo && sampleCount(x, z, down, cum) === count) return down
  }
}

/**
 * The blob's profile `sol` (sampled by a bake in another frame) at this session's samples of the way (x, z: the way as the
 * network holds it, smoothed; `samples`: sampleWay of it). null when the counts match already (nothing to fit) or no stretch fits
 */
export function fitSolved(x: ArrayLike<number>, z: ArrayLike<number>, samples: WaySamples, sol: SolvedWay, hint?: { r: number }): SolvedWay | null {
  const m = sol.y.length
  if (m === samples.s.length || m < 2 || sol.raw.length !== m || sol.kind.length !== m || x.length < 2) return null
  const r = nearestStretch(x, z, samples.total, m, hint?.r)
  if (!Number.isFinite(r)) return null
  const xs = stretched(x, r)
  const bake = sampleWay(xs, z)
  if (bake.s.length !== m) return null
  if (hint) hint.r = r
  // Each blob sample's distance along the way here: the same segment, the same share of it
  const cumB = cumulative(xs, z)
  const cumH = cumulative(x, z)
  const d = new Float64Array(m)
  let seg = 0
  const last = x.length - 2
  for (let j = 0; j < m; j++) {
    const s = bake.s[j]
    while (seg < last && cumB[seg + 1] < s) seg++
    const lenB = cumB[seg + 1] - cumB[seg]
    const t = lenB > 1e-9 ? Math.max(0, Math.min(1, (s - cumB[seg]) / lenB)) : 0
    d[j] = cumH[seg] + (cumH[seg + 1] - cumH[seg]) * t
  }
  const n = samples.s.length
  const y = new Float32Array(n)
  const raw = new Float64Array(n)
  const kind = new Uint8Array(n)
  let j = 0
  for (let i = 0; i < n; i++) {
    const s = samples.s[i]
    while (j < m - 2 && d[j + 1] < s) j++
    const span = d[j + 1] - d[j]
    const t = span > 1e-9 ? Math.max(0, Math.min(1, (s - d[j]) / span)) : 0
    y[i] = sol.y[j] + (sol.y[j + 1] - sol.y[j]) * t
    const r0 = sol.raw[j]
    const r1 = sol.raw[j + 1]
    // No DEM held at one end: the other end's, or none
    raw[i] = Number.isNaN(r0) ? r1 : Number.isNaN(r1) ? r0 : r0 + (r1 - r0) * t
    kind[i] = sol.kind[t < 0.5 ? j : j + 1]
  }
  return { raw, y, kind, straight: sol.straight, dive: sol.dive }
}

// World v2 road profiles (job J4): the height of a road along its whole length, pure.
//
// A road is NOT the DEM under it. The DEM is sampled every 10 m along the way (the whole way, not
// clipped to a cell), the samples are cleaned along the way only (a 1D filter: continuity along the
// way wins, a hairpin or a way crossing itself never reads "the pixel under the crossing"), and the
// result keeps a grade a road can have:
//
//   1. samples every STEP_M metres + one extra sample at every OSM node (so junction heights are exact)
//   2. median of 5, then a triangular average of the class length (motorway 300 m ... path 30 m)
//   3. structures: a tagged bridge / tunnel way (br / tu) is a straight line between its end heights;
//      untagged: the DEM >= 8 m under the road for < 200 m = bridge (straight), >= 8 m over = cutting
//      (profile kept, marked 'cutting' for J5's bench), >= 25 m over = tunnel (straight)
//   4. grade cap per class (motorway 8 %, primary 12 %, others 25 %) and grade change <= 4 % per 10 m,
//      done in the grade domain (a clamp of a Lipschitz sequence stays Lipschitz) with the ends and the
//      overall climb kept: the idea of lib/world3d/road-grade.ts clampProfileGrade, copied because that
//      one clamps heights and has no grade-change limit
//
// Junction heights live in node-heights.ts; `easeMany` here eases a profile to them.
// Copies of v1 ideas: road-grade.ts clampProfileGrade / despike (median), structures.ts stretch detection.

export type ProfileClass = 'motorway' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'path'
export type ProfileKind = 'ground' | 'bridge' | 'tunnel' | 'cutting'

/** Metres between two samples along a way */
export const STEP_M = 10
/**
 * Smoothing length (full width, metres) by class: local-linear (smoothLinear), so a steady grade is kept exactly and only the
 * bumps go. J13d: v1's rider profile keeps only waves longer than ~200 m of the fine DEM (fine-profile.ts); v2's 40 to 150 m kept
 * the DEM's 5 m dips on the Alpe's 8 % (a 69 % step at a way join) and Nice's flat Promenade rode 14 m up and 12 m down a km
 */
export const SMOOTH_M: Record<ProfileClass, number> = { motorway: 300, primary: 200, secondary: 200, tertiary: 160, residential: 120, path: 60 }
/** Steepest grade by class (rise over run) */
export const GRADE_CAP: Record<ProfileClass, number> = { motorway: 0.08, primary: 0.12, secondary: 0.25, tertiary: 0.25, residential: 0.25, path: 0.25 }
/** Largest grade change between two steps of STEP_M */
export const GRADE_CHANGE_PER_STEP = 0.04
/** Length over which a profile is eased to a junction height, metres (bigger roads move less) */
export const EASE_M: Record<ProfileClass, number> = { motorway: 40, primary: 40, secondary: 60, tertiary: 60, residential: 60, path: 30 }
/** Weight of a profile in a junction's mean height: the bigger road decides */
export const CLASS_WEIGHT: Record<ProfileClass, number> = { motorway: 16, primary: 8, secondary: 4, tertiary: 2, residential: 1, path: 0.5 }

/** DEM this far under the road for less than BRIDGE_MAX_M = a bridge; this far over = a cutting */
export const STRUCTURE_M = 8
export const TUNNEL_M = 25
export const BRIDGE_MAX_M = 200
/** The road is judged against the median of this many metres each side (a dip narrower than twice this is under it) */
const BRIDGE_REF_M = 200
/** A dip ends where the DEM is back within this of the reference (the abutment) */
const ABUTMENT_M = 2
/**
 * J13d sag: a dip of the DEM at least SAG_MIN_M under the median of its surroundings and narrower than SAG_MAX_M (a gully, a
 * culvert, an underpass, the DSM of a deck over a street) is crossed on the chord between its abutments, not followed down and
 * up. A dip this size is under STRUCTURE_M, so it was no bridge, and the class smoothing (200 m for a primary) left a third of it:
 * Paris 600-800 rode a 1.5 m dip on a flat primary, Tibidabo a 4.5 m one. The dip ends where the DEM is back within SAG_ABUTMENT_M
 */
export const SAG_MIN_M = 2.5
export const SAG_MAX_M = 100
const SAG_ABUTMENT_M = 1
/** Shortest auto tunnel / cutting, metres (shorter runs are smoothing noise at a crest) */
const MIN_TUNNEL_M = 30
/** A tagged tunnel sample is buried only when the line is at least this far under the ground */
const TUNNEL_BURY_M = 1
/** A tagged tunnel the straight line leaves above the ground dives under it: this deep at most, at this grade from each portal (J13) */
const TUNNEL_DIVE_M = 7
const TUNNEL_DIVE_GRADE = 0.07
const MIN_CUTTING_M = 20
/** A node's ease is at least this many metres per sqrt(metre of step) (keeps the cosine's bend under half the grade-change limit) */
const EASE_BEND_K = 50
const MAX_EASE_M = 400
/** J13d: and at least this many metres per metre of step (a 4 m step eases over 160 m: 4 % at the steepest, not the 100 m of 6 %) */
const EASE_PER_M = 40
/** Nodes closer than this to a grid sample replace it */
const NODE_SNAP_M = 2

/** The OpenStreetMap highway=* value -> the profile class (links follow their parent) */
export function profileClass(k: string): ProfileClass {
  switch (k) {
    case 'motorway':
    case 'motorway_link':
    case 'trunk':
    case 'trunk_link':
      return 'motorway'
    case 'primary':
    case 'primary_link':
      return 'primary'
    case 'secondary':
    case 'secondary_link':
      return 'secondary'
    case 'tertiary':
    case 'tertiary_link':
    case 'unclassified':
    case 'road':
      return 'tertiary'
    case 'residential':
    case 'living_street':
    case 'service':
      return 'residential'
    default:
      return 'path'
  }
}

export interface Profile {
  /** Metres along the way */
  s: Float32Array
  /** Road height, metres (same frame as the DEM) */
  y: Float32Array
  kind: ProfileKind[]
  /** Sample index of each OSM node of the way (the node's height is y[nodeAt[i]]) */
  nodeAt: Int32Array
  cls: ProfileClass
  /** Tagged bridge / tunnel way: one straight line between its ends */
  straight: boolean
  /**
   * J13b: a tagged tunnel with no hill over it that dives under the ground from its portals (TUNNEL_DIVE_GRADE): drawn nowhere, it
   * shapes no ground (groundHeight) and the ease keeps the dive (it is not a straight line)
   */
  dive?: boolean
}

/** Stretch of a way known to be a structure from elsewhere (the MVT brunnels): metres along the way */
export interface ProfileStructure {
  s0: number
  s1: number
  kind: 'bridge' | 'tunnel'
}

export interface ProfileWayInput {
  x: ArrayLike<number>
  z: ArrayLike<number>
  br?: 1
  tu?: 1
}

export interface WaySamples {
  /** Metres along the way of each sample */
  s: Float64Array
  /** Local position of each sample */
  x: Float64Array
  z: Float64Array
  nodeAt: Int32Array
  total: number
}

/** Cumulative length at each vertex of a polyline */
export function cumulative(x: ArrayLike<number>, z: ArrayLike<number>): Float64Array {
  const n = x.length
  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1])
  return cum
}

/**
 * Extra samples this far in from each end of a way (J13b pass 3): the level mouth where a way ends on another must be held by
 * samples, a grid sample 10 m in would ramp it from the node
 */
export const END_SAMPLES_M = [2.5, 5, 7.5]

/**
 * The sample positions of a way: every STEP_M metres, END_SAMPLES_M in from each end, plus every node (a grid sample within
 * NODE_SNAP_M of a node is dropped)
 */
export function sampleWay(x: ArrayLike<number>, z: ArrayLike<number>): WaySamples {
  const n = x.length
  const cum = cumulative(x, z)
  const total = n ? cum[n - 1] : 0
  const ss: number[] = []
  const nodeAt = new Int32Array(n)
  const xs: number[] = []
  const zs: number[] = []
  let seg = 0
  const at = (d: number) => {
    while (seg < n - 2 && cum[seg + 1] < d) seg++
    const len = cum[seg + 1] - cum[seg]
    const t = len > 1e-9 ? Math.max(0, Math.min(1, (d - cum[seg]) / len)) : 0
    xs.push(x[seg] + (x[seg + 1] - x[seg]) * t)
    zs.push(z[seg] + (z[seg + 1] - z[seg]) * t)
    ss.push(d)
  }
  // The wanted distances, in order: the grid and the end samples (an end sample closer than NODE_SNAP_M to a grid one is dropped)
  const want: number[] = []
  for (let d = STEP_M; d < total; d += STEP_M) want.push(d)
  for (const e of END_SAMPLES_M) {
    for (const d of [e, total - e]) if (d > NODE_SNAP_M && d < total - NODE_SNAP_M && want.every((w) => Math.abs(w - d) >= NODE_SNAP_M)) want.push(d)
  }
  want.sort((a, b) => a - b)
  let g = 0
  for (let i = 0; i < n; i++) {
    // wanted samples strictly before this node
    while (g < want.length && want[g] < cum[i] - NODE_SNAP_M) {
      if (i > 0) {
        seg = i - 1
        at(want[g])
      }
      g++
    }
    while (g < want.length && want[g] <= cum[i] + NODE_SNAP_M) g++
    nodeAt[i] = ss.length
    ss.push(cum[i])
    xs.push(x[i])
    zs.push(z[i])
  }
  return { s: Float64Array.from(ss), x: Float64Array.from(xs), z: Float64Array.from(zs), nodeAt, total }
}

/**
 * GS1: sampleWay(x * r, z).s.length without building the samples (the stretch search in solved-fit.ts tries hundreds of
 * stretches a way). The same wanted distances and the same walk over the nodes; `cum` is scratch of at least x.length
 */
export function sampleCount(x: ArrayLike<number>, z: ArrayLike<number>, r: number, cum: Float64Array): number {
  const n = x.length
  if (!n) return 0
  cum[0] = 0
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(x[i] * r - x[i - 1] * r, z[i] - z[i - 1])
  const total = cum[n - 1]
  // The end samples kept, as sampleWay keeps them (each against the grid and the end samples kept before it)
  const ends: number[] = []
  const nearGrid = (d: number): boolean => {
    for (let w = STEP_M; w < total; w += STEP_M) {
      if (Math.abs(w - d) < NODE_SNAP_M) return true
      if (w > d + NODE_SNAP_M) break
    }
    return false
  }
  for (const e of END_SAMPLES_M) {
    for (const d of [e, total - e]) if (d > NODE_SNAP_M && d < total - NODE_SNAP_M && !nearGrid(d) && ends.every((w) => Math.abs(w - d) >= NODE_SNAP_M)) ends.push(d)
  }
  ends.sort((a, b) => a - b)
  // Merge the grid and the end samples in order; each wanted distance is kept when it falls short of the first node it does not pass by NODE_SNAP_M
  let count = n
  let i = 0
  let gw = STEP_M
  let ei = 0
  for (;;) {
    const gOk = gw < total
    const eOk = ei < ends.length
    if (!gOk && !eOk) break
    let w: number
    if (gOk && (!eOk || gw <= ends[ei])) {
      w = gw
      gw += STEP_M
    } else w = ends[ei++]
    while (i < n && !(w <= cum[i] + NODE_SNAP_M)) i++
    if (i < n && i > 0 && w < cum[i] - NODE_SNAP_M) count++
  }
  return count
}

/** Running median of 5 (the window narrows symmetrically at the ends) */
export function median5(y: ArrayLike<number>): Float64Array {
  const n = y.length
  const out = new Float64Array(n)
  const w = new Float64Array(5)
  for (let i = 0; i < n; i++) {
    const h = Math.min(2, i, n - 1 - i)
    for (let k = 0; k <= h * 2; k++) {
      const value = y[i - h + k]
      let j = k
      while (j > 0 && w[j - 1] > value) {
        w[j] = w[j - 1]
        j--
      }
      w[j] = value
    }
    out[i] = w[h]
  }
  return out
}

/**
 * Triangular average over `length` metres (half-width length/2, narrowed symmetrically at the ends so they stay put). The
 * kernel is integrated over the piecewise-linear profile exactly (Simpson on each piece), so uneven sample spacing (the end
 * samples) does not bias it: a steady grade stays exactly that grade
 */
export function smoothAlong(s: ArrayLike<number>, y: ArrayLike<number>, length: number): Float64Array {
  const n = y.length
  const out = new Float64Array(n)
  let lo = 0
  for (let i = 0; i < n; i++) {
    const half = Math.min(length / 2, s[i] - s[0], s[n - 1] - s[i])
    if (half < 0.5) {
      out[i] = y[i]
      continue
    }
    const from = s[i] - half
    const to = s[i] + half
    while (lo < n - 1 && s[lo + 1] <= from) lo++
    let sum = 0
    let wsum = 0
    for (let j = lo; j < n - 1 && s[j] < to; j++) {
      const a = Math.max(s[j], from)
      const b = Math.min(s[j + 1], to)
      const L = b - a
      if (L <= 0) continue
      const span = s[j + 1] - s[j] || 1
      const yAt = (x: number) => y[j] + ((y[j + 1] - y[j]) * (x - s[j])) / span
      const k = (x: number) => 1 - Math.abs(x - s[i]) / half
      const m = (a + b) / 2
      const ka = k(a)
      const km = k(m)
      const kb = k(b)
      sum += (L / 6) * (ka * yAt(a) + 4 * km * yAt(m) + kb * yAt(b))
      wsum += (L / 6) * (ka + 4 * km + kb)
    }
    out[i] = wsum > 0 ? sum / wsum : y[i]
  }
  return out
}

/**
 * J13d: local-linear triangular smoothing over `length` metres. Each sample gets the value at s[i] of the line fitted (triangular
 * weights of half-width length/2, each sample weighted by the metres it stands for) to the samples in its window. The window is
 * cut at the way ends but not narrowed, so the ends are smoothed as much as the middle and a steady grade stays exactly that
 * grade up to the end. smoothAlong narrowed to nothing at an end: the DEM noise of the last metres of every way went straight
 * into the node heights and the mouths (Alpe km 9.2: 5 m dips on a 8 % climb at way joins)
 */
export function smoothLinear(s: ArrayLike<number>, y: ArrayLike<number>, length: number): Float64Array {
  const n = y.length
  const out = new Float64Array(n)
  const half = length / 2
  if (n < 3 || half < 0.5) {
    for (let i = 0; i < n; i++) out[i] = y[i]
    return out
  }
  const len = new Float64Array(n)
  for (let i = 0; i < n; i++) len[i] = ((i < n - 1 ? s[i + 1] - s[i] : 0) + (i > 0 ? s[i] - s[i - 1] : 0)) / 2 || 1e-3
  let lo = 0
  for (let i = 0; i < n; i++) {
    while (lo < n - 1 && s[lo] <= s[i] - half) lo++
    let W = 0
    let Sx = 0
    let Sy = 0
    let Sxx = 0
    let Sxy = 0
    for (let j = lo; j < n && s[j] < s[i] + half; j++) {
      const dx = s[j] - s[i]
      const w = (1 - Math.abs(dx) / half) * len[j]
      if (w <= 0) continue
      W += w
      Sx += w * dx
      Sy += w * y[j]
      Sxx += w * dx * dx
      Sxy += w * dx * y[j]
    }
    if (W <= 0) {
      out[i] = y[i]
      continue
    }
    const det = W * Sxx - Sx * Sx
    // a = intercept of y = a + b dx; a window too short for a slope falls back to the weighted mean
    out[i] = Math.abs(det) > 1e-9 * W * W ? (Sxx * Sy - Sx * Sxy) / det : Sy / W
  }
  return out
}

/** Running median over +-half metres (symmetric window narrowed at the ends) */
function medianAlong(s: ArrayLike<number>, y: ArrayLike<number>, half: number): Float64Array {
  const n = y.length
  const out = new Float64Array(n)
  // The station windows only advance. Insert and remove each elevation
  // once instead of sorting a fresh 400 m neighbourhood at every sample.
  const sorted = new Float64Array(n)
  let count = 0
  let lo = 0
  let hi = 0
  function lowerBound(value: number) {
    let a = 0, b = count
    while (a < b) {
      const mid = (a + b) >>> 1
      if (sorted[mid] < value) a = mid + 1
      else b = mid
    }
    return a
  }
  for (let i = 0; i < n; i++) {
    const h = Math.min(half, s[i] - s[0], s[n - 1] - s[i])
    while (lo < hi && s[lo] < s[i] - h) {
      const k = lowerBound(y[lo++])
      sorted.copyWithin(k, k + 1, count)
      count--
    }
    while (hi < n && s[hi] <= s[i] + h) {
      const value = y[hi++]
      const k = lowerBound(value)
      sorted.copyWithin(k + 1, k, count)
      sorted[k] = value
      count++
    }
    out[i] = sorted[count >> 1]
  }
  return out
}

/** Fill NaN samples by linear interpolation between the nearest finite ones (nearest value beyond the ends); all-NaN gives 0 */
export function fillGaps(s: ArrayLike<number>, y: ArrayLike<number>): Float64Array {
  const n = y.length
  const out = Float64Array.from(y as ArrayLike<number>)
  let prev = -1
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(out[i])) continue
    if (prev < 0) for (let k = 0; k < i; k++) out[k] = out[i]
    else if (i - prev > 1) {
      for (let k = prev + 1; k < i; k++) {
        const t = (s[k] - s[prev]) / (s[i] - s[prev])
        out[k] = out[prev] + (out[i] - out[prev]) * t
      }
    }
    prev = i
  }
  if (prev < 0) out.fill(0)
  else for (let k = prev + 1; k < n; k++) out[k] = out[prev]
  return out
}

/**
 * Grades of a profile limited to `cap` and to `change` per STEP_M metres, the ends and the overall rise
 * kept. In the grade domain: a forward and a backward envelope averaged (as clampProfileGrade does with
 * heights), then a constant added to every grade so the profile still ends where it ended (a constant
 * does not change any grade change), clipped again; a few passes. If the cap makes the rise impossible
 * the remaining difference is spread linearly so the end is still exact (the cap may then be exceeded)
 */
export function limitGrades(s: ArrayLike<number>, y: ArrayLike<number>, cap: number, change = GRADE_CHANGE_PER_STEP): Float64Array {
  const n = y.length
  if (n < 3) return Float64Array.from(y as ArrayLike<number>)
  const m = n - 1
  const ds = new Float64Array(m)
  const g = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    ds[k] = Math.max(s[k + 1] - s[k], 1e-6)
    g[k] = (y[k + 1] - y[k]) / ds[k]
  }
  // lim[k]: the largest change from grade k-1 to grade k
  const lim = new Float64Array(m)
  for (let k = 1; k < m; k++) lim[k] = (change * (ds[k - 1] + ds[k])) / 2 / STEP_M
  const rise = y[n - 1] - y[0]
  const total = s[n - 1] - s[0]
  const clip = (v: number) => Math.max(-cap, Math.min(cap, v))
  const f = new Float64Array(m)
  const b = new Float64Array(m)
  for (let pass = 0; pass < 4; pass++) {
    for (let k = 0; k < m; k++) g[k] = clip(g[k])
    f[0] = g[0]
    for (let k = 1; k < m; k++) f[k] = Math.min(f[k - 1] + lim[k], Math.max(f[k - 1] - lim[k], g[k]))
    b[m - 1] = g[m - 1]
    for (let k = m - 2; k >= 0; k--) b[k] = Math.min(b[k + 1] + lim[k + 1], Math.max(b[k + 1] - lim[k + 1], g[k]))
    let got = 0
    for (let k = 0; k < m; k++) {
      g[k] = (f[k] + b[k]) / 2
      got += g[k] * ds[k]
    }
    const off = (rise - got) / total
    if (Math.abs(off) < 1e-7) break
    for (let k = 0; k < m; k++) g[k] += off
  }
  for (let k = 0; k < m; k++) g[k] = clip(g[k])
  const out = new Float64Array(n)
  out[0] = y[0]
  for (let k = 0; k < m; k++) out[k + 1] = out[k] + g[k] * ds[k]
  // Exact end: the leftover is spread linearly
  const left = y[n - 1] - out[n - 1]
  if (left !== 0) for (let k = 1; k < n; k++) out[k] += (left * (s[k] - s[0])) / total
  out[n - 1] = y[n - 1]
  return out
}

/** Index ranges [a, b] (inclusive) of runs where `pred` holds */
function runs(n: number, pred: (i: number) => boolean): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let a = -1
  for (let i = 0; i <= n; i++) {
    const on = i < n && pred(i)
    if (on && a < 0) a = i
    else if (!on && a >= 0) {
      out.push([a, i - 1])
      a = -1
    }
  }
  return out
}

/** Straight line between y[a] and y[b] over (a, b) */
function line(s: ArrayLike<number>, y: Float64Array, a: number, b: number): void {
  const run = s[b] - s[a]
  for (let k = a + 1; k < b; k++) y[k] = run > 0 ? y[a] + ((y[b] - y[a]) * (s[k] - s[a])) / run : y[a]
}

/** Re-draw every bridge / tunnel run as a straight line between the heights just outside it */
function restraighten(s: ArrayLike<number>, y: Float64Array, kind: ProfileKind[]): void {
  const n = y.length
  for (const [a, b] of runs(n, (i) => kind[i] === 'bridge' || kind[i] === 'tunnel')) {
    const lo = Math.max(0, a - 1)
    const hi = Math.min(n - 1, b + 1)
    line(s, y, lo, hi)
  }
}

export interface BuildOptions {
  br?: boolean
  tu?: boolean
  /** junction=roundabout: the ring is one level surface (its mean height) */
  rb?: boolean
  structures?: readonly ProfileStructure[]
}

/**
 * The profile of a way from its raw DEM samples (NaN = no DEM there, filled along the way).
 * `samples` comes from sampleWay; `raw` is the DEM at each sample
 */
export function buildProfile(samples: WaySamples, raw: ArrayLike<number>, cls: ProfileClass, opts: BuildOptions = {}): Profile {
  const { s, nodeAt } = samples
  const n = s.length
  const kind: ProfileKind[] = new Array(n).fill('ground')
  const toProfile = (y: Float64Array, straight: boolean): Profile => ({ s: Float32Array.from(s), y: Float32Array.from(y), kind, nodeAt, cls, straight })
  if (n === 0) return toProfile(new Float64Array(0), false)
  const filled = fillGaps(s, raw)
  const y = median5(filled)
  if (n < 3) return toProfile(y, false)

  // Tagged structure: one straight line between the end heights
  if (opts.tu || opts.br) {
    const ground = Float64Array.from(y)
    line(s, y, 0, n - 1)
    kind.fill(opts.tu ? 'tunnel' : 'bridge')
    if (!opts.tu) return toProfile(y, true)
    // A tunnel is buried on its tag. Where the straight line between the portals stands ABOVE the ground (an underpass in a
    // flat town, a dip in the DEM) the road dives under it instead of floating over it (a slab to raise the terrain round)
    // or surfacing (J10b: the portal and the route-under clearing never saw a tunnel, Paris Tunnel de l'Etoile): TUNNEL_DIVE_GRADE
    // down from each portal to TUNNEL_DIVE_M under the ground. The first metres of a dive are less than TUNNEL_BURY_M under it
    // and stay plain road, so a short underpass is nearly level
    // A tunnel with ground over any part of it (a hill) keeps its line there and surfaces at the portals as before
    let dived = false
    let hill = false
    for (let i = 1; i < n - 1; i++) if (y[i] <= ground[i] - TUNNEL_BURY_M) hill = true
    // A tunnel with a hill over it is a tunnel from portal to portal (Montaigu 2026-10-16, the Chemin de Vatagna underpass under
    // the D 52e4 with 1-3 m of cover): its shallow samples, less than TUNNEL_BURY_M under the ground, used to surface as plain
    // road, which cut the way into tunnel / ground / tunnel fragments with a portal mid-way across the rider's road and the cover
    // mound in pieces. The cell terrain raises the ground over the thin parts (cell-terrain TUNNEL_RAISE_MAX_M)
    if (hill) return toProfile(y, true)
    const s0 = s[0]
    const s1 = s[n - 1]
    for (let i = 1; i < n - 1; i++) {
      if (y[i] > ground[i] - TUNNEL_BURY_M) {
        const d = hill ? 0 : Math.min(TUNNEL_DIVE_M, TUNNEL_DIVE_GRADE * Math.min(s[i] - s0, s1 - s[i]))
        if (d >= TUNNEL_BURY_M) {
          y[i] = ground[i] - d
          dived = true
        } else {
          y[i] = ground[i]
          kind[i] = 'ground'
        }
      }
    }
    if (!dived && !kind.includes('ground')) return toProfile(y, true)
    // J13b: a tunnel that dives is not drawn at all. Its first metres at the surface were a detached stub (the end sample stays
    // 'tunnel') too short to make a road of two stations, so nothing was drawn there, yet the ground was shaped to it: a 0.8 m bank
    // beside the street at the Tunnel de l'Etoile portal (Paris km 2)
    if (dived) kind.fill('tunnel')
    const limited = limitGrades(s, y, GRADE_CAP[cls])
    // A dive is not a straight line: only a tunnel that kept the line as it is (a hill over it) is drawn straight again
    if (!dived) restraighten(s, limited, kind)
    return dived ? { ...toProfile(limited, false), dive: true } : toProfile(limited, false)
  }

  // Structures known from elsewhere (MVT brunnels): straight between the heights at their ends
  for (const st of opts.structures ?? []) {
    let a = 0
    let b = n - 1
    for (let i = 0; i < n; i++) if (s[i] <= st.s0) a = i
    for (let i = n - 1; i >= 0; i--) if (s[i] >= st.s1) b = i
    if (b - a < 2) continue
    line(s, y, a, b)
    for (let k = a + 1; k < b; k++) kind[k] = st.kind
  }

  // Auto bridge: a dip of the DEM under the road, narrower than BRIDGE_MAX_M
  const ref = medianAlong(s, y, BRIDGE_REF_M)
  const under = (i: number) => ref[i] - y[i]
  for (const [ra, rb] of runs(n, (i) => kind[i] === 'ground' && under(i) >= STRUCTURE_M)) {
    let a = ra
    let b = rb
    while (a > 0 && kind[a - 1] === 'ground' && under(a - 1) >= ABUTMENT_M) a--
    while (b < n - 1 && kind[b + 1] === 'ground' && under(b + 1) >= ABUTMENT_M) b++
    const lo = Math.max(0, a - 1)
    const hi = Math.min(n - 1, b + 1)
    if (s[hi] - s[lo] >= BRIDGE_MAX_M) continue
    line(s, y, lo, hi)
    for (let k = lo + 1; k < hi; k++) kind[k] = 'bridge'
  }

  // Sag: a narrow dip under the surroundings keeps the chord between its abutments (the samples stay 'ground': no bridge is drawn)
  for (const [ra, rb] of runs(n, (i) => kind[i] === 'ground' && under(i) >= SAG_MIN_M)) {
    let a = ra
    let b = rb
    while (a > 0 && kind[a - 1] === 'ground' && under(a - 1) >= SAG_ABUTMENT_M) a--
    while (b < n - 1 && kind[b + 1] === 'ground' && under(b + 1) >= SAG_ABUTMENT_M) b++
    const lo = Math.max(0, a - 1)
    const hi = Math.min(n - 1, b + 1)
    if (s[hi] - s[lo] >= SAG_MAX_M) continue
    line(s, y, lo, hi)
  }

  // Class smoothing (J13d: local-linear, the way's ends smoothed like its middle)
  const p = smoothLinear(s, y, SMOOTH_M[cls])

  // Over the road: cutting (>= 8 m), tunnel (>= 25 m)
  const over = (i: number) => y[i] - p[i]
  for (const [a, b] of runs(n, (i) => kind[i] === 'ground' && over(i) >= STRUCTURE_M)) {
    if (s[b] - s[a] < MIN_CUTTING_M) continue
    for (let k = a; k <= b; k++) kind[k] = 'cutting'
  }
  for (const [a, b] of runs(n, (i) => kind[i] === 'cutting' && over(i) >= TUNNEL_M)) {
    if (s[b] - s[a] < MIN_TUNNEL_M) continue
    const lo = Math.max(0, a - 1)
    const hi = Math.min(n - 1, b + 1)
    line(s, p, lo, hi)
    for (let k = lo + 1; k < hi; k++) kind[k] = 'tunnel'
  }

  // Grade cap and grade change, ends and climb kept; structures stay straight
  const limited = limitGrades(s, p, GRADE_CAP[cls])
  restraighten(s, limited, kind)
  if (opts.rb && !kind.some((k) => k !== 'ground')) {
    // A roundabout ring is level: one height all round (its arms meet it flush; the node solve and the ease tilt it a little)
    let sum = 0
    for (let i = 0; i < n; i++) sum += limited[i]
    limited.fill(sum / n)
  }
  return toProfile(limited, false)
}

/** The profile of a way: DEM samples (`demAt` may return NaN where it has no data) filtered into a road */
export function profileWay(way: ProfileWayInput, demAt: (x: number, z: number) => number, cls: ProfileClass, structures?: readonly ProfileStructure[]): Profile {
  const samples = sampleWay(way.x, way.z)
  const raw = new Float64Array(samples.s.length)
  for (let i = 0; i < raw.length; i++) raw[i] = demAt(samples.x[i], samples.z[i])
  return buildProfile(samples, raw, cls, { br: way.br === 1, tu: way.tu === 1, structures })
}

/** Height at `t` metres along the way (clamped to the ends) */
export function profileAt(p: Profile, t: number): number {
  const n = p.s.length
  if (n === 0) return 0
  if (t <= p.s[0]) return p.y[0]
  if (t >= p.s[n - 1]) return p.y[n - 1]
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (p.s[mid] <= t) lo = mid
    else hi = mid
  }
  const span = p.s[hi] - p.s[lo]
  const u = span > 0 ? (t - p.s[lo]) / span : 0
  return p.y[lo] + (p.y[hi] - p.y[lo]) * u
}

export interface NodeTarget {
  /** Index into the way's node list (profile.nodeAt) */
  node: number
  /** Height the way must have there */
  y: number
  /** A minor way at a junction: level at `y` for this many metres each side of the node (the mouth), then blended back over MOUTH_BLEND_M */
  flat?: number
  /** On a tagged structure: a heavier way meets the deck mid-span (the road's own bridge starts there, beside a longer path deck),
   *  so the deck is drawn straight from support to support through this node rather than over it */
  support?: boolean
}

/** The side road's blend back to its own profile after the level mouth (J13b: junctions perfect) */
export const MOUTH_BLEND_M = 15
/** Level reach of a minor way's mouth: past the trim of a wide road (half width + 0.4) with a margin */
export const MOUTH_FLAT_M = 28
/** Two mouths on one short way keep at least this much flat each (the mouth cut is shorter) */
export const MOUTH_MIN_FLAT_M = 12
/** A plain node this close to a mouth's level lies in its flat without cutting it (the junction probe's step tolerance is 0.05) */
export const MOUTH_SAME_LEVEL_M = 0.02

/**
 * The profile eased to junction heights: each target node gets its height exactly, the offset dies away
 * over EASE_M[cls] metres (cosine, so it is smooth), two targets closer than that blend into each other.
 * The result is then limited again between the targets (grade cap, grade change) so the ease respects the
 * same clamps as the profile. Pure: always starts from the profile it is given. A tagged structure way is
 * the straight line between its (eased) ends
 */
export function easeMany(p: Profile, targets: readonly NodeTarget[]): Profile {
  const n = p.s.length
  const pts = targets
    .map((t) => ({ idx: p.nodeAt[t.node], y: t.y, flat: t.flat, support: t.support }))
    .filter((t) => t.idx !== undefined)
    .sort((a, b) => a.idx - b.idx)
  const dedup: Array<{ idx: number; y: number; flat?: number; support?: boolean }> = []
  for (const t of pts) {
    const last = dedup[dedup.length - 1]
    if (last && last.idx === t.idx) continue
    dedup.push(t)
  }
  if (!dedup.length || n === 0) return p
  const y0 = Float64Array.from(p.y)
  if (p.straight) {
    const y = Float64Array.from(y0)
    if (dedup[0].idx === 0) y[0] = dedup[0].y
    const lastT = dedup[dedup.length - 1]
    if (lastT.idx === n - 1) y[n - 1] = lastT.y
    let from = 0
    for (const t of dedup) {
      if (!t.support || t.idx <= 0 || t.idx >= n - 1) continue
      y[t.idx] = t.y
      line(p.s, y, from, t.idx)
      from = t.idx
    }
    line(p.s, y, from, n - 1)
    return { ...p, y: Float32Array.from(y) }
  }
  // Each node eases over its class length, longer when the step is big enough that the cosine would bend
  // the road more than half the grade-change limit (a 4 m step needs ~100 m, not 60)
  const base = EASE_M[p.cls]
  const nodes = dedup.map((t) => {
    const d = t.y - y0[t.idx]
    return { idx: t.idx, y: t.y, d, flat: t.flat, sn: p.s[t.idx], e: Math.min(MAX_EASE_M, Math.max(base, EASE_BEND_K * Math.sqrt(Math.abs(d)), EASE_PER_M * Math.abs(d))) }
  })
  // Offset knots: the targets, zero knots e before / after them, and none between two nodes closer than their eases
  const knots: Array<{ s: number; d: number }> = []
  nodes.forEach((nd, i) => {
    const prev = i > 0 ? nodes[i - 1] : null
    if (!prev || nd.sn - prev.sn >= prev.e + nd.e) {
      if (prev) knots.push({ s: prev.sn + prev.e, d: 0 })
      knots.push({ s: nd.sn - nd.e, d: 0 })
    }
    knots.push({ s: nd.sn, d: nd.d })
  })
  const last = nodes[nodes.length - 1]
  knots.push({ s: last.sn + last.e, d: 0 })
  // Interpolation visits the profile in station order.
  let knot = 0
  const offsetAt = (sv: number): number => {
    if (sv <= knots[0].s || sv >= knots[knots.length - 1].s) return 0
    while (knot < knots.length - 2 && knots[knot + 1].s < sv) knot++
    const a = knots[knot]
    const b = knots[knot + 1]
    const u = (sv - a.s) / Math.max(b.s - a.s, 1e-9)
    const w = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, u)))
    return a.d + (b.d - a.d) * w
  }
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) y[i] = y0[i] + offsetAt(p.s[i])
  for (const nd of nodes) y[nd.idx] = nd.y
  // The limiter (grade cap, grade change) over the whole way with its ends kept, then the nodes put back
  // with a small cosine bump of their leftover; twice. The nodes end exactly on their targets (C0)
  const cap = GRADE_CAP[p.cls]
  for (let round = 0; round < 2; round++) {
    const lim = limitGrades(p.s, y, cap)
    for (let i = 0; i < n; i++) y[i] = lim[i]
    for (const nd of nodes) {
      const r = nd.y - y[nd.idx]
      if (Math.abs(r) < 1e-4) continue
      let start = nd.idx
      while (start && nd.sn - p.s[start - 1] < nd.e) start--
      for (let i = start; i < n && p.s[i] - nd.sn < nd.e; i++) {
        const u = Math.abs(p.s[i] - nd.sn) / nd.e
        if (u < 1) y[i] += r * (0.5 + 0.5 * Math.cos(Math.PI * u))
      }
    }
  }
  // Minor ways meet the bigger road's surface level: flat over the mouth, then a cosine back to the way's own height. Two mouths
  // closer than their reaches share the way: each keeps its flat to the cut (mouth cuts are shorter than the reach) and the way
  // blends from one level to the other between them, never a step
  const mouths = nodes.filter((nd) => nd.flat)
  if (mouths.length) {
    // J13b: a target without a mouth inside a mouth's reach (a cycleway's next node 4 m from the one where it meets a secondary,
    // Tibidabo km 1) joins as a mouth of no length: the flat stops short of it and blends to its height. Before, the flat ran over it
    // and the node was put back at its own height after, a 1.3 m spike in 4 m. A node at the mouth's own level does not cut its flat
    // (Paris km 0.7: a footway's node 4 m before a primary, both at 45.32, cut the residential's flat short of the mouth cut)
    const inReach = (nd: (typeof nodes)[number]) =>
      !nd.flat && mouths.some((md) => Math.abs(nd.sn - md.sn) < (md.flat as number) + MOUTH_BLEND_M && Math.abs(nd.y - md.y) > MOUTH_SAME_LEVEL_M)
    const m = nodes
      .filter((nd) => nd.flat || inReach(nd))
      .sort((q, r) => q.sn - r.sn)
      .map((nd) => ({ sn: nd.sn, y: nd.y, lo: nd.flat ?? 0, hi: nd.flat ?? 0, mouth: !!nd.flat }))
    const shared: boolean[] = []
    for (let k = 0; k + 1 < m.length; k++) {
      const a = m[k]
      const b = m[k + 1]
      const len = b.sn - a.sn
      shared.push(false)
      if (!a.mouth && !b.mouth) continue
      if (a.hi + b.lo + 2 * MOUTH_BLEND_M <= len) continue
      const blend = len >= 2 * MOUTH_MIN_FLAT_M + MOUTH_BLEND_M ? MOUTH_BLEND_M : Math.max(len * 0.3, len - 2 * MOUTH_MIN_FLAT_M)
      const reach = Math.max(0, (len - blend) / 2)
      a.hi = Math.min(a.hi, reach)
      b.lo = Math.min(b.lo, reach)
      shared[k] = true
    }
    // JM: a mouth's flat holds only the samples inside its reach, and the mesh reads the height at the cut BETWEEN samples. On a
    // short way shared by two mouths the reach is a few metres (Montaigu 32,-2116: 19 m, reach 6.65, the cut at 6.6): the sample
    // past the reach sat at its own height, so the cut point was interpolated off the mouth's level (0.09 m). The flat takes the first
    // sample past its reach too, when that still leaves the neighbour its own flat and a blend between
    for (let k = 0; k + 1 < m.length; k++) {
      if (!shared[k]) continue
      const a = m[k]
      const b = m[k + 1]
      let ia = -1
      let ib = -1
      for (let i = 0; i < n; i++) {
        if (ia < 0 && p.s[i] > a.sn + a.hi + 1e-6) ia = i
        if (p.s[i] < b.sn - b.lo - 1e-6) ib = i
      }
      if (ia < 0 || ib <= ia) continue
      if (a.mouth) a.hi = p.s[ia] - a.sn
      if (b.mouth) b.lo = b.sn - p.s[ib]
    }
    for (let i = 0; i < n; i++) {
      const sv = p.s[i]
      let done = false
      for (const mk of m) {
        if (sv >= mk.sn - mk.lo && sv <= mk.sn + mk.hi) {
          y[i] = mk.y
          done = true
          break
        }
      }
      if (done) continue
      let wsum = 0
      let wy = 0
      for (let k = 0; k < m.length; k++) {
        const mk = m[k]
        if (shared[k] && sv > mk.sn + mk.hi && sv < m[k + 1].sn - m[k + 1].lo) {
          const nx = m[k + 1]
          const u = (sv - (mk.sn + mk.hi)) / Math.max(1e-6, nx.sn - nx.lo - (mk.sn + mk.hi))
          const w = 0.5 - 0.5 * Math.cos(Math.PI * u)
          wsum = 1
          wy = mk.y + (nx.y - mk.y) * w
          break
        }
        // A mouth's blend stops at a shared neighbour (past it is that neighbour's flat or its own ease); a no-length mouth blends only
        // toward a partner it shares
        if (!mk.mouth || (shared[k] && sv >= m[k + 1].sn) || (k > 0 && shared[k - 1] && sv <= m[k - 1].sn)) continue
        const dd = sv < mk.sn ? mk.sn - mk.lo - sv : sv - (mk.sn + mk.hi)
        if (dd > 0 && dd < MOUTH_BLEND_M) {
          const w = 0.5 + 0.5 * Math.cos((Math.PI * dd) / MOUTH_BLEND_M)
          wsum += w
          wy += w * mk.y
        }
      }
      if (wsum > 0) y[i] = wsum >= 1 ? wy / wsum : y[i] * (1 - wsum) + wy
    }
  }
  // J13b: a dived tunnel keeps its dive (restraightening it put the Tunnel de l'Etoile 5 m over the ground between its portals)
  if (!p.dive) restraighten(p.s, y, p.kind)
  for (const nd of nodes) y[nd.idx] = nd.y
  return { ...p, y: Float32Array.from(y) }
}

/** The profile eased to one node (see easeMany) */
export function ease(p: Profile, node: number, targetY: number): Profile {
  return easeMany(p, [{ node, y: targetY }])
}

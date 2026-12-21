// The ridden road's profile from the fine terrain (founder, 2026-10-12: "climb figures must be
// real data"). The route came with the planner's heights (a 30-90 m DEM, smoothed over ±75 m and
// held to a ±300 m trend): 2.5-4.4 m off the fine ground (p95) and up to 10-14 m on the test
// routes, so the road ran in a trench or on a bank beside a real ground the side roads and
// houses stand on. Where the fine tiles (IGN, swissALTI3D, MDT05, Tinitaly...) cover the road,
// its heights become the fine ground along its centre line, cleaned only of what no paved road
// does: a stretch steeper than FINE_ARTEFACT_GRADE where the ground leaves its chord (a bridge
// the terrain model removed, a tunnel's hill) is graded straight, the pixels' noise is averaged
// over ±FINE_NOISE_M (a 25 m grade still reads the road), and no 4 m step passes MAX_GRADE (the
// world's cap). Chunk by chunk: a sample once set never changes (a chunk built on it keeps its
// road), and a new stretch eases in from a set neighbour over FINE_BLEND_M. Pure.

import { limitProfileCurvature, smoothLinearProfile } from './road-grade'
import { MAX_GRADE, type Track } from './route-track'

/** The ground's own noise is averaged over ± this along the road, metres */
export const FINE_NOISE_M = 12
/** On the planner's profile the fine ground corrects waves longer than this (triangular half-width, m) */
export const FINE_LONG_M = 100
/** ...after a running median over ± this (m): the DEM's jitter across a steep hillside */
export const FINE_MEDIAN_M = 50
/** A stretch of the fine ground steeper than this over 8 m is no paved road: a structure the terrain model left out */
export const FINE_ARTEFACT_GRADE = 0.32
/** The chords a structure is found against: half-spans (samples of 4 m) and how far the ground must leave them (m) */
const CHORDS: ReadonlyArray<readonly [number, number]> = [[10, 3], [30, 6]] as const
/** A new stretch of fine profile eases in from a sample already set over this, metres */
export const FINE_BLEND_M = 200
/** Context read either side of a stretch for the cleaning, samples */
const CONTEXT = 60
/** At most this share of a stretch may lack fine heights (filled in straight); else it keeps the planner's */
const MAX_GAP_SHARE = 0.1
const MAX_GAP_M = 60

/**
 * A road profile from fine ground heights sampled along it (`s` metres, evenly spaced; null
 * where no fine tile is held): null when too much is missing
 */
export function fineProfile(s: ArrayLike<number>, e: ReadonlyArray<number | null>, base?: ArrayLike<number>, longM = FINE_LONG_M): number[] | null {
  const n = e.length
  if (n < 3) return null
  const step = (s[n - 1] - s[0]) / (n - 1)
  // Holes: straight across short ones; too many or too long, no profile
  let missing = 0
  const y: number[] = new Array(n)
  let last = -1
  for (let k = 0; k < n; k++) {
    const v = e[k]
    if (v === null || !Number.isFinite(v)) {
      missing++
      continue
    }
    if (last >= 0 && k - last > 1) {
      if ((k - last) * step > MAX_GAP_M) return null
      for (let q = last + 1; q < k; q++) y[q] = y[last] + ((v - y[last]) * (q - last)) / (k - last)
    } else if (last < 0 && k > 0) {
      if (k * step > MAX_GAP_M) return null
      for (let q = 0; q < k; q++) y[q] = v
    }
    y[k] = v
    last = k
  }
  if (last < 0 || missing > n * MAX_GAP_SHARE) return null
  if ((n - 1 - last) * step > MAX_GAP_M) return null
  for (let q = last + 1; q < n; q++) y[q] = y[last]
  // Structures the terrain model left out: where the ground leaves its chord and is steeper
  // than a paved road anywhere in between, the stretch is graded straight (its ends: where the
  // ground comes back within a metre of the chord)
  const k8 = Math.max(1, Math.round(8 / step))
  const steepAt = (k: number) => k + k8 < n && Math.abs(y[k + k8] - y[k]) / (k8 * step) > FINE_ARTEFACT_GRADE
  for (const [m, tol] of CHORDS) {
    const dev = (k: number) => (k - m < 0 || k + m >= n ? 0 : y[k] - (y[k - m] + y[k + m]) / 2)
    for (let k = m; k < n - m; k++) {
      if (Math.abs(dev(k)) <= tol) continue
      let a = k
      let b = k
      while (a > m && Math.abs(dev(a - 1)) > 1) a--
      while (b < n - m - 1 && Math.abs(dev(b + 1)) > 1) b++
      // The structure: from the first to the last stretch steeper than a paved road between the
      // chord's ends, graded straight between them (the approaches keep their own grade)
      const lo = Math.max(0, a - m)
      const hi = Math.min(n - 1, b + m)
      let first = -1
      let lastSteep = -1
      for (let q = lo; q + k8 <= hi; q++) {
        if (!steepAt(q)) continue
        if (first < 0) first = q
        lastSteep = q
      }
      if (first >= 0) {
        const r = Math.min(n - 1, lastSteep + k8)
        for (let q = first + 1; q < r; q++) y[q] = y[first] + ((y[r] - y[first]) * (q - first)) / (r - first)
      }
      k = b + 1
    }
  }
  // On the planner's profile: the fine ground's long waves only (its jitter across a steep
  // hillside, where a 3-5 m pixel and a few metres of map offset swing it ±3 m, goes); alone: noise off
  let out: number[]
  if (base) {
    const half = Math.max(1, Math.round(FINE_MEDIAN_M / step))
    const diff = y.map((v, k) => v - base[k])
    const med = diff.map((_v, k) => {
      const w = diff.slice(Math.max(0, k - half), Math.min(n, k + half + 1)).sort((p, q) => p - q)
      return w[Math.floor(w.length / 2)]
    })
    const corr = smoothLinearProfile(s, med, longM)
    out = corr.map((c, k) => base[k] + c)
  } else out = smoothLinearProfile(s, y, FINE_NOISE_M)
  // No 4 m step past the world's cap and no steep-then-flat DEM ledges while hugging real steep hillsides
  return limitProfileCurvature(s, out, { cap: MAX_GRADE, maxChangePer10m: 0.035 })
}

/** Which samples of a track are set for good (one per track's height array: a splice starts a new one) */
const flagsOf = new WeakMap<Track, { y: Float64Array; set: Uint8Array }>()

export function profileFlags(track: Track): Uint8Array {
  let f = flagsOf.get(track)
  if (!f || f.y !== track.y) {
    f = { y: track.y, set: new Uint8Array(track.n) }
    flagsOf.set(track, f)
  }
  return f.set
}

/** A spliced track (route-splice.ts): the samples before `keepS` are the live road's, set for good */
export function keepProfileBefore(track: Track, keepS: number): void {
  const set = new Uint8Array(track.n)
  for (let i = 0; i < track.n && track.s[i] < keepS; i++) set[i] = 1
  flagsOf.set(track, { y: track.y, set })
}

/**
 * Sets the samples `want(i)` picks (a chunk's region) that are not set yet to the fine profile
 * (`fineY(i)`: the fine ground at sample i in the track's frame, null where none), easing in
 * from set neighbours; `frozen(i)`: samples that must keep their height (a bridge or a tunnel
 * graded already). Returns how many samples changed
 */
export function reprofileTrack(track: Track, want: (i: number) => boolean, fineY: (i: number) => number | null, frozen: (i: number) => boolean = () => false, longM = FINE_LONG_M): number {
  const set = profileFlags(track)
  let changed = 0
  for (let i = 0; i < track.n; i++) {
    if (set[i] || frozen(i) || !want(i)) continue
    let j = i
    while (j + 1 < track.n && !set[j + 1] && !frozen(j + 1) && want(j + 1)) j++
    // Context either side for the cleaning, never across a set sample (its height is no
    // longer the planner's: the correction would step there); the ease-in joins them
    let lo = i
    while (lo > 0 && i - lo < CONTEXT && !set[lo - 1] && !frozen(lo - 1)) lo--
    let hi = j
    while (hi < track.n - 1 && hi - j < CONTEXT && !set[hi + 1] && !frozen(hi + 1)) hi++
    const e: Array<number | null> = []
    for (let q = lo; q <= hi; q++) e.push(fineY(q))
    const prof = fineProfile(track.s.subarray(lo, hi + 1), e, track.y.subarray(lo, hi + 1), longM)
    if (prof) {
      // Ease in from a set neighbour (a chunk built on it) at either end
      // The gap to a set neighbour, carried straight past the run's end (the profile's own grade there)
      const ext = (q: number, dir: -1 | 1) => {
        const a = q - lo
        const g = (prof[Math.min(prof.length - 1, Math.max(0, a + 1))] - prof[Math.min(prof.length - 1, Math.max(0, a - 1))]) / 2
        return prof[a] + g * dir
      }
      const d0 = i > 0 && (set[i - 1] || frozen(i - 1)) ? track.y[i - 1] - ext(i, -1) : 0
      const d1 = j < track.n - 1 && (set[j + 1] || frozen(j + 1)) ? track.y[j + 1] - ext(j, 1) : 0
      for (let q = i; q <= j; q++) {
        const a = i > 0 ? 1 - smooth01((track.s[q] - track.s[i - 1]) / FINE_BLEND_M) : 0
        const b = j < track.n - 1 ? 1 - smooth01((track.s[j + 1] - track.s[q]) / FINE_BLEND_M) : 0
        const y = prof[q - lo] + d0 * a + d1 * b
        if (Math.abs(y - track.y[q]) > 1e-9) changed++
        track.y[q] = y
      }
    }
    for (let q = i; q <= j; q++) set[q] = 1
    i = j
  }
  return changed
}

function smooth01(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** Total ascent (m) and the steepest grade over `window` metres of a profile, for the before/after report */
export function climbFigures(s: ArrayLike<number>, y: ArrayLike<number>, window = 25): { ascent: number; maxGrade: number } {
  let ascent = 0
  for (let k = 1; k < y.length; k++) if (y[k] > y[k - 1]) ascent += y[k] - y[k - 1]
  let maxGrade = 0
  let b = 0
  for (let a = 0; a < y.length; a++) {
    while (b < y.length - 1 && s[b] - s[a] < window) b++
    if (s[b] - s[a] >= window * 0.99) maxGrade = Math.max(maxGrade, Math.abs(y[b] - y[a]) / (s[b] - s[a]))
  }
  return { ascent, maxGrade }
}

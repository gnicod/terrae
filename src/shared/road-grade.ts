// Road gradients as drawn: the grade of a profile measured over a window (30 m: what a rider
// feels as "the road"), and a clean profile for any road in the world (side roads, painted or
// on decks, free-ride roads), the same way our own route's profile is made (route-track.ts
// cleanProfile): DEM spikes out, a triangular average along the road, then no window steeper
// than a public road's cap, while the overall climb (and a col's top) stays where the DEM has it.
// Pure.

/** A public road is not steeper than this over 30 m (the steepest paved climbs reach ~30% over a few metres only) */
export const ROAD_GRADE_CAP = 0.25
/** Largest grade change per 10 m along a ridden road profile (prevents steep-wall-then-flat-shelf DEM staircases) */
export const ROAD_GRADE_CHANGE_PER_10M = 0.028
/** The window a grade is read over, metres */
export const ROAD_GRADE_WINDOW_M = 30

/**
 * Grade (rise over run, unsigned) of each window of `window` metres starting at each sample:
 * from sample i to the first sample j with s[j] - s[i] >= window, its rise interpolated to
 * exactly `window` metres. Roads shorter than the window give one grade over their length
 * (none under 12 m)
 */
export function windowGrades(s: ArrayLike<number>, y: ArrayLike<number>, window = ROAD_GRADE_WINDOW_M): Array<{ s: number; g: number }> {
  const n = s.length
  const out: Array<{ s: number; g: number }> = []
  if (n < 2) return out
  const total = s[n - 1] - s[0]
  if (total < window) {
    if (total >= 12) out.push({ s: s[0], g: Math.abs(y[n - 1] - y[0]) / total })
    return out
  }
  let j = 0
  for (let i = 0; i < n; i++) {
    const target = s[i] + window
    if (target > s[n - 1] + 1e-9) break
    if (j < i) j = i
    while (j < n - 1 && s[j] < target) j++
    const span = s[j] - s[j - 1]
    const t = span > 0 ? (target - s[j - 1]) / span : 1
    const yEnd = y[j - 1] + (y[j] - y[j - 1]) * t
    out.push({ s: s[i], g: Math.abs(yEnd - y[i]) / window })
  }
  return out
}

export interface GradeStats {
  /** Windows measured */
  windows: number
  max: number
  p95: number
  p99: number
  /** Where the max is (metres along the road) */
  maxAt: number
  /** Stretches (merged windows) steeper than the cap: start, end, worst grade */
  over: Array<{ s0: number; s1: number; g: number }>
}

/** Grade statistics of one profile over `window` m, stretches over `cap` merged */
export function gradeStats(s: ArrayLike<number>, y: ArrayLike<number>, { window = ROAD_GRADE_WINDOW_M, cap = ROAD_GRADE_CAP }: { window?: number; cap?: number } = {}): GradeStats {
  const w = windowGrades(s, y, window)
  const gs = w.map((v) => v.g).sort((a, b) => a - b)
  const q = (p: number) => (gs.length ? gs[Math.min(gs.length - 1, Math.floor(p * gs.length))] : 0)
  let max = 0
  let maxAt = 0
  const over: GradeStats['over'] = []
  for (const v of w) {
    if (v.g > max) {
      max = v.g
      maxAt = v.s
    }
    if (v.g <= cap) continue
    const last = over[over.length - 1]
    if (last && v.s <= last.s1) {
      last.s1 = v.s + window
      last.g = Math.max(last.g, v.g)
    } else over.push({ s0: v.s, s1: v.s + window, g: v.g })
  }
  return { windows: w.length, max, p95: q(0.95), p99: q(0.99), maxAt, over }
}

/**
 * Keep a profile under `cap` over every `window`: where a window is steeper, its heights are
 * pulled toward the straight grade over a wider stretch. Done with two grade clamps (forward and
 * backward, averaged, as route-track.ts does per step) on a coarse lattice of `window`, which
 * bounds every window's grade, then the change spread back over the fine samples linearly.
 * Fixed samples (`pin`: index -> height, e.g. a junction with our road) keep their height: the
 * clamp works outward from them. The overall rise between two far points is kept wherever it is
 * possible under the cap (a col's summit stays at the DEM's height unless reaching it needs more
 * than the cap)
 */
export function clampProfileGrade(s: ArrayLike<number>, y: number[], { cap = ROAD_GRADE_CAP, pin }: { cap?: number; pin?: ReadonlyMap<number, number> } = {}): number[] {
  const n = y.length
  if (n < 2) return [...y]
  const out = [...y]
  // Per step cap: between two pins that need more than the cap (a short lane between two roads
  // far apart in height), the straight grade between them, never a step at one end
  const capAt = new Float64Array(n).fill(cap)
  const keys = pin ? [...pin.keys()].filter((k) => k >= 0 && k < n).sort((a, b) => a - b) : []
  for (const k of keys) out[k] = pin!.get(k)!
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]
    const b = keys[i]
    const run = s[b] - s[a]
    if (run <= 0) continue
    const need = Math.abs(out[b] - out[a]) / run
    if (need > cap) for (let k = a + 1; k <= b; k++) capAt[k] = need + 1e-9
  }
  const isPin = new Uint8Array(n)
  for (const k of keys) isPin[k] = 1
  // A few passes: each forward/backward clamp per sample step bounds every step, hence every window
  for (let pass = 0; pass < 3; pass++) {
    const f = [...out]
    for (let k = 1; k < n; k++) {
      const lim = capAt[k] * (s[k] - s[k - 1])
      f[k] = Math.min(f[k - 1] + lim, Math.max(f[k - 1] - lim, f[k]))
    }
    const b = [...out]
    for (let k = n - 2; k >= 0; k--) {
      const lim = capAt[k + 1] * (s[k + 1] - s[k])
      b[k] = Math.min(b[k + 1] + lim, Math.max(b[k + 1] - lim, b[k]))
    }
    for (let k = 0; k < n; k++) out[k] = isPin[k] ? out[k] : (f[k] + b[k]) / 2
  }
  // Pins can leave a step steeper than the cap next to them: walk out from each pin with a hard clamp
  for (const p of keys) {
    for (let k = p + 1; k < n && !isPin[k]; k++) {
      const lim = capAt[k] * (s[k] - s[k - 1])
      const c = Math.min(out[k - 1] + lim, Math.max(out[k - 1] - lim, out[k]))
      if (c === out[k]) break
      out[k] = c
    }
    for (let k = p - 1; k >= 0 && !isPin[k]; k--) {
      const lim = capAt[k + 1] * (s[k + 1] - s[k])
      const c = Math.min(out[k + 1] + lim, Math.max(out[k + 1] - lim, out[k]))
      if (c === out[k]) break
      out[k] = c
    }
  }
  return out
}

/**
 * Running median over ±win metres, the window kept symmetric (narrower near the ends, so a road
 * starting on a slope is not flattened to the median of the stretch ahead): points further than
 * tol from it take it (DEM spikes at cliffs, bridges, buildings)
 */
export function despike(s: ArrayLike<number>, y: readonly number[], win: number, tol: number): number[] {
  const n = y.length
  const out = [...y]
  if (n < 3) return out
  for (let k = 0; k < n; k++) {
    const half = Math.min(win, s[k] - s[0], s[n - 1] - s[k])
    if (half <= 0) continue
    let lo = k
    let hi = k
    while (lo > 0 && s[k] - s[lo - 1] <= half) lo--
    while (hi < n - 1 && s[hi + 1] - s[k] <= half) hi++
    const w = y.slice(lo, hi + 1).sort((a, b) => a - b)
    const med = w[Math.floor(w.length / 2)]
    if (Math.abs(y[k] - med) > tol) out[k] = med
  }
  return out
}

/**
 * Full-bandwidth triangular smoothing over ±half metres with odd-symmetric linear boundary
 * continuation (fitted over 2 * half metres at each end). Steady climbs keep their true slope
 * right from s[0] to s[n-1] (eliminating both the 0% end-flattening shelf of un-extrapolated
 * means and the half-window overshoot of narrow end regressions), while smoothing DEM staircases
 */
export function smoothLinearProfile(s: ArrayLike<number>, y: ArrayLike<number>, half: number): number[] {
  const n = y.length
  const out = Array.from(y)
  if (n < 3 || half < 0.5) return out
  const s0 = s[0]
  const sEnd = s[n - 1]
  const total = sEnd - s0
  if (!(total > 0)) return out
  const fitSpan = Math.min(total, Math.max(half * 2.2, 60))
  const fitEnd = (atStart: boolean): number => {
    let W = 0
    let Sx = 0
    let Sy = 0
    let Sxx = 0
    let Sxy = 0
    for (let j = 0; j < n; j++) {
      const dx = atStart ? s[j] - s0 : s[j] - sEnd
      if (Math.abs(dx) > fitSpan) {
        if (atStart) break
        else continue
      }
      const ds = ((j < n - 1 ? s[j + 1] - s[j] : 0) + (j > 0 ? s[j] - s[j - 1] : 0)) / 2 || 1e-3
      const w = (1 - Math.abs(dx) / (fitSpan * 1.05)) * ds
      W += w
      Sx += w * dx
      Sy += w * y[j]
      Sxx += w * dx * dx
      Sxy += w * dx * y[j]
    }
    const det = W * Sxx - Sx * Sx
    return W > 0 && Math.abs(det) > 1e-9 * W * W ? (Sxx * Sy - Sx * Sxy) / det : atStart ? y[0] : y[n - 1]
  }
  const yStartAnchor = fitEnd(true)
  const yEndAnchor = fitEnd(false)
  const len = new Float64Array(n)
  for (let i = 0; i < n; i++) len[i] = ((i < n - 1 ? s[i + 1] - s[i] : 0) + (i > 0 ? s[i] - s[i - 1] : 0)) / 2 || 1e-3
  let lo = 0
  for (let i = 0; i < n; i++) {
    const si = s[i]
    while (lo < n - 1 && s[lo] <= si - half) lo++
    let W = 0
    let Sy = 0
    for (let j = lo; j < n && s[j] < si + half; j++) {
      const w = (1 - Math.abs(s[j] - si) / half) * len[j]
      if (w > 0) {
        W += w
        Sy += w * y[j]
      }
    }
    if (si - s0 < half) {
      const reach = s0 + (half - (si - s0))
      for (let j = 1; j < n && s[j] < reach; j++) {
        const virtS = 2 * s0 - s[j]
        const w = (1 - Math.abs(virtS - si) / half) * len[j]
        if (w > 0) {
          W += w
          Sy += w * (2 * yStartAnchor - y[j])
        }
      }
    }
    if (sEnd - si < half) {
      const reach = sEnd - (half - (sEnd - si))
      for (let j = n - 2; j >= 0 && s[j] > reach; j--) {
        const virtS = 2 * sEnd - s[j]
        const w = (1 - Math.abs(virtS - si) / half) * len[j]
        if (w > 0) {
          W += w
          Sy += w * (2 * yEndAnchor - y[j])
        }
      }
    }
    if (W > 0) out[i] = Sy / W
  }
  return out
}

/**
 * Grade-domain Lipschitz curvature + cap limiter: every step's grade stays within [-cap, cap] and
 * changes by at most `maxChangePer10m` per 10 m, eliminating "super steep wall then flat shelf"
 * kinks while tethering long-wave height drift back to `y` so the road never sinks metres below ground
 */
export function limitProfileCurvature(
  s: ArrayLike<number>,
  y: ArrayLike<number>,
  { cap = ROAD_GRADE_CAP, maxChangePer10m = ROAD_GRADE_CHANGE_PER_10M }: { cap?: number; maxChangePer10m?: number } = {},
): number[] {
  const n = y.length
  if (n < 3) return Array.from(y)
  const m = n - 1
  const ds = new Float64Array(m)
  const g = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    ds[k] = Math.max(s[k + 1] - s[k], 1e-6)
    g[k] = (y[k + 1] - y[k]) / ds[k]
  }
  const lim = new Float64Array(m)
  for (let k = 1; k < m; k++) lim[k] = (maxChangePer10m * (ds[k - 1] + ds[k])) / 20
  const total = Math.max(s[n - 1] - s[0], 1e-6)
  const anchorHalf = Math.min(60, Math.max(20, total * 0.25))
  const clip = (v: number) => Math.max(-cap, Math.min(cap, v))
  const f = new Float64Array(m)
  const b = new Float64Array(m)
  const cur = new Float64Array(n)
  const err = new Float64Array(n)
  for (let pass = 0; pass < 6; pass++) {
    for (let k = 0; k < m; k++) g[k] = clip(g[k])
    f[0] = g[0]
    for (let k = 1; k < m; k++) f[k] = Math.min(f[k - 1] + lim[k], Math.max(f[k - 1] - lim[k], g[k]))
    b[m - 1] = g[m - 1]
    for (let k = m - 2; k >= 0; k--) b[k] = Math.min(b[k + 1] + lim[k + 1], Math.max(b[k + 1] - lim[k + 1], g[k]))
    for (let k = 0; k < m; k++) g[k] = (f[k] + b[k]) / 2
    if (pass < 4) {
      cur[0] = y[0]
      err[0] = 0
      for (let k = 0; k < m; k++) {
        cur[k + 1] = cur[k] + g[k] * ds[k]
        err[k + 1] = y[k + 1] - cur[k + 1]
      }
      const corr = smoothLinearProfile(s, err, anchorHalf)
      for (let k = 0; k < m; k++) g[k] += (0.85 * (corr[k + 1] - corr[k])) / ds[k]
    }
  }
  // Pin start height plus mean offset to the smoothed ground error so short clipped bumps stay centred on the road
  const out = new Array<number>(n)
  out[0] = y[0]
  for (let k = 0; k < m; k++) out[k + 1] = out[k] + g[k] * ds[k]
  return out
}

import { STRIP_HALF_M } from './cell-terrain'
import type { Profile } from './road-profile'

export interface RoadWidths {
  s: ArrayLike<number>
  half: Float32Array
}

/** Two levels of a tight switchback can be closer than the nominal road
 * width. Reserve room for both shoulders and a bank, easing back to full
 * width over the approach. Heights and centreline samples stay untouched. */
export function switchbackWidths(x: ArrayLike<number>, z: ArrayLike<number>, p: Profile, junction?: (i: number) => boolean): RoadWidths | undefined {
  const { s, y, kind, cls } = p
  const n = s.length
  if (p.straight || p.dive || n < 6 || s[n - 1] < 36 || !['primary', 'secondary', 'tertiary'].includes(cls)) return
  const full = STRIP_HALF_M[cls]
  const reach = 2 * full + 3
  const buckets = new Map<number, number[]>()
  const key = (i: number, j: number) => i * 1048576 + j
  let half: Float32Array | undefined
  for (let i = 0; i < n; i++) {
    if (kind[i] !== 'ground') continue
    const a = Math.floor(x[i] / reach), b = Math.floor(z[i] / reach)
    for (let u = a - 1; u <= a + 1; u++) for (let v = b - 1; v <= b + 1; v++) {
      const earlier = buckets.get(key(u, v))
      if (!earlier) continue
      for (const j of earlier) {
        if (s[i] - s[j] < 32 || Math.abs(y[i] - y[j]) < 1.5) continue
        const dx = x[i] - x[j], dz = z[i] - z[j]
        if (dx * dx + dz * dz >= reach * reach) continue
        const ia = Math.max(0, i - 1), ib = Math.min(n - 1, i + 1)
        const ja = Math.max(0, j - 1), jb = j + 1
        const ix = x[ib] - x[ia], iz = z[ib] - z[ia]
        const jx = x[jb] - x[ja], jz = z[jb] - z[ja]
        if (ix * jx + iz * jz >= -0.5 * Math.hypot(ix, iz) * Math.hypot(jx, jz)) continue
        half ??= new Float32Array(n).fill(full)
        const limit = Math.max(2.4, (Math.hypot(dx, dz) - 3) * .5)
        half[i] = Math.min(half[i], limit)
        half[j] = Math.min(half[j], limit)
      }
    }
    const k = key(a, b)
    const list = buckets.get(k)
    if (list) list.push(i)
    else buckets.set(k, [i])
  }
  if (!half) return
  // Leave the full section at way ends, bridge abutments and shared nodes.
  const taper = .06
  for (let i = 1; i < n; i++) half[i] = Math.min(half[i], half[i - 1] + taper * (s[i] - s[i - 1]))
  for (let i = n - 2; i >= 0; i--) half[i] = Math.min(half[i], half[i + 1] + taper * (s[i + 1] - s[i]))
  const protect = (i: number) => {
    for (let j = i; j < n && s[j] - s[i] < 45; j++) half![j] = Math.max(half![j], full - taper * Math.max(0, s[j] - s[i] - 12))
    for (let j = i - 1; j >= 0 && s[i] - s[j] < 45; j--) half![j] = Math.max(half![j], full - taper * Math.max(0, s[i] - s[j] - 12))
  }
  protect(0)
  protect(n - 1)
  for (let i = 1; i < n; i++) if (kind[i] !== kind[i - 1]) {
    protect(i - 1)
    protect(i)
  }
  if (junction) for (let i = 1; i + 1 < p.nodeAt.length; i++) if (junction(i)) protect(p.nodeAt[i])
  return { s, half }
}

export function widthAt(widths: RoadWidths, t: number): number {
  const { s, half } = widths
  let lo = 0, hi = s.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (s[mid] <= t) lo = mid
    else hi = mid
  }
  const u = s[hi] > s[lo] ? Math.min(1, Math.max(0, (t - s[lo]) / (s[hi] - s[lo]))) : 0
  return half[lo] + (half[hi] - half[lo]) * u
}

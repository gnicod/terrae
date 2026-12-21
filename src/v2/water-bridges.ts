// World v2 bridges over water (job J8), pure: a road whose profile runs over water is a bridge there.
//
// The samples of a profile that fall in water (a lake, the sea, a river's width) form spans. Over a span the
// road is a bridge (kind 'bridge', kept if OSM tagged it br) held clear of the surface: the deck is the straight
// line between the two bank samples, lifted to DECK_CLEAR_M above the water where that line dips below it, with
// the lift tapered in over TAPER_SAMPLES at each end so no step shows at the abutment. The water is never cut:
// the surface stays a flat sheet under the deck. A river span longer than RIVER_SPAN_MAX_M is a road running
// along the bank, not across: left alone. Pure function of the profile and the water, so cells agree.
import type { Profile } from './road-profile'

/** Deck clearance over the water, metres */
export const DECK_CLEAR_M = 1.0
/** A river span longer than this is a road beside the river, not over it */
export const RIVER_SPAN_MAX_M = 160
const TAPER_SAMPLES = 3

export type WaterProbe = (x: number, z: number) => { level: number; still: boolean } | null

const smooth = (t: number) => {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** The profile with its spans over water made bridges (the same object when no span is found) */
export function bridgeOverWater(x: ArrayLike<number>, z: ArrayLike<number>, p: Profile, probe: WaterProbe): Profile {
  const n = p.y.length
  if (n < 2) return p
  const level = new Float32Array(n).fill(NaN)
  const still = new Uint8Array(n)
  let any = false
  for (let i = 0; i < n; i++) {
    if (p.kind[i] === 'tunnel') continue
    const w = probe(x[i], z[i])
    if (w) {
      level[i] = w.level
      still[i] = w.still ? 1 : 0
      any = true
    }
  }
  if (!any) return p
  let y: Float32Array | null = null
  let kind: Profile['kind'] | null = null
  let i = 0
  while (i < n) {
    if (Number.isNaN(level[i])) {
      i++
      continue
    }
    let j = i
    while (j + 1 < n && !Number.isNaN(level[j + 1])) j++
    const isStill = still[i] === 1 || still[j] === 1
    const length = (j - i + 1) * (n > 1 ? (p.s[n - 1] - p.s[0]) / (n - 1) : 10)
    if (isStill || length <= RIVER_SPAN_MAX_M) {
      if (!y) {
        y = Float32Array.from(p.y)
        kind = p.kind.slice()
      }
      const a = Math.max(0, i - 1)
      const b = Math.min(n - 1, j + 1)
      const ya = p.y[a]
      const yb = p.y[b]
      const sa = p.s[a]
      const sb = p.s[b]
      for (let k = i; k <= j; k++) {
        const u = sb > sa ? (p.s[k] - sa) / (sb - sa) : 0
        const line = ya + (yb - ya) * u
        const want = Math.max(line, level[k] + DECK_CLEAR_M)
        const w = smooth(Math.min(k - a, b - k) / TAPER_SAMPLES)
        y[k] = line + (want - line) * w
        if (kind![k] !== 'tunnel') kind![k] = 'bridge'
      }
    }
    i = j + 1
  }
  if (!y) return p
  return { ...p, y, kind: kind!, straight: false }
}

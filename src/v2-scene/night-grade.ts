// World v2 S5b: the night half of the painted grade (painted-light.ts gradeFor). By day gradeFor is untouched (night 0 returns its own
// values); at night the cloud top is the moon's cool tint at a LOW value, the belly a dark grey-blue, the shadow a deeper blue and the key
// the moon's. Everything is derived from the light being applied (its sky stops, its moon-coloured key and shadow stop), so a biome's
// night keeps its hue (biome-air.ts has already pulled those stops) and no hex is added here. The blue hour eases by the night amount.
import * as THREE from 'three'
import type { Light } from '../shared-scene/gouache'
import type { GradeValues } from './painted-light'

/** The cloud top's luma as a share of the sky's mid stop (clouds sit in the sky, never above the sky around the moon) */
export const NIGHT_CLOUD_TOP_K = 0.95
/** The belly's luma as a share of the top's, and its ceiling (linear) */
export const NIGHT_CLOUD_BELLY_K = 0.55
export const NIGHT_CLOUD_BELLY_MAX = 0.25
/** How far the shadow leans to the sky's blue, and how much chroma it may carry */
const SHADOW_BLUE = 0.5
const SHADOW_CHROMA = 2.1
/** The key's tint toward the moon */
const KEY_MOON = 0.45

const luma = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
const peak = (c: THREE.Color): number => Math.max(c.r, c.g, c.b, 1e-4)
/** `c` rescaled to the luma `to` (hue kept, channels may pass 1 only if `to` is that high) */
function atLuma(c: THREE.Color, to: number): THREE.Color {
  const f = to / Math.max(1e-4, luma(c))
  return new THREE.Color(c.r * f, c.g * f, c.b * f)
}
function capChroma(c: THREE.Color, top: number): void {
  const m = peak(c)
  if (m <= top) return
  const s = (top - 1) / (m - 1)
  c.setRGB(1 + (c.r - 1) * s, 1 + (c.g - 1) * s, 1 + (c.b - 1) * s)
}

/** The night values of a light: `day` is the grade gradeFor computed for it (its shadow is the luma-1 tint the biome has pulled) */
export function nightGradeValues(l: Light, day: GradeValues): Pick<GradeValues, 'shadow' | 'key' | 'cloudTop' | 'cloudBelly'> {
  // The moon's tint: the light's own key colour (a night light's sun IS the moon), as a luma-1 tint
  const moonN = atLuma(l.sun, 1)
  const key = new THREE.Color(1, 1, 1).lerp(moonN, KEY_MOON)
  capChroma(key, 1.8)
  // A deeper blue shadow: the day grade's shadow tint pulled toward the sky's hue, chroma allowed to run higher
  const blue = atLuma(l.top, 1)
  const shadow = day.shadow.clone().lerp(blue, SHADOW_BLUE)
  capChroma(shadow, SHADOW_CHROMA)
  // Clouds: the top in the sky's own cool hue, a hair under the sky around it; the belly a darker grey-blue (the shadow hue, greyed)
  const skyL = luma(l.mid)
  const topL = skyL * NIGHT_CLOUD_TOP_K
  const topHue = atLuma(l.mid, 1).lerp(moonN, 0.35)
  const cloudTop = atLuma(topHue, topL)
  const bellyHue = atLuma(blue, 1).lerp(new THREE.Color(1, 1, 1), 0.3)
  const cloudBelly = atLuma(bellyHue, Math.min(NIGHT_CLOUD_BELLY_MAX, topL * NIGHT_CLOUD_BELLY_K))
  return { shadow, key, cloudTop, cloudBelly }
}

/** The day grade eased toward the night values by the night amount `n` (0 returns `day` itself, so by day nothing moves) */
export function withNight(l: Light, day: GradeValues, n: number): GradeValues {
  if (n <= 0) return day
  const t = nightGradeValues(l, day)
  const k = Math.min(1, n)
  return {
    ...day,
    shadow: day.shadow.clone().lerp(t.shadow, k),
    key: day.key.clone().lerp(t.key, k),
    cloudTop: day.cloudTop.clone().lerp(t.cloudTop, k),
    cloudBelly: day.cloudBelly.clone().lerp(t.cloudBelly, k),
  }
}

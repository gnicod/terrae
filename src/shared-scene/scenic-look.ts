import * as THREE from 'three'
import type { Light } from './gouache'
import type { SunLightV2, TimeOfDayV2 } from '../shared/sun'

// The art direction of the ride-biomes concept frames: a cornflower sky that stays blue to the
// horizon through ACES, warm sun, cool blue shadows, crisp mid-ground and aerial haze only on
// the far layers. A modifier over any light: `k` 0..1 (World v2 fades it out at dusk and night).
const C = (hex: string) => new THREE.Color(hex)
const SKY_TOP = C('#4a78cc')
const SKY_MID = C('#759fdf')
const SKY_BOT = C('#a9cdf2')
const FOG = C('#a6c6ea')
const SUN = C('#ffe7bf')
const HEMI_SKY = C('#9fc0f4')
const HEMI_GROUND = C('#8a7a5c')
const SHADOW = C('#636890')
const HIGHLIGHT = C('#ffe2b4')

export function scenicLight(l: Light, k = 1): Light {
  if (k <= 0.001) return l
  const mix = (a: number, b: number) => a + (b - a) * k
  return {
    ...l,
    top: l.top.clone().lerp(SKY_TOP, 0.75 * k),
    mid: l.mid.clone().lerp(SKY_MID, 0.7 * k),
    bot: l.bot.clone().lerp(SKY_BOT, 0.65 * k),
    fog: l.fog.clone().lerp(FOG, 0.6 * k),
    sun: l.sun.clone().lerp(SUN, 0.5 * k),
    sunI: l.sunI * mix(1, 1.015),
    hemiSky: l.hemiSky.clone().lerp(HEMI_SKY, 0.5 * k),
    hemiGround: l.hemiGround.clone().lerp(HEMI_GROUND, 0.4 * k),
    haze: l.haze * mix(1, 0.45),
    grade: {
      ...l.grade,
      shadow: l.grade.shadow.clone().lerp(SHADOW, 0.32 * k),
      highlight: l.grade.highlight.clone().lerp(HIGHLIGHT, 0.4 * k),
      saturation: mix(l.grade.saturation, 1.21),
      contrast: mix(l.grade.contrast, 1.045),
      exposure: l.grade.exposure * mix(1, 0.94),
      godRays: l.grade.godRays * mix(1, 0.3),
      bloom: l.grade.bloom * mix(1, 0.6),
      halo: l.grade.halo * mix(1, 0.6),
      hazeKm: l.grade.hazeKm * mix(1, 1.55),
      hazeAmt: l.grade.hazeAmt * mix(1, 0.8),
    },
  }
}

/** How much of the concept look a light takes: full by day, none once the sun is under ~5 degrees */
export function scenicAmount(l: Pick<Light, 'el'>, night = 0): number {
  const t = Math.max(0, Math.min(1, (l.el - 5) / 20))
  return t * t * (3 - 2 * t) * (1 - night)
}

/** Fog for a scenic course: clear for the first few hundred metres, the ridges painted into the sky beyond */
export const SCENIC_FOG = { near: 450, far: 7000 }

/** Shared by Virtual Worlds and V2. Apply before weather so clouds can still block the sun.
 * Only the midday preset changes elevation. Solar and manual angles stay exact. */
export function scenicDaylight(light: Light, spec: TimeOfDayV2 | SunLightV2, night = 0): Light {
  const base = spec === 'midday' ? {
    ...light,
    el: 36,
    sunI: light.sunI * 1.15,
    hemiGround: light.hemiGround.clone().lerp(C('#a59186'), 0.6),
  } : light
  const result = scenicLight(base, scenicAmount(base, night))
  if (result !== base && (spec === 'golden' || spec === 'dawn' || spec === 'morning')) {
    result.grade.godRays = base.grade.godRays
    result.grade.bloom = base.grade.bloom * 0.95
    result.grade.halo = base.grade.halo
  }
  return result
}

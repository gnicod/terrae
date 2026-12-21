// World v2 S5: the night. A sixth light part for v2 only (v1's gouache.ts PRESETS / LIGHT_PRESETS and sunLight are untouched).
//
// Moonlit blue, never black. Every colour here is DERIVED: from the dusk row (its warm haze and violet shadow), the midday row (the
// clean blue the moonlight has) and the lights' own mixLight, so no hex is added outside the palette and preset files. The biome's air
// (biome-air.ts) pulls this light's sky and haze toward its own hue with luma kept, so a Canary night is not an Alpine night.
//
//   night amount   NIGHT_UNIFORMS.night: 0 by day, 1 at night, the light fade in between. ONE source for the windows, the lamps, the
//                  pools, the town glow, the rider's lamp cone and the stars; sky-rig.ts writes it with the light it eases to.
//   key light      the moon: cool, MOON_EL high, opposite the sun in azimuth; soft shadows
//   ground         the exposure lifts the lit ground to nightGroundFloor() so the road and the meadow read (the HUD stays legible)
//
// ?w3dnight=off (dev build or w3ddev) gives today's behaviour: v2's Auto stops at dusk (the dusk floor), no night button, nothing new built.
import * as THREE from 'three'
import { lightFor, mixLight, type Light, type LightPreset, type LightSpec, type Season } from '../shared-scene/gouache'
import { MOON_EL, nightShare, worldAzimuth, type SunLight, type SunLightV2, type TimeOfDayV2 } from '../shared/sun'
import { v2LightFor } from './painted-light'

export { nightOff } from './night-flag'

/** What the v2 Light picker and the rig hold: v1's spec, plus the night part and an Auto light that may pass into it */
export type V2LightPreset = LightPreset | 'night'
export type V2LightSpec = V2LightPreset | SunLight | SunLightV2

/** The one night amount, 0..1 (see the header). A float uniform shared by every night-aware material */
export const NIGHT_UNIFORMS = {
  night: { value: 0 },
  /** The town glow on the dome's horizon: xyz the horizontal unit direction toward the nearest mass of far city blocks, w its amount 0..1 (create-world-v2.ts writes it) */
  town: { value: new THREE.Vector4(0, 0, 1, 0) },
}

/** What the harness and the tests read (sky.info().night) */
export const NIGHT_STATE: { night: number; part: string } = { night: 0, part: 'day' }

/** The night share of a spec, 0..1: 'night' = 1, an Auto light by its bands, anything else 0 */
export function nightOfSpec(spec: V2LightSpec): number {
  if (spec === 'night') return 1
  if (typeof spec === 'string') return 0
  return nightShare(spec.from as TimeOfDayV2, spec.to as TimeOfDayV2, spec.t)
}

/** S5b: how much of the real moon shows, 0..1 (a picked Night and a spec without the field: the disc is always up, as before) */
export function moonUpOfSpec(spec: V2LightSpec): number {
  if (typeof spec === 'string') return 1
  return (spec as SunLightV2).moonUp ?? 1
}

const mixN = (a: number, b: number, t: number) => a + (b - a) * t

/**
 * The night light of a season. Sky: the midday blue taken down to a deep moonlit blue, the horizon lifted toward the dusk's glow (a
 * town, a late dusk); the hemisphere cool and strong enough to light the ground by itself; the moon a cool low key; the shadows a
 * deeper blue than the dusk's violet. The exposure is set by `nightGroundFloor` so the ground reads on the phone.
 */
export function nightLight(season: Season = 'summer'): Light {
  const day = lightFor('midday', season)
  const dusk = v2LightFor('dusk', season)
  const moon = day.hemiSky.clone()
  const scale = (c: THREE.Color, k: number) => c.clone().multiplyScalar(k)
  const top = scale(day.top, NIGHT_STOPS.top)
  const mid = scale(day.top, NIGHT_STOPS.mid).lerp(dusk.mid.clone().multiplyScalar(0.3 * (NIGHT_STOPS.mid / S5_STOPS.mid)), 0.3)
  const bot = scale(day.top, NIGHT_STOPS.bot).lerp(dusk.bot.clone().multiplyScalar(0.35 * (NIGHT_STOPS.bot / S5_STOPS.bot)), 0.35)
  const fog = scale(day.top, NIGHT_STOPS.fog).lerp(dusk.fog.clone().multiplyScalar(0.3 * (NIGHT_STOPS.fog / S5_STOPS.fog)), 0.25)
  const L: Light = {
    top, mid, bot, fog,
    sun: moon.clone(), sunI: NIGHT_SUN_I, el: MOON_EL, az: dusk.az + 180,
    hemiSky: scale(day.hemiSky, 0.62).lerp(day.top, 0.25), hemiGround: scale(dusk.hemiGround, 0.8).lerp(day.top, 0.3), hemiI: NIGHT_HEMI_I,
    haze: 0.3, rim: moon.clone(), rimAmt: 0.1, glint: moon.clone(),
    grade: {
      shadow: scale(dusk.grade.shadow, 0.9).lerp(day.top, 0.35), highlight: moon.clone(),
      saturation: 1.1, contrast: 1.03, exposure: NIGHT_EXPOSURE, godRays: 0, bloom: 0.7, halo: 0, hazeKm: 8, hazeAmt: 0.34,
    },
    water: {
      shallow: scale(dusk.water.shallow, 0.34), deep: scale(dusk.water.deep, 0.3), glitter: 0.55, fresnel: 0.75, clarity: 0.3, ice: dusk.water.ice,
    },
  }
  return L
}

/**
 * The night's levels (S5b, calibrated on the real render, nice km 3.5, 2026-10-19; the scene lights are about 3x what groundTones models).
 * The exposure stays 0.6 because it scales the emissives too (lamps, windows, the rider's cone): the DARKNESS comes from the lights and the
 * sky stops, so the light that is left reads. Targets: meadow 40-60, road unlit 35-50, zenith 20-45, the cone at least 1.8x the road.
 */
export const NIGHT_EXPOSURE = 0.6
export const NIGHT_HEMI_I = 0.36
export const NIGHT_SUN_I = 0.2
/** The sky stops as shares of the midday top (the dome's colours are unlit: they are what the eye sees) */
export const NIGHT_STOPS = { top: 0.17, mid: 0.2, bot: 0.2, fog: 0.18 }
/** S5's stops: the dusk's warm haze leaned into the new stops by the same share it had in these (the hue of the horizon is S5's, only darker) */
const S5_STOPS = { mid: 0.42, bot: 0.62, fog: 0.5 }

/** The light of a v2 part: the five of v1 (with the S1 tune) and the night */
export function v2PartLight(part: V2LightPreset, season: Season = 'summer'): Light {
  return part === 'night' ? nightLight(season) : v2LightFor(part, season)
}

/** v2LightForSpec that knows the night: a string, or an Auto mix of two parts with the key light the spec puts */
export function v2NightLightForSpec(spec: V2LightSpec, season: Season = 'summer'): Light {
  if (typeof spec === 'string') return v2PartLight(spec, season)
  const L = mixLight(v2PartLight(spec.from as V2LightPreset, season), v2PartLight(spec.to as V2LightPreset, season), spec.t)
  L.el = spec.el
  L.az = worldAzimuth(spec.az)
  // S5b: a moon under the horizon is a dimmer night (exposure x0.85 at most, with the night share)
  const up = moonUpOfSpec(spec)
  if (up < 1) L.grade.exposure *= 1 - 0.15 * (1 - up) * nightOfSpec(spec)
  return L
}

/** True when a spec reaches a light v1 cannot draw (the picker and the scene use it to keep v1 on its five) */
export const needsNight = (spec: V2LightSpec | LightSpec): boolean => nightOfSpec(spec as V2LightSpec) > 0

const luma = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b

/**
 * A weather over the night light, keeping the night's luma: the weather's grey takes the hue and the cloud, not the brightness (the
 * weather presets lerp toward LIGHT greys, which would turn a night sky to day). `weathered` is weatherSky(clone of `night`); the
 * stops keep the night's luma times `lift` (rain darkens less than by day: the clouds hold the town glow; snow brightens the ground)
 */
export function nightWeather(night: Light, weathered: Light, amount: number, sky: string | null): Light {
  if (amount <= 0) return weathered
  const keepLuma = (from: THREE.Color, to: THREE.Color, lift: number) => {
    const f = (luma(from) * lift) / Math.max(1e-4, luma(to))
    const kept = new THREE.Color(Math.min(1, to.r * f), Math.min(1, to.g * f), Math.min(1, to.b * f))
    to.lerp(kept, amount)
  }
  const sky1 = sky === 'snow' ? 1.25 : sky === 'rain' || sky === 'storm' ? 1.05 : 1
  for (const k of ['top', 'mid', 'bot', 'fog'] as const) keepLuma(night[k], weathered[k], sky1)
  // The weather's sun cut (x0.25..0.45) hits the moon too; the ground's light comes from the sky, so give the key a floor
  weathered.sunI = mixN(weathered.sunI, Math.max(weathered.sunI, night.sunI * 0.7), amount)
  weathered.hemiI = mixN(weathered.hemiI, Math.max(weathered.hemiI, night.hemiI * (sky === 'snow' ? 1.15 : 1)), amount)
  weathered.grade.exposure = mixN(weathered.grade.exposure, night.grade.exposure, amount)
  return weathered
}

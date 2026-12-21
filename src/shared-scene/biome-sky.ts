// Skies and haze per biome (real-world plan 1.7, phase B5): a patch over the time-of-day light
// (gouache.ts lightFor) where Europe's tuned zones don't apply. Horizon and fog tints, the
// post stack's haze distance, the sun, the grade's saturation and shadow, the sky top, and the
// cloud cover; above 2,500 m a deeper top and clearer air. Everything rides the existing
// uniforms (sky dome, fog, post combine): no pass, no draw call.

import * as THREE from 'three'
import type { BiomeInfo } from '../shared/biome'
import type { Light } from './gouache'
import type { WeatherMood } from '../shared/world-weather'

const C = (h: string) => new THREE.Color(h)

/**
 * A hot steppe or savanna in a month the climate data calls very wet (wetness 0.7 or more) is
 * under the monsoon: Udaipur in July gets the grey deck, its biome (the ground) unchanged
 */
export function monsoonMonth(info: Pick<BiomeInfo, 'biome' | 'wetness'>, month: number): boolean {
  return (info.biome === 'steppe' || info.biome === 'savanna') && (info.wetness[month] ?? 0) >= 0.7
}

/** Cloud cover by biome, 1 = today's sky (the oceanic reference) */
export function cloudCover(info: Pick<BiomeInfo, 'biome' | 'wetness'>, month: number, season: string): number {
  const wet = (info.wetness[month] ?? 0.5) >= 0.5
  if (monsoonMonth(info, month)) return 1
  switch (info.biome) {
    case 'hot-desert': return 0.12
    case 'cold-desert': return 0.25
    case 'steppe': return 0.7
    case 'savanna': return wet ? 1 : 0.25
    case 'rainforest': return 1
    case 'monsoon': return wet ? 1 : 0.2
    case 'mediterranean': return season === 'summer' ? 0.15 : 0.7
    case 'ice': return 0.5
    default: return 1
  }
}

/** The light under this biome (mutates and returns `L`: lightFor gives fresh colours) */
export function biomeSky(L: Light, info: Pick<BiomeInfo, 'biome' | 'wetness'>, month: number, altM: number): Light {
  const g = L.grade
  const wet = (info.wetness[month] ?? 0.5) >= 0.5
  const tint = (fog: string, k: number, bot = k * 0.8) => {
    L.fog.lerp(C(fog), k)
    L.bot.lerp(C(fog), bot)
  }
  switch (monsoonMonth(info, month) ? 'monsoon' : info.biome) {
    case 'hot-desert':
      // Dusty warm horizon, near cloudless, a strong sun
      // (stronger than the plan's 0.35: at 0.35 the warm horizon barely read on screen)
      tint('#e8d2b0', 0.55)
      L.bot.lerp(C('#f0dcbc'), 0.45)
      L.mid.lerp(C('#e6dccb'), 0.2)
      g.hazeKm *= 0.6
      g.hazeAmt = Math.min(0.5, g.hazeAmt * 1.2)
      L.sunI *= 1.1
      g.saturation -= 0.05
      g.shadow.lerp(C('#9a8a9a'), 0.5)
      break
    case 'cold-desert':
      tint('#dfe4ea', 0.2)
      g.hazeKm *= 1.4
      L.top.lerp(C('#2f62c0'), 0.5)
      break
    case 'steppe':
      // Big sky: clear air, the horizon low in the gradient
      g.hazeKm *= 1.3
      L.mid.lerp(L.top, 0.2)
      break
    case 'savanna':
      if (wet) {
        tint('#d8e4ea', 0.2)
        g.hazeKm *= 0.9
      } else {
        // Dry season smoke: an amber haze and sun
        tint('#e6c9a0', 0.4)
        g.hazeKm *= 0.6
        L.sun.lerp(C('#ffc27a'), 0.1)
      }
      break
    case 'rainforest':
      // Humid white-green horizon, short haze, a softer glow
      tint('#d8e4dc', 0.35)
      g.hazeKm *= 0.5
      L.haze = Math.min(0.6, L.haze * 1.5)
      g.bloom *= 1.2
      break
    case 'monsoon':
      if (wet) {
        // The grey monsoon deck
        tint('#c9d0d4', 0.4)
        L.top.lerp(C('#8a96a4'), 0.4)
        L.mid.lerp(C('#b4bcc4'), 0.4)
        L.sunI *= 0.85
      } else tint('#cbbfa8', 0.4)
      g.hazeKm *= 0.5
      break
    case 'mediterranean':
      L.top.lerp(C('#2f6fd0'), 0.5)
      g.hazeKm *= 1.1
      break
    case 'subtropical':
      tint('#dfe6e4', 0.2)
      g.hazeKm *= 0.75
      break
    case 'continental':
      g.hazeKm *= 1.2
      break
    case 'boreal':
      tint('#e4eaf0', 0.15)
      g.hazeKm *= 1.4
      break
    case 'tundra':
      tint('#e8eef4', 0.2)
      g.hazeKm *= 1.6
      L.top.lerp(C('#7fa8d8'), 0.5)
      break
    case 'ice':
      tint('#eef3fa', 0.3)
      g.hazeKm *= 1.8
      g.exposure -= 0.08
      g.halo *= 1.3
      break
  }
  // Thin air up high: a deeper top, clearer distance
  if (altM > 2500) {
    L.top.multiplyScalar(0.85)
    g.hazeKm *= 1.3
  }
  return L
}

/**
 * The weather over the light (lib/world3d/world-weather.ts weatherMood): an overcast sky flattens
 * the sun and greys the sky, fog and haze close the distance, rain and snow darken and whiten it.
 * Mutates and returns `L`
 */
export function weatherSky(L: Light, mood: Pick<WeatherMood, 'sky' | 'haze'>): Light {
  const g = L.grade
  const grey = (top: string, k: number, fog: string, kf: number) => {
    L.top.lerp(C(top), k)
    L.mid.lerp(C(top), k * 0.8)
    L.bot.lerp(C(fog), kf)
    L.fog.lerp(C(fog), kf)
  }
  switch (mood.sky) {
    case 'partly':
      L.sunI *= 0.92
      break
    case 'overcast':
      grey('#9aa4ae', 0.7, '#c9ced2', 0.55)
      L.sunI *= 0.3
      L.hemiI *= 1.35
      g.saturation -= 0.16
      g.hazeKm *= 0.7
      g.godRays = 0
      g.halo *= 0.3
      break
    case 'fog':
      grey('#b4bcc2', 0.6, '#dfe3e6', 0.8)
      L.sunI *= 0.3
      L.hemiI *= 1.3
      g.hazeKm *= 0.1
      g.hazeAmt = Math.max(g.hazeAmt, 0.85)
      g.saturation -= 0.1
      g.godRays = 0
      break
    case 'rain':
      grey('#8a949e', 0.75, '#b9bfc4', 0.65)
      L.sunI *= 0.25
      L.hemiI *= 1.2
      g.hazeKm *= 0.35
      g.hazeAmt = Math.max(g.hazeAmt, 0.6)
      g.saturation -= 0.18
      g.godRays = 0
      g.halo *= 0.2
      break
    case 'snow':
      grey('#a8b0b8', 0.6, '#e4e8ec', 0.6)
      L.sunI *= 0.45
      L.hemiI *= 1.25
      g.hazeKm *= 0.4
      g.saturation -= 0.12
      g.godRays = 0
      break
    case 'storm':
      grey('#5f6a76', 0.75, '#9ea6ae', 0.55)
      L.sunI *= 0.25
      L.hemiI *= 1.05
      g.hazeKm *= 0.45
      g.saturation -= 0.15
      g.exposure -= 0.05
      g.godRays = 0
      g.halo *= 0.2
      break
  }
  // Hazy air shortens the distance in any sky
  g.hazeKm *= 1 - 0.6 * Math.min(1, Math.max(0, mood.haze))
  return L
}

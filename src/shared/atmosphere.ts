// The air itself (founder list: atmosphere): valley fog on autumn and winter mornings in humid
// country, thinner air up high (the haze stretches), and heat shimmer over hot deserts by day
// (Epic). Pure rules; the post pass draws them (components/world3d/post.ts).

import type { RenderBiome } from './biome'
import type { Season } from './season'

/** The painted time of day a light comes from (an Auto light: the one it starts from) */
export type DayPart = 'dawn' | 'morning' | 'midday' | 'golden' | 'dusk' | 'night'

const DRY: RenderBiome[] = ['hot-desert', 'cold-desert', 'steppe', 'savanna', 'rainforest', 'monsoon']

/**
 * Valley fog strength 0..1: autumn (winter a little less) mornings, strongest at dawn and lifting
 * as the sun climbs (gone by 40°), only where the air is humid (dryness 0 humid .. 1 arid) and
 * never in deserts, steppes or the tropics
 */
export function valleyFogAmount(season: Season, part: DayPart, elDeg: number, dryness: number, biome: RenderBiome | null): number {
  if (season !== 'autumn' && season !== 'winter') return 0
  if (part !== 'dawn' && part !== 'morning') return 0
  if (biome && DRY.includes(biome)) return 0
  const lift = elDeg <= 10 ? 1 : Math.max(0, 1 - (elDeg - 10) / 30)
  const humid = Math.max(0, Math.min(1, 1 - dryness / 0.6))
  return lift * humid * (season === 'winter' ? 0.7 : 1)
}

/**
 * Low cloud on the hills (roadmap L5 mist decks): in oceanic and boreal country under a grey sky
 * the cloud base sits a few hundred metres over the valleys and the tops are in it. Strength 0..1
 * by the weather (none in fair weather), and the base height above the route's lowest road, m
 */
export function mistDeck(biome: RenderBiome | null, sky: string | null, reliefM: number): { amt: number; baseAboveM: number } {
  const none = { amt: 0, baseAboveM: 0 }
  if (biome !== 'oceanic' && biome !== 'boreal' && biome !== 'tundra') return none
  if (reliefM < 250) return none
  const amt = sky === 'fog' ? 1 : sky === 'rain' || sky === 'storm' ? 0.9 : sky === 'overcast' ? 0.75 : sky === 'snow' ? 0.8 : 0
  if (!amt) return none
  // A lower base on the wetter days; never under 250 m over the lowest road, at most 900 m
  return { amt, baseAboveM: Math.max(250, Math.min(900, reliefM * (sky === 'overcast' ? 0.6 : 0.45))) }
}

/** What the world's weather state carries (world-weather.ts WeatherMood, a pick or the review override) */
export interface WeatherState {
  sky: string
  /** The ground is wet (rain now or in the hour; a picked Rain or Storm) */
  wet?: boolean
  precip?: string
}

/**
 * How wet the road is, 0..1: the weather's wet flag (live or picked), else its sky; a storm
 * soaks it. High and up only (the caller passes whether the tier draws it)
 */
export function roadWetness(w: WeatherState | null, highUp: boolean): number {
  if (!highUp || !w) return 0
  const wet = w.wet ?? (w.sky === 'rain' || w.sky === 'storm')
  return wet ? (w.sky === 'storm' ? 1 : 0.85) : 0
}

/**
 * Whether snow is falling: with a weather state (live or picked) when it snows, whatever the
 * season (a picked Snow in July); without one, the winter look's light snowfall as before
 */
export function snowFalling(w: WeatherState | null, season: Season): boolean {
  if (!w) return season === 'winter'
  return w.sky === 'snow' || w.precip === 'snow'
}

/**
 * A standing sea of cloud from a trade-wind inversion: Tenerife, Gran Canaria and La Palma hold
 * one at about 1,500 m on most days of the year (the Teide climb rides out of it). Its strength
 * and top (absolute m) at a place, or null
 */
export function inversionDeck(lng: number, lat: number): { amt: number; topAbsM: number } | null {
  if (lat >= 27.5 && lat <= 29.6 && lng >= -18.3 && lng <= -15.3) return { amt: 0.85, topAbsM: 1500 }
  return null
}

/** Thin air: how far the haze's distance stretches at an altitude (1 below 1,200 m, 1.6 from 2,700 m) */
export function airStretch(altM: number): number {
  return Math.max(1, Math.min(1.6, 1 + (altM - 1200) / 2500))
}

/** Heat shimmer 0..1 over a hot desert with the sun up (none at dawn, dusk or under 25°) */
export function heatShimmer(biome: RenderBiome | null, elDeg: number, season: Season): number {
  if (biome !== 'hot-desert') return 0
  const sun = Math.max(0, Math.min(1, (elDeg - 25) / 20))
  return sun * (season === 'winter' ? 0.5 : 1)
}

/** Island bounds for land-cover rendering, narrower than the trade-wind inversion. */
export function onTenerife(lng: number, lat: number) {
  return lng >= -16.94 && lng <= -16.1 && lat >= 27.98 && lat <= 28.61
}

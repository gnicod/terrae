// World v2 valley fog deck (job P10): v1's rule (world-scene.ts atmoFor) as one pure function, so the sky rig and the tests share it.
// Heights are v2 world heights (true altitude, no base offset): the deck stands 200 m over the route's lowest road, or at the
// Canaries' trade-wind inversion (about 1,500 m) in fair weather.
import { inversionDeck, valleyFogAmount, type DayPart } from '../shared/atmosphere'
import type { RenderBiome } from '../shared/biome'
import type { Season } from '../shared/season'

/** The deck over the lowest road: v1's minY + 40 (haze floor) + 160 */
export const DECK_OVER_LOW_M = 200

export interface DeckInput {
  season: Season
  part: DayPart
  elDeg: number
  dryness: number
  biome: RenderBiome | null
  /** The weather sky, or null for the fair default */
  weatherSky: string | null
  lng: number
  lat: number
  /** The route's lowest road, world y */
  minY: number
}

export interface Deck {
  amt: number
  /** World y of the deck's top */
  top: number
}

export function deckFor(i: DeckInput): Deck {
  // v1: only an absent or "partly" weather lets the valley fog form
  const fog = i.weatherSky && i.weatherSky !== 'partly' ? 0 : valleyFogAmount(i.season, i.part, i.elDeg, i.dryness, i.biome)
  const inv = inversionDeck(i.lng, i.lat)
  const fair = !i.weatherSky || i.weatherSky === 'clear' || i.weatherSky === 'partly'
  const f = fog * 0.92
  const sea = !!inv && fair
  return {
    amt: sea ? Math.max(f, inv.amt) : f,
    top: sea && inv.amt >= f ? inv.topAbsM : i.minY + DECK_OVER_LOW_M,
  }
}

// What colour a lake or river is (the realism roadmap's Y6): a class from what makes water look
// the way it does: rock flour from a glacier upstream (milky grey, then turquoise), limestone
// (karst blue, Verdon emerald), peat (tannin brown), silt in dry or tropical lowlands (turbid
// brown), altitude (clear dark tarns), size (deep blue lakes, green ponds). Pure; computed in the
// worker from the tiles (ice polygons, water bodies) and biomeAt (rockClass, biome, dryness).

import type { RenderBiome } from './biome'
import type { RockClass } from './rock'

export type WaterColour =
  | 'sea'
  | 'glacial-milky'
  | 'glacial-turquoise'
  | 'alpine-clear'
  | 'karst-blue'
  | 'karst-emerald'
  | 'tannin-brown'
  | 'turbid-brown'
  | 'silty-green'
  | 'deep-blue'
  | 'pond-green'
  | 'river-green'
  /** The concept frames' Mediterranean: vivid turquoise over sand, ultramarine past it */
  | 'med-turquoise'

export interface WaterContext {
  kind: 'sea' | 'lake' | 'reservoir' | 'river' | 'stream'
  /** Surface altitude, m */
  altitudeM: number
  /** Distance to the nearest glacier or permanent ice above the water, km; null when none within 30 km */
  glacierKm: number | null
  rockClass: RockClass | null
  biome: RenderBiome
  dryness: number
  /** Lake area, km² (lakes and reservoirs) */
  areaKm2?: number
}

/** The water's colour class (rules in order, the first that applies wins) */
export function waterColour(w: WaterContext): WaterColour {
  if (w.kind === 'sea') return 'sea'
  const flowing = w.kind === 'river' || w.kind === 'stream'
  // Glacier rock flour: milky right below the ice, turquoise once it settles in a lake
  if (w.glacierKm !== null) {
    if (flowing && w.glacierKm <= 5) return 'glacial-milky'
    if (w.glacierKm <= 20) return 'glacial-turquoise'
  }
  // High tarns and streams without ice above: clear, dark blue-green
  if (w.altitudeM >= 1800 && w.biome !== 'hot-desert' && w.biome !== 'cold-desert') return 'alpine-clear'
  // Limestone: calcite gives blue lakes (Annecy) and emerald rivers (Verdon)
  if (w.rockClass === 'carbonate' && w.dryness < 0.7) return flowing ? 'karst-emerald' : 'karst-blue'
  // Peat country: tea-coloured water
  if ((w.biome === 'boreal' || w.biome === 'tundra') && w.altitudeM < 800) return 'tannin-brown'
  // Silt: arid wadis and tropical lowland rivers carry mud
  if (w.dryness >= 0.6 || (flowing && (w.biome === 'rainforest' || w.biome === 'monsoon' || w.biome === 'savanna'))) return 'turbid-brown'
  if (flowing) return w.rockClass === 'unconsolidated' || w.rockClass === 'siliciclastic' ? 'silty-green' : 'river-green'
  return (w.areaKm2 ?? 0) >= 5 || w.kind === 'reservoir' ? 'deep-blue' : 'pond-green'
}

/** Distance (km) from a point to the nearest of some ice points above `altitudeM`, null beyond `maxKm` */
export function nearestGlacierKm(
  x: number,
  z: number,
  altitudeM: number,
  ice: ReadonlyArray<{ x: number; z: number; altitudeM: number }>,
  maxKm = 30,
): number | null {
  let best = Infinity
  for (const p of ice) {
    if (p.altitudeM <= altitudeM) continue
    best = Math.min(best, Math.hypot(p.x - x, p.z - z))
  }
  return best <= maxKm * 1000 ? Math.round(best / 100) / 10 : null
}

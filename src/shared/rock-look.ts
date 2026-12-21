// Rock by region (realism roadmap L1, wave A): the bare rock and scree take the colour of the
// stone that makes the place, from a hand-drawn region table until Yusuf's geology layer (Y5)
// lands: white limestone on Ventoux's bald dome, the Vercors, the Chartreuse and the pale
// Dolomites; grey granite in the Mont Blanc and Écrins massifs and the Pyrenees' axial zone;
// red porphyry in the Estérel and on Corsica's west coast; dark volcanic stone on Teide and the
// Auvergne; ochre at the Izoard's Casse Déserte. Above 2,800 m the rock pales a little
// (weathered, dusted). Where the table says nothing, the regional bedrock from GLiM (Yusuf's
// biomeAt().rockClass, about 50 km cells) picks a class stone: pale limestone, warm sandstone,
// cool schist, granite, dark basalt. Pure data.

import type { RockClass } from './rock'

export interface RockTint {
  /** Bare rock and its scree, hex */
  rock: string
  scree: string
}

type Box = [number, number, number, number]

/** [west, south, east, north] in degrees, its stone; the first match wins (small boxes first) */
const ROCK_REGIONS: Array<{ box: Box; tint: RockTint; name: string }> = [
  { name: 'ventoux', box: [5.18, 44.13, 5.36, 44.21], tint: { rock: '#dcd8cc', scree: '#e6e2d6' } },
  { name: 'izoard', box: [6.7, 44.78, 6.78, 44.84], tint: { rock: '#b8956a', scree: '#c9a97e' } },
  { name: 'esterel', box: [6.7, 43.38, 6.98, 43.56], tint: { rock: '#a5583a', scree: '#b8714f' } },
  { name: 'corsica-west', box: [8.5, 41.9, 8.85, 42.45], tint: { rock: '#b06a4a', scree: '#c08060' } },
  { name: 'teide', box: [-16.85, 28.15, -16.5, 28.35], tint: { rock: '#4e4642', scree: '#6a5e54' } },
  { name: 'auvergne', box: [2.6, 45.3, 3.1, 45.9], tint: { rock: '#5c5654', scree: '#6e6560' } },
  { name: 'mont-blanc', box: [6.7, 45.75, 7.15, 46.02], tint: { rock: '#8d8b88', scree: '#a3a19c' } },
  { name: 'ecrins', box: [6.1, 44.75, 6.55, 45.1], tint: { rock: '#83817e', scree: '#9b9893' } },
  { name: 'pyrenees-axial', box: [-0.6, 42.6, 2.0, 42.95], tint: { rock: '#8a8784', scree: '#a29e98' } },
  { name: 'vercors-chartreuse', box: [5.3, 44.7, 6.0, 45.5], tint: { rock: '#d2cdbf', scree: '#ddd8cb' } },
  { name: 'dolomites', box: [11.3, 46.2, 12.6, 46.85], tint: { rock: '#d8cfc0', scree: '#e2dacd' } },
  { name: 'julian-alps', box: [13.4, 46.2, 14.1, 46.55], tint: { rock: '#cfcac0', scree: '#dad5cb' } },
  { name: 'provence-limestone', box: [4.8, 43.4, 6.6, 44.4], tint: { rock: '#cbc5b5', scree: '#d6d0c0' } },
  { name: 'picos-europa', box: [-5.1, 43.1, -4.6, 43.3], tint: { rock: '#cdc8bd', scree: '#d8d3c8' } },
  { name: 'mallorca-tramuntana', box: [2.3, 39.6, 3.1, 39.95], tint: { rock: '#c9bfae', scree: '#d4cbbb' } },
]

/** GLiM class stone where the table has no region; null keeps the biome's rock (loose deposits, water, ice) */
const CLASS_TINTS: Partial<Record<RockClass, RockTint>> = {
  carbonate: { rock: '#c4bfb2', scree: '#d0cabd' },
  evaporite: { rock: '#d6d0c4', scree: '#e0dbd0' },
  'mixed-sedimentary': { rock: '#a49a8a', scree: '#b5ab9b' },
  siliciclastic: { rock: '#a8927a', scree: '#b9a58e' },
  metamorphic: { rock: '#87888a', scree: '#9d9d9b' },
  'acid-plutonic': { rock: '#9a928e', scree: '#b0a8a2' },
  'intermediate-plutonic': { rock: '#8a8682', scree: '#a09b96' },
  'basic-plutonic': { rock: '#6a6862', scree: '#807c74' },
  'acid-volcanic': { rock: '#9c8678', scree: '#ae9a8c' },
  'intermediate-volcanic': { rock: '#76706a', scree: '#8a837b' },
  'basic-volcanic': { rock: '#55504c', scree: '#6a625a' },
  pyroclastic: { rock: '#6e625a', scree: '#84786c' },
}

const inBox = (b: Box, lng: number, lat: number) => lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3]

function hex(n: number): string {
  return Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')
}

/** Lighten a hex colour toward white by t */
function pale(h: string, t: number): string {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  return '#' + c.map((v) => hex(v + (255 - v) * t)).join('')
}

/**
 * The rock of a place: the region table first, then the GLiM class when given, else null (the
 * biome or today's grey decides)
 */
export function rockTintAt(lng: number, lat: number, altM: number, rockClass?: RockClass | null): RockTint | null {
  const tint = ROCK_REGIONS.find((e) => inBox(e.box, lng, lat))?.tint ?? (rockClass ? CLASS_TINTS[rockClass] : undefined)
  if (!tint) return null
  if (altM <= 2800) return tint
  const t = Math.min(0.12, ((altM - 2800) / 1200) * 0.12)
  return { rock: pale(tint.rock, t), scree: pale(tint.scree, t) }
}

/** The region's name (review and tests) */
export function rockRegionAt(lng: number, lat: number): string | null {
  return ROCK_REGIONS.find((e) => inBox(e.box, lng, lat))?.name ?? null
}

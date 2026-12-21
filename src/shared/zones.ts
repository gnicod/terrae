// Where a point is, for the look of what's built there: a coarse country classifier and the
// regional house-style zones, as rule tables. Borders are hand-simplified polygons (about
// 5-10 km accurate near a border, coasts drawn wide over the sea): good enough to pick a
// house style or a sign design, never used for anything a rider reads as a fact.

import type { KoppenCode, Region, RenderBiome } from './biome'

export type Country = 'FR' | 'ES' | 'PT' | 'IT' | 'CH' | 'AT' | 'DE' | 'BE' | 'NL' | 'LU' | 'other'

type Ring = ReadonlyArray<readonly [number, number]>

/** Even-odd point in polygon, [lng, lat] rings */
export function inPolygon(ring: Ring, lng: number, lat: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

const inBox = (lng: number, lat: number, w: number, s: number, e: number, n: number) => lng >= w && lng <= e && lat >= s && lat <= n

const CH: Ring = [[5.95, 46.13], [6.8, 45.93], [7.04, 45.92], [7.86, 45.92], [8.44, 46.46], [9.04, 45.84], [9.29, 46.5], [10.13, 46.23], [10.47, 46.55], [10.49, 46.94], [9.6, 47.05], [9.53, 47.27], [9.6, 47.53], [8.57, 47.81], [7.59, 47.59], [7.0, 47.5], [6.85, 47.35], [6.75, 47.06], [6.45, 46.9], [6.37, 46.71], [6.15, 46.58], [6.08, 46.45]]
const LU: Ring = [[5.73, 49.55], [6.36, 49.47], [6.52, 49.81], [6.13, 50.13], [5.75, 49.9]]
const BE: Ring = [[2.55, 51.09], [3.37, 51.37], [4.24, 51.37], [5.04, 51.48], [5.85, 51.15], [5.69, 50.76], [6.02, 50.75], [6.4, 50.33], [5.82, 49.55], [5.47, 49.5], [4.85, 49.79], [4.2, 50.27], [3.6, 50.5]]
const NL: Ring = [[3.3, 51.4], [4.24, 51.37], [5.04, 51.48], [5.85, 51.15], [5.69, 50.76], [6.02, 50.75], [6.1, 51.17], [5.95, 51.75], [6.8, 51.9], [7.07, 52.4], [7.2, 53.25], [7.0, 53.7], [4.5, 53.6], [3.0, 51.9]]
const AT: Ring = [[9.53, 47.27], [9.6, 47.53], [10.2, 47.3], [10.45, 47.55], [11.0, 47.4], [12.2, 47.7], [13.0, 47.47], [12.75, 47.68], [13.0, 47.85], [12.9, 48.2], [13.45, 48.56], [13.8, 48.77], [14.7, 48.6], [15.0, 49.0], [16.9, 48.7], [17.16, 48.0], [16.5, 47.0], [16.0, 46.7], [14.5, 46.42], [13.7, 46.52], [12.2, 47.08], [10.47, 46.85], [10.1, 46.85], [9.6, 47.05]]
const IT: Ring = [[7.53, 43.78], [7.66, 44.17], [6.95, 44.43], [6.85, 45.13], [7.13, 45.26], [6.8, 45.83], [7.04, 45.92], [7.86, 45.92], [8.44, 46.46], [9.04, 45.84], [9.29, 46.5], [10.13, 46.23], [10.47, 46.55], [10.47, 46.85], [12.2, 47.08], [13.7, 46.52], [13.72, 45.6], [13.0, 45.6], [12.3, 44.9], [13.6, 43.5], [15.0, 42.0], [16.2, 41.9], [18.6, 40.1], [17.0, 38.9], [16.0, 37.9], [15.6, 38.2], [15.7, 40.0], [14.3, 40.8], [12.0, 41.9], [10.5, 42.9], [9.85, 44.05], [8.7, 44.4]]
const ES: Ring = [[-1.79, 43.38], [-1.38, 43.03], [-0.72, 42.92], [0.0, 42.69], [0.69, 42.86], [1.44, 42.6], [1.73, 42.5], [2.32, 42.42], [3.17, 42.43], [3.5, 41.8], [0.9, 40.8], [0.4, 40.0], [-0.2, 39.4], [0.4, 38.8], [-0.6, 37.5], [-2.1, 36.6], [-5.6, 35.9], [-6.5, 36.7], [-7.4, 37.2], [-7.5, 37.6], [-7.0, 38.0], [-7.3, 38.5], [-7.0, 39.0], [-7.5, 39.6], [-6.9, 40.25], [-6.9, 41.0], [-6.2, 41.6], [-6.6, 41.95], [-8.2, 41.9], [-8.9, 42.1], [-9.4, 43.0], [-8.0, 43.9], [-5.8, 43.7], [-3.8, 43.55]]
const FR: Ring = [[1.6, 51.1], [2.55, 51.09], [3.6, 50.5], [4.2, 50.27], [4.85, 49.79], [5.47, 49.5], [5.73, 49.55], [6.36, 49.47], [7.0, 49.15], [8.23, 48.97], [7.8, 48.5], [7.53, 48.0], [7.58, 47.59], [7.0, 47.5], [6.85, 47.35], [6.75, 47.06], [6.45, 46.9], [6.37, 46.71], [6.15, 46.58], [6.08, 46.45], [5.95, 46.13], [6.8, 45.93], [6.8, 45.83], [7.13, 45.26], [6.85, 45.13], [6.95, 44.43], [7.66, 44.17], [7.53, 43.78], [6.5, 42.9], [3.17, 42.43], [2.32, 42.42], [1.73, 42.5], [1.44, 42.6], [0.69, 42.86], [0.0, 42.69], [-0.72, 42.92], [-1.38, 43.03], [-1.79, 43.38], [-1.9, 46.0], [-2.8, 47.1], [-4.9, 47.6], [-5.2, 48.5], [-3.0, 49.0], [-1.6, 48.8], [-2.0, 49.8], [0.1, 49.7], [1.4, 50.3]]

/** Country of a point (coarse, see the header) */
export function countryOf(lng: number, lat: number): Country {
  if (inPolygon(CH, lng, lat)) return 'CH'
  if (inPolygon(LU, lng, lat)) return 'LU'
  if (inPolygon(BE, lng, lat)) return 'BE'
  if (inPolygon(NL, lng, lat)) return 'NL'
  if (inPolygon(AT, lng, lat)) return 'AT'
  if (inPolygon(IT, lng, lat) || inBox(lng, lat, 12.4, 36.6, 15.7, 38.3) || inBox(lng, lat, 8.1, 38.8, 9.9, 41.25)) return 'IT'
  if (inPolygon(ES, lng, lat) || inBox(lng, lat, 1.1, 38.6, 4.4, 40.1)) return 'ES'
  if (inBox(lng, lat, -9.6, 36.9, -6.1, 42.2)) return 'PT'
  if (inPolygon(FR, lng, lat) || inBox(lng, lat, 8.5, 41.33, 9.6, 43.05)) return 'FR'
  if (inBox(lng, lat, 5.8, 47.2, 15.1, 55.1)) return 'DE'
  return 'other'
}

/** Franche-Comté (Doubs, Jura, Haute-Saône, Territoire de Belfort), along the Swiss border */
const FRANCHE_COMTE: Ring = [[5.38, 47.98], [6.1, 48.02], [6.85, 47.83], [7.15, 47.55], [7.0, 47.5], [6.85, 47.35], [6.75, 47.06], [6.45, 46.9], [6.37, 46.71], [6.15, 46.58], [6.08, 46.45], [5.75, 46.27], [5.45, 46.3], [5.25, 46.6], [5.3, 47.0], [5.48, 47.25], [5.37, 47.6]]

/** The Alpine arc (FR, CH, IT, AT, Bavaria, Slovenia), drawn generously around the ranges */
const ALPS: Ring = [[5.75, 43.9], [6.2, 43.7], [7.4, 43.85], [8.2, 44.2], [7.7, 44.7], [7.5, 45.3], [8.0, 45.7], [8.8, 45.9], [9.5, 45.8], [10.5, 45.7], [11.5, 45.9], [12.5, 46.0], [13.6, 46.2], [14.5, 46.3], [15.8, 46.6], [16.1, 47.5], [15.0, 47.9], [13.0, 47.85], [11.0, 47.7], [9.6, 47.6], [8.5, 47.4], [7.8, 47.1], [7.0, 46.9], [6.4, 46.5], [5.8, 46.0], [5.6, 45.5], [5.2, 44.8], [5.5, 44.3]]

/** Latitude of the French-Spanish border along the Pyrenees at a longitude (piecewise linear) */
const PYRENEES_LINE: Ring = [[-1.79, 43.38], [-1.38, 43.03], [-0.72, 42.92], [0.0, 42.69], [0.69, 42.86], [1.44, 42.6], [1.73, 42.5], [2.32, 42.42], [3.17, 42.43]]
function pyreneesLat(lng: number): number | null {
  if (lng < PYRENEES_LINE[0][0] || lng > PYRENEES_LINE[PYRENEES_LINE.length - 1][0]) return null
  for (let i = 1; i < PYRENEES_LINE.length; i++) {
    const [x0, y0] = PYRENEES_LINE[i - 1]
    const [x1, y1] = PYRENEES_LINE[i]
    if (lng <= x1) return y0 + ((lng - x0) / (x1 - x0)) * (y1 - y0)
  }
  return null
}

/** Europe's tuned zones (houseZone) */
export type EuropeZone =
  | 'alpine-chalet' | 'alpine-valley' | 'provence' | 'pyrenees' | 'basque' | 'spain-med' | 'castile'
  | 'lombardy' | 'brittany' | 'normandy' | 'flanders' | 'alsace-germany' | 'franche-comte' | 'haussmann' | 'generic'

/** The house families of the rest of the world (the real-world plan, 1.6; houseFamily) */
export type WorldFamily =
  | 'british-isles' | 'nordic-wood' | 'russia-log' | 'east-europe' | 'mediterranean-east'
  | 'maghreb' | 'sahara-mud' | 'arabia' | 'africa-rural' | 'africa-farm' | 'cape-dutch'
  | 'outback' | 'aus-suburban' | 'india' | 'east-asia' | 'japan' | 'southeast-asia'
  | 'na-clapboard' | 'na-southwest' | 'latam-colonial' | 'andes-adobe' | 'amazon-wood' | 'central-asia' | 'arctic'

export type HouseZone = EuropeZone | WorldFamily

export const WORLD_FAMILIES: WorldFamily[] = [
  'british-isles', 'nordic-wood', 'russia-log', 'east-europe', 'mediterranean-east',
  'maghreb', 'sahara-mud', 'arabia', 'africa-rural', 'africa-farm', 'cape-dutch',
  'outback', 'aus-suburban', 'india', 'east-asia', 'japan', 'southeast-asia',
  'na-clapboard', 'na-southwest', 'latam-colonial', 'andes-adobe', 'amazon-wood', 'central-asia', 'arctic',
]

export function isWorldFamily(zone: HouseZone): zone is WorldFamily {
  return (WORLD_FAMILIES as string[]).includes(zone)
}

/** Chalets from this altitude up in the Alps; valley towns below are stone or render */
export const CHALET_MIN_ALT_M = 900

/** Where on Earth a point is, as far as houses care (lib/world3d/biome.ts biomeAt) */
export interface HousePlace {
  region: Region
  country: string | null
  biome: RenderBiome
  koppen?: KoppenCode
  dryness?: number
}

/**
 * The house family of a point (the real-world plan, 1.6): Europe keeps its tuned zones
 * (houseZone, unchanged), the British Isles get their own, and the rest of the world its family
 * by region and climate. `place` null (no climate data yet): Europe's zones
 */
export function houseFamily(lng: number, lat: number, altM: number, place: HousePlace | null): HouseZone {
  if (!place) return houseZone(lng, lat, altM)
  const { region, country, biome } = place
  const dry = biome === 'hot-desert' || biome === 'cold-desert' || biome === 'steppe'
  switch (region) {
    case 'europe-west':
      return country === 'GB' || country === 'IE' || country === 'IM' ? 'british-isles' : houseZone(lng, lat, altM)
    case 'europe-nordic':
      return 'nordic-wood'
    case 'russia':
      return 'russia-log'
    case 'europe-east':
      return lng > 24 && country !== 'GR' ? (lat > 50 ? 'russia-log' : 'east-europe') : 'east-europe'
    case 'mediterranean-east':
      return 'mediterranean-east'
    case 'maghreb':
      return 'maghreb'
    case 'sahara':
      return country === 'MA' ? 'maghreb' : 'sahara-mud'
    case 'sahel':
      return 'sahara-mud'
    case 'arabia-persia':
      return 'arabia'
    case 'west-central-africa':
    case 'east-africa':
      return 'africa-rural'
    case 'southern-africa':
      // The Western Cape (winter rain, Cs): Cape Dutch; the bushveld: rural blocks and rondavels;
      // the dry Karoo, highveld and Kalahari: white tin-roof farmsteads
      if (place.koppen?.startsWith('Cs') && lng < 21 && lat < -32) return 'cape-dutch'
      if (biome === 'savanna' || biome === 'subtropical' || (biome === 'steppe' && place.koppen === 'BSh' && (place.dryness ?? 1) < 0.65)) return 'africa-rural'
      return 'africa-farm'
    case 'australia':
      return dry || biome === 'savanna' ? 'outback' : 'aus-suburban'
    case 'new-zealand':
      return 'aus-suburban'
    case 'south-asia':
      return 'india'
    case 'himalaya-tibet':
    case 'central-asia':
      return 'central-asia'
    case 'east-asia':
      return 'east-asia'
    case 'japan':
      return 'japan'
    case 'southeast-asia':
      return 'southeast-asia'
    case 'na-north':
    case 'na-east':
    case 'na-plains':
    case 'na-west':
      return 'na-clapboard'
    case 'na-southwest':
      return 'na-southwest'
    case 'mexico-central-america':
      return dry && lat > 23 ? 'na-southwest' : 'latam-colonial'
    case 'andes':
      return 'andes-adobe'
    case 'amazonia':
      return 'amazon-wood'
    case 'brazil-east':
    case 'pampas-patagonia':
      return 'latam-colonial'
    case 'polar':
      return 'arctic'
  }
}

/** Europe's house-style zone of a point at an altitude (metres) */
/** Paris inside the périphérique (west, south, east, north), the Haussmann city style */
const PARIS = [2.224, 48.815, 2.47, 48.902] as const

export function houseZone(lng: number, lat: number, altM: number): EuropeZone {
  // The broad Alpine arc includes the Valensole plateau. Keep its
  // low farms and villages Mediterranean, below the chalet belt.
  if (altM < CHALET_MIN_ALT_M && inBox(lng, lat, 5.84, 43.72, 6.26, 44.04)) return 'provence'
  if (inPolygon(ALPS, lng, lat)) return altM >= CHALET_MIN_ALT_M ? 'alpine-chalet' : 'alpine-valley'
  const country = countryOf(lng, lat)
  const border = pyreneesLat(lng)
  // The band either side of the border: wider on the French piedmont (Pau, Lourdes), narrow on the
  // Spanish side, narrowest in Catalonia where the plain comes close (Girona, Banyoles). Exclude
  // low-altitude Mediterranean coastal towns east of lng 2.65 (Llançà, Cadaqués, Collioure).
  if ((country === 'FR' || country === 'ES') && !(lng > 2.65 && altM < 350) && border !== null && lat - border < 0.5 && border - lat < (lng > 1.8 ? 0.18 : 0.35)) return lng < -0.9 ? 'basque' : 'pyrenees'
  if (country === 'ES' && inBox(lng, lat, -3.5, 42.75, -1.7, 43.5)) return 'basque'
  if (country === 'FR') {
    // Paris inside the périphérique: Haussmann's limestone blocks under zinc mansards
    if (inBox(lng, lat, PARIS[0], PARIS[1], PARIS[2], PARIS[3])) return 'haussmann'
    if (inPolygon(FRANCHE_COMTE, lng, lat)) return 'franche-comte'
    // The French Jura massif south of the region (Ain: Haut-Bugey, Pays de Gex) from 600 m
    if (inBox(lng, lat, 5.3, 45.85, 6.2, 46.32) && altM >= 600) return 'franche-comte'
    if (lat < 44.5 && lng > 2.65) return 'provence'
    if (inBox(lng, lat, 8.5, 41.33, 9.6, 43.05)) return 'provence'
    if (lng > 6.85 && lat > 47.4) return 'alsace-germany'
    if (lat > 50.2 && lng > 1.8) return 'flanders'
    if (lng < -1.3 && lat > 47.2) return 'brittany'
    if (lat > 48.4 && lng >= -1.9 && lng < 1.8) return 'normandy'
    if (lat < 43.6 && lng < -0.9) return 'basque'
    return 'generic'
  }
  if (country === 'ES') {
    if (lng < -4.0 && lat > 42.3) return 'brittany'
    if (lat < 38.6 || (lng > -1.3 && lat < 40.5) || (lng > 0.6 && lat < 42.45)) return 'spain-med'
    return 'castile'
  }
  if (country === 'PT') return 'spain-med'
  if (country === 'IT') return 'lombardy'
  if (country === 'CH' || country === 'AT') return 'alpine-valley'
  if (country === 'NL' || (country === 'BE' && lat > 50.75)) return 'flanders'
  if (country === 'DE') return 'alsace-germany'
  return 'generic'
}

/** South of this the summer fields can be sunflowers (Provence, Spain, Italy, SW France) */
export function isSouth(zone: HouseZone): boolean {
  return zone === 'provence' || zone === 'spain-med' || zone === 'castile' || zone === 'lombardy' || zone === 'basque' || zone === 'pyrenees'
}

export type RoofShape = 'gable' | 'hip' | 'flat' | 'shed' | 'mansard'

/** One regional house style, as data (hex colours) */
export interface HouseStyle {
  id: HouseZone
  walls: string[]
  /** Upper floors in timber (chalets) or half-timber beams on the walls, with their colours */
  timber: { kind: 'none' | 'upper-floors' | 'half-timber'; colours: string[]; share: number }
  roof: { shapes: Array<{ shape: RoofShape; weight: number }>; pitch: number; overhang: number; colours: string[] }
  shutters: { colours: string[]; share: number }
  plinth: { kind: 'stone' | 'low' | 'none'; colour: string }
  balconies: boolean
  /** Share of houses with a veranda (a porch roof on posts along the front), colour of its posts */
  veranda?: { share: number; post: string }
  /** Share of flat-roofed houses with a water tank on the roof */
  waterTank?: number
  /** Share of small houses (under 40 m²) that are round huts under a thatch cone */
  roundHut?: { share: number; thatch: string }
  /** Cape Dutch: curved white end gables */
  curvedGables?: boolean
  /** Share of low houses raised on wooden stilts (Southeast Asia, the Amazon) */
  stilts?: number
  /** Share of flat-roofed houses with a tapered corner tower and crenels (the Maghreb's kasbahs) */
  kasbah?: number
}

const W = (walls: string[], roof: HouseStyle['roof'], more: Partial<HouseStyle> = {}): Omit<HouseStyle, 'id'> => ({
  walls,
  timber: { kind: 'none', colours: [], share: 0 },
  roof,
  shutters: { colours: [], share: 0 },
  plinth: { kind: 'low', colour: '#a8a196' },
  balconies: false,
  ...more,
})
const flat = (colours: string[]): HouseStyle['roof'] => ({ shapes: [{ shape: 'flat', weight: 1 }], pitch: 0.3, overhang: 0.1, colours })

/** The world's house families (the real-world plan, 1.6), with the same renderer as Europe's zones */
const WORLD_STYLES: Record<WorldFamily, Omit<HouseStyle, 'id'>> = {
  'british-isles': W(['#9c968c', '#efece4', '#9a4a35', '#a8a297'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.9, overhang: 0.25, colours: ['#4a4f5c', '#434856'] }, { shutters: { colours: [], share: 0 } }),
  'nordic-wood': W(['#8e2b20', '#8e2b20', '#8e2b20', '#8e2b20', '#8e2b20', '#c9973a', '#c9973a', '#efece4', '#efece4', '#8a8f92'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.75, overhang: 0.4, colours: ['#2f3236', '#3a3d42'] }, { shutters: { colours: ['#f4f1ea'], share: 0.7 }, plinth: { kind: 'low', colour: '#6f6a64' } }),
  'russia-log': W(['#7a5a3e', '#6e6255', '#7e6046'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.7, overhang: 0.45, colours: ['#4f7a52', '#8a8f92', '#8e3b2e'] }, { shutters: { colours: ['#4f7fb0', '#5d8f6a'], share: 0.8 } }),
  'east-europe': W(['#e8d8b0', '#d9c7c0', '#c9d3b8', '#e6e0d4'], { shapes: [{ shape: 'gable', weight: 0.8 }, { shape: 'hip', weight: 0.2 }], pitch: 0.95, overhang: 0.4, colours: ['#a24a32', '#8a8f92', '#9a4a35'] }),
  'mediterranean-east': W(['#f7f5ef', '#f7f5ef', '#d8c8a8'], { shapes: [{ shape: 'flat', weight: 0.5 }, { shape: 'hip', weight: 0.5 }], pitch: 0.3, overhang: 0.25, colours: ['#c0663f', '#b65c3a'] }, { shutters: { colours: ['#2f5d9c', '#3f6b4a'], share: 0.5 } }),
  maghreb: W(['#c98a62', '#d9a57a', '#cf9670'], flat(['#b8805a', '#c48d66']), { plinth: { kind: 'none', colour: '#b07a54' }, shutters: { colours: ['#2f6f5a', '#2f5d9c'], share: 0.25 }, kasbah: 0.12 }),
  'sahara-mud': W(['#b98a5e', '#a87a52', '#b48458'], flat(['#a87a52', '#9e7250']), { plinth: { kind: 'none', colour: '#9e7250' }, roundHut: { share: 0.3, thatch: '#b39a62' } }),
  arabia: W(['#e2d2b2', '#f2efe6', '#e8dcc4'], flat(['#d8c8a8', '#cfc2a6']), { waterTank: 0.6, plinth: { kind: 'none', colour: '#cdbf9f' } }),
  'africa-rural': W(['#a0623e', '#6f9ac0', '#8fb08a', '#d9a0a0', '#f2efe6', '#a0623e'], { shapes: [{ shape: 'gable', weight: 0.5 }, { shape: 'shed', weight: 0.5 }], pitch: 0.25, overhang: 0.3, colours: ['#9aa0a6', '#a2603a', '#8f959b'] }, { roundHut: { share: 0.4, thatch: '#b39a62' }, plinth: { kind: 'none', colour: '#8a5a3a' } }),
  'africa-farm': W(['#f2efe6', '#efece4', '#f4f1ea'], { shapes: [{ shape: 'hip', weight: 1 }], pitch: 0.3, overhang: 0.5, colours: ['#9aa0a6', '#8f959b', '#a8adb0'] }, { veranda: { share: 0.6, post: '#f2efe6' } }),
  'cape-dutch': W(['#f6f4ee', '#f2efe7'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.95, overhang: 0.25, colours: ['#8a7a5a', '#7e6e50'] }, { shutters: { colours: ['#3f5f3f', '#2f4a3a'], share: 0.8 }, curvedGables: true }),
  outback: W(['#e8e2d2', '#e8e2d2', '#ddd6c4', '#a5583a'], { shapes: [{ shape: 'hip', weight: 1 }], pitch: 0.3, overhang: 0.45, colours: ['#a8adb0', '#5f6f5a', '#8e3b2e', '#a8adb0'] }, { veranda: { share: 0.8, post: '#e8e2d2' }, waterTank: 0 }),
  'aus-suburban': W(['#b0623f', '#e6e0d4', '#b9735a', '#e6e0d4'], { shapes: [{ shape: 'hip', weight: 1 }], pitch: 0.4, overhang: 0.45, colours: ['#b9653f', '#4a4f5c', '#a95a39'] }),
  india: W(['#e3a6a0', '#6fb8b0', '#e8c86a', '#f2efe6', '#d8a868', '#6f9ad0'], flat(['#c8c0b0', '#bdb5a5']), { waterTank: 0.7, plinth: { kind: 'none', colour: '#b0a898' } }),
  'east-asia': W(['#8f8a84', '#efece4', '#9a948c'], { shapes: [{ shape: 'hip', weight: 0.7 }, { shape: 'gable', weight: 0.3 }], pitch: 0.45, overhang: 0.6, colours: ['#4a4d52', '#3f4247'] }),
  japan: W(['#efece4', '#5a4636', '#efece4'], { shapes: [{ shape: 'hip', weight: 0.7 }, { shape: 'gable', weight: 0.3 }], pitch: 0.38, overhang: 0.6, colours: ['#3f4448', '#4a4f55'] }),
  'southeast-asia': W(['#8a6a4a', '#e8d8b0', '#d9c7c0', '#c9d3b8'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.9, overhang: 0.5, colours: ['#9aa0a6', '#b4553a'] }, { stilts: 0.45 }),
  'na-clapboard': W(['#f4f2ec', '#f4f2ec', '#9aa3a8', '#7f9ab0', '#e2d29a'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.75, overhang: 0.35, colours: ['#4f5358', '#5a5e63'] }, { shutters: { colours: ['#2f3a4a', '#3f5f3f'], share: 0.5 }, veranda: { share: 0.5, post: '#f4f2ec' } }),
  'na-southwest': W(['#c9a27a', '#d8b48a', '#cfa880'], flat(['#b8946c', '#c4a078']), { plinth: { kind: 'none', colour: '#a8865e' } }),
  'latam-colonial': W(['#e8c86a', '#d98f74', '#8fb3b0', '#e8a9b8', '#f2efe6'], { shapes: [{ shape: 'gable', weight: 0.6 }, { shape: 'hip', weight: 0.4 }], pitch: 0.32, overhang: 0.4, colours: ['#b9653f', '#a95a39'] }),
  'andes-adobe': W(['#a8805e', '#9a7656', '#b08a66'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.4, overhang: 0.3, colours: ['#9a8a62', '#8f959b'] }, { plinth: { kind: 'stone', colour: '#8a8278' } }),
  'amazon-wood': W(['#6f9ac0', '#8fb08a', '#e2d29a', '#8a6a4a'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.5, overhang: 0.6, colours: ['#9aa0a6', '#8f959b'] }, { stilts: 0.35 }),
  'central-asia': W(['#e8e2d2', '#e8e2d2', '#ddd6c4'], { shapes: [{ shape: 'flat', weight: 0.6 }, { shape: 'hip', weight: 0.4 }], pitch: 0.2, overhang: 0.3, colours: ['#9aa0a6', '#4f7fb0'] }, { shutters: { colours: ['#4f7fb0'], share: 0.6 } }),
  arctic: W(['#b03a2e', '#3f6fa0', '#e2b93a', '#4f8a5a'], { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.7, overhang: 0.3, colours: ['#2f3236', '#3a3d42'] }, { plinth: { kind: 'stone', colour: '#6f6a64' } }),
}

const EUROPE_STYLES: Record<EuropeZone, HouseStyle> = {
  'alpine-chalet': {
    id: 'alpine-chalet',
    walls: ['#f1ebdf', '#ead9bd', '#e8d3c0', '#f4f1ea'],
    timber: { kind: 'upper-floors', colours: ['#8f5d3a', '#9b6a43', '#7c4f31'], share: 1 },
    roof: { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.55, overhang: 0.9, colours: ['#4f5563', '#5a6070', '#475060', '#6b5446'] },
    shutters: { colours: ['#5f7d5a', '#7a5236', '#6d7f93', '#a14b3b'], share: 0.9 },
    plinth: { kind: 'stone', colour: '#9c968c' },
    balconies: true,
  },
  'alpine-valley': {
    id: 'alpine-valley',
    walls: ['#e6dccb', '#d9d0bf', '#cfc6b4', '#b8b0a3', '#efe7d8'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 0.8 }, { shape: 'hip', weight: 0.2 }], pitch: 0.75, overhang: 0.6, colours: ['#4c5260', '#575c68', '#6a6e78'] },
    shutters: { colours: ['#6b7a4f', '#7a5236', '#8c9aa6', '#5a6b5d'], share: 0.8 },
    plinth: { kind: 'stone', colour: '#a29b90' },
    balconies: false,
  },
  provence: {
    id: 'provence',
    walls: ['#e8c48a', '#e3b27a', '#f0d3a0', '#d9a46c', '#efe0c0'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'hip', weight: 0.6 }, { shape: 'gable', weight: 0.4 }], pitch: 0.32, overhang: 0.4, colours: ['#c46a3c', '#b85a35', '#cf7c4a'] },
    shutters: { colours: ['#8fb3b0', '#a3c4d4', '#b7a6c9', '#9cb48a', '#7fa0b8'], share: 0.95 },
    plinth: { kind: 'none', colour: '#c9b089' },
    balconies: false,
  },
  pyrenees: {
    id: 'pyrenees',
    walls: ['#e9e5dc', '#d8d2c6', '#c9c2b5', '#f1eee7'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 0.7 }, { shape: 'hip', weight: 0.3 }], pitch: 0.95, overhang: 0.5, colours: ['#4c5260', '#555a66'] },
    shutters: { colours: ['#7a3b2e', '#5d6f52', '#7d8b99'], share: 0.85 },
    plinth: { kind: 'stone', colour: '#9a948a' },
    balconies: false,
  },
  basque: {
    id: 'basque',
    walls: ['#f6f4ee', '#f2efe7'],
    timber: { kind: 'half-timber', colours: ['#9e2b25', '#7c2a22', '#3f6b45'], share: 0.75 },
    roof: { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.42, overhang: 0.9, colours: ['#b4553a', '#a94f37', '#c0613f'] },
    shutters: { colours: ['#9e2b25', '#3f6b45'], share: 0.9 },
    plinth: { kind: 'low', colour: '#c8c1b4' },
    balconies: false,
  },
  'spain-med': {
    id: 'spain-med',
    walls: ['#fffaf0', '#f9ecd2', '#f3d8a6', '#efb988', '#e6ad86', '#f6efe0'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 0.45 }, { shape: 'hip', weight: 0.35 }, { shape: 'flat', weight: 0.2 }], pitch: 0.34, overhang: 0.48, colours: ['#d46232', '#c25229', '#df7840', '#b84b26'] },
    shutters: { colours: ['#2a7c9e', '#3b7d54', '#466c92', '#855336'], share: 0.85 },
    plinth: { kind: 'stone', colour: '#cfc1a6' },
    balconies: true,
  },
  castile: {
    id: 'castile',
    walls: ['#cdb68f', '#c4a77c', '#b99a72', '#c9a27a', '#d8c4a0'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 0.7 }, { shape: 'hip', weight: 0.3 }], pitch: 0.38, overhang: 0.35, colours: ['#b5603a', '#a8573a', '#bf6a43'] },
    shutters: { colours: ['#6b4a33', '#5a3d2b'], share: 0.35 },
    plinth: { kind: 'none', colour: '#a68d6b' },
    balconies: false,
  },
  lombardy: {
    id: 'lombardy',
    walls: ['#e7b98a', '#e8a98f', '#f0c99c', '#d98f74', '#f2dcc0'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'hip', weight: 0.55 }, { shape: 'gable', weight: 0.45 }], pitch: 0.35, overhang: 0.55, colours: ['#b9653f', '#a95a39', '#c4714a'] },
    shutters: { colours: ['#3f6b4a', '#4d7a52', '#355e42'], share: 0.95 },
    plinth: { kind: 'low', colour: '#b9ab96' },
    balconies: false,
  },
  brittany: {
    id: 'brittany',
    walls: ['#a9a39a', '#b8b2a7', '#9a948b', '#c2bcb1'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 1 }], pitch: 0.95, overhang: 0.2, colours: ['#3f4552', '#474c58'] },
    shutters: { colours: ['#2f5d7c', '#f4f1ea', '#5d7b5a'], share: 0.5 },
    plinth: { kind: 'none', colour: '#8e8980' },
    balconies: false,
  },
  normandy: {
    id: 'normandy',
    walls: ['#efe6d2', '#f2ead8', '#e8dcc4'],
    timber: { kind: 'half-timber', colours: ['#4a3426', '#5a3d2b'], share: 0.7 },
    roof: { shapes: [{ shape: 'gable', weight: 0.8 }, { shape: 'hip', weight: 0.2 }], pitch: 1.0, overhang: 0.35, colours: ['#3f4552', '#6a4a3a', '#4a4f5c'] },
    shutters: { colours: ['#f4f1ea', '#5d7b5a'], share: 0.4 },
    plinth: { kind: 'low', colour: '#a9a39a' },
    balconies: false,
  },
  flanders: {
    id: 'flanders',
    walls: ['#a5523a', '#9a4a35', '#b0623f', '#8d4433', '#b9735a'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 1 }], pitch: 1.05, overhang: 0.2, colours: ['#3b3a3f', '#4a3530', '#5a3a30'] },
    shutters: { colours: [], share: 0 },
    plinth: { kind: 'none', colour: '#6f4a3a' },
    balconies: false,
  },
  'alsace-germany': {
    id: 'alsace-germany',
    walls: ['#efe3c4', '#f1d6b8', '#e9c9a1', '#d9e0c4', '#e8c1b8'],
    timber: { kind: 'half-timber', colours: ['#5a3a28', '#4a3022', '#6b4630'], share: 0.65 },
    roof: { shapes: [{ shape: 'gable', weight: 0.85 }, { shape: 'hip', weight: 0.15 }], pitch: 1.0, overhang: 0.4, colours: ['#a24a32', '#8e3f2c', '#b25a3c'] },
    shutters: { colours: ['#3f6b4a', '#7a5236', '#a14b3b'], share: 0.5 },
    plinth: { kind: 'low', colour: '#b3a796' },
    balconies: false,
  },
  'franche-comte': {
    id: 'franche-comte',
    walls: ['#e9e3d3', '#ddd5c3', '#efe9dc', '#d8cfbd'],
    timber: { kind: 'none', colours: ['#8a8a84', '#7b7b76'], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 0.7 }, { shape: 'hip', weight: 0.3 }], pitch: 0.75, overhang: 1.2, colours: ['#8e4a32', '#9a5538', '#7b7f86', '#6d6a66'] },
    shutters: { colours: ['#7a7f86', '#6b4a33', '#5f7d5a'], share: 0.6 },
    plinth: { kind: 'low', colour: '#b8b0a0' },
    balconies: false,
  },
  haussmann: {
    id: 'haussmann',
    // Lutetian limestone, cream to honey, and the zinc of the mansards (grey-blue)
    walls: ['#e6dcc6', '#ddd2bb', '#eae2cf', '#d9ccb2', '#e2d6bd'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'mansard', weight: 1 }], pitch: 0.4, overhang: 0.15, colours: ['#7c8790', '#86909a', '#717c86', '#8b949c'] },
    shutters: { colours: ['#c9c4b8', '#b7b3a8'], share: 0.25 },
    plinth: { kind: 'stone', colour: '#cfc6b2' },
    balconies: true,
  },
  generic: {
    id: 'generic',
    walls: ['#e6e0d4', '#ddd3c2', '#ece6da', '#d6cdbd'],
    timber: { kind: 'none', colours: [], share: 0 },
    roof: { shapes: [{ shape: 'gable', weight: 0.7 }, { shape: 'hip', weight: 0.3 }], pitch: 0.6, overhang: 0.5, colours: ['#5a6070', '#6b5446', '#9a5a40'] },
    shutters: { colours: ['#6d7f93', '#7a5236', '#5f7d5a'], share: 0.6 },
    plinth: { kind: 'low', colour: '#a8a196' },
    balconies: false,
  },
}

export const HOUSE_STYLES: Record<HouseZone, HouseStyle> = {
  ...EUROPE_STYLES,
  ...(Object.fromEntries(WORLD_FAMILIES.map((f) => [f, { id: f, ...WORLD_STYLES[f] }])) as Record<WorldFamily, HouseStyle>),
}

/** Pick by weights with a 0..1 random number */
export function pickWeighted<T extends { weight: number }>(items: T[], r: number): T {
  const total = items.reduce((s, x) => s + x.weight, 0)
  let acc = 0
  for (const x of items) {
    acc += x.weight / total
    if (r < acc) return x
  }
  return items[items.length - 1]
}

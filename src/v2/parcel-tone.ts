// World v2 S7 parcel tone, pure: the colour of one farmland parcel from (biome row, season, seed). Vertex colour only.
//
// A row gives three field tones from the biome's own palette (`rowHex`): gold (ripe cereal, stubble), green (beet, maize, young
// crops) and earth (ploughed). Every tone below is a convex mix of those three (and a plain value scale), so a parcel never leaves
// the row's hue range: a meseta parcel is ochre and rust, a northern-farm one gold and green, a garrigue one nearly the meadow.
//
// Class table (share of the parcels per season; the hash of the seed picks one):
//            ripe  green plough stubble young     ripe    = gold, 0..20 % toward green (ripening)
//   spring   0     .30   .20    0       .50      green   = green, 0..25 % toward gold (beet, maize)
//   summer   .34   .28   .14    .14     .10      plough  = earth x 0.95, 0..20 % toward gold
//   autumn   .04   .12   .44    .28     .12      stubble = gold x 0.9, 30 % toward earth
//   winter   0     .08   .30    .38     .24      young   = green x 1.06, 15 % toward gold
// Then +-6 % value per parcel. When EUCROPMAP knows the crop (?w3dcrops) the crop's own colour is the base and the parcel only
// varies its value: one truth for what grows, the parcel gives the per-field variation.
import { mixHex } from '../shared/biome-look'
import { PALETTES, type BiomeId } from '../shared/biome-palette'
import type { Season } from '../shared/season'
import { h32, u01 } from './field-lines'

export type Rgb = [number, number, number]
export type ParcelClass = 'ripe' | 'green' | 'plough' | 'stubble' | 'young'
export const PARCEL_CLASSES: readonly ParcelClass[] = ['ripe', 'green', 'plough', 'stubble', 'young']

const WEIGHTS: Record<Season, readonly number[]> = {
  spring: [0, 0.3, 0.2, 0, 0.5],
  summer: [0.34, 0.28, 0.14, 0.14, 0.1],
  autumn: [0.04, 0.12, 0.44, 0.28, 0.12],
  winter: [0, 0.08, 0.3, 0.38, 0.24],
}

/** How much of the biome's field colour the patchwork takes over (0 = today's paint): the farm rows full, the dry and high ones quiet */
export const PARCEL_STRENGTH: Record<BiomeId, number> = {
  'jura-pastures': 0.66,
  'rioja-vines': 0.87,
  'apulian-olive': 0.73,
  'dinaric-karst': 0.48,
  'carpathian-forest': 0.58,
  'nordic-fjord': 0.45,
  'red-centre': 0.36,
  'cape-fynbos': 0.56,
  'andean-puna': 0.52,
  'pacific-rainforest': 0.46,
  'honshu-cedar': 0.72,
  'sunda-terraces': 0.88,
  'northern-farm': 0.9,
  meseta: 0.8,
  temperate: 0.55,
  'alpine-valley': 0.6,
  'atlantic-green': 0.5,
  'med-coast': 0.35,
  'canary-volcanic': 0.3,
  garrigue: 0.25,
  'alpine-high': 0,
  'tuscan-hills': 0.85,
  'english-lowland': 0.75,
  'chalk-coast': 0.7,
  lavender: 0.5,
  'volcanic-uplands': 0.45,
  dolomites: 0.4,
  'uk-upland': 0.35,
}

export interface RowHex {
  gold: string
  green: string
  earth: string
}

/** The three field tones of a painted biome's palette row (null for `temperate`, whose rows are the look's own field tones) */
export function rowHex(id: BiomeId): RowHex | null {
  if (id === 'temperate') return null
  const r = PALETTES[id]
  switch (id) {
    case 'northern-farm':
      return { gold: r.meadow, green: r.meadow2 ?? r.meadow, earth: r.earth }
    case 'meseta':
      return { gold: r.meadow, green: mixHex(r.meadow, r.conifer, 0.3), earth: r.earth }
    case 'atlantic-green':
      return { gold: mixHex(r.meadow, r.earth, 0.35), green: r.meadow, earth: r.earth }
    case 'alpine-valley':
      return { gold: mixHex(r.meadow, r.scree, 0.45), green: r.meadow, earth: r.earth }
    case 'garrigue':
      return { gold: r.meadow, green: mixHex(r.meadow, r.broad, 0.4), earth: r.earth }
    case 'med-coast':
      return { gold: mixHex(r.meadow, r.earth, 0.3), green: r.meadow, earth: mixHex(r.earth, r.meadow, 0.3) }
    case 'canary-volcanic':
      return { gold: r.meadow, green: mixHex(r.meadow, r.broad, 0.5), earth: r.earth }
    case 'tuscan-hills':
      return { gold: r.meadow, green: r.meadow2 ?? r.meadow, earth: r.earth }
    case 'jura-pastures':
    case 'rioja-vines':
    case 'apulian-olive':
    case 'sunda-terraces':
    case 'honshu-cedar':
    case 'english-lowland':
      return { gold: r.meadow2 ?? r.meadow, green: r.meadow, earth: r.earth }
    case 'lavender':
      return { gold: r.meadow, green: mixHex(r.meadow, r.broad, 0.4), earth: r.earth }
    case 'volcanic-uplands':
    case 'chalk-coast':
    case 'carpathian-forest':
    case 'dinaric-karst':
    case 'nordic-fjord':
    case 'pacific-rainforest':
    case 'red-centre':
    case 'cape-fynbos':
    case 'andean-puna':
    case 'uk-upland':
      return { gold: mixHex(r.meadow, r.earth, 0.35), green: r.meadow, earth: r.earth }
    case 'dolomites':
      return { gold: mixHex(r.meadow, r.scree, 0.45), green: r.meadow, earth: r.earth }
    default:
      return { gold: r.meadow, green: r.meadow, earth: r.earth }
  }
}

/** The class of a parcel in a season */
export function parcelClass(season: Season, seed: number): ParcelClass {
  const w = WEIGHTS[season]
  const roll = u01(seed, 11)
  let acc = 0
  for (let i = 0; i < w.length; i++) {
    acc += w[i]
    if (roll < acc) return PARCEL_CLASSES[i]
  }
  // Float slack: the last class with a weight
  for (let i = w.length - 1; i >= 0; i--) if (w[i] > 0) return PARCEL_CLASSES[i]
  return 'green'
}

/** +-6 % value of a parcel, as a multiplier */
export const parcelValue = (seed: number): number => 1 + 0.06 * (2 * u01(seed, 31) - 1)

const lerp3 = (out: Rgb, a: Rgb, b: Rgb, t: number): Rgb => {
  out[0] = a[0] + (b[0] - a[0]) * t
  out[1] = a[1] + (b[1] - a[1]) * t
  out[2] = a[2] + (b[2] - a[2]) * t
  return out
}

export interface RowRgb {
  gold: Rgb
  green: Rgb
  earth: Rgb
}

/** What a seed decides about a parcel in a season, once per parcel: its class, the mix share and the value */
export interface ParcelParams {
  cls: ParcelClass
  u: number
  v: number
}

export function parcelParams(season: Season, seed: number): ParcelParams {
  return { cls: parcelClass(season, seed), u: u01(h32(seed, 21), 5), v: parcelValue(seed) }
}

/** The tone of a parcel with the given params over a row, into `out` (rgb in the working space of the row) */
export function toneFrom(out: Rgb, row: RowRgb, p: ParcelParams): Rgb {
  const { u, v } = p
  switch (p.cls) {
    case 'ripe':
      lerp3(out, row.gold, row.green, 0.2 * u)
      break
    case 'green':
      lerp3(out, row.green, row.gold, 0.25 * u)
      break
    case 'plough':
      lerp3(out, row.earth, row.gold, 0.2 * u)
      out[0] *= 0.95
      out[1] *= 0.95
      out[2] *= 0.95
      break
    case 'stubble':
      lerp3(out, [row.gold[0] * 0.9, row.gold[1] * 0.9, row.gold[2] * 0.9], row.earth, 0.3)
      break
    case 'young':
      lerp3(out, [row.green[0] * 1.06, row.green[1] * 1.06, row.green[2] * 1.06], row.gold, 0.15)
      break
  }
  out[0] *= v
  out[1] *= v
  out[2] *= v
  return out
}

/** The tone of a parcel into `out` (rgb in the working space of the row); returns its class */
export function parcelTone(out: Rgb, row: RowRgb, season: Season, seed: number): ParcelClass {
  const p = parcelParams(season, seed)
  toneFrom(out, row, p)
  return p.cls
}

/**
 * The soft edge: how much of the parcel's tone a vertex `edge` metres from the nearest edge takes (0.4 at the edge, 1 from 28 m in),
 * so neighbours meet in a wet-edge wash of the cell's farmland paint
 */
export function washAt(edge: number): number {
  const t = Math.max(0, Math.min(1, edge / 28))
  return 0.4 + 0.6 * t * t * (3 - 2 * t)
}

// World v2 S4: the rules that make a street name its region, pure numbers and integers (no THREE, no colours): the style id packed beside the
// window frame, which ground-floor bays are shops, which windows are shuttered shut, which floors carry a balcony. The generator
// (lib/world3d/buildings.ts) and the fragment shader (components/world-v2/facade.ts) both apply them, with integer hashes that are exact in
// float32 as well as in float64, so the box, the windowed twin and the geometry-window house of one building show the same facade.
//
// Packing (all in the Int16 `aWin` the builder already writes, no new attribute; every field stays an exact integer in a float32):
//   w (code)   = floor height * 16 (bits 0-7) + 256 * (door bay + 1) (bits 8-10)      [P17]  +  2048 * (style id (3 bits) + 8 * core)   (bits 11-14, max 32520)
//   z (pitch)  = bay pitch * 32 (9 bits, a bay is under 16 m)  +  512 * floors (5 bits, 0..31)  +  16384 * geo      [a glass pane keeps z < 0, NO_WIN z = 0]
// In the builder's metre units (packWin multiplies z by 32): pitch + 16 * floors + 512 * geo, and code + 2048 * (style + 8 * core).
// geo = the building's walls stand beside geometry windows (the twin and the windowed houses): the grid is not drawn, the facade is.
// A tower of 31 floors or more reads floors = 31: no eave line, the other rules do not look at the floor count above 5.

/** The eight painted biome rows in style-id order (lib/world3d/biome-palette.ts PALETTES keys); a cell with no row takes the last one */
export const FACADE_ROWS = ['alpine-high', 'alpine-valley', 'garrigue', 'med-coast', 'meseta', 'canary-volcanic', 'atlantic-green', 'northern-farm'] as const
export type FacadeRow = (typeof FACADE_ROWS)[number]
/** The row of a cell the classifier left to the temperate fallback */
export const FACADE_FALLBACK = FACADE_ROWS.length - 1

/**
 * The painted rows past the eight the 3-bit style id carries borrow the nearest house style: Provence and Tuscany the tiled, shuttered
 * south (garrigue; Tuscany the terracotta meseta row), the Auvergne, the Dolomites and the dales the slate-roofed stone of the Alps,
 * the Channel chalk and the English lowland the brick-and-timber north
 */
export const FACADE_ALIAS: Readonly<Record<string, FacadeRow>> = {
  lavender: 'garrigue',
  'tuscan-hills': 'meseta',
  'volcanic-uplands': 'alpine-valley',
  dolomites: 'alpine-valley',
  'uk-upland': 'alpine-valley',
  'chalk-coast': 'northern-farm',
  'english-lowland': 'northern-farm',
  'jura-pastures': 'alpine-valley',
  'rioja-vines': 'meseta',
  'apulian-olive': 'garrigue',
  'dinaric-karst': 'med-coast',
  'carpathian-forest': 'alpine-valley',
  'nordic-fjord': 'alpine-high',
  'red-centre': 'meseta',
  'cape-fynbos': 'garrigue',
  'andean-puna': 'meseta',
  'pacific-rainforest': 'northern-farm',
  'honshu-cedar': 'alpine-valley',
  'sunda-terraces': 'garrigue',
}

/** Style id of a biome (the fallback row for 'temperate' and anything unknown) */
export function facadeStyleOfBiome(biome: string): number {
  const i = (FACADE_ROWS as readonly string[]).indexOf(FACADE_ALIAS[biome] ?? biome)
  return i < 0 ? FACADE_FALLBACK : i
}

/** Rows that shutter their windows (earth and Mediterranean rows) */
const SHUTTER_ROWS = [2, 3, 4, 5]
/** Rows with a balcony on every floor above the ground floor (Mediterranean coast, Atlantic) */
const BALCONY_ROWS = [3, 6]
/** Rows whose roofs are low-pitch tiles, and steep slate */
export const TILE_ROWS = [2, 3, 4, 5]
export const SLATE_ROWS = [0, 1]
/** A Paris-style block: a city core with this many floors takes balconies on the 2nd and 5th floor only, and the zinc mansard */
export const PARIS_MIN_FLOORS = 5

export interface FacadeRules {
  /** The ground floor of a town core: shops in about one bay in three */
  shop: boolean
  /** Shutters beside every window, shut over about one window in four */
  shutters: boolean
  /** The floors (0 = ground) that carry a balcony stripe */
  balcony: (floor: number) => boolean
  /** True for the Paris pattern */
  paris: boolean
}

export function rulesOf(style: number, core: boolean, floors: number): FacadeRules {
  const paris = core && floors >= PARIS_MIN_FLOORS
  const rowBalcony = BALCONY_ROWS.includes(style)
  return {
    shop: core,
    shutters: SHUTTER_ROWS.includes(style),
    paris,
    balcony: (f) => (paris ? f === 1 || f === 4 : rowBalcony && f >= 1),
  }
}

/** The floors with a balcony, or null when the rules give none (the Haussmann iron balconies keep their own floors then) */
export function balconyFloors(style: number, core: boolean, floors: number): number[] | null {
  const r = rulesOf(style, core, floors)
  const out: number[] = []
  for (let f = 0; f < floors; f++) if (r.balcony(f)) out.push(f)
  return out.length ? out : null
}

const mod = (a: number, b: number): number => ((a % b) + b) % b

/** The one hash of a bay (the fragment shader computes the same): shops read it mod 3, shut windows mod 4 */
export const bayHash = (k: number, f: number, pitchRaw: number, floors: number): number => k * 5 + f * 11 + pitchRaw * 7 + floors * 3

/** Is ground-floor bay k a shop? Every third bay, the phase from the face's pitch (1/32 m) and the floor count */
export function shopBay(k: number, pitchRaw: number, floors: number): boolean {
  return mod(bayHash(k, 0, pitchRaw, floors), 3) === 0
}

/** Is the window of bay k on floor f shuttered shut? About one in four */
export function closedWindow(k: number, f: number, pitchRaw: number, floors: number): boolean {
  return mod(bayHash(k, f, pitchRaw, floors), 4) === 0
}

/** The bay pitch as the shader reads it back: the metres the builder wrote, rounded to 1/32 m */
export const pitchRawOf = (pitchM: number): number => Math.round(pitchM * 32)

/** Most floors the packing carries */
export const FACADE_MAX_FLOORS = 31

/** The extra metres a builder adds to the bay pitch, and to the code, to carry the facade (decode: `unpackFacade`) */
export function packFacade(style: number, floors: number, geo: boolean, core: boolean): { pitchAdd: number; codeAdd: number } {
  return { pitchAdd: 16 * Math.min(FACADE_MAX_FLOORS, floors) + (geo ? 512 : 0), codeAdd: 2048 * (style + (core ? 8 : 0)) }
}

/** The Int16 pair as the vertex shader decodes it: raw z and w of a wall vertex */
export function unpackFacade(zRaw: number, w: number): { pitchRaw: number; floors: number; geo: boolean; core: boolean; style: number; code: number } {
  let z = zRaw
  const geo = z >= 16384
  if (geo) z -= 16384
  const floors = Math.floor(z / 512)
  let c = w
  const core = c >= 16384
  if (core) c -= 16384
  const style = Math.floor(c / 2048)
  return { pitchRaw: z - 512 * floors, floors, geo, core, style, code: c - 2048 * style }
}

/** The city-core test: footprints within a 3 x 3 block of 80 m cells, by the nearest place's class */
export const CORE_GRID_M = 80
export function coreThreshold(placeCls: string | null): number {
  if (placeCls === 'city') return 35
  if (placeCls === 'town') return 45
  if (placeCls === 'village' || placeCls === 'hamlet') return Infinity
  return 70
}

// OpenMapTiles (OpenFreeMap) classes to what the 3D world draws, and a small scanline
// rasteriser that paints a tile's polygons into a class raster the terrain colours read.
// Rules are plain and from the tags only: nothing inferred.

/** What the ground is, for colour and tree placement */
export type Ground = 'none' | 'grass' | 'farmland' | 'wood' | 'rock' | 'residential' | 'sand' | 'ice' | 'water'

/** Raster codes (0 = nothing known) */
export const GROUND_CODE: Record<Ground, number> = {
  none: 0,
  grass: 1,
  farmland: 2,
  wood: 3,
  rock: 4,
  residential: 5,
  sand: 6,
  ice: 7,
  water: 8,
}

export const GROUND_BY_CODE: Ground[] = Object.entries(GROUND_CODE).sort((a, b) => a[1] - b[1]).map(([k]) => k as Ground)

/** Building footprints are painted on top with this code (trees stay off them) */
export const BUILDING_CODE = 9

type Props = Record<string, string | number | boolean | undefined>

const LANDCOVER: Record<string, Ground> = {
  wood: 'wood',
  forest: 'wood',
  grass: 'grass',
  wetland: 'grass',
  farmland: 'farmland',
  rock: 'rock',
  ice: 'ice',
  sand: 'sand',
}

const LANDCOVER_SUBCLASS: Record<string, Ground> = {
  scree: 'rock',
  bare_rock: 'rock',
  shingle: 'rock',
  glacier: 'ice',
  meadow: 'grass',
  grassland: 'grass',
  heath: 'grass',
  scrub: 'grass',
  park: 'grass',
  garden: 'grass',
  golf_course: 'grass',
  vineyard: 'farmland',
  orchard: 'farmland',
  allotments: 'farmland',
  farmland: 'farmland',
  forest: 'wood',
  wood: 'wood',
  beach: 'sand',
  dune: 'sand',
}

const LANDUSE: Record<string, Ground> = {
  residential: 'residential',
  suburb: 'residential',
  quarter: 'residential',
  neighbourhood: 'residential',
  commercial: 'residential',
  retail: 'residential',
  industrial: 'residential',
  garages: 'residential',
  railway: 'residential',
  school: 'residential',
  university: 'residential',
  college: 'residential',
  hospital: 'residential',
  cemetery: 'grass',
  pitch: 'grass',
  playground: 'grass',
  stadium: 'grass',
  quarry: 'rock',
}

/** Water layer classes that are not water you'd see from the road */
const NOT_WATER = new Set(['swimming_pool'])

/**
 * The ground a feature paints, or null when it paints nothing. Layers: landcover, landuse,
 * park, water (OpenMapTiles schema)
 */
export function groundOf(layer: string, props: Props): Ground | null {
  const cls = typeof props.class === 'string' ? props.class : ''
  const sub = typeof props.subclass === 'string' ? props.subclass : ''
  if (layer === 'water') return NOT_WATER.has(cls) ? null : 'water'
  if (layer === 'landcover') return LANDCOVER_SUBCLASS[sub] ?? LANDCOVER[cls] ?? null
  if (layer === 'landuse') return LANDUSE[cls] ?? null
  if (layer === 'park') return 'grass'
  return null
}

/** Paint order: later layers win (residential under woods, water on top) */
export const GROUND_LAYER_ORDER = ['landuse', 'park', 'landcover', 'water'] as const

/** Waterway classes drawn as ribbons, with their width in metres */
export const WATERWAY_WIDTH_M: Record<string, number> = {
  river: 12,
  canal: 9,
  stream: 3,
}

/** Lakes get a flat water surface; rivers only colour the ground (their surface slopes) */
export function isStillWater(props: Props): boolean {
  const cls = typeof props.class === 'string' ? props.class : ''
  return cls === 'lake' || cls === 'pond' || cls === 'reservoir' || cls === 'ocean'
}

export interface BuildingInfo {
  /** Height above the ground, metres (render_height less render_min_height, 3 m at least) */
  height: number
  /** Floors */
  levels: number
  /**
   * Where the height comes from: OSM building:levels (OMT writes ceil(levels × 3.66): the
   * floors are known, the roof comes on top), an OSM height tag (the roof's top), or nothing
   * tagged (OMT's 5 m)
   */
  source: 'levels' | 'height' | 'default'
}

/** Most floors a building is drawn with (the tallest towers on a route: La Defense, Diagonal Mar) */
export const MAX_LEVELS = 60
/** OpenMapTiles' metres per floor when it turns building:levels into render_height (rounded up) */
export const OMT_LEVEL_M = 3.66

/**
 * Height and floors of an OpenMapTiles building. render_height is metres (the schema fills
 * it from height, building:levels × 3.66 rounded up, or 5 when nothing is tagged); hide_3d
 * skips it. Floors: the tagged count where render_height is a levels value (it was
 * round(h / 3), one or two floors too many past 3: Paris drew 7 for 6), else from the height
 */
export function buildingInfo(props: Props): BuildingInfo | null {
  if (props.hide_3d === true) return null
  const h = Number(props.render_height)
  const min = Number(props.render_min_height)
  const height = Math.max(3, Number.isFinite(h) ? h - (Number.isFinite(min) ? min : 0) : 5)
  const L = Number.isFinite(h) ? Math.round(h / OMT_LEVEL_M) : 0
  const source: BuildingInfo['source'] = !Number.isFinite(h) || h === 5 ? 'default' : L >= 1 && Math.ceil(L * OMT_LEVEL_M - 1e-6) === h ? 'levels' : 'height'
  const levels = Math.max(1, Math.min(MAX_LEVELS, source === 'levels' ? Math.round(height / OMT_LEVEL_M) : source === 'height' ? Math.round((height - 1.5) / 3) : Math.round(height / 3)))
  return { height, levels, source }
}

export interface RasterPoint {
  x: number
  y: number
}

/**
 * Fill polygon rings (any number, even-odd rule, so holes punch through) into a size×size
 * raster: pixel (i, j) is painted when its centre is inside. `scale` turns ring units into
 * pixels (MVT extent 4096 into 256 px: 1/16)
 */
export function fillRings(raster: Uint8Array, size: number, rings: readonly (readonly RasterPoint[])[], scale: number, code: number): void {
  // Each edge is bucketed into the rows whose centre line it crosses (min <= yc < max, the even-odd rule's half-open test), so
  // the cost is edges + crossings, not rows x edges (a big landuse ring with thousands of points spans every row of the tile)
  let edges = 0
  for (const ring of rings) if (ring.length >= 3) edges += ring.length
  if (!edges) return
  const count = new Int32Array(size + 1)
  const rowOf = (y: number) => Math.ceil(y - 0.5)
  for (const ring of rings) {
    const n = ring.length
    if (n < 3) continue
    for (let k = 0, m = n - 1; k < n; m = k++) {
      const ay = ring[m].y * scale
      const by = ring[k].y * scale
      if (ay === by) continue
      const j0 = Math.max(0, rowOf(Math.min(ay, by)))
      const j1 = Math.min(size - 1, rowOf(Math.max(ay, by)) - 1)
      for (let j = j0; j <= j1; j++) count[j + 1]++
    }
  }
  for (let j = 0; j < size; j++) count[j + 1] += count[j]
  if (!count[size]) return
  const xs = new Float64Array(count[size])
  const fill = count.slice(0, size)
  for (const ring of rings) {
    const n = ring.length
    if (n < 3) continue
    for (let k = 0, m = n - 1; k < n; m = k++) {
      const ay = ring[m].y * scale
      const by = ring[k].y * scale
      if (ay === by) continue
      const ax = ring[m].x * scale
      const bx = ring[k].x * scale
      const j0 = Math.max(0, rowOf(Math.min(ay, by)))
      const j1 = Math.min(size - 1, rowOf(Math.max(ay, by)) - 1)
      for (let j = j0; j <= j1; j++) xs[fill[j]++] = ax + ((j + 0.5 - ay) / (by - ay)) * (bx - ax)
    }
  }
  for (let j = 0; j < size; j++) {
    const a = count[j]
    const b = count[j + 1]
    if (b - a < 2) continue
    const row = xs.subarray(a, b).sort()
    for (let q = 0; q + 1 < row.length; q += 2) {
      const from = Math.max(0, Math.ceil(row[q] - 0.5))
      const to = Math.min(size - 1, Math.floor(row[q + 1] - 0.5))
      for (let i = from; i <= to; i++) raster[j * size + i] = code
    }
  }
}

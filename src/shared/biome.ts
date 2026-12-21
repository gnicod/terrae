// Where on Earth the rider is, for the look of the world (the real-world plan, section 5):
// the zonal render biome (the lowland climate around the point, stable over a whole climb),
// the Köppen class at the point, the mountain band from the real tree line and snow line, the
// cultural region, country and traffic side, dryness and the month-by-month wetness,
// temperature and snow. Pure, no three.js: it runs in the tiles worker too.
//
// Data (climate-data.ts): the route's 5° tiles when loaded (`window`), else the global coarse
// grid, else a latitude guess until that lands (both `fallback`). Results are cached per
// 1/24° pixel and 20 m of altitude: treat a returned BiomeInfo as read-only.

import {
  CLIMATE_PATH, decodeGlobal, decodeTile, fetchClimateFile, KOPPEN_BY_VALUE, T12, T24, T4, tileKey, tileOf, TILE_DEG,
  type ClimateBlock, type ClimateGlobal, type ClimateTile,
} from './climate-data'
import { drivingSideOf, regionOf, type Region } from './biome-regions'
import { loadRock, ROCK_PATH, rockAt, rockVersion, type RockClass } from './rock'

export type { Region } from './biome-regions'
export { REGIONS, drivingSideOf } from './biome-regions'

export type KoppenCode =
  | 'Af' | 'Am' | 'Aw' | 'As'
  | 'BWh' | 'BWk' | 'BSh' | 'BSk'
  | 'Csa' | 'Csb' | 'Csc' | 'Cwa' | 'Cwb' | 'Cwc' | 'Cfa' | 'Cfb' | 'Cfc'
  | 'Dsa' | 'Dsb' | 'Dsc' | 'Dsd' | 'Dwa' | 'Dwb' | 'Dwc' | 'Dwd' | 'Dfa' | 'Dfb' | 'Dfc' | 'Dfd'
  | 'ET' | 'EF'

export type RenderBiome =
  | 'hot-desert' | 'cold-desert' | 'steppe' | 'savanna' | 'rainforest' | 'monsoon'
  | 'mediterranean' | 'subtropical' | 'oceanic' | 'continental' | 'boreal' | 'tundra' | 'ice'

export const RENDER_BIOMES: RenderBiome[] = [
  'hot-desert', 'cold-desert', 'steppe', 'savanna', 'rainforest', 'monsoon',
  'mediterranean', 'subtropical', 'oceanic', 'continental', 'boreal', 'tundra', 'ice',
]

export type Band = 'lowland' | 'montane' | 'subalpine' | 'alpine' | 'nival'

export interface BiomeInfo {
  /** The zonal (lowland) render biome around the point: never altitude-driven */
  biome: RenderBiome
  /** The zonal Köppen class behind `biome` */
  koppen: KoppenCode
  /** The Köppen class at the exact point */
  koppenLocal: KoppenCode
  band: Band
  region: Region
  /** ISO 3166-1 alpha-2, null at sea */
  country: string | null
  drivingSide: 'left' | 'right'
  /** Annual aridity, 0 humid .. 1 hyper-arid: clamp((0.75 - P/PET) / 0.7, 0, 1) */
  dryness: number
  /** How green each calendar month is (index 0 = January), clamp(P/PET, 0, 1) */
  wetness: number[]
  /** Monthly mean temperature at the query altitude, °C */
  tempC: number[]
  /** 0..1, how likely snow covers the ground that month at the query altitude */
  snowCover: number[]
  /** Altitude above which snow lies that month, m (1e6 = none) */
  snowLineM: number[]
  /** Climatic tree line, m */
  treelineM: number
  /** Mean elevation of the climate cell, m */
  cellElevM: number
  /** Distance to the sea, km, capped at 200 */
  coastKm: number
  /** The second biome within ~10 km and its share (0..0.5), for dithered borders */
  mix: { biome: RenderBiome; share: number } | null
  source: 'window' | 'fallback'
  /** Extras for the season logic: north or south of the equator, and a wet/dry-season (tropical) biome */
  hemisphere: 'N' | 'S'
  tropical: boolean
  /** The regional bedrock (GLiM, 0.5°), for rock colour and form; null before it loads or at sea (optional: hand-made test infos may leave it out) */
  rockClass?: RockClass | null
}

/** Köppen class → render biome (the plan's table 1.1) */
export function biomeOfKoppen(k: KoppenCode): RenderBiome {
  switch (k) {
    case 'Af': return 'rainforest'
    case 'Am': return 'monsoon'
    case 'Aw': case 'As': return 'savanna'
    case 'BWh': return 'hot-desert'
    case 'BWk': return 'cold-desert'
    case 'BSh': case 'BSk': return 'steppe'
    case 'Csa': case 'Csb': case 'Csc': return 'mediterranean'
    case 'Cfa': case 'Cwa': return 'subtropical'
    case 'Cfb': case 'Cfc': case 'Cwb': case 'Cwc': return 'oceanic'
    case 'Dfa': case 'Dfb': case 'Dwa': case 'Dwb': case 'Dsa': case 'Dsb': return 'continental'
    case 'Dfc': case 'Dfd': case 'Dwc': case 'Dwd': case 'Dsc': case 'Dsd': return 'boreal'
    case 'ET': return 'tundra'
    case 'EF': return 'ice'
  }
}

/** Biomes with wet and dry seasons instead of a thermal year */
export function isTropicalBiome(b: RenderBiome): boolean {
  return b === 'rainforest' || b === 'monsoon' || b === 'savanna'
}

/** The band from altitude against the tree line and the warmest month's snow line (plan 1.3, see the montane note) */
export function bandOf(altitudeM: number, treelineM: number, snowLineM: readonly number[]): Band {
  let top = 0
  for (const s of snowLineM) top = Math.max(top, s)
  if (altitudeM >= top) return 'nival'
  if (altitudeM >= treelineM + 100) return 'alpine'
  if (altitudeM >= treelineM - 300) return 'subalpine'
  // The plan's montane belt starts 1,500 m under the tree line; where the line itself is low
  // (oceanic and boreal lowlands: 1,400 m at Rennes, 600 m in Lapland) that would make the
  // plains montane, so the belt also never starts below 55% of the tree line
  if (altitudeM >= Math.max(treelineM - 1500, 0.55 * treelineM)) return 'montane'
  return 'lowland'
}

const LAPSE = 6.5 / 1000
const NO_SNOW = 1e6

/** The climate behind one answer, interpolated to the point (at its own cell elevation) */
interface CellClimate {
  elevM: number
  dryness: number
  treelineM: number
  tmean: Float64Array
  wet: Float64Array
  /** Share of the cells with 15 mm of rain or more that month; null on the fallback grid */
  rainy: Float64Array | null
  swe: Float64Array | null
}

/** Bilinear over the four nearest climate cells that have data */
function interpClimate(get: (x: number, y: number) => [ClimateBlock, number] | null, fx: number, fy: number): CellClimate | null {
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const ax = fx - x0
  const ay = fy - y0
  const corners: Array<[number, number, number]> = [[x0, y0, (1 - ax) * (1 - ay)], [x0 + 1, y0, ax * (1 - ay)], [x0, y0 + 1, (1 - ax) * ay], [x0 + 1, y0 + 1, ax * ay]]
  let wsum = 0
  let full = true
  const found: Array<[ClimateBlock, number, number]> = []
  for (const [x, y, w] of corners) {
    const c = get(x, y)
    if (!c) continue
    found.push([c[0], c[1], w])
    wsum += w
    if (!c[0].full) full = false
  }
  if (!found.length) return null
  if (wsum < 1e-9) {
    for (const f of found) f[2] = 1
    wsum = found.length
  }
  const out: CellClimate = { elevM: 0, dryness: 0, treelineM: 0, tmean: new Float64Array(12), wet: new Float64Array(12), rainy: full ? new Float64Array(12) : null, swe: full ? new Float64Array(12) : null }
  for (const [b, i, w0] of found) {
    const w = w0 / wsum
    out.elevM += b.elevM[i] * w
    out.dryness += (b.dry[i] / 100) * w
    out.treelineM += b.tree[i] * 32 * w
    for (let m = 0; m < 12; m++) {
      const k = m * b.n + i
      out.tmean[m] += (b.tmean[k] / 2) * w
      out.wet[m] += (b.wet[k] / 50) * w
      if (out.rainy && b.rain) out.rainy[m] += ((b.rain[i] >> m) & 1) * w
      if (out.swe && b.swe) out.swe[m] += b.swe[k] * w
    }
  }
  return out
}

/** Monthly temperature, snow line and snow cover at an altitude (plan 5.2) */
function monthly(c: CellClimate, altitudeM: number) {
  const tempC: number[] = []
  const snowLineM: number[] = []
  const snowCover: number[] = []
  for (let m = 0; m < 12; m++) {
    const tCell = c.tmean[m]
    const t = tCell - LAPSE * (altitudeM - c.elevM)
    tempC.push(Math.round(t * 10) / 10)
    const rains = c.rainy ? c.rainy[m] >= 0.5 : true
    const swe = c.swe ? c.swe[m] : 0
    // Snow line: where the month's mean is -1 °C, higher when it barely snows, then what the
    // cell's own snow water says (snow lying at the cell puts the line below it, none above)
    let line = c.elevM + (tCell + 1) / LAPSE + (rains ? 0 : 600)
    if (c.swe) {
      if (swe >= 9) line = Math.min(line, c.elevM)
      else if (swe < 3) line = Math.max(line, c.elevM + 1)
    }
    snowLineM.push(line > 9000 ? NO_SNOW : Math.round(line))
    let cover = 0
    if (t <= 1) {
      const base = Math.min(1, swe / 30)
      const ramp = rains ? Math.min(1, Math.max(0, (1 - t) / 4)) : 0
      cover = Math.max(base, ramp)
    }
    snowCover.push(Math.round(cover * 100) / 100)
  }
  return { tempC, snowLineM, snowCover }
}

const classOf = (v: number): KoppenCode | null => (v > 0 && v <= 30 ? (KOPPEN_BY_VALUE[v] as KoppenCode) : null)

/** The value at (x, y) of a w × h raster, else the nearest non-zero within `reach` cells (0 when none) */
function nearestValue(a: Uint8Array, w: number, h: number, x: number, y: number, reach: number): number {
  const v = a[y * w + x]
  if (v || reach <= 0) return v
  for (let r = 1; r <= reach; r++) {
    let best = 0
    let bd = Infinity
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
      const xx = x + dx
      const yy = y + dy
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
      const c = a[yy * w + xx]
      if (c && dx * dx + dy * dy < bd) { bd = dx * dx + dy * dy; best = c }
    }
    if (best) return best
  }
  return 0
}

/** The second biome in the 3×3 neighbourhood of a zonal raster cell */
function mixAround(a: Uint8Array, w: number, h: number, x: number, y: number, own: RenderBiome): BiomeInfo['mix'] {
  const count = new Map<RenderBiome, number>()
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = Math.min(w - 1, Math.max(0, x + dx))
    const yy = Math.min(h - 1, Math.max(0, y + dy))
    const k = classOf(a[yy * w + xx])
    if (!k) continue
    const b = biomeOfKoppen(k)
    if (b !== own) count.set(b, (count.get(b) ?? 0) + 1)
  }
  let best: RenderBiome | null = null
  let bn = 0
  for (const [b, n] of count) if (n > bn || (n === bn && best !== null && b < best)) { best = b; bn = n }
  return best ? { biome: best, share: Math.min(0.5, Math.round((bn / 9) * 100) / 100) } : null
}

function compose(o: {
  lng: number; lat: number; altitudeM: number; koppen: KoppenCode; koppenLocal: KoppenCode; country: string | null
  coastKm: number; mix: BiomeInfo['mix']; climate: CellClimate; source: BiomeInfo['source']
}): BiomeInfo {
  const biome = biomeOfKoppen(o.koppen)
  const { tempC, snowLineM, snowCover } = monthly(o.climate, o.altitudeM)
  const treelineM = Math.round(o.climate.treelineM)
  return {
    biome,
    koppen: o.koppen,
    koppenLocal: o.koppenLocal,
    band: bandOf(o.altitudeM, treelineM, snowLineM),
    region: regionOf(o.country, o.lng, o.lat, o.koppen, o.altitudeM),
    country: o.country,
    drivingSide: drivingSideOf(o.country),
    dryness: Math.round(o.climate.dryness * 1000) / 1000,
    wetness: Array.from(o.climate.wet, (v) => Math.round(v * 1000) / 1000),
    tempC,
    snowCover,
    snowLineM,
    treelineM,
    cellElevM: Math.round(o.climate.elevM),
    coastKm: o.coastKm,
    mix: o.mix,
    source: o.source,
    hemisphere: o.lat < 0 ? 'S' : 'N',
    tropical: isTropicalBiome(biome),
    rockClass: rockAt(o.lng, o.lat),
  }
}

// ---------------------------------------------------------------------------------------------
// Fallbacks: the global coarse grid, and a latitude guess before anything has loaded

/** A plausible climate from latitude and class alone */
function guessClimate(lat: number, k: KoppenCode): CellClimate {
  const a = Math.abs(lat)
  const mean = 27 - 0.55 * Math.max(0, a - 12)
  const amp = Math.min(22, 0.4 * a)
  const tmean = new Float64Array(12)
  const wet = new Float64Array(12)
  const dryness = k[0] === 'B' ? (k[1] === 'W' ? 0.95 : 0.65) : k === 'Af' ? 0 : k[0] === 'A' ? 0.4 : k[1] === 's' ? 0.45 : 0.15
  for (let m = 0; m < 12; m++) {
    // Warmest in July north, January south
    const phase = Math.cos(((m - 6.5) / 12) * 2 * Math.PI) * (lat < 0 ? -1 : 1)
    tmean[m] = mean + (amp / 2) * phase
    wet[m] = Math.max(0, Math.min(1, 1 - dryness + (k[0] === 'A' ? 0.4 * phase : 0)))
  }
  return { elevM: 0, dryness, treelineM: treeLineGuess(lat), tmean, wet, rainy: null, swe: null }
}

function treeLineGuess(lat: number): number {
  const a = Math.abs(lat)
  return a < 30 ? 4000 : Math.max(0, 4000 - (a - 30) * 95)
}

function latitudeKoppen(lat: number): KoppenCode {
  const a = Math.abs(lat)
  if (a > 75) return 'EF'
  if (a > 66) return 'ET'
  if (a > 56) return 'Dfc'
  if (a > 45) return 'Cfb'
  if (a > 35) return 'Csa'
  if (a > 15) return 'BSh'
  return 'Aw'
}

let fallbackGrid: ClimateGlobal | null = null
let fallbackRaw: ArrayBuffer | null = null

function fallbackAt(lng: number, lat: number, altitudeM: number): BiomeInfo {
  const g = fallbackGrid
  if (!g) {
    const k = latitudeKoppen(lat)
    return compose({ lng, lat, altitudeM, koppen: k, koppenLocal: k, country: null, coastKm: 200, mix: null, climate: guessClimate(lat, k), source: 'fallback' })
  }
  const x = Math.min(719, Math.max(0, Math.floor((lng + 180) * 2)))
  const y = Math.min(359, Math.max(0, Math.floor((90 - lat) * 2)))
  const zv = nearestValue(g.zonal, 720, 360, x, y, 2)
  const k = classOf(zv) ?? latitudeKoppen(lat)
  const ci = nearestValue(g.country, 720, 360, x, y, 1)
  const country = ci ? g.countries[ci] ?? null : null
  // Coast: rings of 0.5° cells (~55 km) to the first sea cell
  let coastKm = 200
  if (!g.zonal[y * 720 + x]) coastKm = 0
  else {
    for (let r = 1; r <= 3 && coastKm === 200; r++) {
      for (let dy = -r; dy <= r && coastKm === 200; dy++) for (let dx = -r; dx <= r; dx++) {
        const yy = y + dy
        if (yy < 0 || yy >= 360) continue
        if (!g.zonal[yy * 720 + ((x + dx + 720) % 720)]) { coastKm = Math.round(r * 55 - 27); break }
      }
    }
  }
  const b = g.climate
  const climate = interpClimate((cx, cy) => {
    if (cy < 0 || cy >= b.ch) return null
    const i = b.index[cy * b.cw + ((cx % b.cw) + b.cw) % b.cw]
    return i >= 0 ? [b, i] : null
  }, (lng + 180) / 3 - 0.5, (90 - lat) / 3 - 0.5) ?? guessClimate(lat, k)
  return compose({ lng, lat, altitudeM, koppen: k, koppenLocal: k, country, coastKm, mix: mixAround(g.zonal, 720, 360, x, y, biomeOfKoppen(k)), climate, source: 'fallback' })
}

// ---------------------------------------------------------------------------------------------
// The route window

export type BBox = [number, number, number, number]

export interface BiomeField {
  /** Synchronous; the answer is cached and shared: read-only */
  at(lng: number, lat: number, altitudeM: number): BiomeInfo
  readonly bbox: BBox
  /** Copies of the raw (gunzipped) tiles and fallback, to rebuild the field in a worker (biomeFieldFrom) */
  readonly transferables: ArrayBuffer[]
}

const CACHE_MAX = 4096

/** Cache key: the 1/24° pixel and 20 m of altitude */
function cacheKey(lng: number, lat: number, alt: number): number {
  const px = Math.min(8639, Math.max(0, Math.floor((lng + 180) * 24)))
  const py = Math.min(4319, Math.max(0, Math.floor((90 - lat) * 24)))
  return (py * 8640 + px) * 1024 + Math.min(1023, Math.max(0, Math.round(alt / 20) + 50))
}

const fallbackCache = new Map<number, BiomeInfo>()
let fallbackRockV = 0

function fallbackCached(lng: number, lat: number, alt: number): BiomeInfo {
  const key = cacheKey(lng, lat, alt)
  if (fallbackRockV !== rockVersion()) {
    fallbackCache.clear()
    fallbackRockV = rockVersion()
  }
  const hit = fallbackCache.get(key)
  if (hit) return hit
  const info = fallbackAt(lng, lat, alt)
  if (fallbackCache.size >= CACHE_MAX) fallbackCache.clear()
  fallbackCache.set(key, info)
  return info
}

class Field implements BiomeField {
  private cache = new Map<number, BiomeInfo>()
  /** The rock grid's version the cache was built with (answers made before it loaded lack rockClass) */
  private rockV = rockVersion()
  readonly bbox: BBox
  private tiles: Map<number, ClimateTile>
  private raws: ArrayBuffer[]
  constructor(bbox: BBox, tiles: Map<number, ClimateTile>, raws: ArrayBuffer[]) {
    this.bbox = bbox
    this.tiles = tiles
    this.raws = raws
  }

  get transferables(): ArrayBuffer[] {
    return this.raws.map((b) => b.slice(0))
  }

  /** In the bbox's tiles (loaded, or known to be all sea) */
  covers(lng: number, lat: number): boolean {
    const [w, s, e, n] = this.bbox
    return lng >= w && lng <= e && lat >= s && lat <= n
  }

  at(lng: number, lat: number, altitudeM: number): BiomeInfo {
    const alt = Number.isFinite(altitudeM) ? altitudeM : 0
    const key = cacheKey(lng, lat, alt)
    if (this.rockV !== rockVersion()) {
      this.cache.clear()
      this.rockV = rockVersion()
    }
    const hit = this.cache.get(key)
    if (hit) return hit
    const info = this.compute(lng, lat, alt)
    if (this.cache.size >= CACHE_MAX) this.cache.clear()
    this.cache.set(key, info)
    return info
  }

  private climateCell = (x: number, y: number): [ClimateBlock, number] | null => {
    if (y < 0 || y >= 720) return null
    const xx = ((x % 1440) + 1440) % 1440
    const t = this.tiles.get(tileKey(Math.floor(xx / T4), Math.floor(y / T4)))
    if (!t) return null
    const b = t.climate
    const i = b.index[(y % T4) * T4 + (xx % T4)]
    return i >= 0 ? [b, i] : null
  }

  private compute(lng: number, lat: number, alt: number): BiomeInfo {
    const [tx, ty] = tileOf(lng, lat)
    const t = this.tiles.get(tileKey(tx, ty))
    if (!t || !this.covers(lng, lat)) return fallbackAt(lng, lat, alt)
    const x24 = Math.min(T24 - 1, Math.max(0, Math.floor((lng + 180) * 24) - tx * T24))
    const y24 = Math.min(T24 - 1, Math.max(0, Math.floor((90 - lat) * 24) - ty * T24))
    const x12 = x24 >> 1
    const y12 = y24 >> 1
    let zonal = classOf(nearestValue(t.zonal, T12, T12, x12, y12, 3))
    const local = classOf(nearestValue(t.koppenLocal, T24, T24, x24, y24, 3)) ?? zonal
    // The zonal class strips the mountains' cold, not the steppe-to-desert gradient: between
    // two arid classes the point's own wins (Graaff-Reinet is Karoo steppe over a desert plain)
    if (zonal && local && zonal[0] === 'B' && local[0] === 'B') zonal = local
    // Open sea in a land tile: the coarse grid answers
    if (!zonal || !local) return fallbackAt(lng, lat, alt)
    const climate = interpClimate(this.climateCell, (lng + 180) * 4 - 1 / 12, (90 - lat) * 4 - 1 / 12)
    if (!climate) return fallbackAt(lng, lat, alt)
    const ci = nearestValue(t.country, T12, T12, x12, y12, 1)
    return compose({
      lng, lat, altitudeM: alt, koppen: zonal, koppenLocal: local,
      country: ci ? t.countries[ci] ?? null : null,
      coastKm: t.coastKm[y12 * T12 + x12],
      mix: mixAround(t.zonal, T12, T12, x12, y12, biomeOfKoppen(zonal)),
      climate,
      source: 'window',
    })
  }
}

/** Builds a field from raw (gunzipped) climate files: tiles ('CT1') and optionally the fallback ('CG1') */
export function biomeFieldFrom(bbox: BBox, raws: ArrayBuffer[]): BiomeField {
  const tiles = new Map<number, ClimateTile>()
  for (const raw of raws) {
    const b = new Uint8Array(raw)
    if (b[0] === 0x43 && b[1] === 0x47) installBiomeFallback(raw)
    else {
      const t = decodeTile(b)
      tiles.set(tileKey(t.tx, t.ty), t)
    }
  }
  const all = fallbackRaw ? [...raws.filter((r) => new Uint8Array(r)[1] !== 0x47), fallbackRaw] : raws
  return new Field(bbox, tiles, all)
}

/** The [west, south, east, north] box of route points */
export function bboxOfPoints(points: ReadonlyArray<{ lng: number; lat: number }>): BBox {
  let w = 180
  let s = 90
  let e = -180
  let n = -90
  for (const p of points) {
    if (!Number.isFinite(p.lng) || !Number.isFinite(p.lat)) continue
    w = Math.min(w, p.lng)
    e = Math.max(e, p.lng)
    s = Math.min(s, p.lat)
    n = Math.max(n, p.lat)
  }
  return w <= e ? [w, s, e, n] : [0, 0, 0, 0]
}

/** The tiles a bbox (padded by `padKm`) touches */
export function tilesFor(bbox: BBox, padKm = 20): Array<[number, number]> {
  const [w, s, e, n] = bbox
  const dLat = padKm / 111
  const dLng = padKm / (111 * Math.max(0.1, Math.cos((((s + n) / 2) * Math.PI) / 180)))
  const [tx0, ty0] = tileOf(w - dLng, n + dLat)
  const [tx1, ty1] = tileOf(e + dLng, s - dLat)
  const out: Array<[number, number]> = []
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) out.push([tx, ty])
  return out
}

let current: Field | null = null

/** Installs the field biomeAt reads (null = back to the fallback) */
export function setBiomeField(f: BiomeField | null): void {
  current = f as Field | null
}

/**
 * Loads the route window: the climate tiles under the bbox plus 20 km, and installs it for
 * biomeAt. The fallback grid loads alongside when it has not yet. staticBase: where the static
 * world files live (DataEndpoints.staticBase, '' = this site's root)
 */
export async function loadBiomeField(bbox: BBox, staticBase: string): Promise<BiomeField> {
  const base = `${staticBase}${CLIMATE_PATH}`
  void loadBiomeFallback(base)
  // The rock grid (26 KB) is awaited with the tiles so the first world already has its stone
  const rock = loadRock(`${staticBase}${ROCK_PATH}`)
  const keys = tilesFor(bbox)
  const raws = (await Promise.all(keys.map(([tx, ty]) => fetchClimateFile(`${tx}-${ty}.bin`, base)))).filter((r): r is ArrayBuffer => !!r)
  await rock
  // The field covers whole tiles: a missing one inside is open sea
  const [tx0, ty0] = keys[0]
  const [tx1, ty1] = keys[keys.length - 1]
  const tileBox: BBox = [tx0 * TILE_DEG - 180, 90 - (ty1 + 1) * TILE_DEG, (tx1 + 1) * TILE_DEG - 180, 90 - ty0 * TILE_DEG]
  const field = biomeFieldFrom(tileBox, raws)
  setBiomeField(field)
  return field
}

let fallbackLoading: Promise<boolean> | null = null

export function installBiomeFallback(raw: ArrayBuffer | null): void {
  fallbackRaw = raw
  fallbackGrid = raw ? decodeGlobal(new Uint8Array(raw)) : null
  fallbackCache.clear()
}

/** Fetches the global fallback once (false when it cannot: the latitude guess stays); base: the climate folder */
export function loadBiomeFallback(base: string): Promise<boolean> {
  if (fallbackGrid) return Promise.resolve(true)
  if (fallbackLoading) return fallbackLoading
  fallbackLoading = fetchClimateFile('global.bin', base).then((raw) => {
    if (raw) installBiomeFallback(raw)
    return !!raw
  }).catch(() => false).finally(() => {
    if (!fallbackGrid) fallbackLoading = null
  })
  return fallbackLoading
}

/** The biome at a point: the route window when it covers the point, else the fallback */
export function biomeAt(lng: number, lat: number, altitudeM: number): BiomeInfo {
  if (current && current.covers(lng, lat)) return current.at(lng, lat, altitudeM)
  return fallbackCached(lng, lat, Number.isFinite(altitudeM) ? altitudeM : 0)
}

// ---------------------------------------------------------------------------------------------
// Local ground: what an OpenMapTiles landcover / landuse / park polygon paints over the biome
// (plan 2.1-2.2): the class says what is there, the biome which colour

export type LocalGround =
  | 'sand' | 'rock' | 'ice' | 'grass' | 'scrub' | 'wetland' | 'bare' | 'mud' | 'irrigated'
  | 'wood' | 'farmland' | 'orchard' | 'vineyard' | 'residential'

export interface GroundOverride {
  ground: LocalGround
  /** How green it is here, 0 = bare / straw, 1 = lush; watered ground stays green in a desert */
  green: number
  /** Watered by people (fields, parks, gardens, golf in a dry biome) */
  irrigated: boolean
}

const LC_CLASS: Record<string, LocalGround> = {
  wood: 'wood', forest: 'wood', grass: 'grass', wetland: 'wetland', farmland: 'farmland',
  rock: 'rock', ice: 'ice', sand: 'sand',
}

const LC_SUBCLASS: Record<string, LocalGround> = {
  scree: 'rock', bare_rock: 'rock', shingle: 'rock', glacier: 'ice', meadow: 'grass', grassland: 'grass',
  heath: 'scrub', scrub: 'scrub', park: 'grass', garden: 'grass', golf_course: 'grass', vineyard: 'vineyard',
  orchard: 'orchard', allotments: 'farmland', farmland: 'farmland', forest: 'wood', wood: 'wood',
  beach: 'sand', dune: 'sand', marsh: 'wetland', swamp: 'wetland', bog: 'wetland', wet_meadow: 'wetland',
  reedbed: 'wetland', mangrove: 'wetland', fell: 'bare', tundra: 'bare', mud: 'mud', tidalflat: 'mud',
  saltmarsh: 'mud', plant_nursery: 'farmland',
}

const LU_CLASS: Record<string, LocalGround> = {
  residential: 'residential', suburb: 'residential', quarter: 'residential', neighbourhood: 'residential',
  commercial: 'residential', retail: 'residential', industrial: 'residential', garages: 'residential',
  railway: 'residential', school: 'residential', university: 'residential', college: 'residential',
  hospital: 'residential', military: 'residential', cemetery: 'grass', pitch: 'grass', playground: 'grass',
  stadium: 'grass', quarry: 'rock', farmland: 'farmland', farmyard: 'farmland',
}

/** Managed green: irrigated in a dry biome */
const MANAGED = new Set(['park', 'garden', 'golf_course', 'pitch', 'cemetery', 'playground', 'stadium'])
const BARE = new Set<LocalGround>(['sand', 'rock', 'ice', 'residential', 'mud'])
const LUSH: Partial<Record<LocalGround, number>> = { wetland: 1, grass: 0.95, wood: 1, scrub: 0.65, vineyard: 0.75, bare: 0.3 }

/** The climate's own greenness that month, 0..1: k = clamp(0.6 dryness + 0.4 (1 - wetness), 0, 1) */
export function climateGreen(where: Pick<BiomeInfo, 'biome' | 'dryness'> & { wetness?: number[] }, month?: number): number {
  if (where.biome === 'ice') return 0
  const wet = month !== undefined && where.wetness ? where.wetness[month] : 1 - where.dryness
  const k = Math.min(1, Math.max(0, 0.6 * where.dryness + 0.4 * (1 - wet)))
  return where.biome === 'tundra' ? Math.min(0.45, 1 - k) : 1 - k
}

/**
 * The local ground a tile feature paints (layers landcover, landuse, park), or null when it
 * paints nothing over the biome. `where` (the biome there, with its month) sets the greenness
 * of wild ground and turns managed green and fields into irrigated ground in a dry biome
 */
export function groundOverride(
  layer: string, cls: string, subclass = '',
  where?: Pick<BiomeInfo, 'biome' | 'dryness'> & { wetness?: number[] }, month?: number,
): GroundOverride | null {
  let ground: LocalGround | undefined
  let managed = false
  if (layer === 'landcover') {
    ground = LC_SUBCLASS[subclass] ?? LC_CLASS[cls]
    managed = MANAGED.has(subclass)
  } else if (layer === 'landuse') {
    ground = LU_CLASS[cls]
    managed = MANAGED.has(cls)
  } else if (layer === 'park') {
    // Parks and reserves change no ground (fauna density only)
    return null
  }
  if (!ground) return null
  const dry = (where?.dryness ?? 0) > 0.5
  if (managed && dry) return { ground: 'irrigated', green: 0.9, irrigated: true }
  if (BARE.has(ground)) return { ground, green: 0, irrigated: false }
  if ((ground === 'farmland' || ground === 'orchard') && dry) return { ground, green: 0.85, irrigated: true }
  const wild = where ? climateGreen(where, month) : 1
  const green = ground === 'farmland' || ground === 'orchard' ? Math.max(0.5, wild)
    : ground === 'wetland' ? Math.max(0.6, wild)
      : Math.min(1, (LUSH[ground] ?? 0.9) * wild)
  return { ground, green: Math.round(green * 100) / 100, irrigated: false }
}

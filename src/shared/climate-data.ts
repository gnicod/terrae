// The climate data the 3D world reads (biome.ts): static, gzipped binary files built by
// scripts/build-climate-tiles.mjs into public/world3d/climate/v1/:
//   <tx>-<ty>.bin  one 5° tile (tx = floor((lng + 180) / 5), ty = floor((90 - lat) / 5)), only where
//                  there is land: Köppen at the point (1/24°), the zonal (lowland) Köppen class,
//                  country and distance to the sea (1/12°), TerraClimate monthly normals (0.25°)
//   global.bin     the coarse fallback: zonal Köppen and country at 0.5°, temperature and wetness at 3°
// A route loads the tiles under its bbox (1-4 tiles, a few KB each); the fallback answers until
// they land. Nothing here is in the main bundle or the PWA precache (.bin is outside its
// patterns), and it decodes in a worker as well as on the main thread.
//
// Sources (credited in the 3D view's credits line):
// - Köppen-Geiger 1991-2020, 1 km: Beck et al. (2023), Scientific Data 10:724, CC BY 4.0
// - TerraClimate 1991-2020 normals: Abatzoglou et al. (2018), Scientific Data 5:170191, CC0
// - Countries: Natural Earth 1:50m admin-0, public domain

/** Köppen-Geiger classes by value (0 = sea / no data), the Beck et al. legend */
export const KOPPEN_BY_VALUE = [
  '', 'Af', 'Am', 'Aw', 'BWh', 'BWk', 'BSh', 'BSk', 'Csa', 'Csb', 'Csc', 'Cwa', 'Cwb', 'Cwc', 'Cfa', 'Cfb',
  'Cfc', 'Dsa', 'Dsb', 'Dsc', 'Dsd', 'Dwa', 'Dwb', 'Dwc', 'Dwd', 'Dfa', 'Dfb', 'Dfc', 'Dfd', 'ET', 'EF',
] as const

/** The climate files' path under the host's static base (DataEndpoints.staticBase + CLIMATE_PATH = the folder) */
export const CLIMATE_PATH = '/world3d/climate/v1/'
export const TILE_DEG = 5
/** Cells per tile side: Köppen at the point, the 1/12° layers, climate */
export const T24 = 120
export const T12 = 60
export const T4 = 20

export const CLIMATE_CREDITS = 'Köppen-Geiger: Beck et al. 2023, CC BY 4.0 · TerraClimate (CC0)'

/** Monthly climate on a grid: cells with data, planar month-major arrays (m * n + i) */
export interface ClimateBlock {
  cw: number
  ch: number
  /** Has the rain mask and snow water planes */
  full: boolean
  /** Grid cell → data index, -1 = no data (sea) */
  index: Int32Array
  n: number
  elevM: Int16Array
  /** Dryness ×100 */
  dry: Uint8Array
  /** Tree line / 32 m */
  tree: Uint8Array
  /** Mean temperature ×2 °C, at elevM */
  tmean: Int8Array
  /** Wetness (P / PET, capped at 1) ×50 */
  wet: Uint8Array
  /** Bit m set: month m has 15 mm of rain or more */
  rain: Uint16Array | null
  /** Snow water equivalent, mm (capped at 30: full cover) */
  swe: Uint8Array | null
}

export interface ClimateTile {
  tx: number
  ty: number
  koppenLocal: Uint8Array
  zonal: Uint8Array
  /** Country palette, [0] = none */
  countries: string[]
  country: Uint8Array
  coastKm: Uint8Array
  climate: ClimateBlock
}

export interface ClimateGlobal {
  /** 720 × 360 at 0.5° */
  zonal: Uint8Array
  countries: string[]
  country: Uint8Array
  /** 120 × 60 at 3°, no rain or snow planes */
  climate: ClimateBlock
}

class Reader {
  p = 0
  readonly b: Uint8Array
  constructor(b: Uint8Array) {
    this.b = b
  }
  u8(): number {
    if (this.p >= this.b.length) throw new Error('truncated climate data')
    return this.b[this.p++]
  }
  rle(w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h)
    let i = 0
    while (i < out.length) {
      const v = this.u8()
      let len = 0
      let shift = 0
      for (;;) {
        const c = this.u8()
        len |= (c & 127) << shift
        if (c < 128) break
        shift += 7
      }
      if (i + len > out.length) throw new Error('bad climate run')
      out.fill(v, i, i + len)
      i += len
    }
    return out
  }
  bytes(n: number): Uint8Array {
    if (this.p + n > this.b.length) throw new Error('truncated climate data')
    const out = this.b.slice(this.p, this.p + n)
    this.p += n
    return out
  }
  palette(): string[] {
    const n = this.u8()
    const out = ['']
    for (let i = 0; i < n; i++) out.push(String.fromCharCode(this.u8(), this.u8()))
    return out
  }
  climate(cw: number, ch: number): ClimateBlock {
    const full = this.u8() === 1
    const mask = this.bytes(Math.ceil((cw * ch) / 8))
    const index = new Int32Array(cw * ch).fill(-1)
    let n = 0
    for (let k = 0; k < cw * ch; k++) if (mask[k >> 3] & (1 << (k & 7))) index[k] = n++
    const e = this.bytes(n * 2)
    const elevM = new Int16Array(n)
    for (let i = 0; i < n; i++) elevM[i] = (e[i * 2] | (e[i * 2 + 1] << 8)) << 16 >> 16
    const dry = this.bytes(n)
    const tree = this.bytes(n)
    // January, then month-to-month steps
    const steps = this.bytes(n * 12)
    const tmean = new Int8Array(n * 12)
    for (let i = 0; i < n; i++) {
      let t = (steps[i] << 24) >> 24
      tmean[i] = t
      for (let m = 1; m < 12; m++) {
        t += (steps[m * n + i] << 24) >> 24
        tmean[m * n + i] = t
      }
    }
    const wet = this.bytes(n * 12)
    let rain: Uint16Array | null = null
    let swe: Uint8Array | null = null
    if (full) {
      const r = this.bytes(n * 2)
      rain = new Uint16Array(n)
      for (let i = 0; i < n; i++) rain[i] = r[i * 2] | (r[i * 2 + 1] << 8)
      swe = this.bytes(n * 12)
    }
    return { cw, ch, full, index, n, elevM, dry, tree, tmean, wet, rain, swe }
  }
}

/** Decodes a gunzipped tile file */
export function decodeTile(bytes: Uint8Array): ClimateTile {
  const r = new Reader(bytes)
  if (r.u8() !== 0x43 || r.u8() !== 0x54 || r.u8() !== 0x31 || r.u8() !== 0) throw new Error('not a climate tile')
  const tx = r.u8()
  const ty = r.u8()
  const koppenLocal = r.rle(T24, T24)
  const zonal = r.rle(T12, T12)
  const countries = r.palette()
  const country = r.rle(T12, T12)
  const coastKm = r.rle(T12, T12)
  const climate = r.climate(T4, T4)
  return { tx, ty, koppenLocal, zonal, countries, country, coastKm, climate }
}

/** Decodes the gunzipped global fallback */
export function decodeGlobal(bytes: Uint8Array): ClimateGlobal {
  const r = new Reader(bytes)
  if (r.u8() !== 0x43 || r.u8() !== 0x47 || r.u8() !== 0x31 || r.u8() !== 0) throw new Error('not the climate fallback')
  const zonal = r.rle(720, 360)
  const countries = r.palette()
  const country = r.rle(720, 360)
  const climate = r.climate(120, 60)
  return { zonal, countries, country, climate }
}

/** The tile a point is in */
export function tileOf(lng: number, lat: number): [number, number] {
  const tx = Math.min(71, Math.max(0, Math.floor((lng + 180) / TILE_DEG)))
  const ty = Math.min(35, Math.max(0, Math.floor((90 - lat) / TILE_DEG)))
  return [tx, ty]
}

export const tileKey = (tx: number, ty: number) => ty * 72 + tx

/** Fetches and gunzips one file: null when it does not exist (a tile with no land) */
/** base: the folder, staticBase + CLIMATE_PATH */
export async function fetchClimateFile(name: string, base: string): Promise<ArrayBuffer | null> {
  if (typeof DecompressionStream === 'undefined') throw new Error('no DecompressionStream')
  const res = await fetch(`${base}${name}`)
  if (res.status === 404) return null
  if (!res.ok || !res.body) throw new Error(`climate ${name}: ${res.status}`)
  // A dev server can answer a missing file with the app's index.html
  if ((res.headers.get('content-type') ?? '').includes('text/html')) return null
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

// World v2 cell blob (job J14): the SOLVED inputs of one z14 cell as one little-endian binary, so a cell builds with
// no tile fetch, no DEM blend, no road profiler and no junction solver. This file is the whole format: schema,
// encoder and decoder, plain DataView / TypedArray, no imports. It is shared with the backend bake (J15), so it
// must stay free of DOM, three.js and any other module; the decoder runs on a Web Worker as it stands.
//
//   header    magic 'W2CB' (u32), version u16, section count u16
//   table     per section: id u16, offset u32 (from the blob start), length u32
//   sections  each decodable on its own; an id the decoder does not know is skipped (a newer encoder may add
//             sections within the same major version). Sections that carry text point into the STRINGS section,
//             the one UTF-8 string table of the blob, which a decoder reads first when it needs it
//
// Geometry is stored in the cell's own frame, never the session's: integer tile units (QUANT = 4096 per tile side,
// the MVT extent, so vector data is stored as it came, v down) or, for the road graph, 1e-6 degrees as the roads
// tiles carry them. A blob is therefore valid for any route: the client projects it into its session frame.
//
// Determinism: encode(decode(encode(x))) is byte-identical. Nothing in a blob depends on time, ids of the host or
// object key order; strings are interned in the order the sections write them.

export const BLOB_MAGIC = 0x42433257 // 'W2CB' read little-endian
// A baked cell holds the SOLVED road profiles, so it goes stale against the live path whenever the pipeline that made them changes
// (road-profile.ts, node-heights.ts, road-network.ts, route-road.ts, cell-terrain / carve, the packers): such a change bumps this
// number, here AND in backend/src/world-cells/world-cells.constants.ts. The client asks `?v=` and the backend answers 400 / 404 for
// another version, so the rider's cells fall back to live (never a stale seam) until the worker has baked the new version.
// History: 2 = J14 format with the solved profiles; 3 = tagged tunnels under a shallow hill stay tunnel from portal to portal
// (road-profile, Montaigu 2026-10-16), the v2 blobs carried the fragmented tunnel / ground / tunnel kinds
export const BLOB_VERSION = 4

export const SECTION = {
  META: 1,
  STRINGS: 2,
  DEM: 3,
  WAYS: 4,
  NODES: 5,
  RASTER: 6,
  BUILDINGS: 7,
  WATER: 8,
  RAILS: 9,
  EXTRAS: 10,
  CROSSINGS: 11,
  PEAKS: 12,
  PLACES: 13,
  GROUND: 14,
  FIELDS: 15,
  CHURCHES: 16,
} as const

/** Tile units per tile side (the MVT extent of the OpenMapTiles tiles) */
export const QUANT = 4096
/** The ground class raster is RASTER_PX squared per tile (mvt-decode.ts) */
export const RASTER_SIDE = 256
/**
 * The DEM is quantised globally (not per cell) so two cells agree on the heights of their shared border to the bit.
 * 1/16 m steps in an i32 (varint residuals): river levels are read off this grid and a 12.5 cm step moved a carve by 1 to 2 cm
 * between two cells (the J14 seam gate); 1/256 m made the section four times larger for no gain once the cells heal at 4 mm
 */
export const DEM_STEP_M = 1 / 16
export const DEM_NAN = -2147483648

export class BlobFormatError extends Error {}

// ---------------------------------------------------------------------------------------------------------
// Content (what a blob holds)
// ---------------------------------------------------------------------------------------------------------

export interface BlobCellId {
  z: number
  x: number
  y: number
}

export interface BlobMeta {
  cell: BlobCellId
  /** The vector tile of the cell answered (false: the sections below hold an empty tile) */
  mvtOk: boolean
  /** Every road tile under the cell answered */
  roadsOk: boolean
  /** Terrarium covers the cell */
  coarseOk: boolean
  /** Share of the cell's four z15 tiles the DEM was blended with, in quarters 0..4 */
  hiresQuarters: number
}

export interface BlobDem {
  /** Cells per side of the cell itself; the grid has n + 2 * margin + 1 points a side, the first at -margin / n of the cell */
  n: number
  margin: number
  /** (n + 2 * margin + 1)^2 heights row by row (v down), quantised: h = q * DEM_STEP_M, DEM_NAN = no Terrarium */
  q: Int32Array
}

export interface BlobWay {
  id: number
  k: string
  name: string
  ref: string
  surface: string
  /** 1 forward only, -1 backward only, 0 both */
  ow: number
  roundabout: boolean
  br: boolean
  tu: boolean
  /** NaN when the way carries no layer tag */
  layer: number
  /** OSM node ids in way order (0 = a vertex without an id) */
  osm: Float64Array
  /** Vertices, micro-degrees */
  lng: Int32Array
  lat: Int32Array
  /** The solved profile (before the session's bridge filter): per profile sample, metres as the profiler made them (millimetres, see quantHeight); length 0 = none */
  y: Float32Array
  /** Per sample: 0 ground, 1 bridge, 2 tunnel, 3 cutting */
  kind: Uint8Array
  straight: boolean
  dive: boolean
  /** The DEM under each sample (millimetres); NaN where no DEM was held */
  raw: Float32Array
}

export interface BlobNode {
  id: number
  /** Solved junction height, metres (millimetres, see quantHeight) */
  y: number
}

export interface BlobRaster {
  /** The cell's ground class raster, RASTER_SIDE squared */
  own: Uint8Array
  /** Bands of the neighbours' rasters next to this cell: dx, dy in -1..1, the BAND_PX pixels nearest this cell, full side long (see packBand) */
  near: Array<{ dx: number; dy: number; px: Uint8Array }>
}
/** Pixels of a neighbour's raster kept next to the cell */
export const BAND_PX = 16

export interface BlobBuilding {
  /** x, y tile units interleaved */
  ring: Int32Array
  /** Hundredths */
  levels: number
  /** Hundredths, -1 = not tagged */
  height: number
  tagged: boolean
}

export interface BlobLake {
  /** The piece's number in its tile: its id is the tile key + '#' + idx (decodeTile) */
  idx: number
  sea: boolean
  intermittent: boolean
  /** Outer ring then holes */
  rings: Int32Array[]
  /** Per ring, per point: 1 = the edge to the next point is a tile cut */
  cut: Uint8Array[]
}

export interface BlobWaterway {
  pts: Int32Array
  /** Millimetres */
  width: number
  intermittent: boolean
}

export interface BlobWater {
  lakes: BlobLake[]
  waterways: BlobWaterway[]
  /** The neighbours' still water (to link bodies across the border), each in its own tile's units, neighbours in (dy, dx) order */
  near: Array<{ dx: number; dy: number; lakes: BlobLake[] }>
}

export interface BlobRail {
  pts: Int32Array
  narrow: boolean
  bridge: boolean
  tunnel: boolean
}

export interface BlobField {
  /** 0 farmland, 1 vineyard, 2 orchard */
  kind: number
  ring: Int32Array
  holes: Int32Array[]
}

export interface BlobExtra {
  kind: string
  id: string
  /** 1e-7 degrees; null when the feature is a line */
  point: [number, number] | null
  line: Int32Array | null
  tags: Array<[string, string]>
}

export interface BlobPeak {
  x: number
  y: number
  name: string
  /** Metres, null = untagged */
  ele: number | null
  /** 0 peak, 1 saddle, 2 volcano */
  cls: number
}

export interface BlobPlace {
  x: number
  y: number
  name: string
  /** 0 city, 1 town, 2 village, 3 hamlet */
  cls: number
}

export interface BlobChurch {
  x: number
  y: number
  name: string
}

export interface BlobGroundLayer {
  /** 1 landcover, 2 crops, 3 forest, 4 tint */
  kind: number
  /** The source (z10 cell) grid's origin and cell size, as the backend sent them */
  west: number
  north: number
  dLng: number
  dLat: number
  /** The window kept: its first column and row in the source grid, and its size */
  x0: number
  y0: number
  w: number
  h: number
  /** The source grid's resolution in metres */
  res: number
  /** Class names by index (crops, forest) */
  classes: string[]
  /** w * h class indexes (kinds 1-3) */
  cls: Uint8Array | null
  /** w * h RGB565, 0xffff = no imagery (kind 4) */
  rgb: Uint16Array | null
  /** The tint reference of the route: chroma r, g, b, luminance (kind 4), or null */
  satRef: [number, number, number, number] | null
}

export interface BlobContent {
  meta: BlobMeta
  dem: BlobDem | null
  ways: BlobWay[]
  nodes: BlobNode[]
  raster: BlobRaster | null
  buildings: BlobBuilding[]
  water: BlobWater
  rails: BlobRail[]
  fields: BlobField[]
  extras: BlobExtra[]
  crossings: Int32Array
  peaks: BlobPeak[]
  places: BlobPlace[]
  churches: BlobChurch[]
  ground: BlobGroundLayer[]
}

export function emptyContent(cell: BlobCellId): BlobContent {
  return {
    meta: { cell, mvtOk: true, roadsOk: true, coarseOk: true, hiresQuarters: 0 },
    dem: null,
    ways: [],
    nodes: [],
    raster: null,
    buildings: [],
    water: { lakes: [], waterways: [], near: [] },
    rails: [],
    fields: [],
    extras: [],
    crossings: new Int32Array(0),
    peaks: [],
    places: [],
    churches: [],
    ground: [],
  }
}

// ---------------------------------------------------------------------------------------------------------
// Byte writer / reader
// ---------------------------------------------------------------------------------------------------------

class Writer {
  buf = new Uint8Array(1024)
  view = new DataView(this.buf.buffer)
  n = 0

  private need(k: number): void {
    if (this.n + k <= this.buf.length) return
    let size = this.buf.length * 2
    while (size < this.n + k) size *= 2
    const next = new Uint8Array(size)
    next.set(this.buf.subarray(0, this.n))
    this.buf = next
    this.view = new DataView(next.buffer)
  }

  u8(v: number): void {
    this.need(1)
    this.buf[this.n++] = v
  }

  u16(v: number): void {
    this.need(2)
    this.view.setUint16(this.n, v, true)
    this.n += 2
  }

  u32(v: number): void {
    this.need(4)
    this.view.setUint32(this.n, v, true)
    this.n += 4
  }

  f32(v: number): void {
    this.need(4)
    this.view.setFloat32(this.n, v, true)
    this.n += 4
  }

  f64(v: number): void {
    this.need(8)
    this.view.setFloat64(this.n, v, true)
    this.n += 8
  }

  /** Unsigned varint, any integer up to 2^53 */
  uv(v: number): void {
    if (!(v >= 0) || !Number.isInteger(v)) throw new BlobFormatError(`uv ${v}`)
    this.need(8)
    while (v >= 128) {
      this.buf[this.n++] = (v % 128) | 128
      v = Math.floor(v / 128)
    }
    this.buf[this.n++] = v
  }

  /** Signed varint (zigzag), any integer up to 2^52 */
  sv(v: number): void {
    if (!Number.isInteger(v)) throw new BlobFormatError(`sv ${v}`)
    this.uv(v >= 0 ? v * 2 : -v * 2 - 1)
  }

  bytes(b: Uint8Array): void {
    this.need(b.length)
    this.buf.set(b, this.n)
    this.n += b.length
  }

  done(): Uint8Array {
    return this.buf.slice(0, this.n)
  }
}

class Reader {
  n = 0
  readonly view: DataView
  readonly buf: Uint8Array
  readonly end: number
  constructor(buf: Uint8Array, start = 0, end = buf.length) {
    this.buf = buf
    this.end = end
    this.n = start
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }

  private check(k: number): void {
    if (this.n + k > this.end) throw new BlobFormatError('truncated section')
  }

  u8(): number {
    this.check(1)
    return this.buf[this.n++]
  }

  u16(): number {
    this.check(2)
    const v = this.view.getUint16(this.n, true)
    this.n += 2
    return v
  }

  u32(): number {
    this.check(4)
    const v = this.view.getUint32(this.n, true)
    this.n += 4
    return v
  }

  f32(): number {
    this.check(4)
    const v = this.view.getFloat32(this.n, true)
    this.n += 4
    return v
  }

  f64(): number {
    this.check(8)
    const v = this.view.getFloat64(this.n, true)
    this.n += 8
    return v
  }

  uv(): number {
    let v = 0
    let mul = 1
    for (;;) {
      this.check(1)
      const c = this.buf[this.n++]
      v += (c & 127) * mul
      if (c < 128) return v
      mul *= 128
      if (mul > 2 ** 56) throw new BlobFormatError('varint too long')
    }
  }

  sv(): number {
    const u = this.uv()
    return u % 2 === 0 ? u / 2 : -(u + 1) / 2
  }

  bytes(k: number): Uint8Array {
    this.check(k)
    const b = this.buf.subarray(this.n, this.n + k)
    this.n += k
    return b
  }
}

// ---------------------------------------------------------------------------------------------------------
// String table
// ---------------------------------------------------------------------------------------------------------

class Strings {
  readonly list: string[] = []
  private readonly index = new Map<string, number>()
  /** The id of a string, 0 for the empty string (never stored) */
  id(s: string): number {
    if (!s) return 0
    let i = this.index.get(s)
    if (i === undefined) {
      this.list.push(s)
      i = this.list.length
      this.index.set(s, i)
    }
    return i
  }
}

const utf8 = new TextEncoder()
const utf8d = new TextDecoder()

// ---------------------------------------------------------------------------------------------------------
// Small codecs
// ---------------------------------------------------------------------------------------------------------

/** Solved heights are stored in millimetres (a profile sample, a junction node, the DEM under a sample): the value a blob holds is Math.fround(mm / 1000) */
export const HEIGHT_MM = 1000
export function heightMm(v: number): number {
  return Math.round(v * HEIGHT_MM)
}
export function mmHeight(k: number): number {
  return Math.fround(k / HEIGHT_MM)
}
/** What a height becomes in a blob (the packer applies it so that content equals decode(encode(content))) */
export function quantHeight(v: number): number {
  return Number.isNaN(v) ? v : mmHeight(heightMm(v))
}

/** Points x, y (interleaved ints) as a count then zigzag deltas */
function putPts(w: Writer, p: Int32Array): void {
  w.uv(p.length / 2)
  let px = 0
  let py = 0
  for (let i = 0; i < p.length; i += 2) {
    w.sv(p[i] - px)
    w.sv(p[i + 1] - py)
    px = p[i]
    py = p[i + 1]
  }
}

function getPts(r: Reader): Int32Array {
  const n = r.uv()
  const p = new Int32Array(n * 2)
  let px = 0
  let py = 0
  for (let i = 0; i < n * 2; i += 2) {
    px += r.sv()
    py += r.sv()
    p[i] = px
    p[i + 1] = py
  }
  return p
}

/** Bytes as (value, run) pairs */
function putRle(w: Writer, a: Uint8Array): void {
  w.uv(a.length)
  let i = 0
  while (i < a.length) {
    const v = a[i]
    let j = i + 1
    while (j < a.length && a[j] === v) j++
    w.u8(v)
    w.uv(j - i)
    i = j
  }
}

function getRle(r: Reader, max: number): Uint8Array {
  const n = r.uv()
  if (n > max) throw new BlobFormatError('raster too large')
  const out = new Uint8Array(n)
  let i = 0
  while (i < n) {
    const v = r.u8()
    const run = r.uv()
    if (run === 0 || i + run > n) throw new BlobFormatError('bad run')
    out.fill(v, i, i + run)
    i += run
  }
  return out
}

/** Zigzag deltas of a u16 raster in row order (left neighbour) */
function putU16Delta(w: Writer, a: Uint16Array): void {
  w.uv(a.length)
  let p = 0
  for (let i = 0; i < a.length; i++) {
    w.sv(a[i] - p)
    p = a[i]
  }
}

function getU16Delta(r: Reader, max: number): Uint16Array {
  const n = r.uv()
  if (n > max) throw new BlobFormatError('raster too large')
  const a = new Uint16Array(n)
  let p = 0
  for (let i = 0; i < n; i++) {
    p += r.sv()
    a[i] = p
  }
  return a
}

// ---------------------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------------------

type Put = (w: Writer, s: Strings) => void

function putMeta(c: BlobContent): Put {
  return (w) => {
    const m = c.meta
    w.u8(m.cell.z)
    w.u32(m.cell.x)
    w.u32(m.cell.y)
    w.u8((m.mvtOk ? 1 : 0) | (m.roadsOk ? 2 : 0) | (m.coarseOk ? 4 : 0) | (m.hiresQuarters << 4))
  }
}

function getMeta(r: Reader): BlobMeta {
  const z = r.u8()
  const x = r.u32()
  const y = r.u32()
  const f = r.u8()
  return { cell: { z, x, y }, mvtOk: !!(f & 1), roadsOk: !!(f & 2), coarseOk: !!(f & 4), hiresQuarters: f >> 4 }
}

/** Gradient predictor (left + up - upleft); the residual is a zigzag varint */
function predict(q: Int32Array, w: number, x: number, y: number): number {
  if (y === 0) return x === 0 ? 0 : q[x - 1]
  if (x === 0) return q[(y - 1) * w]
  const a = q[y * w + x - 1]
  const b = q[(y - 1) * w + x]
  const c = q[(y - 1) * w + x - 1]
  // A no-data sample is not a height: do not predict from it
  if (a === DEM_NAN || b === DEM_NAN || c === DEM_NAN) return a !== DEM_NAN ? a : b !== DEM_NAN ? b : 0
  return a + b - c
}

function putDem(d: BlobDem): Put {
  return (w) => {
    w.u16(d.n)
    w.u8(d.margin)
    const side = d.n + 2 * d.margin + 1
    if (d.q.length !== side * side) throw new BlobFormatError('dem size')
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) w.sv(d.q[y * side + x] - predict(d.q, side, x, y))
  }
}

function* getDem(r: Reader): Generator<void, BlobDem> {
  const n = r.u16()
  const margin = r.u8()
  const side = n + 2 * margin + 1
  const q = new Int32Array(side * side)
  for (let y = 0; y < side; y++) {
    if (y && y % 16 === 0) yield
    for (let x = 0; x < side; x++) {
      const v = predict(q, side, x, y) + r.sv()
      if (v < DEM_NAN || v > 0x7fffffff) throw new BlobFormatError('dem value')
      q[y * side + x] = v
    }
  }
  return { n, margin, q }
}

function putWays(ways: BlobWay[]): Put {
  return (w, s) => {
    w.uv(ways.length)
    for (const a of ways) {
      w.uv(a.id)
      w.uv(s.id(a.k))
      w.uv(s.id(a.name))
      w.uv(s.id(a.ref))
      w.uv(s.id(a.surface))
      const hasLayer = !Number.isNaN(a.layer)
      w.u8((a.ow + 1) | (a.roundabout ? 4 : 0) | (a.br ? 8 : 0) | (a.tu ? 16 : 0) | (hasLayer ? 32 : 0) | (a.straight ? 64 : 0) | (a.dive ? 128 : 0))
      if (hasLayer) w.sv(a.layer)
      const n = a.lng.length
      w.uv(n)
      let pl = 0
      let pt = 0
      let po = 0
      for (let i = 0; i < n; i++) {
        w.sv(a.lng[i] - pl)
        w.sv(a.lat[i] - pt)
        // OSM ids: 0 = no id, else 1 + the zigzag of the delta from the previous id (kept apart from the delta chain)
        if (a.osm[i] === 0) w.uv(0)
        else {
          const d = a.osm[i] - po
          w.uv(1 + (d >= 0 ? d * 2 : -d * 2 - 1))
        }
        pl = a.lng[i]
        pt = a.lat[i]
        if (a.osm[i] !== 0) po = a.osm[i]
      }
      // The solved profile
      const m = a.y.length
      w.uv(m)
      if (m === 0) continue
      let py = 0
      for (let i = 0; i < m; i++) {
        const b = heightMm(a.y[i])
        w.sv(b - py)
        py = b
      }
      // kinds as runs
      let i = 0
      let runs = 0
      while (i < m) {
        let j = i + 1
        while (j < m && a.kind[j] === a.kind[i]) j++
        runs++
        i = j
      }
      w.uv(runs)
      i = 0
      while (i < m) {
        let j = i + 1
        while (j < m && a.kind[j] === a.kind[i]) j++
        w.u8(a.kind[i])
        w.uv(j - i)
        i = j
      }
      // raw DEM: a NaN mask when any, then the rest as zigzag deltas of the float bits from the profile sample's
      let nans = 0
      for (let k = 0; k < m; k++) if (Number.isNaN(a.raw[k])) nans++
      w.uv(nans)
      if (nans) for (let k = 0; k < m; k++) w.u8(Number.isNaN(a.raw[k]) ? 1 : 0)
      for (let k = 0; k < m; k++) {
        if (Number.isNaN(a.raw[k])) continue
        w.sv(heightMm(a.raw[k]) - heightMm(a.y[k]))
      }
    }
  }
}

function* getWays(r: Reader, s: string[]): Generator<void, BlobWay[]> {
  const str = (i: number) => (i === 0 ? '' : (s[i - 1] ?? ''))
  const n = r.uv()
  const out: BlobWay[] = []
  for (let k = 0; k < n; k++) {
    if (k && k % 48 === 0) yield
    const id = r.uv()
    const kk = str(r.uv())
    const name = str(r.uv())
    const ref = str(r.uv())
    const surface = str(r.uv())
    const f = r.u8()
    const layer = f & 32 ? r.sv() : NaN
    const nv = r.uv()
    const lng = new Int32Array(nv)
    const lat = new Int32Array(nv)
    const osm = new Float64Array(nv)
    let pl = 0
    let pt = 0
    let po = 0
    for (let i = 0; i < nv; i++) {
      pl += r.sv()
      pt += r.sv()
      const d = r.uv()
      lng[i] = pl
      lat[i] = pt
      if (d === 0) osm[i] = 0
      else {
        const z = d - 1
        po += z % 2 === 0 ? z / 2 : -(z + 1) / 2
        osm[i] = po
      }
    }
    const m = r.uv()
    const y = new Float32Array(m)
    const kind = new Uint8Array(m)
    const raw = new Float32Array(m)
    if (m > 0) {
      let py = 0
      for (let i = 0; i < m; i++) {
        py += r.sv()
        y[i] = mmHeight(py)
      }
      const runs = r.uv()
      let i = 0
      for (let q = 0; q < runs; q++) {
        const kd = r.u8()
        const run = r.uv()
        if (run === 0 || i + run > m) throw new BlobFormatError('bad kind run')
        kind.fill(kd, i, i + run)
        i += run
      }
      const nans = r.uv()
      const mask = nans ? r.bytes(m) : null
      for (let q = 0; q < m; q++) {
        if (mask && mask[q]) {
          raw[q] = NaN
          continue
        }
        raw[q] = mmHeight(heightMm(y[q]) + r.sv())
      }
    }
    out.push({ id, k: kk, name, ref, surface, ow: (f & 3) - 1, roundabout: !!(f & 4), br: !!(f & 8), tu: !!(f & 16), layer, osm, lng, lat, y, kind, straight: !!(f & 64), dive: !!(f & 128), raw })
  }
  return out
}

function putNodes(nodes: BlobNode[]): Put {
  return (w) => {
    w.uv(nodes.length)
    let p = 0
    for (const n of nodes) {
      if (n.id < p) throw new BlobFormatError('nodes must be sorted by id')
      w.uv(n.id - p)
      w.sv(heightMm(n.y))
      p = n.id
    }
  }
}

function* getNodes(r: Reader): Generator<void, BlobNode[]> {
  const n = r.uv()
  const out: BlobNode[] = []
  let p = 0
  for (let i = 0; i < n; i++) {
    if (i && i % 512 === 0) yield
    p += r.uv()
    out.push({ id: p, y: mmHeight(r.sv()) })
  }
  return out
}

function putRaster(ra: BlobRaster): Put {
  return (w) => {
    putRle(w, ra.own)
    w.uv(ra.near.length)
    for (const b of ra.near) {
      w.u8(b.dx + 1)
      w.u8(b.dy + 1)
      putRle(w, b.px)
    }
  }
}

function getRaster(r: Reader): BlobRaster {
  const own = getRle(r, RASTER_SIDE * RASTER_SIDE)
  const n = r.uv()
  const near: BlobRaster['near'] = []
  for (let i = 0; i < n; i++) {
    const dx = r.u8() - 1
    const dy = r.u8() - 1
    near.push({ dx, dy, px: getRle(r, RASTER_SIDE * RASTER_SIDE) })
  }
  return { own, near }
}

function putBuildings(list: BlobBuilding[]): Put {
  return (w) => {
    w.uv(list.length)
    // Rings are stored relative to their first point and the previous building's first point: a street's houses are near each other
    let px = 0
    let py = 0
    for (const b of list) {
      w.u8((b.tagged ? 1 : 0) | (b.height >= 0 ? 2 : 0))
      w.uv(Math.round(b.levels))
      if (b.height >= 0) w.uv(Math.round(b.height))
      w.sv(b.ring[0] - px)
      w.sv(b.ring[1] - py)
      px = b.ring[0]
      py = b.ring[1]
      const n = b.ring.length / 2
      w.uv(n)
      for (let i = 1; i < n; i++) {
        w.sv(b.ring[2 * i] - b.ring[2 * i - 2])
        w.sv(b.ring[2 * i + 1] - b.ring[2 * i - 1])
      }
    }
  }
}

function* getBuildings(r: Reader): Generator<void, BlobBuilding[]> {
  const n = r.uv()
  const out: BlobBuilding[] = []
  let px = 0
  let py = 0
  for (let k = 0; k < n; k++) {
    if (k && k % 96 === 0) yield
    const f = r.u8()
    const levels = r.uv()
    const height = f & 2 ? r.uv() : -1
    px += r.sv()
    py += r.sv()
    const m = r.uv()
    const ring = new Int32Array(m * 2)
    ring[0] = px
    ring[1] = py
    for (let i = 1; i < m; i++) {
      ring[2 * i] = ring[2 * i - 2] + r.sv()
      ring[2 * i + 1] = ring[2 * i - 1] + r.sv()
    }
    out.push({ ring, levels, height, tagged: !!(f & 1) })
  }
  return out
}

function putLake(w: Writer, l: BlobLake): void {
  w.uv(l.idx)
  w.u8((l.sea ? 1 : 0) | (l.intermittent ? 2 : 0))
  w.uv(l.rings.length)
  for (let i = 0; i < l.rings.length; i++) {
    putPts(w, l.rings[i])
    // cut flags as a bit set
    const n = l.cut[i].length
    const bytes = new Uint8Array(Math.ceil(n / 8))
    for (let k = 0; k < n; k++) if (l.cut[i][k]) bytes[k >> 3] |= 1 << (k & 7)
    w.bytes(bytes)
  }
}

function getLake(r: Reader, idx: number): BlobLake {
  const f = r.u8()
  const nr = r.uv()
  const rings: Int32Array[] = []
  const cut: Uint8Array[] = []
  for (let i = 0; i < nr; i++) {
    const p = getPts(r)
    rings.push(p)
    const n = p.length / 2
    const bytes = r.bytes(Math.ceil(n / 8))
    const c = new Uint8Array(n)
    for (let k = 0; k < n; k++) c[k] = (bytes[k >> 3] >> (k & 7)) & 1
    cut.push(c)
  }
  return { idx, sea: !!(f & 1), intermittent: !!(f & 2), rings, cut }
}

function putWater(wt: BlobWater): Put {
  return (w) => {
    w.uv(wt.lakes.length)
    for (const l of wt.lakes) putLake(w, l)
    w.uv(wt.near.length)
    for (const n of wt.near) {
      w.u8(n.dx + 1)
      w.u8(n.dy + 1)
      w.uv(n.lakes.length)
      for (const l of n.lakes) putLake(w, l)
    }
    w.uv(wt.waterways.length)
    for (const a of wt.waterways) {
      w.u8(a.intermittent ? 1 : 0)
      w.uv(a.width)
      putPts(w, a.pts)
    }
  }
}

function getWater(r: Reader): BlobWater {
  const lakes: BlobLake[] = []
  const nl = r.uv()
  for (let i = 0; i < nl; i++) lakes.push(getLake(r, r.uv()))
  const near: BlobWater['near'] = []
  const nn = r.uv()
  for (let q = 0; q < nn; q++) {
    const dx = r.u8() - 1
    const dy = r.u8() - 1
    const m = r.uv()
    const list: BlobLake[] = []
    for (let i = 0; i < m; i++) list.push(getLake(r, r.uv()))
    near.push({ dx, dy, lakes: list })
  }
  const nw = r.uv()
  const waterways: BlobWaterway[] = []
  for (let i = 0; i < nw; i++) {
    const f = r.u8()
    const width = r.uv()
    waterways.push({ intermittent: !!(f & 1), width, pts: getPts(r) })
  }
  return { lakes, near, waterways }
}

function putRails(list: BlobRail[]): Put {
  return (w) => {
    w.uv(list.length)
    for (const a of list) {
      w.u8((a.narrow ? 1 : 0) | (a.bridge ? 2 : 0) | (a.tunnel ? 4 : 0))
      putPts(w, a.pts)
    }
  }
}

function* getRails(r: Reader): Generator<void, BlobRail[]> {
  const n = r.uv()
  const out: BlobRail[] = []
  for (let i = 0; i < n; i++) {
    if (i && i % 128 === 0) yield
    const f = r.u8()
    out.push({ narrow: !!(f & 1), bridge: !!(f & 2), tunnel: !!(f & 4), pts: getPts(r) })
  }
  return out
}

function putFields(list: BlobField[]): Put {
  return (w) => {
    w.uv(list.length)
    for (const f of list) {
      w.u8(f.kind)
      putPts(w, f.ring)
      w.uv(f.holes.length)
      for (const h of f.holes) putPts(w, h)
    }
  }
}

function* getFields(r: Reader): Generator<void, BlobField[]> {
  const n = r.uv()
  const out: BlobField[] = []
  for (let i = 0; i < n; i++) {
    if (i && i % 64 === 0) yield
    const kind = r.u8()
    const ring = getPts(r)
    const nh = r.uv()
    const holes: Int32Array[] = []
    for (let k = 0; k < nh; k++) holes.push(getPts(r))
    out.push({ kind, ring, holes })
  }
  return out
}

function putExtras(list: BlobExtra[]): Put {
  return (w, s) => {
    w.uv(list.length)
    let pl = 0
    let pt = 0
    for (const e of list) {
      w.uv(s.id(e.kind))
      w.uv(s.id(e.id))
      w.u8(e.point ? 1 : e.line ? 2 : 0)
      if (e.point) {
        w.sv(e.point[0] - pl)
        w.sv(e.point[1] - pt)
        pl = e.point[0]
        pt = e.point[1]
      } else if (e.line) {
        const n = e.line.length / 2
        w.uv(n)
        for (let i = 0; i < n; i++) {
          w.sv(e.line[2 * i] - pl)
          w.sv(e.line[2 * i + 1] - pt)
          pl = e.line[2 * i]
          pt = e.line[2 * i + 1]
        }
      }
      w.uv(e.tags.length)
      for (const [k, v] of e.tags) {
        w.uv(s.id(k))
        w.uv(s.id(v))
      }
    }
  }
}

function* getExtras(r: Reader, s: string[]): Generator<void, BlobExtra[]> {
  const str = (i: number) => (i === 0 ? '' : (s[i - 1] ?? ''))
  const n = r.uv()
  const out: BlobExtra[] = []
  let pl = 0
  let pt = 0
  for (let i = 0; i < n; i++) {
    if (i && i % 96 === 0) yield
    const kind = str(r.uv())
    const id = str(r.uv())
    const g = r.u8()
    let point: [number, number] | null = null
    let line: Int32Array | null = null
    if (g === 1) {
      pl += r.sv()
      pt += r.sv()
      point = [pl, pt]
    } else if (g === 2) {
      const m = r.uv()
      line = new Int32Array(m * 2)
      for (let k = 0; k < m; k++) {
        pl += r.sv()
        pt += r.sv()
        line[2 * k] = pl
        line[2 * k + 1] = pt
      }
    }
    const nt = r.uv()
    const tags: Array<[string, string]> = []
    for (let k = 0; k < nt; k++) tags.push([str(r.uv()), str(r.uv())])
    out.push({ kind, id, point, line, tags })
  }
  return out
}

function putCrossings(c: Int32Array): Put {
  return (w) => putPts(w, c)
}

function putPeaks(list: BlobPeak[]): Put {
  return (w, s) => {
    w.uv(list.length)
    for (const p of list) {
      w.sv(p.x)
      w.sv(p.y)
      w.uv(s.id(p.name))
      w.u8(p.cls | (p.ele === null ? 4 : 0))
      if (p.ele !== null) w.sv(Math.round(p.ele * 10))
    }
  }
}

function getPeaks(r: Reader, s: string[]): BlobPeak[] {
  const n = r.uv()
  const out: BlobPeak[] = []
  for (let i = 0; i < n; i++) {
    const x = r.sv()
    const y = r.sv()
    const sid = r.uv()
    const f = r.u8()
    const ele = f & 4 ? null : r.sv() / 10
    out.push({ x, y, name: sid === 0 ? '' : (s[sid - 1] ?? ''), ele, cls: f & 3 })
  }
  return out
}

function putNamed(list: Array<{ x: number; y: number; name: string; cls?: number }>, withCls: boolean): Put {
  return (w, s) => {
    w.uv(list.length)
    for (const p of list) {
      w.sv(p.x)
      w.sv(p.y)
      w.uv(s.id(p.name))
      if (withCls) w.u8(p.cls ?? 0)
    }
  }
}

function getNamed(r: Reader, s: string[], withCls: boolean): Array<{ x: number; y: number; name: string; cls: number }> {
  const n = r.uv()
  const out: Array<{ x: number; y: number; name: string; cls: number }> = []
  for (let i = 0; i < n; i++) {
    const x = r.sv()
    const y = r.sv()
    const sid = r.uv()
    out.push({ x, y, name: sid === 0 ? '' : (s[sid - 1] ?? ''), cls: withCls ? r.u8() : 0 })
  }
  return out
}

function putGround(list: BlobGroundLayer[]): Put {
  return (w, s) => {
    w.uv(list.length)
    for (const g of list) {
      w.u8(g.kind)
      w.f64(g.west)
      w.f64(g.north)
      w.f64(g.dLng)
      w.f64(g.dLat)
      w.u16(g.x0)
      w.u16(g.y0)
      w.u16(g.w)
      w.u16(g.h)
      w.u16(g.res)
      w.uv(g.classes.length)
      for (const c of g.classes) w.uv(s.id(c))
      if (g.rgb) putU16Delta(w, g.rgb)
      else putRle(w, g.cls ?? new Uint8Array(0))
      if (g.satRef) {
        w.u8(1)
        for (const v of g.satRef) w.f64(v)
      } else w.u8(0)
    }
  }
}

function getGround(r: Reader, s: string[]): BlobGroundLayer[] {
  const n = r.uv()
  const out: BlobGroundLayer[] = []
  for (let i = 0; i < n; i++) {
    const kind = r.u8()
    const west = r.f64()
    const north = r.f64()
    const dLng = r.f64()
    const dLat = r.f64()
    const x0 = r.u16()
    const y0 = r.u16()
    const w = r.u16()
    const h = r.u16()
    const res = r.u16()
    const nc = r.uv()
    const classes: string[] = []
    for (let k = 0; k < nc; k++) {
      const sid = r.uv()
      classes.push(sid === 0 ? '' : (s[sid - 1] ?? ''))
    }
    let cls: Uint8Array | null = null
    let rgb: Uint16Array | null = null
    if (kind === 4) rgb = getU16Delta(r, 1 << 22)
    else cls = getRle(r, 1 << 22)
    let satRef: BlobGroundLayer['satRef'] = null
    if (r.u8()) satRef = [r.f64(), r.f64(), r.f64(), r.f64()]
    out.push({ kind, west, north, dLng, dLat, x0, y0, w, h, res, classes, cls, rgb, satRef })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------
// Encode / decode
// ---------------------------------------------------------------------------------------------------------

/** The blob of a cell's content. Sections with nothing in them are left out; their decoders return the empty value */
export function encodeBlob(c: BlobContent): Uint8Array {
  const strings = new Strings()
  const parts: Array<{ id: number; put: Put }> = [{ id: SECTION.META, put: putMeta(c) }]
  if (c.dem) parts.push({ id: SECTION.DEM, put: putDem(c.dem) })
  if (c.ways.length) parts.push({ id: SECTION.WAYS, put: putWays(c.ways) })
  if (c.nodes.length) parts.push({ id: SECTION.NODES, put: putNodes(c.nodes) })
  if (c.raster) parts.push({ id: SECTION.RASTER, put: putRaster(c.raster) })
  if (c.buildings.length) parts.push({ id: SECTION.BUILDINGS, put: putBuildings(c.buildings) })
  if (c.water.lakes.length || c.water.waterways.length || c.water.near.length) parts.push({ id: SECTION.WATER, put: putWater(c.water) })
  if (c.rails.length) parts.push({ id: SECTION.RAILS, put: putRails(c.rails) })
  if (c.extras.length) parts.push({ id: SECTION.EXTRAS, put: putExtras(c.extras) })
  if (c.crossings.length) parts.push({ id: SECTION.CROSSINGS, put: putCrossings(c.crossings) })
  if (c.peaks.length) parts.push({ id: SECTION.PEAKS, put: putPeaks(c.peaks) })
  if (c.places.length) parts.push({ id: SECTION.PLACES, put: putNamed(c.places, true) })
  if (c.ground.length) parts.push({ id: SECTION.GROUND, put: putGround(c.ground) })
  if (c.fields.length) parts.push({ id: SECTION.FIELDS, put: putFields(c.fields) })
  if (c.churches.length) parts.push({ id: SECTION.CHURCHES, put: putNamed(c.churches, false) })
  const bodies: Array<{ id: number; bytes: Uint8Array }> = parts.map((p) => {
    const w = new Writer()
    p.put(w, strings)
    return { id: p.id, bytes: w.done() }
  })
  if (strings.list.length) {
    const w = new Writer()
    w.uv(strings.list.length)
    for (const s of strings.list) {
      const b = utf8.encode(s)
      w.uv(b.length)
      w.bytes(b)
    }
    bodies.push({ id: SECTION.STRINGS, bytes: w.done() })
  }
  bodies.sort((a, b) => a.id - b.id)
  const head = 8 + bodies.length * 10
  let total = head
  for (const b of bodies) total += b.bytes.length
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, BLOB_MAGIC, true)
  dv.setUint16(4, BLOB_VERSION, true)
  dv.setUint16(6, bodies.length, true)
  let at = head
  bodies.forEach((b, i) => {
    dv.setUint16(8 + i * 10, b.id, true)
    dv.setUint32(10 + i * 10, at, true)
    dv.setUint32(14 + i * 10, b.bytes.length, true)
    out.set(b.bytes, at)
    at += b.bytes.length
  })
  return out
}

export interface BlobSections {
  version: number
  /** id -> [offset, length] of every section in the table, known or not */
  table: Map<number, [number, number]>
}

/** The header and section table of a blob (no section is decoded) */
export function readTable(bytes: Uint8Array): BlobSections {
  if (bytes.length < 8) throw new BlobFormatError('too short')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== BLOB_MAGIC) throw new BlobFormatError('bad magic')
  const version = dv.getUint16(4, true)
  if (version < BLOB_VERSION) throw new BlobFormatError(`blob version ${version} is older than this decoder (${BLOB_VERSION}): bake it again`)
  if (version > BLOB_VERSION) throw new BlobFormatError(`blob version ${version} is newer than this decoder (${BLOB_VERSION})`)
  const n = dv.getUint16(6, true)
  if (8 + n * 10 > bytes.length) throw new BlobFormatError('truncated table')
  const table = new Map<number, [number, number]>()
  for (let i = 0; i < n; i++) {
    const id = dv.getUint16(8 + i * 10, true)
    const off = dv.getUint32(10 + i * 10, true)
    const len = dv.getUint32(14 + i * 10, true)
    if (off + len > bytes.length) throw new BlobFormatError(`section ${id} runs past the end`)
    table.set(id, [off, len])
  }
  return { version, table }
}

function readStrings(bytes: Uint8Array, t: BlobSections): string[] {
  const e = t.table.get(SECTION.STRINGS)
  if (!e) return []
  const r = new Reader(bytes, e[0], e[0] + e[1])
  const n = r.uv()
  const out: string[] = []
  for (let i = 0; i < n; i++) out.push(utf8d.decode(r.bytes(r.uv())))
  return out
}

/** The ids of the sections a decode of `only` needs read besides themselves */
export type SectionList = readonly number[]

/**
 * Decode a blob (all sections, or only the listed ones: the rest come back empty). A section id this decoder does not
 * know is skipped; so is a known section whose length is zero
 */
export function decodeBlob(bytes: Uint8Array, only?: SectionList): BlobContent {
  const work = decodeBlobSteps(bytes, only)
  let step = work.next()
  while (!step.done) step = work.next()
  return step.value
}

/** Same format as the bake and worker. A dense city can decode directly in
 * short slices without cloning tens of thousands of typed arrays at once. */
export function* decodeBlobSteps(bytes: Uint8Array, only?: SectionList): Generator<void, BlobContent> {
  const t = readTable(bytes)
  const want = (id: number) => (!only || only.includes(id)) && t.table.has(id)
  const reader = (id: number) => {
    const e = t.table.get(id)!
    return new Reader(bytes, e[0], e[0] + e[1])
  }
  const metaE = t.table.get(SECTION.META)
  if (!metaE) throw new BlobFormatError('no META section')
  const meta = getMeta(reader(SECTION.META))
  const c = emptyContent(meta.cell)
  c.meta = meta
  const needsStrings = [SECTION.WAYS, SECTION.EXTRAS, SECTION.PEAKS, SECTION.PLACES, SECTION.GROUND, SECTION.CHURCHES].some(want)
  const s = needsStrings ? readStrings(bytes, t) : []
  if (want(SECTION.DEM)) c.dem = yield* getDem(reader(SECTION.DEM))
  if (want(SECTION.WAYS)) c.ways = yield* getWays(reader(SECTION.WAYS), s)
  if (want(SECTION.NODES)) c.nodes = yield* getNodes(reader(SECTION.NODES))
  if (want(SECTION.RASTER)) c.raster = getRaster(reader(SECTION.RASTER))
  if (want(SECTION.BUILDINGS)) c.buildings = yield* getBuildings(reader(SECTION.BUILDINGS))
  if (want(SECTION.WATER)) c.water = getWater(reader(SECTION.WATER))
  if (want(SECTION.RAILS)) c.rails = yield* getRails(reader(SECTION.RAILS))
  if (want(SECTION.EXTRAS)) c.extras = yield* getExtras(reader(SECTION.EXTRAS), s)
  if (want(SECTION.CROSSINGS)) c.crossings = getPts(reader(SECTION.CROSSINGS))
  if (want(SECTION.PEAKS)) c.peaks = getPeaks(reader(SECTION.PEAKS), s)
  if (want(SECTION.PLACES)) c.places = getNamed(reader(SECTION.PLACES), s, true).map((p) => ({ x: p.x, y: p.y, name: p.name, cls: p.cls }))
  if (want(SECTION.GROUND)) c.ground = getGround(reader(SECTION.GROUND), s)
  if (want(SECTION.FIELDS)) c.fields = yield* getFields(reader(SECTION.FIELDS))
  if (want(SECTION.CHURCHES)) c.churches = getNamed(reader(SECTION.CHURCHES), s, false).map((p) => ({ x: p.x, y: p.y, name: p.name }))
  return c
}

// ---------------------------------------------------------------------------------------------------------
// Helpers shared by the packers (bake) and the client
// ---------------------------------------------------------------------------------------------------------

export function demQuant(h: number): number {
  if (!Number.isFinite(h)) return DEM_NAN
  return Math.max(-0x3fffffff, Math.min(0x3fffffff, Math.round(h / DEM_STEP_M)))
}

export function demValue(q: number): number {
  return q * DEM_STEP_M
}

/** The pixels of a neighbour's raster that border a cell, `dx`, `dy` from it: the BAND_PX nearest rows / columns (a corner: a BAND_PX square), full side-long strips otherwise, as a full-size array the rest of which is zero */
export function bandMask(dx: number, dy: number): { x0: number; x1: number; y0: number; y1: number } {
  const S = RASTER_SIDE
  // The neighbour on the east (dx 1) is read at its west columns, and so on
  const rng = (d: number) => (d < 0 ? [S - BAND_PX, S] : d > 0 ? [0, BAND_PX] : [0, S])
  const [x0, x1] = rng(dx)
  const [y0, y1] = rng(dy)
  return { x0, x1, y0, y1 }
}

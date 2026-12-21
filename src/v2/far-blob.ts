// World v2 far blob (job J16 phase 2): what the far rings read for ONE z10 cell as one little-endian binary, so the first view
// asks the server once per z10 cell instead of a Terrarium tile, a built-up box and a landcover box (the last two are cold
// COG reads on the backend and wait out a 10 a minute limit). Plain DataView and TypedArrays, no imports: the bake tool packs it,
// the client unpacks it, the backend only stores and serves the bytes (GET /v1/world/cells/10/x/y.bin).
//
//   header    magic 'W2FB' (u32), version u8, section mask u8 (bit 0 DEM, bit 1 BUILT, bit 2 LAND), z u8, x u32, y u32
//   DEM       n u16 (256), then n*n heights in HALF metres: zigzag varint of the difference to the pixel on the left
//             (the first pixel of a row against the first pixel of the row above); sea and holes are 0
//   BUILT     the backend's /built-up answer, bytes as shipped: west north dLng dLat f64, w h res u16, heightUnitM f32,
//             then frac and hgt RLE streams (u32 length each)
//   LAND      the /landcover answer: west north dLng dLat f64, w h res u16, then the RLE stream (u32 length)
// The RLE streams are the backend's own (value u8, varint run), so the client's decoders read them unchanged.

export const FAR_MAGIC = 0x42463257 // 'W2FB' read little-endian
/** Bump when the layout changes; a client that reads another version treats the cell as not baked */
export const FAR_BLOB_VERSION = 1
export const FAR_ZOOM = 10
export const FAR_DEM_N = 256

export class FarBlobError extends Error {}

export interface FarGridMeta {
  west: number
  north: number
  dLng: number
  dLat: number
  w: number
  h: number
  res: number
}

export interface FarBuilt extends FarGridMeta {
  heightUnitM: number
  frac: Uint8Array
  hgt: Uint8Array
}

export interface FarLand extends FarGridMeta {
  rle: Uint8Array
}

export interface FarBlob {
  z: number
  x: number
  y: number
  /** Heights in half metres, n*n row by row; null = no DEM section */
  dem: Int16Array | null
  built: FarBuilt | null
  land: FarLand | null
}

const HEADER = 4 + 1 + 1 + 1 + 4 + 4

class W {
  buf = new Uint8Array(4096)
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
  varint(v: number): void {
    let u = v >>> 0
    while (u > 127) {
      this.u8((u & 127) | 128)
      u >>>= 7
    }
    this.u8(u)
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

class R {
  readonly view: DataView
  readonly buf: Uint8Array
  p = 0
  constructor(buf: Uint8Array) {
    this.buf = buf
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  private need(k: number): void {
    if (this.p + k > this.buf.length) throw new FarBlobError('far blob: truncated')
  }
  u8(): number {
    this.need(1)
    return this.buf[this.p++]
  }
  u16(): number {
    this.need(2)
    const v = this.view.getUint16(this.p, true)
    this.p += 2
    return v
  }
  u32(): number {
    this.need(4)
    const v = this.view.getUint32(this.p, true)
    this.p += 4
    return v
  }
  f32(): number {
    this.need(4)
    const v = this.view.getFloat32(this.p, true)
    this.p += 4
    return v
  }
  f64(): number {
    this.need(8)
    const v = this.view.getFloat64(this.p, true)
    this.p += 8
    return v
  }
  varint(): number {
    let v = 0
    let shift = 0
    for (;;) {
      const c = this.u8()
      v |= (c & 127) << shift
      if (c < 128) break
      shift += 7
      if (shift > 28) throw new FarBlobError('far blob: bad varint')
    }
    return v >>> 0
  }
  bytes(n: number): Uint8Array {
    this.need(n)
    const out = this.buf.slice(this.p, this.p + n)
    this.p += n
    return out
  }
}

const zig = (v: number) => ((v << 1) ^ (v >> 31)) >>> 0
const unzig = (u: number) => (u >>> 1) ^ -(u & 1)

function putMeta(w: W, m: FarGridMeta): void {
  w.f64(m.west)
  w.f64(m.north)
  w.f64(m.dLng)
  w.f64(m.dLat)
  w.u16(m.w)
  w.u16(m.h)
  w.u16(m.res)
}

function getMeta(r: R): FarGridMeta {
  const west = r.f64()
  const north = r.f64()
  const dLng = r.f64()
  const dLat = r.f64()
  const w = r.u16()
  const h = r.u16()
  const res = r.u16()
  if (!(w > 0 && h > 0 && dLng > 0 && dLat > 0) || w * h > 40_000_000) throw new FarBlobError('far blob: bad grid')
  return { west, north, dLng, dLat, w, h, res }
}

export function encodeFarBlob(b: FarBlob): Uint8Array {
  const w = new W()
  w.u32(FAR_MAGIC)
  w.u8(FAR_BLOB_VERSION)
  w.u8((b.dem ? 1 : 0) | (b.built ? 2 : 0) | (b.land ? 4 : 0))
  w.u8(b.z)
  w.u32(b.x)
  w.u32(b.y)
  if (b.dem) {
    const n = FAR_DEM_N
    if (b.dem.length !== n * n) throw new FarBlobError('far blob: dem size')
    w.u16(n)
    for (let j = 0; j < n; j++) {
      let prev = j ? b.dem[(j - 1) * n] : 0
      for (let i = 0; i < n; i++) {
        const v = b.dem[j * n + i]
        w.varint(zig(v - prev))
        prev = v
      }
    }
  }
  if (b.built) {
    putMeta(w, b.built)
    w.f32(b.built.heightUnitM)
    w.u32(b.built.frac.length)
    w.bytes(b.built.frac)
    w.u32(b.built.hgt.length)
    w.bytes(b.built.hgt)
  }
  if (b.land) {
    putMeta(w, b.land)
    w.u32(b.land.rle.length)
    w.bytes(b.land.rle)
  }
  return w.done()
}

export function decodeFarBlob(bytes: Uint8Array): FarBlob {
  if (bytes.length < HEADER) throw new FarBlobError('far blob: too short')
  const r = new R(bytes)
  if (r.u32() !== FAR_MAGIC) throw new FarBlobError('far blob: bad magic')
  const version = r.u8()
  if (version !== FAR_BLOB_VERSION) throw new FarBlobError(`far blob: version ${version}`)
  const mask = r.u8()
  const z = r.u8()
  const x = r.u32()
  const y = r.u32()
  let dem: Int16Array | null = null
  let built: FarBuilt | null = null
  let land: FarLand | null = null
  if (mask & 1) {
    const n = r.u16()
    if (n !== FAR_DEM_N) throw new FarBlobError('far blob: dem size')
    dem = new Int16Array(n * n)
    for (let j = 0; j < n; j++) {
      let prev = j ? dem[(j - 1) * n] : 0
      for (let i = 0; i < n; i++) {
        prev += unzig(r.varint())
        dem[j * n + i] = prev
      }
    }
  }
  if (mask & 2) {
    const m = getMeta(r)
    const heightUnitM = r.f32()
    const frac = r.bytes(r.u32())
    const hgt = r.bytes(r.u32())
    built = { ...m, heightUnitM, frac, hgt }
  }
  if (mask & 4) {
    const m = getMeta(r)
    land = { ...m, rle: r.bytes(r.u32()) }
  }
  return { z, x, y, dem, built, land }
}

/** Half-metre heights of a Terrarium tile's RGBA pixels (metres = R*256 + G + B/256 - 32768); clamped to what an Int16 of half metres holds */
export function demOfTerrarium(px: Uint8ClampedArray | Uint8Array): Int16Array {
  const n = FAR_DEM_N
  const out = new Int16Array(n * n)
  for (let i = 0; i < n * n; i++) {
    const h = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768
    out[i] = Math.max(-16384, Math.min(16383, Math.round(h * 2)))
  }
  return out
}

/** Terrarium RGBA pixels of half-metre heights (what FarDem and sampleHeight read) */
export function terrariumOfDem(dem: Int16Array): Uint8ClampedArray {
  const n = FAR_DEM_N
  const px = new Uint8ClampedArray(n * n * 4)
  for (let i = 0; i < n * n; i++) {
    const v = Math.round((dem[i] / 2 + 32768) * 256)
    px[i * 4] = v >> 16
    px[i * 4 + 1] = (v >> 8) & 255
    px[i * 4 + 2] = v & 255
    px[i * 4 + 3] = 255
  }
  return px
}

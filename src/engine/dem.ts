// Route Check: the heights of a line we didn't route (a dropped GPX or FIT file), measured in
// the browser from the Terrarium elevation tiles the map already draws its hillshade and 3D
// with. Zero load on our backend, our BRouter or brouter.de.
//
// One elevation source per route: a checked file's line takes these heights everywhere (card,
// profile, climbs, roadbook, FIT) and the file's own <ele> is never mixed in. It is all or
// nothing: one tile that doesn't load and the whole measurement fails (the caller then keeps
// the file's own heights, labelled as such).
//
// Zoom 12 (a pixel is about 27 m at 45° N), bilinear sampling, then a triangular average along
// the road over DEM_SMOOTH_M either side, so the one gain rule (lib/elevation-gain, 5 m dead
// band) reads a checked file the way it reads a routed line. Raw tile heights wobble at
// hairpins and along cliffs (+12% on the Alpe d'Huez, +16% on the Girona coast); with the
// average, the six captured routes land within -2.8%..+3.9% of BRouter's filtered ascend on
// the same line, and z13 tiles change nothing (test-fixtures/dem-elevation, docs in
// dem-elevation.test.ts).

/** Tile zoom the heights are read at */
export const DEM_ZOOM = 12
/** Terrarium tiles are 256 px */
export const DEM_TILE_PX = 256
/**
 * A line needing more tiles than this is not measured (about 500 km of winding road at z12,
 * ~10 MB of tiles): the phone's data plan and the public tile bucket come first
 */
export const DEM_MAX_TILES = 120
/** Longer segments get points every this many metres, so a sparse file's climbs are measured */
export const DEM_STEP_M = 100
/** Half-width (m) of the triangular average along the road: calibrated, see the header */
export const DEM_SMOOTH_M = 150
/** Tiles asked for at once */
const DEM_CONCURRENCY = 6
/** The whole measurement gives up after this long */
export const DEM_TIMEOUT_MS = 15000

/** RGBA pixels of one 256 x 256 tile, row by row */
export type TilePixels = Uint8ClampedArray

export interface TileKey {
  z: number
  x: number
  y: number
}

export type DemFailure = 'tiles' | 'too-long'
export type DemResult = { ok: true; elevations: number[] } | { ok: false; reason: DemFailure }

/** Terrarium encoding: (R * 256 + G + B / 256) - 32768 metres */
export function terrariumHeight(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768
}

/** Web Mercator pixel position of a point at zoom z (whole world = 2^z * 256 px) */
export function worldPixel(lng: number, lat: number, z: number): { x: number; y: number } {
  const size = DEM_TILE_PX * 2 ** z
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat))
  const s = Math.sin((clamped * Math.PI) / 180)
  return {
    x: ((lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size,
  }
}

const tileId = (z: number, x: number, y: number) => `${z}/${x}/${y}`

/** The four pixels a bilinear sample reads (pixel centres at +0.5) and their weights */
function corners(lng: number, lat: number, z: number) {
  const p = worldPixel(lng, lat, z)
  const fx = p.x - 0.5
  const fy = p.y - 0.5
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const max = DEM_TILE_PX * 2 ** z - 1
  const cx = (v: number) => ((v % (max + 1)) + max + 1) % (max + 1)
  const cy = (v: number) => Math.max(0, Math.min(max, v))
  return {
    xs: [cx(x0), cx(x0 + 1)],
    ys: [cy(y0), cy(y0 + 1)],
    tx: fx - x0,
    ty: fy - y0,
  }
}

/** Every tile the samples of these points read, in first-use order */
export function tilesForLine(coords: readonly [number, number][], z = DEM_ZOOM): TileKey[] {
  const seen = new Set<string>()
  const out: TileKey[] = []
  for (const [lng, lat] of coords) {
    const { xs, ys } = corners(lng, lat, z)
    for (const px of xs) {
      for (const py of ys) {
        const x = Math.floor(px / DEM_TILE_PX)
        const y = Math.floor(py / DEM_TILE_PX)
        const id = tileId(z, x, y)
        if (seen.has(id)) continue
        seen.add(id)
        out.push({ z, x, y })
      }
    }
  }
  return out
}

/** Height at a point, bilinear between the four nearest pixel centres; null when a tile is missing */
export function sampleHeight(lng: number, lat: number, z: number, tile: (id: string) => TilePixels | undefined): number | null {
  const { xs, ys, tx, ty } = corners(lng, lat, z)
  const h = (px: number, py: number): number | null => {
    const pixels = tile(tileId(z, Math.floor(px / DEM_TILE_PX), Math.floor(py / DEM_TILE_PX)))
    if (!pixels) return null
    const i = ((py % DEM_TILE_PX) * DEM_TILE_PX + (px % DEM_TILE_PX)) * 4
    return terrariumHeight(pixels[i], pixels[i + 1], pixels[i + 2])
  }
  const a = h(xs[0], ys[0])
  const b = h(xs[1], ys[0])
  const c = h(xs[0], ys[1])
  const d = h(xs[1], ys[1])
  if (a === null || b === null || c === null || d === null) return null
  const top = a + (b - a) * tx
  const bottom = c + (d - c) * tx
  return top + (bottom - top) * ty
}

const EARTH_R = 6371008.8

function metres(a: readonly [number, number], b: readonly [number, number]): number {
  const toRad = Math.PI / 180
  const dLat = (b[1] - a[1]) * toRad
  const dLng = (b[0] - a[0]) * toRad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)))
}

/**
 * The line with a point every DEM_STEP_M at most on longer segments (straight between the
 * file's own points, so the line is the same line), and for each new point the index of the
 * file point it follows. A dense file (every point closer than the step) comes back as is
 */
export function densifyLine(coords: readonly [number, number][], step = DEM_STEP_M): { coords: [number, number][]; from: number[] } {
  const out: [number, number][] = []
  const from: number[] = []
  for (let i = 0; i < coords.length; i++) {
    const p = coords[i]
    if (i > 0) {
      const q = coords[i - 1]
      const d = metres(q, p)
      const pieces = Math.ceil(d / step)
      for (let k = 1; k < pieces; k++) {
        const f = k / pieces
        out.push([q[0] + (p[0] - q[0]) * f, q[1] + (p[1] - q[1]) * f])
        from.push(i - 1)
      }
    }
    out.push([p[0], p[1]])
    from.push(i)
  }
  return { coords: out, from }
}

/** Fetch and decode one tile; null when it can't be read as a full Terrarium tile */
export type TileFetcher = (key: TileKey, signal: AbortSignal) => Promise<TilePixels | null>

/**
 * Heights for every point of the line, all from the tiles or none: a tile that fails, a line
 * over DEM_MAX_TILES or the timeout give a failure with its reason
 */
export async function measureLine(
  coords: readonly [number, number][],
  fetchTile: TileFetcher,
  { z = DEM_ZOOM, maxTiles = DEM_MAX_TILES, timeoutMs = DEM_TIMEOUT_MS, signal }: { z?: number; maxTiles?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<DemResult> {
  if (coords.length === 0) return { ok: false, reason: 'tiles' }
  const keys = tilesForLine(coords, z)
  if (keys.length > maxTiles) return { ok: false, reason: 'too-long' }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const onAbort = () => ctrl.abort()
  signal?.addEventListener('abort', onAbort)
  const tiles = new Map<string, TilePixels>()
  let failed = false
  let next = 0
  const worker = async () => {
    while (!failed && !ctrl.signal.aborted && next < keys.length) {
      const key = keys[next++]
      let pixels: TilePixels | null = null
      try {
        pixels = await fetchTile(key, ctrl.signal)
      } catch {
        pixels = null
      }
      if (!pixels) {
        failed = true
        ctrl.abort()
        return
      }
      tiles.set(tileId(key.z, key.x, key.y), pixels)
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(DEM_CONCURRENCY, keys.length) }, worker))
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  if (failed || tiles.size < keys.length) return { ok: false, reason: 'tiles' }
  const raw: number[] = []
  for (const [lng, lat] of coords) {
    const h = sampleHeight(lng, lat, z, (id) => tiles.get(id))
    if (h === null || !Number.isFinite(h)) return { ok: false, reason: 'tiles' }
    raw.push(h)
  }
  const elevations = smoothAlong(cumulativeMetres(coords), raw).map((h) => Math.round(h * 10) / 10)
  return { ok: true, elevations }
}

/** Distance from the first point to each point, metres */
export function cumulativeMetres(coords: readonly [number, number][]): number[] {
  const out: number[] = []
  let d = 0
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) d += metres(coords[i - 1], coords[i])
    out.push(d)
  }
  return out
}

/**
 * Triangular average of the heights along the road: each point weighs 1 at itself, down to 0
 * at `half` metres away. The ends average over what there is
 */
export function smoothAlong(distance: readonly number[], heights: readonly number[], half = DEM_SMOOTH_M): number[] {
  if (half <= 0) return [...heights]
  const out: number[] = []
  let lo = 0
  let hi = 0
  for (let i = 0; i < heights.length; i++) {
    while (distance[lo] < distance[i] - half) lo++
    while (hi + 1 < heights.length && distance[hi + 1] <= distance[i] + half) hi++
    let sw = 0
    let s = 0
    for (let k = lo; k <= hi; k++) {
      const w = 1 - Math.abs(distance[k] - distance[i]) / half
      if (w <= 0) continue
      sw += w
      s += w * heights[k]
    }
    out.push(sw > 0 ? s / sw : heights[i])
  }
  return out
}

/** True when every pixel is opaque: a Terrarium tile is RGB; a stub or a broken image isn't */
export function isFullTile(pixels: TilePixels, width: number, height: number): boolean {
  if (width !== DEM_TILE_PX || height !== DEM_TILE_PX || pixels.length !== DEM_TILE_PX * DEM_TILE_PX * 4) return false
  for (let i = 3; i < pixels.length; i += 4 * 97) if (pixels[i] !== 255) return false
  return pixels[pixels.length - 1] === 255
}

/** Browser fetcher: the tile URL template ({z}/{x}/{y}), decoded on a canvas without colour management */
export function browserTileFetcher(template: string): TileFetcher {
  return async ({ z, x, y }, signal) => {
    const url = template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
    const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit' })
    if (!res.ok) return null
    const blob = await res.blob()
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
    try {
      if (bitmap.width !== DEM_TILE_PX || bitmap.height !== DEM_TILE_PX) return null
      const canvas = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(DEM_TILE_PX, DEM_TILE_PX)
        : Object.assign(document.createElement('canvas'), { width: DEM_TILE_PX, height: DEM_TILE_PX })
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
      if (!ctx) return null
      ctx.drawImage(bitmap, 0, 0)
      const data = ctx.getImageData(0, 0, DEM_TILE_PX, DEM_TILE_PX).data
      return isFullTile(data, DEM_TILE_PX, DEM_TILE_PX) ? data : null
    } finally {
      bitmap.close()
    }
  }
}

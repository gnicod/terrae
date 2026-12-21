// World v2 far data (job J6): what the far rings read, held apart from the cell data store (a cell is
// z14, these are z10 and z8 tiles, and a built-up grid per z10 cell).
//   FarDem        Terrarium tiles at any zoom (R2 z10 cells, R3 z8 horizon tiles, z10 peak patches), one
//                 decode per tile, the ones no longer wanted dropped at the next build
//   BuiltUpCells  WSF3D built-up grids per z10 cell, from GET /built-up?bbox= (backend: the box form); a
//                 backend that does not know the box form answers 4xx, and the cell is asked again as a
//                 polyline around its edges (the form every deployed backend knows)
import { sampleHeight, type TileFetcher, type TilePixels } from '../engine/dem'
import { builtGridOf, type BuiltGrid } from '../shared/city-far'
import type { LocalProjection } from '../shared/projection'
import { encodePolyline } from '../shared/zebras'
import { FAR_ZOOM, decodeFarBlob, terrariumOfDem, type FarBlob } from '../v2/far-blob'
import { farKey, tileOfLngLat, type FarCell, type FarTileId } from '../v2/far-plan'

/** Built-up cell size, metres (the backend takes 100 to 300; v1 asks 150) */
export const FAR_BUILT_RES_M = 150
const BUILT_TIMEOUT_MS = 60000
/** Tiles fetched at once */
const DEM_PARALLEL = 4
/** Built-up cells asked at once */
const BUILT_PARALLEL = 3

export interface FarDemStats {
  held: number
  bytes: number
  calls: number
  failed: number
}

export class FarDem {
  private readonly tiles = new Map<string, TilePixels>()
  private readonly failed = new Set<string>()
  private readonly proj: LocalProjection
  private readonly fetcher: TileFetcher
  calls = 0

  /** fetcher: browserTileFetcher(endpoints.terrarium), or the far blobs' tiles over it (farBlobTiles) */
  constructor(proj: LocalProjection, fetcher: TileFetcher) {
    this.proj = proj
    this.fetcher = fetcher
  }

  has(id: FarTileId): boolean {
    return this.tiles.has(farKey(id.z, id.x, id.y))
  }

  /** Fetch what is missing (a tile that failed is not asked again until it is dropped), at most DEM_PARALLEL at once */
  async ensure(ids: readonly FarTileId[], signal: AbortSignal): Promise<void> {
    const todo = ids.filter((t) => !this.has(t) && !this.failed.has(farKey(t.z, t.x, t.y)))
    let next = 0
    const worker = async () => {
      while (next < todo.length && !signal.aborted) {
        const t = todo[next++]
        const key = farKey(t.z, t.x, t.y)
        this.calls++
        try {
          const px = await this.fetcher({ z: t.z, x: t.x, y: t.y }, signal)
          if (px) this.tiles.set(key, px)
          else this.failed.add(key)
        } catch {
          if (!signal.aborted) this.failed.add(key)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(DEM_PARALLEL, todo.length) }, worker))
  }

  /** Height (metres above sea level) at a point of the session frame from tiles of this zoom; null where one is missing */
  heightAt(x: number, z: number, zoom: number): number | null {
    const [lng, lat] = this.proj.toLngLat(x, z)
    return sampleHeight(lng, lat, zoom, (id) => this.tiles.get(id))
  }

  /** Keep only these tiles (the next build's), forget the failures so a later build tries them again */
  retain(keep: ReadonlySet<string>): void {
    for (const k of [...this.tiles.keys()]) if (!keep.has(k)) this.tiles.delete(k)
    this.failed.clear()
  }

  stats(): FarDemStats {
    let bytes = 0
    for (const t of this.tiles.values()) bytes += t.byteLength
    return { held: this.tiles.size, bytes, calls: this.calls, failed: this.failed.size }
  }
}

export interface BuiltCellsStats {
  held: number
  calls: number
  /** Cells answered by the polyline form (a backend that predates the box form) */
  viaLine: number
  failed: number
}

/** The box form's query for a cell (corners to 4 decimals, about 10 m) */
export function builtBboxQuery(c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>): string {
  return new URLSearchParams({ bbox: [c.west, c.south, c.east, c.north].map((v) => v.toFixed(4)).join(','), res: String(FAR_BUILT_RES_M) }).toString()
}

/** The polyline form's query for a cell: a U along three sides, so the 15 km corridor covers the whole z10 cell */
export function builtLineQuery(c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>): string {
  const line: Array<[number, number]> = [[c.west, c.south], [c.west, c.north], [c.east, c.north], [c.east, c.south]]
  return new URLSearchParams({ line: encodePolyline(line), res: String(FAR_BUILT_RES_M) }).toString()
}

export class BuiltUpCells {
  private readonly grids = new Map<string, BuiltGrid | null>()
  private readonly api: string
  private readonly fetchImpl: typeof fetch
  private boxForm = true
  calls = 0
  viaLine = 0
  failed = 0

  /** api: our backend's API base (DataEndpoints.api) */
  constructor(api: string, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
    this.api = api
    this.fetchImpl = fetchImpl
  }

  /** The held grid of a cell, null while it is asked, after a failure, and where it has none */
  grid(key: string): BuiltGrid | null {
    return this.grids.get(key) ?? null
  }

  /** Ask for the cells not held (a failure is held as null until the cell leaves the plan, so it is not asked again every build) */
  async ensure(cells: readonly FarCell[], signal: AbortSignal): Promise<void> {
    const todo = cells.filter((c) => !this.grids.has(c.key))
    let next = 0
    const worker = async () => {
      while (next < todo.length && !signal.aborted) {
        const c = todo[next++]
        const g = await this.ask(c, signal)
        // An ask the build gave up on is not an answer: the cell is asked again next build
        if (!signal.aborted) this.grids.set(c.key, g)
      }
    }
    await Promise.all(Array.from({ length: Math.min(BUILT_PARALLEL, todo.length) }, worker))
  }

  private async get(query: string, signal: AbortSignal): Promise<Response | null> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), BUILT_TIMEOUT_MS)
    const stop = () => ctrl.abort()
    signal.addEventListener('abort', stop)
    this.calls++
    try {
      return await this.fetchImpl(`${this.api}/built-up?${query}`, { signal: ctrl.signal, credentials: 'omit' })
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }

  private async ask(c: FarCell, signal: AbortSignal): Promise<BuiltGrid | null> {
    let res = this.boxForm ? await this.get(builtBboxQuery(c), signal) : null
    // An older backend does not know the box: 400/404/405 once, and every later cell goes by the line
    if (this.boxForm && res && res.status >= 400 && res.status < 500 && res.status !== 429) this.boxForm = false
    if (!this.boxForm && !(res && res.ok)) {
      this.viaLine++
      res = await this.get(builtLineQuery(c), signal)
    }
    if (!res || !res.ok) {
      if (!signal.aborted) this.failed++
      return null
    }
    try {
      return builtGridOf(await res.json())
    } catch {
      this.failed++
      return null
    }
  }

  /** Drop the grids of cells not in these keys */
  retain(keep: ReadonlySet<string>): void {
    for (const k of [...this.grids.keys()]) if (!keep.has(k)) this.grids.delete(k)
  }

  stats(): BuiltCellsStats {
    let held = 0
    for (const g of this.grids.values()) if (g) held++
    return { held, calls: this.calls, viaLine: this.viaLine, failed: this.failed }
  }
}

// ---------------------------------------------------------------------------------------------------------
// J16 phase 2: the far rings from baked z10 blobs (lib/world-v2/far-blob.ts)
// ---------------------------------------------------------------------------------------------------------

/** Where a z10 blob comes from: the same source type as the cells' (blob-data.ts), asked with z = 10 */
export type FarBlobSource = (cell: { z: number; x: number; y: number }, signal: AbortSignal) => Promise<Uint8Array | null>

export interface FarBlobStats {
  asked: number
  served: number
  missing: number
  failed: number
  bytes: number
  /** Answers the far fetch shim gave from a blob, by section */
  dem: number
  built: number
  land: number
}

/** A miss is remembered this long (a bake may land while riding; the next ring change asks again) */
const FAR_MISS_TTL_MS = 120000
/** After this many misses in a row the source is left alone for FAR_PAUSE_MS (prod before the bake: all 404) */
const FAR_BREAKER_AFTER = 4
const FAR_PAUSE_MS = 60000

export class FarBlobs {
  private readonly cells = new Map<string, { p: Promise<FarBlob | null>; until: number }>()
  private streak = 0
  private pausedUntil = 0
  readonly stats: FarBlobStats = { asked: 0, served: 0, missing: 0, failed: 0, bytes: 0, dem: 0, built: 0, land: 0 }
  private readonly source: FarBlobSource
  private readonly now: () => number

  constructor(source: FarBlobSource, now: () => number = () => performance.now()) {
    this.source = source
    this.now = now
  }

  /** The blob of a z10 cell, null where there is none (404, an older format, a decode error, no network, the breaker open): the live path then answers */
  get(id: FarTileId): Promise<FarBlob | null> {
    if (id.z !== FAR_ZOOM) return Promise.resolve(null)
    const key = farKey(id.z, id.x, id.y)
    const have = this.cells.get(key)
    if (have && this.now() < have.until) return have.p
    if (this.now() < this.pausedUntil) return Promise.resolve(null)
    this.stats.asked++
    const p = (async (): Promise<FarBlob | null> => {
      try {
        const bytes = await this.source({ z: id.z, x: id.x, y: id.y }, new AbortController().signal)
        if (!bytes) {
          this.miss()
          this.stats.missing++
          return null
        }
        const b = decodeFarBlob(bytes)
        this.streak = 0
        this.stats.served++
        this.stats.bytes += bytes.byteLength
        return b
      } catch {
        this.miss()
        this.stats.failed++
        return null
      }
    })()
    // A blob is kept for the session (a few hundred kB for a ring); a miss only for FAR_MISS_TTL_MS
    this.cells.set(key, { p, until: Number.POSITIVE_INFINITY })
    void p.then((b) => {
      if (!b) this.cells.set(key, { p, until: this.now() + FAR_MISS_TTL_MS })
    })
    return p
  }

  /** Drop the blobs of z10 cells not in these keys */
  retain(keep: ReadonlySet<string>): void {
    for (const k of [...this.cells.keys()]) if (!keep.has(k)) this.cells.delete(k)
  }

  private miss(): void {
    this.streak++
    if (this.streak >= FAR_BREAKER_AFTER) this.pausedUntil = this.now() + FAR_PAUSE_MS
  }
}

export interface QueryBounds {
  west: number
  south: number
  east: number
  north: number
}

/** The lng/lat bounds a /built-up or /landcover query asks for: the box form's corners or the polyline form's points */
export function queryBounds(query: string): QueryBounds | null {
  const q = new URLSearchParams(query)
  const bbox = q.get('bbox')
  if (bbox) {
    const v = bbox.split(',').map(Number)
    if (v.length !== 4 || !v.every(Number.isFinite)) return null
    return { west: v[0], south: v[1], east: v[2], north: v[3] }
  }
  const line = q.get('line')
  if (!line) return null
  const pts = decodePolyline(line)
  if (!pts.length) return null
  const out = { west: 180, south: 90, east: -180, north: -90 }
  for (const [x, y] of pts) {
    out.west = Math.min(out.west, x)
    out.east = Math.max(out.east, x)
    out.south = Math.min(out.south, y)
    out.north = Math.max(out.north, y)
  }
  return out
}

/** The z10 tile of a /built-up or /landcover query, by the middle of its bounds */
export function farTileOfQuery(query: string): FarTileId | null {
  const b = queryBounds(query)
  return b ? tileOfLngLat((b.west + b.east) / 2, (b.south + b.north) / 2, FAR_ZOOM) : null
}

/** Whether a baked grid covers the bounds of a query (a cell of the live path that straddles the z10 edge is asked live) */
function covers(g: { west: number; north: number; dLng: number; dLat: number; w: number; h: number }, b: QueryBounds): boolean {
  const e = 0.002
  return b.west >= g.west - e && b.east <= g.west + g.w * g.dLng + e && b.north <= g.north + e && b.south >= g.north - g.h * g.dLat - e
}

/** A Google encoded polyline (precision 5) as [lng, lat] points */
export function decodePolyline(s: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let i = 0
  let lat = 0
  let lng = 0
  const next = (): number => {
    let shift = 0
    let v = 0
    let c: number
    do {
      c = s.charCodeAt(i++) - 63
      v |= (c & 31) << shift
      shift += 5
    } while (c >= 32 && i < s.length)
    return v & 1 ? ~(v >> 1) : v >> 1
  }
  while (i < s.length) {
    lat += next()
    lng += next()
    out.push([lng / 1e5, lat / 1e5])
  }
  return out
}

const b64 = (b: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192))
  return btoa(s)
}

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

/**
 * The far rings' fetch with the z10 blobs in front: a /built-up or /landcover ask for a cell that has a blob is answered from the blob
 * (as the JSON the backend would have sent, so the decoders downstream are the live ones), everything else goes to the real fetch
 */
export function farBlobFetch(blobs: FarBlobs, real: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const m = url.match(/\/(built-up|landcover)\?(.*)$/)
    if (m) {
      const bounds = queryBounds(m[2])
      const tile = farTileOfQuery(m[2])
      const b = tile && bounds ? await blobs.get(tile) : null
      if (b && bounds && m[1] === 'built-up' && b.built && covers(b.built, bounds)) {
        blobs.stats.built++
        const g = b.built
        return json({ v: 1, west: g.west, north: g.north, dLng: g.dLng, dLat: g.dLat, w: g.w, h: g.h, res: g.res, heightUnitM: g.heightUnitM, frac: b64(g.frac), hgt: b64(g.hgt) })
      }
      if (b && bounds && m[1] === 'landcover' && b.land && covers(b.land, bounds)) {
        blobs.stats.land++
        const g = b.land
        return json({ v: 1, west: g.west, north: g.north, dLng: g.dLng, dLat: g.dLat, w: g.w, h: g.h, res: g.res, rle: b64(g.rle) })
      }
    }
    return real(input, init)
  }
}

/** The Terrarium tile fetcher with the z10 blobs in front (R2's DEM); other zooms and cells without a blob go to the real one */
export function farBlobTiles(blobs: FarBlobs, real: TileFetcher): TileFetcher {
  return async (key, signal) => {
    if (key.z === FAR_ZOOM) {
      const b = await blobs.get(key)
      if (b?.dem) {
        blobs.stats.dem++
        return terrariumOfDem(b.dem)
      }
    }
    return real(key, signal)
  }
}

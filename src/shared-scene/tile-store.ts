// The tiles of a streaming world: fetched per chunk (through the browser's tile cache), the
// vector tiles decoded in the worker, kept while a chunk that needs them is built, live or
// next in line, then a few more in a small cache (a chunk's neighbour shares most of its tiles).
// Also the worker's triangulation, with a main-thread fallback.

import Delaunator from 'delaunator'
import { browserTileFetcher, sampleHeight, type TileFetcher, type TilePixels } from '../engine/dem'
import type { TileId } from '../engine/tile-math'
import type { DataEndpoints } from '../engine/endpoints'
import type { LocalProjection } from '../shared/projection'
import type { Track } from '../shared/route-track'
import type { ChunkRange } from '../shared/chunk-plan'
import {
  DEM_FAR_ZOOM, DEM_NEAR_ZOOM, FAR_REACH_M, MAX_DEM_FAR_TILES, MAX_DEM_NEAR_TILES, MAX_MVT_TILES, MVT_ZOOM, tileFraction, tileKey, tilesAlong,
} from '../shared/tiles'
import { seaLocalY } from '../shared/water'
import { DEM_HORIZON_ZOOM } from '../shared/horizon'
import type { HiresTerrain } from './hires-terrain-source'
import { decodeTile, RASTER_PX, type DecodedTile } from './mvt-decode'
import type { WorkerJob } from './tiles.worker'
import type { DistanceFieldData } from '../shared/route-index'
import type { LegMerge } from '../shared/route-legs'
import type { RegionMask } from '../shared/chunk-plan'
import type { Junction, SideRoad } from '../shared/side-roads'
import type { BakeOptions, PaintAtlas } from '../shared/road-paint'
import type { GridJob, GridResult } from '../shared/grid-decode'
import type { SpliceBase, SplicedRoute } from '../shared/route-splice'
import type { RoutePoint } from '../engine/route-point'

const CONCURRENCY = 6
/** A chunk reads tiles this far from its own road (its ground, 1.5 km, and the build margin) */
export const CHUNK_REACH_M = 1900
/** ... and from its road this much before and after it */
export const CHUNK_TILE_SLACK_M = 400
/** Unused decoded tiles kept for the next chunks, bytes (about) */
const SPARE_BYTES = 40 * 1024 * 1024

export interface ChunkTiles {
  demNear: TileId[]
  demFar: TileId[]
  mvt: TileId[]
  /** A cap cut the chunk's corridor short */
  capped: boolean
}

/** The tiles one chunk needs (each list within the old whole-world caps) */
export function chunkTiles(track: Track, proj: LocalProjection, r: ChunkRange): ChunkTiles {
  const range: [number, number] = [r.s0 - CHUNK_TILE_SLACK_M, r.s1 + CHUNK_TILE_SLACK_M]
  const near = tilesAlong(track, proj, DEM_NEAR_ZOOM, CHUNK_REACH_M, MAX_DEM_NEAR_TILES, 250, range)
  const far = tilesAlong(track, proj, DEM_FAR_ZOOM, FAR_REACH_M, MAX_DEM_FAR_TILES, 2000, [r.s0, r.s1])
  const mvt = tilesAlong(track, proj, MVT_ZOOM, CHUNK_REACH_M, MAX_MVT_TILES, 250, range)
  return { demNear: near.tiles, demFar: far.tiles, mvt: mvt.tiles, capped: near.capped || mvt.capped }
}

export interface TileProgress {
  done: number
  total: number
}

interface Entry {
  kind: 'dem' | 'mvt'
  /** Decoded data; null when the tile failed or is empty */
  dem?: TilePixels | null
  mvt?: DecodedTile | null
  bytes: number
  users: Set<number>
  /** Last use (a counter), for the spare cache */
  used: number
  pending?: Promise<void>
}

/** Review A/B (?w3dpaintworker=0): bake the paint on the main thread, in slices, as before */
const PAINT_ON_MAIN = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('w3dpaintworker') === '0'

/** A worker job without its id */
type JobBody = WorkerJob extends infer J ? (J extends unknown ? Omit<J, 'id'> : never) : never

/** Bytes a decoded vector tile holds, roughly (its raster and its coordinates) */
function mvtBytes(t: DecodedTile): number {
  let pts = 0
  for (const b of t.buildings) pts += b.ring.length
  for (const r of t.roads) pts += r.points.length
  for (const w of t.waterways) pts += w.points.length
  for (const l of t.lakes) for (const ring of l.rings) pts += ring.length
  for (const f of t.fields) pts += f.ring.length
  for (const f of t.meadows) pts += f.ring.length
  return t.raster.byteLength + pts * 48
}

export class TileStore {
  readonly proj: LocalProjection
  private readonly entries = new Map<string, Entry>()
  private template: Promise<string | null> | null = null
  private readonly fetchDem: TileFetcher
  /** The vector tiles' TileJSON (DataEndpoints.vectorTiles) */
  private readonly vectorTileJson: string
  private worker: Worker | null = null
  private workerFailed = false
  private readonly jobs = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
  private nextJob = 1
  private tick = 0
  /** DEM minus the route's own heights (median), fixed by the first chunk */
  private offset: number | null = null
  private baseAlt = 0
  /** Fine terrain near the road (hires-terrain-source.ts), blended into the coarse DEM by road distance */
  private hires: HiresTerrain | null = null
  /** Fine minus coarse DEM at the road (median), fixed by the first fine stretch: the two meet without a step */
  private hiresOffset: number | null = null
  /** What the tiles did: the notes and the review report read these */
  readonly stats = { demTried: 0, demOk: 0, mvtTried: 0, mvtOk: 0, fetched: 0, bytesIn: 0, decodeMs: 0, maxDecodeMs: 0, triangulations: 0, bakes: 0, bakeMs: 0, maxBakeMs: 0 }

  constructor(proj: LocalProjection, endpoints: Pick<DataEndpoints, 'terrarium' | 'vectorTiles'>, { worker = true }: { worker?: boolean } = {}) {
    this.proj = proj
    this.fetchDem = browserTileFetcher(endpoints.terrarium)
    this.vectorTileJson = endpoints.vectorTiles
    if (worker && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./tiles.worker.ts', import.meta.url), { type: 'module' })
        this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; error?: string } & Record<string, unknown>>) => {
          const j = this.jobs.get(e.data.id)
          if (!j) return
          this.jobs.delete(e.data.id)
          if (e.data.ok) j.resolve(e.data)
          else j.reject(new Error(e.data.error ?? 'worker failed'))
        }
        this.worker.onerror = () => {
          // No worker after all (a CSP, an old engine): everything runs on the main thread
          this.workerFailed = true
          for (const j of this.jobs.values()) j.reject(new Error('worker failed'))
          this.jobs.clear()
        }
      } catch {
        this.worker = null
      }
    }
  }

  private run<T>(job: JobBody, transfer: Transferable[]): Promise<T> | null {
    if (!this.worker || this.workerFailed) return null
    const id = this.nextJob++
    return new Promise<T>((resolve, reject) => {
      this.jobs.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.worker!.postMessage({ ...job, id } as WorkerJob, transfer)
    })
  }

  /**
   * A corridor data grid decoded in the worker (landcover, crops, satellite tint: their sources
   * take this as their `decoder`); null without a worker, so the caller decodes on the main thread
   */
  decodeGrid = (job: GridJob): Promise<GridResult> | null => {
    const transfer: Transferable[] = job.kind === 'tint' ? [job.buf] : [job.bytes.buffer as ArrayBuffer]
    const p = this.run<{ grid: GridResult }>({ kind: 'grid', job }, transfer)
    return p ? p.then((r) => r.grid) : null
  }

  private paintWorldId = 0

  /** Hand the worker what the paint bakes read, once per world (false without a worker) */
  paintWorld(track: Track, legs: LegMerge, field: DistanceFieldData): boolean {
    const id = ++this.paintWorldId
    // The track's copy: the worker reads x, z and s only (bridges straighten y later, harmlessly)
    const p = this.run<unknown>({ kind: 'paintWorld', world: id, track: { ...track, s: track.s.slice(), x: track.x.slice(), z: track.z.slice(), y: track.y.slice() }, legs, field: { ...field, d: field.d.slice() } }, [])
    if (!p) return false
    p.catch(() => { this.paintWorldId = -1 })
    return true
  }

  /**
   * A route swapped ahead, spliced in the worker (route-splice.ts), which then bakes paint on the
   * new road; null without a worker (the caller splices on the main thread and hands paintWorld)
   */
  splice(base: SpliceBase, points: readonly RoutePoint[], junctionIdx: number, maxM?: number): Promise<SplicedRoute | null> | null {
    const id = this.paintWorldId + 1
    const b = base.track
    const p = this.run<{ spliced: SplicedRoute | null }>({
      kind: 'splice',
      world: id,
      base: { ...base, track: { ...b, s: b.s.slice(), x: b.x.slice(), z: b.z.slice(), y: b.y.slice() } },
      points: points.map((q) => ({ lng: q.lng, lat: q.lat, elevation: q.elevation, distance: q.distance })),
      origin: [this.proj.lng0, this.proj.lat0],
      junctionIdx,
      maxM,
    }, [])
    if (!p) return null
    return p.then((r) => {
      // Bakes asked from now on read the new road (the worker took it as world `id`)
      if (r.spliced) this.paintWorldId = id
      return r.spliced
    })
  }

  /** A chunk's paint baked in the worker; null without one (the caller bakes in slices) */
  bakePaint(roads: SideRoad[], junctions: Junction[], opts: Omit<BakeOptions, 'field' | 'keepPage'>, mask: RegionMask | null): Promise<PaintAtlas> | null {
    if (this.paintWorldId <= 0 || PAINT_ON_MAIN) return null
    const p = this.run<{ atlas: PaintAtlas; ms: number }>({ kind: 'bake', world: this.paintWorldId, roads, junctions, opts, mask }, [])
    if (!p) return null
    this.stats.bakes++
    return p.then((r) => {
      this.stats.bakeMs += r.ms
      this.stats.maxBakeMs = Math.max(this.stats.maxBakeMs, r.ms)
      return r.atlas
    })
  }

  /** Delaunay triangles of the points (the worker when there is one) */
  triangulate = (coords: Float64Array): Uint32Array | Promise<Uint32Array> => {
    this.stats.triangulations++
    const p = this.run<{ tri: Uint32Array }>({ kind: 'tri', coords }, [coords.buffer])
    if (p) return p.then((r) => r.tri, () => new Delaunator(coords.slice()).triangles)
    return new Delaunator(coords).triangles
  }

  private vectorTemplate(signal: AbortSignal): Promise<string | null> {
    this.template ??= (async () => {
      try {
        const res = await fetch(this.vectorTileJson, { signal, mode: 'cors', credentials: 'omit' })
        if (!res.ok) return null
        const json = (await res.json()) as { tiles?: unknown }
        const t = Array.isArray(json.tiles) ? json.tiles[0] : null
        return typeof t === 'string' ? t : null
      } catch (e) {
        if ((e as Error).name === 'AbortError') this.template = null
        return null
      }
    })()
    return this.template
  }

  private async loadDem(t: TileId, e: Entry, signal: AbortSignal): Promise<void> {
    this.stats.demTried++
    try {
      const px = await this.fetchDem(t, signal)
      e.dem = px ?? null
      e.bytes = px ? px.byteLength : 0
      if (px) {
        this.stats.demOk++
        this.stats.bytesIn += px.byteLength
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
      e.dem = null
    }
  }

  private async loadMvt(t: TileId, e: Entry, signal: AbortSignal): Promise<void> {
    this.stats.mvtTried++
    const template = await this.vectorTemplate(signal)
    if (!template) {
      e.mvt = null
      return
    }
    try {
      const url = template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))
      const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit' })
      if (!res.ok) {
        e.mvt = null
        return
      }
      const buf = await res.arrayBuffer()
      this.stats.fetched++
      this.stats.bytesIn += buf.byteLength
      if (buf.byteLength === 0) {
        e.mvt = null
        return
      }
      const t0 = performance.now()
      const viaWorker = this.run<{ tile: DecodedTile }>({ kind: 'mvt', buf, tile: t, origin: [this.proj.lng0, this.proj.lat0] }, [buf])
      let tile: DecodedTile
      if (viaWorker) {
        try {
          tile = (await viaWorker).tile
        } catch {
          // The buffer went to the worker: fetch again and decode here
          const again = await fetch(url, { signal, mode: 'cors', credentials: 'omit' })
          tile = decodeTile(await again.arrayBuffer(), t, this.proj)
        }
      } else tile = decodeTile(buf, t, this.proj)
      const ms = performance.now() - t0
      this.stats.decodeMs += ms
      this.stats.maxDecodeMs = Math.max(this.stats.maxDecodeMs, ms)
      e.mvt = tile
      e.bytes = mvtBytes(tile)
      this.stats.mvtOk++
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
      e.mvt = null
    }
  }

  /**
   * Make the tiles of chunk `user` ready (fetching and decoding what is missing, CONCURRENCY at
   * a time) and mark them used by it. Tiles that fail are left out
   */
  async ensure(user: number, tiles: ChunkTiles, signal: AbortSignal, onProgress?: (p: TileProgress) => void): Promise<void> {
    const list: Array<{ t: TileId; kind: 'dem' | 'mvt' }> = [
      ...tiles.demNear.map((t) => ({ t, kind: 'dem' as const })),
      ...tiles.demFar.map((t) => ({ t, kind: 'dem' as const })),
      ...tiles.mvt.map((t) => ({ t, kind: 'mvt' as const })),
    ]
    let done = 0
    onProgress?.({ done, total: list.length })
    let next = 0
    const worker = async () => {
      while (next < list.length && !signal.aborted) {
        const { t, kind } = list[next++]
        const k = tileKey(t)
        let e = this.entries.get(k)
        if (!e) {
          e = { kind, bytes: 0, users: new Set(), used: 0 }
          this.entries.set(k, e)
          const entry = e
          e.pending = (kind === 'dem' ? this.loadDem(t, entry, signal) : this.loadMvt(t, entry, signal)).finally(() => { entry.pending = undefined })
        }
        e.users.add(user)
        e.used = ++this.tick
        if (e.pending) {
          try {
            await e.pending
          } catch (err) {
            // Aborted: forget the tile so a later chunk fetches it again
            if (this.entries.get(k) === e && e.dem === undefined && e.mvt === undefined) this.entries.delete(k)
            throw err
          }
        }
        onProgress?.({ done: ++done, total: list.length })
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker))
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
  }

  /** Chunk `user` no longer needs its tiles: unused ones stay as spares up to SPARE_BYTES */
  release(user: number): void {
    for (const e of this.entries.values()) e.users.delete(user)
    this.trim()
  }

  private trim(): void {
    const spare = [...this.entries.entries()].filter(([, e]) => e.users.size === 0 && !e.pending).sort((a, b) => b[1].used - a[1].used)
    let bytes = 0
    for (const [k, e] of spare) {
      bytes += e.bytes
      if (bytes > SPARE_BYTES) this.entries.delete(k)
    }
  }

  /** Decoded vector tiles of a chunk's list (loaded, non-empty), in list order */
  vectorTiles(tiles: ChunkTiles): Array<{ id: TileId; tile: DecodedTile }> {
    const out: Array<{ id: TileId; tile: DecodedTile }> = []
    for (const t of tiles.mvt) {
      const e = this.entries.get(tileKey(t))
      if (e?.mvt) out.push({ id: t, tile: e.mvt })
    }
    return out
  }

  private demTile = (id: string): TilePixels | undefined => this.entries.get(id)?.dem ?? undefined

  /** The coarse DEM alone (z13, then z10), metres above sea level; null off the loaded tiles */
  coarseDem(x: number, z: number): number | null {
    const [lng, lat] = this.proj.toLngLat(x, z)
    return sampleHeight(lng, lat, DEM_NEAR_ZOOM, this.demTile) ?? sampleHeight(lng, lat, DEM_FAR_ZOOM, this.demTile)
  }

  /**
   * Fine terrain (IGN, swissALTI3D, MDT05, Tinitaly, GLO-30 elsewhere) near the road: it owns the
   * ground over its planned tiles and fades out to the coarse DEM at their outer edge
   * (fine-cover.ts), so the two never meet in a step; a 5-tap average at 4 m takes GLO-30's tree
   * canopy off
   */
  setHires(h: HiresTerrain | null): void {
    this.hires = h
  }

  /** Fix the fine terrain's offset on the coarse DEM along a loaded stretch of the road (once) */
  calibrateHires(track: Track, s0: number, s1: number): void {
    if (!this.hires || this.hiresOffset !== null) return
    const diffs: number[] = []
    const step = track.s[1] - track.s[0]
    for (let i = Math.max(0, Math.floor(s0 / step)); i < track.n && track.s[i] <= s1; i += 5) {
      const f = this.hires.heightAtLocal(track.x[i], track.z[i])
      const c = this.coarseDem(track.x[i], track.z[i])
      if (f !== null && c !== null) diffs.push(f - c)
    }
    if (diffs.length < 20) return
    diffs.sort((a, b) => a - b)
    this.hiresOffset = diffs[Math.floor(diffs.length / 2)]
  }

  private fineAt(x: number, z: number): number | null {
    const h = this.hires!
    const c = h.heightAtLocal(x, z)
    if (c === null) return null
    let sum = c * 2
    let n = 2
    for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4]]) {
      const v = h.heightAtLocal(x + dx, z + dz)
      if (v !== null) {
        sum += v
        n++
      }
    }
    return sum / n - (this.hiresOffset ?? 0)
  }

  /** Raw DEM height (metres above sea level) at a local point: the fine terrain near the road, else z13 then z10; null off the loaded tiles */
  rawDem(x: number, z: number): number | null {
    const coarse = this.coarseDem(x, z)
    if (!this.hires || this.hiresOffset === null) return coarse
    const w = this.hires.weightAtLocal(x, z)
    if (w <= 0) return coarse
    const fine = this.fineAt(x, z)
    // A fine tile's hole or a bad pixel never reaches the mesh (one NaN height is a black block after the bloom)
    if (fine === null || !Number.isFinite(fine) || Math.abs(fine - (coarse ?? fine)) > 400) return coarse
    if (coarse === null) return fine
    return coarse + (fine - coarse) * w
  }

  /**
   * The fine terrain alone at a point, aligned like demAt, where it fully owns the ground
   * (fine-cover.ts weight 1) and a tile is held; null elsewhere (fine-profile.ts reads the road's
   * real heights from it)
   */
  fineDemAt(x: number, z: number): number | null {
    if (!this.hires || this.hiresOffset === null || this.offset === null) return null
    if (this.hires.weightAtLocal(x, z) < 0.999) return null
    const fine = this.fineAt(x, z)
    if (fine === null || !Number.isFinite(fine)) return null
    const coarse = this.coarseDem(x, z)
    if (coarse !== null && Math.abs(fine - coarse) > 400) return null
    return fine - this.baseAlt - this.offset
  }

  /**
   * Align the DEM on the route's heights (they come from the router's own elevation model) once,
   * from the first chunk's road: the road keeps the planner's altitudes and grades, and the
   * ground meets it without a trench
   */
  align(track: Track, s0: number, s1: number): void {
    if (this.offset !== null) return
    this.baseAlt = track.baseAlt
    const diffs: number[] = []
    const step = track.s[1] - track.s[0]
    for (let i = Math.max(0, Math.floor(s0 / step)); i < track.n && track.s[i] <= s1; i += 10) {
      const h = this.rawDem(track.x[i], track.z[i])
      if (h !== null) diffs.push(h - (track.y[i] + track.baseAlt))
    }
    diffs.sort((a, b) => a - b)
    this.offset = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0
  }

  /** DEM height at a local point, metres above the origin, aligned on the route's heights; null off the tiles */
  demAt = (x: number, z: number): number | null => {
    const h = this.rawDem(x, z)
    return h === null ? null : h - this.baseAlt - (this.offset ?? 0)
  }

  /** The far ring's height: the z10 DEM only (the same whichever z13 tiles are held), aligned; null off the tiles */
  farDemAt = (x: number, z: number): number | null => {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const h = sampleHeight(lng, lat, DEM_FAR_ZOOM, this.demTile)
    return h === null ? null : h - this.baseAlt - (this.offset ?? 0)
  }

  /** The horizon ring's height: the z8 DEM, aligned; null off the tiles */
  horizonDemAt = (x: number, z: number): number | null => {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const h = sampleHeight(lng, lat, DEM_HORIZON_ZOOM, this.demTile)
    return h === null ? null : h - this.baseAlt - (this.offset ?? 0)
  }

  /** The DEM's alignment is fixed (the first chunk's tiles are in) */
  get aligned(): boolean {
    return this.offset !== null
  }

  /** The sea's level in the local frame (0 m, aligned like the DEM) */
  get seaY(): number {
    return seaLocalY(this.baseAlt, this.offset ?? 0)
  }

  /** Ground class code at a local point (GROUND_CODE / BUILDING_CODE, 0 = unknown or not loaded) */
  groundAt = (x: number, z: number): number => {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const n = 2 ** MVT_ZOOM
    const latRad = (lat * Math.PI) / 180
    const tx = Math.floor(((lng + 180) / 360) * n)
    const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)
    const t = { z: MVT_ZOOM, x: tx, y: ty }
    const r = this.entries.get(tileKey(t))?.mvt?.raster
    if (!r) return 0
    const { u, v } = tileFraction(lng, lat, t)
    const i = Math.min(RASTER_PX - 1, Math.max(0, Math.floor(u * RASTER_PX)))
    const j = Math.min(RASTER_PX - 1, Math.max(0, Math.floor(v * RASTER_PX)))
    return r[j * RASTER_PX + i]
  }

  /** Share of a chunk's DEM tiles that loaded, and whether any vector tile did */
  health(tiles: ChunkTiles): { demShare: number; osmOk: boolean } {
    const dem = [...tiles.demNear, ...tiles.demFar]
    const ok = dem.filter((t) => this.entries.get(tileKey(t))?.dem).length
    return { demShare: dem.length ? ok / dem.length : 0, osmOk: tiles.mvt.some((t) => !!this.entries.get(tileKey(t))?.mvt) }
  }

  /** Bytes of decoded tiles held now, and how many tiles */
  held(): { bytes: number; tiles: number } {
    let bytes = 0
    for (const e of this.entries.values()) bytes += e.bytes
    return { bytes, tiles: this.entries.size }
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    for (const j of this.jobs.values()) j.reject(new DOMException('aborted', 'AbortError'))
    this.jobs.clear()
    this.entries.clear()
  }
}

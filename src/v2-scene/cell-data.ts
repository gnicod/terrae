// World v2 cell data (job J3): everything a cell needs, fetched by the cell's bounds, decoded, and
// cached by tile key so overlapping cells share tiles. One CellDataStore per session (it takes the
// session LocalProjection and the detail tier); fetchers are injected, so vitest runs it without the
// network (cell-data-browser.ts has the production ones).
//
//   dem     Terrarium z13 tiles under the cell (always) + z15 hires tiles of an R0 cell (the cell's 4
//           children, held under the tier's maxTiles), blended by lib/world-v2/cell-dem.ts
//   mvt     the cell's own z14 vector tile, decoded by the tiles worker (the `mvt` job, origin = session)
//   graph   every way touching the cell's bounds, whole, with OSM node ids, from the z13 road tiles
//           under the bounds grown by ROADS_GROW_M (a z13 tile = 4 cells, so cells share the calls)
//
// Claims pin tiles: ensure(cell) claims, release(cell) drops the claim. Unclaimed tiles stay as a
// cache and are evicted oldest-used first once the store holds more than the tier's byte cap.

import type { DetailTier } from '../shared/detail'
import type { LocalProjection } from '../shared/projection'
import { tileFor } from '../engine/tile-math'
import type { TileKey, TilePixels } from '../engine/dem'
import type { RoadsTile } from '../engine/roads-source'
import { cellBounds, cellKey, type CellBounds, type CellId } from '../v2/cells'
import type { Ring, RingedCell } from '../v2/cell-plan'
import { COARSE_ZOOM, hiresTilesOf, makeCellDem, type CellDem } from '../v2/cell-dem'
import { RoadNetwork } from '../v2/road-network'
import { closeRings } from '../v2/roundabouts'
import type { DecodedTile } from '../shared-scene/mvt-decode'
import { HIRES_TIERS, type HiresFetcher } from '../shared-scene/hires-terrain-source'

const MIB = 1024 * 1024
/** Bytes the store may hold before unclaimed tiles are evicted, by tier (claimed tiles are never evicted) */
export const DATA_CAP_BYTES: Record<DetailTier, number> = { low: 48 * MIB, medium: 64 * MIB, high: 96 * MIB, ultra: 96 * MIB, epic: 128 * MIB }
/** Terrarium tiles are read up to a pixel into the neighbour; ask them for this much beyond the cell */
export const DEM_GROW_M = 60
/** Cells share edge ways: the road tiles are picked on the bounds grown by this */
export const ROADS_GROW_M = 150
/** A cell's way slice holds the ways within this of its bounds (J5: a bank reaches 44 m) */
export const SLICE_GROW_M = 50
const CONCURRENCY = 6
const LATENCY_WINDOW = 200

export interface CellDataFetchers {
  /** Terrarium z13 pixels */
  dem(key: TileKey, signal: AbortSignal): Promise<TilePixels | null>
  /** z15 hires pixels and the bytes over the wire */
  hires: HiresFetcher
  /** The z14 vector tile fetched AND decoded (the worker's `mvt` job); null when empty or failed */
  mvt(tile: { z: number; x: number; y: number }, signal: AbortSignal): Promise<DecodedTile | null>
  /** One /v1/world/roads?z=13 tile */
  roads(x: number, y: number, signal: AbortSignal): Promise<RoadsTile | null>
}

/** One way with its FULL geometry (not clipped to the cell), in the session frame and lng/lat */
export interface SliceWay {
  id: number
  /** highway=* */
  k: string
  name?: string
  ref?: string
  surface?: string
  /** For a bike: 1 forward only, -1 backward only, 0 both */
  ow: 1 | -1 | 0
  roundabout: boolean
  /** OSM bridge / tunnel tags (roads payload v2; absent on older cached tiles) and layer=* */
  br?: 1
  tu?: 1
  layer?: number
  /** OSM node ids in way order (J4's NodeHeights key) */
  osm: number[]
  lng: Float64Array
  lat: Float64Array
  x: Float64Array
  z: Float64Array
}

export interface CellGraph {
  /** Ways touching the cell's bounds grown by SLICE_GROW_M, deduplicated by way id */
  ways: SliceWay[]
  /** Every road tile under the grown bounds answered */
  roadsOk: boolean
  /** The raw z13 tiles behind the slice (feed RoadGraph.addTile to merge a session graph) */
  tiles: RoadsTile[]
}

export interface CellData {
  cell: CellId
  ring: Ring
  dem: CellDem
  /** The cell's z14 tile as the decoder returns it (an empty tile when it failed: mvtOk false) */
  mvt: DecodedTile
  mvtOk: boolean
  /** The neighbours' decoded tiles that are held (ring 0 only): water pieces that link bodies across cells */
  mvtNear?: DecodedTile[]
  /** The same neighbours' ground rasters by offset from this cell (J13: a river's width reads across the tile edge, as in the cell next door) */
  rasterNear?: Array<{ dx: number; dy: number; raster: Uint8Array }>
  graph: CellGraph
  /** The session road network (J4), already holding this cell's ways; the builder profiles them */
  network: RoadNetwork
  /** Blob cells (J14): the water carve is read off a DEM on a grid, so a lake shore is clipped by two tiles and the cells disagree by centimetres; a cell heals at 4 mm instead of 2 cm */
  tightSeams?: boolean
}

export interface CellDataStats {
  tiles: number
  /** Decoded bytes held (claimed + spare) */
  bytes: number
  cap: number
  hits: number
  misses: number
  /** Median ms from request to decoded, over the last 200 tiles */
  fetchMsP50: number
  /** bytes / cells holding a claim: what a cell costs, shared tiles split between cells */
  bytesPerCell: number
  cells: number
  /** Network requests issued */
  calls: number
  /** Hires bytes over the wire this session (a stat only, never a gate) */
  hiresWireBytes: number
  prefetched: number
  /** Roads tiles that failed after the fetcher's retries and are held as empty (J10b): their cells have terrain and no roads */
  roadsFailed: number
}

/** A roads tile that failed is asked again after this long, when a cell wants it */
export const ROADS_RETRY_MS = 30_000

type Kind = 'dem' | 'hires' | 'mvt' | 'roads'

interface ParsedRoads {
  tile: RoadsTile
  ways: SliceWay[]
}

interface Entry {
  key: string
  kind: Kind
  value: TilePixels | DecodedTile | ParsedRoads | null | undefined
  bytes: number
  claims: Set<string>
  used: number
  pending?: Promise<void>
  /** Waiting for a fetch slot */
  task?: Task
  /** performance.now() when a roads tile came back empty (asked again after ROADS_RETRY_MS) */
  failedAt?: number
}

interface Task {
  prio: 0 | 1
  run: () => Promise<void>
}

interface Rec {
  ring: Ring
  tiles: string[]
  promise: Promise<CellData>
  data?: CellData
}

const emptyMvt = (): DecodedTile => ({ raster: new Uint8Array(0), buildings: [], waterways: [], lakes: [], roads: [], places: [], fields: [], meadows: [], brunnels: [], rails: [], churches: [], peaks: [] })
/** One shared empty tile (a failed tile costs nothing) */
const EMPTY_MVT: DecodedTile = emptyMvt()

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

/** z/x/y tiles of a zoom that touch a local box grown by growM */
export function tilesUnder(b: CellBounds, growM: number, z: number, proj: LocalProjection): Array<{ z: number; x: number; y: number }> {
  const corners = [[b.minX - growM, b.minZ - growM], [b.maxX + growM, b.minZ - growM], [b.minX - growM, b.maxZ + growM], [b.maxX + growM, b.maxZ + growM]]
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const [x, zz] of corners) {
    const [lng, lat] = proj.toLngLat(x, zz)
    const t = tileFor(lng, lat, z)
    x0 = Math.min(x0, t.x)
    x1 = Math.max(x1, t.x)
    y0 = Math.min(y0, t.y)
    y1 = Math.max(y1, t.y)
  }
  const out: Array<{ z: number; x: number; y: number }> = []
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push({ z, x, y })
  return out
}

/** Does the segment a-b touch the box (an end inside, or a crossing)? Liang-Barsky */
function segmentHits(ax: number, az: number, bx: number, bz: number, b: CellBounds): boolean {
  let t0 = 0
  let t1 = 1
  const dx = bx - ax
  const dz = bz - az
  const p = [-dx, dx, -dz, dz]
  const q = [ax - b.minX, b.maxX - ax, az - b.minZ, b.maxZ - az]
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false
    } else {
      const t = q[i] / p[i]
      if (p[i] < 0) {
        if (t > t1) return false
        if (t > t0) t0 = t
      } else {
        if (t < t0) return false
        if (t < t1) t1 = t
      }
    }
  }
  return true
}

/** Does the way touch the box? */
export function wayTouches(w: Pick<SliceWay, 'x' | 'z'>, b: CellBounds): boolean {
  const n = w.x.length
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, w.x[i])
    maxX = Math.max(maxX, w.x[i])
    minZ = Math.min(minZ, w.z[i])
    maxZ = Math.max(maxZ, w.z[i])
  }
  if (maxX < b.minX || minX > b.maxX || maxZ < b.minZ || minZ > b.maxZ) return false
  for (let i = 0; i + 1 < n; i++) if (segmentHits(w.x[i], w.z[i], w.x[i + 1], w.z[i + 1], b)) return true
  return false
}

/** Parse one /v1/world/roads tile into whole ways in the session frame (OSM ids kept) */
export function parseRoads(t: RoadsTile, proj: LocalProjection): ParsedRoads {
  const ways: SliceWay[] = []
  const seen = new Set<number>()
  for (const w of t.ways) {
    if (seen.has(w.id) || w.n.length < 2) continue
    seen.add(w.id)
    const n = w.n.length
    const lng = new Float64Array(n)
    const lat = new Float64Array(n)
    const x = new Float64Array(n)
    const z = new Float64Array(n)
    const osm = new Array<number>(n)
    for (let i = 0; i < n; i++) {
      const j = w.n[i]
      lng[i] = t.c[2 * j] / 1e6
      lat[i] = t.c[2 * j + 1] / 1e6
      const [px, pz] = proj.toLocal(lng[i], lat[i])
      x[i] = px
      z[i] = pz
      osm[i] = t.ids[j]
    }
    const way: SliceWay = { id: w.id, k: w.k, name: w.name, ref: w.ref, surface: w.surface, ow: w.ow ?? 0, roundabout: w.rb === 1, osm, lng, lat, x, z }
    if (w.br) way.br = 1
    if (w.tu) way.tu = 1
    if (typeof w.layer === 'number') way.layer = w.layer
    ways.push(way)
  }
  // Rings OSM leaves open are closed through their same-named carriageways; a tagged piece that closes nothing is a plain road
  const { closers, arcs } = closeRings(ways)
  if (closers.length || arcs.length) {
    const on = new Set(closers)
    const off = new Set(arcs)
    for (const w of ways) {
      if (on.has(w.id)) w.roundabout = true
      else if (off.has(w.id)) w.roundabout = false
    }
  }
  return { tile: t, ways }
}

function roadsBytes(p: ParsedRoads): number {
  let b = 0
  for (const w of p.ways) b += w.osm.length * (8 * 5) + 160
  return b
}

/** SL1: a roads tile that failed is asked again after this long when the route needs it (reaskRoads) */
export const REASK_MS = 4000

export class CellDataStore {
  readonly tier: DetailTier
  private readonly proj: LocalProjection
  private readonly fetch: CellDataFetchers
  private readonly ctrl = new AbortController()
  private readonly entries = new Map<string, Entry>()
  private readonly cells = new Map<string, Rec>()
  private readonly queue: Task[] = []
  private running = 0
  private tick = 0
  private total = 0
  private hits = 0
  private misses = 0
  private calls = 0
  private prefetched = 0
  private hiresWire = 0
  private readonly latency: number[] = []
  private disposed = false

  private readonly capBytes: number
  /** One per session: every cell's graph slice is merged into it */
  readonly network: RoadNetwork

  constructor(proj: LocalProjection, tier: DetailTier, fetchers: CellDataFetchers, { capBytes, network }: { capBytes?: number; network?: RoadNetwork } = {}) {
    this.network = network ?? new RoadNetwork()
    this.proj = proj
    this.tier = tier
    this.fetch = fetchers
    this.capBytes = capBytes ?? DATA_CAP_BYTES[tier]
  }

  get cap(): number {
    return this.capBytes
  }

  /** The tiles one cell reads, as entry descriptors */
  private tilesFor(cell: CellId, ring: Ring, bounds: CellBounds): Array<{ kind: Kind; z: number; x: number; y: number }> {
    const out: Array<{ kind: Kind; z: number; x: number; y: number }> = []
    for (const t of tilesUnder(bounds, DEM_GROW_M, COARSE_ZOOM, this.proj)) out.push({ kind: 'dem', ...t })
    out.push({ kind: 'mvt', z: cell.z, x: cell.x, y: cell.y })
    for (const t of tilesUnder(bounds, ROADS_GROW_M, 13, this.proj)) out.push({ kind: 'roads', ...t })
    if (ring === 0) {
      for (const t of hiresTilesOf(cell)) out.push({ kind: 'hires', ...t })
      // J8: the neighbours' vector tiles, so a lake met first in this cell is linked to the rest of it
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) out.push({ kind: 'mvt', z: cell.z, x: cell.x + dx, y: cell.y + dy })
    }
    return out
  }

  private hiresHeld(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.kind === 'hires') n++
    return n
  }

  /** Make room for one more hires tile: drop the oldest unclaimed, loaded one. False when every held tile is claimed or loading */
  private freeHiresSlot(): boolean {
    let oldest: Entry | undefined
    for (const e of this.entries.values()) {
      if (e.kind !== 'hires' || e.claims.size > 0 || e.pending || e.value === undefined) continue
      if (!oldest || e.used < oldest.used) oldest = e
    }
    if (!oldest) return false
    this.entries.delete(oldest.key)
    this.total -= oldest.bytes
    return true
  }

  /** Get or start the entry of a tile; null when the tier's hires caps say no */
  private acquire(d: { kind: Kind; z: number; x: number; y: number }, claim: string | null, prio: 0 | 1, count: boolean): Entry | null {
    const key = `${d.kind}/${d.z}/${d.x}/${d.y}`
    let e = this.entries.get(key)
    // A roads tile that failed is asked again once it has rested (a cell built since then gets its roads)
    if (e && e.failedAt !== undefined && !e.pending && !e.task && performance.now() - e.failedAt > ROADS_RETRY_MS) {
      this.entries.delete(key)
      e = undefined
    }
    if (e) {
      if (count) this.hits++
      if (prio === 0 && e.task) e.task.prio = 0
    } else {
      if (d.kind === 'hires') {
        const o = HIRES_TIERS[this.tier]
        // Held cap, not bytes ever downloaded: a free-roam ride keeps getting hires, evicted tiles may be fetched again
        if (this.hiresHeld() >= o.maxTiles && !this.freeHiresSlot()) return null
      }
      if (count) this.misses++
      e = { key, kind: d.kind, value: undefined, bytes: 0, claims: new Set(), used: 0 }
      this.entries.set(key, e)
      const entry = e
      const task: Task = { prio, run: () => this.load(entry, d) }
      entry.task = task
      entry.pending = new Promise<void>((resolve) => {
        const run = task.run
        task.run = () => run().finally(() => {
          entry.pending = undefined
          resolve()
        })
      })
      this.queue.push(task)
      this.pump()
    }
    if (claim) e.claims.add(claim)
    e.used = ++this.tick
    return e
  }

  private pump(): void {
    while (this.running < CONCURRENCY && this.queue.length && !this.disposed) {
      let best = 0
      for (let i = 1; i < this.queue.length; i++) if (this.queue[i].prio < this.queue[best].prio) best = i
      const [task] = this.queue.splice(best, 1)
      this.running++
      void task.run().finally(() => {
        this.running--
        this.pump()
      })
    }
  }

  private async load(e: Entry, d: { kind: Kind; z: number; x: number; y: number }): Promise<void> {
    e.task = undefined
    const t0 = performance.now()
    const signal = this.ctrl.signal
    try {
      if (d.kind === 'dem') {
        this.calls++
        const px = await this.fetch.dem({ z: d.z, x: d.x, y: d.y }, signal)
        e.value = px
        e.bytes = px ? px.byteLength : 0
      } else if (d.kind === 'hires') {
        this.calls++
        const got = await this.fetch.hires({ z: d.z, x: d.x, y: d.y }, signal)
        e.value = got ? got.pixels : null
        e.bytes = got ? got.pixels.byteLength : 0
        if (got) this.hiresWire += got.bytes
      } else if (d.kind === 'mvt') {
        this.calls++
        const tile = await this.fetch.mvt({ z: d.z, x: d.x, y: d.y }, signal)
        e.value = tile
        e.bytes = tile ? mvtBytes(tile) : 0
      } else {
        this.calls++
        const t = await this.fetch.roads(d.x, d.y, signal)
        const p = t ? parseRoads(t, this.proj) : null
        e.value = p
        e.bytes = p ? roadsBytes(p) : 0
        if (!p) e.failedAt = performance.now()
      }
    } catch {
      e.value = null
      e.bytes = 0
      if (d.kind === 'roads') e.failedAt = performance.now()
    }
    this.total += e.bytes
    this.latency.push(performance.now() - t0)
    if (this.latency.length > LATENCY_WINDOW) this.latency.shift()
    this.trim()
  }

  /** Fetch and decode everything the cell needs and claim it; tiles that fail leave their part empty */
  ensure(cell: CellId, ring: Ring): Promise<CellData> {
    if (this.disposed) return Promise.reject(new DOMException('aborted', 'AbortError'))
    const ck = cellKey(cell)
    const bounds = cellBounds(cell, this.proj)
    const need = this.tilesFor(cell, ring, bounds)
    const got = need.map((d) => this.acquire(d, ck, 0, true))
    const keys = got.filter((e): e is Entry => !!e).map((e) => e.key)
    const old = this.cells.get(ck)
    if (old) {
      // A ring change keeps what both rings read; the rest loses this cell's claim
      for (const k of old.tiles) if (!keys.includes(k)) this.entries.get(k)?.claims.delete(ck)
      if (old.ring === ring && old.data) return Promise.resolve(old.data)
      if (old.ring === ring) return old.promise
    }
    const rec: Rec = { ring, tiles: keys, promise: undefined as unknown as Promise<CellData> }
    rec.promise = (async () => {
      await Promise.all(got.map((e) => e?.pending))
      if (this.disposed) throw new DOMException('aborted', 'AbortError')
      const data = this.assemble(cell, ring, bounds, got)
      rec.data = data
      return data
    })()
    this.cells.set(ck, rec)
    this.trim()
    return rec.promise
  }

  private assemble(cell: CellId, ring: Ring, bounds: CellBounds, got: Array<Entry | null>): CellData {
    const dem = new Map<string, TilePixels>()
    const hires = new Map<string, TilePixels>()
    let mvt: DecodedTile | null = null
    const mvtNear: DecodedTile[] = []
    const rasterNear: Array<{ dx: number; dy: number; raster: Uint8Array }> = []
    const ownMvt = `mvt/${cell.z}/${cell.x}/${cell.y}`
    const roadTiles: ParsedRoads[] = []
    let roadsOk = true
    for (const e of got) {
      if (!e) continue
      if (e.kind === 'roads') {
        if (e.value) roadTiles.push(e.value as ParsedRoads)
        else roadsOk = false
      } else if (e.kind === 'mvt') {
        if (e.key === ownMvt) mvt = (e.value as DecodedTile | null) ?? null
        else if (e.value) {
          mvtNear.push(e.value as DecodedTile)
          const [, , tx, ty] = e.key.split('/')
          rasterNear.push({ dx: Number(tx) - cell.x, dy: Number(ty) - cell.y, raster: (e.value as DecodedTile).raster })
        }
      }
      else if (e.value) {
        const id = e.key.slice(e.key.indexOf('/') + 1)
        if (e.kind === 'dem') dem.set(id, e.value as TilePixels)
        else hires.set(id, e.value as TilePixels)
      }
    }
    // Heights read neighbours' Terrarium tiles too when they are held (an edge sample reads a pixel across)
    const coarse = (id: string) => dem.get(id) ?? (this.entries.get(`dem/${id}`)?.value as TilePixels | null | undefined) ?? undefined
    const held = hiresTilesOf(cell).map((t) => hires.has(`${t.z}/${t.x}/${t.y}`))
    const cellDem = makeCellDem({ cell, proj: this.proj, coarse, hires: ring === 0 ? (id) => hires.get(id) : undefined, held: ring === 0 ? held : [false, false, false, false] })
    const seen = new Set<number>()
    const ways: SliceWay[] = []
    // J5: a road running just outside the cell still pulls its ground inside (the bank reaches 44 m), and
    // both neighbours of a border must know it to agree on the border heights
    const g = SLICE_GROW_M
    const grown = { minX: bounds.minX - g, minZ: bounds.minZ - g, maxX: bounds.maxX + g, maxZ: bounds.maxZ + g }
    for (const p of roadTiles) {
      for (const w of p.ways) {
        if (seen.has(w.id) || !wayTouches(w, grown)) continue
        seen.add(w.id)
        ways.push(w)
      }
    }
    this.network.addWays(ways)
    return { cell, ring, dem: cellDem, mvt: mvt ?? EMPTY_MVT, mvtOk: mvt !== null, ...(mvtNear.length ? { mvtNear, rasterNear } : {}), graph: { ways, roadsOk, tiles: roadTiles.map((p) => p.tile) }, network: this.network }
  }

  /** Drop the cell's claim: its tiles stay cached until the byte cap evicts them */
  release(cell: CellId): void {
    const ck = cellKey(cell)
    const rec = this.cells.get(ck)
    if (!rec) return
    this.cells.delete(ck)
    for (const k of rec.tiles) {
      const e = this.entries.get(k)
      if (!e) continue
      e.claims.delete(ck)
      // A tile that failed is not remembered: the next cell asks again
      if (e.claims.size === 0 && e.value === null && !e.pending) this.entries.delete(k)
    }
    this.trim()
  }

  /** SL1: tile entry keys one cell reads (cached: the stream asks every frame) */
  private readonly needCache = new Map<string, Array<{ kind: Kind; z: number; x: number; y: number; key: string }>>()
  private need(cell: CellId, ring: Ring): Array<{ kind: Kind; z: number; x: number; y: number; key: string }> {
    const ck = `${cellKey(cell)}@${ring}`
    let n = this.needCache.get(ck)
    if (!n) {
      if (this.needCache.size > 600) this.needCache.clear()
      n = this.tilesFor(cell, ring, cellBounds(cell, this.proj)).map((d) => ({ ...d, key: `${d.kind}/${d.z}/${d.x}/${d.y}` }))
      this.needCache.set(ck, n)
    }
    return n
  }

  /**
   * SL1: is the data of a cell on its way ('loading': a tile it reads is in flight), nothing asked yet ('idle'),
   * or everything held ('ready')? The stream builds ready cells first so one slow tile never parks the build slot
   */
  dataState(cell: CellId, ring: Ring): 'ready' | 'loading' | 'idle' {
    if (this.disposed) return 'idle'
    let idle = false
    for (const d of this.need(cell, ring)) {
      const e = this.entries.get(d.key)
      if (!e) idle = true
      else if (e.pending || e.task) return 'loading'
    }
    return idle ? 'idle' : 'ready'
  }

  /**
   * SL1: a cell on the route was built without roads (a roads tile failed): ask the failed tiles again now, not after
   * ROADS_RETRY_MS. 'none' = nothing to do (or this store holds no claim on the cell), 'loading' = tiles in flight,
   * 'cooling' = the last try was under REASK_MS ago, 'reload' = the tiles are in: build the cell again
   */
  reaskRoads(cell: CellId, nowMs = performance.now()): 'none' | 'loading' | 'cooling' | 'reload' {
    if (this.disposed) return 'none'
    const ck = cellKey(cell)
    const rec = this.cells.get(ck)
    if (!rec) return 'none'
    const need = this.need(cell, rec.ring)
    let loading = false
    let cooling = false
    const failed: string[] = []
    for (const d of need) {
      if (d.kind !== 'roads') continue
      const e = this.entries.get(d.key)
      if (!e) continue
      if (e.pending || e.task) loading = true
      else if (e.value === null) {
        failed.push(d.key)
        if (nowMs - (e.failedAt ?? 0) < REASK_MS) cooling = true
      }
    }
    if (loading) return 'loading'
    if (failed.length) {
      if (cooling) return 'cooling'
      for (const k of failed) this.entries.delete(k)
      const got = need.map((d) => this.acquire(d, ck, 0, false))
      rec.tiles = got.filter((e): e is Entry => !!e).map((e) => e.key)
      rec.data = undefined
      const bounds = cellBounds(cell, this.proj)
      rec.promise = (async () => {
        await Promise.all(got.map((e) => e?.pending))
        if (this.disposed) throw new DOMException('aborted', 'AbortError')
        const data = this.assemble(cell, rec.ring, bounds, got)
        rec.data = data
        return data
      })()
      // This background retry returns a status. It may have no ensure() caller when
      // leaving a ride. Observe cancellation here, preserving the original promise for callers.
      void rec.promise.catch((error) => {
        if (error?.name !== 'AbortError') console.error('Road tile retry failed', error)
      })
      return 'loading'
    }
    if (rec.data && !rec.data.graph.roadsOk) {
      rec.data = this.assemble(cell, rec.ring, cellBounds(cell, this.proj), need.map((d) => this.entries.get(d.key) ?? null))
      return 'reload'
    }
    return 'none'
  }

  /** Warm the tiles of cells that will be built soon, without claiming them */
  prefetch(cells: readonly RingedCell[]): void {
    if (this.disposed) return
    for (const { cell, ring } of cells) {
      // SL1: a cell held at R1 still wants its R0 tiles (hires, the neighbours' vector tiles) before it is built again
      const held = this.cells.get(cellKey(cell))
      if (held && held.ring <= ring) continue
      for (const d of this.tilesFor(cell, ring, cellBounds(cell, this.proj))) {
        const before = this.entries.size
        this.acquire(d, null, 1, false)
        if (this.entries.size > before) this.prefetched++
      }
    }
  }

  /** Evict unclaimed, loaded tiles oldest-used first while the store is over its cap */
  private trim(): void {
    if (this.total <= this.cap) return
    const spare = [...this.entries.values()].filter((e) => e.claims.size === 0 && !e.pending && e.value !== undefined).sort((a, b) => a.used - b.used)
    for (const e of spare) {
      if (this.total <= this.cap) break
      this.entries.delete(e.key)
      this.total -= e.bytes
    }
  }

  private roadsFailed(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.failedAt !== undefined && e.value === null) n++
    return n
  }

  /** Tiles being fetched or decoded right now (the game's loading bars read it) */
  pendingTiles(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.pending || e.task) n++
    return n
  }

  stats(): CellDataStats {
    const lat = [...this.latency].sort((a, b) => a - b)
    return {
      tiles: this.entries.size,
      bytes: this.total,
      cap: this.cap,
      hits: this.hits,
      misses: this.misses,
      fetchMsP50: lat.length ? +lat[Math.floor(lat.length / 2)].toFixed(1) : 0,
      bytesPerCell: this.cells.size ? Math.round(this.total / this.cells.size) : 0,
      cells: this.cells.size,
      calls: this.calls,
      hiresWireBytes: this.hiresWire,
      prefetched: this.prefetched,
      roadsFailed: this.roadsFailed(),
    }
  }

  /** Abort the fetches in flight and forget everything */
  dispose(): void {
    this.disposed = true
    this.ctrl.abort()
    this.queue.length = 0
    this.entries.clear()
    this.cells.clear()
    this.total = 0
  }
}

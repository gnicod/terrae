// World v2 cell blobs (job J14): the data sources of a session that boots from blobs (?w3dblobs=<url>). A BlobCellStore is a
// CellDataStore that answers ensure(cell) from one blob per cell instead of fetching, decoding, profiling and solving tiles;
// BlobGroundData and BlobExtrasData serve the ground grids and the extras the blobs carry. The cell builder is unchanged.
import type { DetailTier } from '../shared/detail'
import type { LocalProjection } from '../shared/projection'
import { tileToLngLat } from '../shared/tiles'
import type { LandcoverGrid } from '../shared/landcover'
import type { CropGrid } from '../shared/crops'
import type { SatRef } from '../shared/sat-tint'
import type { ClassRows, ColourRows } from '../shared/row-runs'
import type { TintGrid } from '../shared/world-tint'
import type { WorldExtra } from '../shared-scene/extras-source'
import { BLOB_VERSION, BlobFormatError, decodeBlobSteps, demQuant, type BlobContent, type BlobGroundLayer } from '../v2/cell-blob'
import { cellBounds, cellKey, type CellId } from '../v2/cells'
import type { Ring, RingedCell } from '../v2/cell-plan'
import type { RoadNetwork } from '../v2/road-network'
import { DEM_MARGIN, DEM_N } from './blob-pack'
import { DEM_UNSET, FrameCache, gridDem, unpackCellSteps } from './blob-unpack'
import type { CellDem } from '../v2/cell-dem'
import { CellDataStore, type CellData, type CellDataStats } from './cell-data'
import { ExtrasData, extraTouches, type LocalCrossing } from './extras-data'
import { BoxGrids, GroundData, type BoxGridsOptions } from './ground-sources'

/**
 * Where a cell's blob comes from: its bytes, null when the server has none (404: not baked), and a BlobNetError when the
 * request itself failed (offline, 5xx). Either way the cell falls to the live path when there is one (BlobCellStore)
 */
export type BlobSource = (cell: CellId, signal: AbortSignal) => Promise<Uint8Array | null>

export class BlobNetError extends Error {}

const GZIP = [0x1f, 0x8b]

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}

/**
 * `<base>/<z>/<x>/<y>.bin[?<query>]`, gzip bytes inflated here when the server did not. `query` is the format version
 * (`v=2`): a format bump then never reads a stale CDN or browser cache entry (J16)
 */
export function httpBlobSource(base: string, fetchImpl: typeof fetch = (...a) => fetch(...a), query = ''): BlobSource {
  const root = base.replace(/\/+$/, '')
  const q = query ? `?${query.replace(/^\?/, '')}` : ''
  return async (cell, signal) => {
    let res: Response
    try {
      res = await fetchImpl(`${root}/${cell.z}/${cell.x}/${cell.y}.bin${q}`, { signal, credentials: 'omit' })
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') throw e
      throw new BlobNetError(e instanceof Error ? e.message : 'fetch failed')
    }
    if (res.status >= 500) throw new BlobNetError(`HTTP ${res.status}`)
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    return bytes[0] === GZIP[0] && bytes[1] === GZIP[1] ? gunzip(bytes) : bytes
  }
}

/** The API's cells: `<api>/world/cells/14/x/y.bin?v=<BLOB_VERSION>` (public, ETag, gzip at rest) */
export function apiBlobSource(apiBase: string, fetchImpl?: typeof fetch): BlobSource {
  return httpBlobSource(`${apiBase.replace(/\/+$/, '')}/world/cells`, fetchImpl, `v=${BLOB_VERSION}`)
}

/** A box in the session frame */
export interface Box {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

/** Boxes of the cells served by the live path: a lookup over such a box must still ask the live sources (a metre of slack so neighbours that only touch do not count) */
export class LiveBoxes {
  private readonly boxes = new Map<string, Box>()
  mark(key: string, b: Box): void {
    this.boxes.set(key, b)
  }
  unmark(key: string): void {
    this.boxes.delete(key)
  }
  get size(): number {
    return this.boxes.size
  }
  touches(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    for (const b of this.boxes.values()) if (minX < b.maxX - 1 && maxX > b.minX + 1 && minZ < b.maxZ - 1 && maxZ > b.minZ + 1) return true
    return false
  }
}

// ---------------------------------------------------------------------------------------------------------
// Ground
// ---------------------------------------------------------------------------------------------------------

function classRowsOf(cls: Uint8Array, w: number, h: number): ClassRows {
  const ends: number[] = []
  const vals: number[] = []
  const rowStart = new Uint32Array(h + 1)
  for (let y = 0; y < h; y++) {
    rowStart[y] = ends.length
    let x = 0
    while (x < w) {
      const v = cls[y * w + x]
      let e = x + 1
      while (e < w && cls[y * w + e] === v) e++
      ends.push(e)
      vals.push(v)
      x = e
    }
  }
  rowStart[h] = ends.length
  return { w, h, rowStart, ends: Uint16Array.from(ends), vals: Uint8Array.from(vals) }
}

function colourRowsOf(rgb: Uint16Array, w: number, h: number): ColourRows {
  const starts: number[] = []
  const lens: number[] = []
  const offs: number[] = []
  const out: number[] = []
  const rowStart = new Uint32Array(h + 1)
  for (let y = 0; y < h; y++) {
    rowStart[y] = starts.length
    let x = 0
    while (x < w) {
      if (rgb[y * w + x] === 0xffff) {
        x++
        continue
      }
      let e = x
      while (e < w && rgb[y * w + e] !== 0xffff) e++
      starts.push(x)
      lens.push(e - x)
      offs.push(out.length)
      for (let k = x; k < e; k++) out.push(rgb[y * w + k])
      x = e
    }
  }
  rowStart[h] = starts.length
  return { w, h, rowStart, starts: Uint16Array.from(starts), lens: Uint16Array.from(lens), offs: Uint32Array.from(offs), rgb: Uint16Array.from(out) }
}

interface Fragment<G> {
  owner: string
  grid: G
  /** Lng/lat box of the window, and the same shrunk by a cell (where a 3 x 3 mean still reads whole data) */
  west: number
  east: number
  north: number
  south: number
  iWest: number
  iEast: number
  iNorth: number
  iSouth: number
}

type WindowedGrid = { west: number; north: number; dLng: number; dLat: number; w: number; h: number }

/** The live BoxGrids, whose lookups answer from the windows blobs carried first (the far ring still asks the live ones) */
export class FragmentGrids<G extends WindowedGrid> extends BoxGrids<G> {
  private frags: Array<Fragment<G>> = []
  private lastFrag: Fragment<G> | null = null

  constructor(opts: BoxGridsOptions<G>) {
    super(opts)
  }

  addFragment(owner: string, grid: G): void {
    this.frags.push({
      owner,
      grid,
      west: grid.west,
      east: grid.west + grid.w * grid.dLng,
      north: grid.north,
      south: grid.north - grid.h * grid.dLat,
      iWest: grid.west + grid.dLng,
      iEast: grid.west + (grid.w - 1) * grid.dLng,
      iNorth: grid.north - grid.dLat,
      iSouth: grid.north - (grid.h - 1) * grid.dLat,
    })
  }

  dropFragments(owner: string): void {
    this.frags = this.frags.filter((f) => f.owner !== owner)
    this.lastFrag = null
  }

  fragments(): number {
    return this.frags.length
  }

  override at(lng: number, lat: number): G | undefined {
    const l = this.lastFrag
    if (l && lng >= l.iWest && lng < l.iEast && lat <= l.iNorth && lat > l.iSouth) return l.grid
    let loose: Fragment<G> | null = null
    for (const f of this.frags) {
      if (lng >= f.iWest && lng < f.iEast && lat <= f.iNorth && lat > f.iSouth) {
        this.lastFrag = f
        return f.grid
      }
      if (!loose && lng >= f.west && lng < f.east && lat <= f.north && lat > f.south) loose = f
    }
    return loose ? loose.grid : super.at(lng, lat)
  }
}

export class BlobGroundData extends GroundData {
  private satRef: SatRef | null = null
  /** J16: cells that fell to the live path still ask the live grids */
  readonly liveCells = new LiveBoxes()

  constructor(proj: LocalProjection, o: ConstructorParameters<typeof GroundData>[1]) {
    super(proj, { ...o, make: <G,>(opts: BoxGridsOptions<G>) => new FragmentGrids<G & WindowedGrid>(opts as BoxGridsOptions<G & WindowedGrid>) as unknown as BoxGrids<G> })
  }

  override fixedSatRef(): SatRef | null {
    return this.satRef
  }

  /** The cell's windows of the source grids (they stay while the cell is held) */
  addCell(owner: string, layers: readonly BlobGroundLayer[]): void {
    for (const l of layers) {
      const west = l.west + l.x0 * l.dLng
      const north = l.north - l.y0 * l.dLat
      if (l.kind === 4 && l.rgb) {
        if (l.satRef && !this.satRef) this.satRef = { chroma: [l.satRef[0], l.satRef[1], l.satRef[2]], lum: l.satRef[3] }
        const g: TintGrid = { west, north, dLng: l.dLng, dLat: l.dLat, w: l.w, h: l.h, res: l.res, rows: colourRowsOf(l.rgb, l.w, l.h) }
        ;(this.tint as FragmentGrids<TintGrid>).addFragment(owner, g)
      } else if (l.cls) {
        const rows = classRowsOf(l.cls, l.w, l.h)
        if (l.kind === 1) {
          const g: LandcoverGrid = { west, north, dLng: l.dLng, dLat: l.dLat, w: l.w, h: l.h, res: l.res, rows }
          ;(this.landcover as FragmentGrids<LandcoverGrid>).addFragment(owner, g)
        } else {
          const g: CropGrid = { west, north, dLng: l.dLng, dLat: l.dLat, w: l.w, h: l.h, classes: l.classes, rows }
          ;((l.kind === 2 ? this.crops : this.forest) as FragmentGrids<CropGrid>).addFragment(owner, g)
        }
      }
    }
  }

  dropCell(owner: string): void {
    for (const s of [this.landcover, this.crops, this.forest, this.tint]) (s as FragmentGrids<WindowedGrid & never>).dropFragments(owner)
  }

  /** The blobs hold the near ground: nothing is asked for it, unless a cell of the box fell to the live path */
  override ensureNear(minX: number, minZ: number, maxX: number, maxZ: number): Promise<void> {
    return this.liveCells.touches(minX, minZ, maxX, maxZ) ? super.ensureNear(minX, minZ, maxX, maxZ) : Promise.resolve()
  }
}

// ---------------------------------------------------------------------------------------------------------
// Extras
// ---------------------------------------------------------------------------------------------------------

interface HeldFeatures {
  cx: number
  cz: number
  extras: WorldExtra[]
  crossings: LocalCrossing[]
}

export class BlobExtrasData extends ExtrasData {
  private readonly held = new Map<string, HeldFeatures>()
  /** J16: cells that fell to the live path still read the live feed */
  readonly liveCells = new LiveBoxes()

  addCell(key: string, cx: number, cz: number, extras: WorldExtra[], crossings: LocalCrossing[]): void {
    this.held.set(key, { cx, cz, extras, crossings })
  }

  dropCell(key: string): void {
    this.held.delete(key)
  }

  override ensureNear(minX: number, minZ: number, maxX: number, maxZ: number): Promise<void> {
    return this.liveCells.touches(minX, minZ, maxX, maxZ) ? super.ensureNear(minX, minZ, maxX, maxZ) : Promise.resolve()
  }

  override settledNear(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    return this.liveCells.touches(minX, minZ, maxX, maxZ) ? super.settledNear(minX, minZ, maxX, maxZ) : true
  }

  /** The held cells, the one nearest the box centre first (a cell's own list holds everything touching it, in the order a live feed gives) */
  private nearest(minX: number, minZ: number, maxX: number, maxZ: number): HeldFeatures[] {
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    return [...this.held.values()].sort((a, b) => Math.hypot(a.cx - cx, a.cz - cz) - Math.hypot(b.cx - cx, b.cz - cz))
  }

  override extrasIn(minX: number, minZ: number, maxX: number, maxZ: number): WorldExtra[] {
    const seen = new Set<string>()
    const out: WorldExtra[] = []
    for (const h of this.nearest(minX, minZ, maxX, maxZ)) {
      for (const e of h.extras) {
        if (seen.has(e.id) || !extraTouches(e, minX, minZ, maxX, maxZ)) continue
        seen.add(e.id)
        out.push(e)
      }
    }
    if (this.liveCells.touches(minX, minZ, maxX, maxZ)) {
      for (const e of super.extrasIn(minX, minZ, maxX, maxZ)) {
        if (seen.has(e.id)) continue
        seen.add(e.id)
        out.push(e)
      }
    }
    return out
  }

  override crossingsIn(minX: number, minZ: number, maxX: number, maxZ: number): LocalCrossing[] {
    const seen = new Set<string>()
    const out: LocalCrossing[] = []
    for (const h of this.nearest(minX, minZ, maxX, maxZ)) {
      for (const n of h.crossings) {
        if (n.x < minX || n.x >= maxX || n.z < minZ || n.z >= maxZ) continue
        const k = `${Math.round(n.x)}:${Math.round(n.z)}`
        if (seen.has(k)) continue
        seen.add(k)
        out.push(n)
      }
    }
    if (this.liveCells.touches(minX, minZ, maxX, maxZ)) {
      for (const n of super.crossingsIn(minX, minZ, maxX, maxZ)) {
        const k = `${Math.round(n.x)}:${Math.round(n.z)}`
        if (seen.has(k)) continue
        seen.add(k)
        out.push(n)
      }
    }
    return out
  }
}

// ---------------------------------------------------------------------------------------------------------
// The cell store
// ---------------------------------------------------------------------------------------------------------

const PREFETCH_KEEP = 48
const LATENCY_WINDOW = 200
/** Misses and network errors in a row, with no blob served, before the source is left alone for BREAKER_PAUSE_MS */
export const BREAKER_AFTER = 6
export const BREAKER_PAUSE_MS = 60_000
/** A cell the server did not have is not asked again for this long (a bake that lands meanwhile is picked up on a later load) */
export const MISSING_TTL_MS = 120_000
export const NET_TTL_MS = 20_000

export type FallReason = 'missing' | 'version' | 'decode' | 'net' | 'unpack' | 'paused'
export const FALL_REASONS: readonly FallReason[] = ['missing', 'version', 'decode', 'net', 'unpack', 'paused']

/** What the dev stats read (data-world-cells, the falls, the decode cost) */
export interface BlobStats {
  /** Cells served from a blob / by the live path now */
  blob: number
  live: number
  falls: Record<FallReason, number>
  /** Requests answered with a blob */
  served: number
  /** Decode + unpack of a cell on the main thread, ms */
  decodeP50: number
  decodeP95: number
  paused: boolean
  mode: 'blob' | 'live' | 'mixed' | 'none'
}

interface Rec {
  ring: Ring
  content: BlobContent
  promise: Promise<CellData>
  data?: CellData
}

export interface BlobStoreDeps {
  source: BlobSource
  network: RoadNetwork
  ground?: BlobGroundData | null
  extras?: BlobExtrasData | null
  /** The live store (same projection, same network): a cell without a usable blob is built by it, never left blank (J16) */
  fallback?: CellDataStore | null
  /** Decode off the main thread (the worker client); absent: decodeBlob runs here */
  decode?: (bytes: Uint8Array) => Promise<BlobContent>
  /** Test clock */
  now?: () => number
}

const NO_FETCHERS = {
  dem: async () => null,
  hires: async () => null,
  mvt: async () => null,
  roads: async () => null,
}

function isAbort(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === 'AbortError'
}

function pct(v: number[], q: number): number {
  if (!v.length) return 0
  const a = [...v].sort((x, y) => x - y)
  return +a[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(1)
}

/**
 * A live cell in a ride that also holds baked cells reads its heights through the blob's grid (DEM_N points, DEM_STEP_M, bilinear):
 * the border it shares with a baked neighbour then carries the same heights to the bit, whatever the terrain's curvature (the J15
 * seam of a live R1 cell against an R0 blob was the grid's interpolation, up to 6 cm at Alpe 9, plus the half step). Nodes are
 * sampled when first read, so a cell pays for the part of the grid it touches
 */
export function onBlobGrid(dem: CellDem, cell: CellId, proj: LocalProjection): CellDem {
  const side = DEM_N + 2 * DEM_MARGIN + 1
  const q = new Int32Array(side * side).fill(DEM_UNSET)
  const fill = (i: number, j: number): number => {
    const [lng, lat] = tileToLngLat(cell, (i - DEM_MARGIN) / DEM_N, (j - DEM_MARGIN) / DEM_N, 1)
    const [x, z] = proj.toLocal(lng, lat)
    return demQuant(dem.tryDemAt(x, z))
  }
  return gridDem(cell, proj, DEM_N, DEM_MARGIN, q, dem.hiresShare, dem.coarseOk, fill)
}

// Keep a single time budget for all arriving cells. A burst of completed
// fetches must not spend a separate frame budget per promise continuation.
class CellWork {
  private readonly jobs: Array<() => boolean> = []
  private running = false

  run<T>(work: Generator<void, T>, signal: AbortSignal, meter: { ms: number }): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.jobs.push(() => {
        try {
          if (signal.aborted) throw new DOMException('aborted', 'AbortError')
          const start = performance.now()
          const step = work.next()
          meter.ms += performance.now() - start
          if (!step.done) return false
          resolve(step.value)
        } catch (error: unknown) {
          reject(error)
        }
        return true
      })
      if (!this.running) {
        this.running = true
        setTimeout(this.pump, 0)
      }
    })
  }

  private readonly pump = () => {
    const end = performance.now() + 3
    do {
      if (this.jobs[0]()) this.jobs.shift()
    } while (this.jobs.length && performance.now() < end)
    if (this.jobs.length) setTimeout(this.pump, 0)
    else this.running = false
  }
}

export class BlobCellStore extends CellDataStore {
  private readonly pj: LocalProjection
  private readonly deps: BlobStoreDeps
  private readonly work = new CellWork()
  private readonly frames: FrameCache
  private readonly recs = new Map<string, Rec>()
  private readonly asked = new Map<string, Promise<BlobContent>>()
  private readonly abort = new AbortController()
  private readonly lat: number[] = []
  private readonly decodeMs: number[] = []
  private readonly mainMs = new WeakMap<BlobContent, number>()
  /** Cells served by the live path (until released) */
  private readonly liveKeys = new Set<string>()
  /** Cells the server could not give, with the time the answer stops holding */
  private readonly noBlob = new Map<string, { until: number; reason: FallReason }>()
  private readonly falls: Record<FallReason, number> = { missing: 0, version: 0, decode: 0, net: 0, unpack: 0, paused: 0 }
  private nCalls = 0
  private hitsN = 0
  private missesN = 0
  private prefetchedN = 0
  private bytesHeld = 0
  private servedN = 0
  private dead = false
  private streak = 0
  private pausedUntil = 0

  constructor(proj: LocalProjection, tier: DetailTier, deps: BlobStoreDeps) {
    super(proj, tier, NO_FETCHERS, { network: deps.network })
    this.pj = proj
    this.deps = deps
    this.frames = new FrameCache(proj)
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : performance.now()
  }

  private get paused(): boolean {
    return this.now() < this.pausedUntil
  }

  /** The blob of a cell fetched and decoded (a prefetch's promise is reused) */
  private content(cell: CellId, count: boolean): Promise<BlobContent> {
    const key = cellKey(cell)
    const have = this.asked.get(key)
    if (have) {
      if (count) this.hitsN++
      return have
    }
    if (count) this.missesN++
    const t0 = this.now()
    this.nCalls++
    const p = (async () => {
      let bytes: Uint8Array | null
      try {
        bytes = await this.deps.source(cell, this.abort.signal)
      } catch (e) {
        if (isAbort(e)) throw e
        this.noteFail()
        this.noBlob.set(key, { until: this.now() + NET_TTL_MS, reason: 'net' })
        throw new BlobSourceError('net', e instanceof Error ? e.message : 'net')
      }
      if (!bytes) {
        this.noteFail()
        this.noBlob.set(key, { until: this.now() + MISSING_TTL_MS, reason: 'missing' })
        throw new BlobSourceError('missing', `blob ${cell.z}/${cell.x}/${cell.y}: none`)
      }
      const meter = { ms: 0 }
      let c: BlobContent
      try {
        // The worker is cheap for small replies. A city has thousands of
        // typed arrays and cloning its decoded graph blocks the render thread.
        c = this.deps.decode && bytes.byteLength < 128 * 1024
          ? await this.deps.decode(bytes)
          : await this.work.run(decodeBlobSteps(bytes), this.abort.signal, meter)
      } catch (e) {
        if (isAbort(e)) throw e
        const version = e instanceof BlobFormatError && /version/.test(e.message)
        this.noBlob.set(key, { until: this.now() + MISSING_TTL_MS, reason: version ? 'version' : 'decode' })
        throw new BlobSourceError(version ? 'version' : 'decode', e instanceof Error ? e.message : 'decode')
      }
      this.streak = 0
      this.servedN++
      // Main-thread cost of the decode; with a worker only the clone's arrival is left, which no clock here sees
      this.mainMs.set(c, meter.ms)
      this.bytesHeld += bytes.byteLength
      this.lat.push(this.now() - t0)
      if (this.lat.length > LATENCY_WINDOW) this.lat.shift()
      return c
    })()
    this.asked.set(key, p)
    // A failure is not remembered here (noBlob remembers it for a while): the next ask goes to the source again
    p.catch(() => this.asked.delete(key))
    while (this.asked.size > PREFETCH_KEEP) {
      const oldest = this.asked.keys().next().value as string
      if (this.recs.has(oldest)) break
      this.asked.delete(oldest)
    }
    return p
  }

  /** A miss or a network error: after BREAKER_AFTER in a row the source is left alone for a minute (prod before the bake worker: all 404) */
  private noteFail(): void {
    this.streak++
    if (this.streak >= BREAKER_AFTER) this.pausedUntil = this.now() + BREAKER_PAUSE_MS
  }

  /** A cell to the live path */
  private goLive(cell: CellId, reason: FallReason): void {
    const key = cellKey(cell)
    if (!this.liveKeys.has(key)) {
      this.falls[reason]++
      this.liveKeys.add(key)
      const b = cellBounds(cell, this.pj)
      this.deps.ground?.liveCells.mark(key, b)
      this.deps.extras?.liveCells.mark(key, b)
    }
  }

  /** Should this cell skip the source: known live, answered "none" recently, or the breaker is open */
  private skipSource(key: string): FallReason | null {
    const no = this.noBlob.get(key)
    if (no) {
      if (this.now() < no.until) return no.reason
      this.noBlob.delete(key)
    }
    if (this.paused) return 'paused'
    return null
  }

  private live(fb: CellDataStore, cell: CellId, ring: Ring): Promise<CellData> {
    return fb.ensure(cell, ring).then((d) => (d.tightSeams || !d.dem ? d : { ...d, dem: onBlobGrid(d.dem, cell, this.pj), tightSeams: false }))
  }

  override ensure(cell: CellId, ring: Ring): Promise<CellData> {
    if (this.dead) return Promise.reject(new DOMException('aborted', 'AbortError'))
    const key = cellKey(cell)
    const fb = this.deps.fallback
    if (fb && this.liveKeys.has(key)) return this.live(fb, cell, ring)
    const old = this.recs.get(key)
    if (old && old.ring === ring) return old.data ? Promise.resolve(old.data) : old.promise
    if (fb && !old && !this.asked.has(key)) {
      const skip = this.skipSource(key)
      if (skip) {
        this.goLive(cell, skip)
        return this.live(fb, cell, ring)
      }
    }
    const load = async (): Promise<CellData> => {
      try {
        const content = old?.content ?? (await this.content(cell, true))
        if (this.dead) throw new DOMException('aborted', 'AbortError')
        const meter = { ms: 0 }
        const u = await this.work.run(unpackCellSteps(content, this.pj, this.frames, ring === 0), this.abort.signal, meter)
        if (this.recs.get(key) !== rec) throw new DOMException('released', 'AbortError')
        await this.work.run(this.network.loadSolvedSteps(u.ways, u.solved, u.nodes), this.abort.signal, meter)
        if (this.recs.get(key) !== rec) throw new DOMException('released', 'AbortError')
        // One entry per cell: its main-thread decode (none with the worker) plus its unpack
        this.decodeMs.push(meter.ms + (this.mainMs.get(content) ?? 0))
        this.mainMs.delete(content)
        const b = cellBounds(cell, this.pj)
        this.deps.ground?.dropCell(key)
        this.deps.ground?.addCell(key, content.ground)
        this.deps.extras?.addCell(key, (b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2, u.extras, u.crossings)
        const data: CellData = {
          cell,
          ring,
          dem: u.dem,
          mvt: u.mvt,
          mvtOk: u.mvtOk,
          ...(u.mvtNear.length || u.rasterNear.length ? { mvtNear: u.mvtNear, rasterNear: u.rasterNear } : {}),
          graph: { ways: u.ways, roadsOk: u.roadsOk, tiles: [] },
          network: this.network,
          tightSeams: true,
        }
        rec.data = data
        return data
      } catch (e) {
        if (isAbort(e) || !fb) throw e
        // Never a blank cell: the live path builds it
        this.recs.delete(key)
        this.asked.delete(key)
        this.deps.ground?.dropCell(key)
        this.deps.extras?.dropCell(key)
        this.goLive(cell, e instanceof BlobSourceError ? e.reason : 'unpack')
        return this.live(fb, cell, ring)
      }
    }
    const promise = load()
    // The content stays with the claim (a ring change unpacks it again); it is set once the blob has landed
    const rec: Rec = { ring, content: old?.content as BlobContent, promise }
    this.recs.set(key, rec)
    if (!old) void this.content(cell, false).then((c) => { rec.content = c }, () => undefined)
    // A cell that failed holds no claim
    promise.catch(() => {
      if (this.recs.get(key) === rec) this.recs.delete(key)
    })
    return promise
  }

  override release(cell: CellId): void {
    const key = cellKey(cell)
    if (this.liveKeys.delete(key)) {
      this.deps.fallback?.release(cell)
      this.deps.ground?.liveCells.unmark(key)
      this.deps.extras?.liveCells.unmark(key)
    }
    this.recs.delete(key)
    this.asked.delete(key)
    this.deps.ground?.dropCell(key)
    this.deps.extras?.dropCell(key)
  }

  override prefetch(cells: readonly RingedCell[]): void {
    if (this.dead) return
    const fb = this.deps.fallback
    const skipped: RingedCell[] = []
    for (const rc of cells) {
      const key = cellKey(rc.cell)
      if (this.recs.has(key) || this.asked.has(key)) continue
      if (this.liveKeys.has(key)) {
        skipped.push(rc)
        continue
      }
      if (fb && this.skipSource(key)) {
        skipped.push(rc)
        continue
      }
      this.prefetchedN++
      void this.content(rc.cell, false).catch(() => undefined)
    }
    // Cells the source will not serve warm the live tiles as the plain live store does
    if (fb && skipped.length) fb.prefetch(skipped)
  }

  blobStats(): BlobStats {
    let blob = 0
    for (const [k, r] of this.recs) if (r.data && !this.liveKeys.has(k)) blob++
    const live = this.liveKeys.size
    return {
      blob,
      live,
      falls: { ...this.falls },
      served: this.servedN,
      decodeP50: pct(this.decodeMs, 0.5),
      decodeP95: pct(this.decodeMs, 0.95),
      paused: this.paused,
      mode: blob && live ? 'mixed' : blob ? 'blob' : live ? 'live' : 'none',
    }
  }

  override stats(): CellDataStats {
    const lat = [...this.lat].sort((a, b) => a - b)
    const fs = this.deps.fallback?.stats()
    return {
      tiles: this.asked.size + (fs?.tiles ?? 0),
      bytes: this.bytesHeld + (fs?.bytes ?? 0),
      cap: this.cap,
      hits: this.hitsN + (fs?.hits ?? 0),
      misses: this.missesN + (fs?.misses ?? 0),
      fetchMsP50: lat.length ? +lat[Math.floor(lat.length / 2)].toFixed(1) : (fs?.fetchMsP50 ?? 0),
      bytesPerCell: this.recs.size ? Math.round(this.bytesHeld / this.recs.size) : (fs?.bytesPerCell ?? 0),
      cells: this.recs.size + (fs?.cells ?? 0),
      calls: this.nCalls + (fs?.calls ?? 0),
      hiresWireBytes: fs?.hiresWireBytes ?? 0,
      prefetched: this.prefetchedN + (fs?.prefetched ?? 0),
      roadsFailed: fs?.roadsFailed ?? 0,
    }
  }

  override dispose(): void {
    this.dead = true
    this.abort.abort()
    this.recs.clear()
    this.asked.clear()
    this.liveKeys.clear()
    this.deps.fallback?.dispose()
    super.dispose()
  }
}

class BlobSourceError extends Error {
  readonly reason: FallReason
  constructor(reason: FallReason, message: string) {
    super(message)
    this.reason = reason
  }
}

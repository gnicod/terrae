// World v2 ground data (job J10): the corridor sources of v1 (landcover, crops, forest type, satellite
// tint) asked per z10 cell by box instead of once along a route, because v2 has no route corridor: the
// world is whatever surrounds the rider.
//
//   GET /landcover | /crops | /forest-type | /world-tint ?bbox=minLng,minLat,maxLng,maxLat&res=...
//
// One answer per z10 cell (0.35 degrees, so it is one backend cache entry shared between riders). The
// backends' anonymous limit is 10 a minute a handler, so a 429 is waited out (Retry-After, else a growing
// pause) and asked again, never given up on; cells nearest the rider go first. A backend that predates the
// box form answers 400/404/405/422 and the source goes on by the polyline form (a serpentine whose
// corridor covers the cell), the form every deployed backend knows. Pure but for fetch and timers, both
// injectable for the tests.
import { cropAt, cropsJob, type CropGrid } from '../shared/crops'
import { decodeGridJob, type GridJob, type GridResult } from '../shared/grid-decode'
import { landcoverClassAt, landcoverJob, type LandcoverGrid, type WorldCoverClass } from '../shared/landcover'
import { leafTypeOf } from '../shared/forest-type'
import type { LeafType } from '../shared/trees'
import type { SatRef } from '../shared/sat-tint'
import { tintAt, type TintGrid } from '../shared/world-tint'
import { encodePolyline } from '../shared/zebras'
import { farCellOf, tileOfLngLat, type FarCell } from '../v2/far-plan'
import type { LocalProjection } from '../shared/projection'

/** The cell the answers are asked for: a z10 tile (the same one the far rings use) */
export const GROUND_ZOOM = 10
/** Cell sizes asked, metres (v1 asks 40 / 30 / 100 / 40: the crops go to 40 so a z10 box stays under the backend's cell cap at the equator) */
export const GROUND_RES_M = { landcover: 40, crops: 40, forest: 100, tint: 40 } as const
/** The polyline form's cell sizes: the tint's corridor cap is tighter than a box's */
const LINE_RES_M = { landcover: 40, crops: 40, forest: 100, tint: 60 } as const
/** The corridor each side of a line the backend draws, metres (for the serpentine's row spacing) */
const CORRIDOR_M = { landcover: 2000, crops: 1000, forest: 1500, tint: 1000 } as const
const PATH = { landcover: 'landcover', crops: 'crops', forest: 'forest-type', tint: 'world-tint' } as const
export type GroundKind = keyof typeof PATH

/** The backend reads COG tiles from AWS or builds a JPEG batch: a cold z10 cell takes a while */
const TIMEOUT_MS = 90000
/** Asked at once per source */
const PARALLEL = 2
/** Grids kept per source (the near cells, the far ring's landcover and a margin); the least recently wanted go first */
const KEEP = { landcover: 18, crops: 8, forest: 8, tint: 8 } as const
/** A 429 is asked again after Retry-After, else this long times the try; at most this many tries */
const BACKOFF_MS = 8000
const MAX_TRIES = 8
/** After a failure other than a 429 the cell is asked again no sooner than this */
const RETRY_AFTER_FAIL_MS = 20000

/** The query of the box form for a cell (corners to 4 decimals, about 10 m) */
export function groundBboxQuery(kind: GroundKind, c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>): string {
  return new URLSearchParams({ bbox: [c.west, c.south, c.east, c.north].map((v) => v.toFixed(4)).join(','), res: String(GROUND_RES_M[kind]) }).toString()
}

/**
 * The polyline form's line for a cell: rows west to east and back, 1.8 corridors apart, joined at their ends, so
 * the corridor the backend draws (corridorM each side) covers the whole box
 */
export function serpentine(c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>, corridorM: number): Array<[number, number]> {
  const dLat = (1.8 * corridorM) / 110574
  // Rows start 0.9 corridors in, so the first row's corridor reaches the south edge and the last one the north
  const inset = (0.9 * corridorM) / 110574
  const rows = Math.max(1, Math.ceil((c.north - c.south - 2 * inset) / dLat) + 1)
  const line: Array<[number, number]> = []
  for (let r = 0; r < rows; r++) {
    const lat = Math.min(c.north, c.south + inset + (r * (c.north - c.south - 2 * inset)) / Math.max(1, rows - 1))
    const west = r % 2 === 0
    line.push([west ? c.west : c.east, lat], [west ? c.east : c.west, lat])
  }
  return line
}

/** The query of the polyline form for a cell */
export function groundLineQuery(kind: GroundKind, c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>): string {
  return new URLSearchParams({ line: encodePolyline(serpentine(c, CORRIDOR_M[kind])), res: String(LINE_RES_M[kind]) }).toString()
}

export type Decode = (job: GridJob) => Promise<GridResult>

export interface BoxGridsStats {
  held: number
  /** Requests sent (a retry counts) */
  calls: number
  /** Cells answered by the polyline form */
  viaLine: number
  /** 429s waited out */
  throttled: number
  failed: number
  /** Cells asked and not yet answered */
  pending: number
}

export interface BoxGridsOptions<G> {
  /** Our backend's API base (DataEndpoints.api) */
  api: string
  kind: GroundKind
  parse: (res: Response, decode: Decode) => Promise<G | null>
  decode?: Decode
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** A grid landed (the ground colours may have changed) */
  onLand?: (key: string) => void
}

/** The grids of one data kind per z10 cell: asked on demand, queued nearest first, kept in a small LRU */
export class BoxGrids<G> {
  readonly kind: GroundKind
  private readonly grids = new Map<string, G>()
  private readonly used = new Map<string, number>()
  private readonly asking = new Map<string, Promise<void>>()
  private readonly queue: FarCell[] = []
  private readonly waiters = new Map<string, Array<() => void>>()
  private readonly coolUntil = new Map<string, number>()
  private readonly gaveUp = new Set<string>()
  private readonly opts: BoxGridsOptions<G>
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private boxForm = true
  private running = 0
  private tick = 0
  private last: { west: number; south: number; east: number; north: number; g: G | undefined } | null = null
  calls = 0
  viaLine = 0
  throttled = 0
  failed = 0

  constructor(opts: BoxGridsOptions<G>) {
    this.opts = opts
    this.kind = opts.kind
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a))
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.now = opts.now ?? (() => performance.now())
  }

  /** The grid of the z10 cell holding a point, undefined while it is asked, after a failure, and where it has none */
  at(lng: number, lat: number): G | undefined {
    const l = this.last
    if (l && lng >= l.west && lng < l.east && lat >= l.south && lat < l.north) return l.g
    const t = tileOfLngLat(lng, lat, GROUND_ZOOM)
    const n = 2 ** GROUND_ZOOM
    const west = (t.x / n) * 360 - 180
    const east = ((t.x + 1) / n) * 360 - 180
    const lat0 = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI
    const north = lat0(t.y)
    const south = lat0(t.y + 1)
    const g = this.grids.get(`${GROUND_ZOOM}/${t.x}/${t.y}`)
    this.last = { west, south, east, north, g }
    return g
  }

  has(key: string): boolean {
    return this.grids.has(key)
  }

  /**
   * Ask for the cells not held (nearest first as given). The promise settles when every one has an answer or has
   * been given up on; a cell in cool-down after a failure is not asked again yet
   */
  ensure(cells: readonly FarCell[]): Promise<void> {
    const all: Array<Promise<void>> = []
    for (const c of cells) {
      this.used.set(c.key, ++this.tick)
      if (this.grids.has(c.key) || this.gaveUp.has(c.key)) continue
      if ((this.coolUntil.get(c.key) ?? 0) > this.now()) continue
      let p = this.asking.get(c.key)
      if (!p) {
        p = new Promise<void>((resolve) => {
          const w = this.waiters.get(c.key) ?? []
          w.push(resolve)
          this.waiters.set(c.key, w)
        })
        this.asking.set(c.key, p)
        this.queue.push(c)
      } else {
        // Asked again with a nearer wish: move it up
        const q = this.queue.findIndex((x) => x.key === c.key)
        if (q > 0) this.queue.unshift(...this.queue.splice(q, 1))
      }
      all.push(p)
    }
    this.pump()
    return Promise.all(all).then(() => undefined)
  }

  private pump(): void {
    while (this.running < PARALLEL && this.queue.length) {
      const c = this.queue.shift()!
      this.running++
      void this.ask(c).finally(() => {
        this.running--
        this.asking.delete(c.key)
        for (const r of this.waiters.get(c.key) ?? []) r()
        this.waiters.delete(c.key)
        this.pump()
      })
    }
  }

  private async get(query: string): Promise<Response | null> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    this.calls++
    try {
      return await this.fetchImpl(`${this.opts.api}/${PATH[this.kind]}?${query}`, { signal: ctrl.signal, credentials: 'omit' })
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** One cell: the box form, waiting out 429s, the polyline form where the box form is not known */
  private async ask(c: FarCell): Promise<void> {
    let res: Response | null = null
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      res = this.boxForm ? await this.get(groundBboxQuery(this.kind, c)) : null
      if (this.boxForm && res && [400, 404, 405, 422].includes(res.status)) this.boxForm = false
      if (!this.boxForm && !(res && res.ok)) {
        this.viaLine++
        res = await this.get(groundLineQuery(this.kind, c))
      } else if (this.boxForm && res && res.status === 413) {
        // A box too big for the backend's caps: this cell by the line (its corridor is narrower), the next by the box
        this.viaLine++
        res = await this.get(groundLineQuery(this.kind, c))
      }
      if (res && res.status === 429) {
        this.throttled++
        const ra = Number(res.headers?.get?.('Retry-After'))
        await this.sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 90) * 1000 : BACKOFF_MS * (tries + 1))
        continue
      }
      break
    }
    if (!res || !res.ok) {
      this.failed++
      // A client error is final (the backend cannot answer this cell); a server error or a lost network is tried again later
      if (res && res.status >= 400 && res.status < 500) this.gaveUp.add(c.key)
      else this.coolUntil.set(c.key, this.now() + RETRY_AFTER_FAIL_MS)
      return
    }
    let g: G | null = null
    try {
      g = await this.opts.parse(res, this.opts.decode ?? (async (j) => decodeGridJob(j)))
    } catch {
      g = null
    }
    if (!g) {
      this.failed++
      this.coolUntil.set(c.key, this.now() + RETRY_AFTER_FAIL_MS)
      return
    }
    this.grids.set(c.key, g)
    this.last = null
    this.evict()
    this.opts.onLand?.(c.key)
  }

  private evict(): void {
    const keep = KEEP[this.kind]
    while (this.grids.size > keep) {
      let oldest = ''
      let at = Infinity
      for (const k of this.grids.keys()) {
        const u = this.used.get(k) ?? 0
        if (u < at) {
          at = u
          oldest = k
        }
      }
      if (!oldest) return
      this.grids.delete(oldest)
      this.used.delete(oldest)
    }
  }

  /** stats().held without the object (E4: the per-frame readers allocate nothing) */
  get heldCount(): number {
    return this.grids.size
  }

  stats(): BoxGridsStats {
    return { held: this.grids.size, calls: this.calls, viaLine: this.viaLine, throttled: this.throttled, failed: this.failed, pending: this.asking.size }
  }
}

const readClassGrid = async <M extends object>(res: Response, decode: Decode, job: (j: unknown) => { meta: M; job: GridJob } | null): Promise<(M & { rows: Extract<GridResult, { kind: 'class' }>['rows'] }) | null> => {
  const j = job(await res.json())
  if (!j) return null
  const r = await decode(j.job)
  return r.kind === 'class' ? { ...j.meta, rows: r.rows } : null
}

/** The four sources of the ground look, one BoxGrids each, over the session's projection */
export class GroundData {
  readonly landcover: BoxGrids<LandcoverGrid>
  readonly crops: BoxGrids<CropGrid>
  readonly forest: BoxGrids<CropGrid>
  readonly tint: BoxGrids<TintGrid>
  private readonly proj: LocalProjection
  /** Counts every grid that landed: the ground colours are repainted when it moves */
  version = 0

  /** J14: the grids a blob cell store serves (blob-data.ts) replace the live ones through this factory */
  constructor(proj: LocalProjection, o: { api: string; decode?: Decode; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; make?: <G>(opts: BoxGridsOptions<G>) => BoxGrids<G> }) {
    this.proj = proj
    const common = { api: o.api, decode: o.decode, fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now, onLand: () => { this.version++ } }
    const make = o.make ?? (<G,>(opts: BoxGridsOptions<G>) => new BoxGrids<G>(opts))
    this.landcover = make<LandcoverGrid>({ ...common, kind: 'landcover', parse: (r, d) => readClassGrid(r, d, landcoverJob) })
    this.crops = make<CropGrid>({ ...common, kind: 'crops', parse: (r, d) => readClassGrid(r, d, cropsJob) })
    this.forest = make<CropGrid>({ ...common, kind: 'forest', parse: (r, d) => readClassGrid(r, d, cropsJob) })
    this.tint = make<TintGrid>({
      ...common,
      kind: 'tint',
      parse: async (r, d) => {
        const res = await d({ kind: 'tint', buf: await r.arrayBuffer() })
        return res.kind === 'tint' ? res.grid : null
      },
    })
  }

  /** The z10 cells meeting a box in the session frame (nearest the box centre first) */
  cellsOf(minX: number, minZ: number, maxX: number, maxZ: number): FarCell[] {
    const a = this.proj.toLngLat(minX, minZ)
    const b = this.proj.toLngLat(maxX, maxZ)
    const west = Math.min(a[0], b[0])
    const east = Math.max(a[0], b[0])
    const south = Math.min(a[1], b[1])
    const north = Math.max(a[1], b[1])
    const t0 = tileOfLngLat(west, north, GROUND_ZOOM)
    const t1 = tileOfLngLat(east, south, GROUND_ZOOM)
    const out: Array<{ c: FarCell; d: number }> = []
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    for (let y = t0.y; y <= t1.y; y++) {
      for (let x = t0.x; x <= t1.x; x++) {
        const c = farCellOf({ z: GROUND_ZOOM, x, y }, this.proj)
        out.push({ c, d: Math.hypot((c.minX + c.maxX) / 2 - cx, (c.minZ + c.maxZ) / 2 - cz) })
      }
    }
    return out.sort((p, q) => p.d - q.d).map((o) => o.c)
  }

  /** The near ground's four sources for a box; settles when all answered or gave up (a landing repaints what was built before it) */
  ensureNear(minX: number, minZ: number, maxX: number, maxZ: number): Promise<void> {
    const cells = this.cellsOf(minX, minZ, maxX, maxZ)
    return Promise.all([this.landcover.ensure(cells), this.tint.ensure(cells), this.crops.ensure(cells), this.forest.ensure(cells)]).then(() => undefined)
  }

  /** The far ground's landcover for cells (not waited for) */
  ensureFar(cells: readonly FarCell[]): void {
    void this.landcover.ensure(cells)
  }

  /** The WorldCover class at a point in the session frame; 0 = unknown */
  landcoverAt(x: number, z: number): WorldCoverClass {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const g = this.landcover.at(lng, lat)
    return g ? landcoverClassAt(g, lng, lat) : 0
  }

  /** The crop under a point, '' = unknown */
  cropAt(x: number, z: number): string {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const g = this.crops.at(lng, lat)
    return g ? cropAt(g, lng, lat) : ''
  }

  /** The leaf type of the wood at a point, undefined = unknown */
  leafAt(x: number, z: number): LeafType | undefined {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const g = this.forest.at(lng, lat)
    return g ? leafTypeOf(cropAt(g, lng, lat)) : undefined
  }

  /** J14: the tint reference a bake fixed for the route (ground-look.ts uses it instead of the first grid to land); null = derive it live */
  fixedSatRef(): SatRef | null {
    return null
  }

  /** The satellite grid under a point, null = none yet */
  tintGridAt(lng: number, lat: number): TintGrid | null {
    return this.tint.at(lng, lat) ?? null
  }

  tintAt(x: number, z: number): [number, number, number] | null {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const g = this.tint.at(lng, lat)
    return g ? tintAt(g, lng, lat) : null
  }

  stats() {
    return { landcover: this.landcover.stats(), crops: this.crops.stats(), forest: this.forest.stats(), tint: this.tint.stats(), version: this.version }
  }
}

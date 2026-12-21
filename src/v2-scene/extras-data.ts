// World v2 per-cell sources of OSM extras and marked crossings (job J12).
//
// The backend answers both by box (GET /world/extras?bbox=, GET /pois/crossings?bbox=), one z13 tile a request
// (a z14 cell's R0 3x3 touches at most four of them). The ask is the BoxGrids one of the ground sources: the box
// form, the polyline form (a serpentine across the tile) where the box form is not known (400 / 404 / 405 / 422)
// or the box too big (413), a 429 waited out (Retry-After, else a growing back-off) and never answered by the other
// form, a client error final, a server error or lost network tried again after a cool-down. A failure leaves the
// tile without extras (never invented ones).

import { encodePolyline, parseCrossings } from '../shared/zebras'
import type { LocalProjection } from '../shared/projection'
import { farCellOf, tileOfLngLat, type FarCell } from '../v2/far-plan'
import { parseWorldExtras, type WorldExtra } from '../shared-scene/extras-source'
import { serpentine } from './ground-sources'

/** The tile asked: z13 (about 4.9 km at the equator, 3.4 km at 45 degrees) */
export const EXTRAS_ZOOM = 13
const TIMEOUT_MS = 60000
const PARALLEL = 2
/** Tiles kept per source (the near 3x3 touches four, the stream keeps a ring around it) */
const KEEP = 12
const BACKOFF_MS = 8000
const MAX_TRIES = 8
const RETRY_AFTER_FAIL_MS = 20000
const PATH = { extras: 'world/extras', crossings: 'pois/crossings' } as const
/** The serpentine rows of the polyline form: the backend's corridor each side is wider for crossings (450 m) than the extras' near one */
const CORRIDOR_M = { extras: 600, crossings: 450 } as const

export type FeedKind = keyof typeof PATH

/** A marked crossing in the session frame */
export interface LocalCrossing {
  x: number
  z: number
}

export function extrasBboxQuery(c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>): string {
  return new URLSearchParams({ bbox: [c.west, c.south, c.east, c.north].map((v) => v.toFixed(4)).join(',') }).toString()
}

export function extrasLineQuery(kind: FeedKind, c: Pick<FarCell, 'west' | 'south' | 'east' | 'north'>): string {
  return new URLSearchParams({ line: encodePolyline(serpentine(c, CORRIDOR_M[kind])) }).toString()
}

export interface FeedStats {
  held: number
  calls: number
  viaLine: number
  throttled: number
  failed: number
  pending: number
}

export interface TileFeedOptions<T> {
  /** Our backend's API base (DataEndpoints.api) */
  api: string
  kind: FeedKind
  parse: (json: unknown) => T | null
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  onLand?: (key: string) => void
}

export class TileFeed<T> {
  readonly kind: FeedKind
  private readonly tiles = new Map<string, T>()
  private readonly used = new Map<string, number>()
  private readonly asking = new Map<string, Promise<void>>()
  private readonly queue: FarCell[] = []
  private readonly waiters = new Map<string, Array<() => void>>()
  private readonly coolUntil = new Map<string, number>()
  private readonly gaveUp = new Set<string>()
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private boxForm = true
  private running = 0
  private tick = 0
  calls = 0
  viaLine = 0
  throttled = 0
  failed = 0

  private readonly opts: TileFeedOptions<T>

  constructor(opts: TileFeedOptions<T>) {
    this.opts = opts
    this.kind = opts.kind
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a))
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.now = opts.now ?? (() => performance.now())
  }

  get(key: string): T | undefined {
    if (this.tiles.has(key)) this.used.set(key, ++this.tick)
    return this.tiles.get(key)
  }

  has(key: string): boolean {
    return this.tiles.has(key)
  }

  /** True when the tile has an answer or will never get one (given up on): a cell build need not wait for it */
  settled(key: string): boolean {
    return this.tiles.has(key) || this.gaveUp.has(key) || (this.coolUntil.get(key) ?? 0) > this.now()
  }

  ensure(cells: readonly FarCell[]): Promise<void> {
    const all: Array<Promise<void>> = []
    for (const c of cells) {
      this.used.set(c.key, ++this.tick)
      if (this.tiles.has(c.key) || this.gaveUp.has(c.key)) continue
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

  private async fetchQuery(query: string): Promise<Response | null> {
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

  private async ask(c: FarCell): Promise<void> {
    let res: Response | null = null
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      res = this.boxForm ? await this.fetchQuery(extrasBboxQuery(c)) : null
      if (this.boxForm && res && [400, 404, 405, 422].includes(res.status)) this.boxForm = false
      if (!this.boxForm && !(res && res.ok)) {
        this.viaLine++
        res = await this.fetchQuery(extrasLineQuery(this.kind, c))
      } else if (this.boxForm && res && res.status === 413) {
        this.viaLine++
        res = await this.fetchQuery(extrasLineQuery(this.kind, c))
      }
      // A 429 is waited out and asked again by the same form, never answered by the other one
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
      if (res && res.status >= 400 && res.status < 500 && res.status !== 429) this.gaveUp.add(c.key)
      else this.coolUntil.set(c.key, this.now() + RETRY_AFTER_FAIL_MS)
      return
    }
    let parsed: T | null = null
    try {
      parsed = this.opts.parse(await res.json())
    } catch {
      parsed = null
    }
    if (!parsed) {
      this.failed++
      this.coolUntil.set(c.key, this.now() + RETRY_AFTER_FAIL_MS)
      return
    }
    this.tiles.set(c.key, parsed)
    this.evict()
    this.opts.onLand?.(c.key)
  }

  private evict(): void {
    while (this.tiles.size > KEEP) {
      let oldest = ''
      let at = Infinity
      for (const k of this.tiles.keys()) {
        const u = this.used.get(k) ?? 0
        if (u < at) {
          at = u
          oldest = k
        }
      }
      if (!oldest) return
      this.tiles.delete(oldest)
      this.used.delete(oldest)
    }
  }

  stats(): FeedStats {
    return { held: this.tiles.size, calls: this.calls, viaLine: this.viaLine, throttled: this.throttled, failed: this.failed, pending: this.asking.size }
  }
}

/** Does a feature touch a box (a point inside, or a line's bounding box meeting it)? */
export function extraTouches(e: WorldExtra, minX: number, minZ: number, maxX: number, maxZ: number): boolean {
  if (e.point) return e.point[0] >= minX && e.point[0] < maxX && e.point[1] >= minZ && e.point[1] < maxZ
  if (!e.line) return false
  let x0 = Infinity
  let x1 = -Infinity
  let z0 = Infinity
  let z1 = -Infinity
  for (const [x, z] of e.line) {
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  return x1 >= minX && x0 < maxX && z1 >= minZ && z0 < maxZ
}

/** The two feeds over the session's projection */
export class ExtrasData {
  readonly extras: TileFeed<WorldExtra[]>
  readonly crossings: TileFeed<LocalCrossing[]>
  private readonly proj: LocalProjection
  /** Counts every tile that landed (a cell built before its extras came attaches them late when it moves) */
  version = 0

  constructor(proj: LocalProjection, o: { api: string; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }) {
    this.proj = proj
    const common = { api: o.api, fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now, onLand: () => { this.version++ } }
    this.extras = new TileFeed<WorldExtra[]>({ ...common, kind: 'extras', parse: (j) => parseWorldExtras(j, proj) })
    this.crossings = new TileFeed<LocalCrossing[]>({
      ...common,
      kind: 'crossings',
      parse: (j) => {
        if (!j || !Array.isArray((j as { elements?: unknown }).elements)) return null
        return parseCrossings(j).map((n) => {
          const [x, z] = proj.toLocal(n.lng, n.lat)
          return { x, z }
        })
      },
    })
  }

  /** The z13 tiles meeting a box in the session frame, nearest its centre first */
  cellsOf(minX: number, minZ: number, maxX: number, maxZ: number): FarCell[] {
    const a = this.proj.toLngLat(minX, minZ)
    const b = this.proj.toLngLat(maxX, maxZ)
    const t0 = tileOfLngLat(Math.min(a[0], b[0]), Math.max(a[1], b[1]), EXTRAS_ZOOM)
    const t1 = tileOfLngLat(Math.max(a[0], b[0]), Math.min(a[1], b[1]), EXTRAS_ZOOM)
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    const out: Array<{ c: FarCell; d: number }> = []
    for (let y = t0.y; y <= t1.y; y++) {
      for (let x = t0.x; x <= t1.x; x++) {
        const c = farCellOf({ z: EXTRAS_ZOOM, x, y }, this.proj)
        out.push({ c, d: Math.hypot((c.minX + c.maxX) / 2 - cx, (c.minZ + c.maxZ) / 2 - cz) })
      }
    }
    return out.sort((p, q) => p.d - q.d).map((o) => o.c)
  }

  /** Ask for the tiles under a box; settles when all answered or gave up */
  ensureNear(minX: number, minZ: number, maxX: number, maxZ: number): Promise<void> {
    const cells = this.cellsOf(minX, minZ, maxX, maxZ)
    return Promise.all([this.extras.ensure(cells), this.crossings.ensure(cells)]).then(() => undefined)
  }

  /** Have the tiles under a box all landed (or given up)? */
  settledNear(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    return this.cellsOf(minX, minZ, maxX, maxZ).every((c) => this.extras.settled(c.key) && this.crossings.settled(c.key))
  }

  /** The extras touching a box (a feature met by two tiles' answers once, by id) */
  extrasIn(minX: number, minZ: number, maxX: number, maxZ: number): WorldExtra[] {
    const seen = new Set<string>()
    const out: WorldExtra[] = []
    for (const c of this.cellsOf(minX, minZ, maxX, maxZ)) {
      for (const e of this.extras.get(c.key) ?? []) {
        if (seen.has(e.id) || !extraTouches(e, minX, minZ, maxX, maxZ)) continue
        seen.add(e.id)
        out.push(e)
      }
    }
    return out
  }

  crossingsIn(minX: number, minZ: number, maxX: number, maxZ: number): LocalCrossing[] {
    const out: LocalCrossing[] = []
    const seen = new Set<string>()
    for (const c of this.cellsOf(minX, minZ, maxX, maxZ)) {
      for (const n of this.crossings.get(c.key) ?? []) {
        if (n.x < minX || n.x >= maxX || n.z < minZ || n.z >= maxZ) continue
        const k = `${Math.round(n.x)}:${Math.round(n.z)}`
        if (seen.has(k)) continue
        seen.add(k)
        out.push(n)
      }
    }
    return out
  }

  stats() {
    return { extras: this.extras.stats(), crossings: this.crossings.stats(), version: this.version }
  }
}

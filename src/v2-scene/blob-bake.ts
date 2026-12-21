// J16: ask the backend to bake the cells of the ride (POST /v1/world/bake), then watch the job.
//
// Fire and forget: one request per route per page, no retry, no toast. Every failure (not logged in, throttled, no worker,
// offline) ends in a quiet status line for the dev stats and the ride stays on whatever cells it has: blob where baked, live
// elsewhere. Cells that get baked while the rider is out are read on their next load only (BlobCellStore never swaps a live cell)

import type { RoutePoint } from '../engine/route-point'

/** Mirror of MAX_TRACK_POINTS and MAX_TRACK_KM in backend/src/world-cells/world-cells.constants.ts */
export const BAKE_MAX_POINTS = 2000
export const BAKE_MAX_KM = 200
/** One status poll per this long, at most */
export const BAKE_POLL_MS = 10_000

export type BakeTrack = Array<[number, number, number]>

/**
 * The track the backend bakes from. The world projects from points[0] (create-world-v2: localProjection(points[0])) and the
 * bake projects from track[0], so the first point and the order are kept; a long route is thinned the way the backend's
 * thinTrack does (first and last kept, evenly by index). null when the route cannot be baked (too few points, too long)
 */
export function bakeTrackOf(points: readonly Pick<RoutePoint, 'lng' | 'lat' | 'elevation'>[]): BakeTrack | null {
  if (points.length < 2) return null
  const n = points.length
  const idx: number[] = []
  if (n <= BAKE_MAX_POINTS) for (let i = 0; i < n; i++) idx.push(i)
  else for (let i = 0; i < BAKE_MAX_POINTS; i++) idx.push(Math.round((i * (n - 1)) / (BAKE_MAX_POINTS - 1)))
  const out: BakeTrack = []
  for (const i of idx) {
    const p = points[i]
    if (!Number.isFinite(p.lng) || !Number.isFinite(p.lat) || Math.abs(p.lng) > 180 || Math.abs(p.lat) > 85) return null
    out.push([p.lng, p.lat, Number.isFinite(p.elevation) ? p.elevation : 0])
  }
  let km = 0
  for (let i = 1; i < out.length; i++) km += haversineKm(out[i - 1], out[i])
  return km > BAKE_MAX_KM ? null : out
}

function haversineKm(a: readonly number[], b: readonly number[]): number {
  const r = Math.PI / 180
  const dLat = (b[1] - a[1]) * r
  const dLng = (b[0] - a[0]) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}

/** A cheap identity of a track (the same route twice is one request) */
export function bakeKeyOf(track: BakeTrack): string {
  let h = 2166136261
  for (const p of track) {
    h = Math.imul(h ^ Math.round(p[0] * 1e5), 16777619)
    h = Math.imul(h ^ Math.round(p[1] * 1e5), 16777619)
  }
  return `${track.length}:${(h >>> 0).toString(36)}`
}

/** POST /world/bake (World v2 baked cells): the corridor in route order and the job that bakes what is missing */
export interface WorldBakePlan {
  jobId: string
  cells: Array<{ z: number; x: number; y: number; state: 'baked' | 'pending' }>
}

/** GET /world/bake/:jobId; errors holds 'no bake worker' while nothing consumes the queue */
export interface WorldBakeStatus {
  jobId: string
  state: 'queued' | 'running' | 'done' | 'failed'
  done: number
  total: number
  msPerCell: number | null
  errors: string[]
}

/**
 * Who asks the backend for a bake (E8d: injected through WorldV2Options.bake; the ride app passes its API client, a world with
 * no client asks for nothing)
 */
export interface BakeClient {
  bakeWorld(track: BakeTrack, signal?: AbortSignal): Promise<WorldBakePlan>
  getWorldBake(jobId: string, signal?: AbortSignal): Promise<WorldBakeStatus>
}

/** Routes asked for in this page: a second ride on the same route does not ask again */
const asked = new Set<string>()
export function resetBakeRequests(): void {
  asked.clear()
}

export class BakeTracker {
  private readonly api: BakeClient
  private readonly abort = new AbortController()
  private timer: ReturnType<typeof setTimeout> | null = null
  private jobId: string | null = null
  private text = 'off'
  private dead = false
  /** Requests made (the tests read it) */
  calls = 0

  constructor(api: BakeClient) {
    this.api = api
  }

  /** The dev stats line: off | sent | none (nothing to bake) | cached n/n | queued d/t | running d/t | done d/t | no-worker | denied | error */
  line(): string {
    return this.text
  }

  /** Ask once for this route; a no-op when it was asked already */
  start(points: readonly Pick<RoutePoint, 'lng' | 'lat' | 'elevation'>[]): void {
    if (this.dead || this.jobId || this.text !== 'off') return
    const track = bakeTrackOf(points)
    if (!track) {
      this.text = 'none'
      return
    }
    const key = bakeKeyOf(track)
    if (asked.has(key)) {
      this.text = 'asked'
      return
    }
    asked.add(key)
    this.text = 'sent'
    this.calls++
    void this.api.bakeWorld(track, this.abort.signal).then(
      (plan) => {
        if (this.dead) return
        const total = plan.cells.length
        const baked = plan.cells.filter((c) => c.state === 'baked').length
        this.jobId = plan.jobId
        if (total > 0 && baked >= total) {
          this.text = `cached ${baked}/${total}`
          return
        }
        this.text = `queued ${baked}/${total}`
        this.schedule()
      },
      (e) => this.fail(e),
    )
  }

  private schedule(): void {
    if (this.dead || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.poll()
    }, BAKE_POLL_MS)
  }

  private async poll(): Promise<void> {
    if (this.dead || !this.jobId) return
    this.calls++
    let s: WorldBakeStatus
    try {
      s = await this.api.getWorldBake(this.jobId, this.abort.signal)
    } catch (e) {
      this.fail(e)
      return
    }
    if (this.dead) return
    if (s.errors.some((m) => /no bake worker/i.test(m))) {
      this.text = 'no-worker'
      return
    }
    if (s.state === 'done') {
      this.text = `done ${s.done}/${s.total}`
      return
    }
    if (s.state === 'failed') {
      this.text = `failed ${s.done}/${s.total}`
      return
    }
    this.text = `${s.state} ${s.done}/${s.total}`
    this.schedule()
  }

  private fail(e: unknown): void {
    if (this.dead) return
    const status = (e as { status?: number } | null)?.status
    this.text = status === 401 || status === 403 ? 'denied' : status === 429 ? 'throttled' : 'error'
  }

  stop(): void {
    this.dead = true
    this.abort.abort()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

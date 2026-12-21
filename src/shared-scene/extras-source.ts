// OSM extras the vector tiles lack (hedges and walls, power lines and pylons, wind turbines,
// towers and masts, memorials and wayside crosses, fountains, tree rows, km stones, marinas and
// piers, aerialways, named saddles, dams...): asked piece by piece along the route (30 km each,
// the start first) when the world opens, through our backend (GET /world/extras, Overpass,
// cached there 30 days). Features come
// back in world metres; a failure leaves the world without them (never invented). Not wired yet.

import type { LocalProjection } from '../shared/projection'
import { encodePolyline, thinLine } from '../shared/zebras'

/** The backend tries two Overpass mirrors within 55 s */
const TIMEOUT_MS = 58000
/** One request covers at most this much route (the backend refuses over 35 km: one Overpass query must finish in 25 s) */
export const EXTRAS_PIECE_M = 30000

/** The route thinned to 200 m, cut in pieces of at most `pieceM` (each piece starts where the last ended) */
export function extrasPieces(points: ReadonlyArray<{ lng: number; lat: number; distance: number }>, pieceM = EXTRAS_PIECE_M): Array<Array<[number, number]>> {
  const line = thinLine(points, 200)
  const out: Array<Array<[number, number]>> = []
  let piece: Array<[number, number]> = [line[0]]
  let acc = 0
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]]
    const d = Math.hypot((b[0] - a[0]) * 111320 * Math.cos((b[1] * Math.PI) / 180), (b[1] - a[1]) * 111320)
    if (acc + d > pieceM && piece.length > 1) {
      out.push(piece)
      piece = [a]
      acc = 0
    }
    piece.push(b)
    acc += d
  }
  if (piece.length > 1) out.push(piece)
  return out
}

export type ExtraKind =
  | 'hedge' | 'wall' | 'fence' | 'retaining_wall' | 'guard_rail' | 'city_wall' | 'tree_row'
  | 'memorial' | 'wayside_cross' | 'wayside_shrine' | 'monument' | 'fountain' | 'drinking_water' | 'water_well' | 'lavoir' | 'milestone'
  | 'cross' | 'water_tower' | 'snow_fence' | 'snow_net' | 'square' | 'cycling_track' | 'avalanche_gallery'
  | 'power_pole' | 'minor_line' | 'power_line' | 'power_tower' | 'wind_turbine'
  | 'tower' | 'mast' | 'observatory' | 'lighthouse' | 'headframe' | 'pier' | 'breakwater' | 'spoil_heap'
  | 'dam' | 'weir' | 'cliff' | 'peak' | 'saddle' | 'marina' | 'slipway' | 'aerialway' | 'piste'
  | 'winter_sports' | 'free_flying'

export interface WorldExtra {
  kind: ExtraKind
  /** OSM id, n123 / w456 */
  id: string
  /** A point, or a line / closed ring, in world metres [x, z] */
  point?: [number, number]
  line?: Array<[number, number]>
  tags: Record<string, string>
}

/** Things standing at a spot, which OSM may draw as an area (a fountain basin, a lavoir, a shrine): one point */
export const POINT_KINDS: ReadonlySet<ExtraKind> = new Set<ExtraKind>([
  'memorial', 'wayside_cross', 'wayside_shrine', 'monument', 'fountain', 'drinking_water', 'water_well', 'lavoir', 'cross', 'water_tower',
])

/** The backend answer → features in world metres (malformed ones left out) */
export function parseWorldExtras(json: unknown, proj: Pick<LocalProjection, 'toLocal'>): WorldExtra[] | null {
  const a = json as { v?: number; features?: Array<{ k?: unknown; id?: unknown; p?: unknown; l?: unknown; t?: unknown }> }
  if (!a || a.v !== 1 || !Array.isArray(a.features)) return null
  const ok = (p: unknown): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])
  const out: WorldExtra[] = []
  for (const f of a.features) {
    if (typeof f.k !== 'string' || typeof f.id !== 'string') continue
    const e: WorldExtra = { kind: f.k as ExtraKind, id: f.id, tags: (f.t && typeof f.t === 'object' ? f.t : {}) as Record<string, string> }
    if (ok(f.p)) e.point = proj.toLocal(f.p[0], f.p[1])
    else if (Array.isArray(f.l)) {
      const line = (f.l as unknown[]).filter(ok).map((p) => proj.toLocal(p[0], p[1]))
      if (line.length < 2) continue
      if (POINT_KINDS.has(e.kind)) {
        // An older answer (or a mirror) with an area for a thing at a spot: its centre and size
        let x0 = Infinity
        let x1 = -Infinity
        let z0 = Infinity
        let z1 = -Infinity
        for (const [x, z] of line) {
          x0 = Math.min(x0, x)
          x1 = Math.max(x1, x)
          z0 = Math.min(z0, z)
          z1 = Math.max(z1, z)
        }
        e.point = [(x0 + x1) / 2, (z0 + z1) / 2]
        if (e.tags.size === undefined) e.tags = { ...e.tags, size: String(Math.round(Math.max(x1 - x0, z1 - z0) * 10) / 10) }
      } else e.line = line
    } else continue
    out.push(e)
  }
  return out
}

export interface WorldExtrasSource {
  ready: Promise<boolean>
  extras(): WorldExtra[]
  /** Pieces answered so far, of how many (the ride's start comes first) */
  progress(): { done: number; total: number }
  /** The features of some kinds */
  ofKind(...kinds: ExtraKind[]): WorldExtra[]
}

/** The pieces answered so far cover the route up to `endM` (pieces come in route order) */
export function extrasCover(src: Pick<WorldExtrasSource, 'progress'>, endM: number): boolean {
  const { done, total } = src.progress()
  return total > 0 && (done >= total || done * EXTRAS_PIECE_M >= endM)
}

export function createWorldExtrasSource(
  /** Our backend's API base (DataEndpoints.api) */
  api: string,
  points: ReadonlyArray<{ lng: number; lat: number; distance: number }>,
  proj: Pick<LocalProjection, 'toLocal'>,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): WorldExtrasSource {
  let list: WorldExtra[] = []
  const seen = new Set<string>()
  const pieces = points.length >= 2 ? extrasPieces(points) : []
  let done = 0
  // Piece by piece from the start, so the first kilometres fill in first; a failed piece is skipped
  const ready = (async () => {
    let any = false
    for (const piece of pieces) {
      if (signal?.aborted) break
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
      const stop = () => ctrl.abort()
      signal?.addEventListener('abort', stop)
      try {
        const res = await fetchImpl(`${api}/world/extras?${new URLSearchParams({ line: encodePolyline(piece) })}`, { signal: ctrl.signal, credentials: 'omit' })
        const parsed = res.ok ? parseWorldExtras(await res.json(), proj) : null
        if (parsed) {
          any = true
          // Pieces overlap at their ends: one feature once
          const fresh = parsed.filter((e) => !seen.has(e.id))
          for (const e of fresh) seen.add(e.id)
          list = list.concat(fresh)
        }
      } catch {
        // Keep going with the next piece
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        done++
      }
    }
    return any
  })()
  return {
    ready,
    extras: () => list,
    progress: () => ({ done, total: pieces.length }),
    ofKind: (...kinds) => list.filter((e) => kinds.includes(e.kind)),
  }
}

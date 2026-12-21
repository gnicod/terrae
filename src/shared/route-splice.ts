// A route swapped ahead (free ride turns, leaving a planned route): the world's road changes from a
// junction on while the rider rides. The ridden past never changes: every track sample before
// `keepS` is copied from the live track (bridges a chunk already straightened stay straight), the
// new road's heights are eased onto it over SPLICE_EASE_M, and the projection stays the first
// point's. Pure (the tiles worker runs it, off the frame; tests run it directly).

import type { RoutePoint } from '../engine/route-point'
import type { LocalProjection } from './projection'
import { buildTrack, type Track } from './route-track'
import { DistanceField, type DistanceFieldData } from './route-index'
import { CORRIDOR_HALF_WIDTH_M } from './corridor'
import { mergeRepeatedPasses, type LegMerge } from './route-legs'
import { ChunkOwners, chunkAt, chunkRanges, OWNER_CELL_M, OWNER_PAD_M, type ChunkOwnersData, type ChunkRange } from './chunk-plan'
import { climbSummits, type Summit } from './life'
import { routeLoops, type Roundabout } from './roundabouts'

/** The road is kept this far before the junction (the track's corners are softened over ±16 m) */
export const SPLICE_BACK_M = 20
/** The new road's heights meet the kept road's over this far */
export const SPLICE_EASE_M = 150

/** What a swap hands the world: the new road and everything derived from it, as plain data */
export interface SplicedRoute {
  track: Track
  legs: LegMerge
  field: DistanceFieldData
  owners: ChunkOwnersData
  ranges: ChunkRange[]
  summits: Summit[]
  loops: Roundabout[]
  /** Track samples before this (metres) are the live track's, unchanged */
  keepS: number
  /** Chunks to build again: from the junction's chunk on, a changed range, or corridor ground that changed owner */
  stale: number[]
  ms: number
}

/** The live road a swap starts from */
export interface SpliceBase {
  track: Track
  legs: LegMerge
  ranges: readonly ChunkRange[]
  owners: ChunkOwnersData
}

/** Track metres of point `idx` (as buildTrack measures them: local frame, near-duplicates skipped) */
export function trackMetresAt(points: readonly RoutePoint[], proj: Pick<LocalProjection, 'toLocal'>, idx: number): number {
  let acc = 0
  let [px, pz] = proj.toLocal(points[0].lng, points[0].lat)
  for (let i = 1; i <= Math.min(idx, points.length - 1); i++) {
    const [x, z] = proj.toLocal(points[i].lng, points[i].lat)
    const d = Math.hypot(x - px, z - pz)
    if (d < 0.05) continue
    acc += d
    px = x
    pz = z
  }
  return acc
}

/**
 * The new road as a track whose samples before `keepS` are `old`'s. `points` are the whole new
 * route (the same as the old up to point `junctionIdx`, where it leaves). Null when the new road is
 * too short or the junction too close to the start
 */
export function spliceTrack(old: Track, points: readonly RoutePoint[], proj: LocalProjection, junctionIdx: number, { maxM }: { maxM?: number } = {}): { track: Track; keepS: number } | null {
  const fresh = buildTrack(points, proj, maxM ? { maxM } : {})
  if (!fresh || fresh.n < 2 || old.n < 2) return null
  const step = old.s[1] - old.s[0]
  if (Math.abs(fresh.s[1] - fresh.s[0] - step) > 1e-9) return null
  const keepS = Math.min(old.total, fresh.total, trackMetresAt(points, proj, junctionIdx) - SPLICE_BACK_M)
  if (!(keepS > step)) return null
  const keepK = Math.min(fresh.n - 2, Math.floor(keepS / step))
  // Heights on the old origin's altitude
  const dy = fresh.baseAlt - old.baseAlt
  const y = fresh.y
  for (let k = 0; k < fresh.n; k++) y[k] += dy
  // The new road's heights eased onto the kept road's last one (smoothing saw a different road on)
  const gap = old.y[keepK] - y[keepK]
  for (let k = 0; k <= keepK; k++) {
    fresh.x[k] = old.x[k]
    fresh.z[k] = old.z[k]
    y[k] = old.y[k]
  }
  const easeN = Math.round(SPLICE_EASE_M / step)
  for (let q = 1; q <= easeN && keepK + q < fresh.n; q++) {
    const t = q / easeN
    y[keepK + q] += gap * (1 - t * t * (3 - 2 * t))
  }
  fresh.baseAlt = old.baseAlt
  return { track: fresh, keepS: keepK * step }
}

/** The swapped route with its legs, field, owners and the chunks to build again (the worker's job) */
export function spliceRoute(base: SpliceBase, points: readonly RoutePoint[], proj: LocalProjection, junctionIdx: number, opts: { maxM?: number } = {}): SplicedRoute | null {
  const t0 = performance.now()
  const sp = spliceTrack(base.track, points, proj, junctionIdx, opts)
  if (!sp) return null
  const { track, keepS } = sp
  const keepK = Math.round(keepS / (track.s[1] - track.s[0]))
  const legs = mergeRepeatedPasses(track)
  // The merge moves later passes in place: the kept samples go back to the live ones, legs too
  for (let k = 0; k <= keepK && k < base.track.n; k++) {
    track.x[k] = base.track.x[k]
    track.z[k] = base.track.z[k]
    track.y[k] = base.track.y[k]
    legs.w[k] = base.legs.w[k]
    legs.master[k] = base.legs.master[k]
    legs.dir[k] = base.legs.dir[k]
  }
  legs.any = false
  for (let k = 0; k < track.n; k++) if (legs.w[k] > 0) { legs.any = true; break }
  const field = new DistanceField(track, CORRIDOR_HALF_WIDTH_M + 300)
  const ranges = chunkRanges(track.total)
  const prev = ChunkOwners.fromData(base.owners, base.ranges)
  const owners = new ChunkOwners(track, ranges, OWNER_PAD_M, OWNER_CELL_M, { minX: prev.bounds.minX, minZ: prev.bounds.minZ }, legs.w)
  const stale = new Set<number>()
  const kJ = chunkAt(ranges, keepS)
  for (let k = kJ; k < Math.max(ranges.length, base.ranges.length); k++) stale.add(k)
  for (let k = 0; k < kJ; k++) {
    const a = base.ranges[k]
    const b = ranges[k]
    if (!a || a.s0 !== b.s0 || a.s1 !== b.s1) stale.add(k)
  }
  for (const k of owners.changedChunks(prev)) stale.add(k)
  return {
    track,
    legs,
    field: field.toData(),
    owners: owners.toData(),
    ranges,
    summits: climbSummits(track.s, track.y, track.n),
    loops: routeLoops(track),
    keepS,
    stale: [...stale].sort((a, b) => a - b),
    ms: performance.now() - t0,
  }
}

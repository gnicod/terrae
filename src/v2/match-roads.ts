import { MATCH_MAX_M, RouteMatcher, type RouteSamples } from './map-match'
import { candidatesAt, type MatchWindow } from './match-window'
import type { RoadNetwork } from './road-network'

export interface MatchRequest {
  start: number
  samples: RouteSamples
  pending: Uint8Array
  previous: Float64Array
  roads: MatchWindow
}

export interface MatchResult {
  start: number
  pending: Uint8Array
  wayId: Float64Array
  t: Float64Array
  dir: Int8Array
  d: Float32Array
  turn: Float32Array
}

/** Limit the copy to the changed part of the riding window. One extra
 * predecessor carries the previous-way and shared-node bonuses. */
export function matchRequest(net: RoadNetwork, m: RouteMatcher, from: number, to: number, retry: boolean): MatchRequest | null {
  const raw = m.samples
  if (raw.n < 2 || from > to) return null
  let first = m.indexAt(from)
  let last = m.indexAt(to)
  while (first <= last && !m.needsMatch(first, retry)) first++
  if (first > last) return null
  while (last > first && !m.needsMatch(last, retry)) last--
  const start = Math.max(0, first - 1)
  const n = last - start + 1
  const samples = {
    n, x: raw.x.slice(start, last + 1), z: raw.z.slice(start, last + 1),
    s: raw.s.slice(start, last + 1), heading: raw.heading.slice(start, last + 1),
  }
  const pending = new Uint8Array(n)
  for (let i = first; i <= last; i++) if (m.needsMatch(i, retry)) pending[i - start] = 1
  const previous = m.wayId.slice(start, last + 1)
  const roads = net.matchWindow(samples.x, samples.z, pending, MATCH_MAX_M, previous)
  return { start, samples, previous, pending, roads }
}

export function matchRoads({ start, samples, previous, pending, roads }: MatchRequest): MatchResult {
  const m = new RouteMatcher({
    candidates: (x, z, r) => candidatesAt(roads.buckets, x, z, r),
    wayOf: id => roads.ways.get(id) ?? null,
  }, samples)
  m.wayId.set(previous)
  for (let i = 0; i < samples.n; i++) if (!pending[i]) m.markTried(i)
  m.match(samples.s[0], samples.s[samples.n - 1])
  return { start, pending, wayId: m.wayId, t: m.t, dir: m.dir, d: m.d, turn: m.turn }
}

/** Only fill gaps. A sample under the wheels may already have been
 * resolved by the immediate safety window while the reply was in flight. */
export function applyMatch(m: RouteMatcher, r: MatchResult): void {
  for (let k = 0; k < r.pending.length; k++) {
    const i = r.start + k
    if (!r.pending[k] || m.wayId[i]) continue
    m.wayId[i] = r.wayId[k]
    m.t[i] = r.t[k]
    m.dir[i] = r.dir[k]
    m.d[i] = r.d[k]
    m.turn[i] = r.turn[k]
    m.markTried(i)
  }
}

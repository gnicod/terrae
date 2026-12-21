// World v2 map-matching (job J7): the route as a sequence of ways of the road network, pure.
//
// The route is a polyline (the planner's points in the session frame). The world is the road network,
// so the rider's eye has to ride the network's road height (RoadNetwork.heightAt), not the polyline's own
// elevation. The route is resampled every MATCH_STEP_M along the polyline's own length (the world's s, the same metres
// v1's Track counts, so the HUD distance and the turn source read what they read in v1), and each sample takes the road that is:
//   - within MATCH_MAX_M of it, and
//   - running the way the route runs (bearing within MAX_TURN_DEG, either direction of travel), and
//   - cheapest by distance + bearing + a bonus for staying on the previous way (a parallel road does
//     not steal the match on a straight).
// A sample with no such road is a GAP: the overlay bridges it with the raw polyline and a DEM profile
// (overlay-track.ts). A pass ridden twice (out and back, a lap) is matched twice, plainly: no canonical s.
//
// Matching is progressive: only the loaded cells hold ways, so `match(fromS, toS)` covers the window the
// stream has data for and `retry` re-tries the gaps when more cells came in. A junction is where the match
// moves to another way that shares an OSM node with the previous one (deviate.ts's routeJunctions reads
// the v1 RoadGraph tiles; the v2 ways carry their node ids, so the same finding is a node-id intersection).
import type { Candidate, NetWay } from './road-network'

/** Metres between two matched samples */
export const MATCH_STEP_M = 4
/** A road further than this from the route does not match */
export const MATCH_MAX_M = 25
/** A road that runs more than this off the route's bearing does not match (either direction of travel) */
export const MAX_TURN_DEG = 50
/** Score bonus for staying on the previous sample's way / a way that joins it, metres */
const STAY_BONUS_M = 6
const JOIN_BONUS_M = 2
/** Score per degree of bearing difference, metres */
const DEG_COST_M = 0.15
/** Bearing is read over this much route each side of a sample */
const HEADING_SPAN_M = 12
/**
 * J13b pass 2: a footway, path or pedestrian way beside a carriageway is the sidewalk, not the road the route rides (Paris km 0.7 snapped
 * to a cobbled side path in a bare field). A way of PATH_KINDS is not a candidate while a carriageway that also runs the route's bearing
 * lies within FOOT_RANGE_M of the sample (a cycleway: within CYCLEWAY_RANGE_M, a real cycle track sits a few metres from its road)
 */
export const FOOT_RANGE_M = 16
export const CYCLEWAY_RANGE_M = 16
const PATH_KINDS = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway', 'bridleway', 'corridor', 'sidewalk', 'crossing', 'track'])

/** A way a bike route rides as a road: not one of the PATH_KINDS (links, residential, service and unclassified are carriageways) */
export function isCarriageway(k: string): boolean {
  return !PATH_KINDS.has(k)
}

/** What the matcher reads of the road network (RoadNetwork fits) */
export interface MatchNetwork {
  candidates(x: number, z: number, maxM: number): Candidate[]
  wayOf(wayId: number): NetWay | null
}

/** The route resampled every `step` metres of planner distance */
export interface RouteSamples {
  n: number
  /** Metres along the route from the first point */
  s: Float64Array
  x: Float64Array
  z: Float64Array
  /** Radians, atan2(dx, -dz): 0 = north (-z) */
  heading: Float64Array
}

/** Resample a polyline whose vertices sit at distance `dist` from its first vertex (metres along the polyline) */
export function resampleRoute(px: ArrayLike<number>, pz: ArrayLike<number>, dist: ArrayLike<number>, step = MATCH_STEP_M): RouteSamples {
  const np = px.length
  if (np < 2) return { n: 0, s: new Float64Array(0), x: new Float64Array(0), z: new Float64Array(0), heading: new Float64Array(0) }
  const d0 = dist[0]
  const total = dist[np - 1] - d0
  const n = Math.max(2, Math.ceil(total / step) + 1)
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  let j = 0
  for (let i = 0; i < n; i++) {
    const si = i === n - 1 ? total : Math.min(total, i * step)
    s[i] = si
    const d = d0 + si
    while (j < np - 2 && dist[j + 1] < d) j++
    const len = dist[j + 1] - dist[j]
    const u = len > 1e-9 ? Math.max(0, Math.min(1, (d - dist[j]) / len)) : 0
    x[i] = px[j] + (px[j + 1] - px[j]) * u
    z[i] = pz[j] + (pz[j + 1] - pz[j]) * u
  }
  return { n, s, x, z, heading: headings(x, z, step) }
}

/** The bearing of the route at each sample, read over HEADING_SPAN_M each side (holds the last when the route stands still) */
function headings(x: Float64Array, z: Float64Array, step: number): Float64Array {
  const n = x.length
  const k = Math.max(1, Math.round(HEADING_SPAN_M / step))
  const h = new Float64Array(n)
  let last = 0
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - k)
    const b = Math.min(n - 1, i + k)
    const dx = x[b] - x[a]
    const dz = z[b] - z[a]
    if (Math.hypot(dx, dz) > 0.5) last = Math.atan2(dx, -dz)
    h[i] = last
  }
  return h
}

/** Smallest angle between two bearings, radians (0..PI) */
function angleBetween(a: number, b: number): number {
  let d = Math.abs(a - b) % (2 * Math.PI)
  if (d > Math.PI) d = 2 * Math.PI - d
  return d
}

export interface Junction {
  /** Sample index of the first sample on the new way */
  idx: number
  /** Metres along the route of that sample */
  s: number
  nodeId: number
  from: number
  to: number
}

const MAX_TURN_RAD = (MAX_TURN_DEG * Math.PI) / 180

export class RouteMatcher {
  readonly samples: RouteSamples
  /** Matched way id per sample, 0 = gap (no road yet or none) */
  // Tile-generated way IDs can be negative and exceed 32 bits. Preserve the full JS integer.
  readonly wayId: Float64Array
  /** Metres along that way (its own order) */
  readonly t: Float64Array
  /** +1 the route runs along the way's order, -1 against it */
  readonly dir: Int8Array
  /** Metres from the way's centre line */
  readonly d: Float32Array
  /** Degrees between the route's bearing and the matched way's (either direction of travel, 0..MAX_TURN_DEG) */
  readonly turn: Float32Array
  /** 0 not tried, 1 tried */
  private readonly tried: Uint8Array
  /** Samples [0, frontier) were tried at least once */
  private frontier = 0

  private readonly net: MatchNetwork

  constructor(net: MatchNetwork, samples: RouteSamples) {
    this.net = net
    this.samples = samples
    this.wayId = new Float64Array(samples.n)
    this.t = new Float64Array(samples.n)
    this.dir = new Int8Array(samples.n)
    this.d = new Float32Array(samples.n)
    this.turn = new Float32Array(samples.n)
    this.tried = new Uint8Array(samples.n)
  }

  /** First sample at or after planner metres s */
  indexAt(s: number): number {
    const a = this.samples.s
    let lo = 0
    let hi = this.samples.n - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (a[mid] < s) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  needsMatch(i: number, retry: boolean): boolean {
    return !this.tried[i] || (retry && this.wayId[i] === 0)
  }

  /** Forget the matches from sample `from` on (the route changed there) */
  reset(from: number): void {
    for (let i = Math.max(0, from); i < this.samples.n; i++) {
      this.wayId[i] = 0
      this.t[i] = 0
      this.dir[i] = 0
      this.d[i] = 0
      this.turn[i] = 0
      this.tried[i] = 0
    }
    this.frontier = Math.min(this.frontier, Math.max(0, from))
  }

  /**
   * Match the samples with s in [fromS, toS]. Untried samples are matched in order (the previous sample's
   * way is the stay bonus); with `retry` the gaps already tried are matched again (more cells came in).
   * Returns [first, last] sample index that changed, or null.
   */
  match(fromS: number, toS: number, retry = false): [number, number] | null {
    const n = this.samples.n
    const i0 = this.indexAt(fromS)
    const i1 = Math.min(n - 1, this.indexAt(toS))
    let first = -1
    let last = -1
    for (let i = i0; i <= i1; i++) {
      if (!this.needsMatch(i, retry)) continue
      this.tried[i] = 1
      const before = this.wayId[i]
      this.matchOne(i)
      if (this.wayId[i] !== before) {
        if (first < 0) first = i
        last = i
      }
    }
    this.frontier = Math.max(this.frontier, i1 + 1)
    return first < 0 ? null : [first, last]
  }

  private matchOne(i: number): void {
    const sm = this.samples
    const x = sm.x[i]
    const z = sm.z[i]
    const h = sm.heading[i]
    const prevWay = i > 0 ? this.wayId[i - 1] : 0
    const prevNodes = prevWay ? this.net.wayOf(prevWay)?.osm : null
    let best: Candidate | null = null
    let bestScore = Infinity
    let bestDir = 1
    let bestTurn = 0
    const cands = this.net.candidates(x, z, MATCH_MAX_M)
    let localPreview = false
    let roadD = Infinity
    let endNode: number | undefined
    for (const c of cands) {
      if (c.wayId < 0 && c.d <= 3) localPreview = true
      if (c.wayId === prevWay) endNode = c.endNode
      if (c.d >= roadD) continue
      const k = this.net.wayOf(c.wayId)?.k
      if (k === undefined || !isCarriageway(k)) continue
      const f = angleBetween(h, Math.atan2(c.dx, -c.dz))
      if (Math.min(f, Math.PI - f) <= MAX_TURN_RAD) roadD = c.d
    }
    for (const c of cands) {
      // Free rides on synthetic vector ways follow these very roads.
      // Prefer the local segment over a nearby parallel road even on a
      // track or where the long bearing window straddles a tight turn.
      if (localPreview && (c.wayId >= 0 || c.d > 3)) continue
      if (!localPreview && roadD < Infinity) {
        const k = this.net.wayOf(c.wayId)?.k
        if (k !== undefined && !isCarriageway(k) && roadD <= (k === 'cycleway' ? CYCLEWAY_RANGE_M : FOOT_RANGE_M)) continue
      }
      const wayHeading = Math.atan2(c.dx, -c.dz)
      const fwd = angleBetween(h, wayHeading)
      const back = Math.PI - fwd
      const turn = Math.min(fwd, back)
      if (!localPreview && turn > MAX_TURN_RAD) continue
      let score = c.d + turn * (localPreview ? .65 : 180 / Math.PI * DEG_COST_M)
      if (c.wayId === prevWay) score -= localPreview ? .35 : STAY_BONUS_M
      else if (!localPreview && prevNodes) {
        const nodes = this.net.wayOf(c.wayId)?.osm
        // At an OSM split, a continuation in the travel direction is the
        // same road. Favour neither side once the old projection clamps.
        // Otherwise the bike sticks at the endpoint then jumps 6–8 m.
        if (endNode && nodes && nodes[fwd <= back ? 0 : nodes.length - 1] === endNode &&
            !c.endNode && turn < Math.PI / 12) score -= STAY_BONUS_M
        else if (sharesNode(prevNodes, nodes)) score -= JOIN_BONUS_M
      }
      if (score < bestScore) {
        bestScore = score
        best = c
        bestDir = fwd <= back ? 1 : -1
        bestTurn = (turn * 180) / Math.PI
      }
    }
    if (best) {
      this.wayId[i] = best.wayId
      this.t[i] = best.t
      this.dir[i] = bestDir
      this.d[i] = best.d
      this.turn[i] = bestTurn
    } else {
      this.wayId[i] = 0
      this.t[i] = 0
      this.dir[i] = 0
      this.d[i] = 0
      this.turn[i] = 0
    }
  }

  /** Mark a sample as tried (its match was copied from another matcher of the same route start) */
  markTried(i: number): void {
    this.tried[i] = 1
    this.frontier = Math.max(this.frontier, i + 1)
  }

  /** Samples [0, n) the matcher has covered so far */
  covered(): number {
    return this.frontier
  }

  /** Where the match moves to another way that shares a node with the previous one, in [fromS, toS] */
  junctions(fromS: number, toS: number): Junction[] {
    const out: Junction[] = []
    const i0 = Math.max(1, this.indexAt(fromS))
    const i1 = Math.min(this.samples.n - 1, this.indexAt(toS))
    for (let i = i0; i <= i1; i++) {
      const a = this.wayId[i - 1]
      const b = this.wayId[i]
      if (!a || !b || a === b) continue
      const node = sharedNode(this.net.wayOf(a)?.osm, this.net.wayOf(b)?.osm)
      if (node !== 0) out.push({ idx: i, s: this.samples.s[i], nodeId: node, from: a, to: b })
    }
    return out
  }
}

const nodeSets = new WeakMap<object, Set<number>>()
function nodeSet(a: ArrayLike<number>): Set<number> {
  let set = nodeSets.get(a as object)
  if (!set) {
    set = new Set<number>()
    for (let i = 0; i < a.length; i++) if (a[i]) set.add(a[i])
    nodeSets.set(a as object, set)
  }
  return set
}

/** An OSM node id both lists hold (0 = none) */
function sharedNode(a: ArrayLike<number> | undefined | null, b: ArrayLike<number> | undefined | null): number {
  if (!a || !b) return 0
  const [small, big] = a.length <= b.length ? [a, nodeSet(b)] : [b, nodeSet(a)]
  for (let i = 0; i < small.length; i++) if (small[i] && big.has(small[i])) return small[i]
  return 0
}

function sharesNode(a: ArrayLike<number>, b: ArrayLike<number> | undefined): boolean {
  return sharedNode(a, b) !== 0
}

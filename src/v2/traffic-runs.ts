// World v2 traffic (job J11), pure: which road stretches cars drive on.
//
// Every profiled road line of an R0 cell (motorway to residential, not paths) becomes lanes: runs of
// consecutive samples without a tunnel, with their cumulative metres and the road-profile heights. Bridges
// carry cars (their deck heights are the profile's). The v1 run logic (lib/world3d/ambient.ts carRun, linkRuns)
// then picks the longest stretch of each lane that keeps clear of the rider's route and links the stretches
// that touch, so two cars never share a crossing.
import { pause, runSync, type Steps } from '../shared/steps'
import { CAR_CLEAR_M, carRun, linkRunSteps, type CarRun, type Lane } from '../shared/ambient'
import { STRIP_HALF_M } from './cell-terrain'
import type { ProfileClass } from './road-profile'

/** The classes cars drive on (not paths and tracks) */
export const CAR_CLASSES: ReadonlySet<ProfileClass> = new Set<ProfileClass>(['motorway', 'primary', 'secondary', 'tertiary', 'residential'])

/** A road line as the traffic reads it (a road-network NetLine has all of it) */
export interface TrafficLine {
  wayId: number
  cls: ProfileClass
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  profile: { y: ArrayLike<number>; kind: ArrayLike<string> }
}

export interface TrafficLane extends Lane {
  wayId: number
  cls: ProfileClass
  half: number
  y: Float64Array
}

/** Lanes of one line: the stretches between tunnels, at least two samples */
export function lanesOf(line: TrafficLine): TrafficLane[] {
  if (!CAR_CLASSES.has(line.cls)) return []
  const n = Math.min(line.sx.length, line.sz.length, line.profile.y.length)
  const out: TrafficLane[] = []
  let a = -1
  const flush = (end: number) => {
    if (a >= 0 && end - a >= 2) {
      const m = end - a
      const x = new Float64Array(m)
      const z = new Float64Array(m)
      const y = new Float64Array(m)
      const s = new Float64Array(m)
      for (let i = 0; i < m; i++) {
        x[i] = line.sx[a + i]
        z[i] = line.sz[a + i]
        y[i] = line.profile.y[a + i]
        if (i) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1])
      }
      out.push({ x, z, y, s, n: m, wayId: line.wayId, cls: line.cls, half: STRIP_HALF_M[line.cls] })
    }
    a = -1
  }
  for (let i = 0; i < n; i++) {
    if (line.profile.kind[i] === 'tunnel') flush(i)
    else if (a < 0) a = i
  }
  flush(n)
  return out
}

/** The lanes of a set of lines, longest first and at most `cap` (a cell's share) */
export function lanesFrom(lines: readonly TrafficLine[], cap = 120): TrafficLane[] {
  const all: TrafficLane[] = []
  for (const l of lines) all.push(...lanesOf(l))
  all.sort((p, q) => q.s[q.n - 1] - p.s[p.n - 1])
  return all.slice(0, cap)
}

/** Cruise speed by class, m/s: 100, 70, 55, 45 and 30 km/h (a village street) */
export const CLASS_SPEED_MS: Record<ProfileClass, number> = { motorway: 27.8, primary: 19.4, secondary: 15.3, tertiary: 12.5, residential: 8.3, path: 0 }
/** Metres between two cars of one direction on a long road: the busier the class the closer */
export const CLASS_SPACING_M: Record<ProfileClass, number> = { motorway: 90, primary: 110, secondary: 170, tertiary: 260, residential: 520, path: 1e9 }
/** How often a class takes a car when a car is placed (a main road carries more than a back street) */
export const CLASS_WEIGHT: Record<ProfileClass, number> = { motorway: 2, primary: 3, secondary: 2, tertiary: 1.3, residential: 0.6, path: 0 }

/** A lane sample this close to the rider's route is on the road the rider rides */
export const ON_ROUTE_M = 5
/** The rider's road carries cars only where it is this long (a crossing is no stretch) */
export const RIDDEN_MIN_M = 100
/** Minimum strip half-width (m) for oncoming cars on the rider's own road (secondary 3.6 m and wider; narrow residential/tertiary stay car-free) */
export const RIDDEN_MIN_HALF_M = 3.3

/** A run with what the traffic needs of it */
export interface TrafficRun extends CarRun {
  cls: ProfileClass
  /** The one direction cars drive here (1 toward b, -1 toward a), 0 = both: the rider's own road carries oncoming cars only */
  only: 0 | 1 | -1
  /** On the road the rider rides */
  ridden: boolean
  /** Metres of the run */
  len: number
  /** Where a car goes on at the run's end: [run index, dir] (null = nothing joins there) */
  nextA: [number, 1 | -1] | null
  nextB: [number, 1 | -1] | null
}

export interface TrafficRuns {
  lanes: TrafficLane[]
  runs: TrafficRun[]
}

/** The longest stretch of samples a..b whose sign (never 0) does not change */
function longestStretch(n: number, signOf: (i: number) => number): { a: number; b: number; sign: number } | null {
  let best: { a: number; b: number; sign: number } | null = null
  let a = -1
  let sign = 0
  for (let i = 0; i <= n; i++) {
    const sg = i < n ? signOf(i) : 0
    if (a >= 0 && sg !== sign) {
      if (!best || i - 1 - a > best.b - best.a) best = { a, b: i - 1, sign }
      a = -1
    }
    if (a < 0 && sg !== 0) {
      a = i
      sign = sg
    }
  }
  return best
}

/**
 * The car runs over lanes. Each lane's longest stretch (at least `minLen`) at least CAR_CLEAR_M off the rider's
 * route takes cars both ways (`distToRoute`; Infinity when there is none); its longest stretch ON the rider's road
 * (`aligns`: +1 where the lane runs the way the rider goes, -1 against, 0 off the road) takes oncoming cars only,
 * so no car is ever in the rider's lane or behind him. Runs that touch are linked, and a run's end that meets
 * the start of another goes on there (a way ends where the road does not)
 */
export function runsFor(
  lanes: readonly TrafficLane[],
  distToRoute: (x: number, z: number) => number = () => Infinity,
  minLen = 80,
  /** Distances already held per lane sample (the planner slices them over frames): used when it answers a lane */
  held?: (lane: TrafficLane) => ArrayLike<number> | undefined,
  /** Per lane sample: +1 / -1 on the rider's road (the lane's direction against the route's), 0 elsewhere */
  aligns?: (lane: TrafficLane) => ArrayLike<number> | undefined,
): TrafficRuns {
  return runSync(runSteps(lanes, distToRoute, minLen, held, aligns))
}

export function* runSteps(...[lanes, distToRoute = () => Infinity, minLen = 80, held, aligns]: Parameters<typeof runsFor>): Steps<TrafficRuns> {
  let visited = 0
  const used: TrafficLane[] = []
  const runs: TrafficRun[] = []
  const extend = (r: CarRun, lane: TrafficLane, over: Partial<TrafficRun>): TrafficRun => ({ ...r, cls: lane.cls, only: 0, ridden: false, len: lane.s[r.b] - lane.s[r.a], nextA: null, nextB: null, ...over })
  for (const lane of lanes) {
    if (pause(++visited, 48)) yield
    const d = held?.(lane)
    // carRun asks for the samples in order, one call each: the held array answers by position
    let k = 0
    const dist = d && d.length === lane.n ? () => d[k++] : distToRoute
    const idx = used.length
    const run = carRun(idx, lane, lane.half, dist, minLen)
    const al = aligns?.(lane)
    const ride = al && al.length === lane.n ? longestStretch(lane.n, (i) => al[i]) : null
    const out: TrafficRun[] = []
    if (run) out.push(extend(run, lane, {}))
    if (ride && lane.half >= RIDDEN_MIN_HALF_M && lane.s[ride.b] - lane.s[ride.a] >= RIDDEN_MIN_M) {
      // Oncoming cars keep well out on their own half (clear of the rider at +1.3 m and the -0.7 m pace ghost), and continue past route-turn junctions instead of parking at stop lines
      const lane1 = Math.max(1.98, Math.min(2.65, lane.half * 0.56))
      out.push(extend({ road: idx, a: ride.a, b: ride.b, stopA: false, stopB: false, lane: lane1, near: [] }, lane, { ridden: true, only: ride.sign > 0 ? -1 : 1 }))
    }
    if (!out.length) continue
    used.push(lane)
    runs.push(...out)
  }
  yield* linkRunSteps(runs, used)
  yield* linkEnds(runs, used)
  return { lanes: used, runs }
}

/** Join the end of a run to the start of the one that goes on from there (within JOIN_M, or across the CAR_CLEAR_M buffer when an oncoming ridden car exits straight past a route turn) */
export const JOIN_M = 3
export const JOIN_RIDDEN_EXIT_M = 36
function* linkEnds(runs: TrafficRun[], lanes: readonly TrafficLane[]): Steps<void> {
  // A 3x3 neighbourhood includes even the longest permitted gap. Encode
  // endpoints in run order so equal scores stay stable across bucket seams.
  const grid = new Map<number, number[]>()
  const key = (x: number, z: number) => x * 1048576 + z
  const cell = (x: number) => Math.floor(x / JOIN_RIDDEN_EXIT_M)
  for (let ri = 0; ri < runs.length; ri++) {
    if (pause(ri, 128)) yield
    const r = runs[ri]
    const t = lanes[r.road]
    for (const end of ['a', 'b'] as const) {
      const i = r[end]
      const k = key(cell(t.x[i]), cell(t.z[i]))
      let bucket = grid.get(k)
      if (!bucket) grid.set(k, (bucket = []))
      bucket.push(2 * ri + (end === 'b' ? 1 : 0))
    }
  }
  let checks = 0
  // Heading of travel when leaving through an end: at b going on (dir +1) or at a going on (dir -1)
  const leave = (r: TrafficRun, end: 'a' | 'b'): [number, number] => {
    const t = lanes[r.road]
    const i = end === 'b' ? r.b : r.a
    const j = end === 'b' ? Math.max(0, i - 1) : Math.min(t.n - 1, i + 1)
    const dx = t.x[i] - t.x[j]
    const dz = t.z[i] - t.z[j]
    const L = Math.hypot(dx, dz) || 1
    return [dx / L, dz / L]
  }
  // Entering another run through its end: the heading of travel into it
  const enter = (r: TrafficRun, end: 'a' | 'b'): [number, number] => {
    const [x, z] = leave(r, end)
    return [-x, -z]
  }
  for (let ri = 0; ri < runs.length; ri++) {
    const r = runs[ri]
    const t = lanes[r.road]
    for (const end of ['a', 'b'] as const) {
      // A stop end is a stop line (the route is near); only a plain end joins on
      if (end === 'a' ? r.stopA : r.stopB) continue
      const i = end === 'a' ? r.a : r.b
      const out: 1 | -1 = end === 'b' ? 1 : -1
      // Which direction the car must be able to drive in this run to leave through this end
      if (r.only !== 0 && r.only !== out) continue
      const h = leave(r, end)
      let best = -1
      let bestEnd: 'a' | 'b' = 'a'
      let bestScore = 0.3
      const cx = cell(t.x[i]), cz = cell(t.z[i])
      let bestId = Infinity
      for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) {
        const bucket = grid.get(key(x, z))
        if (!bucket) continue
        for (const id of bucket) {
          if (pause(++checks, 1024)) yield
          const oi = id >> 1
          if (oi === ri) continue
          const o = runs[oi]
          if (!r.ridden && o.ridden) continue
          const riddenExit = r.ridden && !o.ridden
          const ot = lanes[o.road]
          const maxGap = riddenExit ? JOIN_RIDDEN_EXIT_M : JOIN_M
          const oe = id % 2 ? 'b' : 'a'
          const j = oe === 'a' ? o.a : o.b
          const gap = Math.hypot(ot.x[j] - t.x[i], ot.z[j] - t.z[i])
          if (gap > maxGap) continue
          // Entering o through oe: its car drives away from that end
          const dirIn: 1 | -1 = oe === 'a' ? 1 : -1
          if (o.only !== 0 && o.only !== dirIn) continue
          if (riddenExit) {
            // Must lie ahead along travel (bridging the CAR_CLEAR_M gap past a route turn, never doubling back)
            const fwd = (ot.x[j] - t.x[i]) * h[0] + (ot.z[j] - t.z[i]) * h[1]
            if (gap > JOIN_M && fwd < 0) continue
          }
          const e = enter(o, oe)
          const dot = h[0] * e[0] + h[1] * e[1]
          if (riddenExit && dot < 0.72) continue
          const score = dot + (riddenExit && ot.wayId === t.wayId ? 0.25 : 0) - (riddenExit ? gap * 0.004 : 0)
          if (score > bestScore || (best >= 0 && score === bestScore && id < bestId)) {
            bestId = id
            bestScore = score
            best = oi
            bestEnd = oe
          }
        }
      }
      if (best >= 0) {
        const to: [number, 1 | -1] = [best, bestEnd === 'a' ? 1 : -1]
        if (end === 'b') r.nextB = to
        else r.nextA = to
      }
    }
  }
}

/** The CAR_CLEAR_M a side run keeps off the route (re-exported for the planner's tests) */
export const SIDE_CLEAR_M = CAR_CLEAR_M

import { pause, runSync, type Steps } from './steps'

export type Tier = 'low' | 'high'

/** Our rider's lateral offset (world-scene placeRider) */
export const RIDER_LANE_M = 1.3

/**
 * The side traffic keeps to where the world is (biome.ts drivingSide): every lane in this file,
 * in ghost-riders.ts and the race view is "to the right of travel" for right-hand traffic; where
 * traffic keeps left the whole road layout is mirrored at the point it goes into the world
 * (lanes times laneSide()), so the lane rules (gaps, overtaking, oncoming) stay as they are
 */
let laneSign = 1
export function laneSide(): 1 | -1 {
  return laneSign as 1 | -1
}
export function setDrivingSide(side: 'left' | 'right'): void {
  laneSign = side === 'left' ? -1 : 1
}
/** Cars on side roads at a time: Low and the most */
export const CARS: Record<Tier, number> = { low: 2, high: 5 }

/** Cars on side roads for a detail level's life density (1 = Low) */
export function carCount(scale: number): number {
  return Math.min(CARS.high, Math.max(1, Math.round(CARS.low * scale)))
}

// ---------- cars on side roads ----------

/** Cars never come closer than this to our road's centre line (our asphalt and shoulder end at 3.9 m) */
export const CAR_CLEAR_M = 10
/** A car's half-length, metres */
export const CAR_HALF_LEN_M = 2.1
/** Two runs closer than this anywhere share one car at a time (crossings, tees): cars never meet */
export const CAR_GAP_M = 12

/** A side road's samples as plain arrays (a Track's x, z, s) */
export interface Lane {
  x: ArrayLike<number>
  z: ArrayLike<number>
  s: ArrayLike<number>
  n: number
}

/** Where a car may drive on one side road: samples a..b, all CAR_CLEAR_M off our route; a stop end touches our road */
export interface CarRun {
  road: number
  a: number
  b: number
  stopA: boolean
  stopB: boolean
  /** Lateral offset to the right of travel (half a lane; 0 for narrow roads) */
  lane: number
  /** Other runs (indices in the run list) that come within CAR_GAP_M of this one: while a car is on one, none of these takes a car */
  near: number[]
}

/**
 * The longest stretch of a side road whose every sample (and the car's body around it) keeps
 * CAR_CLEAR_M from our route. An end where the road goes on toward our route is a stop
 * line: cars stop there and never pull out. Null when no stretch of `minLen` is clear
 */
export function carRun(road: number, t: Lane, half: number, distToRoute: (x: number, z: number) => number, minLen = 80): CarRun | null {
  const lane = half >= 2.2 ? half * 0.45 : 0
  const need = CAR_CLEAR_M + lane + CAR_HALF_LEN_M
  let best: { a: number; b: number } | null = null
  let start = -1
  for (let i = 0; i <= t.n; i++) {
    const ok = i < t.n && distToRoute(t.x[i], t.z[i]) >= need
    if (ok && start < 0) start = i
    if (!ok && start >= 0) {
      const a = start
      const b = i - 1
      if (!best || t.s[b] - t.s[a] > t.s[best.b] - t.s[best.a]) best = { a, b }
      start = -1
    }
  }
  if (!best || t.s[best.b] - t.s[best.a] < minLen) return null
  return { road, a: best.a, b: best.b, stopA: best.a > 0, stopB: best.b < t.n - 1, lane, near: [] }
}

/** Link runs that come within CAR_GAP_M of each other (a 2D hash of their samples) */
export function linkRuns(runs: CarRun[], lanes: readonly Lane[]): void {
  runSync(linkRunSteps(runs, lanes))
}

export function* linkRunSteps(runs: CarRun[], lanes: readonly Lane[]): Steps<void> {
  let visits = 0
  const cell = CAR_GAP_M
  const grid = new Map<number, Set<number>>()
  const key = (cx: number, cz: number) => (cx + 50000) * 100000 + (cz + 50000)
  // A sample per cell length is enough: the 3x3 lookup finds every run within a cell of another
  const strideOf = (t: Lane) => Math.max(1, Math.floor(cell / Math.max(0.5, t.s[1] - t.s[0])))
  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri]
    const t = lanes[run.road]
    const stride = strideOf(t)
    for (let i = run.a; i <= run.b; i += stride) {
      if (pause(++visits, 256)) yield
      const k = key(Math.floor(t.x[i] / cell), Math.floor(t.z[i] / cell))
      let g = grid.get(k)
      if (!g) grid.set(k, (g = new Set()))
      g.add(ri)
    }
  }
  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri]
    const near = new Set<number>()
    const t = lanes[run.road]
    const stride = strideOf(t)
    for (let i = run.a; i <= run.b; i += stride) {
      if (pause(++visits, 256)) yield
      const cx = Math.floor(t.x[i] / cell)
      const cz = Math.floor(t.z[i] / cell)
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const o of grid.get(key(cx + a, cz + b)) ?? []) if (o !== ri) near.add(o)
    }
    run.near = [...near]
  }
}

export interface AmbientCar {
  run: CarRun
  /** Metres along its side road */
  s: number
  /** 1 = toward the road's end (b), -1 = toward its start (a) */
  dir: 1 | -1
  v: number
  cruise: number
  /** Seconds spent stopped at a stop line */
  waited: number
  colour: number
  active: boolean
}

/** The run's s range */
export function runRange(run: CarRun, t: Lane): [number, number] {
  return [t.s[run.a], t.s[run.b]]
}

/** A stopping car slows to stand at its stop line; the line is the run's end */
function stopDistance(v: number): number {
  return (v * v) / (2 * 2.2) + 1
}

/**
 * One step for the cars: cruise along the run, slow down and stand
 * at a stop line (they never cross onto our road), and leave once out of sight: a car at a
 * plain road end or one that has stood a while far from the camera comes back on another
 * run, entering at an end far from the camera
 */
export function stepCars(cars: AmbientCar[], runs: readonly CarRun[], lanes: readonly Lane[], dt: number, cam: { x: number; z: number }, rand: () => number, colours: number): void {
  if (dt <= 0) return
  cars.forEach((c) => {
    if (!c.active) return
    const t = lanes[c.run.road]
    const [s0, s1] = runRange(c.run, t)
    const endS = c.dir > 0 ? s1 : s0
    const stopEnd = c.dir > 0 ? c.run.stopB : c.run.stopA
    const left = (endS - c.s) * c.dir
    let target = c.cruise
    if (stopEnd && left < stopDistance(c.cruise) + 6) target = Math.max(0, Math.min(c.cruise, Math.sqrt(Math.max(0, left - 0.5) * 2 * 2.2)))
    c.v += Math.max(-4 * dt, Math.min(2 * dt, target - c.v))
    c.v = Math.max(0, c.v)
    c.s = Math.max(s0, Math.min(s1, c.s + c.v * dt * c.dir))
    const atEnd = (endS - c.s) * c.dir < 0.6
    if (atEnd && stopEnd) c.waited += dt
    const me = carXZ(c, t)
    const far = Math.hypot(me[0] - cam.x, me[1] - cam.z) > 320
    if ((atEnd && !stopEnd) || (atEnd && stopEnd && c.waited > 6 && far)) c.active = false
  })
  // Cars that left come back on a free run, at an end far from the camera
  for (const c of cars) {
    if (c.active) continue
    respawnCar(c, cars, runs, lanes, cam, rand, colours)
  }
}

/** Put a car on a free run near the camera (within 1.2 km), entering at an end at least 220 m from it */
export function respawnCar(c: AmbientCar, cars: readonly AmbientCar[], runs: readonly CarRun[], lanes: readonly Lane[], cam: { x: number; z: number }, rand: () => number, colours: number): boolean {
  if (!runs.length) return false
  // A run is busy when it or a run near it has a car
  const busy = new Set<CarRun>()
  for (const o of cars) {
    if (o === c || !o.active) continue
    busy.add(o.run)
    for (const k of o.run.near) busy.add(runs[k])
  }
  for (let tries = 0; tries < 12; tries++) {
    const run = runs[Math.floor(rand() * runs.length)]
    if (busy.has(run)) continue
    const t = lanes[run.road]
    const ends: Array<{ i: number; dir: 1 | -1 }> = []
    // Enter from a plain end first (then it drives toward the stop line), or pull away from a stop line
    for (const [i, dir, stop] of [[run.a, 1, run.stopA], [run.b, -1, run.stopB]] as const) {
      const d = Math.hypot(t.x[i] - cam.x, t.z[i] - cam.z)
      if (d < 220 || d > 1200) continue
      ends.push({ i, dir })
      if (!stop) ends.push({ i, dir })
    }
    if (!ends.length) continue
    const e = ends[Math.floor(rand() * ends.length)]
    c.run = run
    c.s = t.s[e.i]
    c.dir = e.dir
    c.cruise = 8 + rand() * 5
    c.v = c.cruise * 0.6
    c.waited = 0
    c.colour = Math.floor(rand() * colours)
    c.active = true
    return true
  }
  return false
}

/** Index of the sample at or before s */
function idx(t: Lane, s: number): number {
  let lo = 0
  let hi = t.n - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (t.s[m] <= s) lo = m
    else hi = m
  }
  return lo
}

/** The direction of travel (unit x, z) */
export function headingXZ(c: AmbientCar, t: Lane): [number, number] {
  const i = Math.min(idx(t, c.s), t.n - 2)
  const dx = t.x[i + 1] - t.x[i]
  const dz = t.z[i + 1] - t.z[i]
  const L = Math.hypot(dx, dz) || 1
  return [(dx / L) * c.dir, (dz / L) * c.dir]
}

/** A car's world x, z: its road at s, offset to the right of travel by the run's lane */
export function carXZ(c: AmbientCar, t: Lane): [number, number] {
  const i = Math.min(idx(t, c.s), t.n - 2)
  const span = t.s[i + 1] - t.s[i] || 1
  const k = Math.max(0, Math.min(1, (c.s - t.s[i]) / span))
  const x = t.x[i] + (t.x[i + 1] - t.x[i]) * k
  const z = t.z[i] + (t.z[i + 1] - t.z[i]) * k
  const [hx, hz] = headingXZ(c, t)
  // Right of travel: (-hz, hx) in x east / z south (the left where traffic keeps left)
  const lane = c.run.lane * laneSign
  return [x - hz * lane, z + hx * lane]
}

/** The cars at the start: on distinct runs near the camera */
export function spawnCars(n: number, runs: readonly CarRun[], lanes: readonly Lane[], cam: { x: number; z: number }, rand: () => number, colours: number): AmbientCar[] {
  const out: AmbientCar[] = []
  for (let k = 0; k < n; k++) {
    const c: AmbientCar = { run: runs[0], s: 0, dir: 1, v: 0, cruise: 10, waited: 0, colour: 0, active: false }
    if (runs.length) respawnCar(c, out, runs, lanes, cam, rand, colours)
    out.push(c)
  }
  return out
}

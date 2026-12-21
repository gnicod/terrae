// World v2 traffic (J13d phase 4 item 3), pure: how the cars of the cells drive.
//
// v1's car rules (lib/world3d/ambient.ts: runs, lane offsets, stop lines) grown for a road network with many cars on
// a road: every class its own speed and spacing, both directions, curve speed from the lane's own geometry, a car
// follows the one ahead, yields at a crossing, goes on into the next way where one ends (a way ends where the road does
// not), and nothing pops: cars enter at an end far from the camera, a plain end near the camera holds the car instead of
// removing it. The rider's own road only carries oncoming cars (runs with `only`), so no car is in the rider's lane.
import { carXZ, headingXZ, runRange, type AmbientCar } from '../shared/ambient'
import { CLASS_SPACING_M, CLASS_SPEED_MS, CLASS_WEIGHT, type TrafficLane, type TrafficRun } from './traffic-runs'

export interface TrafficCar extends AmbientCar {
  run: TrafficRun
  /** Fixed order: who gives way at a crossing */
  id: number
  /** The driver's own pace, a factor on the class speed */
  pace: number
  /** Seconds held back by a car ahead or a crossing */
  blocked: number
  x: number
  z: number
  hx: number
  hz: number
}

/** A car's length, metres (the mesh is 3.9 long) */
export const CAR_LEN_M = 4.6
/** Nearer than this to the camera a car never vanishes (a plain road end holds it) and none appears */
export const NO_POP_M = 90
/** Cars enter at an end this far from the camera (and no further than ENTER_MAX_M) */
export const ENTER_MIN_M = 220
export const ENTER_MAX_M = 1300
/** A car further than this from the camera goes back to the pool */
export const RECYCLE_M = 1100
/** Lateral acceleration a driver accepts, m/s2 */
const LAT_ACC = 2.2

export function newCar(run: TrafficRun, id = 0): TrafficCar {
  return { run, id, s: 0, dir: 1, v: 0, cruise: 10, waited: 0, colour: 0, active: false, pace: 1, blocked: 0, x: 0, z: 0, hx: 1, hz: 0 }
}

const caps = new WeakMap<TrafficLane, Float32Array>()
/** Speed a driver keeps through each lane sample, from the radius of the turn there */
export function curveCaps(t: TrafficLane): Float32Array {
  let c = caps.get(t)
  if (c) return c
  c = new Float32Array(t.n).fill(99)
  for (let i = 1; i < t.n - 1; i++) {
    const ax = t.x[i] - t.x[i - 1]
    const az = t.z[i] - t.z[i - 1]
    const bx = t.x[i + 1] - t.x[i]
    const bz = t.z[i + 1] - t.z[i]
    const la = Math.hypot(ax, az)
    const lb = Math.hypot(bx, bz)
    const cr = Math.abs(ax * bz - az * bx)
    if (cr < 1e-6 || la < 0.5 || lb < 0.5) continue
    const R = (la * lb * Math.hypot(ax + bx, az + bz)) / (2 * cr)
    c[i] = Math.max(3.5, Math.sqrt(LAT_ACC * R))
  }
  caps.set(t, c)
  return c
}

function idxOf(t: TrafficLane, s: number): number {
  let lo = 0
  let hi = t.n - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (t.s[m] <= s) lo = m
    else hi = m
  }
  return lo
}

/** The speed to hold now so every turn in the next 70 m is taken at its own speed (braking 2.8 m/s2) */
export function curveLimit(t: TrafficLane, s: number, dir: 1 | -1): number {
  const cap = curveCaps(t)
  let lim = 99
  let j = idxOf(t, s)
  if (dir > 0) j++
  for (let k = 0; k < 40 && j >= 0 && j < t.n; k++, j += dir) {
    const d = (t.s[j] - s) * dir
    if (d > 70) break
    if (d < 0) continue
    lim = Math.min(lim, Math.sqrt(cap[j] * cap[j] + 2 * 2.8 * d))
  }
  return lim
}

/** A car's pace on a run: the class speed times the driver's own factor */
export function cruiseOn(run: TrafficRun, pace: number): number {
  return CLASS_SPEED_MS[run.cls] * pace
}

function stopDistance(v: number): number {
  return (v * v) / (2 * 2.2) + 1
}

/**
 * One step: every car works out the speed it wants (class speed, turns, the end of its run, the car ahead, a crossing),
 * moves, and goes on into the next way, holds at a stop line or leaves out of sight
 */
export function stepTraffic(
  cars: TrafficCar[],
  runs: readonly TrafficRun[],
  lanes: readonly TrafficLane[],
  dt: number,
  cam: { x: number; z: number },
  obstacles?: ReadonlyArray<{ x: number; z: number }>,
): void {
  if (dt <= 0) return
  const h = Math.min(dt, 0.1)
  const act: TrafficCar[] = []
  for (const c of cars) {
    if (!c.active) continue
    const t = lanes[c.run.road]
    const [x, z] = carXZ(c, t)
    const [hx, hz] = headingXZ(c, t)
    c.x = x
    c.z = z
    c.hx = hx
    c.hz = hz
    act.push(c)
  }
  for (const c of act) {
    const t = lanes[c.run.road]
    const [s0, s1] = runRange(c.run, t)
    const endS = c.dir > 0 ? s1 : s0
    const stopEnd = c.dir > 0 ? c.run.stopB : c.run.stopA
    const joins = c.dir > 0 ? c.run.nextB : c.run.nextA
    const nearCam = Math.hypot(c.x - cam.x, c.z - cam.z) < NO_POP_M
    const left = (endS - c.s) * c.dir
    let target = Math.min(c.cruise, curveLimit(t, c.s, c.dir))
    let brake = 4
    // A stop line, or a plain end near the camera (it holds the car: nothing vanishes in view)
    if ((stopEnd || (!joins && nearCam)) && left < stopDistance(c.cruise) + 6) target = Math.max(0, Math.min(target, Math.sqrt(Math.max(0, left - 0.5) * 2 * 2.2)))
    let held = false
    for (const o of act) {
      if (o === c) continue
      const rx = o.x - c.x
      const rz = o.z - c.z
      const along = rx * c.hx + rz * c.hz
      if (along < -1 || along > 10 + c.v * 2) continue
      const lat = rz * c.hx - rx * c.hz
      const al = c.hx * o.hx + c.hz * o.hz
      if (al > 0.7) {
        // The car ahead in my lane: keep a gap that grows with speed
        if (Math.abs(lat) < 2.3 && along > 0) {
          const gap = along - CAR_LEN_M
          const lim = gap < 1.5 ? 0 : Math.max(0, o.v + 0.7 * (gap - 4))
          if (lim < target) {
            target = lim
            brake = 7
            held = true
          }
        }
      } else if (al > -0.7) {
        // Crossing paths: the car with the higher id gives way unless it has waited long
        const dd = Math.hypot(rx, rz)
        const closing = rx * (o.hx * o.v - c.hx * c.v) + rz * (o.hz * o.v - c.hz * c.v) < 0 || o.v < 0.5
        const mine = c.id > o.id ? c.blocked < 9 : o.blocked > 9 && c.blocked < 9
        if (dd < 13 + 0.7 * c.v && closing && along > 0 && mine) {
          target = 0
          brake = 8
          held = true
        }
      }
    }
    if (obstacles) {
      for (const ob of obstacles) {
        const rx = ob.x - c.x
        const rz = ob.z - c.z
        const along = rx * c.hx + rz * c.hz
        if (along <= 0 || along > 12 + c.v * 1.8) continue
        const lat = Math.abs(rz * c.hx - rx * c.hz)
        if (lat < 1.35) {
          const gap = along - CAR_LEN_M * 0.5 - 1.5
          const lim = gap < 1.2 ? 0 : Math.max(0, 0.75 * (gap - 2))
          if (lim < target) {
            target = lim
            brake = 7
            held = true
          }
        }
      }
    }
    c.blocked = held && c.v < 0.4 ? c.blocked + h : Math.max(0, c.blocked - h)
    c.v += Math.max(-brake * h, Math.min(2 * h, target - c.v))
    c.v = Math.max(0, c.v)
    c.s = Math.max(s0, Math.min(s1, c.s + c.v * h * c.dir))
    if ((endS - c.s) * c.dir < 0.6) {
      if (joins) {
        const r2 = runs[joins[0]]
        const t2 = lanes[r2.road]
        c.run = r2
        c.dir = joins[1]
        c.s = joins[1] > 0 ? t2.s[r2.a] : t2.s[r2.b]
        c.cruise = cruiseOn(r2, c.pace)
      } else if (stopEnd) {
        c.waited += h
        if (c.waited > 6 && !nearCam && Math.hypot(c.x - cam.x, c.z - cam.z) > 150) c.active = false
      } else if (c.run.ridden) {
        c.waited += h
        if (!nearCam || (c.waited > 2.5 && Math.hypot(c.x - cam.x, c.z - cam.z) > 28) || c.waited > 6) c.active = false
      } else if (!nearCam) c.active = false
    } else c.waited = 0
    if (Math.hypot(c.x - cam.x, c.z - cam.z) > RECYCLE_M || (c.blocked > 25 && !nearCam)) c.active = false
  }
}

/** How many cars of a direction a run holds at most: the class spacing along its length */
export function runCapacity(run: TrafficRun): number {
  return Math.max(1, Math.round(run.len / CLASS_SPACING_M[run.cls]))
}

/**
 * Put a car on a run near the camera: at an end 220 to 1300 m from it, or (`anywhere`, the first fill) at any spot
 * 110 to 1000 m from it. Classes take cars by weight, a run holds as many per direction as its spacing allows, and
 * a car never appears within 28 m of another
 */
export function placeCar(c: TrafficCar, cars: readonly TrafficCar[], runs: readonly TrafficRun[], lanes: readonly TrafficLane[], cam: { x: number; z: number }, rand: () => number, colours: number, anywhere = false): boolean {
  if (!runs.length) return false
  let total = 0
  const w = new Float32Array(runs.length)
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]
    w[i] = CLASS_WEIGHT[r.cls] * (r.len / CLASS_SPACING_M[r.cls] + 0.3) * (r.ridden ? 2 : 1)
    total += w[i]
  }
  if (total <= 0) return false
  for (let tries = 0; tries < 24; tries++) {
    let pick = rand() * total
    let ri = 0
    while (ri < runs.length - 1 && pick > w[ri]) pick -= w[ri++]
    const run = runs[ri]
    const t = lanes[run.road]
    const dir: 1 | -1 = run.only !== 0 ? run.only : rand() < 0.5 ? 1 : -1
    let n = 0
    for (const o of cars) if (o !== c && o.active && o.run === run && o.dir === dir) n++
    if (n >= runCapacity(run)) continue
    const [s0, s1] = runRange(run, t)
    let s: number
    let ok: boolean
    if (anywhere) {
      s = s0 + rand() * (s1 - s0)
      const i = idxOf(t, s)
      const d = Math.hypot(t.x[i] - cam.x, t.z[i] - cam.z)
      ok = d >= 110 && d <= 1000
    } else {
      const i = dir > 0 ? run.a : run.b
      s = dir > 0 ? s0 : s1
      const d = Math.hypot(t.x[i] - cam.x, t.z[i] - cam.z)
      ok = d >= ENTER_MIN_M && d <= ENTER_MAX_M
    }
    if (!ok) continue
    c.run = run
    c.dir = dir
    c.s = s
    const [x, z] = carXZ(c, t)
    let clash = false
    for (const o of cars) if (o !== c && o.active && Math.hypot(o.x - x, o.z - z) < 28) clash = true
    if (clash) continue
    c.pace = 0.88 + rand() * 0.24
    c.cruise = cruiseOn(run, c.pace)
    c.v = c.cruise * 0.85
    c.waited = 0
    c.blocked = 0
    c.colour = Math.floor(rand() * colours)
    c.active = true
    c.x = x
    c.z = z
    const [hx, hz] = headingXZ(c, t)
    c.hx = hx
    c.hz = hz
    return true
  }
  return false
}

/** The cars at the start: spread over the runs 110 to 1000 m from the camera */
export function spawnTraffic(n: number, runs: readonly TrafficRun[], lanes: readonly TrafficLane[], cam: { x: number; z: number }, rand: () => number, colours: number): TrafficCar[] {
  const out: TrafficCar[] = []
  for (let k = 0; k < n; k++) {
    const c = newCar(runs[0], k)
    out.push(c)
    if (runs.length) placeCar(c, out, runs, lanes, cam, rand, colours, true)
  }
  return out
}

/** Bring the cars that left back (two a step at most) */
export function refill(cars: readonly TrafficCar[], runs: readonly TrafficRun[], lanes: readonly TrafficLane[], cam: { x: number; z: number }, rand: () => number, colours: number): void {
  let budget = 2
  for (const c of cars) {
    if (c.active || budget <= 0) continue
    budget--
    placeCar(c, cars, runs, lanes, cam, rand, colours)
  }
}

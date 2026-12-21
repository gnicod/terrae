import { describe, expect, it } from 'vitest'
import { carXZ } from '../shared/ambient'
import { CAR_LEN_M, curveLimit, newCar, placeCar, refill, spawnTraffic, stepTraffic, type TrafficCar } from './traffic-drive'
import { headlightLevel } from './traffic-lamps'
import { CLASS_SPEED_MS, lanesFrom, runsFor, type TrafficLine } from './traffic-runs'

function road(over: Partial<TrafficLine> & { n?: number; step?: number; x0?: number; z0?: number; vertical?: boolean } = {}): TrafficLine {
  const n = over.n ?? 101
  const step = over.step ?? 20
  const x0 = over.x0 ?? 0
  const z0 = over.z0 ?? 0
  const at = (i: number) => i * step
  return {
    wayId: over.wayId ?? 1,
    cls: over.cls ?? 'primary',
    sx: Array.from({ length: n }, (_, i) => (over.vertical ? x0 : x0 + at(i))),
    sz: Array.from({ length: n }, (_, i) => (over.vertical ? z0 + at(i) : z0)),
    profile: { y: Array.from({ length: n }, () => 100), kind: Array.from({ length: n }, () => 'ground') },
  }
}

let seed = 5
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647

describe('the rider road carries oncoming cars only', () => {
  // The route is the lane itself, running the way the lane runs (+x): cars come toward the rider (-x)
  const lanes = lanesFrom([road()])
  const { runs, lanes: used } = runsFor(lanes, (_x, z) => Math.abs(z), 80, undefined, () => new Int8Array(lanes[0].n).fill(1))
  it('one run, ridden, against the rider', () => {
    expect(runs.length).toBe(1)
    expect(runs[0].ridden).toBe(true)
    expect(runs[0].only).toBe(-1)
  })
  it('over ten minutes no car is in the rider lane, behind him in his direction, or through him', () => {
    const cars: TrafficCar[] = spawnTraffic(12, runs, used, { x: 1000, z: 0 }, rand, 9)
    let rx = 600
    let minGap = 99
    for (let k = 0; k < 6000; k++) {
      rx += 8 * 0.1
      if (rx > 1900) rx = 100
      stepTraffic(cars, runs, used, 0.1, { x: rx, z: 1.3 })
      refill(cars, runs, used, { x: rx, z: 1.3 }, rand, 9)
      for (const c of cars) {
        if (!c.active) continue
        expect(c.dir).toBe(-1)
        const [x, z] = carXZ(c, used[0])
        // The rider's lane is 1.3 m right of the centre line (z +1.3): the oncoming lane is on the other side
        expect(z).toBeLessThan(-1.1)
        if (Math.abs(x - rx) < 12) minGap = Math.min(minGap, Math.hypot(x - rx, z - 1.3))
      }
    }
    expect(minGap).toBeGreaterThan(2.4)
  })
})

describe('a side road takes cars both ways, at the class speed, never through each other', () => {
  const lanes = lanesFrom([road({ cls: 'secondary', z0: 400 })])
  const { runs, lanes: used } = runsFor(lanes, (_x, z) => Math.abs(z), 80)
  it('both directions and no overlap', () => {
    expect(runs.length).toBe(1)
    const cars = spawnTraffic(10, runs, used, { x: 1000, z: 0 }, rand, 9)
    const dirs = new Set<number>()
    let minD = 99
    let top = 0
    for (let k = 0; k < 9000; k++) {
      stepTraffic(cars, runs, used, 0.1, { x: 1000, z: 0 })
      refill(cars, runs, used, { x: 1000, z: 0 }, rand, 9)
      for (const a of cars) {
        if (!a.active) continue
        dirs.add(a.dir)
        top = Math.max(top, a.v)
        for (const b of cars) if (b !== a && b.active && a.dir === b.dir) minD = Math.min(minD, Math.hypot(a.x - b.x, a.z - b.z))
      }
    }
    expect(dirs.size).toBe(2)
    expect(minD).toBeGreaterThan(CAR_LEN_M * 0.7)
    expect(top).toBeLessThanOrEqual(CLASS_SPEED_MS.secondary * 1.12 + 0.01)
    expect(top).toBeGreaterThan(CLASS_SPEED_MS.secondary * 0.85)
  })
})

describe('classes', () => {
  it('speeds follow the class', () => {
    expect(CLASS_SPEED_MS.primary).toBeGreaterThan(CLASS_SPEED_MS.secondary)
    expect(CLASS_SPEED_MS.secondary).toBeGreaterThan(CLASS_SPEED_MS.tertiary)
    expect(CLASS_SPEED_MS.tertiary).toBeGreaterThan(CLASS_SPEED_MS.residential)
    expect(CLASS_SPEED_MS.primary * 3.6).toBeCloseTo(70, 0)
  })
  it('a hairpin slows the car before it', () => {
    // A 12 m radius half circle after a straight
    const sx: number[] = []
    const sz: number[] = []
    for (let i = 0; i < 20; i++) {
      sx.push(i * 10)
      sz.push(0)
    }
    for (let a = 0; a <= 12; a++) {
      const th = (a / 12) * Math.PI
      sx.push(190 + 12 * Math.sin(th))
      sz.push(12 - 12 * Math.cos(th))
    }
    const line: TrafficLine = { wayId: 1, cls: 'tertiary', sx, sz, profile: { y: sx.map(() => 0), kind: sx.map(() => 'ground') } }
    const [lane] = lanesFrom([line])
    expect(curveLimit(lane, 20, 1)).toBeGreaterThan(20)
    expect(curveLimit(lane, 188, 1)).toBeLessThan(10)
    expect(curveLimit(lane, 0, 1)).toBeGreaterThan(curveLimit(lane, 150, 1))
  })
})

describe('ways that meet go on', () => {
  const lanes = lanesFrom([road({ wayId: 1, n: 40 }), road({ wayId: 2, n: 40, x0: 780 })])
  const { runs, lanes: used } = runsFor(lanes, () => Infinity, 80)
  it('the end of one run joins the start of the next, both ways', () => {
    expect(runs.length).toBe(2)
    const [first, second] = lanes[0].x[0] === 0 ? [0, 1] : [1, 0]
    expect(runs[first].nextB).toEqual([second, 1])
    expect(runs[second].nextA).toEqual([first, -1])
  })
  it('a car passes from one lane to the next without leaving', () => {
    const r0 = runs.find((r) => used[r.road].x[0] === 0)!
    const c = newCar(r0)
    const cars = [c]
    c.active = true
    c.dir = 1
    c.s = 0
    c.cruise = 15
    c.v = 15
    const seen = new Set<unknown>()
    for (let k = 0; k < 1200 && c.active; k++) {
      stepTraffic(cars, runs, used, 0.1, { x: 780, z: 300 })
      seen.add(c.run)
    }
    expect(seen.size).toBe(2)
  })
})

describe('no pop near the camera', () => {
  const lanes = lanesFrom([road({ n: 30 })])
  const { runs, lanes: used } = runsFor(lanes, () => Infinity, 80)
  it('a car is held at a plain end within 90 m instead of vanishing', () => {
    const c = newCar(runs[0])
    c.active = true
    c.cruise = 15
    c.dir = 1
    c.s = used[0].s[used[0].n - 1] - 5
    c.v = 15
    // The camera stands at the end
    for (let k = 0; k < 100; k++) stepTraffic([c], runs, used, 0.1, { x: used[0].x[used[0].n - 1], z: 0 })
    expect(c.active).toBe(true)
    expect(c.v).toBeLessThan(0.5)
  })
  it('cars are only put at an end 220 m or more from the camera', () => {
    const cars = [newCar(runs[0])]
    for (let k = 0; k < 50; k++) {
      cars[0].active = false
      if (placeCar(cars[0], cars, runs, used, { x: 100, z: 0 }, rand, 9)) {
        const d = Math.hypot(cars[0].x - 100, cars[0].z)
        expect(d).toBeGreaterThan(215)
      }
    }
  })
})

describe('lamps', () => {
  it('off by day, half at golden hour, full at dusk and at night', () => {
    expect(headlightLevel(42)).toBe(0)
    expect(headlightLevel(32)).toBe(0)
    expect(headlightLevel(17)).toBeGreaterThan(0.3)
    expect(headlightLevel(17)).toBeLessThan(0.7)
    expect(headlightLevel(4)).toBe(1)
    expect(headlightLevel(-20)).toBe(1)
  })
})

describe('cars yield to cyclists ahead in their corridor', () => {
  it('brakes to a stop behind a slower or stationary cyclist obstacle in its lane', () => {
    const lanes = lanesFrom([road({ cls: 'secondary', n: 30 })])
    const { runs, lanes: used } = runsFor(lanes, () => Infinity, 80)
    const c = newCar(runs[0])
    c.active = true
    c.dir = 1
    c.s = 40
    c.cruise = 15
    c.v = 15
    const [, laneZ] = carXZ(c, used[0])
    const cyclist = { x: 85, z: laneZ }
    for (let k = 0; k < 80; k++) stepTraffic([c], runs, used, 0.1, { x: 200, z: 200 }, [cyclist])
    expect(c.x).toBeLessThan(cyclist.x - 3)
    expect(c.v).toBeLessThan(0.5)
  })
})

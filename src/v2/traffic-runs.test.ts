import { describe, expect, it } from 'vitest'
import { lanesFrom, lanesOf, runsFor, runSteps, type TrafficLine } from './traffic-runs'

function line(over: Partial<TrafficLine> & { n?: number; z0?: number; kind?: (i: number) => string } = {}): TrafficLine {
  const n = over.n ?? 20
  const z0 = over.z0 ?? 0
  return {
    wayId: 1,
    cls: 'secondary',
    sx: Array.from({ length: n }, (_, i) => i * 20),
    sz: Array.from({ length: n }, () => z0),
    profile: { y: Array.from({ length: n }, (_, i) => 100 + i), kind: Array.from({ length: n }, (_, i) => (over.kind ? over.kind(i) : 'ground')) },
    ...over,
  }
}

describe('traffic track selection', () => {
  it('drives on roads, not on paths', () => {
    expect(lanesOf(line()).length).toBe(1)
    expect(lanesOf(line({ cls: 'path' })).length).toBe(0)
    expect(lanesOf(line({ cls: 'motorway' })).length).toBe(1)
  })
  it('splits at a tunnel and keeps bridges', () => {
    const l = lanesOf(line({ kind: (i) => (i >= 8 && i < 11 ? 'tunnel' : i >= 15 ? 'bridge' : 'ground') }))
    expect(l.length).toBe(2)
    expect(l[0].n).toBe(8)
    expect(l[1].n).toBe(9)
    expect(l[1].s[l[1].n - 1]).toBeCloseTo(160, 5)
  })
  it('lane metres and heights follow the profile', () => {
    const [l] = lanesOf(line())
    expect(l.s[19]).toBeCloseTo(380, 5)
    expect(l.y[3]).toBe(103)
  })
  it('longest first, capped', () => {
    const lines = [line({ wayId: 1, n: 5 }), line({ wayId: 2, n: 30 }), line({ wayId: 3, n: 12 })]
    expect(lanesFrom(lines, 2).map((l) => l.wayId)).toEqual([2, 3])
  })
  it('a run keeps clear of the rider route and needs the minimum length', () => {
    const lanes = lanesFrom([line({ n: 40 })])
    // The route crosses at x = 400: the longest clear stretch is one side of it
    const { runs, lanes: used } = runsFor(lanes, (x) => Math.abs(x - 400))
    expect(runs.length).toBe(1)
    const r = runs[0]
    for (let i = r.a; i <= r.b; i++) expect(Math.abs(used[0].x[i] - 400)).toBeGreaterThanOrEqual(10)
    expect(runsFor(lanes, (x) => Math.abs(x - 400), 1000).runs.length).toBe(0)
  })
  it('no route at all: the whole lane', () => {
    const { runs } = runsFor(lanesFrom([line()]))
    expect(runs[0].a).toBe(0)
    expect(runs[0].b).toBe(19)
  })
  it('preserves endpoint tie order across bucket seams and yields on dense networks', () => {
    const lanes = [0, 1, -1].map((z, i) => lanesOf(line({
      wayId: i + 1, n: 6, z0: z, sx: Array.from({ length: 6 }, (_, j) => j * 20 - (i ? 0 : 100)),
    }))[0])
    // The negative bucket is visited first, but the positive lane comes first in the source.
    expect(runsFor(lanes).runs[0].nextB).toEqual([1, 1])
    const city = Array.from({ length: 300 }, (_, i) => lanesOf(line({ wayId: i, z0: i * 40 }))[0])
    const work = runSteps(city)
    let step = work.next(), pauses = 0
    while (!step.done) {
      pauses++
      step = work.next()
    }
    expect(pauses).toBeGreaterThan(10)
    expect(step.value.runs).toHaveLength(city.length)
    expect(step.value.runs.every(r => !r.nextA && !r.nextB)).toBe(true)
  })

  it('runs that touch are linked', () => {
    const a = line({ wayId: 1 })
    const b = line({ wayId: 2, z0: 5 })
    const { runs } = runsFor(lanesFrom([a, b]))
    expect(runs.length).toBe(2)
    expect(runs[0].near).toContain(1)
    expect(runs[1].near).toContain(0)
  })
})

describe('held distances', () => {
  it('answer by sample position like the live function', () => {
    const lanes = lanesFrom([line({ n: 40 })])
    const live = runsFor(lanes, (x) => Math.abs(x - 400))
    const d = Float32Array.from({ length: lanes[0].n }, (_, i) => Math.abs(lanes[0].x[i] - 400))
    const held = runsFor(lanes, () => 0, 80, () => d)
    expect(held.runs[0].a).toBe(live.runs[0].a)
    expect(held.runs[0].b).toBe(live.runs[0].b)
  })
})

describe('the rider road', () => {
  it('a lane that follows the route takes oncoming cars only, the rest of it both ways', () => {
    const lanes = lanesFrom([line({ n: 60 })])
    const n = lanes[0].n
    // The route follows the first 30 samples (600 m) of the lane the way it runs, then leaves it
    const al = Int8Array.from({ length: n }, (_, i) => (i < 30 ? 1 : 0))
    const { runs } = runsFor(lanes, (x) => (x < 600 ? 0 : x - 600), 80, undefined, () => al)
    const ridden = runs.filter((r) => r.ridden)
    const side = runs.filter((r) => !r.ridden)
    expect(ridden.length).toBe(1)
    expect(ridden[0].only).toBe(-1)
    expect(ridden[0].b).toBe(29)
    expect(side.length).toBe(1)
    expect(side[0].only).toBe(0)
    expect(side[0].a).toBeGreaterThanOrEqual(30)
  })
  it('a crossing is no stretch, and a lane against the route turns the cars around', () => {
    const lanes = lanesFrom([line({ n: 60 })])
    const short = Int8Array.from({ length: lanes[0].n }, (_, i) => (i >= 10 && i < 12 ? 1 : 0))
    expect(runsFor(lanes, () => Infinity, 80, undefined, () => short).runs.filter((r) => r.ridden).length).toBe(0)
    const against = new Int8Array(lanes[0].n).fill(-1)
    expect(runsFor(lanes, () => 0, 80, undefined, () => against).runs[0].only).toBe(1)
  })
  it('suppresses oncoming cars on narrow residential and tertiary ridden roads, and links wide oncoming runs past route turns', () => {
    for (const narrow of ['residential', 'tertiary'] as const) {
      const lanes = lanesFrom([line({ cls: narrow, n: 40 })])
      const al = new Int8Array(lanes[0].n).fill(1)
      expect(runsFor(lanes, () => 0, 80, undefined, () => al).runs.filter((r) => r.ridden)).toHaveLength(0)
    }
    // Wide secondary road: rider joins at sample 20 (x = 400) and rides to sample 59; oncoming cars drive 59 -> 20 and link straight onto the un-ridden 0..19 continuation!
    const lanes = lanesFrom([line({ cls: 'secondary', n: 60 })])
    const n = lanes[0].n
    const al = Int8Array.from({ length: n }, (_, i) => (i >= 20 ? 1 : 0))
    const { runs } = runsFor(lanes, (x) => (x >= 400 ? 0 : 400 - x), 80, undefined, () => al)
    const ridden = runs.find((r) => r.ridden)!
    const contIdx = runs.findIndex((r) => !r.ridden)
    expect(ridden).toBeDefined()
    expect(contIdx).toBeGreaterThanOrEqual(0)
    // Car mirror-to-mirror half-width is 0.93 m: lane >= 1.98 m keeps car strictly clear of the -0.70 m pace ghost ([-0.96, -0.44])
    expect(ridden.lane - 0.93).toBeGreaterThan(0.96)
    expect(ridden.nextA).toEqual([contIdx, -1])
  })
})

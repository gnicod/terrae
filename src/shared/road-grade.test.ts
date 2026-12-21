import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { clampProfileGrade, despike, gradeStats, windowGrades, ROAD_GRADE_CAP } from './road-grade'
import { localProjection } from './projection'
import { buildTrack, type Track } from './route-track'
import { DistanceField, RouteIndex } from './route-index'
import { buildSideRoads } from './side-roads'
import { roadGround } from './side-road-ground'
import { RoadPaint } from './road-paint'
import { groundPads } from './junction-ground'
import { buildTerrainMesh, TriangleGrid } from './corridor'
import type { RoadLine } from './roads'

const steps = (n: number, d = 4) => Array.from({ length: n }, (_, k) => k * d)
const maxStep = (s: number[], y: number[]) => Math.max(...y.slice(1).map((v, k) => Math.abs(v - y[k]) / (s[k + 1] - s[k])))

describe('windowGrades / gradeStats', () => {
  it('reads a steady grade over 30 m and finds a steep stretch', () => {
    const s = steps(101)
    const y = s.map((v) => (v < 200 ? v * 0.08 : v < 240 ? 16 + (v - 200) * 0.5 : 36 + (v - 240) * 0.08))
    const w = windowGrades(s, y, 30)
    expect(w[0].g).toBeCloseTo(0.08, 6)
    const st = gradeStats(s, y)
    expect(st.max).toBeCloseTo(0.5, 6)
    expect(st.over).toHaveLength(1)
    expect(st.over[0].s0).toBeGreaterThan(165)
    expect(st.over[0].s1).toBeLessThan(275)
  })

  it('gives one grade for a road shorter than the window, none under 12 m', () => {
    expect(windowGrades([0, 10, 20], [0, 1, 2], 30)).toEqual([{ s: 0, g: 0.1 }])
    expect(windowGrades([0, 5, 10], [0, 1, 2], 30)).toEqual([])
  })
})

describe('clampProfileGrade', () => {
  it('keeps every step under the cap and the climb from end to end where the cap allows it', () => {
    const s = steps(201)
    // A 70% wall in the middle of a 6% climb (the DEM across a hillside)
    const y = s.map((v) => v * 0.06 + (v > 380 && v < 420 ? (v - 380) * 0.7 : v >= 420 ? 28 : 0))
    const out = clampProfileGrade(s, y, { cap: ROAD_GRADE_CAP })
    expect(maxStep(s, out)).toBeLessThanOrEqual(ROAD_GRADE_CAP + 1e-9)
    // The overall rise survives (start and finish move little: the wall is spread over the approach)
    expect(out[out.length - 1] - out[0]).toBeGreaterThan(y[y.length - 1] - y[0] - 6)
    // Gentle stretches far from the wall are untouched
    expect(out[10]).toBeCloseTo(y[10], 6)
    expect(out[190]).toBeCloseTo(y[190], 6)
  })

  it('keeps pinned samples and climbs away from them no steeper than the cap', () => {
    const s = steps(51)
    const y = s.map(() => 12)
    const out = clampProfileGrade(s, y, { pin: new Map([[0, 0]]) })
    expect(out[0]).toBe(0)
    expect(maxStep(s, out)).toBeLessThanOrEqual(ROAD_GRADE_CAP + 1e-9)
    expect(out[50]).toBeCloseTo(12, 6)
  })

  it('makes a straight grade between two pins too far apart in height, never a step', () => {
    const s = steps(11)
    const y = s.map(() => 0)
    const out = clampProfileGrade(s, y, { pin: new Map([[0, 0], [10, 16]]) })
    // 16 m over 40 m: 40% between the pins, evenly
    for (let k = 1; k <= 10; k++) expect(out[k] - out[k - 1]).toBeCloseTo(1.6, 6)
  })
})

describe('despike', () => {
  it('takes a spike off and leaves a steady slope alone, ends included', () => {
    const s = steps(60)
    const slope = s.map((v) => v * 0.2)
    expect(despike(s, slope, 60, 4)).toEqual(slope)
    const spiky = slope.slice()
    spiky[30] += 15
    expect(Math.abs(despike(s, spiky, 60, 4)[30] - slope[30])).toBeLessThan(1)
  })
})

function trackFrom(xz: Array<[number, number]>): Track {
  const proj = localProjection(6.03, 45.06)
  const pts: ElevationPoint[] = xz.map(([x, z]) => {
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 700, distance: 0 }
  })
  const t = buildTrack(pts, proj, { cornerM: 0 })!
  for (let i = 0; i < t.n; i++) t.y[i] = 0
  return t
}

const line = (points: Array<[number, number]>, cls: string): RoadLine => ({ points, cls, surface: '', bridge: false, oneway: false })

/** Our road north along x = 0 at y 0 in a valley whose east side rises at 60% from 10 m out; a tertiary climbs straight up it from a junction */
function hillside() {
  const t = trackFrom([[0, 0], [0, -1200]])
  const index = new RouteIndex(t)
  const field = new DistanceField(t, 1800)
  const demAt = (x: number) => Math.max(0, x - 10) * 0.6
  const lines = [line([[300, -600], [0, -600]], 'tertiary'), line([[160, -700], [160, -400]], 'minor')]
  return { t, index, field, demAt, lines }
}

function drawn(w: ReturnType<typeof hillside>, withGround: boolean) {
  const { t, index, field, demAt, lines } = w
  const side = buildSideRoads({ lines, route: t, index, field, demAt, reach: { major: 700, minor: 400, path: 300 } })
  const paint = new RoadPaint(side.roads, t, index, side.junctions)
  const pads = groundPads({ paint, route: t, index, step: 2 })
  const rg = withGround ? roadGround({ roads: side.roads, index, demAt }) : undefined
  const tm = buildTerrainMesh({ track: t, index, field, demAt, halfWidth: 600, density: 1.8, pads, roadGround: rg })
  const grid = new TriangleGrid(tm.positions, tm.indices)
  return side.roads.map((r) => {
    const ys = Array.from({ length: r.track.n }, (_, i) => grid.heightAt(r.track.x[i], r.track.z[i]) ?? r.track.y[i])
    return { cls: r.cls, profile: Array.from(r.track.y), drawn: gradeStats(r.track.s, ys).max }
  })
}

describe('side roads on a hillside', () => {
  it('a road straight up a 60% slope is drawn no steeper than a public road (it was the slope before)', () => {
    const w = hillside()
    const before = drawn(w, false)
    const after = drawn(w, true)
    const tert = (xs: typeof after) => xs.find((r) => r.cls === 'tertiary')!
    expect(tert(before).drawn).toBeGreaterThan(0.4)
    // Its own profile holds the cap, and the ground under it follows (a little over: facets between rows)
    expect(maxStep(Array.from({ length: tert(after).profile.length }, (_, k) => k), tert(after).profile.map((v) => v / 4))).toBeLessThanOrEqual(0.26)
    expect(tert(after).drawn).toBeLessThanOrEqual(0.27)
  })

  it('settles the same roads the same way whatever order the lines come in (chunks meet without a step)', () => {
    const w = hillside()
    const a = buildSideRoads({ ...w, route: w.t, reach: { major: 700, minor: 400, path: 300 } })
    const b = buildSideRoads({ ...w, lines: [...w.lines].reverse(), route: w.t, reach: { major: 700, minor: 400, path: 300 } })
    const key = (r: { cls: string }) => r.cls
    for (const ra of a.roads) {
      const rb = b.roads.find((q) => key(q) === key(ra) && q.track.n === ra.track.n && Math.abs(q.track.x[0] - ra.track.x[0]) < 1e-6)!
      expect(Array.from(rb.track.y)).toEqual(Array.from(ra.track.y))
    }
  })
})

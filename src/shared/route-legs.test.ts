import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from './projection'
import { buildTrack, trackAt, type Track } from './route-track'
import { canonicalS, mergeAt, mergeRepeatedPasses, MERGE_BLEND_M, syncMergedPasses } from './route-legs'

function trackFrom(xz: Array<[number, number]>): Track {
  const proj = localProjection(6.06, 45.09)
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 700, distance: d }
  })
  const t = buildTrack(pts, proj, { cornerM: 0 })!
  for (let i = 0; i < t.n; i++) t.y[i] = 0
  return t
}

describe('a road ridden twice', () => {
  it('moves the later pass onto the earlier one, easing on and off', () => {
    // Up the road north, round a loop, and back down the same road 2.5 m to the side
    const t = trackFrom([[0, 0], [0, -800], [60, -860], [120, -800], [2.5, -790], [2.5, 0]])
    const before = Float64Array.from(t.x)
    const m = mergeRepeatedPasses(t)
    expect(m.any).toBe(true)
    let merged = 0
    for (let i = 0; i < t.n; i++) {
      if (t.s[i] < 1100 || Math.abs(t.z[i]) < 20 || t.z[i] < -700) continue
      // In the middle of the descent: on the climb's line, the same road
      if (m.w[i] >= 0.999) {
        expect(Math.abs(t.x[i])).toBeLessThan(0.01)
        expect(m.dir[i]).toBe(-1)
        merged++
      }
    }
    expect(merged).toBeGreaterThan(100)
    // The climb itself never moves; the descent eases in over the blend length (no jump)
    for (let i = 0; i < t.n && t.s[i] < 800; i++) expect(t.x[i]).toBe(before[i])
    for (let i = 1; i < t.n; i++) expect(Math.abs(t.x[i] - t.x[i - 1])).toBeLessThan(4.2 * (2.5 / MERGE_BLEND_M) + 4.1)
    // A point on the merged descent maps to the climb, sides swapped (it runs the other way)
    const sMid = t.s.find((_s, i) => m.w[i] >= 0.999 && Math.abs(t.z[i] + 400) < 3)!
    const c = canonicalS(m, t, sMid, 1)
    expect(c.side).toBe(-1)
    expect(Math.abs(c.s - 400)).toBeLessThan(3)
    expect(mergeAt(m, t, sMid)).toBeCloseTo(1, 3)
  })

  it('meets the first deck as soon as the return road overlaps it, including after DEM updates', () => {
    // A village loop with a 2 m discrepancy at a Y junction, like Étrepigney.
    const t = trackFrom([[0, 0], [400, 0], [500, -140], [420, -180], [300, 0], [0, 0]])
    for (let i = 0; i < t.n; i++) t.y[i] = t.s[i] < 500 ? 2 : 0
    const m = mergeRepeatedPasses(t)
    const a = m.w.findIndex(w => w > 0) - 1
    expect(a).toBeGreaterThan(0)
    const check = () => {
      for (let i = a; i < t.n; i++) {
        expect(t.y[i]).toBeCloseTo(trackAt(t, m.master[i]).y, 6)
        expect(Math.abs(t.y[i] - t.y[i - 1])).toBeLessThan(0.1)
      }
      for (let i = a - 30; i < a; i++) {
        expect(Math.abs(t.y[i] - t.y[i - 1]) / 4).toBeLessThan(.05)
        expect(Math.abs(t.y[i + 1] + t.y[i - 1] - 2 * t.y[i]) / 16).toBeLessThan(.0028)
      }
    }
    check()
    for (let i = 0; i < t.n; i++) t.y[i] = t.s[i] < 500 ? 2.4 : 0
    syncMergedPasses(t, m)
    check()
    const after = t.y.slice()
    syncMergedPasses(t, m)
    expect(t.y).toEqual(after)
    expect(t.y[0]).toBe(2.4)
    expect(t.y[a - 35]).toBe(0)
  })

  it('meets the shared road on entry and departure without extending across a protected stretch', () => {
    const t = trackFrom([[0, 0], [500, 0], [620, -130], [520, -180], [400, 0], [160, 0], [80, -150]])
    for (let i = 0; i < t.n; i++) if (t.s[i] < 500) t.y[i] = 1.8
    const m = mergeRepeatedPasses(t)
    const a = m.w.findIndex(w => w > 0) - 1
    const b = m.w.lastIndexOf(1)
    const end = m.w.findIndex((w, i) => i > b && w === 0)
    expect(end).toBeGreaterThan(a)
    expect(t.y[a]).toBeCloseTo(1.8)
    expect(t.y[end]).toBeCloseTo(1.8)
    expect(t.y[t.n - 1]).toBe(0)
    t.y.fill(0, end)
    syncMergedPasses(t, m, () => true, i => i !== end + 3)
    expect(t.y[end + 3]).toBe(0)
  })

  it('leaves previously built approaches untouched', () => {
    const t = trackFrom([[0, 0], [400, 0], [500, -140], [420, -180], [300, 0], [0, 0]])
    const m = mergeRepeatedPasses(t)
    const a = m.w.findIndex(w => w > 0) - 1
    for (let i = 0; i < t.n; i++) if (t.s[i] < 500) t.y[i] += 2
    syncMergedPasses(t, m, i => i > a + 2)
    expect(t.y.slice(a - 30, a + 3).every(y => y === 0)).toBe(true)
  })

  it('leaves a hairpin and a crossing alone', () => {
    // A hairpin: the legs meet at the apex but run 14 m apart (two roads); near the apex they are close along the route
    const hp = trackFrom([[0, 0], [0, -300], [7, -312], [14, -300], [14, 0]])
    expect(mergeRepeatedPasses(hp).any).toBe(false)
    // A figure of eight crossing itself square on
    const x8 = trackFrom([[0, 0], [0, -400], [-200, -400], [-200, -200], [200, -200]])
    expect(mergeRepeatedPasses(x8).any).toBe(false)
  })
})

describe('a route that finishes on its own start road', () => {
  it('stays on the earlier pass to the end (no stub of road eased off it)', () => {
    // Out along the village street, round a loop, and back in on the same street 2.5 m to the side, finishing mid-street
    const t = trackFrom([[0, 0], [0, -600], [200, -600], [200, -300], [2.5, -300], [2.5, -150]])
    const m = mergeRepeatedPasses(t)
    expect(m.any).toBe(true)
    expect(m.w[t.n - 1]).toBeCloseTo(1, 3)
    expect(Math.abs(t.x[t.n - 1])).toBeLessThan(0.01)
    // The last 30 m are all merged: nothing of the later pass is drawn there
    for (let i = 0; i < t.n; i++) if (t.s[i] > t.total - MERGE_BLEND_M) expect(m.w[i]).toBeGreaterThan(0.999)
  })
})

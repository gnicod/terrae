import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { buildTrack } from '../shared/route-track'
import { RouteIndex } from '../shared/route-index'
import type { RailLine } from '../shared/rails'
import { addCrossingSignal, Tris } from '../shared-scene/rail-scene'
import * as THREE from 'three'
import { buildCellRails, ownedCrossings, ownedRuns, railDemand, sleeperMetres, sleeperReach, SLEEPER_TRIS_PER_M } from './cell-rails'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'

// The route runs along x at z = 0 (1 km); a railway crosses it at x = 500.
function route() {
  const proj = localProjection(6, 45)
  const pts: ElevationPoint[] = []
  for (let x = 0; x <= 1000; x += 10) {
    const [lng, lat] = proj.toLngLat(x, 0)
    pts.push({ lng, lat, elevation: 300, distance: x })
  }
  const track = buildTrack(pts, proj, { cornerM: 0, maxM: Infinity })!
  return { track, index: new RouteIndex(track) }
}
const line = (points: Array<[number, number]>): RailLine => ({ points, narrow: false, bridge: false, tunnel: false })
const B = { minX: -100, minZ: -2000, maxX: 1100, maxZ: 2000 }

describe('cell rails (P13a)', () => {
  it('a line crossing the route at grade yields one signal with two approaches on the road edges', () => {
    const { track, index } = route()
    const across = line([[500, -300], [500, 300]])
    const found = ownedCrossings(track, index, [across], B, () => true)
    expect(found).toHaveLength(1)
    const T = new Tris()
    const sig = addCrossingSignal(T, found[0], track, () => 300)
    expect(sig.approaches).toHaveLength(2)
    expect(T.triangles).toBeGreaterThan(100)
    // 4.8 m right of travel: z = +-4.8, before the rails on each side
    const zs = sig.approaches.map((a) => a.lz).sort((p, q) => p - q)
    expect(zs[0]).toBeCloseTo(-4.8, 0)
    expect(zs[1]).toBeCloseTo(4.8, 0)
    expect(sig.s).toBeCloseTo(500, -1)
  })

  it('a line that stays away from the route (or a cell that does not own the crossing) yields none', () => {
    const { track, index } = route()
    const apart = line([[500, 50], [500, 400]])
    expect(ownedCrossings(track, index, [apart], B, () => true)).toHaveLength(0)
    const across = line([[500, -300], [500, 300]])
    expect(ownedCrossings(track, index, [across], { ...B, minX: 600 }, () => true)).toHaveLength(0)
    // the route on a bridge there: not at grade
    expect(ownedCrossings(track, index, [across], B, () => false)).toHaveLength(0)
  })

  it('sleepers count only the metres inside the reach, and the demand carries them', () => {
    const along = line([[0, 100], [1000, 100]])
    const far = line([[0, 1500], [1000, 1500]])
    const dist = (_x: number, z: number, maxR: number) => (Math.abs(z) <= maxR ? Math.abs(z) : Infinity)
    const reach = sleeperReach(dist)
    expect(Math.round(sleeperMetres(along.points, B, reach))).toBe(1000)
    expect(sleeperMetres(far.points, B, reach)).toBe(0)
    expect(railDemand([along], B, dist)).toBe(Math.round(1000 * 3 + 1000 * SLEEPER_TRIS_PER_M))
    expect(railDemand([far], B, dist)).toBe(3000)
    expect(railDemand([along], B)).toBe(3000)
  })

  it('cuts a line to the segments a cell owns', () => {
    const runs = ownedRuns(line([[-500, 0], [0, 0], [500, 0], [1500, 0]]), { minX: 0, minZ: -10, maxX: 1000, maxZ: 10 })
    expect(runs).toHaveLength(1)
    expect(runs[0].points).toEqual([[0, 0], [500, 0]])
  })

  it('builds sleepers inside the reach only and the signals of a crossing, within the allowance', () => {
    const { track, index } = route()
    // A line along the route at 100 m (inside the reach) and one at 1500 m (outside), and one across the route
    const lines = [line([[0, 100], [900, 100]]), line([[0, 1500], [900, 1500]]), line([[500, -300], [500, 300]])]
    const dist = (x: number, z: number, maxR: number) => {
      const d = index.nearest(x, z, maxR).d
      return d <= maxR ? d : Infinity
    }
    const args = {
      rails: lines,
      bounds: B,
      sampler: { heightAt: () => 300 } as never,
      net: { roadAt: () => null } as never,
      field: null,
      water: null,
      material: new THREE.MeshBasicMaterial(),
      allow: 6000,
      routeDist: dist,
      route: () => ({ track, index }),
    }
    const run = (extra: object) => {
      const g = buildCellRails({ ...args, ...extra })
      for (;;) {
        const r = g.next()
        if (r.done) return r.value
      }
    }
    const withS = run({})
    const lean = run({ lean: true })
    expect(withS.signals).toHaveLength(1)
    expect(withS.signals[0].approaches).toHaveLength(2)
    expect(withS.info.signals).toBe(1)
    // sleepers: the 100 m line (900 m) at 0.65 m, nothing for the 1500 m one; the lean tier has none
    expect(withS.info.sleepers).toBeGreaterThan(1200)
    expect(withS.info.sleepers).toBeLessThan(1700)
    expect(lean.info.sleepers).toBe(0)
    expect(lean.signals).toHaveLength(1)
    // the allowance holds for the rails (the signals are the only addition)
    const sigTris = new Tris()
    addCrossingSignal(sigTris, ownedCrossings(track, index, lines, B, () => true)[0], track, () => 300)
    expect(withS.info.tris - sigTris.triangles).toBeLessThanOrEqual(6000 * 1.08)
    // FIX-RAILS: allowance 0, 20 and 60: the lines are still drawn (the near ones, lean), the signals stay, the sleepers are not paid
    for (const allow of [0, 20, 60]) {
      const starved = run({ allow })
      expect(starved.signals).toHaveLength(1)
      expect(starved.info.lines).toBeGreaterThan(0)
      expect(starved.info.metres).toBeGreaterThan(0)
      expect(starved.info.sleepers).toBe(0)
      expect(starved.pieces.length).toBeGreaterThan(0)
      expect(starved.info.tris - sigTris.triangles).toBeLessThanOrEqual(900 * 1.7 + 60)
    }
    // a 2-point line alone, allowance 0
    const solo = run({ rails: [lines[0]], allow: 0 })
    expect(solo.info.lines).toBe(1)
    expect(solo.info.form).toBe('lean')
  })
})

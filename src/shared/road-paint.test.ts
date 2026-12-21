import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from './projection'
import { buildTrack, type Track } from './route-track'
import { DistanceField, RouteIndex } from './route-index'
import { buildSideRoads } from './side-roads'
import { atlasAt, atlasTexels, DASH_CLEAR_M, MEDIAN_KERB_M, MOUTH_LIFT_Y, OUR_HALF_M, OUR_SHOULDER_M, RoadPaint, shoulderFns, smin } from './road-paint'
import { groundPads } from './junction-ground'
import { buildTerrainMesh, countCovered, TriangleGrid } from './corridor'
import { roadPieces, type RoadLine } from './roads'

function trackFrom(xz: Array<[number, number]>): Track {
  const proj = localProjection(5.69, 47.13)
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 200, distance: d }
  })
  const t = buildTrack(pts, proj, { cornerM: 0 })!
  for (let i = 0; i < t.n; i++) t.y[i] = 0
  return t
}

const line = (points: Array<[number, number]>, cls: string, surface = ''): RoadLine => ({ points, cls, surface, bridge: false, oneway: false })

/**
 * Our road runs north on flat ground at y 0 (travel north: east is on the right). A secondary
 * road tees in from the east up a 12% slope, a minor road crosses at an angle, a tertiary runs
 * 300 m off, and a copy of our own street a metre off is dropped
 */
function world() {
  const t = trackFrom([[0, 0], [0, -1200]])
  const index = new RouteIndex(t)
  const field = new DistanceField(t, 600)
  const demAt = (x: number) => Math.max(0, x) * 0.12
  const lines = [
    line([[400, -600], [0, -600]], 'secondary'),
    line([[-300, -330], [300, -230]], 'minor'),
    line([[300, -100], [300, -1100]], 'tertiary'),
    line([[1, -50], [1, -1150]], 'service'),
  ]
  const side = buildSideRoads({ lines, route: t, index, field, demAt, reach: { major: 800, minor: 500, path: 0 } })
  const paint = new RoadPaint(side.roads, t, index, side.junctions)
  const atlas = paint.bake({ nearM: 110, midM: 320, field })
  return { t, index, field, demAt, side, paint, atlas }
}

describe('side roads painted into the ground', () => {
  const w = world()

  it('paints each side road under its polyline, asphalt to its edges and grass past its shoulder', () => {
    expect(w.side.roads.length).toBeGreaterThanOrEqual(4)
    let checked = 0
    for (const r of w.side.roads) {
      const t = r.track
      for (let k = 0; k < t.n; k += 2) {
        if (w.index.distanceToLine(t.x[k], t.z[k], 30).d < 20) continue
        // Not at a crossing with another road
        const near = w.side.roads.some((o) => o !== r && Array.from({ length: o.track.n }, (_, q) => Math.hypot(o.track.x[q] - t.x[k], o.track.z[q] - t.z[k])).some((d) => d < 16))
        if (near) continue
        const i = Math.min(t.n - 2, k)
        const dx = t.x[i + 1] - t.x[i]
        const dz = t.z[i + 1] - t.z[i]
        const len = Math.hypot(dx, dz)
        const nx = -dz / len
        const nz = dx / len
        const at = (o: number) => atlasAt(w.atlas, t.x[k] + nx * o, t.z[k] + nz * o)
        // Every point of a painted road has a page; asphalt under the centre line and to the edges
        expect(at(0)).not.toBeNull()
        expect(at(0)!.edge).toBeLessThan(-r.spec.half + 0.6)
        expect(at(r.spec.half - 0.3)!.edge).toBeLessThan(0)
        expect(at(-(r.spec.half - 0.3))!.edge).toBeLessThan(0)
        // Past the shoulder: no paint (4 m out the field saturates)
        const out = at(r.spec.half + 2.5)
        expect(out === null || out.edge > 1.5).toBe(true)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(200)
  })

  it('keeps every painted texel off our road and shoulder, except in a junction mouth', () => {
    expect(w.paint.mouths.length).toBe(3)
    let inside = 0
    let mouths = 0
    for (const tx of atlasTexels(w.atlas)) {
      if (tx.edge >= OUR_SHOULDER_M) continue
      const d = w.index.distanceToLine(tx.x, tx.z, 10).d
      if (d >= OUR_HALF_M + OUR_SHOULDER_M) continue
      inside++
      const inMouth = w.paint.mouths.some((m) => Math.hypot(tx.x - m.x, tx.z - m.z) < m.r)
      expect(inMouth).toBe(true)
      if (inMouth) mouths++
    }
    // The mouths do paint up to (and a little under) our edge
    expect(mouths).toBeGreaterThan(50)
    expect(inside).toBe(mouths)
    // The doubled street a metre off ours is not painted at all
    for (let z = -100; z > -1100; z -= 25) {
      const p = atlasAt(w.atlas, 1, z)
      if (p && Math.abs(z + 600) > 20 && Math.abs(z + 280) > 25) expect(p.edge).toBeGreaterThan(OUR_SHOULDER_M)
    }
  })

  it('opens the mouth onto our edge with fillets, and our shoulder opens exactly there', () => {
    const tee = w.paint.mouths.find((m) => Math.abs(m.s - 600) < 6)!
    expect(tee.side).toBe(1)
    // Asphalt right at our edge across the side road's width, and wider (the fillets) than the road itself
    const edgeAt = (z: number) => atlasAt(w.atlas, OUR_HALF_M + 0.1, z)!.edge
    expect(edgeAt(-600)).toBeLessThan(-1)
    expect(edgeAt(-600 + 3.4)).toBeLessThan(0)
    expect(edgeAt(-600 - 3.4)).toBeLessThan(0)
    // Fillets meet our edge tangentially: no paint 12 m along our road from the side road
    expect(edgeAt(-600 + 12)).toBeGreaterThan(0)
    const plan = w.paint.shoulderPlan()
    const open = plan.open.filter((o) => o.side === 1 && o.s0 < 600 && o.s1 > 600)
    expect(open).toHaveLength(1)
    expect(open[0].s0).toBeLessThan(600 - 3.4)
    expect(open[0].s1).toBeGreaterThan(600 + 3.4)
    expect(open[0].s1 - open[0].s0).toBeLessThan(20)
    // The left shoulder stays whole at the tee
    expect(plan.open.some((o) => o.side === -1 && o.s0 < 600 && o.s1 > 600)).toBe(false)
    const fns = shoulderFns(plan, w.t.total)
    expect(fns.open(600, 1)).toBe(true)
    expect(fns.open(open[0].s0, 1)).toBe(false)
    expect(fns.flat(600, 1)).toBe(1)
    expect(fns.flat(600 + 40, 1)).toBe(0)
  })

  it('stops the dashes cleanly before our edge', () => {
    let dashes = 0
    for (let x = 1; x < 380; x += 0.25) {
      const p = atlasAt(w.atlas, x, -600)
      if (!p || p.along >= 0) continue
      expect(x).toBeGreaterThan(DASH_CLEAR_M)
      dashes++
    }
    expect(dashes).toBeGreaterThan(40)
    // The minor road has no dashes
    for (let x = 30; x < 280; x += 1) {
      const z = -330 + ((x + 300) / 600) * 100
      expect(atlasAt(w.atlas, x, z)!.along).toBeGreaterThanOrEqual(0)
    }
  })

  it('lifts the ground level with our road edge at the mouth, never over our road', () => {
    const pads = groundPads({ paint: w.paint, route: w.t, index: w.index })
    const mesh = buildTerrainMesh({ track: w.t, index: w.index, field: w.field, demAt: w.demAt, pads, halfWidth: 500 })
    expect(countCovered(mesh.positions, mesh.indices, w.t, 2, 0.1, [], undefined, pads.skipClearance)).toBe(0)
    const grid = new TriangleGrid(mesh.positions, mesh.indices)
    // Across the side road's mouth, from our edge out to 5.5 m: level with our edge (y 0.05) to the centimetre
    for (const o of [3.05, 3.5, 4.2, 5, 5.5]) {
      for (const dz of [-2.5, -1, 0, 1, 2.5]) {
        const h = grid.heightAt(o, -600 + dz)!
        expect(Math.abs(h - MOUTH_LIFT_Y)).toBeLessThan(0.01)
        expect(h).toBeLessThan(0.05)
      }
    }
    // Further up the side road the ground eases onto the 12% slope it climbs
    expect(grid.heightAt(40, -600)!).toBeGreaterThan(3)
    // Our other side and the shoulder away from the mouth keep the usual cut under our road
    expect(grid.heightAt(-3.6, -600)!).toBeLessThan(-0.1)
    expect(grid.heightAt(3.6, -560)!).toBeLessThan(-0.1)
  })

  it('never paints a copy of our own road beside it, but keeps a road leaving at a shallow angle', () => {
    const t = trackFrom([[0, 0], [0, -1200]])
    const index = new RouteIndex(t)
    // Our street drawn again, weaving 2.5-6 m off it for 300 m, joining at both ends
    const copy: Array<[number, number]> = []
    for (let z = -200; z >= -500; z -= 12) copy.push([copy.length % 2 ? 6 : 2.5, z])
    expect(roadPieces(copy, t, index)).toEqual([])
    // A fork leaving at 20 degrees and running 400 m away: kept, joined to our edge
    const fork = roadPieces([[0, -600], [140, -985]], t, index)
    expect(fork).toHaveLength(1)
    expect(fork[0].startJ).toBe(true)
  })

  it('smooth minimum: min far apart, below both when close', () => {
    expect(smin(1, 5, 2)).toBe(1)
    expect(smin(1, 1, 2)).toBeLessThan(1)
    expect(smin(0.3, 7, 0)).toBe(0.3)
  })
})

describe('a dual carriageway', () => {
  const pair = (apart: number) => {
    const t = trackFrom([[0, 0], [0, -1200]])
    const index = new RouteIndex(t)
    const field = new DistanceField(t, 600)
    // Two one-way carriageways `apart` m apart (centre to centre), 200 m east of our road
    const lines = [line([[196, -200], [196, -900]], 'primary'), line([[196 + apart, -900], [196 + apart, -200]], 'primary')]
    const side = buildSideRoads({ lines, route: t, index, field, demAt: () => 0, reach: { major: 800, minor: 500, path: 0 } })
    expect(side.roads.length).toBe(2)
    return { paint: new RoadPaint(side.roads, t, index, side.junctions), half: side.roads[0].spec.half }
  }
  const shoulder = (p: { surf: number }) => (p.surf - 0.5) * 2.4

  it('paints a wide median as a kerb along each carriageway and grass between, the outer shoulders as usual', () => {
    const apart = 14
    const { paint, half } = pair(apart)
    for (let o = 196 + half + 0.1; o < 196 + apart - half - 0.1; o += 0.25) expect(shoulder(paint.sample(o, -550))).toBeCloseTo(MEDIAN_KERB_M, 2)
    expect(paint.sample(196 + apart / 2, -550).edge).toBeGreaterThan(MEDIAN_KERB_M + 0.5)
    expect(shoulder(paint.sample(196 - half - 0.3, -550))).toBeGreaterThan(0.8)
    expect(shoulder(paint.sample(196 + apart + half + 0.3, -550))).toBeGreaterThan(0.8)
  })

  it('fills a narrow median with kerb (no sliver of grass)', () => {
    const half = pair(14).half
    const apart = 2 * half + 1
    const p2 = pair(apart)
    for (let o = 196 + half + 0.05; o < 196 + apart - half - 0.05; o += 0.1) {
      const p = p2.paint.sample(o, -550)
      expect(p.edge).toBeLessThan(shoulder(p))
    }
  })
})

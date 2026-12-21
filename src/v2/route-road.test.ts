import { describe, expect, it } from 'vitest'
import { SURFACE_ID } from '../shared/surface'
import { resampleRoute } from './map-match'
import { OverlayTrack } from './overlay-track'
import { RoadNetwork, type NetCell, type NetWay } from './road-network'
import { ROUTE_ROAD_HALF_M, ROUTE_ROAD_MIN_M, ROUTE_ROAD_UNDER_HALF_M, ROUTE_ROAD_UNDER_RAMP_M, routeRoadHalf, ROUTE_ROAD_TAPER_M, drapeY, offRoadRuns, routeRoadGeometry, routeRoadSurface } from './route-road'

/** A route along +x for 1200 m; the network has a road for 0-400 m and 800-1200 m, the middle is a park */
const px = [0, 1200]
const pz = [0, 0]
const dist = [0, 1200]
function way(id: number, x0: number, x1: number): NetWay {
  const x = Array.from({ length: Math.round((x1 - x0) / 50) + 1 }, (_, i) => x0 + i * 50)
  return { id, k: 'tertiary', osm: x.map((_, i) => id * 1000 + i), x, z: x.map(() => 0) }
}

function overlay(ways: NetWay[]) {
  const net = new RoadNetwork()
  const dem = () => 300
  net.ensureProfiles({ dem: { tryDemAt: dem }, graph: { ways }, bounds: { minX: -1e5, minZ: -1e5, maxX: 1e5, maxZ: 1e5 } } satisfies NetCell)
  const ot = new OverlayTrack(net, resampleRoute(px, pz, dist), () => 300, dem)
  ot.refresh(0, 1e9)
  return ot
}

describe('route road on off-network stretches (J10b)', () => {
  const ot = overlay([way(1, 0, 400), way(2, 800, 1200)])
  const t = ot.track

  it('uses the rendered path width for riders, preserving the width at a one-sample dropout', () => {
    expect(ot.halfAt(600)).toBe(ROUTE_ROAD_HALF_M)
    const street = overlay([way(1, 0, 1200)])
    const half = street.halfAt(600)
    expect(half).toBeGreaterThan(ROUTE_ROAD_HALF_M)
    street.drawn[street.matcher.indexAt(600)] = 0
    expect(street.halfAt(600)).toBe(half)
  })

  it('the matcher leaves the park off the road and the runs find exactly that stretch', () => {
    const st = ot.stats()
    expect(st.gaps).toBeGreaterThan(80)
    const runs = offRoadRuns(t.s, ot.onRoad, () => true, 0, t.n - 1)
    expect(runs).toHaveLength(1)
    expect(runs[0].m).toBeGreaterThan(320)
    expect(runs[0].m).toBeLessThan(420)
    expect(t.s[runs[0].a]).toBeGreaterThan(320)
    expect(t.s[runs[0].b]).toBeLessThan(805)
  })

  it('a stretch whose cells are not held yet is unknown, not a gap; a short one is jitter', () => {
    expect(offRoadRuns(t.s, ot.onRoad, () => false, 0, t.n - 1)).toHaveLength(0)
    // Held only for the first 100 m of the park: shorter than the threshold would be, if it were 150
    const part = offRoadRuns(t.s, ot.onRoad, (i) => t.s[i] < 500, 0, t.n - 1)
    expect(part).toHaveLength(1)
    expect(part[0].m).toBeLessThan(120)
    expect(offRoadRuns(t.s, ot.onRoad, () => true, 0, t.n - 1, 500)).toHaveLength(0)
    const s = [0, 4, 8, 12, 16, 20]
    expect(offRoadRuns(s, [1, 0, 0, 1, 1, 1], () => true, 0, 5)).toHaveLength(0)
    expect(ROUTE_ROAD_MIN_M).toBeGreaterThan(8)
  })

  it('a road with no gap draws nothing', () => {
    const full = overlay([way(1, 0, 1200)])
    expect(offRoadRuns(full.track.s, full.onRoad, () => true, 0, full.track.n - 1)).toHaveLength(0)
  })

  it('the strip follows the track at the cell-road crown, faces up, joins the road at both ends, gravel', () => {
    const runs = offRoadRuns(t.s, ot.onRoad, () => true, 0, t.n - 1)
    const g = routeRoadGeometry(t, runs, ot.onRoad, () => SURFACE_ID.asphalt, { road: [0.5, 0.5, 0.5], skirt: [0.6, 0.6, 0.5] })
    expect(g.runs).toBe(1)
    expect(g.metres).toBeGreaterThan(320)
    const rows = g.p.length / 15
    // Rows include the road sample either side of the run
    expect(rows).toBe(runs[0].b - runs[0].a + 3)
    for (let r = 0; r < rows; r++) {
      const crown = 3 * (5 * r + 2)
      expect(g.p[crown + 1]).toBeCloseTo(300 + 0.07, 5)
      expect(Math.abs(g.p[crown + 2])).toBeLessThan(1e-9)
      // the carriageway is ROUTE_ROAD_HALF_M each side, the skirt dips under the terrain
      expect(Math.abs(g.p[3 * (5 * r + 1) + 2])).toBeCloseTo(ROUTE_ROAD_HALF_M, 6)
      expect(g.p[3 * (5 * r) + 1]).toBeLessThan(300)
    }
    expect(new Set(g.sf)).toEqual(new Set([SURFACE_ID.gravel]))
    expect(g.i.length).toBe((rows - 1) * 4 * 6)
    for (let k = 0; k < g.i.length; k += 3) {
      const [a, b, c] = [g.i[k], g.i[k + 1], g.i[k + 2]]
      const ux = g.p[3 * b] - g.p[3 * a]
      const uz = g.p[3 * b + 2] - g.p[3 * a + 2]
      const vx = g.p[3 * c] - g.p[3 * a]
      const vz = g.p[3 * c + 2] - g.p[3 * a + 2]
      expect(uz * vx - ux * vz).toBeGreaterThan(0)
    }
  })

  it('a strip that ends at a held edge in the park tapers over its last 10 m: narrow, under the ground, no platform', () => {
    const ot2 = overlay([way(1, 0, 400)])
    const t2 = ot2.track
    const runs = offRoadRuns(t2.s, ot2.onRoad, (i) => t2.x[i] < 1000, 0, t2.n - 1)
    expect(runs).toHaveLength(1)
    expect(runs[0].b).toBeLessThan(t2.n - 1)
    const g = routeRoadGeometry(t2, runs, ot2.onRoad, () => SURFACE_ID.gravel, { road: [0.5, 0.5, 0.5], skirt: [0.6, 0.6, 0.5] })
    const rows = g.p.length / 15
    const row = (r: number) => ({
      crownY: g.p[3 * (5 * r + 2) + 1],
      edgeY: g.p[3 * (5 * r + 1) + 1],
      half: Math.abs(g.p[3 * (5 * r + 1) + 2]),
      s: g.r[3 * (5 * r + 2) + 1],
    })
    const last = row(rows - 1)
    // The very end: carriageway at the skirt depth, a fraction of the width
    expect(last.crownY).toBeLessThan(300 - 0.8)
    expect(last.edgeY).toBeLessThan(300 - 0.8)
    expect(last.half).toBeLessThan(ROUTE_ROAD_HALF_M * 0.5)
    // Monotone sink over the taper, full section before it
    const end = last.s
    let prevY = Infinity
    for (let r = 0; r < rows; r++) {
      const w = row(r)
      if (end - w.s >= ROUTE_ROAD_TAPER_M) {
        if (g.p[3 * (5 * r + 2) + 0] > 0) expect(w.half).toBeCloseTo(ROUTE_ROAD_HALF_M, 6)
        if (r > 2) expect(w.crownY).toBeCloseTo(300 + 0.07, 5)
      } else {
        expect(w.crownY).toBeLessThanOrEqual(prevY + 1e-9)
        prevY = w.crownY
      }
    }
    // The joined start (the road before it) keeps the full section
    expect(row(0).crownY).toBeCloseTo(300 + 0.07, 5)
    expect(row(0).half).toBeCloseTo(ROUTE_ROAD_HALF_M, 6)
  })

  it('at the route end the strip is whole under the last sample and closes 10 m past it (J13b, Paris km 2.17)', () => {
    const ot2 = overlay([way(1, 0, 400)])
    const t2 = ot2.track
    const runs = offRoadRuns(t2.s, ot2.onRoad, () => true, 0, t2.n - 1)
    expect(runs[0].b).toBe(t2.n - 1)
    const g = routeRoadGeometry(t2, runs, ot2.onRoad, () => SURFACE_ID.gravel, { road: [0.5, 0.5, 0.5], skirt: [0.6, 0.6, 0.5] })
    const rows = g.p.length / 15
    const at = (r: number) => ({ x: g.p[3 * (5 * r + 2)], crownY: g.p[3 * (5 * r + 2) + 1], half: Math.abs(g.p[3 * (5 * r + 1) + 2]) })
    // The last sample (the rider at the finish) keeps the full section
    const lastSample = at(rows - 2)
    expect(lastSample.x).toBeCloseTo(t2.x[t2.n - 1], 6)
    expect(lastSample.crownY).toBeCloseTo(300 + 0.07, 5)
    expect(lastSample.half).toBeCloseTo(ROUTE_ROAD_HALF_M, 6)
    // The closing row stands ROUTE_ROAD_TAPER_M past it, narrow and under the ground
    const close = at(rows - 1)
    expect(close.x).toBeCloseTo(t2.x[t2.n - 1] + ROUTE_ROAD_TAPER_M, 6)
    expect(close.crownY).toBeLessThan(300 - 0.8)
    expect(close.half).toBeLessThan(ROUTE_ROAD_HALF_M * 0.5)
    // Faces still look up across the closing quad
    const n = g.i.length
    const [a, b2, c] = [g.i[n - 3], g.i[n - 2], g.i[n - 1]]
    const ux = g.p[3 * b2] - g.p[3 * a]
    const uz = g.p[3 * b2 + 2] - g.p[3 * a + 2]
    const vx = g.p[3 * c] - g.p[3 * a]
    const vz = g.p[3 * c + 2] - g.p[3 * a + 2]
    expect(uz * vx - ux * vz).toBeGreaterThan(0)
  })

  it('keeps an unpaved planner surface and turns paved into gravel', () => {
    expect(routeRoadSurface(SURFACE_ID.asphalt)).toBe(SURFACE_ID.gravel)
    expect(routeRoadSurface(SURFACE_ID.concrete)).toBe(SURFACE_ID.gravel)
    expect(routeRoadSurface(SURFACE_ID.path)).toBe(SURFACE_ID.path)
    expect(routeRoadSurface(SURFACE_ID.cobbles)).toBe(SURFACE_ID.cobbles)
    // Over a mapped way under the ground (a cycle tunnel) the planner's paved surface stands
    expect(routeRoadSurface(SURFACE_ID.asphalt, true)).toBe(SURFACE_ID.asphalt)
    expect(routeRoadSurface(SURFACE_ID.concrete, true)).toBe(SURFACE_ID.concrete)
  })

  it('J13b: across a slope the strip lies on the ground (no level shelf), and a raised ramp keeps its level cross-section', () => {
    // Ground rising 0.4 m per metre to the left of travel (+z is right of a route along +x, so -z is left): a level strip would stand
    // 0.5 m proud of the ground at its low edge and bury its high edge
    const ground = (_x: number, z: number) => 300 - 0.4 * z
    const net = new RoadNetwork()
    const ways = [way(1, 0, 400), way(2, 800, 1200)]
    net.ensureProfiles({ dem: { tryDemAt: ground }, graph: { ways }, bounds: { minX: -1e5, minZ: -1e5, maxX: 1e5, maxZ: 1e5 } } satisfies NetCell)
    const o = new OverlayTrack(net, resampleRoute(px, pz, dist), () => 300, ground)
    o.gapLift = 0.1
    o.refresh(0, 1e9)
    const runs = offRoadRuns(o.track.s, o.onRoad, () => true, 0, o.track.n - 1)
    const g = routeRoadGeometry(o.track, runs, o.onRoad, () => SURFACE_ID.asphalt, { road: [0.5, 0.5, 0.5], skirt: [0.6, 0.6, 0.5] }, ground)
    let carriage = 0
    for (let v = 0; v < g.p.length / 3; v++) {
      const s = g.r[v * 3 + 1]
      if (s < 500 || s > 700) continue
      const y = g.p[v * 3 + 1]
      const gy = ground(g.p[v * 3], g.p[v * 3 + 2])
      if (g.r[v * 3 + 2] > 0) {
        carriage++
        // On the ground plus the gap lift and the crown, at both edges and the crown
        expect(y - gy).toBeGreaterThan(0.1)
        expect(y - gy).toBeLessThan(0.2)
      } else expect(y).toBeLessThan(gy)
    }
    expect(carriage).toBeGreaterThan(100)
    // Without the ground the cross-section is level (the old look, kept for a ramp)
    const flat = routeRoadGeometry(o.track, runs, o.onRoad, () => SURFACE_ID.asphalt, { road: [0.5, 0.5, 0.5], skirt: [0.6, 0.6, 0.5] })
    const mid = flat.r.findIndex((_, k) => k % 3 === 1 && flat.r[k] > 600)
    const v0 = (mid - 1) / 3
    expect(Math.abs(flat.p[(v0 + 1) * 3 + 1] - flat.p[(v0 + 3) * 3 + 1])).toBeLessThan(1e-6)
    // A sample 3 m over its ground is a ramp: drapeY leaves it level
    expect(drapeY(ground, 0, 303, 0, 0, -1)).toBe(303)
    expect(drapeY(ground, 0, 300.1, 0, 0, -1)).toBeCloseTo(300.5, 6)
    expect(drapeY(null, 0, 300.1, 0, 0, -1)).toBe(300.1)
  })
})

describe('route road over an underground match (J13b, Paris Tunnel de l\'Etoile)', () => {
  it('is a carriageway over the tube and ramps back to the path width either side', () => {
    const s = Array.from({ length: 41 }, (_, i) => i * 2)
    const drawn = s.map(() => 0)
    const under = s.map((v) => (v >= 40 && v <= 50 ? 1 : 0))
    expect(routeRoadHalf(s, drawn, under, 22)).toBeCloseTo(ROUTE_ROAD_UNDER_HALF_M, 6)
    expect(routeRoadHalf(s, drawn, under, 0)).toBeCloseTo(ROUTE_ROAD_HALF_M, 6)
    const mid = routeRoadHalf(s, drawn, under, 16)
    expect(mid).toBeGreaterThan(ROUTE_ROAD_HALF_M)
    expect(mid).toBeLessThan(ROUTE_ROAD_UNDER_HALF_M)
    expect(routeRoadHalf(s, drawn, under, 20 - ROUTE_ROAD_UNDER_RAMP_M / 2)).toBeCloseTo(ROUTE_ROAD_HALF_M, 6)
    expect(routeRoadHalf(s, drawn, null, 22)).toBe(ROUTE_ROAD_HALF_M)
  })
})

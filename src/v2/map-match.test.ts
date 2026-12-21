import { describe, expect, it } from 'vitest'
import { RoadNetwork, type NetWay } from './road-network'
import { MATCH_STEP_M, RouteMatcher, resampleRoute } from './map-match'

const way = (id: number, k: string, pts: Array<[number, number]>, osm: number[]): NetWay => ({
  id, k, osm: Float64Array.from(osm), x: Float64Array.from(pts.map((p) => p[0])), z: Float64Array.from(pts.map((p) => p[1])),
})

/** A route along the points, planner distance = polyline length */
function route(pts: Array<[number, number]>) {
  const dist = [0]
  for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  return resampleRoute(pts.map((p) => p[0]), pts.map((p) => p[1]), dist)
}

describe('map-match', () => {
  it('stays on the selected preview track beside a parallel main road', () => {
    const net = new RoadNetwork()
    const points: Array<[number, number]> = [[0, 0], [60, 0], [60, 50]]
    net.addWays([
      way(-61, 'track', points, [10, 11, 12]),
      way(-62, 'secondary', [[0, -2], [100, -2]], [20, 21]),
    ])
    const matcher = new RouteMatcher(net, route(points))
    matcher.match(0, 1e9)
    expect(Array.from(new Set(matcher.wayId))).toEqual([-61])
  })

  it('resamples every step of planner distance and ends exactly at the total', () => {
    const r = route([[0, 0], [0, -1000]])
    expect(r.s[1] - r.s[0]).toBeCloseTo(MATCH_STEP_M, 6)
    expect(r.s[r.n - 1]).toBeCloseTo(1000, 6)
    expect(r.z[r.n - 1]).toBeCloseTo(-1000, 6)
  })

  it('matches a straight road, ridden against the way order too', () => {
    const net = new RoadNetwork()
    net.addWays([way(1, 'secondary', [[0, 0], [0, -500], [0, -1000]], [10, 11, 12])])
    const fwd = new RouteMatcher(net, route([[2, -50], [2, -900]]))
    fwd.match(0, 1e9)
    expect(Array.from(new Set(fwd.wayId))).toEqual([1])
    expect(fwd.dir[3]).toBe(1)
    expect(fwd.t[0]).toBeCloseTo(50, 0)
    const back = new RouteMatcher(net, route([[-2, -900], [-2, -50]]))
    back.match(0, 1e9)
    expect(Array.from(new Set(back.wayId))).toEqual([1])
    expect(back.dir[3]).toBe(-1)
    expect(back.t[0]).toBeCloseTo(900, 0)
  })

  it('carries distance across a split in either direction without sticking to the endpoint', () => {
    const net = new RoadNetwork()
    net.addWays([
      way(1, 'tertiary', [[0, 0], [42.3, 0]], [10, 20]),
      way(2, 'tertiary', [[80, 0], [42.3, 0]], [30, 20]),
      way(3, 'residential', [[42.3, 0], [45, 50]], [20, 40]),
    ])
    for (const forward of [true, false]) {
      const m = new RouteMatcher(net, route(forward ? [[0, 0], [80, 0]] : [[80, 0], [0, 0]]))
      m.match(0, 1e9)
      for (let i = 0; i < m.samples.n; i++) {
        const x = forward ? i * MATCH_STEP_M : 80 - i * MATCH_STEP_M
        expect(m.wayId[i]).toBe(x < 42.3 ? 1 : 2)
        expect(m.t[i]).toBeCloseTo(x < 42.3 ? x : 80 - x, 3)
      }
    }
  })

  it('moves to the crossing road at a junction turn and reports the junction node', () => {
    const net = new RoadNetwork()
    net.addWays([
      way(1, 'secondary', [[0, 0], [0, -300]], [10, 20]),
      way(2, 'secondary', [[0, -300], [400, -300]], [20, 30]),
      way(3, 'residential', [[0, -300], [-400, -300]], [20, 40]),
    ])
    const m = new RouteMatcher(net, route([[0, 0], [0, -300], [400, -300]]))
    m.match(0, 1e9)
    expect(m.wayId[0]).toBe(1)
    expect(m.wayId[m.samples.n - 1]).toBe(2)
    const j = m.junctions(0, 1e9)
    expect(j).toHaveLength(1)
    expect(j[0].nodeId).toBe(20)
    expect(j[0].from).toBe(1)
    expect(j[0].to).toBe(2)
    expect(j[0].s).toBeGreaterThan(280)
    expect(j[0].s).toBeLessThan(330)
  })

  it('leaves a gap where no road is near, then matches it when the way arrives (retry)', () => {
    const net = new RoadNetwork()
    net.addWays([way(1, 'tertiary', [[0, 0], [0, -300]], [1, 2]), way(3, 'tertiary', [[0, -600], [0, -900]], [5, 6])])
    const m = new RouteMatcher(net, route([[0, 0], [0, -900]]))
    m.match(0, 1e9)
    const mid = m.indexAt(450)
    expect(m.wayId[mid]).toBe(0)
    expect(m.wayId[m.indexAt(100)]).toBe(1)
    expect(m.wayId[m.indexAt(800)]).toBe(3)
    net.addWays([way(2, 'tertiary', [[0, -300], [0, -600]], [2, 5])])
    expect(m.match(0, 1e9)).toBeNull()
    expect(m.match(0, 1e9, true)).not.toBeNull()
    expect(m.wayId[mid]).toBe(2)
  })

  it('does not match a road that runs across the route or lies past 25 m', () => {
    const net = new RoadNetwork()
    net.addWays([way(1, 'primary', [[-200, -100], [200, -100]], [1, 2]), way(2, 'primary', [[40, 0], [40, -400]], [3, 4])])
    const m = new RouteMatcher(net, route([[0, 0], [0, -400]]))
    m.match(0, 1e9)
    expect(Array.from(new Set(m.wayId))).toEqual([0, 0].slice(0, 1))
  })

  it('stays on its own road beside a parallel one', () => {
    const net = new RoadNetwork()
    net.addWays([way(1, 'primary', [[0, 0], [0, -600]], [1, 2]), way(2, 'residential', [[9, 0], [9, -600]], [3, 4])])
    const m = new RouteMatcher(net, route([[3, 0], [3, -600]]))
    m.match(0, 1e9)
    // Starts on the nearer way (2 at 6 m vs 1 at 3 m: 1) and never hops
    expect(new Set(m.wayId).size).toBe(1)
  })

  it('a pass ridden twice matches the same way twice, plainly', () => {
    const net = new RoadNetwork()
    net.addWays([way(1, 'secondary', [[0, 0], [0, -600]], [1, 2])])
    // Up and down the same road: s keeps counting, the matched t goes up then down
    const m = new RouteMatcher(net, route([[0, 0], [0, -600], [0, 0]]))
    m.match(0, 1e9)
    const up = m.indexAt(300)
    const down = m.indexAt(900)
    expect(m.wayId[up]).toBe(1)
    expect(m.wayId[down]).toBe(1)
    expect(m.dir[up]).toBe(1)
    expect(m.dir[down]).toBe(-1)
    expect(m.t[up]).toBeCloseTo(m.samples.s[up], 0)
    expect(m.t[down]).toBeCloseTo(1200 - m.samples.s[down], 0)
  })

  it('reset forgets the samples from an index on', () => {
    const net = new RoadNetwork()
    net.addWays([way(1, 'secondary', [[0, 0], [0, -600]], [1, 2])])
    const m = new RouteMatcher(net, route([[0, 0], [0, -600]]))
    m.match(0, 1e9)
    m.reset(m.indexAt(300))
    expect(m.wayId[m.indexAt(100)]).toBe(1)
    expect(m.wayId[m.indexAt(400)]).toBe(0)
    m.match(0, 1e9)
    expect(m.wayId[m.indexAt(400)]).toBe(1)
  })

  it('rides the carriageway, not the footway or cycleway beside it', () => {
    const net = new RoadNetwork()
    net.addWays([
      way(1, 'footway', [[1, 0], [1, -500]], [10, 11]),
      way(2, 'secondary', [[6, 0], [6, -500]], [20, 21]),
      way(3, 'cycleway', [[-3, 0], [-3, -500]], [30, 31]),
    ])
    const m = new RouteMatcher(net, route([[0, -20], [0, -400]]))
    m.match(0, 1e9)
    expect(Array.from(new Set(m.wayId))).toEqual([2])
  })

  it('keeps a cycleway when no carriageway lies within 16 m, and a footway when none is near', () => {
    const net = new RoadNetwork()
    net.addWays([
      way(1, 'cycleway', [[1, 0], [1, -500]], [10, 11]),
      way(2, 'secondary', [[24, 0], [24, -500]], [20, 21]),
      way(3, 'footway', [[100, 0], [100, -500]], [30, 31]),
    ])
    const a = new RouteMatcher(net, route([[0, -20], [0, -400]]))
    a.match(0, 1e9)
    expect(Array.from(new Set(a.wayId))).toEqual([1])
    const b = new RouteMatcher(net, route([[101, -20], [101, -400]]))
    b.match(0, 1e9)
    expect(Array.from(new Set(b.wayId))).toEqual([3])
  })

  it('keeps stacked switchback legs independent through a hairpin', () => {
    // Two legs 6 m apart in plan view, running in opposite directions,
    // joined by a hairpin at the far end. The route climbs leg 1 (north),
    // hairpins, and descends leg 2 (south). The matcher must not jump to
    // the neighbouring leg while climbing, even though it lies within
    // MATCH_MAX_M and runs the route's bearing (in reverse).
    const net = new RoadNetwork()
    net.addWays([
      // Leg 1: south end at (0,0), north end at (0,-200). OSM nodes 1,2.
      way(1, 'secondary', [[0, 0], [0, -200]], [1, 2]),
      // Leg 2: north end at (6,-200), south end at (6,0). OSM nodes 3,4.
      // Shares no node with leg 1 (not a junction, just a stacked switchback).
      way(2, 'secondary', [[6, -200], [6, 0]], [3, 4]),
      // Hairpin connector: joins leg 1's north end to leg 2's north end.
      way(3, 'secondary', [[0, -200], [3, -206], [6, -200]], [2, 5, 3]),
    ])
    // Route: up leg 1, around the hairpin, down leg 2
    const m = new RouteMatcher(net, route([
      [0, 0], [0, -200], [3, -206], [6, -200], [6, 0],
    ]))
    m.match(0, 1e9)

    // Climbing leg 1 (first half): every sample must be on way 1, not way 2
    const climbEnd = m.indexAt(180)
    for (let i = 0; i <= climbEnd; i++) {
      expect(m.wayId[i], `climbing sample ${i} at s=${m.samples.s[i]}`).toBe(1)
    }

    // Descending leg 2 (last quarter): every sample must be on way 2, not way 1
    const descStart = m.indexAt(m.samples.s[m.samples.n - 1] - 150)
    for (let i = descStart; i < m.samples.n; i++) {
      expect(m.wayId[i], `descending sample ${i} at s=${m.samples.s[i]}`).toBe(2)
    }

    // The hairpin connector (way 3) must appear between the two legs
    const ways = new Set(m.wayId)
    expect(ways.has(3)).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from './projection'
import { buildTrack } from './route-track'
import { RouteIndex } from './route-index'
import { CLEAR_M, CLOSE_AHEAD_M, chainRails, clipToSquare, crossingClosed, HOLD_BEFORE_M, HOLD_RIDER_AFTER_M, HOLD_RIDER_BEFORE_M, holdSpeed, isDrawnRail, levelCrossings, lineLength, ourRoadRailRuns, railProfile, railSpans, RAIL_OVER_ROAD_M, riderNearCrossing, roadFrame, ROAD_GAP_M, sAlong, TRAIN_BRAKE_MAX, type RailLine } from './rails'

function trackFrom(xz: Array<[number, number]>) {
  const proj = localProjection(6, 45)
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 300, distance: d }
  })
  return buildTrack(pts, proj, { cornerM: 0, maxM: Infinity })!
}

describe('railways', () => {
  it('draws main lines and spurs, not trams, funiculars, sidings or yards', () => {
    expect(isDrawnRail('rail', 'rail', '')).toBe(true)
    expect(isDrawnRail('rail', 'narrow_gauge', 'spur')).toBe(true)
    expect(isDrawnRail('rail', 'rail', 'siding')).toBe(false)
    expect(isDrawnRail('rail', 'rail', 'yard')).toBe(false)
    expect(isDrawnRail('rail', 'funicular', '')).toBe(false)
    expect(isDrawnRail('transit', 'tram', '')).toBe(false)
  })

  it('cuts a line to its tile\'s own square, so a line in two tiles\' buffers is drawn once', () => {
    const line = [{ x: -100, y: 2048 }, { x: 4200, y: 2048 }]
    const pieces = clipToSquare(line, 4096)
    expect(pieces).toHaveLength(1)
    expect(pieces[0][0].x).toBeCloseTo(0, 6)
    expect(pieces[0][1].x).toBeCloseTo(4096, 6)
    // In and out and in again: two pieces
    const zig = [{ x: 100, y: 100 }, { x: 100, y: -300 }, { x: 300, y: -300 }, { x: 300, y: 500 }]
    expect(clipToSquare(zig, 4096)).toHaveLength(2)
    // The neighbour's half of the same line, from its buffer: none of it here
    expect(clipToSquare([{ x: -300, y: 10 }, { x: -50, y: 10 }], 4096)).toHaveLength(0)
  })

  it('finds a level crossing where a line meets our road at grade, not under a rail bridge', () => {
    const track = trackFrom([[0, 0], [0, -1000]])
    const index = new RouteIndex(track)
    const across: RailLine = { points: [[-300, -400], [300, -400]], narrow: false, bridge: false, tunnel: false }
    const bridge: RailLine = { points: [[-300, -700], [300, -700]], narrow: false, bridge: true, tunnel: false }
    const along: RailLine = { points: [[40, 0], [40, -1000]], narrow: false, bridge: false, tunnel: false }
    const c = levelCrossings(track, index, [across, bridge, along], [])
    expect(c).toHaveLength(1)
    expect(c[0].s).toBeCloseTo(400, -1)
    expect(Math.abs(c[0].rx)).toBeCloseTo(1, 3)
    // The railway cut 6 m either side of our road (as OpenMapTiles does): still one crossing
    const cutA: RailLine = { points: [[-300, -600], [-6, -600]], narrow: false, bridge: false, tunnel: false }
    const cutB: RailLine = { points: [[6, -600], [300, -600]], narrow: false, bridge: false, tunnel: false }
    const cut = levelCrossings(track, index, [cutA, cutB], [])
    expect(cut).toHaveLength(1)
    expect(cut[0].s).toBeCloseTo(600, -1)
    // A railway ending beside our road, alongside it, is no crossing
    expect(levelCrossings(track, index, [{ points: [[6, -100], [6, -300]], narrow: false, bridge: false, tunnel: false }], [])).toHaveLength(0)
    // Our road on a bridge there: no crossing at grade
    expect(levelCrossings(track, index, [across], [{ s0: 380, s1: 420, kind: 'bridge' }])).toHaveLength(0)
  })

  it('lays a line on the ground, and a bridge straight between its ends and over our road with clearance', () => {
    const ground = (x: number) => (x > -50 && x < 50 ? -10 : 0)
    const flat: RailLine = { points: [[-200, 0], [200, 0]], narrow: false, bridge: false, tunnel: false }
    const prof = railProfile(flat, (x) => ground(x), () => null)
    expect(prof.every(([x, , y]) => y >= ground(x) + 0.1)).toBe(true)
    const bridge: RailLine = { ...flat, bridge: true }
    const roadAt = (x: number, z: number) => (Math.abs(x) < 5 && Math.abs(z) < 5 ? -10 : null)
    const bp = railProfile(bridge, (x) => ground(x), roadAt)
    const mid = bp.find(([x]) => Math.abs(x) < 3)!
    expect(mid[2]).toBeGreaterThanOrEqual(-10 + RAIL_OVER_ROAD_M - 0.01)
    expect(bp[0][2]).toBeCloseTo(0.3, 3)
  })

  it('chains the pieces cut at tile edges and chunk joins into one line for the trains', () => {
    const a: Array<[number, number, number]> = [[0, 0, 0], [500, 0, 1]]
    const b: Array<[number, number, number]> = [[500.4, 0, 1], [1000, 0, 2]]
    const c: Array<[number, number, number]> = [[1500, 0, 3], [1000.2, 0, 2]]
    const lines = chainRails([b, c, a])
    expect(lines).toHaveLength(1)
    expect(lineLength(lines[0])).toBeCloseTo(1500, -1)
    expect(chainRails([a, [[3000, 0, 0], [3500, 0, 0]]])).toHaveLength(2)
    // Cut 6 m either side of a road it crosses: one line over the gap, but not a line off to the side
    const d: Array<[number, number, number]> = [[512, 0, 1], [900, 0, 1]]
    expect(chainRails([a, d])).toHaveLength(1)
    expect(chainRails([a, [[505, 9, 1], [505, 400, 1]]])).toHaveLength(2)
  })
})

describe('level crossing lights and the trains waiting for the rider', () => {
  it('finds a crossing along a train line, across the gap OSM cuts under the road', () => {
    const line = [[0, 0], [100, 0], [110, 0], [200, 0]]
    expect(sAlong(line, 105, 0)).toBeCloseTo(105)
    expect(sAlong(line, 150, 6)).toBeCloseTo(150)
    expect(sAlong(line, 150, 30)).toBe(-1)
    expect(sAlong([[0, 0], [0, 50], [50, 50]], 40, 52)).toBeCloseTo(90)
  })
  it('closes before the head comes and opens once the tail has cleared, either way along the line', () => {
    const len = 4 * 20.6
    // Head 800 m before the crossing: open; 400 m before: closed
    expect(crossingClosed(1000, 200, 1, len)).toBe(false)
    expect(crossingClosed(1000, 1000 - CLOSE_AHEAD_M, 1, len)).toBe(true)
    expect(crossingClosed(1000, 600, 1, len)).toBe(true)
    // Over it, then the tail past by less than CLEAR_M, then clear
    expect(crossingClosed(1000, 1050, 1, len)).toBe(true)
    expect(crossingClosed(1000, 1000 + len + CLEAR_M - 1, 1, len)).toBe(true)
    expect(crossingClosed(1000, 1000 + len + CLEAR_M + 1, 1, len)).toBe(false)
    // Running the other way
    expect(crossingClosed(1000, 1400, -1, len)).toBe(true)
    expect(crossingClosed(1000, 1600, -1, len)).toBe(false)
    expect(crossingClosed(1000, 900, -1, len)).toBe(false)
    expect(crossingClosed(1000, 950, -1, len)).toBe(true)
  })
  it('keeps the rider off the crossing while a train comes: trains wait before it', () => {
    expect(riderNearCrossing(1000 - HOLD_RIDER_BEFORE_M, 1000)).toBe(true)
    expect(riderNearCrossing(1000 + HOLD_RIDER_AFTER_M, 1000)).toBe(true)
    expect(riderNearCrossing(1000 - HOLD_RIDER_BEFORE_M - 1, 1000)).toBe(false)
    expect(riderNearCrossing(1000 + HOLD_RIDER_AFTER_M + 1, 1000)).toBe(false)
    // Rider far: free
    expect(holdSpeed(300, false, 25)).toBe(Infinity)
    // Rider near, room to brake: on the braking curve, stopped at the hold point
    expect(holdSpeed(560, true, 25)).toBeCloseTo(Math.sqrt(2 * 500), 6)
    expect(holdSpeed(HOLD_BEFORE_M, true, 0.2)).toBe(0)
    // Too close to stop gently: goes on (it clears long before the rider gets there)
    expect(holdSpeed(120, true, 27)).toBe(Infinity)
    expect((27 * 27) / (2 * 60)).toBeGreaterThan(TRAIN_BRAKE_MAX)
    // Behind it: free
    expect(holdSpeed(-20, true, 25)).toBe(Infinity)
  })
  it('a train approaching while the rider rides through never reaches the crossing before the rider has passed', () => {
    const cs = 2000
    let rider = 1000
    let s = 0
    let v = 27
    let onCrossingWithRiderNear = 0
    for (let t = 0; t < 600; t += 0.1) {
      rider += 8 * 0.1
      const target = Math.min(27, holdSpeed(cs - s, riderNearCrossing(rider, cs), v))
      v = target < v ? Math.max(target, v - TRAIN_BRAKE_MAX * 0.1) : Math.min(target, v + 0.4 * 0.1)
      s += v * 0.1
      if (s >= cs - 1 && s - 100 <= cs + 15 && Math.abs(rider - cs) < 300) onCrossingWithRiderNear++
    }
    expect(onCrossingWithRiderNear).toBe(0)
    // ...and it went on afterwards
    expect(s).toBeGreaterThan(cs + 500)
  })

})

describe('level crossing geometry', () => {
  // Our road east along z = 0
  const track = trackFrom([[-200, 0], [200, 0]])
  const index = new RouteIndex(track)
  const line = (pts: Array<[number, number]>): RailLine => ({ points: pts, narrow: false, bridge: false, tunnel: false })

  it('knows where a point is against our road', () => {
    const f = roadFrame(track, index, 50, 3)!
    expect(f.s).toBeCloseTo(250, 1)
    expect(Math.abs(f.l)).toBeCloseTo(3, 3)
    expect(Math.sign(roadFrame(track, index, 50, -3)!.l)).toBe(-Math.sign(f.l))
    expect(roadFrame(track, index, 50, 200)).toBeNull()
  })

  it('fills the hole the tiles cut at a road, pairing facing ends, and carries a lone end over our road', () => {
    // A shallow line cut 6 m either side of our road (about 30°): one span joins the two ends
    const a = line([[-60, -40], [-12, -6]])
    const b = line([[12, 6], [60, 40]])
    const spans = railSpans(track, index, [a, b])
    expect(spans).toHaveLength(1)
    expect(spans[0].points).toEqual([[-12, -6], [12, 6]])
    // A line alongside, ending: no span
    expect(railSpans(track, index, [line([[-100, 20], [-10, 20]])])).toHaveLength(0)
    // A lone end heading across: carried straight past the far edge
    const lone = railSpans(track, index, [a])
    expect(lone).toHaveLength(1)
    const [, end] = lone[0].points
    expect(end[1]).toBeGreaterThan(ROAD_GAP_M)
    // A gap too long, or ends not facing: none
    expect(railSpans(track, index, [line([[-100, 50], [-60, 50]]), line([[0, 50], [40, 50]])])).toHaveLength(0)
  })

  it('finds where railways lie on our road, so its lines stop for the panel', () => {
    const runs = ourRoadRailRuns(track, index, [line([[-12, -6], [12, 6]])])
    expect(runs).toHaveLength(1)
    const [s0, s1] = runs[0]
    // ±4.4 m of our centre along a 30° line: about ±8.8 m along our road
    expect(s0).toBeGreaterThan(200 - 11)
    expect(s0).toBeLessThan(200 - 7)
    expect(s1).toBeGreaterThan(200 + 7)
    expect(s1).toBeLessThan(200 + 11)
    expect(ourRoadRailRuns(track, index, [line([[-50, 30], [50, 30]])])).toHaveLength(0)
  })

  it('puts the crossing on the span, with its direction', () => {
    const lines = [line([[-60, -40], [-12, -6]]), line([[12, 6], [60, 40]])]
    const xs = levelCrossings(track, index, lines.concat(railSpans(track, index, lines)), [])
    expect(xs).toHaveLength(1)
    expect(Math.abs(xs[0].x)).toBeLessThan(1.5)
    expect(Math.abs(xs[0].z)).toBeLessThan(1.5)
    expect(Math.abs(xs[0].rz / xs[0].rx)).toBeCloseTo(0.5, 1)
  })
})

import { describe, expect, it } from 'vitest'
import { gradeAt, visualPitchAt } from '../shared/route-track'
import { TrackFollower } from '../engine/track-follower'
import { resampleRoute } from './map-match'
import { OverlayTrack } from './overlay-track'
import { RoadNetwork } from './road-network'

function gap(total: number, elevation: (x: number) => number) {
  return new OverlayTrack(new RoadNetwork(), resampleRoute([0, total], [0, 0], [0, total]), elevation, elevation)
}

describe('World v2 gap grades', () => {
  it.each([.08, -.08, .15, -.15])('keeps a steady %s slope through both endpoints, even on a short ride', grade => {
    for (const length of [31, 237]) {
      const height = (x: number) => 450 + x * grade
      const overlay = gap(length, height)
      overlay.refresh(0, length)
      const track = overlay.track
      const rider = new TrackFollower(track)
      for (const [i, s] of track.s.entries()) {
        expect(track.y[i]).toBeCloseTo(height(s), 7)
        expect(gradeAt(track, s)).toBeCloseTo(grade, 7)
        expect(rider.gradeAt(s)).toBeCloseTo(grade, 7)
        expect(Math.tan(visualPitchAt(track, s))).toBeCloseTo(grade, 7)
      }
    }
  })

  it('still bridges an actual depression, with identical heights on incremental refresh', () => {
    const height = (x: number) => 500 + x * .06 - (x >= 108 && x <= 124 ? 9 : 0)
    const full = gap(403, height)
    full.refresh(0, 403)
    expect(full.track.y[29]).toBeGreaterThan(504)
    const sliced = gap(403, height)
    for (let d = 0; d < 403; d += 40) sliced.refresh(d, d + 40)
    expect(sliced.track.y).toEqual(full.track.y)
  })
})

it('keeps the total climb when smoothing a steep road out of a flat junction', () => {
  const net = new RoadNetwork()
  const way = { id: 1, k: 'tertiary', osm: [1, 2], x: [0, 302], z: [0, 0] }
  const height = (x: number) => 400 + .1 * Math.max(0, x - 16)
  net.ensureProfiles({ dem: { tryDemAt: height }, graph: { ways: [way] },
    bounds: { minX: -10, maxX: 310, minZ: -10, maxZ: 10 } })
  // A solved deck with a level junction mouth and an otherwise constant incline.
  net.heightAt = (_, t) => height(t)
  net.ridingProfileOf = () => undefined
  const road = new OverlayTrack(net, resampleRoute(way.x, way.z, way.x), height, height)
  road.refresh(0, 302)
  const { y, gradeY, s } = road.track
  expect(road.onRoad.every(Boolean)).toBe(true)
  expect(y[4]).toBeCloseTo(400)
  expect(gradeY![0]).toBeCloseTo(y[0], 5)
  expect(gradeY!.at(-1)).toBeCloseTo(y.at(-1)!, 5)
  expect(gradeAt(road.track, 16)).toBeGreaterThan(0)
  for (let k = 1; k < s.length; k++) {
    const grade = (gradeY![k] - gradeY![k - 1]) / (s[k] - s[k - 1])
    expect(grade).toBeGreaterThanOrEqual(-1e-6)
    expect(grade).toBeLessThan(.12)
  }
  const first = gradeY!.slice()
  road.refresh(20, 72)
  expect(gradeY).toEqual(first)
})

it.each([0, 122])('continues the adjoining grade across an isolated missing endpoint at %s m', missing => {
  const net = new RoadNetwork()
  const way = { id: 1, k: 'tertiary', osm: [1, 2], x: [0, 122], z: [0, 0] }
  const height = (x: number) => 450 + x * .08
  net.ensureProfiles({ dem: { tryDemAt: height }, graph: { ways: [way] },
    bounds: { minX: -10, maxX: 130, minZ: -10, maxZ: 10 } })
  net.heightAt = (_, t) => Math.abs(t - missing) < .01 ? NaN : height(t)
  net.ridingProfileOf = () => undefined
  const road = new OverlayTrack(net, resampleRoute(way.x, way.z, way.x), height,
    x => height(x) + (Math.abs(x - missing) < .01 ? 2 : 0))
  road.refresh(0, 122)
  const endpoint = missing ? road.track.n - 1 : 0
  expect(road.onRoad[endpoint]).toBe(0)
  expect(road.track.y[endpoint]).toBeCloseTo(height(missing) + 2)
  expect(gradeAt(road.track, missing)).toBeCloseTo(.08)
  road.refresh(missing, missing)
  expect(gradeAt(road.track, missing)).toBeCloseTo(.08)
})

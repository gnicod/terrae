import { describe, expect, it } from 'vitest'
import { smoothWay, CHORD_TURN_RAD } from './way-smooth'
import { RoadNetwork } from './road-network'
import type { NetWay } from './road-network'

const way = (pts: Array<[number, number]>, id = 1): NetWay => ({ id, k: 'residential', osm: pts.map((_p, i) => 100 + i), x: pts.map((p) => p[0]), z: pts.map((p) => p[1]) })

/** Largest heading change between consecutive segments, radians */
function maxTurn(w: NetWay, from = 0, to = w.x.length): number {
  let m = 0
  for (let i = Math.max(1, from); i + 1 < Math.min(to, w.x.length); i++) {
    const a = Math.atan2(w.z[i] - w.z[i - 1], w.x[i] - w.x[i - 1])
    const b = Math.atan2(w.z[i + 1] - w.z[i], w.x[i + 1] - w.x[i])
    let d = Math.abs(b - a)
    if (d > Math.PI) d = 2 * Math.PI - d
    m = Math.max(m, d)
  }
  return m
}

describe('smoothWay', () => {
  it('keeps long rural segments close to their mapped chord', () => {
    const s = smoothWay(way([[-20, -15], [0, 0], [600, 0], [620, -15]], -123))
    const start = Array.from(s.osm).indexOf(101)
    const end = Array.from(s.osm).indexOf(102)
    expect(s.x[start]).toBe(0)
    expect(s.x[end]).toBe(600)
    expect(end - start).toBeGreaterThan(1)
    for (let i = start + 1; i <= end; i++) {
      expect(s.x[i]).toBeGreaterThan(s.x[i - 1])
      expect(Math.abs(s.z[i])).toBeLessThan(2.5)
    }
  })

  // A 30 m radius bend sampled by four nodes: 30 degrees between the chords
  const bend = way([[0, 0], [30, 0], [58, 8], [80, 28], [92, 55]])
  it('keeps every node where it was, with its id', () => {
    const s = smoothWay(bend)
    for (let i = 0; i < bend.x.length; i++) {
      const k = Array.from(s.osm).indexOf(bend.osm[i])
      expect(k).toBeGreaterThanOrEqual(0)
      expect(s.x[k]).toBe(bend.x[i])
      expect(s.z[k]).toBe(bend.z[i])
    }
    expect(s.osm.length).toBeGreaterThan(bend.osm.length)
    expect(Array.from(s.osm).filter((id) => id === 0).length).toBe(s.osm.length - bend.osm.length)
  })
  it('turns less than a chord turn at every inserted point', () => {
    const s = smoothWay(bend)
    expect(maxTurn(bend)).toBeGreaterThan(0.4)
    expect(maxTurn(s)).toBeLessThan(CHORD_TURN_RAD * 2.2)
  })
  it('does not bulge more than a few metres off the chords', () => {
    const s = smoothWay(bend)
    for (let i = 0; i < s.x.length; i++) {
      let best = Infinity
      for (let k = 0; k + 1 < bend.x.length; k++) {
        const ax = bend.x[k]
        const az = bend.z[k]
        const ex = bend.x[k + 1] - ax
        const ez = bend.z[k + 1] - az
        const u = Math.max(0, Math.min(1, ((s.x[i] - ax) * ex + (s.z[i] - az) * ez) / (ex * ex + ez * ez)))
        best = Math.min(best, Math.hypot(s.x[i] - (ax + ex * u), s.z[i] - (az + ez * u)))
      }
      expect(best).toBeLessThan(4)
    }
  })
  it('leaves a straight way and a street corner alone', () => {
    const straight = way([[0, 0], [20, 0], [40, 0]])
    expect(smoothWay(straight)).toBe(straight)
    const corner = way([[0, 0], [20, 0], [20, 20]])
    expect(smoothWay(corner)).toBe(corner)
  })
})

describe('RoadNetwork with smoothed ways', () => {
  it('samples the bend finely and keeps the node samples', () => {
    const bend = way([[0, 0], [30, 0], [58, 8], [80, 28], [92, 55]])
    const net = new RoadNetwork()
    net.addWays([bend])
    const w = net.wayOf(1)!
    expect(w.x.length).toBeGreaterThan(bend.x.length)
    expect(net.nodeIdsOf(1)!.length).toBe(w.x.length)
    // the way's own length is the curve's, a little over the chords'
    const chord = Array.from(bend.x).slice(1).reduce((a, _x, i) => a + Math.hypot(bend.x[i + 1] - bend.x[i], bend.z[i + 1] - bend.z[i]), 0)
    expect(net.lengthOf(1)).toBeGreaterThanOrEqual(chord)
    expect(net.lengthOf(1)).toBeLessThan(chord * 1.05)
  })
})

describe('P15 hairpins and way ends', () => {
  // A hairpin digitised with two nodes, 100 degrees each: the apex is 20 m from the legs
  const hairpin = (k: string) => ({ ...way([[0, 0], [30, 0], [42, 14], [30, 28], [0, 28]]), k })
  it('rounds a sparse hairpin of an open road but keeps a street corner', () => {
    const open = smoothWay(hairpin('tertiary'))
    const street = smoothWay(hairpin('residential'))
    expect(maxTurn(open)).toBeLessThan(CHORD_TURN_RAD * 2.5)
    expect(maxTurn(street)).toBeGreaterThan(1.2)
  })
  it('turns a 143-degree apex of any class into a bend, not a corner', () => {
    const apex = smoothWay({ ...way([[0, 0], [40, 0], [40 + 30 * Math.cos(0.6), 30 * Math.sin(0.6)]]), k: 'residential' })
    expect(apex.x.length).toBeGreaterThan(5)
    expect(maxTurn(apex)).toBeLessThan(0.3)
  })
  it('lets a way end continue the bend of its last segments', () => {
    // Three nodes on a circle of radius 40: the end tangent follows the circle instead of the last chord
    const R = 40
    const pts: Array<[number, number]> = [0, 0.4, 0.8].map((a) => [R * Math.sin(a), R * (1 - Math.cos(a))])
    const s = smoothWay(way(pts))
    const n = s.x.length
    const end = Math.atan2(s.z[n - 1] - s.z[n - 2], s.x[n - 1] - s.x[n - 2])
    // The circle's tangent at 0.8 rad is 0.8; the last chord points at 0.6, the curve's last piece must be nearer to 0.8
    expect(Math.abs(end - 0.8)).toBeLessThan(Math.abs(0.6 - 0.8))
  })
})

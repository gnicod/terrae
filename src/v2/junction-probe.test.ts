import { describe, expect, it } from 'vitest'
import { probeJunctions, type JunctionLine } from './junction-probe'

/** A straight way along x (or z) with a node at each end and one in the middle, flat at height y */
function line(wayId: number, cls: JunctionLine['cls'], pts: Array<[number, number]>, ids: number[], ys: number[]): JunctionLine {
  const s = [0]
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  return { wayId, cls, osm: ids, x: pts.map((p) => p[0]), z: pts.map((p) => p[1]), profile: { s, y: ys, nodeAt: pts.map((_p, i) => i) } }
}
const all = () => true

describe('probeJunctions', () => {
  // The main road runs along x through node 2 at the origin; the side road comes up from -z and ends there (a T)
  const main = (y: number) => line(1, 'primary', [[-100, 0], [0, 0], [100, 0]], [1, 2, 3], [y, y, y])

  it('a T whose side road meets the main surface level is clean', () => {
    const side = line(2, 'residential', [[0, -100], [0, -30], [0, 0]], [4, 5, 2], [100, 100, 100])
    const r = probeJunctions([main(100), side], all)
    expect(r.T).toBe(1)
    expect(r.bad).toBe(0)
  })

  it('a T whose side road is 20 cm off the main surface at its mouth is a step', () => {
    // 20 cm lower at the mouth: the side road ends 4.6 m (half width 4.2 + 0.4) from the node, so its height there is the node's less the drop
    const side = line(2, 'residential', [[0, -100], [0, -30], [0, 0]], [4, 5, 2], [99.5, 99.8, 99.8])
    const r = probeJunctions([main(100), side], all)
    expect(r.bad).toBe(1)
    expect(r.worst[0].why).toContain('step')
    expect(r.worst[0].step).toBeGreaterThan(0.1)
  })

  it('an X whose ways agree at the node is clean and one 12 cm apart is a step', () => {
    const cross = (y: number) => line(2, 'secondary', [[0, -100], [0, 0], [0, 100]], [4, 2, 5], [y, y, y])
    expect(probeJunctions([main(100), cross(100)], all)).toMatchObject({ X: 1, bad: 0 })
    const r = probeJunctions([main(100), cross(100.12)], all)
    expect(r.bad).toBe(1)
    expect(r.worstStep).toBeCloseTo(0.12, 5)
  })

  it('a wider side road ending on a narrower main (a road ending on a footway across it) has no edge to meet: counted as wider, measured at the node', () => {
    const narrow = line(1, 'residential', [[-100, 0], [0, 0], [100, 0]], [1, 2, 3], [100, 100, 100])
    const side = line(2, 'primary', [[-100, -10], [-40, -4], [-6, -0.5], [0, 0]], [4, 6, 7, 2], [100, 100, 100, 100])
    const r = probeJunctions([narrow, side], all)
    expect(r.wider).toBe(1)
    expect(r.bad).toBe(0)
  })

  it('a fork leaving the main at a few degrees starts at the node: counted as a fork, measured, not a gap or an overlap', () => {
    const side = line(2, 'primary', [[0, 0], [60, 3], [120, 6]], [2, 6, 7], [100, 100, 100])
    const r = probeJunctions([main(100), side], all)
    expect(r.forks).toBe(1)
    expect(r.bad).toBe(0)
  })

  it('a short connector is measured like any other way: level is clean, 20 cm off is a bad short one', () => {
    const ok = line(2, 'residential', [[0, -15], [0, -8], [0, 0]], [4, 5, 2], [100, 100, 100])
    expect(probeJunctions([main(100), ok], all)).toMatchObject({ short: 1, bad: 0 })
    const off = line(2, 'residential', [[0, -15], [0, -8], [0, 0]], [4, 5, 2], [99.6, 99.8, 99.8])
    const r = probeJunctions([main(100), off], all)
    expect(r.bad).toBe(1)
    expect(r.badBy.short).toBe(1)
  })

  it('only the junctions inside the bounds are looked at', () => {
    const side = line(2, 'residential', [[0, -100], [0, -30], [0, 0]], [4, 5, 2], [99, 99, 99])
    expect(probeJunctions([main(100), side], () => false).junctions).toBe(0)
  })
})

describe('probeJunctions structures', () => {
  it('a straight (tunnel or bridge) way meeting a road at another height is not a junction mouth', () => {
    const main = line(1, 'primary', [[-100, 0], [0, 0], [100, 0]], [1, 2, 3], [100, 100, 100])
    const sub = line(2, 'path', [[0, -100], [0, -30], [0, 0]], [4, 5, 2], [90, 90, 90])
    sub.profile.straight = true
    expect(probeJunctions([main, sub], () => true).junctions).toBe(0)
  })

  it('a bridge deck ending on a road: flush at the node is clean, 15 cm off is an abutment step', () => {
    const road = line(1, 'primary', [[-100, 0], [0, 0], [100, 0]], [1, 2, 3], [100, 100, 100])
    const deck = (y: number) => {
      const d = line(2, 'primary', [[0, 0], [60, 0], [120, 0]], [2, 8, 9], [y, y, y])
      d.profile.straight = true
      return d
    }
    const ok = probeJunctions([road, deck(100)], () => true)
    expect(ok).toMatchObject({ abut: 1, abutBad: 0, bad: 0 })
    const off = probeJunctions([road, deck(100.15)], () => true)
    expect(off).toMatchObject({ abut: 1, abutBad: 1, bad: 1 })
  })

  it('a stair joining the middle of a deck is measured against the deck at the node', () => {
    const deck = line(1, 'primary', [[-100, 0], [0, 0], [100, 0]], [1, 2, 3], [100, 100, 100])
    deck.profile.straight = true
    const stair = (y: number) => line(2, 'path', [[0, -100], [0, -30], [0, 0]], [4, 5, 2], [y - 6, y - 3, y])
    expect(probeJunctions([deck, stair(100)], () => true)).toMatchObject({ deckJoins: 1, bad: 0 })
    const r = probeJunctions([deck, stair(99.7)], () => true)
    expect(r).toMatchObject({ deckJoins: 1, bad: 1 })
    expect(r.badBy.deck).toBe(1)
  })
})

describe('probeJunctions roundabouts', () => {
  const N = 16
  const R = 20
  const ringPts = Array.from({ length: N }, (_, i): [number, number] => [R * Math.cos((2 * Math.PI * i) / N), R * Math.sin((2 * Math.PI * i) / N)])
  /** A closed ring (one way, its first node repeated at the end) at height y with arms of 60 m leaving radially at ring nodes `at` */
  function ringWith(at: number[], armY: (k: number) => number, y = 100): JunctionLine[] {
    const pts = [...ringPts, ringPts[0]]
    const ids = [...Array.from({ length: N }, (_, i) => 100 + i), 100]
    const ring = line(1, 'secondary', pts, ids, pts.map(() => y))
    const arms = at.map((i, k) => {
      const [px, pz] = ringPts[i]
      const a = Math.atan2(pz, px)
      return line(10 + k, 'residential', [[px + 60 * Math.cos(a), pz + 60 * Math.sin(a)], [px + 30 * Math.cos(a), pz + 30 * Math.sin(a)], [px, pz]], [500 + k, 600 + k, 100 + i], [armY(k), armY(k), armY(k)])
    })
    return [ring, ...arms]
  }

  it('a ring with three arms that meet it level is clean', () => {
    const r = probeJunctions(ringWith([2, 7, 12], () => 100), all)
    expect(r.junctions).toBe(3)
    expect(r.bad).toBe(0)
  })

  it('an arm 30 cm off the ring surface is a step', () => {
    const r = probeJunctions(ringWith([2, 7, 12], (k) => (k === 1 ? 99.7 : 100)), all)
    expect(r.bad).toBe(1)
    expect(r.worst[0].why).toContain('step')
  })

  it('a mini-roundabout node (four arms ending at one node) is clean when level and a step when one arm is not', () => {
    const arm = (id: number, dx: number, dz: number, y: number) => line(id, 'residential', [[60 * dx, 60 * dz], [30 * dx, 30 * dz], [0, 0]], [id * 10, id * 10 + 1, 9], [y, y, y])
    const level = [arm(1, 1, 0, 100), arm(2, 0, 1, 100), arm(3, -1, 0, 100), arm(4, 0, -1, 100)]
    expect(probeJunctions(level, all).bad).toBe(0)
    const off = [arm(1, 1, 0, 100), arm(2, 0, 1, 100), arm(3, -1, 0, 100), arm(4, 0, -1, 100.4)]
    expect(probeJunctions(off, all).bad).toBeGreaterThan(0)
  })
})

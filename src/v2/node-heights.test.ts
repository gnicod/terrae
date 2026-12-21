import { describe, expect, it } from 'vitest'
import { NodeHeights, sagDeck } from './node-heights'
import { GRADE_CHANGE_PER_STEP, profileWay, type Profile } from './road-profile'

function way(len: number, y0: number, slope: number, cls: 'primary' | 'residential' | 'tertiary' = 'tertiary') {
  const n = Math.floor(len / 50) + 1
  const x = Float64Array.from({ length: n }, (_, i) => i * 50)
  return profileWay({ x, z: new Float64Array(n) }, (xx) => y0 + slope * xx, cls)
}

describe('NodeHeights', () => {
  it('weights the bigger road more', () => {
    const h = new NodeHeights()
    const v = h.solve(1, [
      { wayId: 1, cls: 'primary', yAtNode: 100 },
      { wayId: 2, cls: 'residential', yAtNode: 110 },
    ])
    expect(v).toBeGreaterThan(100)
    expect(v).toBeLessThan(105)
  })

  it('agrees across two cells in either build order, to the bit', () => {
    const a = { wayId: 7, cls: 'secondary' as const, yAtNode: 501.123456789 }
    const b = { wayId: 9, cls: 'residential' as const, yAtNode: 503.987654321 }
    const c = { wayId: 4, cls: 'tertiary' as const, yAtNode: 500.5 }
    // cell 1 lists the ways in one order, cell 2 in another; either cell may solve first
    const first = new NodeHeights()
    const x1 = first.solve(42, [a, b, c])
    const x2 = first.solve(42, [c, b, a])
    const second = new NodeHeights()
    const y1 = second.solve(42, [c, a, b])
    const y2 = second.solve(42, [b, a, c])
    expect(x1).toBe(x2)
    expect(y1).toBe(y2)
    expect(x1).toBe(y1)
    expect(first.size()).toBe(1)
  })

  it('first solve wins: a later ask with other heights gets the stored one', () => {
    const h = new NodeHeights()
    const v = h.solve(5, [{ wayId: 1, cls: 'tertiary', yAtNode: 10 }])
    const w = h.solve(5, [{ wayId: 1, cls: 'tertiary', yAtNode: 99 }, { wayId: 2, cls: 'primary', yAtNode: 0 }])
    expect(w).toBe(v)
    expect(h.get(5)).toBe(10)
    expect(h.get(6)).toBeUndefined()
  })

  it('eases both incident ways onto the same height, C0 and within the grade-change clamp', () => {
    const p1 = way(600, 200, 0.02, 'primary')
    const p2 = way(600, 204, 0.03, 'residential')
    const node = 4
    const h = new NodeHeights()
    const target = h.solve(900, [
      { wayId: 1, cls: 'primary', yAtNode: p1.y[p1.nodeAt[node]] },
      { wayId: 2, cls: 'residential', yAtNode: p2.y[p2.nodeAt[node]] },
    ])
    const e1 = h.ease(p1, node, target)
    const e2 = h.ease(p2, node, target)
    expect(e1.y[e1.nodeAt[node]]).toBeCloseTo(target, 4)
    expect(e2.y[e2.nodeAt[node]]).toBeCloseTo(target, 4)
    // the bigger road moved less
    expect(Math.abs(target - p1.y[p1.nodeAt[node]])).toBeLessThan(Math.abs(target - p2.y[p2.nodeAt[node]]))
    for (const e of [e1, e2] as Profile[]) {
      for (let i = 1; i < e.s.length; i++) expect(Math.abs(e.y[i] - e.y[i - 1])).toBeLessThan(2)
      for (let i = 2; i < e.s.length; i++) {
        const g0 = (e.y[i - 1] - e.y[i - 2]) / (e.s[i - 1] - e.s[i - 2])
        const g1 = (e.y[i] - e.y[i - 1]) / (e.s[i] - e.s[i - 1])
        expect((Math.abs(g1 - g0) / ((e.s[i] - e.s[i - 2]) / 2)) * 10).toBeLessThanOrEqual(GRADE_CHANGE_PER_STEP + 5e-3)
      }
    }
  })

  it('easeWay applies every stored node of a way', () => {
    const p = way(600, 100, 0.01)
    const h = new NodeHeights()
    h.solve(11, [{ wayId: 1, cls: 'tertiary', yAtNode: 104 }])
    h.solve(13, [{ wayId: 1, cls: 'tertiary', yAtNode: 99 }])
    const e = h.easeWay(p, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22])
    expect(e.y[e.nodeAt[1]]).toBeCloseTo(104, 4)
    expect(e.y[e.nodeAt[3]]).toBeCloseTo(99, 4)
    expect(h.easeWay(p, [90, 91])).toBe(p)
  })

  it('a minor way is level over its mouth where it meets a bigger road, the bigger road alone passes through', () => {
    const h = new NodeHeights()
    // a steep residential street ending at node 3 (its last node) on a primary
    const side = way(300, 100, 0.1, 'residential')
    const main = way(300, 100, 0, 'primary')
    const nodeSide = side.nodeAt.length - 1
    h.solve(3, [
      { wayId: 1, cls: 'primary', yAtNode: 100 },
      { wayId: 2, cls: 'residential', yAtNode: 130 },
    ])
    const ids = Array.from({ length: side.nodeAt.length }, (_, i) => (i === nodeSide ? 3 : 100 + i))
    const eased = h.easeWay(side, ids)
    const yn = eased.y[eased.nodeAt[nodeSide]]
    const sn = eased.s[eased.nodeAt[nodeSide]]
    for (let i = 0; i < eased.s.length; i++) if (sn - eased.s[i] <= 9) expect(Math.abs(eased.y[i] - yn)).toBeLessThan(1e-3)
    // far from the node the street keeps climbing
    expect(eased.y[0]).toBeLessThan(eased.y[eased.nodeAt[nodeSide - 1]])
    const mainIds = Array.from({ length: main.nodeAt.length }, (_, i) => (i === 3 ? 3 : 200 + i))
    const m2 = h.easeWay(main, mainIds)
    // the primary is not flattened: it keeps its own height away from the node
    expect(Math.abs(m2.y[m2.nodeAt[3]] - h.get(3)!)).toBeLessThan(1e-3)
  })
})

describe('NodeHeights short ways', () => {
  it('a 36 m street between two mains keeps a level mouth at each end', () => {
    const h = new NodeHeights()
    const x = Float64Array.from({ length: 3 }, (_, i) => i * 18)
    const side = profileWay({ x, z: new Float64Array(3) }, (xx) => 30 + xx * 0.1, 'residential')
    h.solve(1, [{ wayId: 1, cls: 'primary', yAtNode: 28 }, { wayId: 2, cls: 'residential', yAtNode: 30 }])
    h.solve(2, [{ wayId: 3, cls: 'primary', yAtNode: 36 }, { wayId: 2, cls: 'residential', yAtNode: 33.6 }])
    const e = h.easeWay(side, [1, 5, 2])
    const hA = h.get(1)!
    const hB = h.get(2)!
    for (let i = 0; i < e.s.length; i++) {
      if (e.s[i] <= 9) expect(e.y[i]).toBeCloseTo(hA, 3)
      if (36 - e.s[i] <= 9) expect(e.y[i]).toBeCloseTo(hB, 3)
    }
  })
})

describe('NodeHeights a heavier way ending on a lighter one', () => {
  it('a tertiary that ends on a residential through road is the side road: level mouth', () => {
    const h = new NodeHeights()
    const side = way(300, 100, 0.1, 'tertiary')
    const last = side.nodeAt.length - 1
    h.solve(3, [
      { wayId: 1, cls: 'residential', yAtNode: 100, end: false },
      { wayId: 2, cls: 'tertiary', yAtNode: 130, end: true },
    ])
    const ids = Array.from({ length: side.nodeAt.length }, (_, i) => (i === last ? 3 : 100 + i))
    const e = h.easeWay(side, ids)
    const yn = e.y[e.nodeAt[last]]
    const sn = e.s[e.nodeAt[last]]
    for (let i = 0; i < e.s.length; i++) if (sn - e.s[i] <= 9) expect(Math.abs(e.y[i] - yn)).toBeLessThan(1e-3)
  })
})

describe('NodeHeights roundabouts', () => {
  it('every node of a ring made of two ways takes one level and both ways are flat at it; the arm meets it there', () => {
    const h = new NodeHeights()
    h.joinRing([10, 11, 12, 13])
    h.joinRing([13, 14, 15, 10])
    // the ways' own heights differ (a ring on a slope), the arm arrives from higher ground
    const lv = h.solve(10, [
      { wayId: 1, cls: 'secondary', yAtNode: 100.2, end: true, rb: true },
      { wayId: 2, cls: 'secondary', yAtNode: 100.6, end: true, rb: true },
      { wayId: 3, cls: 'residential', yAtNode: 104, end: true },
    ])
    expect(lv).toBeCloseTo(100.4, 5)
    // another ring node solves later from the other pair of ways: still the same level
    expect(h.solve(13, [{ wayId: 1, cls: 'secondary', yAtNode: 99.5, end: true, rb: true }, { wayId: 2, cls: 'secondary', yAtNode: 99.9, end: true, rb: true }])).toBe(lv)
    const w1 = way(100, 100.2, 0.001, 'tertiary')
    const flat = h.easeWay(w1, [10, 11, 12, 13], true)
    for (const y of flat.y) expect(y).toBeCloseTo(lv, 4)
  })

  it('two rings with smoothed vertices (OSM id 0) stay two rings with their own levels', () => {
    const h = new NodeHeights()
    h.joinRing([11, 0, 12, 0, 11])
    h.joinRing([21, 0, 22, 0, 21])
    expect(h.solve(11, [{ wayId: 1, cls: 'tertiary', yAtNode: 10, rb: true }])).toBe(10)
    expect(h.solve(21, [{ wayId: 2, cls: 'tertiary', yAtNode: 50, rb: true }])).toBe(50)
    expect(h.solve(12, [{ wayId: 1, cls: 'tertiary', yAtNode: 11, rb: true }])).toBe(10)
  })

  it('a knot touching a ring takes the ring level, even when another member was solved first', () => {
    const h = new NodeHeights()
    h.joinRing([1, 2, 3, 1])
    h.solve(1, [{ wayId: 1, cls: 'secondary', yAtNode: 60, rb: true }])
    h.solve(9, [{ wayId: 5, cls: 'secondary', yAtNode: 62 }])
    const level = h.solveKnot([
      { nodeId: 2, incident: [{ wayId: 1, cls: 'secondary', yAtNode: 60.5, rb: true }, { wayId: 6, cls: 'path', yAtNode: 61 }] },
      { nodeId: 9, incident: [{ wayId: 5, cls: 'secondary', yAtNode: 62 }, { wayId: 6, cls: 'path', yAtNode: 61 }] },
      { nodeId: 7, incident: [{ wayId: 6, cls: 'path', yAtNode: 61 }, { wayId: 8, cls: 'path', yAtNode: 61 }] },
    ])
    expect(level).toBe(60)
    expect(h.get(2)).toBe(60)
    expect(h.get(7)).toBe(60)
    // First solve still wins for the member solved before
    expect(h.get(9)).toBe(62)
  })

  it('a deck met mid-span by a heavier road rests on it there; a path onto a road deck does not bend it', () => {
    const n = 21
    const x = Float64Array.from({ length: n }, (_, i) => i * 10)
    const deck = (cls: 'path' | 'tertiary') => ({ ...profileWay({ x, z: new Float64Array(n) }, () => 70, cls), straight: true })
    const ids = Array.from({ length: n }, (_, i) => (i === 0 ? 1 : i === 10 ? 2 : i === n - 1 ? 3 : 0))
    const h = new NodeHeights()
    h.solve(1, [{ wayId: 1, cls: 'path', yAtNode: 70 }])
    h.solve(3, [{ wayId: 1, cls: 'path', yAtNode: 70 }])
    h.solve(2, [{ wayId: 1, cls: 'path', yAtNode: 73, end: false }, { wayId: 2, cls: 'tertiary', yAtNode: 74, end: true }])
    const e = h.easeWay(deck('path'), ids)
    expect(e.y[e.nodeAt[10]]).toBeCloseTo(h.get(2)!, 4)
    // A road deck with a path (lighter) at the same node: straight end to end
    const g = new NodeHeights()
    g.solve(1, [{ wayId: 1, cls: 'tertiary', yAtNode: 70 }])
    g.solve(3, [{ wayId: 1, cls: 'tertiary', yAtNode: 70 }])
    g.solve(2, [{ wayId: 1, cls: 'tertiary', yAtNode: 70, end: false }, { wayId: 2, cls: 'path', yAtNode: 66, end: true }])
    const f = g.easeWay(deck('tertiary'), ids)
    expect(f.y[f.nodeAt[10]]).toBeCloseTo(70, 4)
  })
})

describe('NodeHeights one road continued (J13d)', () => {
  // A D road climbing 8 % split into two OSM ways at node 7 (a hairpin, a bridge end): x 0..300 and 300..600
  const climb = (x0: number, cls: 'secondary' | 'residential' = 'secondary') => {
    const x = Float64Array.from({ length: 7 }, (_, i) => x0 + i * 50)
    return profileWay({ x, z: new Float64Array(7) }, (xx) => 100 + 0.08 * xx, cls)
  }
  const gradeNear = (e: Profile, sNode: number, d: number) => {
    let lo = 0
    let hi = e.s.length - 1
    for (let i = 0; i < e.s.length; i++) {
      if (e.s[i] <= sNode - d) lo = i
      if (e.s[i] >= sNode + d && hi === e.s.length - 1) hi = i
    }
    return (e.y[hi] - e.y[lo]) / (e.s[hi] - e.s[lo])
  }

  it('two ways of the heaviest class that end at a node nothing passes through get no level mouth: the climb goes on', () => {
    const a = climb(0)
    const b = climb(300)
    const h = new NodeHeights()
    h.solve(7, [
      { wayId: 1, cls: 'secondary', yAtNode: a.y[a.nodeAt[6]], end: true },
      { wayId: 2, cls: 'secondary', yAtNode: b.y[b.nodeAt[0]], end: true },
    ])
    const ea = h.easeWay(a, [1, 2, 3, 4, 5, 6, 7])
    const eb = h.easeWay(b, [7, 8, 9, 10, 11, 12, 13])
    expect(ea.y[ea.nodeAt[6]]).toBeCloseTo(h.get(7)!, 4)
    expect(eb.y[eb.nodeAt[0]]).toBeCloseTo(h.get(7)!, 4)
    // the last 28 m of a and the first 28 m of b keep the climb (before: both level over the mouth)
    expect(gradeNear(ea, 300, 28)).toBeGreaterThan(0.07)
    expect(gradeNear(eb, 0, 28)).toBeGreaterThan(0.07)
  })

  it('a way across the join keeps the mouths (a T for both)', () => {
    const a = climb(0)
    const h = new NodeHeights()
    h.solve(7, [
      { wayId: 1, cls: 'secondary', yAtNode: a.y[a.nodeAt[6]], end: true },
      { wayId: 2, cls: 'secondary', yAtNode: a.y[a.nodeAt[6]], end: true },
      { wayId: 3, cls: 'residential', yAtNode: a.y[a.nodeAt[6]], end: false },
    ])
    const ea = h.easeWay(a, [1, 2, 3, 4, 5, 6, 7])
    // level over the mouth (the first sample of the window sits in the blend: under 1 % on a climb of 8 %)
    expect(Math.abs(gradeNear(ea, 300 - 14, 10))).toBeLessThan(0.01)
  })

  it('at a T of two tied ways the one that passes through has no mouth, the one that ends on it has', () => {
    const main = climb(0)
    const side = climb(300)
    const h = new NodeHeights()
    h.solve(4, [
      { wayId: 1, cls: 'secondary', yAtNode: main.y[main.nodeAt[3]], end: false },
      { wayId: 2, cls: 'secondary', yAtNode: side.y[side.nodeAt[0]], end: true },
    ])
    const em = h.easeWay(main, [1, 2, 3, 4, 5, 6, 7])
    const es = h.easeWay(side, [4, 8, 9, 10, 11, 12, 13])
    expect(gradeNear(em, 150, 20)).toBeGreaterThan(0.07)
    expect(Math.abs(gradeNear(es, 10, 8))).toBeLessThan(1e-3)
  })
})

describe('sagDeck (J13d, Tibidabo ravine)', () => {
  // way 165660795: 32 m, node 537861932 solved 470.95; node 2589504150 sits on the valley floor 466.21;
  // way 307085472 climbs to 470.71 fifty metres on
  it('a node at the bottom of a V-shaped DEM gully takes the chord of its shoulders', () => {
    const deck = sagDeck(466.21, { d: 32, y: 470.95 }, { d: 50, y: 470.71 })
    expect(deck).not.toBeNull()
    expect(deck!).toBeGreaterThan(470.7)
    expect(deck!).toBeLessThan(470.96)
  })
  it('leaves a node on a plain slope alone', () => {
    expect(sagDeck(100, { d: 40, y: 98 }, { d: 40, y: 102 })).toBeNull()
  })
  it('leaves a shallow dip (under 2 m) alone', () => {
    expect(sagDeck(468.5, { d: 32, y: 470.2 }, { d: 50, y: 470.3 })).toBeNull()
  })
  it('needs both shoulders above the node', () => {
    expect(sagDeck(466, { d: 30, y: 470 }, { d: 30, y: 466.5 })).toBeNull()
  })
})

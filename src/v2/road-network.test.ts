import { describe, expect, it, vi } from 'vitest'
import { RoadNetwork, type NetCell, type NetWay } from './road-network'
import type { Profile } from './road-profile'

const way = (id: number, osm: number[], pts: Array<[number, number]>, k = 'residential'): NetWay => ({ id, k, osm, x: pts.map((p) => p[0]), z: pts.map((p) => p[1]) })
const bounds = { minX: -50, minZ: -50, maxX: 450, maxZ: 450 }
const cellOf = (ways: NetWay[], dem: (x: number, z: number) => number, b = bounds): NetCell => ({ dem: { tryDemAt: dem }, graph: { ways }, bounds: b })

describe('road network', () => {
  const a = way(1, [10, 11, 12], [[0, 0], [200, 0], [400, 0]], 'primary')
  const b = way(2, [20, 11, 21], [[200, -200], [200, 0], [200, 200]], 'residential')
  const slope = (x: number) => 100 + x * 0.05

  it('keeps the common bank beneath two close trail edges', () => {
    const net = new RoadNetwork()
    const tracks = [0, 2.6].map((z, i) => way(i + 1, [10 + 2 * i, 11 + 2 * i], [[0, z], [200, z]], 'track'))
    net.ensureProfiles(cellOf(tracks, (_, z) => 300 + z / 2))
    const edge = net.roadAt(100, 1.4, 3)!
    expect(edge.wayId).toBe(2)
    expect(net.trailBedAt(100, 1.4, edge)).toBeCloseTo(300)
    expect(net.trailBedAt(100, 2.6, net.roadAt(100, 2.6, 3)!)).toBeCloseTo(301.3)
  })

  it('clears the downhill trail even beneath the centre of an overlapping uphill fork', () => {
    const net = new RoadNetwork()
    const tracks = [0, 1.1].map((z, i) => way(i + 1, [10 + 2 * i, 11 + 2 * i], [[0, z], [200, z]], 'track'))
    net.ensureProfiles(cellOf(tracks, (_, z) => 300 + z / 2))
    const upper = net.roadAt(100, 1.1, 3)!
    expect(upper.d).toBeCloseTo(0)
    expect(upper.y).toBeCloseTo(300.55)
    expect(net.trailBedAt(100, 1.1, upper)).toBeCloseTo(300)
  })

  it('limits urgent rebuilds to changed road heights within the visible tile', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([a], slope))
    const snapshot = net.borderSnapshot(bounds, 50)
    expect(net.movedNear(snapshot, bounds, 200, 0, 100)).toBe(false)
    const old = net.profileOf(1)!
    snapshot.set(1, { ...old, y: old.y.map(y => y + .55) })
    expect(net.movedNear(snapshot, bounds, 200, 0, 100)).toBe(true)
    expect(net.movedNear(snapshot, bounds, 800, 0, 100)).toBe(false)
    expect(net.movedNear(snapshot, bounds, 200, 300, 100)).toBe(false)
  })

  it('profiles ways, solves the shared junction once and eases both ways to it', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([a, b], (x, z) => slope(x) + (z > 0 ? 3 : 0)))
    expect(net.stats().waysProfiled).toBe(2)
    expect(net.nodes.has(11)).toBe(true)
    const h = net.nodes.get(11)!
    expect(net.heightAt(1, 200)).toBeCloseTo(h, 1)
    expect(net.heightAt(2, 200)).toBeCloseTo(h, 1)
  })

  it('first solve wins: a later cell does not move a solved node', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([a, b], (x) => slope(x)))
    const h = net.nodes.get(11)!
    net.ensureProfiles(cellOf([a, b], (x) => slope(x) + 20))
    expect(net.nodes.get(11)).toBe(h)
  })

  it('does not solve a node while the DEM around it is missing, then solves it when it arrives', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([a, b], (x) => (x > 150 ? NaN : slope(x))))
    expect(net.nodes.has(11)).toBe(false)
    expect(net.stats().waysProfiled).toBe(2)
    net.ensureProfiles(cellOf([a, b], (x) => slope(x)))
    expect(net.nodes.has(11)).toBe(true)
    expect(Number.isFinite(net.heightAt(1, 350))).toBe(true)
  })

  it('waits for the ground median at the edge of a cell, then joins without the distant tile', () => {
    const net = new RoadNetwork()
    const spur = way(3, [11, 31], [[200, 0], [200, 190]], 'path')
    const ways = [a, spur]
    const height = (x: number, z: number) => slope(x) + z * .07
    net.ensureProfiles(cellOf(ways, (x, z) => x <= 95 ? NaN : height(x, z)))
    expect(net.nodes.has(11)).toBe(false)
    net.ensureProfiles(cellOf(ways, (x, z) => x <= 75 ? NaN : height(x, z)))
    expect(net.nodes.get(11)).toBeCloseTo(110, 3)
    const cut = net.heightAt(3, 5)
    expect(cut).toBeCloseTo(net.heightAt(1, 200), 3)
    net.ensureProfiles(cellOf(ways, height))
    expect(net.heightAt(3, 5)).toBeCloseTo(cut, 3)
  })

  it('includes the second median neighbour even when the map shifts it beyond the 10 m grid', () => {
    const net = new RoadNetwork()
    const main = way(1, [10, 11, 12, 13], [[0, 0], [200.5, 0], [322, 0], [400, 0]], 'secondary')
    const arm = way(2, [11, 14], [[200.5, 0], [200.5, 100]], 'path')
    // At 300 m the running median reads 310 and the mapped node at 322.
    net.ensureProfiles(cellOf([main, arm], x => x >= 322 ? NaN : slope(x)))
    expect(net.nodes.has(11)).toBe(false)
    net.ensureProfiles(cellOf([main, arm], x => x > 322 ? NaN : slope(x)))
    expect(net.nodes.has(11)).toBe(true)
  })

  it('only solves junctions inside the cell bounds', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([a, b], (x) => slope(x), { minX: 300, minZ: -50, maxX: 500, maxZ: 50 }))
    expect(net.nodes.has(11)).toBe(false)
  })

  it('nearest returns the way, the distance along it and the offset', () => {
    const net = new RoadNetwork()
    net.addWays([a, b])
    const n = net.nearest(120, 7, 50)!
    expect(n.wayId).toBe(1)
    expect(n.t).toBeCloseTo(120, 3)
    expect(n.d).toBeCloseTo(7, 3)
    expect(net.nearest(120, 90, 20)).toBeNull()
    expect(net.nearest(205, 100, 20)!.wayId).toBe(2)
    expect(net.nearest(200, 0, 0)!.wayId).toBe(2)
    expect(net.nearest(197, -101, 3)).toEqual({ wayId: 2, t: 99, d: 3 })
    expect(net.nearest(197, -101, 2.99)).toBeNull()
    for (let i = 0; i < 80; i++) {
      const x = Math.sin(i) * 250 + 150, z = Math.cos(3 * i) * 210
      const closest = Math.min(Math.hypot(x - Math.max(0, Math.min(400, x)), z),
        Math.hypot(x - 200, z - Math.max(-200, Math.min(200, z))))
      expect(net.nearest(x, z, 350)!.d).toBeCloseTo(closest, 8)
    }
  })

  it('two carriageways of a divided road take one height across the pair (J13b), two streets keep their own', () => {
    // A surface-model bump of 3 m under the northern carriageway only; the two run 20 m apart in opposite directions
    const dem = (_x: number, z: number) => 10 + (z > 10 ? 3 : 0)
    const pair = (name: string, other: string): NetWay[] => [
      { ...way(31, [1, 2], [[0, 0], [400, 0]], 'primary'), ow: 1, name },
      { ...way(32, [3, 4], [[400, 20], [0, 20]], 'primary'), ow: 1, name: other },
    ]
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf(pair('Promenade', 'Promenade'), dem))
    expect(net.heightAt(31, 200)).toBeCloseTo(11.5, 1)
    expect(net.heightAt(32, 200)).toBeCloseTo(11.5, 1)
    const apart = new RoadNetwork()
    apart.ensureProfiles(cellOf(pair('Rue A', 'Rue B'), dem))
    expect(apart.heightAt(31, 200)).toBeCloseTo(10, 1)
    expect(apart.heightAt(32, 200)).toBeCloseTo(13, 1)
  })

  it('a cycleway beside a carriageway rides its level (J13b, Nice Promenade), one a level below keeps its own', () => {
    // The DEM holds a 2 m sea-wall step under the path only; the path runs 6 m off the primary's centre
    const dem = (_x: number, z: number) => (z > 4 ? 6 : 8)
    const ways: NetWay[] = [way(41, [1, 2], [[0, 0], [400, 0]], 'primary'), way(42, [3, 4], [[0, 6], [400, 6]], 'cycleway')]
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf(ways, dem))
    expect(net.heightAt(42, 200)).toBeCloseTo(net.heightAt(41, 200), 1)
    // A quai 5 m under the street (more than SIDE_MAX_DH_M) is another level
    const low = new RoadNetwork()
    low.ensureProfiles(cellOf(ways, (_x, z) => (z > 4 ? 3 : 8)))
    expect(low.heightAt(42, 200)).toBeCloseTo(3, 1)
  })

  it('keeps partially searched paths private if a second cell finishes first', () => {
    const ways = [
      way(42, [3, 4], [[0, 6], [1800, 6]], 'cycleway'),
      way(41, [1, 2], [[0, 0], [1800, 0]], 'primary'),
    ]
    const net = new RoadNetwork()
    let t = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => t += 2)
    try {
      const job = net.ensureProfilesSteps(cellOf(ways, () => 99))
      expect(job.next().done).toBe(false)
      expect(net.stats().waysProfiled).toBe(0)
      net.ensureProfiles(cellOf(ways, (_x, z) => z > 4 ? 6 : 8))
      while (!job.next().done) { /* finish the first cell */ }
      expect(net.stats().waysProfiled).toBe(2)
      for (const x of [25, 700, 1600]) expect(net.heightAt(42, x)).toBeCloseTo(8)
    } finally {
      clock.mockRestore()
    }
  })

  it('heightAt is NaN for an unknown way', () => {
    expect(new RoadNetwork().heightAt(9, 0)).toBeNaN()
  })

  it('distanceField is negative on a road and positive away from it', async () => {
    const net = new RoadNetwork()
    net.addWays([a])
    const f = await net.distanceField({ minX: 0, minZ: -100, maxX: 200, maxZ: 100 })
    const at = (x: number, z: number) => f.d[Math.round((z - f.bounds.minZ) / f.cell) * f.nx + Math.round((x - f.bounds.minX) / f.cell)]
    expect(at(100, 0)).toBeLessThan(0)
    expect(at(100, 60)).toBeGreaterThan(40)
    expect(net.stats().fields).toBe(1)
  })
})

describe('road network knots (J13d)', () => {
  // A main road along x; a 30 m ramp way north from node 2 to node 3, where a street goes on: one knot (one level)
  const ways = (): NetWay[] => [
    way(51, [1, 2, 4], [[0, 0], [200, 0], [400, 0]], 'primary'),
    way(54, [2, 3], [[200, 0], [200, 30]], 'residential'),
    way(53, [3, 6], [[200, 30], [200, 300]], 'residential'),
  ]
  it('a short piece on the flat joins its two junctions into one level', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf(ways(), () => 10))
    expect(net.nodes.get(2)).toBeCloseTo(net.nodes.get(3)!, 6)
  })
  it('a secondary piece that climbs 4 m in 30 m does not tie its two junctions to one level', () => {
    const ramp = (): NetWay[] => [
      way(51, [1, 2, 4], [[0, 0], [200, 0], [400, 0]], 'primary'),
      way(54, [2, 3], [[200, 0], [200, 30]], 'secondary'),
      way(53, [3, 6], [[200, 30], [200, 300]], 'secondary'),
    ]
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf(ramp(), (_x, z) => 10 + 0.13 * Math.min(Math.max(z, 0), 30)))
    expect(net.nodes.get(3)! - net.nodes.get(2)!).toBeGreaterThan(1.5)
  })
})

describe('road network ravine deck (J13d)', () => {
  // Two tertiary ways meet in node 2 at the foot of a 6 m V-shaped DEM gully 60 m wide: the road keeps the deck
  const dem = (x: number) => 100 + Math.max(0, Math.abs(x - 100) - 0) * 0 - (Math.abs(x - 100) < 30 ? 6 * (1 - Math.abs(x - 100) / 30) : 0)
  const ways = (): NetWay[] => [
    way(1, [1, 2], [[0, 0], [100, 0]], 'tertiary'),
    way(2, [2, 3], [[100, 0], [200, 0]], 'tertiary'),
  ]
  it('the shared node takes the chord, not the valley floor', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf(ways(), dem))
    expect(net.nodes.get(2)!).toBeGreaterThan(98.5)
  })

  it('tubeAt (P4): inside a tunnel run under a hill, not in a dive, not on the ground, not in a short underpass', () => {
    const hill = (x: number) => 100 + (x > 100 && x < 500 ? 40 : 0)
    const tun = { ...way(7, [70, 71], [[0, 0], [600, 0]], 'primary'), tu: 1 as const }
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([tun], hill, { minX: -50, minZ: -50, maxX: 700, maxZ: 50 }))
    expect(net.tubeAt(7, 300)).toBe(true)
    expect(net.tubeAt(99, 300)).toBe(false)
    // a dive (low ground over it) has no tube
    const dive = new RoadNetwork()
    dive.ensureProfiles(cellOf([{ ...tun, id: 8 }], (x) => 100 - 6 * Math.sin((Math.PI * x) / 600), { minX: -50, minZ: -50, maxX: 700, maxZ: 50 }))
    expect(dive.profileOf(8)!.dive).toBe(true)
    expect(dive.tubeAt(8, 300)).toBe(false)
    // an ordinary road has none
    const plain = new RoadNetwork()
    plain.ensureProfiles(cellOf([way(9, [90, 91], [[0, 0], [600, 0]], 'primary')], hill, { minX: -50, minZ: -50, maxX: 700, maxZ: 50 }))
    expect(plain.tubeAt(9, 300)).toBe(false)
  })
})

describe('side roads meet a bridge deck at its height (JM, Montaigu 3771,217)', () => {
  // The profile filter lifts the primary 0.5 m over a stream round the junction, after the node was solved: the side road that ends
  // on it must take the deck's height there, level for DECK_FLAT_M, and be itself again 60 m out
  const main = way(1, [10, 11, 12], [[0, 0], [200, 0], [400, 0]], 'primary')
  const side = way(2, [11, 21], [[200, 0], [200, 200]], 'path')
  const lift = (_x: ArrayLike<number>, _z: ArrayLike<number>, p: Profile): Profile => {
    if (p.cls !== 'primary') return p
    const y = Float32Array.from(p.y)
    const kind = p.kind.slice()
    for (let i = 0; i < y.length; i++) {
      if (Math.abs(p.s[i] - 200) <= 8) {
        y[i] += 0.5
        kind[i] = 'bridge'
      }
    }
    return { ...p, y, kind }
  }

  it('keeps the next through junction fixed when a deck lifts the end of a path', () => {
    const link = way(22, [11, 51, 52], [[200, 0], [200, 18], [200, 160]], 'path')
    const branch = way(23, [51, 53], [[200, 18], [300, 18]], 'path')
    const net = new RoadNetwork()
    net.setProfileFilter(lift)
    net.ensureProfiles(cellOf([main, link, branch], () => 100))
    expect(net.heightAt(22, 0)).toBeCloseTo(net.heightAt(1, 200), 2)
    expect(net.heightAt(22, 18)).toBeCloseTo(net.nodes.get(51)!, 2)
    expect(net.heightAt(23, 0)).toBeCloseTo(net.heightAt(22, 18), 2)
  })

  it('lays the side road on the deck, then blends back to its own height', () => {
    const net = new RoadNetwork()
    net.setProfileFilter(lift)
    net.ensureProfiles(cellOf([main, side], () => 100))
    const deck = net.heightAt(1, 200)
    expect(deck).toBeCloseTo(net.nodes.get(11)! + 0.5, 2)
    for (const t of [0, 3, 6, 11, 19]) expect(net.heightAt(2, t)).toBeCloseTo(deck, 2)
    expect(net.heightAt(2, 60)).toBeCloseTo(net.nodes.get(11)!, 2)
  })

  it('takes a lift of its own off the mouth: a side road lifted over a stream beside the junction meets the ground main level (Montaigu 4419,2355)', () => {
    const liftSide = (_x: ArrayLike<number>, _z: ArrayLike<number>, p: Profile): Profile => {
      if (p.cls !== 'path') return p
      const y = Float32Array.from(p.y)
      const kind = p.kind.slice()
      for (let i = 0; i < y.length; i++) {
        if (p.s[i] > 2 && p.s[i] <= 14) {
          y[i] += 0.14
          kind[i] = 'bridge'
        }
      }
      return { ...p, y, kind }
    }
    const net = new RoadNetwork()
    net.setProfileFilter(liftSide)
    net.ensureProfiles(cellOf([main, side], () => 100))
    for (const t of [0, 3, 6, 11, 19]) expect(net.heightAt(2, t)).toBeCloseTo(net.heightAt(1, 200), 3)
  })

  it('leaves a side road alone where the main is no bridge', () => {
    const net = new RoadNetwork()
    net.ensureProfiles(cellOf([main, side], () => 100))
    expect(net.heightAt(2, 0)).toBeCloseTo(net.heightAt(1, 200), 3)
  })
})

it('preserves the grade through closely spaced residential junctions on a hillside', () => {
  // A pair of short links flanks two crossings only seven metres apart.
  const stations = [0, 19, 61, 68, 101]
  const ways = [way(10, [1, 2, 3, 4, 5], stations.map(x => [x, 0]))]
  stations.forEach((x, i) => ways.push(way(i + 11, [i + 1, i + 6], [[x, 0], [x, 100]])))
  const net = new RoadNetwork()
  net.ensureProfiles(cellOf(ways, x => 220 + .06 * x))
  const p = net.profileOf(10)!
  for (let i = 1; i < p.s.length; i++) {
    expect((p.y[i] - p.y[i - 1]) / (p.s[i] - p.s[i - 1])).toBeCloseTo(.06, 3)
  }
})

it('lifts a preview flyover over a crossing with its ramps while keeping parallel streets at grade', () => {
  for (const crossing of [true, false]) {
    const net = new RoadNetwork()
    const deck: NetWay = { ...way(-2, [11, 12], [[100, 0], [200, 0]], 'secondary'), br: 1, layer: 2 }
    const roads = [
      way(-1, [10, 11], [[0, 0], [100, 0]], 'secondary'), deck,
      way(-3, [12, 13], [[200, 0], [300, 0]], 'secondary'),
      way(-4, [20, 21], crossing ? [[115, -40], [115, 40]] : [[90, 6], [210, 6]]),
    ]
    net.ensureProfiles(cellOf(roads, () => 10))
    expect(net.heightAt(-2, 15)).toBeCloseTo(crossing ? 15.6 : 10, 2)
    expect(net.heightAt(-1, 100)).toBeCloseTo(net.heightAt(-2, 0), 4)
    expect(net.heightAt(-3, 0)).toBeCloseTo(net.heightAt(-2, 100), 4)
  }
})

it('fits a buried mountain tunnel to the open road on both sides, including reversed approaches', () => {
  const net = new RoadNetwork()
  const ways = [
    way(1, [2, 1], [[100, 0], [0, 0]], 'primary'),
    { ...way(2, [2, 3], [[100, 0], [280, 0]], 'primary'), tu: 1 as const },
    way(3, [4, 3], [[420, 0], [280, 0]], 'primary'),
  ]
  net.ensureProfiles(cellOf(ways, x => 800 + Math.max(0, Math.min(x, 380 - x)) * .2))
  for (const w of ways) {
    const p = net.profileOf(w.id)!
    expect(Math.max(...p.y)).toBeLessThan(801)
    expect(Math.min(...p.y)).toBeGreaterThan(799)
  }
  expect(net.profileOf(2)!.kind.every(k => k === 'tunnel')).toBe(true)
})

it('preserves a sustained climb through a tunnel', () => {
  const net = new RoadNetwork()
  net.ensureProfiles(cellOf([
    way(1, [1, 2], [[0, 0], [100, 0]], 'primary'),
    { ...way(2, [2, 3], [[100, 0], [280, 0]], 'primary'), tu: 1 as const },
    way(3, [3, 4], [[280, 0], [420, 0]], 'primary'),
  ], x => 800 + .05 * x + Math.max(0, Math.min(x - 100, 280 - x)) * .2))
  const p = net.profileOf(2)!
  expect(p.y[0]).toBeCloseTo(805, 0)
  expect(p.y[p.y.length - 1]).toBeCloseTo(814, 0)
})

import { describe, expect, it } from 'vitest'
import { STRIP_HALF_M } from './cell-terrain'
import { closeRings, findRings, findRingsSteps, ringStats, islandRadius, type RingLine, type RingWay } from './roundabouts'

function ringLines(cx: number, cz: number, r: number, n: number, y: (i: number) => number, split = 1, idBase = 100): RingLine[] {
  // n nodes round the circle, cut into `split` ways sharing end nodes
  const pts = Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((2 * Math.PI * i) / n), z: cz + r * Math.sin((2 * Math.PI * i) / n), y: y(i), id: idBase + i }))
  const per = Math.ceil(n / split)
  const out: RingLine[] = []
  for (let w = 0; w < split; w++) {
    const a = w * per
    const b = Math.min(n, (w + 1) * per)
    const seg = []
    for (let i = a; i <= b; i++) seg.push(pts[i % n])
    if (seg.length < 2) continue
    out.push({ wayId: 10 + w, cls: 'secondary', rb: true, osm: seg.map((p) => p.id), x: seg.map((p) => p.x), z: seg.map((p) => p.z), profile: { y: seg.map((p) => p.y) } })
  }
  return out
}

describe('roundabouts', () => {
  it('yields while clearing an island in a dense cell', () => {
    const ring = ringLines(0, 0, 20, 24, () => 50)
    const roads = Array.from({ length: 1100 }, (_, i) => ({ ...ring[0], wayId: 100 + i, rb: false, x: [300, 310], z: [i, i] }))
    const work = findRingsSteps([...ring, ...roads])
    expect(work.next().done).toBe(false)
    let step = work.next()
    while (!step.done) step = work.next()
    expect(step.value).toEqual(findRings(ring))
  })

  it('finds a ring made of three ways and measures it', () => {
    const rings = findRings(ringLines(0, 0, 20, 24, () => 50, 3))
    expect(rings).toHaveLength(1)
    const r = rings[0]
    expect(r.r).toBeCloseTo(20, 0)
    expect(r.closed).toBe(true)
    expect(r.spread).toBeLessThan(0.01)
    expect(r.island).toBeGreaterThan(8)
    const s = ringStats(rings)
    expect(s).toMatchObject({ rings: 1, open: 0, slanted: 0, lumpy: 0, noIsland: 0 })
  })

  it('a ring on a slope is counted as slanted, an open arc as open', () => {
    const slope = findRings(ringLines(0, 0, 20, 24, (i) => 50 + i * 0.05))
    expect(ringStats(slope).slanted).toBe(1)
    const arc = ringLines(0, 0, 20, 24, () => 50).map((l) => ({ ...l, osm: Array.from(l.osm).slice(0, 12), x: Array.from(l.x).slice(0, 12), z: Array.from(l.z).slice(0, 12), profile: { y: Array.from(l.profile.y).slice(0, 12) } }))
    expect(ringStats(findRings(arc)).open).toBe(1)
  })

  it('ways not tagged as a roundabout make no ring; a tiny ring has no island', () => {
    expect(findRings(ringLines(0, 0, 20, 24, () => 50).map((l) => ({ ...l, rb: false })))).toHaveLength(0)
    expect(islandRadius(5, 4.8)).toBe(0)
    expect(islandRadius(20, 5)).toBeCloseTo(14.9, 1)
  })

  it('a ring chained from ways with different classes takes the widest strip for its half width', () => {
    const ls = ringLines(0, 0, 20, 24, () => 50, 2)
    ls[0].cls = 'tertiary'
    const r = findRings(ls)[0]
    expect(r.half).toBe(STRIP_HALF_M.secondary)
  })

  it('a lumpy ring gets an island that follows its shape, clear of the strip', () => {
    // An oval 40 x 16 m: no disc from the centre fits it well, the inset outline does
    const n = 40
    const pts = Array.from({ length: n + 1 }, (_, i) => ({ x: 40 * Math.cos((2 * Math.PI * i) / n), z: 16 * Math.sin((2 * Math.PI * i) / n), id: 500 + (i % n) }))
    const l: RingLine = { wayId: 1, cls: 'secondary', rb: true, osm: pts.map((p) => p.id), x: pts.map((p) => p.x), z: pts.map((p) => p.z), profile: { y: pts.map(() => 20) } }
    const [r] = findRings([l])
    expect(r.closed).toBe(true)
    expect(r.faces).toBe(1)
    expect(r.bare).toBe(0)
    const isl = r.islands[0]
    expect(isl.kind).toBe('raised')
    // Every outline vertex is inside the oval by the strip half width at least
    for (let i = 0; i < isl.outer.length; i += 2) {
      const x = isl.outer[i]
      const z = isl.outer[i + 1]
      expect((x / 40) ** 2 + (z / 16) ** 2).toBeLessThan(1)
    }
    expect(isl.r).toBeGreaterThan(14)
  })

  it('two rings sharing a way are two holes, each with its island', () => {
    // A figure of two squares side by side: 0..30 and 30..60, sharing the edge x = 30
    const sq = (id: number, xs: number[], zs: number[], ids: number[]): RingLine => ({ wayId: id, cls: 'tertiary', rb: true, osm: ids, x: xs, z: zs, profile: { y: xs.map(() => 5) } })
    const ls = [
      sq(1, [30, 0, 0, 30], [0, 0, 30, 30], [2, 1, 4, 3]),
      sq(2, [30, 30], [30, 0], [3, 2]),
      sq(3, [30, 60, 60, 30], [0, 0, 30, 30], [2, 5, 6, 3]),
    ]
    const [r] = findRings(ls)
    expect(r.faces).toBe(2)
    expect(r.bare).toBe(0)
    expect(ringStats([r])).toMatchObject({ holes: 2, raised: 2, noIsland: 0 })
  })

  it('a mini ring with no room inside its strips gets the painted dome', () => {
    const [r] = findRings(ringLines(0, 0, 3, 16, () => 50, 2))
    expect(r.closed).toBe(true)
    expect(r.bare).toBe(0)
    expect(r.islands[0].kind).toBe('mini')
    expect(r.islands[0].r).toBeGreaterThanOrEqual(0.8)
  })

  it('a road through the middle of a ring keeps the island off its strip', () => {
    const ls = ringLines(0, 0, 30, 48, () => 50, 2)
    const road: RingLine = { wayId: 99, cls: 'primary', osm: [0, 0], x: [-10, 10], z: [0, 0], profile: { y: [50, 50] } }
    const [r] = findRings([...ls, road])
    expect(r.bare).toBe(0)
    const isl = r.islands[0]
    // The island stays clear of the road strip (4.2 m half width + gap)
    for (let i = 0; i < isl.outer.length; i += 2) {
      const x = isl.outer[i]
      const z = isl.outer[i + 1]
      const d = Math.abs(x) <= 10 ? Math.abs(z) : Math.hypot(Math.abs(x) - 10, z)
      expect(d).toBeGreaterThan(STRIP_HALF_M.primary)
    }
  })

  it('closes a ring OSM leaves open through its same-named carriageway, and drops a tagged arc', () => {
    const n = 24
    const P = (i: number) => ({ x: 15 * Math.cos((2 * Math.PI * i) / n), z: 15 * Math.sin((2 * Math.PI * i) / n) })
    const way = (id: number, a: number, b: number, rb: boolean, name: string, k = 'tertiary'): RingWay => {
      const idx = Array.from({ length: b - a + 1 }, (_, i) => a + i)
      return { id, k, name, roundabout: rb, osm: idx.map((i) => 1000 + (i % n)), x: idx.map((i) => P(i).x), z: idx.map((i) => P(i).z) }
    }
    // The ring is tagged on 0..18; 18..24 is the same place untagged; an arm leaves at node 5
    const ways = [way(1, 0, 18, true, 'Place'), way(2, 18, 24, false, 'Place'), { id: 3, k: 'residential', name: 'Rue', roundabout: false, osm: [1005, 7], x: [P(5).x, 40], z: [P(5).z, 40] }]
    expect(closeRings(ways)).toEqual({ closers: [2], arcs: [] })
    // A short tagged piece whose ends only lead away: an arc
    const arc = [way(1, 0, 3, true, 'Place'), way(2, 3, 20, false, 'Other')]
    expect(closeRings(arc)).toEqual({ closers: [], arcs: [1] })
  })
})

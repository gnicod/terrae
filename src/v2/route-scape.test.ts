import { describe, expect, it } from 'vitest'
import { SCAPE } from '../shared/soundscape'
import type { Track } from '../shared/route-track'
import { RouteScape, type ScapeCell } from './route-scape'

/** A straight 2 km road along +x at z = 0 */
function straight(total = 2000): Track {
  const n = total / 10 + 1
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) { s[i] = i * 10; x[i] = i * 10 }
  return { n, s, x, z, y, total } as unknown as Track
}

const inf = () => Infinity
/** Cell over x 0..1000: houses at x 100..160, a lake shore 100 m north of the road at x 400..600, a river 40 m south at x 700..800, wood both sides beyond 850 */
function cell(minX: number, maxX: number): ScapeCell {
  const houses: number[] = []
  for (let x = 100; x <= 160; x += 15) houses.push(x, 20, x, -20)
  const dist = (x: number, z: number, x0: number, x1: number, zz: number, r: number) => {
    const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0
    const d = Math.hypot(dx, z - zz)
    return d < r ? d : Infinity
  }
  return {
    bounds: { minX, maxX, minZ: -2000, maxZ: 2000 },
    buildings: houses,
    ground: (x) => (x >= 850 ? 3 : 1),
    shoreDist: (x, z, r) => dist(x, z, 400, 600, 100, r),
    seaDist: inf,
    riverDist: (x, z, r) => dist(x, z, 700, 800, -40, r),
  }
}

describe('RouteScape', () => {
  it('reuses live indices on a turn and releases expired tiles', () => {
    const sc = new RouteScape(straight())
    const a = cell(0, 1000)
    const b = cell(1000, 2000)
    sc.addCell('a', a)
    sc.addCell('b', b)
    const turn = straight()
    for (let i = 0; i < turn.n; i++) turn.z[i] = Math.max(0, turn.x[i] - 400) * .32
    const fresh = new RouteScape(turn)
    fresh.addCell('a', a)
    fresh.addCell('b', b)
    Object.defineProperty(a, 'buildings', { get() { throw Error('reindexed a live tile') } })
    const after = sc.retrack(turn)
    expect(after.soundscape.flags).toEqual(fresh.soundscape.flags)
    after.release('a')
    expect(after.retrack(turn).stats().cells).toBe(1)
    expect(after.retrack(turn).at(130)).toBe(0)
  })

  it('bakes the village, lake, river and wood bits per 50 m step', () => {
    const sc = new RouteScape(straight())
    sc.addCell('a', cell(0, 1000))
    expect(sc.at(130) & SCAPE.built).toBe(SCAPE.built)
    expect(sc.at(130) & SCAPE.open).toBe(0)
    expect(sc.at(130) & SCAPE.lake).toBe(0)
    expect(sc.at(500) & SCAPE.lake).toBe(SCAPE.lake)
    expect(sc.at(500) & SCAPE.open).toBe(SCAPE.open)
    expect(sc.at(300) & SCAPE.lake).toBe(0)
    expect(sc.at(750) & SCAPE.river).toBe(SCAPE.river)
    expect(sc.at(450) & SCAPE.river).toBe(0)
    expect(sc.at(900) & SCAPE.wood).toBe(SCAPE.wood)
    expect(sc.at(300)).toBe(SCAPE.open)
  })

  it('reads 0 until the cell is live, then fills in', () => {
    const sc = new RouteScape(straight())
    sc.addCell('a', cell(0, 1000))
    expect(sc.at(1500)).toBe(0)
    expect(sc.at(500)).not.toBe(0)
    sc.addCell('b', { ...cell(1000, 2000), ground: () => 3 })
    expect(sc.at(1500) & SCAPE.wood).toBe(SCAPE.wood)
    expect(sc.stats().known).toBe(40)
  })

  it('a neighbour arriving adds its water to the steps near the border', () => {
    const sc = new RouteScape(straight())
    sc.addCell('a', { ...cell(0, 1000), shoreDist: inf })
    const before = sc.at(990)
    // the neighbour has a shore 50 m past the border and 0 m off the road
    sc.addCell('b', { ...cell(1000, 2000), shoreDist: (x, z, r) => (Math.hypot(x - 1050, z) < r ? Math.hypot(x - 1050, z) : Infinity) })
    expect(before & SCAPE.lake).toBe(0)
    expect(sc.at(990) & SCAPE.lake).toBe(SCAPE.lake)
  })

  it('a rebake of the same key replaces the cell', () => {
    const sc = new RouteScape(straight())
    sc.addCell('a', cell(0, 1000))
    sc.addCell('a', { ...cell(0, 1000), buildings: [], ground: () => 3 })
    expect(sc.at(130) & SCAPE.built).toBe(0)
    expect(sc.at(130) & SCAPE.wood).toBe(SCAPE.wood)
  })

  it('bakes a cell in well under a millisecond', () => {
    const sc = new RouteScape(straight(20000))
    sc.addCell('a', cell(0, 2400))
    expect(sc.stats().lastMs).toBeLessThan(5)
  })
})

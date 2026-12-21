import { describe, expect, it } from 'vitest'
import { addHouse, resolveStyle, TriBuilder, type HouseOut, type Rect } from './buildings'
import { HOUSE_STYLES } from './zones'
import { RoadClearance } from './road-clearance'
import { CellClearance, EMPTY_TRACK } from '../v2/cell-placement'
import { addGarden, GARDEN_TRIS, type GardenSite } from './village-garden'

const rect: Rect = { cx: 0, cz: 0, ux: .6, uz: .8, w: 14, d: 10 }
const site: GardenSite = { rect, zone: 'franche-comte' }
const u = (x: number, z: number) => .6 * x + .8 * z
const v = (x: number, z: number) => -.8 * x + .6 * z
const env = {
  ground: (x: number, z: number) => 257 + .12 * u(x, z),
  edge: (x: number, z: number) => Math.abs(17 - v(x, z)),
  roads: new RoadClearance(EMPTY_TRACK),
  near: () => [rect],
  allowed: () => true,
}

describe('street gardens', () => {
  it('keeps both wings within their tested plot on a hillside and leaves a passage', () => {
    for (const zone of ['franche-comte', 'spain-med', 'lombardy', 'alpine-valley'] as const) {
      for (const side of [-1, 1]) {
        const g = new TriBuilder(true)
        const options = { ...env, edge: (x: number, z: number) => env.edge(side * x, side * z) }
        const plot = addGarden(g, { ...site, zone }, options)!
        expect(plot).toBeTruthy()
        expect(g.triangles).toBeLessThanOrEqual(GARDEN_TRIS)
        expect(g.triangles).toBeGreaterThanOrEqual(90)
        expect(g.w?.length).toBe(g.triangles * 12)
        expect(g.c.every(Number.isFinite)).toBe(true)
        for (let i = 0; i < g.p.length; i += 3) {
          const [x, y, z] = g.p.slice(i, i + 3)
          expect(Math.abs(u(x, z))).toBeLessThan(plot.w / 2)
          expect(Math.abs(v(x - plot.cx, z - plot.cz))).toBeLessThan(plot.d / 2)
          expect(Math.abs(u(x, z))).toBeGreaterThan(1)
          expect(v(x, z) * side).toBeGreaterThan(5)
          expect(y - env.ground(x, z)).toBeGreaterThan(-.3)
        }
        const v1 = new TriBuilder()
        addGarden(v1, { ...site, zone }, options)
        expect(v1.p).toEqual(g.p)
        expect(v1.c).toEqual(g.c)
      }
    }
  })

  it('rejects a lane crossing the plot, a neighbour, water, broken ground or no front street', () => {
    const cc = new CellClearance({ minX: -50, minZ: -50, maxX: 50, maxZ: 50 })
    cc.addLine({ cls: 'path', sx: [-15, 15], sz: [6, 6], profile: { y: [257, 257], kind: ['ground', 'ground'] } })
    for (const checks of [
      { roads: cc.rc },
      { near: () => [{ ...rect, cx: -7, cz: 5 }] },
      { allowed: (x: number) => x > -6 },
      { ground: () => NaN },
      { ground: (x: number, z: number) => Math.abs(u(x, z)) },
      { edge: () => Infinity },
      { edge: () => 1 },
    ]) {
      const g = new TriBuilder()
      expect(addGarden(g, site, { ...env, ...checks })).toBeNull()
      expect(g.triangles).toBe(0)
    }
  })

  it('keeps Montaigu village storeys and reserves the double hayloft for long farms without a height tag', () => {
    const build = (w: number, d: number, details: boolean, height?: number) => {
      const g = new TriBuilder(true)
      const out: HouseOut = {}
      addHouse(g, resolveStyle(HOUSE_STYLES['franche-comte']), {
        rect: { ...rect, ux: 1, uz: 0, w, d }, ground: [0, 0, 0, 0, 0], levels: 2, kind: 'house',
        rnd: () => .22, details, height, out, streetDist: (_x, z) => 12 - z,
      })
      return { g, out }
    }
    for (const details of [true, false]) {
      expect(build(13.32, 9.88, details).out.floors).toBe(2)
      expect(build(15.4, 13.6, details).out.floors).toBe(2)
      expect(build(21, 10, details, 10).out.floors).toBe(2)
    }
    const { g, out } = build(21, 10, true)
    expect(out.chimney).toEqual(build(21, 10, false).out.chimney)
    for (const sign of [-1, 1]) {
      const loft = g.p.filter((x, i) => i % 3 === 0 && x * sign > 10.51 && g.p[i + 1] > 4 && g.p[i + 1] < 6 && Math.abs(g.p[i + 2]) < 1)
      expect(loft.length).toBeGreaterThan(30)
      expect(Math.max(...loft.map(Math.abs))).toBeLessThanOrEqual(10.66)
    }
  })
})

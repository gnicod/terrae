import { describe, expect, it } from 'vitest'
import { addHouse, resolveStyle, TriBuilder } from './buildings'
import { HOUSE_STYLES, type HouseZone } from './zones'

describe('short-range window trim', () => {
  it('aligns the cellar courses on the slope without lifting the house or adding another v2 mesh', () => {
    const style = resolveStyle(HOUSE_STYLES['spain-med'])
    const build = (details: boolean, framed: boolean, rise: number) => {
      const g = new TriBuilder(framed)
      addHouse(g, style, { rect: { cx: 0, cz: 0, w: 14, d: 9, ux: 1, uz: 0 }, levels: 3,
        kind: 'house', ground: [0, rise, rise, 0, rise / 2], rnd: () => .42, details, lod: !details,
        facade: framed ? { style: 3, core: false } : undefined })
      return g
    }
    const heights = (g: TriBuilder) => g.p.filter((_, i) => i % 3 === 1)
    const near = build(true, true, 4)
    const far = build(false, true, 4)
    for (const g of [near, far]) {
      const origins = heights(g).flatMap((y, i) => g.w![4 * i + 2] > 0 && g.w![4 * i + 1] < -1
        ? [y - g.w![4 * i + 1]] : [])
      expect(origins.length).toBeGreaterThan(0)
      for (const origin of origins) expect(origin).toBeCloseTo(4 + (style.plinthKind === 'stone' ? .35 : .12))
    }
    expect(far.triangles).toBe(build(false, true, 0).triangles)
    expect(Math.max(...heights(near))).toBeCloseTo(Math.max(...heights(build(true, false, 4))))
    expect(build(true, false, 4).triangles).toBeGreaterThan(near.triangles)
  })

  it('keeps every triangle and colour of nearby houses while leaving glass and walls on the far mesh', () => {
    for (const zone of ['spain-med', 'franche-comte', 'lombardy', 'alpine-chalet'] as HouseZone[]) {
      const style = resolveStyle(HOUSE_STYLES[zone])
      const house = (trim?: TriBuilder) => {
        const g = new TriBuilder()
        addHouse(g, style, { rect: { cx: 28, cz: 135, w: 14, d: 9, ux: .6, uz: .8 }, levels: 3,
          kind: 'house', ground: [0, .1, -.2, 0, 0], rnd: () => .42, details: true, frames: true, trim })
        return g
      }
      const trim = new TriBuilder()
      const shell = house(trim)
      const all = house()
      const triangles = (g: TriBuilder) => Array.from({ length: g.triangles }, (_, i) =>
        [g.p, g.n, g.c].map(a => a.slice(9 * i, 9 * i + 9).join(',')).join('/'))
      expect(shell.triangles).toBeGreaterThan(30)
      expect(trim.triangles).toBeGreaterThan(0)
      expect([...triangles(shell), ...triangles(trim)].sort()).toEqual(triangles(all).sort())
    }
  })
})

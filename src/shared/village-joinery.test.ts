import { describe, expect, it } from 'vitest'
import { addHouse, resolveStyle, TriBuilder, type HouseInput } from './buildings'
import { streetJoinery } from './village-joinery'
import { HOUSE_STYLES } from './zones'
import { addChurch, churchStyleFor } from './churches'

const input: HouseInput = {
  rect: { cx: 0, cz: 0, w: 18, d: 10, ux: 1, uz: 0 },
  ground: [0, .3, .7, .5, .4], levels: 2, kind: 'house', details: true,
  rnd: () => .32, streetDist: (x, z) => Math.abs(x - 15) + Math.abs(z),
}
const style = resolveStyle(HOUSE_STYLES['franche-comte'])

describe('street-facing village kit', () => {
  it('keeps every part in the existing sill envelope and caps each house', () => {
    const g = new TriBuilder(true)
    const kit = streetJoinery(g, style, input, (x, y, z) => [x, y, z])!
    expect(kit.front).toBe('r')
    expect(kit.window('l', 0, 1, true)).toBe(false)
    kit.loft(8)
    for (let i = 0; i < 10; i++) kit.window('r', 0, i * 3, true)
    expect(g.triangles).toBeGreaterThan(100)
    expect(g.triangles).toBeLessThanOrEqual(144)
    expect(g.w?.length).toBe(g.triangles * 12)
    expect(g.n.every(Number.isFinite)).toBe(true)
    for (let i = 0; i < g.p.length; i += 3) {
      expect(g.p[i]).toBeGreaterThan(9)
      expect(g.p[i]).toBeLessThanOrEqual(9.16)
    }
  })

  it('fits a downhill threshold to either side of a rotated street in the shared trim budget', () => {
    for (const zone of ['spain-med', 'franche-comte', 'lombardy'] as const) {
      for (const side of [-1, 1]) {
        const g = new TriBuilder(true)
        const trim = new TriBuilder()
        const project = (x: number, y: number, z: number) => [23 - z, y + 370, -4 + x]
        const setup = { ...input, trim, rect: { ...input.rect, cx: 23, cz: -4, ux: 0, uz: 1 },
          streetDist: (x: number, z: number) => Math.hypot(x - 23, z + 4 - 15 * side),
          streetGround: () => 370.4 }
        const kit = streetJoinery(g, resolveStyle(HOUSE_STYLES[zone]), setup, project)!
        expect(kit.front).toBe(side === 1 ? 'r' : 'l')
        kit.cellar(4.5)
        expect(trim.triangles).toBe(zone === 'franche-comte' ? 46 : 69)
        for (let i = 0; i < trim.p.length; i += 3) {
          expect((trim.p[i + 2] + 4) * side).toBeGreaterThan(9.12)
          expect((trim.p[i + 2] + 4) * side).toBeLessThanOrEqual(9.16)
          expect(trim.p[i + 1]).toBeGreaterThanOrEqual(370.18)
          expect(trim.p[i + 1]).toBeLessThan(373)
        }
        for (let i = 0; i < 10; i++) kit.window(kit.front, 0, 5 + i * 3, true)
        expect(trim.triangles + g.triangles).toBeLessThanOrEqual(144)
      }
    }
  })

  it('opens the seaside gallery facing the street and retains solid chalet boards', () => {
    for (const zone of ['spain-med', 'alpine-chalet'] as const) {
      const g = new TriBuilder()
      addHouse(g, resolveStyle(HOUSE_STYLES[zone]), { ...input, streetDist: (_x, z) => Math.abs(z - 8) })
      const outer = g.p.filter((_, i) => i % 3 === 0 && Math.abs(g.p[i + 2] - 6.25) < .001)
      expect(outer.length).toBeGreaterThan(0)
      const posts = new Set(outer.filter(x => Math.abs(x) < 8.5))
      if (zone === 'spain-med') {
        expect(posts.size).toBeGreaterThan(10)
        expect(posts.size).toBeLessThanOrEqual(28)
      } else expect(posts.size).toBe(0)
    }
  })

  it('omits a gate on broken terrain, under low vents, or across a road', () => {
    for (const test of [
      { streetGround: () => NaN },
      { streetGround: () => 2 },
      { streetGround: (_x: number, z: number) => z * .5 },
      { streetGround: () => .1, roads: { hitRect: () => ({ on: 'side' as const, s: 7, by: .09 }) } },
    ]) {
      const g = new TriBuilder()
      streetJoinery(g, style, { ...input, ...test }, (x, y, z) => [x, y, z])!.cellar(4)
      expect(g.triangles).toBe(0)
    }
  })

  it('keeps roof and floor heights and replaces a hanging doorway with a window on both twins', () => {
    const build = (details: boolean, uphill: boolean) => {
      const g = new TriBuilder(true)
      addHouse(g, resolveStyle(HOUSE_STYLES['alpine-valley']), {
        ...input, streetDist: undefined, details, lod: !details,
        ground: uphill ? [0, 0, 5, 5, 2.5] : [5, 5, 0, 0, 2.5],
        facade: { style: 1, core: false },
      })
      return g
    }
    for (const detailed of [true, false]) {
      const high = build(detailed, true)
      const low = build(detailed, false)
      const top = (g: TriBuilder) => Math.max(...g.p.filter((_, i) => i % 3 === 1))
      const doors = (g: TriBuilder) => g.w!.some((c, i) => i % 4 === 3 && c % 2048 > 255)
      expect(doors(high)).toBe(true)
      expect(doors(low)).toBe(false)
      expect(top(low)).toBeCloseTo(top(high))
      if (detailed) expect(low.w!.filter((c, i) => i % 4 === 2 && c === -1).length)
        .toBe(high.w!.filter((c, i) => i % 4 === 2 && c === -1).length + 6)
    }
  })

  it('keeps the plain farm unchanged and opens the gables on the near mesh in both engines', () => {
    for (const packed of [true, false]) {
      const build = (details: boolean, streetDist?: HouseInput['streetDist']) => {
        const g = new TriBuilder(packed)
        addHouse(g, style, { ...input, details, streetDist })
        return g
      }
      expect(build(false, input.streetDist).p).toEqual(build(false).p)
      const g = build(true, input.streetDist)
      expect(g.triangles).toBeGreaterThan(build(true).triangles)
      for (const side of [-1, 1]) expect(g.p.some((x, i) => i % 3 === 0 && Math.abs(x - side * 9.08) < .001 && g.c[i] === style.glass[0])).toBe(true)
    }
  })

  it('preserves the height and silhouette of the detailed and distant Comtois caps', () => {
    const church = churchStyleFor('franche-comte', 5.69, 47.13)
    for (const details of [true, false]) {
      const g = new TriBuilder()
      addChurch(g, church, { rect: input.rect, ground: [0, 0, 0, 0, 0], towerH: 26, details, rnd: input.rnd })
      expect(Math.max(...g.p.filter((_, i) => i % 3 === 1))).toBeCloseTo(26.3 + (details ? 1.15 : 0))
    }
  })
})

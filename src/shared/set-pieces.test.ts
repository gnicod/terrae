import { describe, expect, it } from 'vitest'
import { addSetPiece, farmsteadPieces, type SetPieceKind } from './set-pieces'
import { addHouse, resolveStyle, TriBuilder } from './buildings'
import { HOUSE_STYLES } from './zones'

const seq = (vals: number[]) => {
  let i = 0
  return () => vals[i++ % vals.length]
}

describe('rural set pieces', () => {
  it('only the farms of their regions get them', () => {
    expect(farmsteadPieces('outback', { biome: 'hot-desert' }, seq([0.1]))).toEqual(['windpump'])
    expect(farmsteadPieces('africa-farm', { biome: 'steppe', dryness: 0.7 }, seq([0.1]))).toEqual(['windpump'])
    expect(farmsteadPieces('africa-farm', { biome: 'savanna', dryness: 0.3 }, seq([0.1]))).toEqual([])
    expect(farmsteadPieces('na-clapboard', { biome: 'steppe' }, seq([0.1]))).toEqual(['barn', 'silo', 'windpump'])
    expect(farmsteadPieces('na-clapboard', { biome: 'temperate-forest', dryness: 0.2 }, seq([0.1]))).toEqual(['barn', 'silo'])
    expect(farmsteadPieces('na-clapboard', { region: 'na-plains', biome: 'temperate', dryness: 0.2 }, seq([0.1]))).toEqual(['barn', 'silo', 'windpump'])
    expect(farmsteadPieces('central-asia', { biome: 'steppe' }, seq([0.1, 0.9]))).toEqual(['yurt'])
    for (const z of ['brittany', 'alpine-chalet', 'maghreb', 'japan', 'southeast-asia'] as const) expect(farmsteadPieces(z, { biome: 'steppe' }, seq([0.01]))).toEqual([])
  })
  it('each piece is low-poly', () => {
    const counts: Record<string, number> = {}
    for (const k of ['windpump', 'barn', 'silo', 'yurt'] as SetPieceKind[]) {
      const G = new TriBuilder()
      addSetPiece(G, k, { x: 0, z: 0, ux: 1, uz: 0, y0: 0, y1: 0.4, rnd: () => 0.3 })
      counts[k] = G.triangles
      expect(G.triangles).toBeGreaterThan(10)
      expect(G.triangles).toBeLessThan(200)
    }
  })
})

describe('stilts and kasbah towers', () => {
  const rect = { cx: 0, cz: 0, w: 10, d: 8, ux: 1, uz: 0 }
  const draw = (zone: keyof typeof HOUSE_STYLES, r: number) => {
    const G = new TriBuilder()
    addHouse(G, resolveStyle(HOUSE_STYLES[zone]), { rect, levels: 1, kind: 'house', ground: [0, 0, 0, 0, 0], rnd: () => r, details: false })
    let maxY = -Infinity
    for (let i = 1; i < G.p.length; i += 3) maxY = Math.max(maxY, G.p[i])
    return { tris: G.triangles, maxY }
  }
  it('a Southeast Asian house can stand on stilts; only there and in the Amazon', () => {
    const up = draw('southeast-asia', 0.05)
    const down = draw('southeast-asia', 0.95)
    expect(up.maxY).toBeGreaterThan(down.maxY + 1.5)
    for (const z of Object.keys(HOUSE_STYLES) as Array<keyof typeof HOUSE_STYLES>) {
      const st = resolveStyle(HOUSE_STYLES[z])
      if (st.stilts > 0) expect(['southeast-asia', 'amazon-wood']).toContain(z)
      if (st.kasbah > 0) expect(z).toBe('maghreb')
    }
  })
  it('a Maghreb house can have a kasbah corner tower above its roof', () => {
    const tower = draw('maghreb', 0.05)
    const plain = draw('maghreb', 0.95)
    expect(tower.maxY).toBeGreaterThan(plain.maxY + 2)
  })
})

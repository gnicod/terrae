import { describe, expect, it } from 'vitest'
import { GROUND_CODE as G } from '../shared/mvt-classes'
import { trackFromLocal } from '../shared/route-track'
import { runSync } from '../shared/steps'
import { LIFE_KIT } from './life-scene'
import { plantVerge, type VergePlant } from './live-verge'
import { woodland, JURA_FIRS } from './regional-woodland'
import { roadsideGroves, type Grove } from './roadside-groves'
import vergeModels from './ride-verge-models.json'
import { models } from './ride-model'

describe('prebuilt woodland on live roads', () => {
  it('uses the regional palette and respects the tree line', () => {
    expect(JURA_FIRS).toContain(woodland('franche-comte', 520, .44)?.ink)
    expect(woodland('franche-comte', 900, .65)?.shape).toBe('silver-fir-verge')
    expect(woodland('alpine-chalet', 1550, .44)?.shape).toBe('wind-larch-verge')
    expect(woodland('alpine-chalet', 2230, .44)).toBeNull()
    expect(woodland('franche-comte', 1690, .6)).toBeNull()
    expect(woodland('british-isles', 210, .4)?.shape).toBe('oak-far')
    expect(woodland('spain-med', 300, .5)?.shape).toBe('garrigue-far')
    expect(woodland('generic', 660, .7)).toBeNull()
  })

  it('fits every rotated branch inside the tested road volume without increasing the mesh allowance', () => {
    const source = { ...models, ...vergeModels }
    for (const zone of ['alpine-valley', 'franche-comte', 'british-isles', 'provence'] as const) {
      for (const key of [.1, .77]) {
        const tree = woodland(zone, zone === 'alpine-valley' ? 1380 : 500, key)!
        const { p, f } = source[tree.shape]
        expect(f.length).toBeLessThanOrEqual(models.heath.f.length)
        for (let i = 0; i < p.length; i += 3) {
          expect(Math.hypot(p[i], p[i + 2]) * tree.scale).toBeLessThan(1.85)
          expect(p[i + 1] * tree.scale).toBeLessThan(6.8)
        }
      }
    }
  })

  it('leaves room for an overhead crossing and never adds forest trees to open fields', () => {
    const track = trackFromLocal([[0, 0], [300, 0]], () => 0)!
    const grow = (code: number, ceiling: number) => {
      const out: VergePlant[] = []
      runSync(plantVerge({
        track, stations: [36, 72, 108, 144, 180, 216, 252], ground: () => code,
        height: () => 0, owns: () => true, zone: () => 'franche-comte', volcanic: () => false,
        clear: (_x, _y, _z, height) => height < ceiling, place: p => out.push(p), limit: 28,
      }))
      return out.filter(p => p.shape === 'silver-fir-verge')
    }
    track.baseAlt = 700
    expect(grow(G.wood, 7).length).toBeGreaterThan(0)
    expect(grow(G.wood, 5)).toEqual([])
    expect(grow(G.grass, 7)).toEqual([])
  })

  it('keeps the existing side-road budget even when the ride starts off the planned track', () => {
    for (const zone of ['franche-comte', 'alpine-valley'] as const) {
      const out: Grove[] = []
      const sites = Array.from({ length: 20 }, (_, i) => ({ x: i * 22, y: 1200, z: 0, tx: 1, tz: 0, half: 3 }))
      runSync(roadsideGroves(sites, {
        baseAlt: 0, ground: () => G.wood, height: () => 1200, owns: () => true, clear: () => true,
        zone: () => zone, place: g => out.push(g),
      }, 50))
      const trees = out.filter(g => g.model)
      expect(trees.length).toBeGreaterThan(0)
      const cells = new LIFE_KIT.LifeCells(200)
      for (const g of trees) LIFE_KIT.addGrove(cells, g)
      expect(cells.tris).toBeGreaterThan(0)
      expect(cells.tris).toBeLessThanOrEqual(trees.length * 32)
      for (const b of cells.cells.values()) {
        for (let i = 1; i < b.p.length; i += 3) expect(b.p[i]).toBeLessThan(1206.8)
      }
    }
  })
})

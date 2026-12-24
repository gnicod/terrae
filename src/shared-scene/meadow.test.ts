import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { trackFromLocal } from '../shared/route-track'
import { runSync } from '../shared/steps'
import { GROUND_CODE as G } from '../shared/mvt-classes'
import { plantVerge, type VergePlant } from './live-verge'
import { bankDrift, createMeadow, type MeadowSite } from './meadow'

function bank(code: number, altitude = 700, boundary = 0, end = 300, meadow?: MeadowSite[]) {
  const track = trackFromLocal([[0, 0], [300, 0]], () => 0)!
  track.baseAlt = altitude
  const plants: VergePlant[] = []
  runSync(plantVerge({
    track, stations: [0, 36, 72, 108, 144, 180, 216, 252, 288],
    ground: () => code, height: x => x > 270 ? -5 : .25,
    owns: x => x >= boundary && x < end, clear: x => x < 90 || x > 145,
    zone: () => 'franche-comte', volcanic: () => false,
    place: p => plants.push(p), limit: 3, meadow,
  }))
  return plants
}

describe('roadside meadow', () => {
  it('keeps the existing plant seed and respects occluders, grade separation and cell ownership', () => {
    const sites: MeadowSite[] = []
    expect(bank(G.grass, 700, 0, 300, sites)).toEqual(bank(G.grass))
    expect(sites.length).toBeGreaterThan(30)
    expect(sites.every(p => Math.abs(p.z) > 6 && p.y === .25 && (p.x < 90 || p.x > 145))).toBe(true)
    const split: MeadowSite[] = []
    bank(G.grass, 700, 0, 174, split)
    bank(G.grass, 700, 174, 300, split)
    const order = (a: MeadowSite, b: MeadowSite) => a.x - b.x
    expect(split.sort(order)).toEqual(sites.sort(order))
  })

  it('skips water, glaciers, scree, gaps and the high summit', () => {
    const sites: MeadowSite[] = []
    for (const code of [G.none, G.water, G.ice, G.rock]) bank(code, 700, 0, 300, sites)
    bank(G.grass, 2600, 0, 300, sites)
    expect(sites).toEqual([])
  })

  it('keeps drifts out of junctions and off the upper slopes without reseeding later banks', () => {
    const collect = (blocked: number) => {
      const sites: MeadowSite[] = []
      for (let s = 0; s < 120; s += 8) {
        bankDrift(sites, s, 1, '#e57754', (d, along) => ({ x: s + along, z: d, y: s >= 96 ? 2500 : 500 }),
          (p, margin) => p.x > blocked && Math.abs(p.z) > margin)
      }
      return sites
    }
    const sites = collect(0)
    expect(sites.length).toBeGreaterThan(10)
    expect(sites.every(p => p.z < -5.35 && p.y === 500)).toBe(true)
    expect(collect(36)).toEqual(sites.filter(p => p.x > 36))
  })

  it('bounds the draw, keeps positions stable across seeks and retires stale sites', () => {
    const root = new THREE.Group()
    const field = createMeadow(root)
    const { mesh } = field
    const sites = Array.from({ length: 180 }, (_, i) => ({ x: i / 2 - 45, y: 1, z: 7, petals: '#eebb77' }))
    field.set('a', sites)
    field.update(0, 0, .02, 'spring', true, true)
    expect(root.children.filter(child => child.visible)).toEqual([mesh])
    expect(mesh.count).toBe(128)
    expect(mesh.geometry.getAttribute('position').count / 3 * mesh.count).toBeLessThan(8000)
    const before = mesh.instanceMatrix.array.slice()
    const version = mesh.instanceMatrix.version
    field.update(1, 0, .02, 'summer', false, true)
    expect(mesh.instanceMatrix.version).toBe(version)
    field.update(300, 0, .02, 'summer', false, true)
    expect(mesh.visible).toBe(false)
    field.update(0, 0, .02, 'autumn', true, true)
    expect(mesh.instanceMatrix.array).toEqual(before)
    field.update(0, 0, .02, 'winter', true, true)
    expect(mesh.visible).toBe(false)
    field.set('a', sites.slice(0, 2))
    field.update(0, 0, 0, 'spring', true, true)
    expect(mesh.count).toBe(2)
    field.set('a')
    field.update(0, 0, .02, 'spring', true, true)
    expect(mesh.count).toBe(0)
    field.dispose()
    expect(root.children).toHaveLength(0)
  })
})

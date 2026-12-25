import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { DETAIL_LEVELS, GEOMETRY } from '../shared/detail'
import { SPECIES, SPECIES_ALL } from '../shared/trees'
import { runSync } from '../shared/steps'
import { lightFor } from '../shared-scene/gouache'
import { MEADOW_TRIS, grassReach, grassWant, tuftSites } from '../v2/cell-epic'
import { createEpicMats, meadowGeometry } from './cell-epic'
import { buildCellTrees, createTreeMats } from './cell-trees'
import { hasCanopy } from './epic-canopy'
import { publishGrade } from './painted-light'
import { shadowBox } from './v2-look'

describe('World v2 Epic vegetation', () => {
  it('keeps both tree meshes inside the original species clearance envelope', () => {
    const mats = createTreeMats(true)
    for (const sp of SPECIES_ALL.filter(hasCanopy)) {
      const near = mats.species(sp), far = mats.speciesLow(sp)
      expect(near.attributes.position.count / 3).toBeLessThanOrEqual(525)
      expect(far.attributes.position.count / 3).toBeLessThanOrEqual(30)
      for (const g of [near, far]) {
        const pos = g.attributes.position
        const { crownR, height } = SPECIES[sp]
        expect(g.attributes.uv.count).toBe(pos.count)
        expect(g.attributes.aCrown.count).toBe(pos.count)
        let radius = 0, top = 0
        for (let i = 0; i < pos.count; i++) {
          radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getZ(i)))
          top = Math.max(top, pos.getY(i))
        }
        expect(radius).toBeLessThanOrEqual(crownR + 1e-5)
        expect(top).toBeLessThanOrEqual(height + 1e-5)
        expect(top).toBeGreaterThan(.85 * height)
      }
    }
    mats.dispose()
  })

  it('shares one mipmapped cutout atlas with the meadow and retains seasonal LOD and shadow passes', () => {
    const mats = createTreeMats(true)
    const map = mats.canopy!.map!
    const dispose = vi.spyOn(map, 'dispose')
    expect(map.generateMipmaps).toBe(true)
    const ground = createEpicMats(map)
    expect((ground.grass as THREE.MeshLambertMaterial).map).toBe(map)
    const trees = runSync(buildCellTrees([{ x: 0, y: 0, z: 0, s: 1, rot: 0, k: .4, sp: 'oak', full: true }], mats))
    runSync(trees.repaint(() => ({ c: new THREE.Color('white'), bare: 1 })))
    expect(trees.lod(0, 0)).toBe(1)
    const near = trees.group.children.find(m => m.userData.lod === 'near') as THREE.InstancedMesh
    expect(near.material).toBe(mats.canopy)
    expect(near.customDepthMaterial).toBe(mats.canopyDepth)
    expect(near.geometry.attributes.aBare.getX(0)).toBe(1)
    expect(trees.lod(200, 0)).toBe(0)
    ground.dispose()
    expect(dispose).not.toHaveBeenCalled()
    mats.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
    const standard = createTreeMats()
    expect(standard.canopy).toBeUndefined()
    expect(standard.species('oak').hasAttribute('uv')).toBe(false)
    standard.dispose()
  })

  it('concentrates the same capped instance budget by the shoulder and honours exclusion zones', () => {
    const n = 201, s = Float64Array.from({ length: n }, (_, i) => i * 2)
    const track = { n, s, x: s, y: new Float64Array(n), z: new Float64Array(n), total: 400, routeTotal: 400, baseAlt: 0, truncated: false }
    const density = GEOMETRY.epic.grassDensity
    const ok = (x: number, z: number) => Math.abs(z) > 4.05 && (x < 100 || x > 120)
    const sites = tuftSites([{ track, half: 3 }], { seed: 33, density, ok, enhanced: true })
    expect(sites).toHaveLength(grassWant(400, density))
    expect(sites.every(t => ok(t.x, t.z))).toBe(true)
    expect(sites.filter(t => Math.abs(t.z) < 8).length).toBeGreaterThan(.74 * sites.length)
    const geo = meadowGeometry()
    expect(geo.index!.count / 3).toBe(MEADOW_TRIS)
    expect(geo.attributes.uv.count).toBe(geo.attributes.position.count)
    expect(geo.attributes.color.getX(4)).toBeGreaterThan(geo.attributes.color.getX(0))
    expect(grassReach(20, true)).toBe(1)
    expect(grassReach(120, true)).toBe(0)
    expect(grassReach(120)).toBeGreaterThan(0)
    geo.dispose()
  })

  it('warms the day, preserves the night palette and resets shadow filtering on a tier change', () => {
    const light = lightFor('midday'), air = new THREE.Color('#aabbcc')
    const standard = publishGrade(light, air, .8)
    const epic = publishGrade(light, air, .8, 0, true)
    expect(epic.shadow.b).toBeLessThan(standard.shadow.b)
    expect(epic.key.r).toBeGreaterThan(standard.key.r)
    expect(publishGrade(light, air, .8, 1, true)).toEqual(publishGrade(light, air, .8, 1))
    const sun = new THREE.DirectionalLight()
    shadowBox(sun, DETAIL_LEVELS.epic, true)
    expect(sun.shadow.radius).toBeGreaterThan(1)
    shadowBox(sun, DETAIL_LEVELS.high)
    expect(sun.shadow.radius).toBe(1)
  })
})

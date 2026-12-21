import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildCellTrees, createTreeMats, LOD_FADE_M, LOD_NEAR_CELL_MAX, LOD_NEAR_M, nearRadius } from './cell-trees'
import type { TreeSite } from '../v2/cell-flora'
import type { Steps } from '../shared/steps'

const run = <T>(g: Steps<T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}

const site = (x: number, sp: TreeSite['sp']): TreeSite => ({ x, y: 0, z: 0, s: 1, rot: 0, k: 0.5, sp, full: true })

describe('cell trees LOD (J13b pass 3)', () => {
  it('grounds both crossed planes and packs varied silhouettes without extra triangles', () => {
    const mats = createTreeMats()
    const sites = [site(20, 'oak'), site(30, 'spruce'), site(40, 'hedge')].map(t => ({ ...t, full: false }))
    const trees = run(buildCellTrees(sites, mats))
    expect(trees.info.cards).toBe(3)
    expect(trees.info.tris).toBe(4 + 2 + 4)
    const mesh = trees.group.children.find(m => m.userData.kind === 'treeCards') as THREE.Mesh
    const form = mesh.geometry.getAttribute('aTreeForm')
    const pos = mesh.geometry.getAttribute('position')
    const sway = mesh.geometry.getAttribute('aSway')
    expect(form.normalized).toBe(true)
    expect(form.count).toBe(pos.count)
    expect(form.getZ(0)).toBeGreaterThan(0)
    expect(form.getZ(12)).toBeLessThan(0)
    expect(form.getZ(18)).toBe(0)
    for (let i = 0; i < pos.count; i++) {
      if (form.getY(i) === 0) {
        expect(pos.getY(i)).toBeCloseTo(-.3)
        expect(sway.getX(i)).toBeCloseTo(0)
      } else {
        expect(form.getY(i)).toBe(1)
        expect(pos.getY(i)).toBeGreaterThan(0)
      }
    }
    mats.dispose()
  })

  it('keeps the checked cypress dimensions when a full species batch substitutes a stone pine', () => {
    const mats = createTreeMats()
    // Tibidabo. A narrow cypress is the fifth species in the cell.
    const sites = (['stone-pine', 'oak', 'beech', 'olive'] as const).flatMap((sp, i) =>
      [site(20 + i, sp), site(30 + i, sp)])
    const cypress = { ...site(0, 'cypress'), s: 1.141136, k: .51423 }
    sites.push(cypress)
    const t = run(buildCellTrees(sites, mats))
    const meshes = t.group.children.filter((m): m is THREE.InstancedMesh => m instanceof THREE.InstancedMesh)
    expect(meshes.length).toBe(8)
    const m = new THREE.Matrix4()
    const v = new THREE.Vector3()
    for (const lod of ['far', 'near']) {
      if (lod === 'near') t.lod(0, 0)
      let width = 0, top = 0
      for (const mesh of meshes) {
        if (mesh.userData.lod !== lod) continue
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, m)
          if (m.elements[12] !== 0) continue
          const pos = mesh.geometry.getAttribute('position')
          for (let j = 0; j < pos.count; j++) {
            v.fromBufferAttribute(pos, j).applyMatrix4(m)
            width = Math.max(width, Math.hypot(v.x, v.z))
            top = Math.max(top, v.y)
          }
        }
      }
      expect(width).toBeGreaterThan(1)
      expect(width).toBeLessThanOrEqual(1.2 * cypress.s + .001)
      expect(top).toBeCloseTo(10 * cypress.s * (.9 + cypress.k * .3) - .3, 0)
    }
    mats.dispose()
  })

  it('draws the trees near the rider at their full geometry and the rest at the far one, one far mesh per species', () => {
    const mats = createTreeMats()
    const sites = [site(0, 'oak'), site(40, 'beech'), site(500, 'oak'), site(900, 'spruce'), site(1200, 'fir')]
    const t = run(buildCellTrees(sites, mats))
    const meshes = t.group.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[]
    const far = meshes.filter((m) => m.userData.lod === 'far')
    expect(far.length).toBe(4)
    const drawn = (lod: string) => meshes.filter((m) => m.userData.lod === lod && m.visible).reduce((a, m) => a + m.count, 0)
    // Before the first pass every tree is far
    expect(drawn('near')).toBe(0)
    expect(drawn('far')).toBe(5)
    expect(t.lod(0, 0)).toBe(2)
    expect(drawn('near')).toBe(2)
    expect(drawn('far')).toBe(3)
    // A tree is in both lists, and shares the pixels, only inside the fade band at the edge of the radius
    expect(t.lod(-(LOD_NEAR_M - LOD_FADE_M / 2), 0)).toBe(1)
    expect(drawn('near')).toBe(1)
    expect(drawn('far')).toBe(5)
    expect(t.lod(500 - LOD_NEAR_M + 1, 0)).toBe(1)
    // The far triangles are what the cell counts, far below the full geometry's
    expect(t.info.tris).toBeLessThan(t.info.trisFull! / 2)
    mats.dispose()
  })

  it('the far geometry of a species keeps its trunk colour and height (a decimated copy, not another tree)', () => {
    const mats = createTreeMats()
    for (const sp of ['oak', 'birch', 'pine', 'spruce', 'cypress'] as const) {
      const a = new THREE.Box3().setFromBufferAttribute(mats.species(sp).getAttribute('position') as THREE.BufferAttribute)
      const b = new THREE.Box3().setFromBufferAttribute(mats.speciesLow(sp).getAttribute('position') as THREE.BufferAttribute)
      expect(Math.abs(a.max.y - b.max.y)).toBeLessThan(a.max.y * 0.12)
      expect(Math.abs(a.min.y - b.min.y)).toBeLessThan(0.3)
      const trunk = (g: THREE.BufferGeometry) => {
        const col = g.getAttribute('color')
        const kind = g.getAttribute('aCrown')
        for (let i = 0; i < kind.count; i++) if (kind.getX(i) === 0) return [col.getX(i), col.getY(i), col.getZ(i)]
        return null
      }
      expect(trunk(mats.speciesLow(sp))).toEqual(trunk(mats.species(sp)))
    }
    mats.dispose()
  })

  it('nearRadius: LOD_NEAR_M, or the distance holding exactly the cap', () => {
    expect(nearRadius([10, 20, 400], 3)).toBe(LOD_NEAR_M)
    expect(nearRadius([10, 20, 30, 40, 500], 3)).toBe(40)
    expect(nearRadius(Array.from({ length: 200 }, (_, i) => i), 80)).toBe(80)
  })

  it('FR1: a wood of hundreds within reach draws only the nearest LOD_NEAR_CELL_MAX of the cell at full geometry', () => {
    const mats = createTreeMats()
    const sites = Array.from({ length: 300 }, (_, i) => ({ ...site(-100 + (i % 20) * 10 + i * 0.013, 'oak'), z: -100 + Math.floor(i / 20) * 12 + i * 0.007 }))
    const t = run(buildCellTrees(sites, mats))
    expect(t.lod(0, 0)).toBe(LOD_NEAR_CELL_MAX)
    const meshes = t.group.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[]
    const nearDrawn = meshes.filter((m) => m.userData.lod === 'near' && m.visible).reduce((a, m) => a + m.count, 0)
    expect(nearDrawn).toBe(LOD_NEAR_CELL_MAX)
    // A cell under the cap is untouched
    const some = sites.slice(0, 40)
    const few = run(buildCellTrees(some, mats))
    expect(few.lod(0, 0)).toBe(some.filter((q) => Math.hypot(q.x, q.z) < LOD_NEAR_M).length)
    mats.dispose()
  })

  it('keeps a tree the clearance sweep dropped dropped through the LOD passes', () => {
    const mats = createTreeMats()
    const t = run(buildCellTrees([site(0, 'oak'), site(10, 'oak')], mats))
    t.sweepBegin()
    const nearOak = t.group.children.find((o) => o.userData.lod === 'near') as THREE.InstancedMesh
    nearOak.setMatrixAt(1, new THREE.Matrix4().makeScale(0, 0, 0))
    t.sweepEnd()
    t.lod(0, 0)
    const m = new THREE.Matrix4()
    nearOak.getMatrixAt(1, m)
    expect(m.elements[0]).toBe(0)
    expect(m.elements[5]).toBe(0)
    mats.dispose()
  })
})

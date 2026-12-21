import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { adoptTree, casterStats, castsShadow, shadowBox, shadowTexel } from './v2-look'
import { buildCellTrees, createTreeMats } from './cell-trees'
import { DETAIL_LEVELS } from '../shared/detail'
import type { TreeSite } from '../v2/cell-flora'
import type { Steps } from '../shared/steps'

const run = <T>(g: Steps<T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}
const site = (x: number, full = true): TreeSite => ({ x, y: 0, z: 0, s: 1, rot: 0, k: 0.5, sp: 'spruce', full })

describe('L2 casters per tier', () => {
  const all = { on: true, casters: 'all' } as const
  const rider = { on: true, casters: 'rider' } as const
  it('S2 diet: only trees and houses cast (the furniture, props and traffic left the shadow pass)', () => {
    for (const k of ['road furniture', 'extras', 'traffic', 'roadside']) expect(castsShadow(k, {}, all, false)).toBe(false)
    expect(castsShadow('road furniture', {}, all, true)).toBe(true)
  })
  it('low keeps the rider only, medium and up cast trees and houses', () => {
    for (const k of ['trees', 'buildings']) {
      expect(castsShadow(k, {}, all, false)).toBe(true)
      expect(castsShadow(k, {}, rider, false)).toBe(false)
    }
    expect(DETAIL_LEVELS.low.shadowCasters).toBe('rider')
    for (const t of ['medium', 'high', 'ultra', 'epic'] as const) expect(DETAIL_LEVELS[t].shadowCasters).toBe('all')
    expect(castsShadow('anything', {}, rider, true)).toBe(true)
    expect(castsShadow('trees', {}, { on: false, casters: 'all' }, true)).toBe(false)
  })
  it('the ground, the cards and the water do not cast', () => {
    for (const k of ['treeCards', 'structures', 'life', 'far', '']) expect(castsShadow(k, {}, all, false)).toBe(false)
  })
  it('the full-geometry trees cast and the far copy does not (one shadow per tree, no double draw in the shadow pass)', () => {
    expect(castsShadow('trees', { lod: 'near' }, all, false)).toBe(true)
    expect(castsShadow('trees', { lod: 'far' }, all, false)).toBe(false)
  })
  it('a cell of trees adopted: near meshes cast with the depth material that hides bare crowns, far meshes and cards do not', () => {
    const mats = createTreeMats()
    const t = run(buildCellTrees([site(0), site(40), site(80, false)], mats))
    const root = new THREE.Group()
    root.add(t.group)
    adoptTree(root, all, () => false, { cloud: true, shadows: true, compiled: false })
    const ms: THREE.Mesh[] = []
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) ms.push(o as THREE.Mesh)
    })
    const near = ms.filter((m) => m.userData.lod === 'near')
    expect(near.length).toBeGreaterThan(0)
    for (const m of near) {
      expect(m.castShadow).toBe(true)
      expect(m.customDepthMaterial).toBe(mats.depth)
      expect(m.receiveShadow).toBe(true)
    }
    for (const m of ms.filter((x) => x.userData.lod === 'far' || x.userData.kind === 'treeCards')) expect(m.castShadow).toBe(false)
    t.lod(0, 0)
    expect(casterStats(root, 0, 0, 70)).toBe('trees:1 near-trees:2')
    mats.dispose()
  })
})

describe('L2 shadow box', () => {
  it('the normal bias is 1.2 texels per tier and the depth bias is 0.3 m of the box depth', () => {
    for (const tier of ['low', 'medium', 'high', 'ultra'] as const) {
      const sun = new THREE.DirectionalLight()
      const d = DETAIL_LEVELS[tier]
      shadowBox(sun, d)
      expect(sun.shadow.normalBias).toBeCloseTo(1.2 * shadowTexel(d), 6)
      expect(sun.shadow.bias * 899).toBeCloseTo(-0.3, 6)
      expect(sun.shadow.mapSize.x).toBe(d.shadowMap)
    }
    // Under half a metre on every tier (a 0.3 m trunk keeps its shadow)
    expect(1.2 * shadowTexel(DETAIL_LEVELS.high)).toBeLessThan(0.1)
  })
})

import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { expandRideModel, rideModel } from './ride-model'
import vergeModels from './ride-verge-models.json'
import { fitTreeSilhouette, treeCoverage, treeTransition } from './tree-transition'

describe('pregenerated forest continuity', () => {
  it.each(['silver-fir', 'wind-larch', 'holm-oak', 'gum', 'pine'] as const)('holds the %s silhouette to the authored crown and roots', name => {
    const full = rideModel(name)
    const low = name === 'silver-fir' || name === 'wind-larch'
      ? expandRideModel(name, vergeModels[`${name}-grove`])
      : rideModel(name === 'pine' ? 'fir-far' : 'oak-far')
    const fit = fitTreeSilhouette(full, low)
    fit.computeBoundingBox()
    expect(fit.boundingBox!.min.distanceTo(full.boundingBox!.min)).toBeLessThan(0.001)
    expect(fit.boundingBox!.max.distanceTo(full.boundingBox!.max)).toBeLessThan(0.001)
    expect(fit.getAttribute('position').count).toBeLessThan(full.getAttribute('position').count)
  })

  it('rides into and back out of a stand with no whole-model swap or change to instance data', () => {
    const full = rideModel('fir')
    const mesh = new THREE.InstancedMesh(full, new THREE.MeshLambertMaterial(), 12)
    mesh.setColorAt(0, new THREE.Color('#738672'))
    mesh.computeBoundingSphere()
    const update = treeTransition(mesh, rideModel('fir-far'), 100, 150)
    const twin = mesh.children[0] as THREE.InstancedMesh
    expect(twin.instanceMatrix).toBe(mesh.instanceMatrix)
    expect(twin.instanceColor).toBe(mesh.instanceColor)
    expect(twin.count).toBe(mesh.count)
    let previous = 0
    for (let i = 0; i <= 160; i++) {
      const d = 85 + Math.abs(80 - i)
      update(d)
      const fade = mesh.geometry.getAttribute('aFade') as THREE.InstancedBufferAttribute
      expect(fade.meshPerAttribute).toBe(12)
      const share = Math.max(0, fade.getX(0))
      expect(Math.abs(share - previous)).toBeLessThan(0.021)
      previous = share
      expect(twin.visible).toBe(d > 100 && d < 150)
      if (twin.visible) expect(twin.geometry.getAttribute('aFade').getX(0) + 2).toBeCloseTo(share, 6)
      if (d <= 100) expect(share).toBe(1)
      if (d >= 150) expect(share).toBe(0)
    }
    mesh.dispose()
    expect(mesh.children.length).toBe(0)
  })

  it('brings in a fixed scenic sector gradually without repainting a neighbouring sector', () => {
    const geo = rideModel('beech')
    const stand = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial(), 10)
    const update = treeCoverage(stand)
    for (const d of [0, 40, 80, 120, 40, 0]) {
      update(d)
      expect(stand.geometry.getAttribute('aFade').getX(0)).toBe(Math.min(1, d / 80))
      expect(geo.hasAttribute('aFade')).toBe(false)
    }
  })
})

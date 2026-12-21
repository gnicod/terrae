import * as THREE from 'three'
import { expect, it } from 'vitest'
import { hasSummitModel, SKYLINE } from '../shared/skyline'
import { makeSkyline } from './skyline-scene'

const proj = { toLocal: (): [number, number] => [0, 0] }
const toon = (opts: THREE.MeshLambertMaterialParameters) => new THREE.MeshLambertMaterial(opts)

for (const site of SKYLINE.filter(l => l.model)) {
  it(`keeps ${site.name} at one mapped site through the approach`, () => {
    let terrain: number | null = null
    const skyline = makeSkyline([site], proj, 100, toon, () => terrain)
    const camera = new THREE.PerspectiveCamera()
    expect(skyline.group.children).toHaveLength(1)
    const mesh = skyline.group.children[0] as THREE.Mesh
    mesh.geometry.computeBoundingBox()
    expect(mesh.geometry.boundingBox?.max.y).toBeCloseTo(site.heightM)
    expect(mesh.geometry.getAttribute('position').count / 3).toBeLessThan(1150)
    for (const distance of [24000, 7001, 6999, 20]) {
      camera.position.z = distance
      skyline.update(camera)
      expect(mesh.visible).toBe(true)
      expect(mesh.scale.y).toBe(distance === 24000 ? 2 : 1)
    }
    expect(mesh.position.y).toBeCloseTo(site.altM - 100)
    terrain = 415
    skyline.update(camera)
    expect(mesh.position.y).toBeCloseTo(415)
    camera.position.z = 91000
    skyline.update(camera)
    expect(mesh.visible).toBe(false)
    expect(hasSummitModel(site.lng, site.lat)).toBe(true)
    expect(hasSummitModel(site.lng, site.lat + .0002)).toBe(false)
    skyline.dispose()
  })
}

import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { WC_BARE_CODE, WC_SHRUB_CODE } from '../shared/landcover'
import { trackFromLocal } from '../shared/route-track'
import { runSync } from '../shared/steps'
import { LIFE_KIT } from './life-scene'
import { plantVerge, vergeLook, type VergePlant } from './live-verge'
import { cullVerge, vergeRange, type VergeRange } from './verge-range'

const material = new THREE.MeshBasicMaterial()
function view(mesh: THREE.Mesh, x: number) {
  const camera = new THREE.PerspectiveCamera()
  camera.position.x = x
  camera.updateMatrixWorld()
  mesh.onBeforeRender({} as THREE.WebGLRenderer, new THREE.Scene(), camera, mesh.geometry, material, new THREE.Group())
}

describe('live roadside detail', () => {
  it('restores a patch behind the rider when the camera turns in place', () => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(903 * 3), 3))
    const mesh = new THREE.Mesh(g, material)
    cullVerge(mesh, [{ start: 3, end: 903, x: 0, z: 120, visible: true }])
    view(mesh, 0)
    expect(g.drawRange.count).toBe(3)
    const camera = new THREE.PerspectiveCamera()
    camera.rotation.y = Math.PI
    camera.updateMatrixWorld()
    mesh.onBeforeRender({} as THREE.WebGLRenderer, new THREE.Scene(), camera, g, material, new THREE.Group())
    expect(g.drawRange.count).toBe(903)
  })

  it('only filters low patches, reuses the buffer and avoids oscillation when turning around', () => {
    const ranges: VergeRange[] = []
    vergeRange(ranges, 0, 0, 3, 303)
    vergeRange(ranges, 4, 1, 303, 903)
    vergeRange(ranges, 400, 0, 906, 1806)
    expect(ranges).toHaveLength(2)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(1809 * 3), 3))
    const mesh = new THREE.Mesh(g, material)
    cullVerge(mesh, ranges)
    view(mesh, 200)
    expect(g.index).toBeNull()
    view(mesh, 0)
    const first = g.index!
    expect(first.array).toBeInstanceOf(Uint16Array)
    expect(g.drawRange.count).toBe(909)
    expect([...first.array.slice(903, 909)]).toEqual([903, 904, 905, 1806, 1807, 1808])
    const version = first.version
    view(mesh, 3)
    view(mesh, 190)
    expect(first.version).toBe(version)
    view(mesh, 211)
    expect(g.drawRange.count).toBe(1809)
    view(mesh, 400)
    expect(g.index).toBe(first)
    expect([...first.array.slice(0, 6)]).toEqual([0, 1, 2, 903, 904, 905])
    view(mesh, 800)
    expect(g.drawRange.count).toBe(9)
  })

  it('keeps large cells addressable above the unsigned short limit', () => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(65541 * 3), 3))
    const mesh = new THREE.Mesh(g, material)
    cullVerge(mesh, [{ x: 0, z: 0, start: 0, end: 65538, visible: true }])
    view(mesh, 500)
    expect(g.index!.array).toBeInstanceOf(Uint32Array)
    expect(g.index!.array[2]).toBe(65540)
    view(mesh, 0)
    expect(g.drawRange.count).toBe(65541)
  })

  it('preserves evergreen trees and their season bits in the shared draw', () => {
    const cells = new LIFE_KIT.LifeCells(800)
    const p = { x: 20, y: 1, z: 20, scale: .4, ink: '#736649', yaw: 0 }
    LIFE_KIT.addVerge(cells, { ...p, shape: 'fir-far' })
    const fir = cells.tris
    for (let n = 0; n < 8; n++) LIFE_KIT.addVerge(cells, { ...p, shape: 'thyme', x: p.x + n })
    const meshes = runSync(cells.meshesSteps(material))
    expect(meshes).toHaveLength(1)
    const g = meshes[0].geometry
    const mask = g.getAttribute('aMask')
    expect(mask.array).toBeInstanceOf(Uint8Array)
    expect(mask.getX(0)).toBe(15)
    view(meshes[0], 500)
    expect(g.drawRange.count).toBe(fir * 3)
    view(meshes[0], 20)
    expect(g.drawRange.count).toBe(cells.tris * 3)
  })

  it('uses mapped local scrub and rock above the treeline, leaving lower bare plots alone', () => {
    expect(vergeLook('franche-comte', 420, WC_SHRUB_CODE, false)?.[0]).toBe('heath')
    expect(vergeLook('spain-med', 150, WC_SHRUB_CODE, false)?.[0]).toBe('garrigue-far')
    expect(vergeLook('alpine-valley', 1500, WC_SHRUB_CODE, false)?.[0]).toBe('dwarf-pine')
    expect(vergeLook('provence', 1450, WC_BARE_CODE, false)?.[0]).toBe('scree')
    expect(vergeLook('alpine-chalet', 1100, WC_BARE_CODE, false)).toBeNull()
    expect(vergeLook('alpine-chalet', 2450, WC_BARE_CODE, true)).toBeNull()
    const plants: VergePlant[] = []
    const track = trackFromLocal([[0, 0], [100, 0]], () => 0)!
    track.baseAlt = 2450
    runSync(plantVerge({
      track, stations: [36, 72], ground: () => WC_BARE_CODE, height: () => 4,
      owns: () => true, clear: x => x < 60, zone: () => 'alpine-chalet',
      volcanic: () => false, place: p => plants.push(p), limit: 8,
    }))
    expect(plants).toHaveLength(4)
    expect(plants.every(p => p.shape === 'gneiss')).toBe(true)
    expect(plants[0].scale).toBeGreaterThan(plants[1].scale)
  })
})

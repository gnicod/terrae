import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { GroundRay } from '../engine/ground-ray'
import { runSync } from '../shared/steps'
import { deckHeight, groundHeights, indexGroundMesh } from './ground-heights'

it('indexes in slices and keeps the full ray result at crossings, deck edges and misses', () => {
  const pos = [], idx = []
  for (let i = 0; i < 2048; i++) {
    const x = (i % 1024) * 2 - 200
    const y = i < 1024 ? 0 : 7
    pos.push(x, y, -1, x, y, 1, x + 2, y + 1, -1)
    idx.push(3 * i, 3 * i + 1, 3 * i + 2)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial())
  const work = indexGroundMesh(mesh)
  expect(work.next().done).toBe(false)
  runSync(work)
  const ray = new GroundRay(new THREE.Raycaster())
  const get = vi.spyOn(mesh, 'getVertexPosition')
  expect(groundHeights(ray, mesh, 0.5, 0)).toEqual([7.25, 0.25])
  expect(get.mock.calls.length).toBe(6)
  get.mockRestore()
  for (const side of [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide] as const) {
    mesh.material.side = side
    for (const [x, z] of [[-201, 0], [-200, 1], [0, -1], [0.2, 0], [1, 1], [1847, -1]]) {
      expect(groundHeights(ray, mesh, x, z)).toEqual(ray.hits(mesh, x, z).map(h => h.point.y))
    }
  }
  mesh.position.y = 3
  mesh.updateMatrixWorld()
  expect(groundHeights(ray, mesh, 0.5, 0)).toEqual([10.25, 3.25])
  geo.dispose()
  mesh.material.dispose()
})


it('matches only the current deck at overlapping turns and bridges', () => {
  expect(deckHeight([104, 100.15, 98], 100)).toBeCloseTo(100.15)
  expect(deckHeight([104, 98], 100)).toBeNaN()
})

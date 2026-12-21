import { expect, it } from 'vitest'
import * as THREE from 'three'
import { runSync } from '../shared/steps'
import type { RoadLine } from '../v2/cell-placement'
import { cutTubeOpenings } from './tube-opening'

const tube: RoadLine = {
  cls: 'secondary', sx: [0, 40], sz: [0, 0],
  profile: { y: [0, 0], kind: ['tunnel', 'tunnel'] },
}

it('opens both ends of a tunnel without cutting the ground beside it or the hill above it', () => {
  const g = new THREE.PlaneGeometry(60, 30, 12, 2).rotateX(-Math.PI / 2).translate(20, 2, 0)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - 20) <= 5) pos.setY(i, 10)
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(3 * pos.count), 3))
  g.setAttribute('aWood', new THREE.BufferAttribute(new Uint8Array(pos.count).fill(255), 1, true))
  const repaint = runSync(cutTubeOpenings(g, [tube], () => 0, () => 10))!
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  const hits = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0)).intersectObject(mesh)
  for (const x of [1, 39]) {
    expect(hits(x, 1)).toHaveLength(0)
    expect(hits(x, -6).length).toBeGreaterThan(0)
  }
  expect(hits(-1, 0).length).toBeGreaterThan(0)
  expect(hits(20, 0)[0].point.y).toBeCloseTo(10)
  expect(g.attributes.aWood.count).toBe(g.attributes.position.count)
  expect(g.attributes.aWood.normalized).toBe(true)
  g.attributes.color.array.fill(.25, 0, pos.count * 3)
  repaint()
  expect(g.attributes.color.getX(pos.count)).toBeCloseTo(.25)
  mesh.material.dispose()
  g.dispose()
})

it('leaves unvisited tunnels and dives alone', () => {
  const g = new THREE.PlaneGeometry(10, 10)
  expect(runSync(cutTubeOpenings(g, [tube], () => 50, () => 10))).toBeUndefined()
  expect(runSync(cutTubeOpenings(g, [{ ...tube, profile: { ...tube.profile, dive: true } }], () => 0, () => 10))).toBeUndefined()
  g.dispose()
})

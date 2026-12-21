import * as THREE from 'three'
import { expect, it } from 'vitest'
import { runSync } from '../shared/steps'
import { EARTH_R_REFRACTED_M } from '../shared/horizon'
import { farDraw, farPatches, SINK_UNDER_NEAR_M } from '../shared-scene/far-draw'

function terrain() {
  const geo = new THREE.PlaneGeometry(120000, 120000, 64, 64).rotateX(-Math.PI / 2)
  const p = geo.getAttribute('position')
  const low = new THREE.BufferAttribute(new Float32Array(p.count), 1)
  for (let i = 0; i < p.count; i++) {
    p.setY(i, 2500 * Math.sin(i / 12))
    low.setX(i, p.getY(i) - 600)
  }
  geo.setAttribute('aLow', low)
  return geo
}

function triangles(geo: THREE.BufferGeometry) {
  const idx = geo.index!.array
  const out = []
  for (let i = 0; i < idx.length; i += 3) out.push(idx[i] + ',' + idx[i + 1] + ',' + idx[i + 2])
  return out.sort()
}

it('partitions once without changing winding, painted vertices or full-circle ground probes', () => {
  const geo = terrain()
  const original = triangles(geo)
  const pos = geo.getAttribute('position')
  const patches = runSync(farPatches(geo))
  expect(geo.index!.array).toBeInstanceOf(Uint16Array)
  expect(triangles(geo)).toEqual(original)
  expect(geo.getAttribute('position')).toBe(pos)
  const draw = farDraw(geo, patches)
  const eye = new THREE.Vector3(0, 5000, 0)
  const camera = new THREE.PerspectiveCamera(54, 1.5, 1, 150000)
  camera.position.copy(eye)
  camera.updateMatrixWorld()
  const view = new THREE.Frustum().setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse))
  expect(draw.update(view, eye)).toBeLessThan(draw.total * .7)
  const probe = new THREE.Mesh(geo, new THREE.MeshBasicMaterial())
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 5000, 48000), new THREE.Vector3(0, -1, 0))
  expect(ray.intersectObject(probe)).not.toHaveLength(0)
  expect(ray.intersectObject(new THREE.Mesh(geo, [probe.material]))).toHaveLength(0)
})

it('preserves every potentially visible triangle across turns, offsets, bank angles and shader displacement', () => {
  const geo = terrain()
  geo.setIndex(new THREE.Uint32BufferAttribute(geo.index!.array, 1))
  const draw = farDraw(geo, runSync(farPatches(geo)))
  const idx = geo.index!
  const p = geo.getAttribute('position')
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, .3, 160000)
  const view = new THREE.Frustum()
  const box = new THREE.Box3()
  const vertex = new THREE.Vector3()
  const eye = camera.position
  for (let n = 0; n < 24; n++) {
    eye.set(Math.sin(n) * 8200, 1100 + 500 * n, 4700)
    camera.rotation.set(n % 4 === 3 ? -1.5 : -.18, n * Math.PI / 12, Math.cos(n) * .32, 'YXZ')
    camera.updateMatrixWorld()
    view.setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse))
    const drawn = draw.update(view, eye)
    expect(geo.index).toBe(idx)
    expect(geo.groups.length).toBeLessThanOrEqual(4)
    expect(geo.groups.reduce((sum, g) => sum + g.count / 3, 0)).toBe(drawn)
    let missed = 0
    for (let i = 0; i < idx.count; i += 3) {
      if (geo.groups.some(g => g.start <= i && i < g.start + g.count)) continue
      box.makeEmpty()
      for (let j = i; j < i + 3; j++) {
        const k = idx.getX(j)
        vertex.fromBufferAttribute(p, k)
        const d2 = (vertex.x - eye.x) ** 2 + (vertex.z - eye.z) ** 2
        if (n % 2) vertex.y = geo.getAttribute('aLow').getX(k) - SINK_UNDER_NEAR_M
        vertex.y -= Math.max(0, d2 - 4500 ** 2) / (2 * EARTH_R_REFRACTED_M)
        box.expandByPoint(vertex)
      }
      if (view.intersectsBox(box)) missed++
    }
    expect(missed).toBe(0)
  }
})

it('leaves small meshes and existing material groups alone', () => {
  expect(runSync(farPatches(new THREE.PlaneGeometry(50, 50)))).toEqual([])
  const geo = terrain()
  geo.addGroup(0, geo.index!.count, 0)
  expect(runSync(farPatches(geo))).toEqual([])
})

it('keeps the submitted ground below one third on a full turn around the centre', () => {
  const geo = new THREE.PlaneGeometry(32000, 32000, 160, 160).rotateX(-Math.PI / 2)
  const p = geo.getAttribute('position')
  for (let i = 0; i < p.count; i++) p.setY(i, 1200 + 900 * Math.sin(p.getX(i) / 3215) * Math.cos(p.getZ(i) / 1800))
  const draw = farDraw(geo, runSync(farPatches(geo)))
  const camera = new THREE.PerspectiveCamera(54, 16 / 9, .3, 160000)
  const view = new THREE.Frustum()
  camera.position.set(0, 1550, 0)
  let submitted = 0
  for (let n = 0; n < 72; n++) {
    camera.rotation.set(-.04, n * Math.PI / 36, 0, 'YXZ')
    camera.updateMatrixWorld()
    view.setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse))
    submitted += draw.update(view, camera.position)
    expect(draw.groups.length).toBeLessThanOrEqual(4)
  }
  expect(submitted / (draw.total * 72)).toBeLessThan(1 / 3)
  geo.dispose()
})

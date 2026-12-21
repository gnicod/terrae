import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { snapShadowCentre } from './shadow-snap'

/** The shadow matrix three builds for a light at `centre + sunDir * 400` looking at `centre` */
function shadowMatrix(centre: THREE.Vector3, sunDir: THREE.Vector3, reach: number): THREE.Matrix4 {
  const cam = new THREE.OrthographicCamera(-reach, reach, reach, -reach, 1, 900)
  cam.position.copy(centre).addScaledVector(sunDir, 400)
  cam.lookAt(centre)
  cam.updateMatrixWorld()
  cam.updateProjectionMatrix()
  return new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
}

describe('L2 shadow texel snap', () => {
  const sun = new THREE.Vector3(-0.4, 0.3, 0.7).normalize()
  const reach = 70
  const size = 2048
  const texel = (2 * reach) / size
  it('two rider positions inside one light-space texel give the same shadow matrix', () => {
    const a = snapShadowCentre(new THREE.Vector3(1000.01, 412.3, -2000.02), sun, reach, size)
    const b = snapShadowCentre(new THREE.Vector3(1000.01 + texel * 0.2, 412.3, -2000.02 + texel * 0.1), sun, reach, size)
    const ma = shadowMatrix(a, sun, reach)
    const mb = shadowMatrix(b, sun, reach)
    // The light-space translation (the matrix's last column, x and y) is the same
    expect(Math.abs(ma.elements[12] - mb.elements[12]) + Math.abs(ma.elements[13] - mb.elements[13])).toBeLessThan(1e-6)
  })
  it('a rider moving metre by metre moves the centre in whole texels of the light grid, never farther than a texel from the rider', () => {
    const ax = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sun).normalize()
    const ay = new THREE.Vector3().crossVectors(sun, ax).normalize()
    for (let i = 0; i < 40; i++) {
      const r = new THREE.Vector3(500 + i * 0.37, 300, 800 + i * 0.91)
      const c = snapShadowCentre(r, sun, reach, size)
      expect(c.distanceTo(r)).toBeLessThanOrEqual(texel * Math.SQRT1_2 + 1e-9)
      for (const axis of [ax, ay]) {
        const q = c.dot(axis) / texel
        expect(Math.abs(q - Math.round(q))).toBeLessThan(1e-6)
      }
    }
  })
  it('an overhead sun still snaps (no degenerate axis)', () => {
    const c = snapShadowCentre(new THREE.Vector3(3.3, 5, 7.7), new THREE.Vector3(0, 1, 0), reach, size)
    expect(Number.isFinite(c.x + c.y + c.z)).toBe(true)
  })
})

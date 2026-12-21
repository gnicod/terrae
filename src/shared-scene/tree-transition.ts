import * as THREE from 'three'

/** Distant crowns share the detailed model's ground contact, width and
 * treetop. In particular a generic 11 m fir cannot stand in for a 20 m
 * Jura silver fir at its authored scale. Fit once per species. */
export function fitTreeSilhouette(full: THREE.BufferGeometry, low: THREE.BufferGeometry) {
  if (!full.boundingBox) full.computeBoundingBox()
  if (!low.boundingBox) low.computeBoundingBox()
  const a = full.boundingBox!
  const b = low.boundingBox!
  const scale = a.getSize(new THREE.Vector3()).divide(b.getSize(new THREE.Vector3()))
  const offset = a.min.clone().sub(b.min.clone().multiply(scale))
  return low.clone().scale(scale.x, scale.y, scale.z).translate(offset.x, offset.y, offset.z)
}

function view(source: THREE.BufferGeometry, count: number, value: number) {
  const geometry = new THREE.BufferGeometry()
  for (const [key, attr] of Object.entries(source.attributes)) geometry.setAttribute(key, attr)
  geometry.setIndex(source.index)
  const fade = new THREE.InstancedBufferAttribute(new Float32Array([value]), 1, false, Math.max(1, count))
  geometry.setAttribute('aFade', fade)
  return { geometry, fade }
}

/** Fixed scenic courses cull entire sectors. Ease their trees in over
 * the outer 80 metres without adding a single draw. */
export function treeCoverage(mesh: THREE.InstancedMesh) {
  const { geometry, fade } = view(mesh.geometry, mesh.count, 1)
  mesh.geometry = geometry
  mesh.addEventListener('dispose', () => geometry.dispose())
  return (remaining: number) => {
    const share = Math.fround(Math.max(0, Math.min(1, remaining / 80)))
    if (share === fade.getX(0)) return
    fade.setX(0, share)
    fade.needsUpdate = true
  }
}

/** One shared fade value for a stand. The two geometries use complementary
 * coverage in lodFade. Both draw only inside the transition band. */
export function treeTransition(mesh: THREE.InstancedMesh, silhouette: THREE.BufferGeometry, near: number, far: number) {
  const full = view(mesh.geometry, mesh.count, 1)
  const low = view(silhouette, mesh.count, -2)
  mesh.geometry = full.geometry
  // Use the same positions, clearances and live season colours in both
  // passes. The parent owns the shadow and controls visibility for both.
  const twin = new THREE.InstancedMesh(low.geometry, mesh.material, 0)
  twin.instanceMatrix = mesh.instanceMatrix
  twin.instanceColor = mesh.instanceColor
  twin.count = mesh.count
  twin.boundingSphere = mesh.boundingSphere
  twin.visible = false
  twin.userData.swept = true
  mesh.add(twin)
  mesh.addEventListener('dispose', () => {
    mesh.remove(twin)
    twin.dispose()
    full.geometry.dispose()
    low.geometry.dispose()
  })

  let last = 1
  return (distance: number) => {
    const share = Math.fround(Math.max(0, Math.min(1, (far - distance) / (far - near))))
    if (share === last) return
    last = share
    twin.visible = share > 0 && share < 1
    twin.receiveShadow = mesh.receiveShadow
    mesh.geometry = share > 0 ? full.geometry : low.geometry
    full.fade.setX(0, share)
    low.fade.setX(0, share - 2)
    full.fade.needsUpdate = true
    low.fade.needsUpdate = true
  }
}

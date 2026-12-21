// World v2 (J13b): an R0 cell's terrain and road meshes drawn as k x k parts, so the frustum drops the parts behind and beside the
// rider. A cell is ~1.8 km a side and one mesh: as soon as a corner of it was in view the whole cell was drawn (Tibidabo km 4.5:
// 251k drawn triangles of terrain and roads; split 2 x 2, 135k; measured with the render tool's split simulation).
//
// The parts share the full geometry's attributes (one copy of the vertices, a repaint of the colours reaches every part); each has
// its own index and bounding sphere. The full mesh stays in the group, on a layer no camera draws (CULL_LAYER): the probes, the
// raycasts and the triangle counts keep reading it as they did. tri-count.ts skips the parts (`userData.cullPart`).
import * as THREE from 'three'

/** Parts per side */
export const CULL_SPLIT = 2
/** The layer the full mesh moves to: no camera enables it */
export const CULL_LAYER = 7

/** Bucket the triangles of an indexed geometry by centroid into k x k parts over its xz extent: per part, the triangle indices */
export function cullBuckets(position: ArrayLike<number>, index: ArrayLike<number>, k = CULL_SPLIT): number[][] {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 0; i < index.length; i++) {
    const v = index[i] * 3
    const x = position[v]
    const z = position[v + 2]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  const out: number[][] = Array.from({ length: k * k }, () => [])
  const sx = k / (maxX - minX || 1)
  const sz = k / (maxZ - minZ || 1)
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = index[t] * 3
    const b = index[t + 1] * 3
    const c = index[t + 2] * 3
    const cx = (position[a] + position[b] + position[c]) / 3
    const cz = (position[a + 2] + position[b + 2] + position[c + 2]) / 3
    const bx = Math.min(k - 1, Math.max(0, Math.floor((cx - minX) * sx)))
    const bz = Math.min(k - 1, Math.max(0, Math.floor((cz - minZ) * sz)))
    out[bz * k + bx].push(t)
  }
  return out
}

/** The sphere around the vertices a part's triangles use (THREE's computeBoundingSphere would take the whole shared attribute) */
export function partSphere(position: ArrayLike<number>, index: ArrayLike<number>, tris: readonly number[]): THREE.Sphere {
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (const t of tris) for (let j = 0; j < 3; j++) box.expandByPoint(v.fromArray(position as number[], index[t + j] * 3))
  const centre = box.getCenter(new THREE.Vector3())
  let r2 = 0
  for (const t of tris) for (let j = 0; j < 3; j++) r2 = Math.max(r2, centre.distanceToSquared(v.fromArray(position as number[], index[t + j] * 3)))
  return new THREE.Sphere(centre, Math.sqrt(r2))
}

/**
 * Split `mesh` (indexed) into parts added beside it in its parent; the full mesh moves to CULL_LAYER. Returns the parts (none when
 * the mesh is not indexed or has fewer than `minTris` triangles: it is left as it is)
 */
export function splitForCulling(mesh: THREE.Mesh, k = CULL_SPLIT, minTris = 2000): THREE.Mesh[] {
  const g = mesh.geometry
  const idx = g.getIndex()
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!idx || !pos || idx.count / 3 < minTris || !mesh.parent) return []
  const ia = idx.array
  const pa = pos.array
  const parts: THREE.Mesh[] = []
  for (const tris of cullBuckets(pa, ia, k)) {
    if (!tris.length) continue
    const sub = new THREE.BufferGeometry()
    for (const [name, attr] of Object.entries(g.attributes)) sub.setAttribute(name, attr)
    const arr = ia instanceof Uint16Array ? new Uint16Array(tris.length * 3) : new Uint32Array(tris.length * 3)
    let o = 0
    for (const t of tris) {
      arr[o++] = ia[t]
      arr[o++] = ia[t + 1]
      arr[o++] = ia[t + 2]
    }
    sub.setIndex(new THREE.BufferAttribute(arr, 1))
    sub.boundingSphere = partSphere(pa, ia, tris)
    const m = new THREE.Mesh(sub, mesh.material)
    m.matrixAutoUpdate = false
    m.matrix.copy(mesh.matrix)
    m.matrixWorld.copy(mesh.matrixWorld)
    m.renderOrder = mesh.renderOrder
    m.castShadow = mesh.castShadow
    m.receiveShadow = mesh.receiveShadow
    m.name = mesh.name
    m.userData = { ...mesh.userData, cullPart: true }
    mesh.parent.add(m)
    parts.push(m)
  }
  mesh.layers.set(CULL_LAYER)
  mesh.userData.cullParts = parts.length
  return parts
}

// World v2 (J13b): a merged dressing mesh (houses, furniture, props) re-cut into sectors, each with its own bounding sphere
// (lib/world-v2/sectors.ts). Non-indexed meshes are sliced into new geometries (the original is freed); indexed ones share the
// vertex attributes and get their own index per sector.
import * as THREE from 'three'
import { bucketTriangles } from '../v2/sectors'

/** Meshes under this many triangles are left whole */
const MIN_TRIS = 600

/** The sectors of `mesh` as meshes added beside it in its parent; the original leaves the parent. Returns the parts (none: left as it is) */
export function sectorizeMesh(mesh: THREE.Mesh, size: number, minTris = MIN_TRIS): THREE.Mesh[] {
  const g = mesh.geometry
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined
  const idx = g.getIndex()
  const parent = mesh.parent
  if (!pos || !parent || (mesh as THREE.InstancedMesh).isInstancedMesh) return []
  const total = idx ? idx.count / 3 : pos.count / 3
  if (total < minTris) return []
  const buckets = bucketTriangles(pos.array, idx ? idx.array : null, size)
  if (buckets.length < 2) return []
  const parts: THREE.Mesh[] = []
  for (const tris of buckets) {
    const sub = new THREE.BufferGeometry()
    if (idx) {
      for (const [name, attr] of Object.entries(g.attributes)) sub.setAttribute(name, attr)
      const arr = idx.array instanceof Uint16Array ? new Uint16Array(tris.length * 3) : new Uint32Array(tris.length * 3)
      let o = 0
      for (const t of tris) {
        arr[o++] = idx.array[3 * t]
        arr[o++] = idx.array[3 * t + 1]
        arr[o++] = idx.array[3 * t + 2]
      }
      sub.setIndex(new THREE.BufferAttribute(arr, 1))
    } else {
      for (const [name, attr] of Object.entries(g.attributes)) {
        const a = attr as THREE.BufferAttribute
        const per = a.itemSize * 3
        const out = new (a.array.constructor as new (n: number) => Float32Array)(tris.length * per)
        let o = 0
        for (const t of tris) {
          out.set(a.array.subarray(t * per, t * per + per), o)
          o += per
        }
        sub.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize, a.normalized))
      }
    }
    sub.computeBoundingSphere()
    const m = new THREE.Mesh(sub, mesh.material)
    m.matrixAutoUpdate = false
    m.matrix.copy(mesh.matrix)
    m.matrixWorld.copy(mesh.matrixWorld)
    m.renderOrder = mesh.renderOrder
    m.castShadow = mesh.castShadow
    m.receiveShadow = mesh.receiveShadow
    m.frustumCulled = mesh.frustumCulled
    m.name = mesh.name
    m.userData = { ...mesh.userData, sector: true }
    parent.add(m)
    parts.push(m)
  }
  mesh.removeFromParent()
  if (!idx) g.dispose()
  return parts
}

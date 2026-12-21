import type * as THREE from 'three'

/** Triangles of a mesh tree as drawn: indexed or not, times the instances (hidden meshes count nothing; the culling parts of a split
 * mesh are views of the full one, which is counted: cull-split.ts) */
export function meshTris(root: THREE.Object3D): number {
  let n = 0
  root.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh || !o.visible || !m.geometry || o.userData.cullPart) return
    // The draw range counts (the building LOD's index draws only part of it)
    const per = Math.min(m.geometry.index ? m.geometry.index.count : (m.geometry.getAttribute('position')?.count ?? 0), m.geometry.drawRange.count) / 3
    n += per * ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1)
  })
  return n
}

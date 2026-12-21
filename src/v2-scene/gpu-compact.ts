// P3: GPU memory per cell. Two buffers the renderer uploaded in full for nothing:
//  - a 32-bit index on a geometry of fewer than 65536 vertices (the far ground and the horizon ring): the same indices as 16-bit
//    halve the buffer, and WebGL draws the same triangles from them
//  - the tree cards' normal attribute: every vertex of every card gets (0, 1, 0), so one attribute object serves every card
//    mesh (three uploads a buffer per attribute object, not per geometry); a mesh with fewer vertices reads its first ones
// No value changes, so no pixel does. Kill switch: ?w3dgpu=off or ?w3dperf=off (engineDebug().gpuOff).
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'

/** Re-type a 32-bit index as 16-bit when every vertex number fits. Returns whether it changed the index */
export function compactIndex(geo: THREE.BufferGeometry): boolean {
  if (engineDebug().gpuOff) return false
  const idx = geo.index
  const pos = geo.getAttribute('position')
  if (!idx || !pos || !(idx.array instanceof Uint32Array) || pos.count > 65536) return false
  geo.setIndex(new THREE.BufferAttribute(Uint16Array.from(idx.array), 1))
  return true
}

let UP: THREE.BufferAttribute | null = null

/** A normal attribute of `floats` floats, all (0, 1, 0), shared by every caller (grown, never shrunk, when a bigger one asks) */
export function upNormals(floats: number): THREE.BufferAttribute {
  if (engineDebug().gpuOff) return upNormalsOwn(floats)
  if (!UP || UP.array.length < floats) UP = upNormalsOwn(Math.max(floats, Math.ceil(floats * 1.25)))
  return UP
}

function upNormalsOwn(floats: number): THREE.BufferAttribute {
  const nor = new Float32Array(floats)
  for (let i = 1; i < nor.length; i += 3) nor[i] = 1
  return new THREE.BufferAttribute(nor, 3)
}

/** Test hook: forget the shared attribute */
export function resetUpNormals(): void {
  UP = null
}

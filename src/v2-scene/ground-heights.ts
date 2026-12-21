// The terrain and carriageway meshes are static in X/Z. Build conservative
// bounds in index order as the cell streams. Height checks still intersect
// the actual triangles, including every deck of an overpass.
import * as THREE from 'three'
import { GroundRay, RAY_TOP_M } from '../engine/ground-ray'
import { pause, type Steps } from '../shared/steps'

const BLOCK = 32 * 3
const blocks = new WeakMap<THREE.BufferGeometry, {
  bounds: Float64Array
  position: THREE.BufferAttribute
  index: THREE.BufferAttribute
  indexVersion: number
  positionVersion: number
}>()

export function* indexGroundMesh(mesh: THREE.Mesh): Steps<void> {
  const geo = mesh.geometry
  const p = geo.getAttribute('position')
  const idx = geo.index
  if (!(p instanceof THREE.BufferAttribute) || !idx || idx.count < BLOCK) return
  const bounds = new Float64Array(4 * Math.ceil(idx.count / BLOCK))
  for (let start = 0, k = 0; start < idx.count; start += BLOCK, k += 4) {
    if (pause(k, 128)) yield
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    const end = Math.min(start + BLOCK, idx.count)
    for (let i = start; i < end; i++) {
      const v = idx.getX(i)
      const x = p.getX(v), z = p.getZ(v)
      x0 = Math.min(x0, x)
      z0 = Math.min(z0, z)
      x1 = Math.max(x1, x)
      z1 = Math.max(z1, z)
    }
    bounds[k] = x0
    bounds[k + 1] = z0
    bounds[k + 2] = x1
    bounds[k + 3] = z1
  }
  blocks.set(geo, { bounds, position: p, index: idx, positionVersion: p.version, indexVersion: idx.version })
}

const identity = new THREE.Matrix4()
const down = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3()

/** Highest surface first. Non-cell or changed geometry takes the normal Three path. */
export function groundHeights(ray: GroundRay, mesh: THREE.Mesh, x: number, z: number): number[] {
  const g = mesh.geometry
  const data = blocks.get(g)
  const mat = mesh.material
  if (!data || Array.isArray(mat) || !mesh.matrixWorld.equals(identity)
    || data.index !== g.index || data.indexVersion !== data.index.version
    || data.position !== g.getAttribute('position') || data.positionVersion !== data.position.version
    || g.drawRange.start || g.drawRange.count !== Infinity || mesh.morphTargetInfluences?.length) {
    return ray.hits(mesh, x, z).map(h => h.point.y)
  }
  const { bounds, index } = data
  down.origin.set(x, RAY_TOP_M, z)
  const heights: number[] = []
  for (let k = 0, start = 0; k < bounds.length; k += 4, start += BLOCK) {
    if (x < bounds[k] || z < bounds[k + 1] || x > bounds[k + 2] || z > bounds[k + 3]) continue
    const end = Math.min(start + BLOCK, index.count)
    for (let i = start; i < end; i += 3) {
      // Neighbouring indices on triangulated terrain can be kilometres
      // apart. Reject individual triangles before fetching 3D positions.
      const ia = index.getX(i), ib = index.getX(i + 1), ic = index.getX(i + 2)
      const p = data.position
      const ax = p.getX(ia), bx = p.getX(ib), cx = p.getX(ic)
      if ((x < ax && x < bx && x < cx) || (x > ax && x > bx && x > cx)) continue
      const az = p.getZ(ia), bz = p.getZ(ib), cz = p.getZ(ic)
      if ((z < az && z < bz && z < cz) || (z > az && z > bz && z > cz)) continue
      mesh.getVertexPosition(ia, a)
      mesh.getVertexPosition(ib, b)
      mesh.getVertexPosition(ic, c)
      const point = mat.side === THREE.BackSide
        ? down.intersectTriangle(c, b, a, true, hit)
        : down.intersectTriangle(a, b, c, mat.side !== THREE.DoubleSide, hit)
      if (point) heights.push(point.y)
    }
  }
  return heights.sort((u, v) => v - u)
}

/** The surface of the rider's deck. Reject overhead bridges and roads
 * on another switchback even when they share the same horizontal point. */
export function deckHeight(heights: readonly number[], expected: number): number {
  // At a junction the topmost overlapping strip is the visible one.
  // Keep the height window so a flyover cannot lift a rider beneath it.
  for (const y of heights) if (Math.abs(y - expected) < .55) return y
  return NaN
}

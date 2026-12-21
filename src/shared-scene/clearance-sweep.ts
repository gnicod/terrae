// The road-clearance guard (lib/world3d/road-clearance.ts) over a built chunk: every mesh under
// the chunk's group is checked, vertex by vertex, except what belongs on the road by design (the
// road and its paint, the terrain, water, bridges, tunnels and galleries, rails at level
// crossings, roundabout islands: `userData.roadOk`). An instance with a vertex in a carriageway's
// way is dropped (scaled to nothing); in a merged mesh the triangles touching such a vertex
// collapse. Every hit is counted with its kind and place: development and e2e read the count
// (it must stay 0: the builders keep clear on their own; this is the net under them).

import * as THREE from 'three'
import { spanBlocked, type RoadClearance } from '../shared/road-clearance'
import { runSync, type Steps } from '../shared/steps'

export interface ClearanceViolation {
  /** What it is (userData.kind, else the mesh or geometry name) */
  kind: string
  x: number
  y: number
  z: number
  on: 'route' | 'side'
  /** Metres along our route (side: along the side road) */
  s: number
  /** How deep into the corridor */
  by: number
}

export interface SweepResult {
  /** Instances and merged meshes looked at */
  checked: number
  /** The worst offending instances and merged-mesh pieces (at most `keep`) */
  violations: ClearanceViolation[]
  /** Offending instances and merged meshes found (each counted once) */
  count: number
  /** Instances and triangles dropped */
  dropped: number
}

const V = new THREE.Vector3()
const M = new THREE.Matrix4()
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0)

/** Meshes to check under `root`: subtrees marked roadOk are skipped whole */
function meshesUnder(root: THREE.Object3D, out: THREE.Mesh[] = []): THREE.Mesh[] {
  if (root.userData.roadOk || root.userData.swept) return out
  if ((root as THREE.Mesh).isMesh) out.push(root as THREE.Mesh)
  for (const c of root.children) meshesUnder(c, out)
  return out
}

export function sweepClearance(root: THREE.Object3D, rc: RoadClearance, keep = 40): SweepResult {
  return runSync(sweepClearanceSteps(root, rc, keep))
}

/** sweepClearance in steps (a yield every few thousand vertices); meshes swept once are marked and skipped next time */
export function* sweepClearanceSteps(root: THREE.Object3D, rc: RoadClearance, keep = 40): Steps<SweepResult> {
  // Other cells can run between yields. Keep the transform that spans
  // a pause local to this sweep, including for large instanced meshes.
  const W = new THREE.Matrix4()
  const res: SweepResult = { checked: 0, violations: [], count: 0, dropped: 0 }
  const note = (v: ClearanceViolation) => {
    res.count++
    res.violations.push(v)
    if (res.violations.length > keep * 2) {
      res.violations.sort((a, b) => b.by - a.by)
      res.violations.length = keep
    }
  }
  root.updateMatrixWorld(true)
  // Work done since the last pause (vertices tested, instances looked at)
  let work = 0
  const tired = (n: number) => {
    work += n
    if (work < 1536) return false
    work = 0
    return true
  }
  for (const mesh of meshesUnder(root)) {
    const g = mesh.geometry as THREE.BufferGeometry | undefined
    const pos = g?.getAttribute('position') as THREE.BufferAttribute | undefined
    if (!g || !pos || pos.count === 0) continue
    // Edge furniture (userData.edge): it stands at the road's edge by design, only the asphalt counts
    const edge = !!mesh.userData.edge
    // Houses (userData.sideSlack): a front may touch a street's edge, only deeper counts
    const slack = Number(mesh.userData.sideSlack ?? 0)
    const kind = (mesh.userData.kind as string | undefined) || mesh.name || g.name || ((mesh as THREE.InstancedMesh).isInstancedMesh ? 'instanced' : 'mesh')
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      const im = mesh as THREE.InstancedMesh
      if (!g.boundingSphere) g.computeBoundingSphere()
      const R = g.boundingSphere ? g.boundingSphere.radius + g.boundingSphere.center.length() : 10
      let changed = false
      for (let i = 0; i < im.count; i++) {
        if (tired(1)) yield
        im.getMatrixAt(i, M)
        W.multiplyMatrices(im.matrixWorld, M)
        const e = W.elements
        const sc = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]))
        if (sc === 0) continue
        res.checked++
        if (!rc.near(e[12], e[14], R * sc)) continue
        for (let v = 0; v < pos.count; v++) {
          if (tired(1)) yield
          V.fromBufferAttribute(pos, v).applyMatrix4(W)
          const h = rc.hit(V.x, V.y, V.z, edge, slack)
          if (!h) continue
          note({ kind, x: V.x, y: V.y, z: V.z, on: h.on, s: h.s, by: h.by })
          im.setMatrixAt(i, ZERO)
          changed = true
          res.dropped++
          break
        }
      }
      if (changed) im.instanceMatrix.needsUpdate = true
      mesh.userData.swept = true
      continue
    }
    res.checked++
    // A merged mesh: collapse the triangles touching a vertex in the way, or whose long edges/centroid bridge across the road
    const bad = new Uint8Array(pos.count)
    const wx = new Float32Array(pos.count)
    const wy = new Float32Array(pos.count)
    const wz = new Float32Array(pos.count)
    let first: ClearanceViolation | null = null
    for (let v = 0; v < pos.count; v++) {
      if (tired(1)) yield
      V.fromBufferAttribute(pos, v).applyMatrix4(mesh.matrixWorld)
      wx[v] = V.x
      wy[v] = V.y
      wz[v] = V.z
      if (!rc.near(V.x, V.z, 0)) continue
      const h = rc.hit(V.x, V.y, V.z, edge, slack)
      if (!h) continue
      bad[v] = 1
      if (!first || h.by > first.by) first = { kind, x: V.x, y: V.y, z: V.z, on: h.on, s: h.s, by: h.by }
    }
    const blocked = (x: number, y: number, z: number) => {
      const h = rc.hit(x, y, z, edge, slack)
      if (!h) return false
      if (!first || h.by > first.by) first = { kind, x, y, z, on: h.on, s: h.s, by: h.by }
      return true
    }
    const spanHit = (a: number, b: number, c: number) =>
      spanBlocked(wx[a], wy[a], wz[a], wx[b], wy[b], wz[b], wx[c], wy[c], wz[c], blocked, rc)
    const idx = g.getIndex()
    let collapsed = 0
    if (idx) {
      const a = idx.array as Uint16Array | Uint32Array
      for (let t = 0; t + 2 < a.length; t += 3) {
        if (tired(6)) yield
        const i0 = a[t], i1 = a[t + 1], i2 = a[t + 2]
        if (bad[i0] || bad[i1] || bad[i2] || spanHit(i0, i1, i2)) {
          a[t + 1] = i0
          a[t + 2] = i0
          collapsed++
        }
      }
      if (collapsed > 0) idx.needsUpdate = true
    } else {
      for (let t = 0; t + 2 < pos.count; t += 3) {
        if (tired(6)) yield
        if (bad[t] || bad[t + 1] || bad[t + 2] || spanHit(t, t + 1, t + 2)) {
          pos.setXYZ(t + 1, pos.getX(t), pos.getY(t), pos.getZ(t))
          pos.setXYZ(t + 2, pos.getX(t), pos.getY(t), pos.getZ(t))
          collapsed++
        }
      }
      if (collapsed > 0) pos.needsUpdate = true
    }
    mesh.userData.swept = true
    if (!first) continue
    note(first)
    res.dropped += collapsed
  }
  res.violations.sort((a, b) => b.by - a.by)
  if (res.violations.length > keep) res.violations.length = keep
  return res
}

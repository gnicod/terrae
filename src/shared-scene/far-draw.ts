import * as THREE from 'three'
import { EARTH_R_REFRACTED_M } from '../shared/horizon'
import type { Steps } from '../shared/steps'

export const SINK_UNDER_NEAR_M = 28
const SIDE = 16
const MAX_DRAWS = 4
const BATCH = 1024

// Order the inner and outer squares separately by bearing. A rider sees
// one continuous arc of each, so four ranges can cover both arcs even
// when they cross the wrap. Sort the 256 slots once, never per triangle.
function sweepOrder() {
  const half = SIDE / 2
  const slots = Array.from({ length: SIDE * SIDE }, (_, index) => {
    const x = index % SIDE + .5 - half
    const z = Math.floor(index / SIDE) + .5 - half
    const outer = Math.max(Math.abs(x), Math.abs(z)) >= half / 2
    return { index, angle: Math.atan2(x, z) + (outer ? 2 * Math.PI : 0) }
  })
  slots.sort((a, b) => a.angle - b.angle)
  const order = new Uint8Array(slots.length)
  slots.forEach((s, i) => { order[s.index] = i })
  return order
}

const ORDER = sweepOrder()
const bin = (v: number) => Math.max(0, Math.min(SIDE - 1, Math.floor(v)))

interface Patch {
  box: THREE.Box3
  floor: number
  start: number
  count: number
}

/** Far ground, sea, peaks and horizon are world-space meshes. Their shader
 * can sink a vertex below the near terrain and bends the Earth away from
 * the eye. Include both displacements before testing the six view planes. */
export function* farPatches(geo: THREE.BufferGeometry): Steps<Patch[]> {
  const pos = geo.getAttribute('position')
  const low = geo.getAttribute('aLow')
  const index = geo.index
  if (!index || !pos || index.count < 4096 * 3 || geo.groups.length) return []
  const src = index.array
  const p = pos.array
  const v = new THREE.Vector3()
  const bounds = new THREE.Box3()
  for (let i = 0; i < pos.count; i++) {
    if (i % BATCH === 0) yield
    bounds.expandByPoint(v.fromBufferAttribute(pos, i))
  }
  const sx = SIDE / (bounds.max.x - bounds.min.x || 1) / 3
  const sz = SIDE / (bounds.max.z - bounds.min.z || 1) / 3
  const patches = Array.from({ length: SIDE * SIDE }, () => ({
    box: new THREE.Box3(), floor: Infinity, start: 0, count: 0,
  }))
  const ids = new Uint8Array(index.count / 3)
  for (let i = 0; i < src.length; i += 3) {
    if (i % (BATCH * 3) === 0) yield
    const a = 3 * src[i], b = 3 * src[i + 1], c = 3 * src[i + 2]
    const x = (p[a] + p[b] + p[c] - 3 * bounds.min.x) * sx
    const z = (p[a + 2] + p[b + 2] + p[c + 2] - 3 * bounds.min.z) * sz
    const id = ORDER[bin(z) * SIDE + bin(x)]
    ids[i / 3] = id
    const patch = patches[id]
    patch.count += 3
    for (let k = i; k < i + 3; k++) {
      const j = src[k]
      patch.box.expandByPoint(v.fromBufferAttribute(pos, j))
      if (low) patch.floor = Math.min(patch.floor, low.getX(j) - SINK_UNDER_NEAR_M)
    }
  }
  let offset = 0
  for (const patch of patches) {
    patch.start = offset
    offset += patch.count
    patch.count = 0
    patch.floor = Math.min(patch.floor, patch.box.min.y)
    patch.box.expandByScalar(1)
  }
  const dst = src instanceof Uint16Array ? new Uint16Array(src.length) : new Uint32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    if (i % (BATCH * 3) === 0) yield
    const patch = patches[ids[i / 3]]
    const j = patch.start + patch.count
    dst[j] = src[i]
    dst[j + 1] = src[i + 1]
    dst[j + 2] = src[i + 2]
    patch.count += 3
  }
  geo.setIndex(new THREE.BufferAttribute(dst, 1))
  return patches.filter(p => p.count)
}

/** Reuse the same groups each frame. Bridge the smallest invisible gaps if
 * needed to bound draw calls, keeping every potentially visible triangle. */
export function farDraw(geo: THREE.BufferGeometry, patches: Patch[]) {
  const pool = patches.map(() => ({ start: 0, count: 0, materialIndex: 0 }))
  const update = (view: THREE.Frustum, eye: THREE.Vector3) => {
    const groups = geo.groups
    groups.length = 0
    let end = -1
    for (const patch of patches) {
      const { box, start, count, floor } = patch
      const dx = Math.max(Math.abs(box.min.x - eye.x), Math.abs(box.max.x - eye.x))
      const dz = Math.max(Math.abs(box.min.z - eye.z), Math.abs(box.max.z - eye.z))
      box.min.y = floor - 1 - (dx * dx + dz * dz) / (2 * EARTH_R_REFRACTED_M)
      if (!view.intersectsBox(box)) continue
      if (start === end) groups[groups.length - 1].count += count
      else {
        const range = pool[groups.length]
        range.start = start
        range.count = count
        groups.push(range)
      }
      end = start + count
    }
    while (groups.length > MAX_DRAWS) {
      let best = 1, gap = Infinity
      for (let i = 1; i < groups.length; i++) {
        const prev = groups[i - 1]
        const d = groups[i].start - prev.start - prev.count
        if (d < gap) {
          gap = d
          best = i
        }
      }
      const left = groups[best - 1]
      left.count = groups[best].start + groups[best].count - left.start
      for (let i = best; i + 1 < groups.length; i++) groups[i] = groups[i + 1]
      groups.length--
    }
    let indices = 0
    for (const g of groups) indices += g.count
    return indices / 3
  }
  return { update, groups: geo.groups, total: geo.index!.count / 3 }
}

import * as THREE from 'three'

/** Ranges in the non-indexed life mesh, in vertex order. Only short
 * plants and stones are eligible. Everything between ranges stays drawn. */
export interface VergeRange {
  start: number
  end: number
  x: number
  z: number
  visible: boolean
}

export function vergeRange(ranges: VergeRange[], x: number, z: number, start: number, end: number) {
  const last = ranges[ranges.length - 1]
  // Keep the pieces of one plant and its neighbours together.
  if (last && last.end === start && (last.x - x) ** 2 + (last.z - z) ** 2 < 18 ** 2) {
    last.end = end
  } else ranges.push({ start, end, x, z, visible: true })
}

/** One draw per cell. Change the index only when a patch crosses a
 * visibility boundary. Allocate it after the initial clearance sweep
 * so collapsed triangles can never reappear on a return trip. */
export function cullVerge(mesh: THREE.Mesh, ranges: VergeRange[]) {
  const g = mesh.geometry
  const count = g.getAttribute('position').count
  const eligible = ranges.reduce((sum, r) => sum + r.end - r.start, 0)
  if (eligible < 900 || g.index) return
  let lastX = Infinity
  let lastZ = Infinity
  let backX = 0, backZ = 0
  let index: THREE.BufferAttribute | undefined
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    const e = camera.matrixWorld.elements
    const x = e[12], z = e[14]
    if ((lastX - x) ** 2 + (lastZ - z) ** 2 < 6 ** 2 &&
      (backX - e[8]) ** 2 + (backZ - e[10]) ** 2 < .02) return
    backX = e[8]
    backZ = e[10]
    lastX = x
    lastZ = z
    let changed = false
    for (const r of ranges) {
      // Camera +Z points backwards. Allow for the whole patch, a
      // skipped 6 m update and a wide turn before clipping the rear.
      const dx = r.x - x, dz = r.z - z
      const show = dx * dx + dz * dz <= (r.visible ? 224 ** 2 : 196 ** 2)
        && dx * backX + dz * backZ < (r.visible ? 72 : 60)
      if (show !== r.visible) {
        changed = true
        r.visible = show
      }
    }
    if (!changed) return
    if (!index) {
      const ids = count < 65535 ? new Uint16Array(count) : new Uint32Array(count)
      index = new THREE.BufferAttribute(ids, 1).setUsage(THREE.DynamicDrawUsage)
      g.setIndex(index)
    }
    const ids = index.array
    let from = 0
    let n = 0
    for (const r of ranges) {
      if (r.visible) continue
      while (from < r.start) ids[n++] = from++
      from = r.end
    }
    while (from < count) ids[n++] = from++
    g.setDrawRange(0, n)
    index.clearUpdateRanges()
    if (n > 0) index.addUpdateRange(0, n)
    index.needsUpdate = true
  }
}

import type { BufferGeometry } from 'three'
import { BIKE_FRONT_WHEEL_M as FRONT, BIKE_REAR_WHEEL_M as REAR } from '../shared/route-track'

export type RoadHeight = (x: number, z: number, approximateY: number) => number | undefined

/** Index only the actual carriageway triangles. Read the shared vertex
 * buffers so the contact surface always includes the bank, rounded bends
 * and junction fan. Select the nearest deck by height at an overpass. */
export function roadHeight(geometry: BufferGeometry, dx = 0, dy = 0, dz = 0): RoadHeight {
  const pos = geometry.getAttribute('position').array
  const road = geometry.getAttribute('aRoad').array
  const indices = geometry.index!.array
  const size = 16
  const cells = new Map<number, number[]>()
  for (let k = 0; k < indices.length; k += 3) {
    const a = 3 * indices[k]
    const b = 3 * indices[k + 1]
    const c = 3 * indices[k + 2]
    if (road[a + 2] <= 0 || road[b + 2] <= 0 || road[c + 2] <= 0) continue
    const x0 = Math.floor(Math.min(pos[a], pos[b], pos[c]) / size)
    const x1 = Math.floor(Math.max(pos[a], pos[b], pos[c]) / size)
    const z0 = Math.floor(Math.min(pos[a + 2], pos[b + 2], pos[c + 2]) / size)
    const z1 = Math.floor(Math.max(pos[a + 2], pos[b + 2], pos[c + 2]) / size)
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const key = ix * 65536 + iz
      let list = cells.get(key)
      if (!list) cells.set(key, (list = []))
      list.push(k)
    }
  }
  return (x, z, y) => {
    x -= dx
    z -= dz
    const list = cells.get(Math.floor(x / size) * 65536 + Math.floor(z / size))
    if (!list) return
    let best: number | undefined
    for (const k of list) {
      const a = 3 * indices[k]
      const b = 3 * indices[k + 1]
      const c = 3 * indices[k + 2]
      const bx = pos[b] - pos[a]
      const bz = pos[b + 2] - pos[a + 2]
      const cx = pos[c] - pos[a]
      const cz = pos[c + 2] - pos[a + 2]
      const det = bx * cz - bz * cx
      if (Math.abs(det) < 1e-8) continue
      const u = ((x - pos[a]) * cz - (z - pos[a + 2]) * cx) / det
      const v = ((z - pos[a + 2]) * bx - (x - pos[a]) * bz) / det
      if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue
      const h = dy + pos[a + 1] * (1 - u - v) + pos[b + 1] * u + pos[c + 1] * v
      if (best === undefined || Math.abs(h - y) < Math.abs(best - y)) best = h
    }
    return best
  }
}

/** Resolve the tyre chord at the rider's actual lane. Never feed these
 * visual corrections into the elevation profile or trainer. */
export function wheelContact(height: RoadHeight, x: number, z: number, tx: number, tz: number, y: number, pitch: number) {
  const centre = height(x, z, y)
  if (centre === undefined) return
  const c = Math.cos(pitch)
  const front = height(x + tx * FRONT * c, z + tz * FRONT * c, y)
  const rear = height(x - tx * REAR * c, z - tz * REAR * c, y)
  if (front === undefined || rear === undefined) return
  const slope = (front - rear) / ((FRONT + REAR) * c)
  const angle = Math.atan(slope)
  return {
    y: Math.max(centre, front - FRONT * Math.sin(angle), rear + REAR * Math.sin(angle)),
    pitch: angle,
  }
}

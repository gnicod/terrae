import { riverFlow } from './water'
import type { RiverRun } from '../v2/water-carve'

export interface LifePart {
  template: Float32Array
  matrix: number[]
  attrs: number[]
}

export function lifeMesh(parts: LifePart[]) {
  const size = parts.reduce((n, p) => n + p.template.length, 0)
  const position = new Float32Array(size), normal = new Float32Array(size)
  const color = new Float32Array(size), axis = new Float32Array(size), pivot = new Float32Array(size)
  const mask = new Uint8Array(size / 3), anim = new Float32Array(mask.length * 4)
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let j = 0
  for (const { template: t, matrix: m, attrs } of parts) {
    for (let i = 0; i < t.length; i += 3, j += 3) {
      const x = t[i], y = t[i + 1], z = t[i + 2]
      for (let k = 0; k < 3; k++) {
        position[j + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]
        color[j + k] = attrs[k]
        pivot[j + k] = attrs[k + 7]
        axis[j + k] = attrs[k + 10]
      }
      minX = Math.min(minX, position[j])
      maxX = Math.max(maxX, position[j])
      minY = Math.min(minY, position[j + 1])
      maxY = Math.max(maxY, position[j + 1])
      minZ = Math.min(minZ, position[j + 2])
      maxZ = Math.max(maxZ, position[j + 2])
      mask[j / 3] = attrs[13]
      for (let k = 0; k < 4; k++) anim[j / 3 * 4 + k] = attrs[k + 3]
    }
  }
  const cx = size ? (minX + maxX) / 2 : 0, cy = size ? (minY + maxY) / 2 : 0, cz = size ? (minZ + maxZ) / 2 : 0
  let radius2 = 0
  for (let i = 0; i < size; i += 9) {
    const ax = position[i + 3] - position[i], ay = position[i + 4] - position[i + 1], az = position[i + 5] - position[i + 2]
    const bx = position[i + 6] - position[i], by = position[i + 7] - position[i + 1], bz = position[i + 8] - position[i + 2]
    const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1)
    for (let k = i; k < i + 9; k += 3) {
      normal[k] = x * scale
      normal[k + 1] = y * scale
      normal[k + 2] = z * scale
      radius2 = Math.max(radius2, (position[k] - cx) ** 2 + (position[k + 1] - cy) ** 2 + (position[k + 2] - cz) ** 2)
    }
  }
  return { position, normal, color, axis, pivot, mask, anim, cx, cy, cz, radius: Math.sqrt(radius2) }
}

export interface RiverInput {
  runs: RiverRun[]
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  paint: boolean
}

export function riverMesh({ runs, bounds, paint }: RiverInput) {
  const P: number[] = [], D: number[] = [], S: number[] = [], W: number[] = []
  const F: number[] = [], C: number[] = [], I: number[] = [], R: number[] = []
  const M = 6
  const inCell = (x: number, z: number) => x >= bounds.minX - M && x <= bounds.maxX + M && z >= bounds.minZ - M && z <= bounds.maxZ + M
  // Rivers: ribbons in flow order, clipped to the cell (+M) by dropping quads whose middle is outside
  for (const r of runs) {
    const n = r.x.length
    const dist: number[] = [0]
    for (let q = 1; q < n; q++) dist.push(dist[q - 1] + Math.hypot(r.x[q] - r.x[q - 1], r.z[q] - r.z[q - 1]))
    const lv = Array.from(r.level)
    const flow = riverFlow(dist, lv)
    let prev = -1
    for (let q = 0; q < n; q++) {
      const a = Math.max(0, q - 1)
      const c = Math.min(n - 1, q + 1)
      const l = Math.hypot(r.x[c] - r.x[a], r.z[c] - r.z[a]) || 1
      const tx = (r.x[c] - r.x[a]) / l
      const tz = (r.z[c] - r.z[a]) / l
      const half = r.half[q]
      const nx = -tz * half
      const nz = tx * half
      const y = r.level[q] + 0.05
      const base = P.length / 3
      P.push(r.x[q] + nx, y, r.z[q] + nz, r.x[q], y, r.z[q], r.x[q] - nx, y, r.z[q] - nz)
      D.push(0, Math.min(5, half * 0.4), 0)
      S.push(0, 0, 0)
      C.push(r.cls ?? 0, r.cls ?? 0, r.cls ?? 0)
      W.push(0, half, 0)
      const vx = tx * flow[q]
      const vz = tz * flow[q]
      F.push(vx, vz, 0, vx, vz, 0, vx, vz, 0)
      if (paint) R.push(0, 1, 0, 1, 0, 1)
      const mine = q > 0 && inCell((r.x[q] + r.x[q - 1]) / 2, (r.z[q] + r.z[q - 1]) / 2)
      if (mine && prev >= 0) I.push(prev, base, prev + 1, prev + 1, base, base + 1, prev + 1, base + 1, prev + 2, prev + 2, base + 1, base + 2)
      prev = base
    }
  }
  return { P: Float32Array.from(P), D: Float32Array.from(D), S: Float32Array.from(S), W: Float32Array.from(W),
    F: Float32Array.from(F), C: Float32Array.from(C), R: Float32Array.from(R), I: Uint32Array.from(I) }
}

export interface SceneryWorker {
  lifeMesh?(parts: LifePart[]): Promise<ReturnType<typeof lifeMesh> | null> | null
  riverMesh?(input: RiverInput): Promise<ReturnType<typeof riverMesh> | null> | null
}

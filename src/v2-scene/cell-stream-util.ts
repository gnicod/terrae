// The cell stream's small helpers (E6: out of cell-stream.ts so the stream could take the plane's rings without growing):
// a group's GPU bytes, freeing a group, and the tick window's percentiles. cell-stream.ts re-exports them.
import type * as THREE from 'three'

/** Ticks the stream's timing windows hold */
export const TICK_WINDOW = 120

/** GPU bytes of one object's geometry (instances included) */
export function objectBytes(o: THREE.Object3D): number {
  let b = 0
  // The culling parts of a split mesh share its attributes (cull-split.ts): each array counts once
  const seen = new Set<object>()
  o.traverse((x) => {
    const m = x as THREE.Mesh
    if (!m.geometry) return
    for (const a of Object.values(m.geometry.attributes)) {
      const arr = (a as THREE.BufferAttribute).array
      if (seen.has(arr)) continue
      seen.add(arr)
      b += arr.byteLength
    }
    if (m.geometry.index) b += m.geometry.index.array.byteLength
    const im = x as THREE.InstancedMesh
    if (im.isInstancedMesh) b += im.instanceMatrix.array.byteLength
  })
  return b
}

/** Free what a cell group owns: geometries, and materials not marked shared */
export function disposeGroup(g: THREE.Object3D): void {
  g.traverse((x) => {
    const m = x as THREE.Mesh
    if (!m.geometry) return
    m.geometry.dispose()
    const mats = Array.isArray(m.material) ? m.material : [m.material]
    for (const mat of mats) if (mat && !mat.userData.shared) mat.dispose()
  })
  g.removeFromParent()
}

/** O5: a tick window's p50 / p95 / max (2 decimals) into one reused object: a reused sort buffer, worked out again only
 *  when the window took a sample, rounded again only when a raw value moved (the numbers are the old summary()'s) */
export class WindowSummary {
  readonly out = { p50: 0, p95: 0, max: 0 }
  private readonly buf = new Float64Array(TICK_WINDOW)
  private seen = -1
  private raw50 = NaN
  private raw95 = NaN
  private rawMax = NaN

  of(v: readonly number[], version: number): { p50: number; p95: number; max: number } {
    if (version === this.seen) return this.out
    this.seen = version
    const n = v.length
    const b = this.buf
    for (let i = 0; i < n; i++) b[i] = v[i]
    b.fill(Infinity, n)
    b.sort()
    const p50 = n ? b[Math.min(n - 1, Math.floor(n * 0.5))] : 0
    const p95 = n ? b[Math.min(n - 1, Math.floor(n * 0.95))] : 0
    const max = n ? b[n - 1] : 0
    if (p50 !== this.raw50) this.out.p50 = +(this.raw50 = p50).toFixed(2)
    if (p95 !== this.raw95) this.out.p95 = +(this.raw95 = p95).toFixed(2)
    if (max !== this.rawMax) this.out.max = +(this.rawMax = max).toFixed(2)
    return this.out
  }
}

import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { SPECIES, SPECIES_ALL, type Species } from '../shared/trees'
import { speciesGeometry, speciesGeometryLow } from '../shared-scene/tree-geometry'

// P16: the far geometry must be a decimated copy of the near one. Silhouette of both in two side views (leaf season: crown and trunk,
// bare season: limbs and trunk), rasterised at 0.25 m; the error is the symmetric difference over the near area.
const CELL = 0.25
const W = 56
const H = 64

function raster(g: THREE.BufferGeometry, view: 'x' | 'z', keep: (k: number) => boolean): Uint8Array {
  const pos = g.getAttribute('position')
  const kind = g.getAttribute('aCrown')
  const img = new Uint8Array(W * H)
  const px = (i: number) => (view === 'x' ? pos.getZ(i) : pos.getX(i))
  for (let t = 0; t < pos.count; t += 3) {
    if (!keep(kind.getX(t))) continue
    const a = [px(t), pos.getY(t)]
    const b = [px(t + 1), pos.getY(t + 1)]
    const c = [px(t + 2), pos.getY(t + 2)]
    const x0 = Math.max(0, Math.floor((Math.min(a[0], b[0], c[0]) + W * CELL / 2) / CELL))
    const x1 = Math.min(W - 1, Math.ceil((Math.max(a[0], b[0], c[0]) + W * CELL / 2) / CELL))
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) / CELL))
    const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1]) / CELL))
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
    if (Math.abs(d) < 1e-9) continue
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const qx = (x + 0.5) * CELL - W * CELL / 2
        const qy = (y + 0.5) * CELL
        const l1 = ((b[1] - c[1]) * (qx - c[0]) + (c[0] - b[0]) * (qy - c[1])) / d
        const l2 = ((c[1] - a[1]) * (qx - c[0]) + (a[0] - c[0]) * (qy - c[1])) / d
        if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) img[y * W + x] = 1
      }
    }
  }
  return img
}

export function silhouetteError(sp: Species): { leaf: number; bare: number } {
  const near = speciesGeometry(sp)
  const far = speciesGeometryLow(sp, SPECIES[sp].needles)
  const err = (keep: (k: number) => boolean) => {
    let diff = 0
    let area = 0
    for (const v of ['x', 'z'] as const) {
      const a = raster(near, v, keep)
      const b = raster(far, v, keep)
      for (let i = 0; i < a.length; i++) {
        area += a[i]
        if (a[i] !== b[i]) diff++
      }
    }
    return area ? diff / area : 0
  }
  const leaf = err((k) => k >= 0)
  const bare = err((k) => k <= 0)
  near.dispose()
  far.dispose()
  return { leaf, bare }
}

describe('P16 far tree geometry', () => {
  it('measures the silhouette error of every species', () => {
    const rows = SPECIES_ALL.map((sp) => {
      const e = silhouetteError(sp)
      const tris = speciesGeometryLow(sp, SPECIES[sp].needles).getAttribute('position').count / 3
      return `${sp} leaf ${e.leaf.toFixed(2)} bare ${e.bare.toFixed(2)} tris ${tris}`
    })
    if (process.env.P16_OUT) appendFileSync(process.env.P16_OUT, rows.join('\n') + '\n')
    expect(rows.length).toBe(SPECIES_ALL.length)
  })
})

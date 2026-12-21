// P11: a live cell as the sound of its place (lib/world-v2/route-scape.ts ScapeCell): the tile's ground raster, the building footprints
// and the cell's water (lake and sea shores, river centre lines). Built once when the cell goes live.
import type { LocalProjection } from '../shared/projection'
import { ShoreIndex, type Seg } from '../shared/water'
import { cellBounds } from '../v2/cells'
import type { ScapeCell } from '../v2/route-scape'
import type { CellData } from './cell-data'
import { rasterCodeAt, type CellWater } from './cell-water'

export function scapeCellOf(d: CellData, cw: CellWater | null, proj: LocalProjection): ScapeCell {
  const bounds = cellBounds(d.cell, proj)
  const raster = d.mvtOk ? d.mvt.raster : null
  const bpts = new Float64Array(d.mvtOk ? d.mvt.buildings.length * 2 : 0)
  if (d.mvtOk) {
    d.mvt.buildings.forEach((b, i) => {
      bpts[2 * i] = b.ring[0][0]
      bpts[2 * i + 1] = b.ring[0][1]
    })
  }
  const bodies = cw?.bodies ?? []
  const sea = bodies.filter((b) => b.sea)
  const riverSegs: Seg[] = []
  for (const r of cw?.rivers ?? []) for (let i = 1; i < r.x.length; i++) riverSegs.push([[r.x[i - 1], r.z[i - 1]], [r.x[i], r.z[i]]])
  const river = riverSegs.length ? new ShoreIndex(riverSegs, 10, 40) : null
  const nearest = (list: typeof bodies, x: number, z: number, r: number) => {
    let best = Infinity
    for (const b of list) {
      const s = b.shape
      if (x < s.minX - r || x > s.maxX + r || z < s.minZ - r || z > s.maxZ + r) continue
      best = Math.min(best, s.shoreDist(x, z, r))
    }
    return best
  }
  return {
    bounds,
    buildings: bpts,
    ground: (x, z) => (raster ? rasterCodeAt(raster, d.cell, proj, x, z) : 0),
    shoreDist: (x, z, r) => nearest(bodies, x, z, r),
    seaDist: (x, z, r) => nearest(sea, x, z, r),
    riverDist: (x, z, r) => (river ? river.dist(x, z, r) : Infinity),
  }
}

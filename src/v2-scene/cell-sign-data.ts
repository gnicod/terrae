// P6/P7: what a live cell tells the route's signs (its places, named peaks and saddles, building points). Out of race-rig.ts
// (E8d): the world reads it for every live cell whether or not a race rig is plugged in.
import type { LocalProjection } from '../shared/projection'
import { buildingPoints, type CellSignData, type PeakIn } from '../v2/route-signs'
import { cellBounds } from '../v2/cells'
import type { CellData } from './cell-data'
import type { WorldExtra } from '../shared-scene/extras-source'

// The projection is fixed for the lifetime of a decoded tile. Turns can
// reuse the footprint array and its spatial index while refreshing peaks.
const footprints = new WeakMap<CellData['mvt']['buildings'], Float64Array>()

/** P6/P7: a live cell's places, named peaks and saddles (the tile's, and OSM's natural=peak|saddle extras), and its building points */
export function cellSignData(c: CellData, proj: LocalProjection, extras: readonly WorldExtra[]): CellSignData {
  const peaks: PeakIn[] = c.mvt.peaks.map((p) => ({ x: p.x, z: p.z, name: p.name, ele: p.ele, cls: p.cls }))
  for (const e of extras) {
    if ((e.kind !== 'saddle' && e.kind !== 'peak') || !e.point || !e.tags.name) continue
    const ele = Number.parseFloat(e.tags.ele ?? '')
    peaks.push({ x: e.point[0], z: e.point[1], name: e.tags.name, ele: Number.isFinite(ele) ? ele : null, cls: e.kind === 'saddle' ? 'saddle' : 'peak' })
  }
  const rings = c.mvt.buildings
  let buildingPts = footprints.get(rings)
  if (!buildingPts) {
    buildingPts = buildingPoints(rings)
    footprints.set(rings, buildingPts)
  }
  return { bounds: cellBounds(c.cell, proj), places: c.mvt.places, peaks, buildingPts }
}

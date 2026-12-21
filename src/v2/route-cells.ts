// World v2 S2b, pure: the cells the route asks near dressing in (its rider runs, and the houses within 120 m of it). The ledger counts
// the route cells still to plan from them, so the near reserve is shared by the cells that have a near ask, not by all nine.

/** The near-building reach of the route (cell-builder nearBuildingsWant: v1's houses within 120 m) */
export const ROUTE_CELL_REACH_M = 120
/** Track sample spacing (metres) */
export const ROUTE_CELL_STEP_M = 20

/** Keys of the cells within `reach` of the polyline (x z sampled every `step` along it; a square reach, a little generous at corners) */
export function routeCellKeys(at: (s: number) => { x: number; z: number }, total: number, keyOf: (x: number, z: number) => string, reach = ROUTE_CELL_REACH_M, step = ROUTE_CELL_STEP_M): Set<string> {
  const out = new Set<string>()
  if (!(total >= 0)) return out
  const n = Math.max(1, Math.ceil(total / step))
  for (let i = 0; i <= n; i++) {
    const p = at(Math.min(total, i * step))
    for (const dx of [-reach, 0, reach]) for (const dz of [-reach, 0, reach]) out.add(keyOf(p.x + dx, p.z + dz))
  }
  return out
}

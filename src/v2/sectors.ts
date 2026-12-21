// World v2 (J13b): a cell's dressing (houses, trees, furniture) drawn in sectors, so the frustum culls what the rider does not see
// and the triangle cap applies to what is DRAWN. A cell is ~1.8 km a side: one mesh meant the whole cell drew as soon as a corner of it
// was in view. Sectors are a plain grid over the cell's coordinates (the same grid for every cell: a sector never straddles two cells).

/**
 * Sector side per kind of dressing, metres. Finer culls more and costs draw calls (a call per visible sector, per tree species, and
 * the shadow pass draws casters again). Measured at Alpe km 9 (J13b, calls 158 and 424.8k drawn before): everything at 100-150 m
 * 869 calls and 404.6k; 200-600 m 436 calls and 405.0k; houses at 250 m 190 calls and 415.6k (km 9, after the stats). The sector code stays (set a size to use it), the default keeps the call count; the drawn cap is held by the ledger's `visible`. The dressing sits in the road corridor the rider looks down, so a sector
 * grid drops only ~5 % of the triangles; only the houses (one call per sector, not per species) pay for it. NO_SPLIT keeps a kind
 * whole per cell.
 */
export const NO_SPLIT = 1e7
export const SECTOR_M = { buildings: NO_SPLIT, trees: NO_SPLIT, cards: NO_SPLIT, furniture: NO_SPLIT, extras: NO_SPLIT } as const

const key = (x: number, z: number, size: number) => (size >= NO_SPLIT ? '0' : `${Math.floor(x / size)},${Math.floor(z / size)}`)

/** Items bucketed by the sector their position falls in, in first-seen order */
export function bucketSectors<T>(items: readonly T[], x: (t: T) => number, z: (t: T) => number, size: number): T[][] {
  const m = new Map<string, T[]>()
  for (const t of items) {
    const k = key(x(t), z(t), size)
    let a = m.get(k)
    if (!a) m.set(k, (a = []))
    a.push(t)
  }
  return [...m.values()]
}

/** Triangles of a geometry bucketed by the sector of their centroid: per sector, the triangle numbers (index order, or vertex order if not indexed) */
export function bucketTriangles(position: ArrayLike<number>, index: ArrayLike<number> | null, size: number): number[][] {
  const n = index ? Math.floor(index.length / 3) : Math.floor(position.length / 9)
  const m = new Map<string, number[]>()
  for (let t = 0; t < n; t++) {
    const a = (index ? index[3 * t] : 3 * t) * 3
    const b = (index ? index[3 * t + 1] : 3 * t + 1) * 3
    const c = (index ? index[3 * t + 2] : 3 * t + 2) * 3
    const k = key((position[a] + position[b] + position[c]) / 3, (position[a + 2] + position[b + 2] + position[c + 2]) / 3, size)
    let s = m.get(k)
    if (!s) m.set(k, (s = []))
    s.push(t)
  }
  return [...m.values()]
}

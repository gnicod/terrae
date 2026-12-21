// World v2 cell grid (job J2): a cell is a z14 slippy tile, placed in the session's one LocalProjection
// (lib/world3d/projection.ts). Pure maths, no three.js. Cell ids are tile ids, so one OpenFreeMap MVT
// tile is one cell and a z13 DEM / road-graph tile covers four.
//
// Tiles are squares in Web Mercator but not exact squares in the local tangent frame (the frame is
// equirectangular at the start latitude): a cell's bounds are the bounding box of its four corners.
// Over the 15 km the projection is good for, that box is the tile to a few metres, which is why the
// bounds are for planning and culling only. Ownership of ground is the tile itself: neighbours agree
// on an edge through cellEdgePoints, never through the boxes.

import type { LocalProjection } from '../shared/projection'

export const CELL_ZOOM = 14

export type CellId = { z: 14; x: number; y: number }

export type CellSide = 'north' | 'south' | 'east' | 'west'

export interface CellBounds {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

const N = 2 ** CELL_ZOOM

export const cellKey = (c: CellId): string => `${c.z}/${c.x}/${c.y}`

export function cellFromKey(k: string): CellId {
  const [, x, y] = k.split('/').map(Number)
  return { z: 14, x, y }
}

/** lng/lat of a tile corner: (cx, cy) are integer corner indices, 0..N */
function cornerLngLat(cx: number, cy: number): [number, number] {
  const lng = (cx / N) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * cy) / N))) * 180) / Math.PI
  return [lng, lat]
}

/** Local [x, z] of a tile corner. The one function every cell and edge goes through, so a shared corner is bit-identical */
function cornerLocal(cx: number, cy: number, proj: LocalProjection): [number, number] {
  const [lng, lat] = cornerLngLat(cx, cy)
  return proj.toLocal(lng, lat)
}

/** The z14 cell under a local position */
export function cellOf(x: number, z: number, proj: LocalProjection): CellId {
  const [lng, lat] = proj.toLngLat(x, z)
  const latRad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  const tx = Math.floor(((lng + 180) / 360) * N)
  const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * N)
  return { z: 14, x: Math.max(0, Math.min(N - 1, tx)), y: Math.max(0, Math.min(N - 1, ty)) }
}

/**
 * cellOf's tile as one integer, `x * 2^14 + y`, with no object and no [lng, lat] pair (E4: the per-frame readers compare it).
 * The same operations in the same order as `proj.toLngLat` (projection.ts) and cellOf, so the tile is the same to the bit
 */
export function cellIndexOf(x: number, z: number, proj: LocalProjection): number {
  const lng = proj.lng0 + x / proj.kx
  const lat = proj.lat0 - z / proj.ky
  const latRad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  const tx = Math.floor(((lng + 180) / 360) * N)
  const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * N)
  return Math.max(0, Math.min(N - 1, tx)) * N + Math.max(0, Math.min(N - 1, ty))
}

/** The integer of a cell id (cellIndexOf's value for any point inside it) */
export const cellIndex = (c: CellId): number => c.x * N + c.y

/** The tile x and y of a cellIndexOf integer (E5: the per-frame readers keep the integer, not a CellId) */
export const cellIndexX = (i: number): number => Math.floor(i / N)
export const cellIndexY = (i: number): number => i % N

/**
 * The key of the cell nearest the cell under (x, z) (the Euclidean tile distance, plus `ringW` per ring) that
 * `want` picks, the first of equals in map order; null when none. E5: the point's cell is read once as an integer and only
 * when a cell is wanted, nothing is allocated (tickRepaint / tickLate made two CellIds and a best object per cell)
 */
export function nearestCellKey<G extends { cell: CellId; ring: number }>(cells: ReadonlyMap<string, G>, x: number, z: number, proj: LocalProjection, want: (g: G) => boolean, ringW: number): string | null {
  let bestKey: string | null = null
  let bestD = 0
  let own = -1
  for (const [key, g] of cells) {
    if (!want(g)) continue
    if (own < 0) own = cellIndexOf(x, z, proj)
    const d = Math.hypot(g.cell.x - cellIndexX(own), g.cell.y - cellIndexY(own)) + g.ring * ringW
    if (bestKey === null || d < bestD) {
      bestKey = key
      bestD = d
    }
  }
  return bestKey
}

/** cellKey of the cell with this integer (the same string as cellKey(cellOf(...)) for any point inside it) */
export const cellKeyOfIndex = (i: number): string => `${CELL_ZOOM}/${Math.floor(i / N)}/${i % N}`

/** Bounding box of the cell's four corners, local metres */
export function cellBounds(c: CellId, proj: LocalProjection): CellBounds {
  const pts = [cornerLocal(c.x, c.y, proj), cornerLocal(c.x + 1, c.y, proj), cornerLocal(c.x, c.y + 1, proj), cornerLocal(c.x + 1, c.y + 1, proj)]
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (const [x, z] of pts) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minX, minZ, maxX, maxZ }
}

/** Centre of the cell's bounds */
export function cellCentre(c: CellId, proj: LocalProjection): [number, number] {
  const b = cellBounds(c, proj)
  return [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2]
}

/** The (2r+1)² square of cells around `c`, `c` included, row by row (clipped at the grid's edge) */
export function neighbours(c: CellId, r: number): CellId[] {
  const out: CellId[] = []
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = c.x + dx
      const y = c.y + dy
      if (x < 0 || y < 0 || x >= N || y >= N) continue
      out.push({ z: 14, x, y })
    }
  }
  return out
}

/** Chebyshev distance in cells */
export const cellDistance = (a: CellId, b: CellId): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))

/**
 * The vertices both cells share on one side, local [x, z], in a fixed direction: west to east on
 * north/south edges, north to south on east/west edges. A function of the edge's two tile corners and
 * the step only, so `cellEdgePoints(A, 'east')` equals `cellEdgePoints(A+1, 'west')` bit for bit.
 * The end points are the corners themselves; the count is round(length / stepM), at least 1 segment.
 */
export function cellEdgePoints(c: CellId, side: CellSide, stepM: number, proj: LocalProjection): Array<[number, number]> {
  let a: [number, number]
  let b: [number, number]
  if (side === 'north') { a = cornerLocal(c.x, c.y, proj); b = cornerLocal(c.x + 1, c.y, proj) }
  else if (side === 'south') { a = cornerLocal(c.x, c.y + 1, proj); b = cornerLocal(c.x + 1, c.y + 1, proj) }
  else if (side === 'west') { a = cornerLocal(c.x, c.y, proj); b = cornerLocal(c.x, c.y + 1, proj) }
  else { a = cornerLocal(c.x + 1, c.y, proj); b = cornerLocal(c.x + 1, c.y + 1, proj) }
  const len = Math.hypot(b[0] - a[0], b[1] - a[1])
  const n = Math.max(1, Math.round(len / Math.max(1, stepM)))
  const out: Array<[number, number]> = []
  for (let i = 0; i <= n; i++) {
    if (i === 0) out.push(a)
    else if (i === n) out.push(b)
    else out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
  }
  return out
}

// Fields from OSM land use: farmland as crop strips along the field's long axis, vineyards
// as rows of vines, orchards as a grid of small round trees. All laid out in the field's own
// frame (the minimum-area rectangle of its outline), clipped to the outline and to the tile
// the polygon came from (a field cut by two tiles' buffers is laid once). Pure.

import { minAreaRect, type Rect } from './buildings'
import type { Crop } from './season'
import { isSouth, type HouseZone } from './zones'

export type FieldKind = 'farmland' | 'vineyard' | 'orchard'

export interface FieldPolygon {
  kind: FieldKind
  /** Outer ring, local metres */
  ring: Array<[number, number]>
  /** Holes */
  holes: Array<Array<[number, number]>>
  /** The tile's own area (no buffer), local metres: only what falls inside is laid */
  clip: { minX: number; minZ: number; maxX: number; maxZ: number }
}

type Pt = [number, number]

function inRing(ring: readonly Pt[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

export function inField(f: FieldPolygon, x: number, z: number): boolean {
  const c = f.clip
  if (x < c.minX || x >= c.maxX || z < c.minZ || z >= c.maxZ) return false
  if (!inRing(f.ring, x, z)) return false
  return !f.holes.some((h) => inRing(h, x, z))
}

export interface FieldFrame {
  rect: Rect
  /** Along the rows (the long axis) and across them */
  ux: number
  uz: number
  vx: number
  vz: number
}

export function fieldFrame(ring: Array<[number, number]>): FieldFrame | null {
  const rect = minAreaRect(ring)
  if (!rect) return null
  return { rect, ux: rect.ux, uz: rect.uz, vx: -rect.uz, vz: rect.ux }
}

export interface Cell {
  /** Corners in x, z, in order around the cell */
  corners: [Pt, Pt, Pt, Pt]
  /** Strip number across the field (alternate crops by strip) */
  strip: number
}

/**
 * Crop strips: bands `stripW` wide running along the long axis, cut into `cellL` long cells
 * (kept when the cell centre is in the field). Strips are parallel to the long axis
 */
export function fieldCells(f: FieldPolygon, stripW = 14, cellL = 22): Cell[] {
  const fr = fieldFrame(f.ring)
  if (!fr) return []
  const { rect, ux, uz, vx, vz } = fr
  const out: Cell[] = []
  const nu = Math.ceil(rect.w / cellL)
  const nv = Math.ceil(rect.d / stripW)
  const at = (u: number, v: number): Pt => [rect.cx + u * ux + v * vx, rect.cz + u * uz + v * vz]
  for (let j = 0; j < nv; j++) {
    const v0 = -rect.d / 2 + j * stripW
    const v1 = Math.min(rect.d / 2, v0 + stripW)
    for (let i = 0; i < nu; i++) {
      const u0 = -rect.w / 2 + i * cellL
      const u1 = Math.min(rect.w / 2, u0 + cellL)
      const [mx, mz] = at((u0 + u1) / 2, (v0 + v1) / 2)
      if (!inField(f, mx, mz)) continue
      out.push({ corners: [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], strip: j })
    }
  }
  return out
}

export interface RowItem {
  x: number
  z: number
  /** Heading of the row (radians about y, three.js convention: local +x along the row) */
  yaw: number
}

/**
 * Points along rows: rows `rowGap` apart parallel to the long axis, an item every `along`
 * metres (vines: 2.5 m rows, 6 m segments; orchards: a 6 m grid)
 */
export function rowItems(f: FieldPolygon, rowGap: number, along: number, max = Infinity): RowItem[] {
  const fr = fieldFrame(f.ring)
  if (!fr) return []
  const { rect, ux, uz, vx, vz } = fr
  // Local +x mapped onto (ux, uz) by a rotation about y: x' = cos·x, z' = -sin·x
  const yaw = Math.atan2(-uz, ux)
  const out: RowItem[] = []
  for (let v = -rect.d / 2 + rowGap / 2; v < rect.d / 2; v += rowGap) {
    for (let u = -rect.w / 2 + along / 2; u < rect.w / 2; u += along) {
      const x = rect.cx + u * ux + v * vx
      const z = rect.cz + u * uz + v * vz
      if (!inField(f, x, z)) continue
      out.push({ x, z, yaw })
      if (out.length >= max) return out
    }
  }
  return out
}

export type { Crop } from './season'

/** A field's crop from a 0..1 number: sunflowers only in the south, lavender in Provence (colours: season.ts) */
export function cropOf(zone: HouseZone, r: number): Crop {
  const list: Crop[] = zone === 'provence' ? ['wheat', 'lavender', 'sunflower', 'lavender', 'ploughed'] : isSouth(zone) ? ['wheat', 'sunflower', 'ploughed', 'maize', 'wheat'] : ['wheat', 'maize', 'ploughed', 'pasture', 'wheat']
  return list[Math.floor(r * list.length) % list.length]
}

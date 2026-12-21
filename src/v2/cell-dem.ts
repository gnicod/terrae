// World v2 cell DEM (job J3): the ground height of a cell, pure. Terrarium z13 is the base and always
// there; z15 hires tiles (R0 cells only) are blended over it. No route alignment: the DEM is the truth.
//
// Blend: inside the cell the hires terrain has weight 1 over the inner 60 % of the cell and falls to
// 0 (smoothstep) at the cell margin, so the ground at a cell edge is the Terrarium height whatever
// the neighbour holds: two neighbours agree on an edge, and a neighbour that has no hires tiles (R1,
// failed, over budget) shows no step. A missing z15 tile inside the cell fades the same way around it.
// (Order independent on purpose: a cell built before its neighbour's data arrived must not disagree.)

import { sampleHeight, type TilePixels } from '../engine/dem'
import type { LocalProjection } from '../shared/projection'
import { tileFraction } from '../shared/tiles'
import type { CellId } from './cells'

export const COARSE_ZOOM = 13
export const HIRES_ZOOM = 15
/** Share of the cell from each edge over which the hires weight rises from 0 to 1 (inner 60 % = 1) */
export const HIRES_FADE = 0.2
/** A hires pixel this far from the Terrarium height is a bad pixel: Terrarium wins */
const MAX_DISAGREE_M = 400

const smooth = (t: number) => {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** The z15 children of a z14 cell, row-major: [nw, ne, sw, se] */
export function hiresTilesOf(cell: CellId): Array<{ z: 15; x: number; y: number }> {
  const x = cell.x * 2
  const y = cell.y * 2
  return [{ z: 15, x, y }, { z: 15, x: x + 1, y }, { z: 15, x, y: y + 1 }, { z: 15, x: x + 1, y: y + 1 }]
}

/**
 * Hires weight at (u, v), the position in the cell (0..1, v down), given which of the 4 z15 children
 * ([nw, ne, sw, se]) are held. 0 outside the cell and on a missing child
 */
export function hiresWeight(u: number, v: number, held: readonly boolean[]): number {
  const e = Math.min(u, 1 - u, v, 1 - v)
  if (e <= 0) return 0
  let w = smooth(e / HIRES_FADE)
  for (let i = 0; i < 4; i++) {
    if (held[i]) continue
    const x0 = (i % 2) * 0.5
    const y0 = Math.floor(i / 2) * 0.5
    const dx = Math.max(x0 - u, 0, u - (x0 + 0.5))
    const dy = Math.max(y0 - v, 0, v - (y0 + 0.5))
    w = Math.min(w, smooth(Math.hypot(dx, dy) / HIRES_FADE))
  }
  return w
}

export interface CellDem {
  /** Blended height above sea level at a local point, metres; never NaN (Terrarium, then 0) */
  demAt(x: number, z: number): number
  /** The same function, the name the ground consumers use */
  groundAt(x: number, z: number): number
  /** Share of the cell's 4 z15 tiles held (0 for an R1 cell) */
  hiresShare: number
  /** Terrarium covers the cell (false: heights are 0 where it does not) */
  coarseOk: boolean
  /** demAt, but NaN where no Terrarium tile is held for the point (J4: a road leaving the held tiles must not read 0) */
  tryDemAt(x: number, z: number): number
}

export interface CellDemInput {
  cell: CellId
  proj: LocalProjection
  /** Terrarium z13 tile pixels by `13/x/y`; may look beyond the cell's own claim */
  coarse: (id: string) => TilePixels | undefined
  /** z15 pixels by `15/x/y`; only for an R0 cell, else undefined */
  hires?: (id: string) => TilePixels | undefined
  /** Which of the 4 children are held, [nw, ne, sw, se] (all false for R1) */
  held: readonly boolean[]
}

export function makeCellDem({ cell, proj, coarse, hires, held }: CellDemInput): CellDem {
  const share = held.filter(Boolean).length / 4
  const anyHires = !!hires && share > 0
  const heightAt = (x: number, z: number, missing: number): number => {
    const [lng, lat] = proj.toLngLat(x, z)
    const c = sampleHeight(lng, lat, COARSE_ZOOM, coarse)
    if (c === null || !Number.isFinite(c)) return missing
    const base = c
    if (!anyHires) return base
    const { u, v } = tileFraction(lng, lat, cell)
    const w = hiresWeight(u, v, held)
    if (w <= 0) return base
    const f = sampleHeight(lng, lat, HIRES_ZOOM, hires!)
    if (f === null || !Number.isFinite(f) || (c !== null && Math.abs(f - c) > MAX_DISAGREE_M)) return base
    return base + (f - base) * w
  }
  const demAt = (x: number, z: number): number => {
    const h = heightAt(x, z, 0)
    return h
  }
  return {
    tryDemAt: (x, z) => heightAt(x, z, NaN),
    demAt,
    groundAt: demAt,
    hiresShare: share,
    coarseOk: coarseCovers(cell, coarse),
  }
}

function coarseCovers(cell: CellId, coarse: (id: string) => TilePixels | undefined): boolean {
  // The cell's centre stands for the cell (z13 tiles are 4 cells)
  const lng = ((cell.x + 0.5) / 2 ** cell.z) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (cell.y + 0.5)) / 2 ** cell.z))) * 180) / Math.PI
  return sampleHeight(lng, lat, COARSE_ZOOM, coarse) !== null
}

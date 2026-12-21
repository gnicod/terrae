// World v2 cell plan (job J2): which cells the rider's position wants, in which ring, in which order,
// and which stay. Pure. Everything is keyed on the rider's cell, never on a route.
//
// R0 = the rider's cell and its 8 neighbours (full build); R1 = the rest of the square out to 3 cells.
// E6: the radii come from the stream policy; r0Radius 0 plans no R0 cell (the plane's high band: R1 only).
// ST1: with a lead (the stream policy's prediction, a plane's speed times a few seconds) the order is the distance to the
// path the vehicle will fly, not to where it is, and the R1 cells behind it past the first ring are not asked for (the far
// rings show there; the ones already drawn stay by the hysteresis below).
// Hysteresis of one cell: a cell leaves R0 (is rebuilt lighter) only when it is more than one cell
// outside the R0 bound, and leaves the world only when it is more than one cell outside the R1 bound,
// so riding along a cell edge never builds and frees the same cell again and again.

import { cellBounds, cellDistance, cellKey, cellCentre, neighbours, cellOf, type CellId } from './cells'
import type { LocalProjection } from '../shared/projection'

export type Ring = 0 | 1

export const R0_RADIUS = 1
export const R1_RADIUS = 3
/** How strongly cells ahead go first: score = distance * (1 - HEADING_BIAS * cos(angle to heading)) */
export const HEADING_BIAS = 0.3

export interface PlanOpts {
  proj: LocalProjection
  r0Radius?: number
  r1Radius?: number
  /** SL1: the cells the route enters next, in route order (own cell excluded). They are R0 required and go right after the rider's own cell. Undefined = a free ride, nothing changes */
  ahead?: CellId[]
  /** SL1: the route's cells beyond the lookahead (out to a few km), R1, built before the other R1 cells */
  routeR1?: CellId[]
  /** E2: the stream policy's rings (lib/world-engine StreamRings); default HEADING_BIAS / BEHIND_COS */
  headingBias?: number
  behindCos?: number
  /** ST1: the predicted path, metres along the heading (0 or absent = today's plan). See leadScore */
  leadM?: number
  /**
   * GS1 (the plane's low band): an R0 cell other than the own cell and the ahead cells is planned only when the predicted
   * path (from the vehicle out to leadM along the heading) passes within this many metres of it; the others are R1.
   * Absent = the whole R0 square (the ride, the plane with ?w3dr0near=off)
   */
  r0NearM?: number
}

/** GS1: how close the path from (x, z) out to `len` metres along (fx, fz) comes to the cell, m (sampled every PATH_STEP_M) */
const PATH_STEP_M = 50
export function pathToCellM(cell: CellId, proj: LocalProjection, x: number, z: number, fx: number, fz: number, len: number): number {
  const b = cellBounds(cell, proj)
  let best = Infinity
  const n = Math.max(1, Math.ceil(len / PATH_STEP_M))
  for (let i = 0; i <= n; i++) {
    const t = (len * i) / n
    const px = x + fx * t
    const pz = z + fz * t
    const dx = Math.max(b.minX - px, 0, px - b.maxX)
    const dz = Math.max(b.minZ - pz, 0, pz - b.maxZ)
    const d = Math.hypot(dx, dz)
    if (d < best) best = d
    if (best === 0) break
  }
  return best
}

export interface RequiredCells {
  /** The rider's cell */
  center: CellId
  r0Radius: number
  r1Radius: number
  /** R0 cells in build order (the rider's own cell first) */
  r0: CellId[]
  /** R1 cells (the square out to r1Radius without R0) in build order */
  r1: CellId[]
  /**
   * The build order across both rings. Without `ahead` it is r0 then r1. With it: own cell, the ahead cells,
   * the 3x3 cells not behind the rider, the route's R1 cells, the 3x3 cells behind the rider (cos < -0.5), the other R1 cells
   */
  order: RingedCell[]
}

/** A 3x3 cell is behind the rider when it lies this far against the heading (cos of the angle) */
export const BEHIND_COS = -0.5

/** ST1: in the lead score a metre along the path weighs this much against a metre off it */
export const LEAD_ALONG_K = 0.4
/** ST1: and a metre behind the vehicle this much more than a metre beside it */
export const LEAD_BEHIND_K = 1

/**
 * ST1: a cell centre's build score against the path from (px, pz) `leadM` metres along the unit heading (fx, fz): the
 * distance to the path plus LEAD_ALONG_K of the distance along it, plus LEAD_BEHIND_K of how far behind the vehicle it is.
 * The cells on the path go first, nearest first, then those beside it; the ones behind last
 */
export function leadScore(dx: number, dz: number, fx: number, fz: number, leadM: number): number {
  const along = dx * fx + dz * fz
  const t = along < 0 ? 0 : along > leadM ? leadM : along
  const off = Math.hypot(dx - fx * t, dz - fz * t)
  return off + LEAD_ALONG_K * t + (along < 0 ? -LEAD_BEHIND_K * along : 0)
}

export interface RingedCell {
  cell: CellId
  ring: Ring
}

/**
 * The cells wanted around a position. `heading`: radians, 0 = north, clockwise (HudState.heading).
 * Order inside a ring: distance to the rider, nearer first, with cells ahead pulled earlier
 */
export function requiredCells(pos: { x: number; z: number }, heading: number, opts: PlanOpts): RequiredCells {
  const r0Radius = opts.r0Radius ?? R0_RADIUS
  const r1Radius = opts.r1Radius ?? R1_RADIUS
  const headingBias = opts.headingBias ?? HEADING_BIAS
  const behindCos = opts.behindCos ?? BEHIND_COS
  const leadM = opts.leadM ?? 0
  const center = cellOf(pos.x, pos.z, opts.proj)
  const fx = Math.sin(heading)
  const fz = -Math.cos(heading)
  const cosOf = (cell: CellId) => {
    const [cx, cz] = cellCentre(cell, opts.proj)
    const dx = cx - pos.x
    const dz = cz - pos.z
    const d = Math.hypot(dx, dz)
    return d > 1e-6 ? (dx * fx + dz * fz) / d : 0
  }
  const scored = (cells: CellId[]) => cells
    .map((cell) => {
      const [cx, cz] = cellCentre(cell, opts.proj)
      const dx = cx - pos.x
      const dz = cz - pos.z
      const d = Math.hypot(dx, dz)
      const cos = d > 1e-6 ? (dx * fx + dz * fz) / d : 0
      // The rider's own cell has the rider inside it: always first
      const own = cell.x === center.x && cell.y === center.y
      return { cell, score: own ? -1 : leadM > 0 ? leadScore(dx, dz, fx, fz, leadM) : d * (1 - headingBias * cos) }
    })
    .sort((a, b) => a.score - b.score || a.cell.y - b.cell.y || a.cell.x - b.cell.x)
    .map((s) => s.cell)
  const all = neighbours(center, r1Radius)
  // E6: r0Radius 0 = no R0 ring at all (the plane's high band), not the own cell alone; the own cell still goes first, at R1
  // GS1: with r0NearM only the cells the path passes close to stay R0 (the own cell and the ahead cells always do)
  const nearM = opts.r0NearM
  const always = nearM === undefined ? null : new Set<string>([cellKey(center), ...(opts.ahead ?? []).map(cellKey)])
  const r0: CellId[] = []
  let r1: CellId[] = []
  for (const c of all) {
    const inR0 = r0Radius > 0 && cellDistance(c, center) <= r0Radius
      && (nearM === undefined || always?.has(cellKey(c)) === true || pathToCellM(c, opts.proj, pos.x, pos.z, fx, fz, leadM) <= nearM)
    ;(inR0 ? r0 : r1).push(c)
  }
  // ST1: with a lead, no R1 cell behind the vehicle past its own 3x3 (the ahead list below still puts its cells back)
  if (leadM > 0) {
    const ahead = new Set((opts.ahead ?? []).map(cellKey))
    r1 = r1.filter((c) => cellDistance(c, center) <= 1 || cosOf(c) >= behindCos || ahead.has(cellKey(c)))
  }
  const r0Scored = scored(r0)
  const r1Scored = scored(r1)
  // E7a-2: no R0 ring (the plane's high band) but cells ahead (its ready band): the own cell, the ahead cells inside
  // R1 in their order, then the rest by score, all R1 (the loader waits on the band, so the band builds first)
  if (opts.ahead && opts.ahead.length > 0 && r0Radius <= 0) {
    const first = new Set<string>([cellKey(center)])
    const front: CellId[] = []
    for (const c of opts.ahead) {
      const k = cellKey(c)
      if (first.has(k) || cellDistance(c, center) > r1Radius) continue
      first.add(k)
      front.push(c)
    }
    const own = r1Scored.filter((c) => cellKey(c) === cellKey(center))
    const out = [...own, ...front, ...r1Scored.filter((c) => !first.has(cellKey(c)))]
    return { center, r0Radius, r1Radius, r0: [], r1: out, order: out.map((cell) => ({ cell, ring: 1 as Ring })) }
  }
  // With no R0 ring and no cells ahead there is nothing to go first: the plain order
  if (!opts.ahead || r0Radius <= 0) {
    return { center, r0Radius, r1Radius, r0: r0Scored, r1: r1Scored, order: [...r0Scored.map((cell) => ({ cell, ring: 0 as Ring })), ...r1Scored.map((cell) => ({ cell, ring: 1 as Ring }))] }
  }
  // Route lookahead: the ahead cells are R0 whatever their distance, in route order, after the rider's own cell
  const centerKey = cellKey(center)
  const aheadCells: CellId[] = []
  const aheadKeys = new Set<string>([centerKey])
  for (const c of opts.ahead) {
    const k = cellKey(c)
    if (aheadKeys.has(k)) continue
    aheadKeys.add(k)
    aheadCells.push(c)
  }
  const r0Rest = r0Scored.filter((c) => !aheadKeys.has(cellKey(c)))
  const behind = r0Rest.filter((c) => cosOf(c) < behindCos)
  const behindKeys = new Set(behind.map(cellKey))
  const r0Front = r0Rest.filter((c) => !behindKeys.has(cellKey(c)))
  const r1Left = r1Scored.filter((c) => !aheadKeys.has(cellKey(c)))
  const r1Keys = new Set(r1Left.map(cellKey))
  const routeR1: CellId[] = []
  for (const c of opts.routeR1 ?? []) {
    const k = cellKey(c)
    if (r1Keys.has(k) && !routeR1.some((q) => cellKey(q) === k)) routeR1.push(c)
  }
  const routeR1Keys = new Set(routeR1.map(cellKey))
  const r1Other = r1Left.filter((c) => !routeR1Keys.has(cellKey(c)))
  const ownCell = r0Scored.find((c) => cellKey(c) === centerKey) ?? center
  const r0Out = [ownCell, ...aheadCells, ...r0Front, ...behind]
  const r1Out = [...routeR1, ...r1Other]
  const order: RingedCell[] = [
    { cell: ownCell, ring: 0 },
    ...aheadCells.map((cell) => ({ cell, ring: 0 as Ring })),
    ...r0Front.map((cell) => ({ cell, ring: 0 as Ring })),
    ...routeR1.map((cell) => ({ cell, ring: 1 as Ring })),
    ...behind.map((cell) => ({ cell, ring: 0 as Ring })),
    ...r1Other.map((cell) => ({ cell, ring: 1 as Ring })),
  ]
  return { center, r0Radius, r1Radius, r0: r0Out, r1: r1Out, order }
}

/**
 * The cells that stay (with the ring each should have) given what is live now and what the rider
 * wants. A required cell takes its ring, except that a cell already built at R0 keeps R0 until it is
 * more than one cell outside the R0 bound; a live cell that is no longer required stays (at R1, or R0
 * inside that slack) while it is within one cell of the R1 bound and goes beyond it.
 */
export function keptCells(prev: readonly RingedCell[], required: RequiredCells, slack = true): RingedCell[] {
  const out = new Map<string, RingedCell>()
  const was = new Map(prev.map((p) => [cellKey(p.cell), p.ring]))
  for (const cell of required.r0) out.set(cellKey(cell), { cell, ring: 0 })
  for (const cell of required.r1) {
    const k = cellKey(cell)
    const keep0 = slack && was.get(k) === 0 && cellDistance(cell, required.center) <= required.r0Radius + 1
    out.set(k, { cell, ring: keep0 ? 0 : 1 })
  }
  for (const p of prev) {
    const k = cellKey(p.cell)
    if (out.has(k)) continue
    const d = cellDistance(p.cell, required.center)
    if (d > required.r1Radius + 1) continue
    out.set(k, { cell: p.cell, ring: slack && p.ring === 0 && d <= required.r0Radius + 1 ? 0 : 1 })
  }
  return [...out.values()]
}

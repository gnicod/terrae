// The route's stream policy (E2, from SL1's lookahead.ts and create-world-v2's refreshAhead). A rider on a route is going
// somewhere known, so the cells the route enters within 60 s of riding (800 m to 2.5 km) are R0 required in route order,
// right after the rider's own cell, and the route's cells 3 km past that are the first R1 cells. The walk along the route
// runs again only when the rider moved 25 m, the track changed or the speed moved the lookahead by 200 m; between walks
// a frame costs a few comparisons and makes nothing. The rings are cell-plan's (the 3x3 plus three cells, heading bias
// 0.3) and the caps are the ledger's tier row. Moved out of the frame loop with no behaviour change: the harness output
// under HARNESS_DET is byte-identical (tools/world-v2-harness/identity.sh).

import { cellKey, cellOf, type CellId } from '../v2/cells'
import { BEHIND_COS, HEADING_BIAS, R0_RADIUS, R1_RADIUS } from '../v2/cell-plan'
import { capsFor, type TierCaps } from '../v2/cell-budget'
import type { DetailTier } from '../shared/detail'
import type { LocalProjection } from '../shared/projection'
import { trackAt, type Track } from '../shared/route-track'
import { NEXT_CELL_M, NEXT_CELL_STEP_M, type AheadEntry, type AheadWalk, type NextCell, type PolicyLookahead, type StreamFocus, type StreamPolicy, type StreamRings } from './stream-policy'
import type { Pose } from './vehicle'
import { CORE_READY_RULE, type ReadyRule } from './ready-rule'

export const LOOKAHEAD_MIN_M = 800
export const LOOKAHEAD_MAX_M = 2500
export const LOOKAHEAD_S = 60
/** Route R1 cells: the route's cells past the R0 lookahead out to this much further */
export const ROUTE_R1_M = 3000
/** Sampling step along the route when walking it for cell entries, metres */
export const AHEAD_STEP_M = 10
/** The route is walked again after the rider moved this far, m */
export const AHEAD_REFRESH_M = 25
/** ... or when the speed moved the lookahead by this much, m */
export const AHEAD_RELOOK_M = 200

/** The route policy's rings: cell-plan's constants, the far world and the near detail on */
export const ROUTE_RINGS: Readonly<StreamRings> = Object.freeze({ r0: R0_RADIUS, r1: R1_RADIUS, headingBias: HEADING_BIAS, behindCos: BEHIND_COS, far: true, nearDetail: true })

/** How far ahead the world must be built: 60 s of riding, between 800 m and 2.5 km. v in m/s */
export function lookaheadM(v: number): number {
  const x = Number.isFinite(v) ? v * LOOKAHEAD_S : 0
  return Math.max(LOOKAHEAD_MIN_M, Math.min(LOOKAHEAD_MAX_M, x))
}

/**
 * The cells the route enters between `s` and `s + rangeM`, first entry only, in route order, into `out` (cleared first). The
 * rider's own cell is not in the list (a route that leaves it and comes back does list it then).
 */
export function aheadEntries(track: Track, s: number, rangeM: number, proj: LocalProjection, stepM = AHEAD_STEP_M, out: AheadEntry[] = []): AheadEntry[] {
  out.length = 0
  if (track.n < 2 || rangeM <= 0) return out
  const from = Math.max(0, Math.min(track.total, s))
  const to = Math.min(track.total, from + rangeM)
  const p0 = trackAt(track, from)
  let prev = cellOf(p0.x, p0.z, proj)
  const own = cellKey(prev)
  const seen = new Set<string>([own])
  const steps = Math.ceil((to - from) / stepM)
  for (let i = 1; i <= steps; i++) {
    const d = Math.min(to, from + i * stepM)
    const p = trackAt(track, d)
    const c = cellOf(p.x, p.z, proj)
    if (c.x === prev.x && c.y === prev.y) continue
    prev = c
    const k = cellKey(c)
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ cell: c, atM: d - from })
  }
  return out
}

export interface RouteStreamOpts {
  proj: LocalProjection
  /** The track the rider follows now (a swap replaces it; the walk notices by its length) */
  track: () => Track
  /** False = `?w3dlookahead=off`: the route is still walked (the hold's stats read it) but the stream never gets the lists */
  on: boolean
  /** S2 / S2b ledger rows (`?w3ddiet=off`, `?w3dpop=off` turn them off in dev), fixed for the session */
  diet: boolean
  pop: boolean
}

export class RouteStreamPolicy implements StreamPolicy {
  readonly on: boolean
  /** The last walk (refilled in place) */
  readonly walk: AheadWalk = { entries: [], keys: [], aheadM: 0, fromS: -1e9 }
  private readonly f: StreamFocus
  private readonly proj: LocalProjection
  private readonly track: () => Track
  private readonly diet: boolean
  private readonly pop: boolean
  /** track.total at the last walk (-1 = none yet) */
  private walkedTotal = -1
  /** The lists' key the stream last took, and whether it took any since the last restart */
  private sentKey = ''
  private sent = false
  /** A walk this frame changed the lists and the stream is ready: the next focus() is fresh */
  private pending = false
  private readonly info: PolicyLookahead = { lookaheadM: 0, aheadCells: 0 }

  constructor(opts: RouteStreamOpts) {
    this.on = opts.on
    this.proj = opts.proj
    this.track = opts.track
    this.diet = opts.diet
    this.pop = opts.pop
    this.f = { x: 0, z: 0, heading: 0, ahead: [], routeR1: [], aheadM: 0, leadM: 0, fresh: false, walk: this.walk }
  }

  look(pose: Pose, ready: boolean): void {
    const track = this.track()
    const lookM = lookaheadM(pose.speed)
    if (track.n < 2) return
    const w = this.walk
    if (Math.abs(pose.s - w.fromS) < AHEAD_REFRESH_M && track.total === this.walkedTotal && Math.abs(lookM - w.aheadM) < AHEAD_RELOOK_M) return
    w.fromS = pose.s
    this.walkedTotal = track.total
    w.aheadM = lookM
    this.f.aheadM = lookM
    aheadEntries(track, pose.s, lookM + ROUTE_R1_M, this.proj, AHEAD_STEP_M, w.entries)
    const { ahead, routeR1 } = this.f
    w.keys.length = 0
    ahead.length = 0
    routeR1.length = 0
    let near = ''
    let far = ''
    for (const e of w.entries) {
      const k = cellKey(e.cell)
      w.keys.push(k)
      if (e.atM <= lookM) {
        near = ahead.length ? near + ',' + k : k
        ahead.push(e.cell)
      } else if (e.atM > lookM) {
        far = routeR1.length ? far + ',' + k : k
        routeR1.push(e.cell)
      }
    }
    const key = near + '|' + far
    // The first ring stands before the route's cells go ahead of it: the loader's ready waits for those cells
    if ((key !== this.sentKey || !this.sent) && ready) {
      this.sentKey = key
      this.sent = true
      if (this.on) this.pending = true
    }
  }

  /** The lookahead's cells of the last walk (read-only; the stats read it without taking the lists) */
  get ahead(): readonly CellId[] {
    return this.f.ahead
  }

  focus(pose: Pose): StreamFocus {
    const f = this.f
    f.x = pose.pos.x
    f.z = pose.pos.z
    f.heading = pose.heading
    f.fresh = this.pending
    this.pending = false
    return f
  }

  restart(): void {
    this.sent = false
    this.walk.fromS = -1e9
  }

  rings(): StreamRings {
    return ROUTE_RINGS
  }

  caps(tier: DetailTier): TierCaps {
    return capsFor(tier, this.diet, this.pop)
  }

  /** The rider's nine R0 cells, or one after 30 s: the loader's rule since J13 (E7a moved it here, unchanged) */
  readyRule(): ReadyRule {
    return CORE_READY_RULE
  }

  /** The dev probe's lookahead: the last walk's metres and the lookahead's cells (E7a moved it here from the probe, unchanged) */
  lookaheadInfo(): PolicyLookahead {
    const o = this.info
    o.lookaheadM = this.walk.aheadM
    o.aheadCells = this.f.ahead.length
    return o
  }

  /** The first cell the route enters within 100 m past pose.s that is not the cell under (x, z) (the probe's old loop, unchanged) */
  nextCell(x: number, z: number, pose: Pose, out: NextCell): NextCell {
    const ownKey = cellKey(cellOf(x, z, this.proj))
    out.cell = null
    out.atM = 0
    const track = this.track()
    for (let m = NEXT_CELL_STEP_M; m <= NEXT_CELL_M && !out.cell; m += NEXT_CELL_STEP_M) {
      const p = trackAt(track, pose.s + m)
      const c = cellOf(p.x, p.z, this.proj)
      if (cellKey(c) !== ownKey) {
        out.cell = c
        out.atM = m
      }
    }
    return out
  }
}

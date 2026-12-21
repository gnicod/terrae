// World engine contracts, part 2 (E2): what to build where. The cell stream (components/world-v2/cell-stream.ts) builds
// the cells around a centre in rings, the far world fills the horizon, the ledger shares a triangle cap; none of them
// decides where the centre is, which cells go first, how big the rings are or what the cap is. A StreamPolicy does,
// from the vehicle's Pose: the route policy today (route-stream-policy.ts: the cells the route enters next go first,
// a lookahead of 60 s of riding), a plane's or a car's later, without touching the stream.
// The hold at the cell edge and the budget ramp read the policy's walk (stream-hold.ts). Pure types, no three.js.

import type { CellId } from '../v2/cells'
import type { TierCaps } from '../v2/cell-budget'
import type { DetailTier } from '../shared/detail'
import type { Pose } from './vehicle'
import type { ReadyRule, ReadyView } from './ready-rule'

/** A cell the route enters ahead of the vehicle, first entry only */
export interface AheadEntry {
  cell: CellId
  /** Route distance from where the walk started to where the route first enters the cell, metres */
  atM: number
}

/**
 * The route's cells ahead as the last walk found them. One object per policy, refilled in place when the walk runs again
 * (not every frame): the hold, the prefetch and the stats read it between walks.
 */
export interface AheadWalk {
  /** Every cell the route enters out to `aheadM` plus the route's R1 reach, in route order (atM ascending) */
  entries: AheadEntry[]
  /** cellKey of entries[i], made at the walk so a frame reads keys without making strings */
  keys: string[]
  /** The lookahead of the walk: entries with atM <= aheadM are R0 required, the rest are the route's R1 cells */
  aheadM: number
  /** Pose.s when the walk ran: an entry's edge is `atM - (s - fromS)` metres ahead now */
  fromS: number
}

/** Where the stream centres this frame and what goes first. One object per policy, rewritten by focus() */
export interface StreamFocus {
  /** The ring plan's centre, world metres (the vehicle's position after this frame's step) */
  x: number
  z: number
  /** Radians, 0 = north, clockwise (Pose.heading): cells ahead of it are built first */
  heading: number
  /** The cells the route enters within `aheadM`, route order, the rider's cell left out: R0 right after the own cell */
  ahead: CellId[]
  /** The route's cells past the lookahead: R1, before the other R1 cells */
  routeR1: CellId[]
  /** How far ahead the world must stand, metres (0 before the first walk) */
  aheadM: number
  /** ST1: the path the vehicle covers next, metres along the heading: the stream builds along it first (0 = the plain order; the route's is 0) */
  leadM: number
  /** True on the frame the lists changed since the stream last took them: hand them over (cells.setAhead) then */
  fresh: boolean
  /** The walk the lists come from (a policy with no route has none) */
  walk: AheadWalk | null
}

/** The ring plan's shape (lib/world-v2/cell-plan requiredCells) and which layers stand around it */
export interface StreamRings {
  /** Chebyshev radius of the full-build ring, cells (1 = the 3x3) */
  r0: number
  /** Radius of the light ring, cells */
  r1: number
  /** How strongly cells ahead go first: score = distance * (1 - headingBias * cos(angle to heading)) */
  headingBias: number
  /** An R0 cell this far against the heading (cos of the angle) is built after the route's R1 cells */
  behindCos: number
  /** The far rings (R2/R3, horizon) stand around the centre. Read by the plane policy (E6); always on for the route */
  far: boolean
  /** R0 cells carry the near detail (trees, furniture, life). Read by the plane policy (E6); always on for the route */
  nearDetail: boolean
  /** GS1: R0 only for the own cell, the cells ahead and those the predicted path passes within this many metres of (the
   *  plane's low band); absent = the whole R0 square (the route) */
  r0NearM?: number
}

/** E7a: the dev probe's view of the lookahead (probe.lookahead): how far ahead the world must stand and the cells that covers */
export interface PolicyLookahead {
  /** m (the route: the last walk's; the plane: 90 s of flight) */
  lookaheadM: number
  /** The route: the lookahead's cells; the plane: the cells its heading crosses within the ramp's reach */
  aheadCells: number
}

/** E7a: the first cell other than the own one the vehicle enters within NEXT_CELL_M (probe.riderCells), filled in place */
export interface NextCell {
  cell: CellId | null
  /** m ahead, 0 when none */
  atM: number
}

/** The dev probe's next cell is searched this far ahead, in NEXT_CELL_STEP_M steps */
export const NEXT_CELL_M = 100
export const NEXT_CELL_STEP_M = 10

export interface StreamPolicy {
  /**
   * Before the vehicle steps, once a frame: walk what lies ahead when the policy's rule says so. The hold that may stop
   * the vehicle this frame reads the walk, which is why this runs before the step and focus() after it.
   * `ready`: the stream's first ring stands (before that the lists are not handed over; the loader waits for those cells)
   */
  look(pose: Pose, ready: boolean): void
  /** After the step, once a frame: the centre and the lists for the cell stream and the far rings */
  focus(pose: Pose): StreamFocus
  /** The stream just became ready: walk again at the next look() and hand the lists over */
  restart(): void
  rings(): StreamRings
  /** The ledger's triangle cap and ceiling for a detail tier */
  caps(tier: DetailTier): TierCaps
  /** E7a: when the loader may start and how far along it is (the ride: CORE_READY_RULE, today's rule) */
  readyRule(): ReadyRule
  /**
   * E7a, a policy with no walk (the plane): the distance to the first cell ahead that its band needs and the stream has queued
   * but not drawn (0 = the own cell, Infinity = none within reach). The budget ramp reads it as the ride's nearest cold route
   * cell. A policy with a walk leaves it out (the hold measures along the route)
   */
  nearestCold?(view: ReadyView): number
  /** E7a: the dev probe's lookahead numbers (one object, rewritten) */
  lookaheadInfo(): PolicyLookahead
  /** E7a: the dev probe's next cell from (x, z), the vehicle's position as the frame holds it, into `out` */
  nextCell(x: number, z: number, pose: Pose, out: NextCell): NextCell
}

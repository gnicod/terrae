// The hold at the cell edge and the stream budget ramp (E2, SL1's block out of create-world-v2's frame loop). Once a frame,
// before the vehicle steps: is the rider's own cell or a route cell within 40 m not R0 live? Then the ride holds (pose.s
// stops, the speed is kept) until it is, or until the hold has lasted 90 s (the cells it waited for are let go). The
// stream's budget rises from 6 to 24 ms a frame as the nearest cold route cell comes from 2.5 km to 300 m, and backs off
// to 12 ms while the frame time average is over 22 ms. The loop says what a cell needs (needOf: its stream, its roads,
// its downloads) and how the frames go (the EMA); the walk comes from the stream policy (E6: a null walk, the plane's, is the idle frame). Same evaluation order as the
// old block (byte-identical harness); one reused decision, no allocation in a frame.
// E7a: the null walk takes the policy's own nearest cold cell (HoldFrame.coldM, the plane's band ahead): no hold, but the
// same ramp and back-off as a ride once the world is loaded.

import type { CellId } from '../v2/cells'
import { cellKey } from '../v2/cells'
import type { AheadWalk } from './stream-policy'

/** Frame budget of the cell stream while riding, ms */
export const STREAM_BUDGET_MS = 6
/** Budget while holding (and while the rider's 3x3 is not drawn yet), ms */
export const LOAD_BUDGET_MS = 24
/** The ride holds for a cold route cell this close ahead, m */
export const HOLD_AHEAD_M = 40
/** The ramp: the floor while the nearest cold route cell is this far or further, m */
export const RAMP_FAR_M = 2500
/** ... the ceiling once it is this close, m */
export const RAMP_NEAR_M = 300
/** The budget backs off to this when the frame time average is over FRAME_BACKOFF_MS (a phone that cannot spare the ramp) */
export const RAMP_BACKOFF_MS = 12
export const FRAME_BACKOFF_MS = 22
/** A cell the ride has held for this long is let go (stat holdGiveUps) */
export const HOLD_GIVEUP_MS = 90_000
/** The let-go set is forgotten past this many cells */
const GAVE_UP_MAX = 60

/** What a route cell is waiting for */
export type CellNeed = 'live' | 'building' | 'downloading' | 'roads'
export type HoldReasonKind = Exclude<CellNeed, 'live'>

/** The stream budget (ms a frame) for the nearest not-live route cell `edgeM` away: floor far, ceiling near */
export function rampBudgetMs(edgeM: number, floorMs: number, ceilMs: number): number {
  if (!(edgeM < RAMP_FAR_M)) return floorMs
  if (edgeM <= RAMP_NEAR_M) return ceilMs
  const t = (RAMP_FAR_M - edgeM) / (RAMP_FAR_M - RAMP_NEAR_M)
  return floorMs + (ceilMs - floorMs) * t
}

/** Downloading outranks road data, which outranks building */
function rank(n: HoldReasonKind): number {
  return n === 'downloading' ? 3 : n === 'roads' ? 2 : 1
}

/** The text the HUD shows while the ride holds */
export function holdText(reason: HoldReasonKind): string {
  return reason === 'building' ? 'loading the road ahead: building' : reason === 'roads' ? 'loading the road ahead: road data' : 'loading the road ahead: downloading'
}

/** Counts holds and the time spent in them */
export class HoldTracker {
  holds = 0
  holdMs = 0
  reason: HoldReasonKind | null = null
  private since = 0
  /** Call once a frame with the reason (or null) and a clock in ms. Returns true when this call started a hold */
  update(nowMs: number, reason: HoldReasonKind | null): boolean {
    let started = false
    if (reason && !this.reason) {
      this.holds++
      this.since = nowMs
      started = true
    } else if (reason) {
      this.holdMs += nowMs - this.since
      this.since = nowMs
    } else if (this.reason) {
      this.holdMs += nowMs - this.since
    }
    this.reason = reason
    return started
  }
}

/** This frame's decision: one object per StreamHold, rewritten by update() / idle() */
export interface HoldDecision {
  /** Why the ride holds, or null */
  reason: HoldReasonKind | null
  /** reason !== null: the vehicle does not step this frame (the old state.holdLoad) */
  holding: boolean
  /** The ramp's wish for the cell stream this frame once the world is loaded, ms (the old streamWant; E5: stream-budget.ts makes the final call) */
  rampMs: number
  /** Route distance to the nearest cell ahead that is not R0 live (0 = the rider's own, Infinity = none) */
  nearestCold: number
}

export interface HoldFrame {
  /** Clock, ms */
  t: number
  /** The rider's cell (the pose the frame starts from) */
  own: CellId
  /** Pose.s the frame starts from */
  s: number
  /** The policy's walk; null = a policy with no route (the plane, E6): no hold, the fixed budget, nothing cold */
  walk: AheadWalk | null
  /** The ride could hold this frame (ready once, not paused, finished, in a countdown or boosted) */
  mayHold: boolean
  /** The rider's 3x3 stands: the ramp applies */
  loaded: boolean
  /** The frame time average, ms */
  frameEma: number
  /** E7a, a null walk only: the policy's nearest cold cell, m (StreamPolicy.nearestCold; absent or Infinity = none) */
  coldM?: number
}

export interface StreamHoldOpts {
  /** False = `?w3dlookahead=off`: the fixed budget, never a hold (the stats still run) */
  on: boolean
  /** What the cell needs before the ride may enter it (called for the own cell and each route cell within the lookahead, every frame) */
  needOf: (cell: CellId, nowMs: number) => CellNeed
}

export class StreamHold {
  readonly on: boolean
  readonly trk = new HoldTracker()
  readonly decision: HoldDecision = { reason: null, holding: false, rampMs: STREAM_BUDGET_MS, nearestCold: Infinity }
  /** The cells the hold waits for this frame (keys), blocking[0 .. blockingN) */
  readonly blocking: string[] = []
  blockingN = 0
  /** Route distance to each route cell's edge at the last frame that saw it (the stats read where a cell's build started) */
  readonly edges = new Map<string, number>()
  /** Cells a hold gave up on (not waited for again) */
  readonly gaveUp = new Set<string>()
  giveUps = 0
  /** The rider's cell key this frame (made when the cell changes) */
  ownKey = ''
  /** Clock when the current hold started, 0 = none */
  private since = 0
  private ownX = -1
  private ownY = -1
  private readonly needOf: (cell: CellId, nowMs: number) => CellNeed

  constructor(opts: StreamHoldOpts) {
    this.on = opts.on
    this.needOf = opts.needOf
  }

  update(fr: HoldFrame): HoldDecision {
    const { t, own, walk } = fr
    // E6: no route, nothing to wait for. Explicitly the idle frame: the own cell is not asked (a plane's high band has no R0
    // cell under it, ever, and would hold forever), no cell is cold, nothing blocks
    if (walk === null) {
      this.blockingN = 0
      const cold = fr.coldM ?? Infinity
      this.decision.nearestCold = cold
      const d = this.idle(t)
      if (this.on && fr.loaded && cold < RAMP_FAR_M) {
        d.rampMs = rampBudgetMs(cold, STREAM_BUDGET_MS, LOAD_BUDGET_MS)
        if (d.rampMs > RAMP_BACKOFF_MS && fr.frameEma > FRAME_BACKOFF_MS) d.rampMs = RAMP_BACKOFF_MS
      }
      return d
    }
    if (own.x !== this.ownX || own.y !== this.ownY) {
      this.ownX = own.x
      this.ownY = own.y
      this.ownKey = cellKey(own)
    }
    const ownKey = this.ownKey
    const ds = fr.s - walk.fromS
    let best: HoldReasonKind | null = null
    let nearestCold = Infinity
    this.blockingN = 0
    const ownN = this.needOf(own, t)
    if (ownN !== 'live') {
      nearestCold = 0
      if (!this.gaveUp.has(ownKey)) {
        best = ownN
        this.block(ownKey)
      }
    }
    const { entries, keys } = walk
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]
      if (e.atM > walk.aheadM) break
      const edge = e.atM - ds
      const k = keys[i]
      this.edges.set(k, edge)
      if (edge < 0 || k === ownKey) continue
      const need = this.needOf(e.cell, t)
      if (need === 'live') continue
      nearestCold = Math.min(nearestCold, edge)
      if (edge <= HOLD_AHEAD_M && !this.gaveUp.has(k)) {
        if (best === null || rank(need) > rank(best)) best = need
        this.block(k)
      }
    }
    let reason = this.on && fr.mayHold ? best : null
    if (reason && this.since > 0 && t - this.since > HOLD_GIVEUP_MS) {
      for (let i = 0; i < this.blockingN; i++) this.gaveUp.add(this.blocking[i])
      this.giveUps++
      reason = null
    }
    if (this.gaveUp.size > GAVE_UP_MAX) this.gaveUp.clear()
    if (this.trk.update(t, reason)) this.since = t
    if (!reason) this.since = 0
    const d = this.decision
    d.reason = reason
    d.holding = reason !== null
    d.nearestCold = nearestCold
    let budget = this.on && fr.loaded ? rampBudgetMs(nearestCold, STREAM_BUDGET_MS, LOAD_BUDGET_MS) : STREAM_BUDGET_MS
    if (d.holding) budget = LOAD_BUDGET_MS
    else if (this.on && budget > RAMP_BACKOFF_MS && fr.frameEma > FRAME_BACKOFF_MS) budget = RAMP_BACKOFF_MS
    d.rampMs = budget
    return d
  }

  /** A frame with no route to ride: the fixed budget, and a hold in progress ends (its start clock is kept, as before) */
  idle(t: number): HoldDecision {
    const d = this.decision
    d.rampMs = STREAM_BUDGET_MS
    if (d.holding) {
      d.holding = false
      d.reason = null
      this.trk.update(t, null)
    }
    return d
  }

  private block(k: string): void {
    if (this.blockingN < this.blocking.length) this.blocking[this.blockingN] = k
    else this.blocking.push(k)
    this.blockingN++
  }
}

// The cell stream's frame budget (E5, audit O1). Once a frame the engine asks how many milliseconds cells.tick may spend
// building. Until E5 the answer was a fixed slice (6 ms riding, the E2 ramp up to 24 ms toward a cold route cell, 24 ms
// while loading or holding, 40 ms for the review boost) that did not know whether the frame's own work had taken 4 ms or 14.
// Now the stream takes the time the frame has left: `min(ramp, target - body)` with a 60 Hz frame of 14.5 ms (2 ms of slack
// under 16.7) and the body as the main thread's CPU work of the last frames (the EMA below), never under a 2 ms floor so a
// cold cell still lands. The ramp wins outright when a hold is in force, before the rider's 3x3 stands, or when a cold cell
// is within the hold distance: a hold is worse than one long frame. `?w3dstream=fixed` keeps the old answer for A/B.
//
// The module owns the rule and the body meter, nothing else: the ramp and the hold are StreamHold's (stream-hold.ts), the
// clock reads are the engine's (engine.ts), the GPU side is O2's governor. Pure TS, no allocation in a frame.

import { HOLD_AHEAD_M, LOAD_BUDGET_MS } from './stream-hold'

/** The review tool's boost, ms */
export const BOOST_BUDGET_MS = 40
/** The frame the stream fits into: 60 Hz (16.7 ms) less 2.2 ms of slack for the compositor and the GC, ms */
export const FRAME_TARGET_MS = 14.5
/** The least the stream gets on a riding frame, whatever the body took, ms (after the ?w3dcpu scale since E6) */
export const BUDGET_FLOOR_MS = 2
/** The body EMA's span in frames (alpha = 2 / (N + 1): a one-frame spike is down to 13 % of itself 8 frames later) */
export const BODY_EMA_FRAMES = 8
/** The body the meter starts from before the first measured frame, ms (half a 60 Hz frame) */
export const BODY_START_MS = 8
/** A frame body longer than this counts as this much in the EMA (a background tab, a debugger stop), ms */
export const BODY_CLAMP_MS = 100

const BODY_ALPHA = 2 / (BODY_EMA_FRAMES + 1)

/** What the budget is decided from. One object per stream, rewritten every frame */
export interface StreamBudgetInput {
  /** StreamHold's wish: the ramp toward the nearest cold route cell (with its backoff), or the load budget while holding, ms */
  rampMs: number
  /** The ride holds at a cell edge this frame */
  holding: boolean
  /** The review tool's boost */
  boost: boolean
  /** E7a-2: the rule's loading-screen budget while not loaded (ReadyRule.loadMs), ms; 0 = none */
  loadMs: number
  /** The rider's 3x3 stood once */
  loaded: boolean
  /** The main thread's frame body without the stream's own build time (the EMA), ms */
  bodyMs: number
  /** Route distance to the nearest route cell ahead that is not R0 live (0 = the rider's own, Infinity = none), m */
  nearestColdM: number
  /** FRAME_TARGET_MS unless a test or a governor says otherwise */
  targetMs: number
  /** BUDGET_FLOOR_MS unless a test or a governor says otherwise */
  floorMs: number
  /** ?w3dcpu=N: the stream gets 1/N of the granted budget (the harness's slow-phone proxy) */
  cpuScale: number
  /** ?w3dstream=fixed: the pre-E5 answer (the ramp or the load budget, no body) */
  fixed: boolean
}

/** A fresh input with the default target and floor */
export function streamBudgetInput(cpuScale = 1, fixed = false): StreamBudgetInput {
  return { rampMs: 0, holding: false, boost: false, loadMs: 0, loaded: false, bodyMs: BODY_START_MS, nearestColdM: Infinity, targetMs: FRAME_TARGET_MS, floorMs: BUDGET_FLOOR_MS, cpuScale, fixed }
}

/**
 * The budget granted this frame, ms, before the ?w3dcpu scale: what the dev hook `budgetMs` and the `stream-budget`
 * attribute report. Boost 40; not loaded or holding: the load budget; a cold cell within the hold distance: the ramp;
 * otherwise the time the frame has left, capped by the ramp, never under the floor
 */
export function grantMs(b: StreamBudgetInput): number {
  if (b.boost) return BOOST_BUDGET_MS
  if (b.loadMs > 0) return b.loadMs
  if (!b.loaded) return LOAD_BUDGET_MS
  if (b.fixed || b.holding || b.nearestColdM <= HOLD_AHEAD_M) return b.rampMs
  return Math.max(b.floorMs, Math.min(b.rampMs, b.targetMs - b.bodyMs))
}

/**
 * The ms handed to cells.tick: the grant, divided by ?w3dcpu where the old loop divided it (not the boost). On the
 * frame-left path the floor applies after the divide (E6): a slow phone still gets 2 ms a frame, not 2 / N, so a cold
 * cell lands. At cpu 1 the two orders give the same number (max(f, x) / 1 = max(f, x / 1))
 */
export function budgetFor(b: StreamBudgetInput): number {
  if (b.boost) return BOOST_BUDGET_MS
  if (b.loadMs > 0) return b.loadMs
  if (!b.loaded || b.fixed || b.holding || b.nearestColdM <= HOLD_AHEAD_M) return grantMs(b) / b.cpuScale
  return Math.max(b.floorMs, Math.min(b.rampMs, b.targetMs - b.bodyMs) / b.cpuScale)
}

/**
 * The main thread's frame body, smoothed over about BODY_EMA_FRAMES frames. `fixedMs` (the harness's HARNESS_BODY_MS
 * through ?w3dbody) pins it: no clock is read and the EMA never moves, so two runs stay byte-identical
 */
export class BodyMeter {
  /** The EMA, ms */
  ms: number
  /** The last frame's body as noted, ms */
  last: number
  readonly fixedMs: number | null

  constructor(fixedMs: number | null = null) {
    this.fixedMs = fixedMs
    this.ms = fixedMs ?? BODY_START_MS
    this.last = this.ms
  }

  /** One frame's body, ms (ignored when fixed) */
  note(bodyMs: number): void {
    if (this.fixedMs !== null) return
    const b = bodyMs > BODY_CLAMP_MS ? BODY_CLAMP_MS : bodyMs < 0 ? 0 : bodyMs
    this.last = b
    this.ms += (b - this.ms) * BODY_ALPHA
  }
}

/** ?w3dbody=N (dev): a fixed body in ms, or null to measure it. The harness sets it from HARNESS_BODY_MS under HARNESS_DET */
export function fixedBodyOf(param: string | null | undefined): number | null {
  if (param === null || param === undefined || param === '') return null
  const v = Number(param)
  return Number.isFinite(v) && v >= 0 ? v : null
}

// The loader's rule (E7a): when the world around a vehicle stands well enough to start, and how far along it is (the load
// bar). The stream policy owns it (StreamPolicy.readyRule()), the engine stream counts it once a frame until the world is
// loaded (engine-stream.ts), the game's loader decides with readyBy() on its own clock.
//   The ride (CORE_READY_RULE): the rider's 3x3 drawn at R0, nine cells, or one cell after 30 s. Byte for byte the rule the
//     loader had since J13 (`core >= R0_CELLS || (core > 0 && elapsed > READY_TIMEOUT_MS)`), the clock read only when the
//     timeout can decide (one cell or more standing, fewer than nine).
// A count is one object per caller, rewritten in place: no allocation a frame. Pure TS, no three.js.

import { R0_CELLS } from '../v2/cell-budget'
import type { Ring } from '../v2/cell-plan'

/** The ride starts with fewer than nine R0 cells live after this long (one live at least), ms */
export const RIDE_READY_TIMEOUT_MS = 30000

/** Why the loader said ready: the rule's cells stood, or the timeout let it start with fewer */
export type ReadyBy = 'band' | 'timeout'

/** What a rule reads of the cell stream (the engine stream makes one; tests fake it) */
export interface ReadyView {
  /** The centre's 3x3 drawn (cell-stream coreLive: R0 within the R0 radius, any ring with no R0) */
  coreLive(): number
  /** The ring a cell is drawn in, or null */
  ringOfKey(key: string): Ring | null
  /** The far rings reached their first horizon (data-horizon) */
  horizon(): boolean
  /** The cell (cellIndexOf integer, its key) is queued or being built: the stream will draw it */
  planned(index: number, key: string): boolean
}

/** The loader's progress: `done` of `total` (the load bar), `any`: something stands to start on (the timeout's floor) */
export interface ReadyCount {
  done: number
  total: number
  any: boolean
}

export interface ReadyRule {
  /** The last resort, ms on the loader's clock */
  readonly timeoutMs: number
  /** The count waits on the far rings' first horizon (the far build then runs beside the stream until it stands) */
  readonly horizon?: boolean
  /**
   * E7a-2: until the count is done the stream takes this many ms a frame, whatever the frame has left (a loading screen:
   * nothing moves, the game draws rarely, the frame rate can drop). Absent: the loader's usual LOAD_BUDGET_MS
   */
  readonly loadMs?: number
  /** This frame's count into `out` (returned) */
  count(view: ReadyView, out: ReadyCount): ReadyCount
}

/** A count that is not done (the loader's before the first frame) */
export function readyCount(): ReadyCount {
  return { done: 0, total: 1, any: false }
}

/** The ride's rule: the rider's nine R0 cells, or one after 30 s */
export const CORE_READY_RULE: ReadyRule = Object.freeze({
  timeoutMs: RIDE_READY_TIMEOUT_MS,
  count(view: ReadyView, out: ReadyCount): ReadyCount {
    const core = view.coreLive()
    out.done = core
    out.total = R0_CELLS
    out.any = core > 0
    return out
  },
})

/**
 * The loader's decision: 'band' when the count is complete, 'timeout' when something stands and the loader waited longer
 * than `timeoutMs`, else null. `elapsedMs` is read only when the timeout can decide (the ride's clock read stays where it was)
 */
export function readyBy(c: ReadyCount, timeoutMs: number, elapsedMs: () => number): ReadyBy | null {
  if (c.done >= c.total) return 'band'
  return c.any && elapsedMs() > timeoutMs ? 'timeout' : null
}

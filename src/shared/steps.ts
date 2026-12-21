// Long builds as generators, so the world can stream while the rider rides: a build yields
// between small pieces of work (`yield`), or hands back a promise to wait for (a tile, a
// triangulation in the worker: `yield* wait(p)`). The frame loop runs a build for a few
// milliseconds per frame (Slicer); tests and one-shot callers run it to the end (runSync).

/** What a build yields: nothing (a place to pause) or a promise to wait for */
export type Step = void | Promise<unknown>
export type Steps<T> = Generator<Step, T, unknown>

/** The value, or the promise's value once the runner has waited for it */
export function* wait<T>(v: T | Promise<T>): Generator<Step, T, unknown> {
  if (v instanceof Promise) return (yield v) as T
  return v
}

/** Pause every `every` calls (a loop counter): `if (pause(i, 256)) yield` */
export function pause(i: number, every: number): boolean {
  return i > 0 && i % every === 0
}

/** Run a build to its end, synchronously (a build that waits on a promise throws) */
export function runSync<T>(g: Steps<T>): T {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
    if (r.value instanceof Promise) throw new Error('runSync: this build waits on a promise')
  }
}

/** What a build is doing now (it sets this; a slicer notes it beside its longest piece) */
export const stepLabel = { now: '' }

/** Longest stretch of work a slice ran, in milliseconds, and how many ran over a limit */
export interface SliceStats {
  slices: number
  maxMs: number
  /** stepLabel at the end of the longest piece */
  maxAt: string
  /** The five longest pieces, ms and label */
  top: Array<[number, string]>
  over: number
  totalMs: number
  /** Time parked on yielded promises (a worker job, tiles), ms of wall time */
  waitMs: number
}

/**
 * Runs one build at a time in time slices. `tick(budget)` resumes it until the budget is spent
 * (each piece between two yields runs whole, so pieces must stay small); a yielded promise
 * parks the build until it settles
 */
export class Slicer<T> {
  private g: Steps<T> | null
  private waiting = false
  private input: unknown = undefined
  private failure: unknown = null
  private readonly onDone: (v: T) => void
  private readonly onError: (e: unknown) => void
  readonly stats: SliceStats = { slices: 0, maxMs: 0, maxAt: '', top: [], over: 0, totalMs: 0, waitMs: 0 }
  /** A slice longer than this counts as over (a dropped frame on a phone) */
  overMs = 20

  constructor(g: Steps<T>, onDone: (v: T) => void, onError: (e: unknown) => void) {
    this.g = g
    this.onDone = onDone
    this.onError = onError
  }

  get done(): boolean {
    return this.g === null
  }

  get parked(): boolean {
    return this.waiting
  }

  /** Run for about `budgetMs`; returns the time spent */
  tick(budgetMs: number, now: () => number = () => performance.now()): number {
    if (!this.g || this.waiting) return 0
    const t0 = now()
    let t = t0
    let piece = t0
    try {
      while (this.g && !this.waiting) {
        const r = this.failure !== null ? this.g.throw(this.failure) : this.g.next(this.input)
        this.failure = null
        this.input = undefined
        const t1 = now()
        const ms = t1 - piece
        piece = t1
        if (ms > this.stats.maxMs) {
          this.stats.maxMs = ms
          this.stats.maxAt = stepLabel.now
        }
        if (ms > this.overMs) this.stats.over++
        const top = this.stats.top
        if (top.length < 5 || ms > top[top.length - 1][0]) {
          top.push([+ms.toFixed(1), stepLabel.now])
          top.sort((a, b) => b[0] - a[0])
          if (top.length > 5) top.length = 5
        }
        this.stats.slices++
        t = t1
        if (r.done) {
          this.g = null
          this.onDone(r.value)
          break
        }
        if (r.value instanceof Promise) {
          this.waiting = true
          const parked = now()
          const back = () => { this.waiting = false; this.stats.waitMs += now() - parked }
          r.value.then((v) => { this.input = v; back() }, (e) => { this.failure = e ?? new Error('failed'); back() })
          break
        }
        if (t - t0 >= budgetMs) break
      }
    } catch (e) {
      this.g = null
      this.onError(e)
    }
    this.stats.totalMs += t - t0
    return t - t0
  }

  /** Stop the build (its generator is closed) */
  cancel(): void {
    try {
      this.g?.return(undefined as T)
    } catch {
      // A build that throws on close: nothing to keep
    }
    this.g = null
  }
}

/** Pace older Intel HD laptop GPUs at 30 Hz with a 39 Hz ceiling. VSync stays in
 * charge of presentation. Carry small timing errors to the next tick so
 * 59.94 Hz and fractional refresh rates don't drop to 20 Hz. */
export class RidePacer {
  private readyAt: number | undefined
  private due = 0
  private lastDraw = 0
  private firstOpportunity = 0
  private recoveryMs = 0
  private previewAt = -Infinity
  private lastTick = 0
  private clearMs = 0
  private misses = 0
  private cruising = false

  /** Let the initial batch of meshes and textures settle at 30 Hz before
   * borrowing spare refreshes for distant scenery or faster presentation. */
  settling(now: number, ready: boolean): boolean {
    if (!ready) return true
    this.readyAt ??= now
    return now - this.readyAt < 25_000
  }

  // Look at every vsync, including skipped draws. Require sustained spare
  // refreshes and a full streaming buffer before spending more GPU time.
  private adapt(now: number, spare: boolean) {
    const dt = now - this.lastTick
    this.lastTick = now
    if (!spare || dt > 42 || dt <= 0) {
      this.clearMs = this.misses = 0
      this.cruising = false
    } else {
      this.misses = Math.max(0, this.misses + (dt > 22 ? 12 : -1))
      if (this.misses >= 24) {
        this.clearMs = this.misses = 0
        this.cruising = false
      } else {
        this.clearMs += dt
        if (this.clearMs >= 3000) this.cruising = true
      }
    }
  }

  /** During loading the stream keeps ticking. Draw the initial preview,
   * every newly visible cell and a heartbeat for animated elements. */
  preview(now: number, changed: boolean): boolean {
    if (!changed && now - this.previewAt < 100) return false
    this.previewAt = now
    return true
  }

  /** Don't count deliberate pacing waits as pressure on the renderer.
   * Keep the full cost of missed presentation deadlines. */
  resolutionMs(frameMs: number): number {
    return this.recoveryMs > 0 && frameMs < 40 ? Math.min(frameMs, this.recoveryMs) : frameMs
  }

  /** Called only on skipped refreshes. The animation timestamp can be old
   * when the browser is busy, so check the real clock before doing work.
   * Leave 8 ms for an indivisible piece to overrun and the browser to present. */
  spareBudget(clockMs: number, grantMs: number): number {
    return grantMs > 0 && grantMs <= 3 && this.due - clockMs >= grantMs + 8 ? grantMs : 0
  }

  take(now: number, active: boolean, spare = false): boolean {
    this.adapt(now, active && spare)
    if (!active) {
      this.due = this.firstOpportunity = this.recoveryMs = 0
      return true
    }
    const interval = 1000 / (this.cruising ? 39 : 30)
    if (now + 1.5 < this.due) {
      if (!this.firstOpportunity) this.firstOpportunity = now - this.lastDraw
      return false
    }
    this.recoveryMs = this.firstOpportunity
    this.firstOpportunity = 0
    this.lastDraw = now
    // Keep at most half a frame of debt. Never burst after a stall.
    this.due = this.due && now < this.due + interval
      ? Math.max(this.due + interval, now + interval / 2)
      : now + interval
    return true
  }
}

export function needsRidePacing(renderer: string): boolean {
  return /intel.*\bU?HD Graphics (?:[456]\d{2}|[45]\d{3})\b/i.test(renderer)
}

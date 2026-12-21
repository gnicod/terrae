/** Keep the HUD at native resolution. Only the WebGL buffer changes size, in
 * discrete steps after sustained pressure or headroom. Ignore tab resumes. */
export class RideResolution {
  private scale = 1
  private samples = 0
  private elapsed = 0
  private fast = 0
  private slow = 0
  private late = 0
  readonly integrated: boolean

  constructor(renderer: string) {
    this.integrated = /intel|\bU?HD Graphics/i.test(renderer) && !/\bArc\b/i.test(renderer)
  }

  shadowSize(tierSize: number, desktop: boolean) {
    // Integrated desktop GPUs share memory bandwidth with terrain streaming.
    return desktop ? Math.max(this.integrated ? 1024 : 2048, tierSize) : tierSize
  }

  get underPressure(): boolean {
    return this.scale < 1
  }

  ratio(width: number, height: number, cap: number, auto: boolean) {
    if (!auto) return cap
    const ceiling = this.integrated ? Math.sqrt(1_440_000 / Math.max(1, width * height)) : cap
    return Math.min(cap, Math.max(0.35, Math.min(cap, ceiling) * this.scale))
  }

  step(ms: number, openWorld = false): boolean {
    if (!(ms > 0 && ms < 250)) return false
    // One long tile upload is CPU work. Downscaling the road for the
    // next several seconds does little to prevent it. Count the pressure
    // of sustained low frame rates while bounding isolated outliers.
    this.elapsed += this.integrated ? Math.min(ms, 66) : ms
    if (ms > 34) this.late++
    this.samples++
    if (this.elapsed < 1500) return false
    const mean = this.elapsed / this.samples
    // Frequent missed deadlines in an open world matter even if a run
    // of very quick frames pulls the average down. Ignore isolated uploads.
    const uneven = openWorld && this.integrated && mean > 23 && this.late > Math.max(2, this.samples * .085)
    this.elapsed = this.samples = this.late = 0
    this.fast = mean < 23 ? this.fast + 1 : 0
    // Reserve a few milliseconds for a bend into a village. Give the
    // foreground lighting a single step of headroom before dropping any
    // effects. A 30 Hz display must not trigger successive reductions.
    const limit = openWorld && this.integrated && this.scale === 1 ? 30 : 34
    this.slow = mean > limit || (uneven && this.scale > .77) ? this.slow + 1 : 0
    const before = this.scale
    if (this.slow >= 2) this.scale = Math.max(0.64, this.scale - 0.12)
    if (this.fast >= 5) this.scale = Math.min(1, this.scale + 0.12)
    if (before === this.scale) return false
    this.fast = this.slow = 0
    return true
  }
}

/** Count intervals between actual draws, including skipped frames and stalls.
 * The physics clock caps long steps, so it cannot measure frame pacing. */
export class RideFrameWindow {
  private start = 0
  private last?: number
  private intervals: number[] = []

  reset() {
    this.last = undefined
    this.intervals.length = 0
  }

  draw(now: number) {
    if (this.last === undefined) {
      this.start = this.last = now
      return
    }
    if (now <= this.last) return
    this.intervals.push(now - this.last)
    this.last = now
    const elapsed = now - this.start
    if (elapsed < 600) return
    const n = this.intervals.length
    this.intervals.sort((a, b) => a - b)
    const p95Ms = Math.round(this.intervals[Math.ceil(0.95 * n) - 1])
    this.start = now
    this.intervals.length = 0
    return { fps: Math.round(n * 1000 / elapsed), p95Ms }
  }
}

/** A single asynchronous draw sample every twelve frames. Some devices
 * suppress the extension for privacy. Never wait for an outstanding query. */
export function drawTimer(gl: WebGL2RenderingContext) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number
    GPU_DISJOINT_EXT: number
  } | null
  if (!ext) return
  const query = gl.createQuery()
  if (!query) return
  let pending = false
  let drawing = false
  let skip = 0
  return {
    begin() {
      if (gl.isContextLost()) return
      let ms: number | undefined
      if (pending) {
        if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return
        const elapsed = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT) && elapsed > 0 && elapsed < 250) ms = elapsed
        pending = false
      }
      if (skip-- > 0 || gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return ms
      skip = 11
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
      drawing = true
      return ms
    },
    end() {
      if (!drawing) return
      gl.endQuery(ext.TIME_ELAPSED_EXT)
      drawing = false
      pending = true
    },
    dispose() {
      gl.deleteQuery(query)
    },
  }
}

/** Protect foreground objects. Ease distant foliage toward its existing
 * silhouette first, with more headroom required to restore the full tier. */
export class SceneryBudget {
  private cost = 0
  private samples = 0
  private late = 0
  private gpuCost = 0
  private measured = 0
  private fast = 0
  private target = 0
  private level = 0

  get underPressure() {
    return this.level > 0.2
  }

  step(ms: number, drawMs?: number) {
    if (!(ms > 0 && ms < 250)) return this.level
    this.cost += Math.min(ms, 66)
    this.samples++
    if (ms > 34) this.late++
    if (drawMs !== undefined) {
      this.gpuCost += drawMs
      this.measured++
    }
    if (this.cost >= 1000) {
      const mean = this.cost / this.samples
      const gpu = this.measured >= 2 ? this.gpuCost / this.measured : 0
      // A village may miss the frame deadline even when its mean is low.
      // Ignore a single upload and leave room for jitter on 30 Hz displays.
      const slow = this.late > Math.max(1, this.samples * 0.05) || mean > 34 || gpu > 27
      this.fast = !slow && mean < 26 && gpu < 21 ? this.fast + 1 : 0
      if (slow) this.target = Math.min(1, this.target + 0.5)
      if (this.fast >= 3) {
        this.target = Math.max(0, this.target - 0.25)
        this.fast = 0
      }
      this.cost = this.samples = this.late = this.gpuCost = this.measured = 0
    }
    this.level += (this.target - this.level) * Math.min(1, ms / 380)
    return this.level
  }
}

// A low-res JPEG of a WebGL canvas for the ride telemetry's Mark button (RT1). The canvas is not
// created with preserveDrawingBuffer, so it can only be read in the task that drew it: a world asks
// `CaptureQueue.flush(canvas)` right after its render, which copies the frame into a small 2D canvas
// at once (synchronous); the JPEG encoding of that copy is asynchronous and free to take its time.

export const CAPTURE_WIDTH = 480
export const CAPTURE_QUALITY = 0.6
export const CAPTURE_MAX_BYTES = 60 * 1024

/** JPEG qualities tried in turn until one fits the byte cap */
export const CAPTURE_QUALITIES = [CAPTURE_QUALITY, 0.45, 0.3, 0.2] as const

/** Size of the copy: CAPTURE_WIDTH wide (never larger than the source), same aspect */
export function captureSize(w: number, h: number): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 0, h: 0 }
  const cw = Math.min(CAPTURE_WIDTH, w)
  return { w: cw, h: Math.max(1, Math.round((h * cw) / w)) }
}

/** The frame as a small 2D canvas, or null when the source is empty or 2D is not available */
export function copySmall(src: HTMLCanvasElement): HTMLCanvasElement | null {
  const size = captureSize(src.width, src.height)
  if (!size.w) return null
  const out = document.createElement('canvas')
  out.width = size.w
  out.height = size.h
  const ctx = out.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(src, 0, 0, size.w, size.h)
  return out
}

const toBlob = (c: HTMLCanvasElement, q: number) => new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', q))

/** JPEG at 0.6, lower qualities when it is over 60 KB; null when even the last is too big */
export async function encodeJpeg(c: HTMLCanvasElement): Promise<Blob | null> {
  for (const q of CAPTURE_QUALITIES) {
    const b = await toBlob(c, q)
    if (b && b.size <= CAPTURE_MAX_BYTES) return b
  }
  return null
}

/** Requests wait here until the world's next frame; the world flushes after its render */
export class CaptureQueue {
  private waiting: Array<(b: Blob | null) => void> = []

  get pending(): boolean {
    return this.waiting.length > 0
  }

  request(): Promise<Blob | null> {
    return new Promise((res) => this.waiting.push(res))
  }

  /** Call right after the render, in the same task */
  flush(src: HTMLCanvasElement, encode: typeof encodeJpeg = encodeJpeg): void {
    if (!this.waiting.length) return
    const waiting = this.waiting
    this.waiting = []
    let copy: HTMLCanvasElement | null = null
    try {
      copy = copySmall(src)
    } catch {
      copy = null
    }
    const done = copy ? encode(copy).catch(() => null) : Promise.resolve(null)
    for (const res of waiting) void done.then(res)
  }

  /** The world is gone: nobody waits forever */
  clear(): void {
    const waiting = this.waiting
    this.waiting = []
    for (const res of waiting) res(null)
  }
}

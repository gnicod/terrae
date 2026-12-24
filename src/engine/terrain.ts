import { isFullTile, type TileKey, type TileFetcher } from './dem'

interface Parent { pixels: Uint8ClampedArray; bytes: number }

// One lossless 512px Terrarium parent contains four of Terrae's 256px
// tiles at the next zoom. Never interpolate encoded RGB heights.
async function readParent(url: string): Promise<Parent> {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), mode: 'cors', credentials: 'omit' })
  if (!res.ok) throw new Error('Terrain unavailable')
  const blob = await res.blob()
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  try {
    if (bitmap.width !== 512 || bitmap.height !== 512) throw new Error('Unexpected terrain size')
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(512, 512)
      : Object.assign(document.createElement('canvas'), { width: 512, height: 512 })
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!ctx) throw new Error('No terrain decoder')
    ctx.drawImage(bitmap, 0, 0)
    return { pixels: ctx.getImageData(0, 0, 512, 512).data, bytes: blob.size }
  } finally {
    bitmap.close()
  }
}

export function terrain512(template: string, fallback: TileFetcher,
  fineFallback: (tile: TileKey, signal: AbortSignal) => Promise<Parent | null>, load = readParent) {
  const parents = new Map<string, Promise<Parent>>()
  async function get(tile: TileKey, signal: AbortSignal) {
    const { z, x, y } = tile
    signal.throwIfAborted()
    const url = template.replace('{z}', String(z - 1)).replace('{x}', String(x >> 1)).replace('{y}', String(y >> 1))
    let pending = parents.get(url)
    const fresh = !pending
    if (!pending) {
      // Sibling tiles may have different signals. Give the shared request
      // its own timeout so cancelling one cell does not lose its neighbours.
      pending = load(url).catch(error => {
        if (parents.get(url) === pending) parents.delete(url)
        throw error
      })
    }
    parents.delete(url)
    parents.set(url, pending)
    if (parents.size > 12) parents.delete(parents.keys().next().value!)
    const parent = await pending
    signal.throwIfAborted()
    const pixels = new Uint8ClampedArray(256 * 256 * 4)
    for (let row = 0; row < 256; row++) {
      const offset = ((y % 2 * 256 + row) * 512 + x % 2 * 256) * 4
      pixels.set(parent.pixels.subarray(offset, offset + 1024), row * 1024)
    }
    if (!isFullTile(pixels, 256, 256)) throw new Error('Incomplete terrain')
    return { pixels, bytes: fresh ? parent.bytes : 0 }
  }
  const dem: TileFetcher = async (tile, signal) => {
    try {
      return (await get(tile, signal)).pixels
    } catch {
      return signal.aborted ? null : fallback(tile, signal)
    }
  }
  const hires = async (tile: TileKey, signal: AbortSignal) => {
    try {
      return await get(tile, signal)
    } catch {
      return signal.aborted ? null : fineFallback(tile, signal)
    }
  }
  return { dem, hires }
}

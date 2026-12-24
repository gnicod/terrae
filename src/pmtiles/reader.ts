import { PMTiles, type Source } from 'pmtiles'
import { exactTile, type Region } from './regions.js'
import { decodeTile, expandTile, type PackedTile } from './codec.js'

type Layer = 'graph' | 'features' | 'elements' | 'marks'
export interface RequestTile { z: number; x: number; y: number; layer: Layer }
const bad = () => { throw new Error('Regional archive unavailable') }

// Only the engine's exact tile queries. Arbitrary boxes and polyline corridors
// still need the API's spatial filters.
export function requestedTile(url: string): RequestTile | undefined {
  const { pathname, searchParams: q } = new URL(url, 'https://localhost/')
  if (q.has('line')) return
  if (pathname.endsWith('/world/roads')) {
    if (q.get('z') !== '13' || !q.get('x') || !q.get('y')) return
    const x = Number(q.get('x')), y = Number(q.get('y'))
    if ([x, y].every(n => Number.isInteger(n) && n >= 0 && n < 8192)) return { z: 13, x, y, layer: 'graph' }
    return
  }
  const layer = pathname.endsWith('/world/extras') ? 'features' : pathname.endsWith('/pois/crossings') ? 'elements'
    : pathname.endsWith('/world/marks') ? 'marks' : null
  const bbox = q.get('bbox')?.split(',').map(Number)
  if (!layer || bbox?.length !== 4 || !bbox.every(Number.isFinite)) return
  const z = layer === 'marks' ? 10 : 13
  const tile = exactTile(z, bbox)
  if (tile) return { ...tile, layer }
}

export interface DownloadedRegion extends Region { blob: Blob }

// Range is mandatory for streaming. A host ignoring Range must never cause a
// full regional download just to read the header or a single tile.
export function rangeSource(region: Region & { blob?: Blob }, url?: string, fetchImpl: typeof fetch = fetch): Source {
  return {
    getKey: () => region.file,
    async getBytes(offset, length, signal) {
      signal?.throwIfAborted()
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length)) return bad()
      const end = Math.min(offset + length, region.bytes)
      if (end <= offset || length > 32 * 1024 * 1024) return bad()
      if (region.blob) return { data: await region.blob.slice(offset, end).arrayBuffer() }
      if (!url) return bad()
      const timeout = AbortSignal.timeout(4500)
      const res = await fetchImpl(url, {
        credentials: 'omit', headers: { Range: 'bytes=' + offset + '-' + (end - 1) },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const range = res.headers.get('Content-Range')
      if (res.status !== 206 || (range && range !== 'bytes ' + offset + '-' + (end - 1) + '/' + region.bytes)) {
        await res.body?.cancel()
        return bad()
      }
      const data = await res.arrayBuffer()
      if (data.byteLength !== end - offset) return bad()
      return { data }
    },
  }
}

function cached<T>(limit: number, load: (key: number) => Promise<T>) {
  const entries = new Map<number, Promise<T>>()
  return (key: number) => {
    let pending = entries.get(key)
    if (!pending) {
      pending = load(key).catch(error => {
        if (entries.get(key) === pending) entries.delete(key)
        throw error
      })
    }
    entries.delete(key)
    entries.set(key, pending)
    if (entries.size > limit) entries.delete(entries.keys().next().value!)
    return pending
  }
}

export function regionalReader(source: Source, pm = new PMTiles(source)) {
  const raw = cached<PackedTile | undefined>(32, async key => {
    const x = key % 8192, y = Math.floor(key / 8192)
    const result = await pm.getZxy(13, x, y)
    return result && decodeTile(result.data, x, y)
  })
  // Roads, extras and crossings usually arrive together. Do one I/O and
  // expansion per tile, independent of which caller cancels its request.
  const expanded = cached(12, async key => {
    const tile = await raw(key)
    return tile && expandTile(tile, raw)
  })
  return async ({ z, x, y, layer }: RequestTile) => {
    if (layer === 'marks') {
      const result = await pm.getZxy(z, x, y)
      if (!result) return
      const { marks } = JSON.parse(new TextDecoder().decode(result.data))
      if (!Array.isArray(marks)) return bad()
      return { marks }
    }
    const result = await expanded(y * 8192 + x)
    return result && { [layer]: result[layer] }
  }
}

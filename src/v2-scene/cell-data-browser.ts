// World v2 cell data (job J3): the production fetchers of the CellDataStore, at the host's DataEndpoints (E8a). Terrarium
// z13 from the public bucket, hires z15 from our backend (browserHiresFetcher), roads from /v1/world/roads
// (roads-source.ts, one answer per z13 tile), vector tiles from OpenFreeMap decoded in the v1 tiles
// worker (the `mvt` job unchanged, origin = the session projection's origin). No worker (a CSP, an old
// engine): the tile is decoded on the main thread.
import { browserTileFetcher } from '../engine/dem'
import { roadsFetcher } from '../engine/roads-source'
import type { LocalProjection } from '../shared/projection'
import { hiresTemplate, type DataEndpoints } from '../engine/endpoints'
import { browserHiresFetcher } from '../shared-scene/hires-terrain-source'
import { decodeTile, type DecodedTile } from '../shared-scene/mvt-decode'
import type { WorkerJob } from '../shared-scene/tiles.worker'
import type { CellDataFetchers } from './cell-data'

export function browserFetchers(proj: LocalProjection, endpoints: DataEndpoints): { fetchers: CellDataFetchers; dispose(): void } {
  let worker: Worker | null = null
  let failed = false
  const jobs = new Map<number, { resolve: (t: DecodedTile) => void; reject: (e: unknown) => void }>()
  let nextJob = 1
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('../shared-scene/tiles.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; error?: string; tile?: DecodedTile }>) => {
        const j = jobs.get(e.data.id)
        if (!j) return
        jobs.delete(e.data.id)
        if (e.data.ok && e.data.tile) j.resolve(e.data.tile)
        else j.reject(new Error(e.data.error ?? 'worker failed'))
      }
      worker.onerror = () => {
        failed = true
        for (const j of jobs.values()) j.reject(new Error('worker failed'))
        jobs.clear()
      }
    } catch {
      worker = null
    }
  }
  const decode = (buf: ArrayBuffer, tile: { z: number; x: number; y: number }): Promise<DecodedTile> => {
    if (worker && !failed) {
      const id = nextJob++
      return new Promise<DecodedTile>((resolve, reject) => {
        jobs.set(id, { resolve, reject })
        // Copied, not transferred: if the worker fails the buffer is still here for the main thread
        worker!.postMessage({ id, kind: 'mvt', buf, tile, origin: [proj.lng0, proj.lat0] } as WorkerJob)
      }).catch(() => decodeTile(buf, tile, proj))
    }
    return Promise.resolve(decodeTile(buf, tile, proj))
  }
  let template: Promise<string | null> | null = null
  const vectorTemplate = (signal: AbortSignal) => {
    template ??= (async () => {
      try {
        const res = await fetch(endpoints.vectorTiles, { signal, mode: 'cors', credentials: 'omit' })
        if (!res.ok) return null
        const json = (await res.json()) as { tiles?: unknown }
        const t = Array.isArray(json.tiles) ? json.tiles[0] : null
        return typeof t === 'string' ? t : null
      } catch (e) {
        if ((e as Error).name === 'AbortError') template = null
        return null
      }
    })()
    return template
  }
  const roads = roadsFetcher(endpoints.api)
  const dem = browserTileFetcher(endpoints.terrarium)
  const hires = browserHiresFetcher(hiresTemplate(endpoints.api))
  return {
    fetchers: {
      dem,
      hires,
      roads: (x, y, signal) => roads(x, y, signal),
      mvt: async (t, signal) => {
        const tpl = await vectorTemplate(signal)
        if (!tpl) return null
        const url = tpl.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))
        const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit' })
        if (!res.ok) return null
        const buf = await res.arrayBuffer()
        if (buf.byteLength === 0) return null
        return decode(buf, t)
      },
    },
    dispose: () => {
      worker?.terminate()
      worker = null
      for (const j of jobs.values()) j.reject(new DOMException('aborted', 'AbortError'))
      jobs.clear()
    },
  }
}

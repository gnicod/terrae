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
    // A host serving its own fixed XYZ template needs no TileJSON round trip.
    if (endpoints.vectorTiles.includes('{z}/{x}/{y}')) return Promise.resolve(endpoints.vectorTiles)
    template ??= (async () => {
      try {
        const res = await fetch(endpoints.vectorTiles, { signal, mode: 'cors', credentials: 'omit' })
        if (!res.ok) return null
        const json = (await res.json()) as { tiles?: unknown }
        const t = Array.isArray(json.tiles) ? json.tiles[0] : null
        return typeof t === 'string' ? t : null
      } catch {
        return null
      }
    })()
    const current = template
    return current.then(value => {
      if (!value && template === current) template = null
      return value
    })
  }
  const roads = roadsFetcher(endpoints.api, endpoints.worldFetch)
  const dem = endpoints.dem ?? browserTileFetcher(endpoints.terrarium)
  const hires = endpoints.hires ?? browserHiresFetcher(hiresTemplate(endpoints.api))
  return {
    fetchers: {
      dem,
      hires,
      roads: (x, y, signal) => roads(x, y, signal),
      mvt: async (t, signal) => {
        // A missing water mask also puts trees in lakes. Retry a transient
        // failure before the store records an empty tile for the session.
        for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
          const tpl = await vectorTemplate(signal)
          if (!tpl) continue
          const url = tpl.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))
          try {
            const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit', cache: attempt ? 'reload' : 'default' })
            if (!res.ok) {
              if (res.status < 500) return null
              continue
            }
            const buf = await res.arrayBuffer()
            if (buf.byteLength) return await decode(buf, t)
          } catch (error) {
            if (signal.aborted || attempt) throw error
          }
        }
        return null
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

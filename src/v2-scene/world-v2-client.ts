import { plantBuffer, type packCover, type Plant } from '../v2/cover-pack'
import type { MownLine } from '../v2/mown-band'
// World v2 worker client (jobs J4, J5): runs the world-v2.worker.ts jobs, one promise per job; with no Worker
// (a CSP, an old engine, vitest) or after a worker error the job runs on the main thread instead.
import { buildDistanceField, type DistanceFieldData, type FieldInput } from '../v2/distance-field'
import { planTerrain, type TerrainPlan, type TerrainPlanInput } from '../v2/cell-terrain'
import { decodeGridJob, type GridJob, type GridResult } from '../shared/grid-decode'
import { decodeBlob, type BlobContent } from '../v2/cell-blob'
import type { TerrainFit, TerrainFitInput } from '../v2/terrain-fit'
import type { WorldV2Job, WorldV2Result } from './world-v2.worker'

export interface FieldResult {
  field: DistanceFieldData
  /** Compute ms inside the worker (or on the main thread when there is none) */
  ms: number
}

export interface TriResult {
  plan: TerrainPlan
  ms: number
}

import type { SceneryWorker } from '../shared/scenery-mesh'

export interface WorldV2Client extends SceneryWorker {
  /** A null result keeps the normal sliced generator path on this device. */
  mown?(xz: Float64Array, lines: MownLine[]): Promise<Uint8Array | null> | null
  cover?(items: Plant[], size: number): Promise<ReturnType<typeof packCover> | null> | null
  fit(input: TerrainFitInput): Promise<TerrainFit | null> | null
  normals(position: Float32Array, tris: Uint32Array): Promise<Float32Array | null> | null
  /** Milliseconds to rest between terrain slices during loading and riding. */
  terrainRestMs: number
  readonly stats: { fits: number; normals: number; fallbacks: number; terrainMs: number }
  field(input: FieldInput): Promise<FieldResult>
  tri(input: TerrainPlanInput): Promise<TriResult>
  /** Decode a ground data grid (landcover, crops, forest, tint) off the main thread; here when there is no worker */
  decodeGrid(job: GridJob): Promise<GridResult>
  /** Decode a baked cell off the main thread (J16); the bytes are copied, so the caller keeps them. Format errors reject */
  decodeBlob(bytes: Uint8Array): Promise<BlobContent>
  dispose(): void
}

export function createWorldV2Client(): WorldV2Client {
  const stats = { fits: 0, normals: 0, fallbacks: 0, terrainMs: 0 }
  let worker: Worker | null = null
  let failed = false
  const jobs = new Map<number, { resolve: (r: WorldV2Result & { ok: true }) => void; reject: (e: unknown) => void }>()
  let next = 1
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./world-v2.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<WorldV2Result>) => {
        const j = jobs.get(e.data.id)
        if (!j) return
        jobs.delete(e.data.id)
        if (e.data.ok) j.resolve(e.data)
        else j.reject(new Error(e.data.error))
      }
      worker.onmessageerror = worker.onerror = () => {
        failed = true
        for (const j of jobs.values()) j.reject(new Error('worker failed'))
        jobs.clear()
      }
    } catch {
      worker = null
    }
  }
  const localField = (input: FieldInput): FieldResult => {
    const t0 = performance.now()
    return { field: buildDistanceField(input), ms: performance.now() - t0 }
  }
  const localTri = (input: TerrainPlanInput): TriResult => {
    const t0 = performance.now()
    return { plan: planTerrain(input), ms: performance.now() - t0 }
  }
  const post = (job: WorldV2Job, transfer: Transferable[] = []) =>
    new Promise<WorldV2Result & { ok: true }>((resolve, reject) => {
      jobs.set(job.id, { resolve, reject })
      try {
        worker!.postMessage(job, transfer)
      } catch (error: unknown) {
        jobs.delete(job.id)
        reject(error)
      }
    })
  const fallback = () => {
    stats.fallbacks++
    return null
  }
  return {
    stats,
    terrainRestMs: 0,
    mown(xz, lines) {
      if (!worker || failed) return null
      return post({ id: next++, kind: 'mown', xz, lines }).then(r => r.kind === 'mown' ? r.result : fallback(), fallback)
    },
    cover(items, size) {
      if (!worker || failed) return null
      const data = plantBuffer(items)
      return post({ id: next++, kind: 'cover', items: data, size }, [data.buffer]).then(r => r.kind === 'cover' ? r.result : fallback(), fallback)
    },
    lifeMesh(parts) {
      if (!worker || failed) return null
      return post({ id: next++, kind: 'life', parts }).then(r => r.kind === 'life' ? r.result : fallback(), fallback)
    },
    riverMesh(input) {
      if (!worker || failed) return null
      return post({ id: next++, kind: 'river', input }).then(r => r.kind === 'river' ? r.result : fallback(), fallback)
    },
    fit(input) {
      if (!worker || failed) return fallback()
      // The originals belong to the streaming cell until the reply. A
      // worker failure can resume locally without a detached plan.
      return post({ id: next++, kind: 'fit', input, restMs: this.terrainRestMs }).then(r => {
        if (r.kind !== 'fit') return fallback()
        stats.fits++
        stats.terrainMs += r.ms
        return r.result
      }, fallback)
    },
    normals(position, tris) {
      if (!worker || failed) return fallback()
      return post({ id: next++, kind: 'normals', position, tris }).then(r => {
        if (r.kind !== 'normals') return fallback()
        stats.normals++
        stats.terrainMs += r.ms
        return r.result
      }, fallback)
    },
    field: (input) => {
      if (!worker || failed) return Promise.resolve(localField(input))
      return post({ id: next++, kind: 'field', input })
        .then((r) => (r.kind === 'field' ? { field: r.field, ms: r.ms } : localField(input)))
        .catch(() => localField(input))
    },
    tri: (input) => {
      if (!worker || failed) return Promise.resolve(localTri(input))
      return post({ id: next++, kind: 'tri', input })
        .then((r) => (r.kind === 'tri' ? { plan: r.plan, ms: r.ms } : localTri(input)))
        .catch(() => localTri(input))
    },
    decodeGrid: (job) => {
      if (!worker || failed) return Promise.resolve(decodeGridJob(job))
      // A tint's buffer is moved, so keep a copy to decode here if the worker fails
      const spare = job.kind === 'tint' ? { kind: 'tint' as const, buf: job.buf.slice(0) } : job
      return post({ id: next++, kind: 'grid', job }, job.kind === 'tint' ? [job.buf] : [])
        .then((r) => (r.kind === 'grid' ? r.result : decodeGridJob(spare)))
        .catch(() => decodeGridJob(spare))
    },
    decodeBlob: (bytes) => {
      if (!worker || failed) return Promise.resolve().then(() => decodeBlob(bytes))
      // A copy goes over (the worker may fail and the caller keeps its bytes); a worker error is run again here for the real error
      return post({ id: next++, kind: 'blob', bytes: bytes.slice() })
        .then((r) => {
          if (r.kind !== 'blob') throw new Error('blob: wrong reply')
          return r.content
        })
        .catch(() => decodeBlob(bytes))
    },
    dispose: () => {
      worker?.terminate()
      worker = null
      for (const j of jobs.values()) j.reject(new Error('disposed'))
      jobs.clear()
    },
  }
}

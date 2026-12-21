import { packCover } from '../v2/cover-pack'
import { mownSteps, type MownLine } from '../v2/mown-band'
// World v2 worker (jobs J4, J5): jobs that v1's tiles.worker does not know. Jobs:
//   field   the distance-to-road raster of a cell (lib/world-v2/distance-field.ts)
//   tri     the vertex set and Delaunay triangulation of a cell's terrain (lib/world-v2/cell-terrain.ts)
//   fit     road conformity, adaptive subdivision and sliver repair
//   normals area-weighted normals from the final terrain triangles
//   blob    a baked cell's decode (lib/world-v2/cell-blob.ts, J16)
//   grid    a ground data grid's decode (landcover, crops, forest, tint: lib/world3d/grid-decode.ts, v1's job)
// Later jobs add kinds here; v1's worker stays untouched.
import { lifeMesh, riverMesh, type LifePart, type RiverInput } from '../shared/scenery-mesh'
import { buildDistanceField, type DistanceFieldData, type FieldInput } from '../v2/distance-field'
import { decodeGridJob, gridTransferables, type GridJob, type GridResult } from '../shared/grid-decode'
import { decodeBlob, type BlobContent } from '../v2/cell-blob'
import { runSync } from '../shared/steps'
import { fitTerrain, type TerrainFit, type TerrainFitInput } from '../v2/terrain-fit'
import { terrainNormals, planTerrain, type TerrainPlan, type TerrainPlanInput } from '../v2/cell-terrain'

export type WorldV2Job =
  | { id: number; kind: 'mown'; xz: Float64Array; lines: MownLine[] }
  | { id: number; kind: 'cover'; items: Float64Array; size: number }
  | { id: number; kind: 'life'; parts: LifePart[] }
  | { id: number; kind: 'river'; input: RiverInput }
  | { id: number; kind: 'field'; input: FieldInput }
  | { id: number; kind: 'tri'; input: TerrainPlanInput }
  | { id: number; kind: 'fit'; input: TerrainFitInput; restMs: number }
  | { id: number; kind: 'normals'; position: Float32Array; tris: Uint32Array }
  | { id: number; kind: 'grid'; job: GridJob }
  | { id: number; kind: 'blob'; bytes: Uint8Array }
export type WorldV2Result =
  | { id: number; ok: true; kind: 'mown'; result: Uint8Array }
  | { id: number; ok: true; kind: 'cover'; result: ReturnType<typeof packCover> }
  | { id: number; ok: true; kind: 'life'; result: ReturnType<typeof lifeMesh> }
  | { id: number; ok: true; kind: 'river'; result: ReturnType<typeof riverMesh> }
  | { id: number; ok: true; kind: 'fit'; result: TerrainFit; ms: number }
  | { id: number; ok: true; kind: 'normals'; result: Float32Array; ms: number }
  | { id: number; ok: true; kind: 'field'; field: DistanceFieldData; ms: number }
  | { id: number; ok: true; kind: 'tri'; plan: TerrainPlan; ms: number }
  | { id: number; ok: true; kind: 'grid'; result: GridResult; ms: number }
  | { id: number; ok: true; kind: 'blob'; content: BlobContent; ms: number }
  | { id: number; ok: false; error: string }

const scope = self as unknown as { onmessage: ((e: MessageEvent<WorldV2Job>) => void) | null; postMessage(msg: unknown, transfer?: Transferable[]): void }

// The HD 620 shares package power with both CPU cores. Run one terrain
// build at a time and leave gaps for the GPU and other worker messages.
// Count compute time only, excluding time parked between slices.
let terrainQueue = Promise.resolve()
async function buildTerrain(job: Extract<WorldV2Job, { kind: 'fit' }>) {
  try {
    const gen = fitTerrain(job.input)
    let ms = 0
    for (;;) {
      const start = performance.now()
      let step = gen.next()
      while (!step.done && (!job.restMs || performance.now() - start < 7)) step = gen.next()
      ms += performance.now() - start
      if (step.done) {
        const { plan, position } = step.value
        scope.postMessage({ id: job.id, ok: true, kind: 'fit', result: step.value, ms } satisfies WorldV2Result,
          [plan.xz.buffer, plan.kind.buffer, plan.line.buffer, plan.sample.buffer, plan.off.buffer, plan.tris.buffer, position.buffer])
        return
      }
      await new Promise(resolve => setTimeout(resolve, job.restMs))
    }
  } catch (error: unknown) {
    scope.postMessage({ id: job.id, ok: false, error: String(error) } satisfies WorldV2Result)
  }
}

scope.onmessage = (e) => {
  const job = e.data
  try {
    const t0 = performance.now()
    if (job.kind === 'mown') {
      const result = runSync(mownSteps(job.xz, job.lines))
      scope.postMessage({ id: job.id, ok: true, kind: 'mown', result } satisfies WorldV2Result, [result.buffer])
    } else if (job.kind === 'cover') {
      const result = packCover(job.items, job.size)
      scope.postMessage({ id: job.id, ok: true, kind: 'cover', result } satisfies WorldV2Result, Object.values(result).map(a => a.buffer))
    } else if (job.kind === 'life') {
      const result = lifeMesh(job.parts)
      const transfer = Object.values(result).flatMap(v => typeof v === 'number' ? [] : [v.buffer])
      scope.postMessage({ id: job.id, ok: true, kind: 'life', result } satisfies WorldV2Result, transfer)
    } else if (job.kind === 'river') {
      const result = riverMesh(job.input)
      scope.postMessage({ id: job.id, ok: true, kind: 'river', result } satisfies WorldV2Result, Object.values(result).map(a => a.buffer))
    } else if (job.kind === 'field') {
      const field = buildDistanceField(job.input)
      scope.postMessage({ id: job.id, ok: true, kind: 'field', field, ms: performance.now() - t0 } satisfies WorldV2Result, [field.d.buffer])
    } else if (job.kind === 'tri') {
      const plan = planTerrain(job.input)
      scope.postMessage({ id: job.id, ok: true, kind: 'tri', plan, ms: performance.now() - t0 } satisfies WorldV2Result, [plan.xz.buffer, plan.kind.buffer, plan.line.buffer, plan.sample.buffer, plan.off.buffer, plan.tris.buffer])
    } else if (job.kind === 'fit') {
      terrainQueue = terrainQueue.then(() => buildTerrain(job))
    } else if (job.kind === 'normals') {
      const result = runSync(terrainNormals(job.position, job.tris))
      scope.postMessage({ id: job.id, ok: true, kind: 'normals', result, ms: performance.now() - t0 } satisfies WorldV2Result, [result.buffer])
    } else if (job.kind === 'grid') {
      const result = decodeGridJob(job.job)
      scope.postMessage({ id: job.id, ok: true, kind: 'grid', result, ms: performance.now() - t0 } satisfies WorldV2Result, gridTransferables(result))
    } else if (job.kind === 'blob') {
      const content = decodeBlob(job.bytes)
      scope.postMessage({ id: job.id, ok: true, kind: 'blob', content, ms: performance.now() - t0 } satisfies WorldV2Result)
    }
  } catch (err) {
    scope.postMessage({ id: job.id, ok: false, error: String(err) } satisfies WorldV2Result)
  }
}

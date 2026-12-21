// The 3D world's worker: the heavy pieces of a chunk build that need no scene, off the main
// thread so the ride never hitches on them. Vector tile decoding (the buffer comes from the
// page's fetch, through the tile cache), the terrain triangulation (delaunator) and the corridor
// data grids (landcover, crops, tint: grid-decode.ts).

import Delaunator from 'delaunator'
import { localProjection, type LocalProjection } from '../shared/projection'
import type { TileId } from '../engine/tile-math'
import { decodeTile } from './mvt-decode'
import { DistanceField, RouteIndex, type DistanceFieldData } from '../shared/route-index'
import { RoadPaint, type BakeOptions } from '../shared/road-paint'
import { regionHas, type RegionMask } from '../shared/chunk-plan'
import { PAGE_M } from '../shared/road-paint'
import type { Track } from '../shared/route-track'
import type { LegMerge } from '../shared/route-legs'
import type { Junction, SideRoad } from '../shared/side-roads'
import { runSync } from '../shared/steps'
import { decodeGridJob, gridTransferables, type GridJob } from '../shared/grid-decode'
import { spliceRoute, type SpliceBase } from '../shared/route-splice'
import type { RoutePoint } from '../engine/route-point'

export type WorkerJob =
  | { id: number; kind: 'mvt'; buf: ArrayBuffer; tile: TileId; origin: [number, number] }
  | { id: number; kind: 'tri'; coords: Float64Array }
  /** The route the paint bakes read (once per world): its track (x, z, s), merged passes, distance field */
  | { id: number; kind: 'paintWorld'; world: number; track: Track; legs: LegMerge; field: DistanceFieldData }
  /** One chunk's side-road paint (road-paint.ts bake) on the pages of its region */
  | { id: number; kind: 'bake'; world: number; roads: SideRoad[]; junctions: Junction[]; opts: Omit<BakeOptions, 'field' | 'keepPage'>; mask: RegionMask | null }
  /** A corridor data grid (landcover, crops, satellite tint) into run-length rows (grid-decode.ts) */
  | { id: number; kind: 'grid'; job: GridJob }
  /** A route swapped ahead (route-splice.ts): the new road off the frame; it becomes the paint bakes' world too */
  | { id: number; kind: 'splice'; world: number; base: SpliceBase; points: RoutePoint[]; origin: [number, number]; junctionIdx: number; maxM?: number }

const scope = self as unknown as { onmessage: ((e: MessageEvent<WorkerJob>) => void) | null; postMessage(msg: unknown, transfer?: Transferable[]): void }
let proj: LocalProjection | null = null
type PaintWorld = { world: number; track: Track; legs: LegMerge; field: DistanceField; index: RouteIndex }
// The road the paint bakes read, and the one before (a route swapped ahead: bakes asked just before
// the swap landed on the page still name the old world)
let paintWorld: PaintWorld | null = null
let paintWorldBefore: PaintWorld | null = null
const setPaintWorld = (w: PaintWorld) => {
  paintWorldBefore = paintWorld
  paintWorld = w
}

scope.onmessage = (e) => {
  const job = e.data
  try {
    if (job.kind === 'mvt') {
      if (!proj || proj.lng0 !== job.origin[0] || proj.lat0 !== job.origin[1]) proj = localProjection(job.origin[0], job.origin[1])
      const tile = decodeTile(job.buf, job.tile, proj)
      scope.postMessage({ id: job.id, ok: true, tile }, [tile.raster.buffer])
    } else if (job.kind === 'grid') {
      const grid = decodeGridJob(job.job)
      scope.postMessage({ id: job.id, ok: true, grid }, gridTransferables(grid))
    } else if (job.kind === 'paintWorld') {
      setPaintWorld({ world: job.world, track: job.track, legs: job.legs, field: DistanceField.fromData(job.field), index: new RouteIndex(job.track) })
      scope.postMessage({ id: job.id, ok: true })
    } else if (job.kind === 'splice') {
      const sp = spliceRoute(job.base, job.points, localProjection(job.origin[0], job.origin[1]), job.junctionIdx, { maxM: job.maxM })
      if (!sp) {
        scope.postMessage({ id: job.id, ok: true, spliced: null })
        return
      }
      // The paint bakes read the new road from now on (the main thread gets its own copy back)
      const t = sp.track
      const pt = { ...t, s: t.s.slice(), x: t.x.slice(), z: t.z.slice(), y: t.y.slice() }
      setPaintWorld({ world: job.world, track: pt, legs: sp.legs, field: DistanceField.fromData({ ...sp.field, d: sp.field.d.slice() }), index: new RouteIndex(pt) })
      scope.postMessage({ id: job.id, ok: true, spliced: sp }, [t.s.buffer, t.x.buffer, t.z.buffer, t.y.buffer, sp.field.d.buffer, sp.owners.label.buffer, sp.owners.dist.buffer] as Transferable[])
    } else if (job.kind === 'bake') {
      const w = paintWorld?.world === job.world ? paintWorld : paintWorldBefore?.world === job.world ? paintWorldBefore : null
      if (!w) throw new Error('bake before its world')
      const has = job.mask ? regionHas(job.mask) : null
      const paint = new RoadPaint(job.roads, w.track, w.index, job.junctions, w.legs)
      const t0 = performance.now()
      const atlas = runSync(paint.bakeSteps({ ...job.opts, field: w.field, keepPage: has ? (cx, cz) => has((cx + 0.5) * PAGE_M, (cz + 0.5) * PAGE_M) : undefined }))
      scope.postMessage({ id: job.id, ok: true, atlas, ms: performance.now() - t0 }, [atlas.ind.buffer, atlas.atlas.buffer])
    } else {
      const tri = new Delaunator(job.coords).triangles
      const out = tri instanceof Uint32Array ? tri : Uint32Array.from(tri)
      scope.postMessage({ id: job.id, ok: true, tri: out }, [out.buffer])
    }
  } catch (err) {
    scope.postMessage({ id: job.id, ok: false, error: String(err) })
  }
}

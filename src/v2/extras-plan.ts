// World v2 extras plan (job J12), pure: which OSM extras a cell draws, in what order, and what they cost.
//
// The backend's extras (walls, fences, hedges, power lines, turbines, memorials, fountains, masts, piers...) come per z13
// tile; a z14 cell takes the ones its square meets. Each kind has the reach v1 gives it (REACH, metres from the road, 0.6 of
// it on phones) and a triangle cost; the cell's ledger share (`mix.extras`) is spent nearest-first, relative to the reach, in
// batches small enough for one slicer piece. Lines are cut to the cell's square and into pieces of at most PIECE_LINE_M, and
// split where they would stand in water (the J8 registry), so no batch is a long single piece and nothing wades.
import { REACH } from '../shared-scene/extras-scene'
import type { WorldExtra } from '../shared-scene/extras-source'

/** Kinds the cell's own hedge builder draws (the v1 extras scene does not) */
export const HEDGE_KINDS: ReadonlySet<string> = new Set(['hedge'])
/** Hedges are low and near the road */
export const HEDGE_REACH_M = 250
/** Triangles per feature standing at a spot (point kinds) */
export const POINT_TRIS: Record<string, number> = {
  memorial: 30, wayside_cross: 30, wayside_shrine: 20, cross: 30, fountain: 52, drinking_water: 10, water_well: 70, lavoir: 70, milestone: 20,
  mast: 12, tower: 20, observatory: 136, lighthouse: 152, headframe: 54, water_tower: 92, monument: 36, wind_turbine: 50, marina: 300,
}
/** Triangles per metre of line (measured on the v1 scene's output, 200 m of line: tools in extras-plan.test.ts keep them within 0.4-2.5x) */
export const LINE_TRIS_PER_M: Record<string, number> = {
  wall: 2.6, fence: 7.8, power_line: 0.25, minor_line: 0.3, aerialway: 0.1, pier: 5.3, breakwater: 3.4, slipway: 0.1, dam: 0.3, weir: 1.7, snow_fence: 17, snow_net: 3.1, hedge: 6,
}
/** A line is cut into pieces of this length for the batches (one piece of the slicer is a few batches at most) */
export const PIECE_LINE_M = 250
/** A batch ends at this estimated cost or this many features */
export const BATCH_TRIS = 1100
export const BATCH_FEATURES = 14
/** Kinds drawn by the v1 extras scene that stand on land: dropped where the J8 registry has water (harbour kinds are meant for it) */
export const WATER_KINDS: ReadonlySet<string> = new Set(['pier', 'breakwater', 'slipway', 'marina', 'dam', 'weir', 'lavoir', 'fountain'])

export interface PlanBox {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export const lineLength = (l: ReadonlyArray<readonly [number, number]>): number => {
  let m = 0
  for (let i = 1; i < l.length; i++) m += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1])
  return m
}

/**
 * A line cut to the pieces that meet `box` (grown by `pad`): a piece ends when the line leaves the box or reaches `maxM`;
 * the next starts at the last vertex, so a wall stays continuous. Pieces under two vertices are dropped
 */
export function cutLine(line: ReadonlyArray<[number, number]>, box: PlanBox, pad: number, maxM = PIECE_LINE_M): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = []
  let cur: Array<[number, number]> = []
  let len = 0
  const flush = () => {
    if (cur.length >= 2) out.push(cur)
    cur = []
    len = 0
  }
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]
    const b = line[i]
    // A segment counts when its bounds meet the box (a long segment may cross it with both ends outside)
    const meets = Math.max(a[0], b[0]) >= box.minX - pad && Math.min(a[0], b[0]) < box.maxX + pad && Math.max(a[1], b[1]) >= box.minZ - pad && Math.min(a[1], b[1]) < box.maxZ + pad
    if (!meets) {
      flush()
      continue
    }
    if (cur.length === 0) cur.push(a)
    cur.push(b)
    len += Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len >= maxM) flush()
  }
  flush()
  return out
}

/** A line split into the stretches that are dry (`wet` is asked every ~`step` metres along it); stretches under two points are dropped */
export function splitDry(line: ReadonlyArray<[number, number]>, wet: (x: number, z: number) => boolean, step = 8): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = []
  let cur: Array<[number, number]> = []
  const flush = () => {
    if (cur.length >= 2) out.push(cur)
    cur = []
  }
  // `last` is the latest dry sample: when water begins it closes the stretch, so a short dry run still has two points
  let last: [number, number] | null = null
  const wetAt = (): void => {
    if (cur.length && last && cur[cur.length - 1] !== last) cur.push(last)
    flush()
    last = null
  }
  for (let i = 0; i < line.length; i++) {
    const [x1, z1] = line[i]
    if (i === 0) {
      if (wet(x1, z1)) wetAt()
      else {
        last = [x1, z1]
        cur.push(last)
      }
      continue
    }
    const [x0, z0] = line[i - 1]
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step))
    for (let k = 1; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n
      const z = z0 + ((z1 - z0) * k) / n
      if (wet(x, z)) {
        wetAt()
        continue
      }
      const p: [number, number] = k === n ? [x1, z1] : [x, z]
      // A vertex is always kept (the shape), a sample only starts a stretch or is remembered as its latest dry point
      if (k === n || cur.length === 0) cur.push(p)
      last = p
    }
  }
  flush()
  return out
}

/** Estimated triangles of a feature */
export function featureCost(e: WorldExtra): number {
  if (e.point) return POINT_TRIS[e.kind] ?? 60
  if (e.line) {
    const per = LINE_TRIS_PER_M[e.kind]
    // A line of a kind with no per-metre cost is a spot (an area standing for a thing)
    return per === undefined ? POINT_TRIS[e.kind] ?? 80 : Math.max(20, lineLength(e.line) * per)
  }
  return 0
}

export const reachOf = (kind: string, lean: boolean): number => (HEDGE_KINDS.has(kind) ? HEDGE_REACH_M : REACH[kind] ?? 0) * (lean ? 0.6 : 1)

export interface PlanInput {
  features: readonly WorldExtra[]
  box: PlanBox
  /** Distance to the nearest road (the cell's distance field) */
  roadDist: (x: number, z: number) => number
  lean: boolean
  /** Water at a point (the J8 registry), for the kinds that stand on land */
  wet?: (x: number, z: number) => boolean
}

export interface PlannedExtra {
  e: WorldExtra
  cost: number
  /** Distance to the road over the kind's reach: nearest first */
  rank: number
}

/** Every drawable feature the cell owns and the road is near enough for, cut and split, nearest-first; with the total cost (the cell's demand) */
export function planExtras(input: PlanInput): { items: PlannedExtra[]; demand: number } {
  const { box } = input
  const items: PlannedExtra[] = []
  const owned = (x: number, z: number) => x >= box.minX && x < box.maxX && z >= box.minZ && z < box.maxZ
  for (const f of input.features) {
    const reach = reachOf(f.kind, input.lean)
    if (reach <= 0) continue
    const landOnly = !WATER_KINDS.has(f.kind) && input.wet !== undefined
    const wet = input.wet
    if (f.point) {
      const [x, z] = f.point
      if (!owned(x, z)) continue
      const d = input.roadDist(x, z)
      if (d > reach) continue
      if (landOnly && wet!(x, z)) continue
      items.push({ e: f, cost: featureCost(f), rank: d / reach })
      continue
    }
    if (!f.line) continue
    const per = LINE_TRIS_PER_M[f.kind]
    if (per === undefined) {
      if (f.kind === 'marina') {
        let fMinX = Infinity
        let fMaxX = -Infinity
        let fMinZ = Infinity
        let fMaxZ = -Infinity
        let d = Infinity
        for (const [vx, vz] of f.line) {
          fMinX = Math.min(fMinX, vx)
          fMaxX = Math.max(fMaxX, vx)
          fMinZ = Math.min(fMinZ, vz)
          fMaxZ = Math.max(fMaxZ, vz)
          d = Math.min(d, input.roadDist(vx, vz))
        }
        if (fMaxX < box.minX || fMinX >= box.maxX || fMaxZ < box.minZ || fMinZ >= box.maxZ) continue
        if (d > reach) continue
        items.push({ e: f, cost: featureCost(f), rank: d / reach })
        continue
      }
      // A spot drawn as an area: one thing at its first vertex
      const [x, z] = f.line[0]
      if (!owned(x, z)) continue
      const d = input.roadDist(x, z)
      if (d > reach) continue
      items.push({ e: f, cost: featureCost(f), rank: d / reach })
      continue
    }
    for (const piece of cutLine(f.line, box, 1)) {
      const parts = landOnly ? splitDry(piece, wet!) : [piece]
      for (const part of parts) {
        // The nearest of a few vertices: a long wall begins far from the road and comes close
        let d = Infinity
        const stride = Math.max(1, Math.floor(part.length / 6))
        for (let i = 0; i < part.length; i += stride) d = Math.min(d, input.roadDist(part[i][0], part[i][1]))
        if (d > reach) continue
        const sub: WorldExtra = { ...f, line: part }
        // A piece only counts for the part inside the cell (the neighbour draws the rest)
        const inside = part.filter(([x, z]) => owned(x, z)).length / part.length
        if (inside === 0) continue
        items.push({ e: sub, cost: featureCost(sub) * Math.max(0.25, inside), rank: d / reach })
      }
    }
  }
  items.sort((a, b) => a.rank - b.rank)
  return { items, demand: items.reduce((a, b) => a + b.cost, 0) }
}

/**
 * Batches within an allowance: nearest first, a feature that does not fit is skipped, three misses in a row end the walk.
 * Hedges (drawn by the cell's own builder) are batched apart from the v1 scene's features
 */
export function batchExtras(items: readonly PlannedExtra[], allow: number): { batches: WorldExtra[][]; hedges: WorldExtra[][]; spent: number; skipped: number } {
  const batches: WorldExtra[][] = []
  const hedges: WorldExtra[][] = []
  let spent = 0
  let skipped = 0
  let misses = 0
  let cur: WorldExtra[] = []
  let curCost = 0
  let curH: WorldExtra[] = []
  let curHCost = 0
  for (const it of items) {
    if (spent + it.cost > allow) {
      skipped++
      if (++misses >= 3) break
      continue
    }
    misses = 0
    spent += it.cost
    if (HEDGE_KINDS.has(it.e.kind)) {
      curH.push(it.e)
      curHCost += it.cost
      if (curHCost >= BATCH_TRIS || curH.length >= BATCH_FEATURES) {
        hedges.push(curH)
        curH = []
        curHCost = 0
      }
    } else {
      cur.push(it.e)
      curCost += it.cost
      if (curCost >= BATCH_TRIS || cur.length >= BATCH_FEATURES) {
        batches.push(cur)
        cur = []
        curCost = 0
      }
    }
  }
  if (cur.length) batches.push(cur)
  if (curH.length) hedges.push(curH)
  return { batches, hedges, spent, skipped }
}

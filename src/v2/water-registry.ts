// World v2 water registry (job J8), pure: ONE level per water body for the whole session.
//
// Cells are built in any order and a lake or a river crosses their borders. The first cell that solves a
// body decides its level; every later cell reuses it, so the surface is the same height on both sides of
// a cell edge by construction (a lake never gets two levels, a river never steps up at an edge).
//
//   sea    0 m, always (the same body for every piece)
//   lake   still water (lake, pond, reservoir): the level comes from the solver of the first cell (the
//          caller passes the DEM percentile along the real shore); a piece that overlaps or touches a known
//          piece (tile buffers, tile cuts) is the same lake and takes its level
//   river  a line with a level per point, monotone along the flow: a point near a known sample takes that
//          level, the unknown stretches run downhill only (running minimum of the DEM trend), clamped
//          between the known upstream level (cap) and the known downstream level (floor)
//
// `maxStep` is the largest rise along the flow between a line's own samples (must read 0.00); a rise between
// two samples other lines fixed first is a `conflict` (counted, never rewritten: built cells stand on them).
import { WaterShape, ringsBox, type Pt, type WaterPieceLike } from './water-geom'

export type WaterClass = 'lake' | 'sea' | 'river' | 'reservoir'

export interface LakeBody {
  id: number
  cls: WaterClass
  level: number
  pieces: Array<{ shape: WaterShape; box: [number, number, number, number]; id?: string; src: WaterPieceLike }>
  ids: Set<string>
  /** The colour class index (water-palette WATER_COLOUR_IDS) the first cell to colour this body decided (P9: one colour per lake across cell seams) */
  colour?: number
}

export interface RiverSample {
  x: number
  z: number
  level: number
  river: number
  /** Half width of the water at the sample, metres */
  half: number
  /** P9: from an intermittent waterway (a seasonal stream): drawn and carved, but no road bridges it */
  eph?: boolean
}

// A coarse dry-ground reject before the full polygon and river checks.
// A positive bit only means that the exact query is needed.
const WET_TILE_M = 128
const WATER_REACH_M = 14
const SAMPLE_HASH_M = 8
const SAMPLE_REACH_M = 7
const TREND_M = 40
/** Tiles quantise the same shore on their own grids: two shore vertices this close are one shore */
const TOUCH_M = 3
/**
 * Pieces of one lake can reach different cells through a third tile no cell has met yet: a new body this close to
 * a known one, within SNAP_LEVEL_M of its level, is the same water (a pond beside a lake at the lake's height)
 */
const SNAP_M = 120
const SNAP_LEVEL_M = 3
/** A river line is walked at this spacing */
export const RIVER_STEP_M = 10

export interface WaterStats {
  /** Lakes + reservoirs + sea (if seen) + river lines registered */
  bodies: number
  lakes: number
  rivers: number
  /** Largest rise along the flow of any registered river, metres */
  maxStep: number
  /** Rises between two samples other lines had already fixed (a tributary registered before its river) */
  conflicts: number
}

const near = (a: [number, number, number, number], b: [number, number, number, number]) => !(a[0] > b[2] + 1 || b[0] > a[2] + 1 || a[1] > b[3] + 1 || b[1] > a[3] + 1)

export class WaterRegistry {
  private readonly lakes: LakeBody[] = []
  private seaSeen = false
  private readonly samples = new Map<number, RiverSample[]>()
  /** Per river line, its samples in flow order (J13b seams: the carve of a cell reads every line near it, not only its tile's) */
  private readonly lines = new Map<number, { points: RiverSample[]; box: [number, number, number, number] }>()
  private readonly sea: Array<{ shape: WaterShape; box: [number, number, number, number]; id?: string }> = []
  private wetTiles: Set<number> | null = new Set()

  private markWet(minX: number, minZ: number, maxX: number, maxZ: number): void {
    if (!this.wetTiles) return
    const x0 = Math.floor(minX / WET_TILE_M), x1 = Math.floor(maxX / WET_TILE_M)
    const z0 = Math.floor(minZ / WET_TILE_M), z1 = Math.floor(maxZ / WET_TILE_M)
    // Keep an oversized polygon from stalling a frame or growing an
    // unbounded index. Exact tests remain valid for the whole session.
    if (!Number.isSafeInteger(x1) || !Number.isSafeInteger(z1) || (x1 - x0 + 1) * (z1 - z0 + 1) > 4096) {
      this.wetTiles = null
      return
    }
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) this.wetTiles.add(this.key(x, z))
    }
  }

  private riverCount = 0
  private maxRise = 0
  private conflictCount = 0
  /** Bumps whenever a body or a river joins: anything derived from the water can tell it is stale */
  version = 0

  /**
   * The body of these pieces. A known lake (by id or by overlap) returns its level; otherwise `solve` is
   * asked once and the answer is the level for good. `solve` returning null leaves the lake unregistered
   * (no DEM yet: the caller retries on a later build).
   */
  lake(own: readonly (WaterPieceLike & { id?: string })[], cls: WaterClass, solve: () => number | null, links: readonly (WaterPieceLike & { id?: string })[] = []): { level: number; body: number } | null {
    let pieces = own
    if (cls === 'sea' || pieces.every((p) => p.sea)) {
      this.seaSeen = true
      for (const p of pieces) {
        if (p.id && this.sea.some((q) => q.id === p.id)) continue
        const box = ringsBox(p.rings)
        this.markWet(...box)
        this.sea.push({ shape: new WaterShape([p]), box, id: p.id })
        this.version++
      }
      return { level: 0, body: 0 }
    }
    // Neighbour tiles' pieces that touch these are parts of the same water: they join the body (and bridge to a known one)
    if (links.length) {
      const mine = links.filter((l) => !l.sea && !own.includes(l) && own.some((p) => near(this.boxOf(l), this.boxOf(p)) && touches(p, this.shapeOf(p), this.shapeOf(l), l)))
      if (mine.length) pieces = [...own, ...mine]
    }
    const shapes = pieces.map((p) => this.shapeOf(p))
    const boxes = pieces.map((p) => this.boxOf(p))
    for (const box of boxes) this.markWet(...box)
    const hits = this.lakes.filter((l) => pieces.some((p, i) => (p.id && l.ids.has(p.id)) || l.pieces.some((q) => near(boxes[i], q.box) && touches(pieces[i], shapes[i], q.shape, q.src))))
    const known = hits[0]
    if (known) {
      // A piece that bridges two bodies makes them one: the older level stands
      for (const other of hits.slice(1)) {
        known.pieces.push(...other.pieces)
        if (known.colour === undefined) known.colour = other.colour
        other.ids.forEach((id) => known.ids.add(id))
        this.lakes.splice(this.lakes.indexOf(other), 1)
      }
      pieces.forEach((p, i) => {
        if (p.id && known.ids.has(p.id)) return
        // A piece without an id (a neighbour tile's polygon linked in) is stored once: every rebuild of the cell linked it again,
        // the registry grew, and every cell near it read its water as changed (J13b: the heal churn)
        if (!p.id && known.pieces.some((q) => q.src === p)) return
        if (p.id) known.ids.add(p.id)
        known.pieces.push({ shape: shapes[i], box: boxes[i], id: p.id, src: p })
      })
      this.version++
      return { level: known.level, body: known.id }
    }
    const level = solve()
    if (level === null || !Number.isFinite(level)) return null
    const sib = this.lakes.find((l) => Math.abs(l.level - level) <= SNAP_LEVEL_M && l.pieces.some((q) => pieces.some((p, i) => closeTo(p, boxes[i], q))))
    if (sib) {
      pieces.forEach((p, i) => {
        if (p.id ? sib.ids.has(p.id) : sib.pieces.some((q) => q.src === p)) return
        if (p.id) sib.ids.add(p.id)
        sib.pieces.push({ shape: shapes[i], box: boxes[i], id: p.id, src: p })
      })
      this.version++
      return { level: sib.level, body: sib.id }
    }
    const body: LakeBody = {
      id: this.lakes.length + 1,
      cls,
      level,
      pieces: pieces.map((p, i) => ({ shape: shapes[i], box: boxes[i], id: p.id, src: p })),
      ids: new Set(pieces.map((p) => p.id).filter((s): s is string => !!s)),
    }
    this.lakes.push(body)
    this.version++
    return { level, body: body.id }
  }

  /** The colour class of a lake body: the first cell to ask decides (`compute`), every later cell reads it; the sea is class 0 */
  bodyColour(body: number, compute: (box: [number, number, number, number] | null) => number): number {
    if (body === 0) return 0
    const l = this.lakes.find((q) => q.id === body)
    if (!l) return compute(null)
    // The union box of every piece known so far (this cell's tile clips a big lake: its area must not read small)
    if (l.colour === undefined) l.colour = compute(l.pieces.reduce<[number, number, number, number]>((u, p) => [Math.min(u[0], p.box[0]), Math.min(u[1], p.box[1]), Math.max(u[2], p.box[2]), Math.max(u[3], p.box[3])], [Infinity, Infinity, -Infinity, -Infinity]))
    return l.colour
  }

  private readonly shapes = new WeakMap<WaterPieceLike, { shape: WaterShape; box: [number, number, number, number] }>()

  private entry(p: WaterPieceLike): { shape: WaterShape; box: [number, number, number, number] } {
    let e = this.shapes.get(p)
    if (!e) this.shapes.set(p, (e = { shape: new WaterShape([p]), box: ringsBox(p.rings) }))
    return e
  }

  private shapeOf(p: WaterPieceLike): WaterShape {
    return this.entry(p).shape
  }

  private boxOf(p: WaterPieceLike): [number, number, number, number] {
    return this.entry(p).box
  }

  /** A short scenic camera probe on loaded water, excluding the sea and river ribbons. */
  nearLake(x: number, z: number): boolean {
    for (const radius of [18, 50, 100]) {
      for (let i = 0; i < 16; i++) {
        const a = i * Math.PI / 8
        if (this.lakeLevelAt(x + radius * Math.cos(a), z + radius * Math.sin(a)) !== null) return true
      }
    }
    return false
  }

  /** The level of a known still body at (x, z), null outside every one (the sea is 0 and is not listed) */
  lakeLevelAt(x: number, z: number): number | null {
    for (const l of this.lakes) {
      for (const p of l.pieces) {
        if (x < p.box[0] || x > p.box[2] || z < p.box[1] || z > p.box[3]) continue
        if (p.shape.inside(x, z)) return l.level
      }
    }
    return null
  }

  /**
   * A river line: `raw` is the DEM along the points (any noise). Returns the level per point, monotone
   * downhill along the flow, equal to the known level wherever the line runs over a known sample. The
   * line is walked in its own order when that is downhill (known samples or the DEM trend decide), else
   * reversed. Levels of a line registered here are final.
   */
  river(pts: readonly Pt[], raw: readonly number[], half?: readonly number[], eph = false): number[] {
    const n = pts.length
    if (n === 0) return []
    const known: number[] = pts.map(([x, z]) => this.sampleLevel(x, z))
    const flowsForward = this.direction(pts, raw, known)
    const idx = pts.map((_, i) => (flowsForward ? i : n - 1 - i))
    // Smooth the DEM trend along the line (metres), then run the minimum downstream
    const trend = smoothByDistance(idx.map((i) => pts[i]), idx.map((i) => raw[i]), TREND_M)
    const lev = new Array<number>(n).fill(NaN)
    for (let k = 0; k < n; k++) if (Number.isFinite(known[idx[k]])) lev[k] = known[idx[k]]
    // Next known level downstream, per position
    const floor = new Array<number>(n).fill(-Infinity)
    let nextKnown = -Infinity
    for (let k = n - 1; k >= 0; k--) {
      if (Number.isFinite(lev[k])) nextKnown = lev[k]
      floor[k] = nextKnown
    }
    let cap = Infinity
    const isKnown = new Array<boolean>(n).fill(false)
    for (let k = 0; k < n; k++) {
      if (Number.isFinite(lev[k])) {
        // A known sample (another line's, or this cell's earlier pass) is final: the cells that registered it
        // have built their ground on it, so a second answer would open a seam. When it lies above what this
        // line has fallen to (a tributary registered first, at a confluence), the river continues from it:
        // the rise is between two known samples and is counted as a conflict, not as a step of this line
        isKnown[k] = true
        if (lev[k] > cap + 0.05) this.conflictCount++
        cap = lev[k]
        continue
      }
      const v = Math.min(cap, Math.max(floor[k], trend[k]))
      lev[k] = v
      cap = v
    }
    this.version++
    // Track the worst rise along the flow between this line's own samples
    for (let k = 1; k < n; k++) if (!isKnown[k] && !isKnown[k - 1]) this.maxRise = Math.max(this.maxRise, lev[k] - lev[k - 1])
    // Register the unknown samples, 10 m apart along the line
    const id = ++this.riverCount
    let acc = RIVER_STEP_M
    for (let k = 0; k < n; k++) {
      const i = idx[k]
      if (k > 0) acc += Math.hypot(pts[i][0] - pts[idx[k - 1]][0], pts[i][1] - pts[idx[k - 1]][1])
      if (acc >= RIVER_STEP_M && !Number.isFinite(known[i])) {
        this.addSample(pts[i][0], pts[i][1], lev[k], id, half ? half[i] : 2, eph)
        acc = 0
      }
    }
    const out = new Array<number>(n)
    for (let k = 0; k < n; k++) out[idx[k]] = lev[k]
    return out
  }

  /**
   * The water at (x, z): the level and whether it is still (lake, sea) or a river, null on dry ground.
   * Looks at every body seen so far, whichever cell registered it
   */
  waterAt(x: number, z: number, stillOnly = false): { level: number; still: boolean; sea?: boolean; eph?: boolean } | null {
    if (stillOnly && !this.sea.length && !this.lakes.length) return null
    if (this.wetTiles && !this.wetTiles.has(this.key(Math.floor(x / WET_TILE_M), Math.floor(z / WET_TILE_M)))) return null
    for (const s of this.sea) {
      if (x < s.box[0] || x > s.box[2] || z < s.box[1] || z > s.box[3]) continue
      if (s.shape.inside(x, z)) return { level: 0, still: true, sea: true }
    }
    const lk = this.lakeLevelAt(x, z)
    if (lk !== null) return { level: lk, still: true }
    if (stillOnly) return null
    const r = this.riverNear(x, z)
    return r && r.d <= r.half + 1 ? (r.eph ? { level: r.level, still: false, eph: true } : { level: r.level, still: false }) : null
  }

  /** Is anything of the water within the box (a cheap reject before the per-sample tests)? */
  anyWaterIn(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    const hit = (b: [number, number, number, number]) => !(b[0] > maxX || b[2] < minX || b[1] > maxZ || b[3] < minZ)
    if (this.sea.some((s) => hit(s.box)) || this.lakes.some((l) => l.pieces.some((p) => hit(p.box)))) return true
    const i0 = Math.floor((minX - SAMPLE_REACH_M) / SAMPLE_HASH_M)
    const i1 = Math.floor((maxX + SAMPLE_REACH_M) / SAMPLE_HASH_M)
    const j0 = Math.floor((minZ - SAMPLE_REACH_M) / SAMPLE_HASH_M)
    const j1 = Math.floor((maxZ + SAMPLE_REACH_M) / SAMPLE_HASH_M)
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > this.samples.size) {
      for (const list of this.samples.values()) for (const s of list) if (s.x >= minX && s.x <= maxX && s.z >= minZ && s.z <= maxZ) return true
      return false
    }
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (this.samples.has(this.key(i, j))) return true
    return false
  }

  /** The nearest river sample within `reach` metres */
  riverNear(x: number, z: number, reach = WATER_REACH_M): { d: number; level: number; half: number; eph?: boolean } | null {
    const ci = Math.floor(x / SAMPLE_HASH_M)
    const cj = Math.floor(z / SAMPLE_HASH_M)
    const span = Math.ceil(reach / SAMPLE_HASH_M)
    if (reach < 0 || !this.samples.size) return null
    let best: RiverSample | null = null
    let bestD2 = reach * reach
    for (let a = ci - span; a <= ci + span; a++) {
      for (let c = cj - span; c <= cj + span; c++) {
        const list = this.samples.get(this.key(a, c))
        if (!list) continue
        for (const s of list) {
          const dx = s.x - x, dz = s.z - z
          const d2 = dx * dx + dz * dz
          if (d2 < bestD2 || (!best && d2 === bestD2)) {
            best = s
            bestD2 = d2
          }
        }
      }
    }
    if (!best) return null
    const d = Math.sqrt(bestD2)
    return best.eph ? { d, level: best.level, half: best.half, eph: true } : { d, level: best.level, half: best.half }
  }

  /** A known river level near (x, z), NaN when none */
  riverLevelAt(x: number, z: number, reach = 12): number {
    return this.sampleLevel(x, z, reach)
  }

  private direction(pts: readonly Pt[], raw: readonly number[], known: readonly number[]): boolean {
    const n = pts.length
    // Known samples decide: the first known point is upstream of a lower known point
    let first = -1
    let last = -1
    for (let i = 0; i < n; i++) {
      if (Number.isFinite(known[i])) {
        if (first < 0) first = i
        last = i
      }
    }
    if (first >= 0 && last > first && Math.abs(known[first] - known[last]) > 0.05) return known[first] >= known[last]
    // Else the DEM trend: mean of the first third against the last third
    const t = Math.max(1, Math.floor(n / 3))
    let a = 0
    let b = 0
    for (let i = 0; i < t; i++) {
      a += raw[i]
      b += raw[n - 1 - i]
    }
    return a >= b
  }

  private key(i: number, j: number) {
    return i * 1048576 + j
  }

  private addSample(x: number, z: number, level: number, river: number, half: number, eph = false): void {
    this.markWet(x - WATER_REACH_M, z - WATER_REACH_M, x + WATER_REACH_M, z + WATER_REACH_M)
    const k = this.key(Math.floor(x / SAMPLE_HASH_M), Math.floor(z / SAMPLE_HASH_M))
    let list = this.samples.get(k)
    if (!list) this.samples.set(k, (list = []))
    const sample: RiverSample = eph ? { x, z, level, river, half, eph } : { x, z, level, river, half }
    list.push(sample)
    let line = this.lines.get(river)
    // Include each bank so a wide bend can reach a cell even when its centre
    // line is outside. Most registered rivers are far behind the rider.
    if (!line) {
      line = { points: [], box: [Infinity, Infinity, -Infinity, -Infinity] }
      this.lines.set(river, line)
    }
    const b = line.box
    b[0] = Math.min(b[0], x - half)
    b[1] = Math.min(b[1], z - half)
    b[2] = Math.max(b[2], x + half)
    b[3] = Math.max(b[3], z + half)
    line.points.push(sample)
  }

  /**
   * Everything known to carve the ground in the box (J13b seams): every still piece whose box (grown by `reachM`) overlaps it, at
   * its body's level (the sea at 0), and the stretches of every river line that come within `reachM` of it, as runs. A cell carves
   * with these as well as its own tile's water, so two cells sharing a border vertex carve it alike once both know the water
   */
  carveSourcesNear(minX: number, minZ: number, maxX: number, maxZ: number, reachM: number): { pieces: Array<{ level: number; shape: WaterShape; src?: WaterPieceLike }>; runs: Array<{ x: Float64Array; z: Float64Array; level: Float32Array; half: Float32Array }> } {
    const hit = (b: [number, number, number, number]) => !(b[0] > maxX + reachM || b[2] < minX - reachM || b[1] > maxZ + reachM || b[3] < minZ - reachM)
    const pieces: Array<{ level: number; shape: WaterShape; src?: WaterPieceLike }> = []
    for (const sp of this.sea) if (hit(sp.box)) pieces.push({ level: 0, shape: sp.shape })
    for (const l of this.lakes) for (const p of l.pieces) if (hit(p.box)) pieces.push({ level: l.level, shape: p.shape, src: p.src })
    const runs: Array<{ x: Float64Array; z: Float64Array; level: Float32Array; half: Float32Array }> = []
    const near = (q: RiverSample) => q.x >= minX - reachM - q.half && q.x <= maxX + reachM + q.half && q.z >= minZ - reachM - q.half && q.z <= maxZ + reachM + q.half
    for (const { points: line, box } of this.lines.values()) {
      if (!hit(box)) continue
      const part: RiverSample[] = []
      const flush = () => {
        if (part.length >= 2) {
          runs.push({
            x: Float64Array.from(part, (q) => q.x),
            z: Float64Array.from(part, (q) => q.z),
            level: Float32Array.from(part, (q) => q.level),
            half: Float32Array.from(part, (q) => q.half),
          })
        }
        part.length = 0
      }
      for (let k = 0; k < line.length; k++) {
        // One sample past each end of a stretch, so the run reaches the edge of the box
        if (near(line[k]) || (k + 1 < line.length && near(line[k + 1])) || (k > 0 && near(line[k - 1]))) part.push(line[k])
        else flush()
      }
      flush()
    }
    return { pieces, runs }
  }

  /** A signature of the water known within the box (pieces overlapping it, river samples in it): a cell built on it can tell it changed */
  signatureNear(minX: number, minZ: number, maxX: number, maxZ: number): string {
    const hit = (b: [number, number, number, number]) => !(b[0] > maxX || b[2] < minX || b[1] > maxZ || b[3] < minZ)
    let pieces = 0
    for (const sp of this.sea) if (hit(sp.box)) pieces++
    for (const l of this.lakes) for (const p of l.pieces) if (hit(p.box)) pieces++
    let samples = 0
    for (const { points, box } of this.lines.values()) {
      if (!hit(box)) continue
      if (box[0] >= minX && box[2] <= maxX && box[1] >= minZ && box[3] <= maxZ) samples += points.length
      else for (const q of points) if (q.x >= minX && q.x <= maxX && q.z >= minZ && q.z <= maxZ) samples++
    }
    return `${pieces}/${samples}`
  }

  private sampleLevel(x: number, z: number, reach = SAMPLE_REACH_M): number {
    const ci = Math.floor(x / SAMPLE_HASH_M)
    const cj = Math.floor(z / SAMPLE_HASH_M)
    const span = Math.ceil(reach / SAMPLE_HASH_M)
    let best = Infinity
    let level = NaN
    for (let a = ci - span; a <= ci + span; a++) {
      for (let c = cj - span; c <= cj + span; c++) {
        const list = this.samples.get(this.key(a, c))
        if (!list) continue
        for (const s of list) {
          const d = Math.hypot(s.x - x, s.z - z)
          if (d <= reach && d < best) {
            best = d
            level = s.level
          }
        }
      }
    }
    return level
  }

  stats(): WaterStats {
    const lakes = this.lakes.length + (this.seaSeen ? 1 : 0)
    return { bodies: lakes + this.riverCount, lakes, rivers: this.riverCount, maxStep: this.maxRise, conflicts: this.conflictCount }
  }
}

/** Is a vertex of `p` within SNAP_M of the piece `q` (box test first)? */
function closeTo(p: WaterPieceLike, box: [number, number, number, number], q: { shape: WaterShape; box: [number, number, number, number] }): boolean {
  if (box[0] > q.box[2] + SNAP_M || q.box[0] > box[2] + SNAP_M || box[1] > q.box[3] + SNAP_M || q.box[1] > box[3] + SNAP_M) return false
  for (const ring of p.rings) {
    const stride = Math.max(1, Math.floor(ring.length / 60))
    for (let k = 0; k < ring.length; k += stride) {
      const [x, z] = ring[k]
      if (q.shape.inside(x, z) || q.shape.shoreDist(x, z, SNAP_M) <= SNAP_M) return true
    }
  }
  return false
}

/** Two pieces are one water when a vertex of one lies in or on the other (tile buffers overlap, tile cuts touch) */
function touches(a: WaterPieceLike, sa: WaterShape, b: WaterShape, bp: WaterPieceLike): boolean {
  const test = (p: WaterPieceLike, other: WaterShape) => {
    let total = 0
    for (const r of p.rings) total += r.length
    const stride = Math.max(1, Math.floor(total / 400))
    let c = 0
    for (const ring of p.rings) {
      for (let k = 0; k < ring.length; k++) {
        if (c++ % stride) continue
        const [x, z] = ring[k]
        if (other.inside(x, z) || other.shoreDist(x, z, TOUCH_M) < TOUCH_M) return true
      }
    }
    return false
  }
  return test(a, b) || test(bp, sa)
}

/** Values smoothed by a triangular window of `length` metres of path */
export function smoothByDistance(pts: readonly Pt[], v: readonly number[], length: number): number[] {
  const n = pts.length
  const s = new Array<number>(n).fill(0)
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  const half = length / 2
  const out = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    let w = 0
    let sum = 0
    for (let j = i; j >= 0 && s[i] - s[j] <= half; j--) {
      const wt = 1 - (s[i] - s[j]) / half
      w += wt
      sum += wt * v[j]
    }
    for (let j = i + 1; j < n && s[j] - s[i] <= half; j++) {
      const wt = 1 - (s[j] - s[i]) / half
      w += wt
      sum += wt * v[j]
    }
    out[i] = w > 0 ? sum / w : v[i]
  }
  return out
}

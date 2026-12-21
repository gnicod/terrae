// Still water as one level surface each: a lake at its shoreline level (a low percentile of
// the DEM around its outline: robust to DEM noise and dams, never tilted), the sea at 0 m.
// A lake comes cut into pieces by the vector tiles (each clipped to its tile plus a buffer):
// the pieces of one lake are grouped into one body with one level, and the tile cuts are
// not shores (no carve ridge, no foam line across the lake). The mesh has interior points so
// the shader can tint by depth (surface minus terrain) and draw foam by shore distance.
// Pure.

import Delaunator from 'delaunator'
import { pause, runSync, type Steps } from './steps'

type Pt = [number, number]

/** Even-odd point in polygon (outer ring then holes) */
export function inWater(rings: ReadonlyArray<ReadonlyArray<Pt>>, x: number, z: number): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i]
      const [xj, zj] = ring[j]
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
    }
  }
  return inside
}

/** A lake's level from DEM heights sampled along its shore: the 20th percentile */
export function lakeLevel(shoreHeights: readonly number[]): number | null {
  const v = shoreHeights.filter((h) => Number.isFinite(h)).sort((a, b) => a - b)
  if (!v.length) return null
  return v[Math.floor((v.length - 1) * 0.2)]
}

/** The sea in the local frame: 0 m DEM height, with the same alignment the DEM gets */
export function seaLocalY(baseAlt: number, demOffset: number): number {
  return -baseAlt - demOffset
}

/** Points along the rings every `step` metres (the shoreline, inserted into the terrain too) */
export function shorePoints(rings: ReadonlyArray<ReadonlyArray<Pt>>, step = 12): Pt[] {
  const out: Pt[] = []
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k]
      const b = ring[(k + 1) % ring.length]
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
      for (let q = 0; q < n; q++) out.push([a[0] + ((b[0] - a[0]) * q) / n, a[1] + ((b[1] - a[1]) * q) / n])
    }
  }
  return out
}

/** Distance from a point to the nearest edge of the rings */
export function distToShore(rings: ReadonlyArray<ReadonlyArray<Pt>>, x: number, z: number): number {
  let best = Infinity
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k]
      const b = ring[(k + 1) % ring.length]
      const vx = b[0] - a[0]
      const vz = b[1] - a[1]
      const l2 = vx * vx + vz * vz
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / l2)) : 0
      best = Math.min(best, Math.hypot(a[0] + vx * t - x, a[1] + vz * t - z))
    }
  }
  return best
}

export interface WaterMesh {
  /** x, z per vertex (y is the level, the same for all) */
  xz: Float64Array
  indices: Uint32Array
}

/**
 * A level water surface over the rings: the shoreline every `shoreStep` m plus a grid inside
 * (spacing grown so a big lake stays under `maxPoints`), triangulated, triangles outside the
 * water dropped. `keep(x, z)` limits the grid (to the corridor); `covered(x, z)`: drawn by
 * another piece of the same body (triangles wholly inside it are dropped); `ownTri(x, z)`:
 * triangles by their centroid (a chunk's own water; its points come from a wider `keep`)
 */
export function waterMesh(rings: ReadonlyArray<ReadonlyArray<Pt>>, opts: WaterMeshOptions = {}): WaterMesh | null {
  return runSync(waterMeshSteps(rings, opts))
}

export interface WaterMeshOptions {
  shoreStep?: number
  maxPoints?: number
  keep?: (x: number, z: number) => boolean
  covered?: (x: number, z: number) => boolean
  ownTri?: (x: number, z: number) => boolean
}

/** waterMesh in steps (yields along the grid and the triangles) */
export function* waterMeshSteps(rings: ReadonlyArray<ReadonlyArray<Pt>>, { shoreStep = 12, maxPoints = 3000, keep, covered, ownTri }: WaterMeshOptions = {}): Steps<WaterMesh | null> {
  const shore = shorePoints(rings, shoreStep)
  if (shore.length < 3) return null
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const [x, z] of shore) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
  }
  const area = (maxX - minX) * (maxZ - minZ)
  const step = Math.max(15, Math.sqrt(area / Math.max(1, maxPoints - shore.length)))
  const pts: Pt[] = [...shore]
  let line = 0
  for (let z = minZ + step / 2; z < maxZ; z += step) {
    if (pause(++line, 4)) yield
    for (let x = minX + step / 2; x < maxX; x += step) {
      // The cheap test first (a chunk's region), then the polygon
      if ((keep && !keep(x, z)) || !inWater(rings, x, z)) continue
      if (distToShore(rings, x, z) < step * 0.35) continue
      pts.push([x, z])
    }
  }
  const xz = new Float64Array(pts.length * 2)
  pts.forEach(([x, z], i) => { xz[2 * i] = x; xz[2 * i + 1] = z })
  yield
  const tri = new Delaunator(xz).triangles
  yield
  const keepTri: number[] = []
  for (let t = 0; t < tri.length; t += 3) {
    if (pause(t, 1500)) yield
    const a = tri[t], b = tri[t + 1], c = tri[t + 2]
    const cx = (xz[2 * a] + xz[2 * b] + xz[2 * c]) / 3
    const cz = (xz[2 * a + 1] + xz[2 * b + 1] + xz[2 * c + 1]) / 3
    if (ownTri && !ownTri(cx, cz)) continue
    if (keep && !keep(cx, cz)) continue
    if (!inWater(rings, cx, cz)) continue
    // Already drawn by another piece: only a triangle wholly inside it is left out (one that
    // straddles the other piece's edge stays, or a gap opens along the tile seam)
    if (covered && covered(xz[2 * a], xz[2 * a + 1]) && covered(xz[2 * b], xz[2 * b + 1]) && covered(xz[2 * c], xz[2 * c + 1]) && covered(cx, cz)) continue
    // Face up (normal +y)
    const ny = (xz[2 * b + 1] - xz[2 * a + 1]) * (xz[2 * c] - xz[2 * a]) - (xz[2 * b] - xz[2 * a]) * (xz[2 * c + 1] - xz[2 * a + 1])
    if (ny >= 0) keepTri.push(a, b, c)
    else keepTri.push(a, c, b)
  }
  if (!keepTri.length) return null
  return { xz, indices: Uint32Array.from(keepTri) }
}

/** Depth the ground is carved to under still water: deeper away from the shore */
export function carveDepth(distFromShore: number): number {
  return Math.max(0.6, Math.min(8, 0.6 + distFromShore * 0.12))
}

/** Shoreline samples in a hash, for "how far to the shore" within a short reach */
export class ShoreIndex {
  /** Per cell: short shore pieces (<= step long) as ax, az, bx, bz */
  private readonly cells = new Map<number, number[]>()
  private readonly cell: number
  private readonly step: number
  readonly minX: number
  readonly minZ: number
  readonly maxX: number
  readonly maxZ: number

  /** `shore`: rings (every edge a shore) or the real shore segments of a body */
  constructor(shore: ReadonlyArray<ReadonlyArray<Pt>> | readonly Seg[], step = 5, cell = 20) {
    this.cell = cell
    this.step = step
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    const segs: Seg[] = []
    if (isSegs(shore)) segs.push(...shore)
    else for (const ring of shore as ReadonlyArray<ReadonlyArray<Pt>>) for (let k = 0; k < ring.length; k++) segs.push([ring[k], ring[(k + 1) % ring.length]])
    for (const [p, q] of segs) {
      const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step))
      for (let i = 0; i < n; i++) {
        const ax = p[0] + ((q[0] - p[0]) * i) / n
        const az = p[1] + ((q[1] - p[1]) * i) / n
        const bx = p[0] + ((q[0] - p[0]) * (i + 1)) / n
        const bz = p[1] + ((q[1] - p[1]) * (i + 1)) / n
        const k = this.key(Math.floor((ax + bx) / 2 / cell), Math.floor((az + bz) / 2 / cell))
        let arr = this.cells.get(k)
        if (!arr) this.cells.set(k, (arr = []))
        arr.push(ax, az, bx, bz)
        minX = Math.min(minX, ax, bx); maxX = Math.max(maxX, ax, bx); minZ = Math.min(minZ, az, bz); maxZ = Math.max(maxZ, az, bz)
      }
    }
    this.minX = minX; this.minZ = minZ; this.maxX = maxX; this.maxZ = maxZ
  }

  private key(cx: number, cz: number) {
    return (cx + 32768) * 65536 + (cz + 32768)
  }

  /** Distance to the shore (to its segments, exactly), or Infinity beyond maxR */
  dist(x: number, z: number, maxR = 30): number {
    const r = Math.ceil((maxR + this.step) / this.cell)
    const cx = Math.floor(x / this.cell)
    const cz = Math.floor(z / this.cell)
    let best = maxR
    let found = false
    for (let a = -r; a <= r; a++) {
      for (let b = -r; b <= r; b++) {
        const arr = this.cells.get(this.key(cx + a, cz + b))
        if (!arr) continue
        for (let i = 0; i < arr.length; i += 4) {
          const ax = arr[i], az = arr[i + 1]
          const vx = arr[i + 2] - ax
          const vz = arr[i + 3] - az
          const l2 = vx * vx + vz * vz
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0
          const d = Math.hypot(ax + vx * t - x, az + vz * t - z)
          if (d < best) {
            best = d
            found = true
          }
        }
      }
    }
    return found ? best : Infinity
  }
}

/** A shore segment */
export type Seg = readonly [Pt, Pt]

function isSegs(a: ReadonlyArray<ReadonlyArray<Pt>> | readonly Seg[]): a is readonly Seg[] {
  // A ring has 3 points or more; a segment exactly 2
  return a.length > 0 && a.every((r) => r.length === 2)
}

/** Points along segments every `step` metres (each segment's start included, its end not) */
export function segPoints(segs: readonly Seg[], step = 12): Pt[] {
  const out: Pt[] = []
  for (const [a, b] of segs) {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    for (let q = 0; q < n; q++) out.push([a[0] + ((b[0] - a[0]) * q) / n, a[1] + ((b[1] - a[1]) * q) / n])
  }
  return out
}

/** One piece of still water as decoded from one vector tile */
export interface WaterPiece {
  /** Outer ring then holes, local metres */
  rings: Pt[][]
  sea: boolean
  /** Per ring, per edge k -> k+1: the edge lies on or outside the tile's own square (a tile cut, not a shore) */
  cut?: boolean[][]
  /** Stable id (tile and index): the same piece in every chunk build */
  id?: string
  /** Tagged intermittent: no water in a dry biome's dry months */
  intermittent?: boolean
}

/** A lake or the sea: its pieces, its real shore and one level */
export interface StillWater {
  pieces: Pt[][][]
  /** The pieces' ids, when they have one (the same order as `pieces`) */
  ids: string[]
  /** Shore segments (tile cuts left out) */
  shore: Seg[]
  level: number
  sea: boolean
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

/** Inside any piece of the body */
export function inBody(b: Pick<StillWater, 'pieces' | 'minX' | 'minZ' | 'maxX' | 'maxZ'>, x: number, z: number): boolean {
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return false
  for (const rings of b.pieces) if (inWater(rings, x, z)) return true
  return false
}

/**
 * Per-edge tile-cut flags for a ring in tile coordinates: an edge whose two ends both lie on
 * or past the same side of the tile square [0, extent] is the clip, not a shore
 */
export function tileCutFlags(ring: ReadonlyArray<{ x: number; y: number }>, extent: number): boolean[] {
  const side = (p: { x: number; y: number }) => (p.x <= 0 ? 1 : 0) | (p.x >= extent ? 2 : 0) | (p.y <= 0 ? 4 : 0) | (p.y >= extent ? 8 : 0)
  return ring.map((p, k) => (side(p) & side(ring[(k + 1) % ring.length])) !== 0)
}

function bboxOf(rings: ReadonlyArray<ReadonlyArray<Pt>>): [number, number, number, number] {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const r of rings) for (const [x, z] of r) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return [minX, minZ, maxX, maxZ]
}

/** Strictly inside the rings (not on their edge, within `tol`) */
function strictlyIn(rings: ReadonlyArray<ReadonlyArray<Pt>>, x: number, z: number, tol = 0.5): boolean {
  return inWater(rings, x, z) && distToShore(rings, x, z) > tol
}

/** The same water: two pieces that overlap (tile buffers) or touch along a cut */
function samePiece(a: WaterPiece, b: WaterPiece, ba: number[], bb: number[]): boolean {
  if (ba[0] > bb[2] + 1 || bb[0] > ba[2] + 1 || ba[1] > bb[3] + 1 || bb[1] > ba[3] + 1) return false
  const touches = (p: WaterPiece, q: WaterPiece) => {
    const outer = p.rings[0]
    const stride = Math.max(1, Math.floor(outer.length / 400))
    for (let k = 0; k < outer.length; k += stride) {
      const [x, z] = outer[k]
      if (inWater(q.rings, x, z) || distToShore(q.rings, x, z) < 0.5) return true
    }
    return false
  }
  return touches(a, b) || touches(b, a)
}

/**
 * Group tile pieces into bodies (every sea piece is one sea), find each body's real shore
 * and its level: the sea at `seaY`, a lake at the 20th percentile of the DEM along its real
 * shore. `use(piece)`: pieces to consider at all (near the route)
 */
export function stillWaterBodies(pieces: readonly WaterPiece[], o: { demAt: (x: number, z: number) => number | null; seaY: number; use?: (p: WaterPiece) => boolean }): StillWater[] {
  return runSync(stillWaterBodiesSteps(pieces, o))
}

/** stillWaterBodies in steps (a yield per piece grouped and per body levelled) */
export function* stillWaterBodiesSteps(pieces: readonly WaterPiece[], { demAt, seaY, use }: { demAt: (x: number, z: number) => number | null; seaY: number; use?: (p: WaterPiece) => boolean }): Steps<StillWater[]> {
  // Pieces with ids in id order: every build groups and draws them the same way
  const list = pieces.filter((p) => p.rings[0] && p.rings[0].length >= 3 && (!use || use(p)))
  if (list.every((p) => p.id)) list.sort((a, b) => (a.id! < b.id! ? -1 : a.id! > b.id! ? 1 : 0))
  const boxes = list.map((p) => bboxOf(p.rings))
  const parent = list.map((_p, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const seaRoot = list.findIndex((p) => p.sea)
  for (let i = 0; i < list.length; i++) {
    yield
    if (list[i].sea) {
      parent[find(i)] = find(seaRoot)
      continue
    }
    for (let j = 0; j < i; j++) if (!list[j].sea && find(i) !== find(j) && samePiece(list[i], list[j], boxes[i], boxes[j])) parent[find(i)] = find(j)
  }
  const groups = new Map<number, number[]>()
  list.forEach((_p, i) => {
    const r = find(i)
    let g = groups.get(r)
    if (!g) groups.set(r, (g = []))
    g.push(i)
  })
  const out: StillWater[] = []
  for (const g of groups.values()) {
    yield
    const sea = list[g[0]].sea
    const shore: Seg[] = []
    for (const i of g) {
      const p = list[i]
      p.rings.forEach((ring, ri) => {
        for (let k = 0; k < ring.length; k++) {
          if (p.cut?.[ri]?.[k]) continue
          const a = ring[k]
          const b = ring[(k + 1) % ring.length]
          if (a[0] === b[0] && a[1] === b[1]) continue
          // A piece without flags (tests, other sources): a cut edge runs inside another piece of the same body (its buffer)
          if (p.cut) {
            shore.push([a, b])
            continue
          }
          const mx = (a[0] + b[0]) / 2
          const mz = (a[1] + b[1]) / 2
          if (g.some((j) => j !== i && mx >= boxes[j][0] && mx <= boxes[j][2] && mz >= boxes[j][1] && mz <= boxes[j][3] && strictlyIn(list[j].rings, mx, mz))) continue
          shore.push([a, b])
        }
      })
    }
    let level: number | null = seaY
    if (!sea) {
      const hs: number[] = []
      const samples = shore.length ? segPoints(shore, 20) : list[g[0]].rings[0]
      for (const [x, z] of samples) {
        const h = demAt(x, z)
        if (h !== null) hs.push(h)
      }
      level = lakeLevel(hs)
    }
    if (level === null) continue
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    for (const i of g) {
      minX = Math.min(minX, boxes[i][0]); minZ = Math.min(minZ, boxes[i][1]); maxX = Math.max(maxX, boxes[i][2]); maxZ = Math.max(maxZ, boxes[i][3])
    }
    out.push({ pieces: g.map((i) => list[i].rings), ids: g.map((i) => list[i].id ?? ''), shore, level, sea, minX, minZ, maxX, maxZ })
  }
  return out
}

/**
 * One level per lake for the whole ride: the world is built in chunks, and a lake that spans
 * two of them must not get two levels. The first build that meets a lake fixes its level;
 * later builds that see any of its pieces (by id) or water touching it take that level
 */
export class WaterRegistry {
  private readonly lakes: Array<{ level: number; ids: Set<string>; pieces: Array<{ rings: Pt[][]; box: [number, number, number, number] }> }> = []

  /** Bodies as one chunk build grouped them, with the levels fixed (a new lake is registered with its own, after `onNew` may adjust it) */
  resolve(bodies: StillWater[], onNew?: (b: StillWater) => void): StillWater[] {
    return runSync(this.resolveSteps(bodies, onNew))
  }

  /** resolve in steps (a yield per body) */
  *resolveSteps(bodies: StillWater[], onNew?: (b: StillWater) => void): Steps<StillWater[]> {
    for (const b of bodies) {
      yield
      if (b.sea) continue
      const boxes = b.pieces.map((rings) => bboxOf(rings))
      const known = this.lakes.find((l) => b.ids.some((id) => id && l.ids.has(id)) || b.pieces.some((rings, i) => l.pieces.some((q) => samePiece({ rings, sea: false }, { rings: q.rings, sea: false }, boxes[i], q.box))))
      if (known) {
        b.level = known.level
        b.ids.forEach((id, i) => {
          if (!id || known.ids.has(id)) return
          known.ids.add(id)
          known.pieces.push({ rings: b.pieces[i], box: boxes[i] })
        })
      } else {
        onNew?.(b)
        this.lakes.push({ level: b.level, ids: new Set(b.ids.filter(Boolean)), pieces: b.pieces.map((rings, i) => ({ rings, box: boxes[i] })) })
      }
    }
    return bodies
  }

  /** Lakes known so far */
  get size(): number {
    return this.lakes.length
  }

  /** The level of a known lake at (x, z), null outside every lake */
  levelAt(x: number, z: number): number | null {
    for (const l of this.lakes) {
      for (const p of l.pieces) {
        if (x < p.box[0] || x > p.box[2] || z < p.box[1] || z > p.box[3]) continue
        if (inWater(p.rings, x, z)) return l.level
      }
    }
    return null
  }
}

/** Winter ice forms at the edges of still lakes above this altitude (metres)... */
export const ICE_ALT_M = 900
/** ...when they are small: the longer side of the bounding box under this (metres) */
export const ICE_LAKE_M = 1500

/**
 * A river's downstream speed along its points (m/s, signed: positive in the line's own order).
 * OSM draws waterways downstream; a line whose water level clearly climbs from start to end is
 * read the other way. Calm on the flat (0.5 m/s), quicker where it drops, capped at 2.6 m/s
 */
export function riverFlow(dist: readonly number[], level: readonly number[], halfWindowM = 150): number[] {
  const n = dist.length
  if (n < 2) return new Array<number>(n).fill(0.5)
  const total = dist[n - 1] - dist[0]
  const sign = level[n - 1] - level[0] > Math.max(2, total * 0.002) ? -1 : 1
  const out: number[] = []
  let a = 0
  let b = 0
  for (let q = 0; q < n; q++) {
    while (dist[q] - dist[a] > halfWindowM) a++
    while (b < n - 1 && dist[b + 1] - dist[q] <= halfWindowM) b++
    const span = dist[b] - dist[a]
    const drop = span > 1 ? ((level[a] - level[b]) / span) * sign : 0
    out.push(sign * Math.min(2.6, 0.5 + Math.max(0, drop) * 30))
  }
  return out
}

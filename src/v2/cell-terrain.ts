// World v2 cell terrain (job J5): one triangulated ground per cell, pulled to the road profiles.
//
// Vertex set of a cell: the cell's border points (the shared `cellEdgePoints`, every ring, so two
// neighbours hold the very same vertices on their common edge), a lattice snapped to the WORLD (multiples
// of the grid in the session frame, so cells line up), and rows of points across every road (offsets by
// class, every ~10 m along it) that carry the road's height and its bank. planTerrain is pure geometry
// (runs in the world-v2 worker, job `tri`); live DEM and border samples surround the worker mesh passes.
//
// Heights: the DEM, pulled to the road profile through the distance to the road centre line: inside the
// flat band the ground IS the profile height (less a sink so the strip rides above it), then it blends back
// to the DEM (flattenHeight), steeper where the hill stands well above or below the road (benchHeight),
// a hill over a tunnel, a gap under a bridge. A border vertex and a row vertex use the same formula with
// the same road and distance, so a road crossing a border is the same height on both sides by construction.
//
// flattenHeight / benchHeight / the constants are copies of world3d/corridor.ts (v1 stays untouched).
import { dietStep, keepLattice, latticeLevel, type TerrainDiet } from './terrain-diet'
import Delaunator from 'delaunator'
import type { LocalProjection } from '../shared/projection'
import { bankOffsetM, BANK_MIN_ROAD_M, demTan } from './cell-banks'
import { cellEdgePoints, type CellId } from './cells'
import type { ProfileClass, ProfileKind } from './road-profile'

export const GRID_R0_M = 40
export const GRID_R1_M = 80
/**
 * GP1 dense terrain (EngineDebug.denseTerrain, the plane game's default): the lattice by ring and tier, so a plane over R1 sees
 * the DEM's own relief (Terrarium z13 is ~13.5 m a pixel at 45 degrees N over a ~30 m source) and not 80 m facets. Rows by
 * terrainDensity (detail.ts GEOMETRY): Epic 5, Ultra 2.5, High 1.8, Medium 1.3, Low 1
 */
export const DENSE_LATTICE: ReadonlyArray<{ from: number; r0: number; r1: number }> = [
  { from: 5, r0: 16, r1: 20 },
  // Epic, the S23 tier (terrainDensity 3.5): between Ultra's and the old desktop Epic's
  { from: 3.5, r0: 20, r1: 24 },
  { from: 2.5, r0: 24, r1: 28 },
  { from: 1.8, r0: 30, r1: 40 },
  { from: 1.3, r0: 36, r1: 56 },
  { from: 0, r0: 40, r1: 70 },
]
/** The lattice of a ring (0 = R0, else R1) for a tier's terrainDensity; `dense` off = GRID_R0_M / GRID_R1_M */
export function latticeFor(ring: number, density: number, dense: boolean): number {
  if (!dense) return ring === 0 ? GRID_R0_M : GRID_R1_M
  const row = DENSE_LATTICE.find((r) => density >= r.from) ?? DENSE_LATTICE[DENSE_LATTICE.length - 1]
  return ring === 0 ? row.r0 : row.r1
}
/** Border vertex spacing, every ring (R0 and R1 neighbours share the same vertices) */
export const BORDER_STEP_M = 10

// --- copied from world3d/corridor.ts ---
export const FLAT_IN_M = 8
export const FLAT_OUT_M = 20
export const FLAT_MAX_M = 44
export const FLAT_RUN_PER_M = 1.3
export const ROAD_SINK_M = 0.2
export const BRIDGE_GAP_M = 3.5
export const BENCH_CUT_DEG = 60
export const BENCH_FILL_DEG = 72
export const BENCH_CUT_IN_M = 5.6
export const BENCH_FILL_IN_M = 5.0
export const BENCH_FROM_M = 3
export const BENCH_FULL_M = 6
export const TUNNEL_COVER_M = 8
/** Most the ground is raised over a tunnel that has less than TUNNEL_COVER_M of hill on it */
export const TUNNEL_RAISE_MAX_M = 2
export const GRID_CLEAR_M = 44

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The DEM pulled to the road: the road's height less the sink out to `inner`, back to the DEM by the reach */
export function flattenHeight(demH: number, roadH: number, d: number, inner = FLAT_IN_M, outer = FLAT_OUT_M, sink = ROAD_SINK_M): number {
  const reach = Math.min(FLAT_MAX_M, Math.max(outer, inner + Math.abs(demH - (roadH - sink)) * FLAT_RUN_PER_M))
  if (!(d < reach)) return demH
  const t = smoothstep(inner, reach, d)
  return roadH - sink + (demH - (roadH - sink)) * t
}

/** flattenHeight with the steep bench where the hill stands 3 m or more above or below the road */
export function benchHeight(demH: number, roadH: number, d: number, inner = FLAT_IN_M, outer = FLAT_OUT_M, sink = ROAD_SINK_M): number {
  const soft = flattenHeight(demH, roadH, d, inner, outer, sink)
  const base = roadH - sink
  const rise = demH - base
  const a = Math.abs(rise)
  if (a < BENCH_FROM_M) return soft
  const k = smoothstep(BENCH_FROM_M, BENCH_FULL_M, a)
  const cut = rise > 0
  const benchIn = cut ? BENCH_CUT_IN_M : BENCH_FILL_IN_M
  const run = a / Math.tan(((cut ? BENCH_CUT_DEG : BENCH_FILL_DEG) * Math.PI) / 180)
  let hard: number
  if (d <= benchIn) hard = base
  else if (d >= benchIn + run) hard = demH
  else hard = base + rise * ((d - benchIn) / run)
  return soft + (hard - soft) * k
}

/** Flat band and soft reach by class: a path barely disturbs the hill, a main road carves it */
export const FLAT_BY_CLASS: Record<ProfileClass, readonly [number, number]> = {
  motorway: [10, 24],
  primary: [FLAT_IN_M, FLAT_OUT_M],
  secondary: [FLAT_IN_M, FLAT_OUT_M],
  tertiary: [FLAT_IN_M, FLAT_OUT_M],
  residential: [5, 14],
  path: [3, 10],
}

/** Ground height at distance `d` from a road centre line of height `roadY` */
export function groundHeight(demH: number, roadY: number, kind: ProfileKind, cls: ProfileClass, d: number, dive = false): number {
  const [inner, outer] = FLAT_BY_CLASS[cls]
  if (kind === 'bridge') {
    // Whatever passes under stays BRIDGE_GAP_M below the deck, fading out beside it
    const w = 1 - smoothstep(10, 22, d)
    return demH + (Math.min(demH, roadY - BRIDGE_GAP_M) - demH) * w
  }
  if (kind === 'tunnel') {
    // J13b: a tunnel that dives under flat ground (Profile.dive) has no hill to make: the ground stays (it raised a 2 m ridge along
    // the Tunnel de l'Etoile, Paris km 2 to 2.17)
    if (dive) return demH
    // The hill covers the tube and meets the DEM again a little way out. The cover is a mound of at most
    // TUNNEL_RAISE_MAX_M: asking the ground to stand TUNNEL_COVER_M over a shallow tube raised cliffs
    // (12 m slabs on the Paris underpasses) beside the surface roads that cross it
    const top = roadY + TUNNEL_COVER_M
    return demH < top ? demH + Math.min(top - demH, TUNNEL_RAISE_MAX_M) * (1 - smoothstep(7, 22, d)) : demH
  }
  return benchHeight(demH, roadY, d, inner, outer)
}

/** Half widths of the carriageway by class (the crowned strip and the first terrain row use them) */
export const STRIP_HALF_M: Record<ProfileClass, number> = { motorway: 6, primary: 4.2, secondary: 3.6, tertiary: 3, residential: 2.6, path: 1.2 }

/** Row offsets by class, metres from the centre line (both sides) */
export const ROW_OFFSETS: Record<ProfileClass, readonly number[]> = {
  motorway: [6.6, 9, 15, 25, 40],
  primary: [4.8, 5.8, 9, 16, 28],
  secondary: [4.2, 5.8, 9, 16, 28],
  tertiary: [3.6, 6, 10, 18],
  residential: [3.2, 7, 14],
  path: [2.4, 7],
}
/** Extra rows where the hill is cut or filled (bench): the face of the bench */
export const BENCH_ROWS = [11, 20]
/** Metres along the road between rows */
export const ROW_STRIDE_M: Record<ProfileClass, number> = { motorway: 10, primary: 10, secondary: 10, tertiary: 20, residential: 30, path: 30 }
/** A row is kept whatever the stride where the road turns by more than this since the last row, radians */
const ROW_TURN_RAD = 0.35
/** J13: on a straight run (samples within ROW_STRAIGHT_M of the chord) at constant grade (ROW_LEVEL_M) with the DEM beside the road
 * (no bench) the rows come every ROW_SPAN x stride instead of every stride: a dense town's straight streets cost half the triangles */
export const ROW_SPAN = 4
export const ROW_STRAIGHT_M = 0.15
export const ROW_LEVEL_M = 0.08
const CLASS_RANK: Record<ProfileClass, number> = { motorway: 0, primary: 1, secondary: 2, tertiary: 3, residential: 4, path: 5 }

/** Rows nearer than this to the cell border are left to the border vertices */
const BORDER_KEEP_M = 3
/** Two vertices closer than this are one (the first wins) */
const MIN_SPACING_M = 2.5
/** R1 grows rows only this close to a border: the lattice beyond stays plain DEM */
export const R1_BAND_M = 60
const HASH_M = 64

export interface TerrainLine {
  cls: ProfileClass
  /** The way's own vertices (for the nearest-road tests) */
  x: ArrayLike<number>
  z: ArrayLike<number>
  /** The profile samples (J4 sampleWay): same indexing as the profile's y and kind */
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  /** 1 where the DEM stands 3 m or more off the road at the sample (bench rows) */
  bench: ArrayLike<number>
  /** The profile heights at the samples (J13: a straight, level run needs fewer rows); absent: rows are not thinned */
  y?: ArrayLike<number>
  /**
   * J13b: the line is nowhere near the rider's route: its rows keep only the strip edge (and the bench faces), FAR_STRIDE x apart.
   * Tibidabo's R0 cells spent 35-44k terrain triangles each on the rows of ~4000 streets, most of them never ridden past
   */
  far?: boolean
}
/** Stride factor of a far line's rows */
export const FAR_STRIDE = 2

/** True when the samples a..b (inclusive) of the line lie on one straight, constant-grade run no longer than `span` metres, with the DEM beside it (no bench) */
export function straightRun(l: TerrainLine, a: number, b: number, span: number): boolean {
  const y = l.y
  if (!y || b <= a + 1) return false
  const dx = l.sx[b] - l.sx[a]
  const dz = l.sz[b] - l.sz[a]
  const len = Math.hypot(dx, dz)
  if (len < 1e-6 || len > span) return false
  for (let k = a; k <= b; k++) if (l.bench[k]) return false
  for (let k = a + 1; k < b; k++) {
    const u = ((l.sx[k] - l.sx[a]) * dx + (l.sz[k] - l.sz[a]) * dz) / (len * len)
    if (u < 0 || u > 1) return false
    const lat = Math.abs((l.sx[k] - l.sx[a]) * dz - (l.sz[k] - l.sz[a]) * dx) / len
    if (lat > ROW_STRAIGHT_M) return false
    if (Math.abs(y[k] - (y[a] + (y[b] - y[a]) * u)) > ROW_LEVEL_M) return false
  }
  return true
}

export interface TerrainPlanInput {
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  /** Border vertices, x z pairs, each once (corners included), from cellEdgePoints at BORDER_STEP_M */
  border: ArrayLike<number>
  grid: number
  /** Rows only within R1_BAND_M of the border (an R1 cell) */
  rowsNearBorderOnly: boolean
  lines: readonly TerrainLine[]
  /** Water (J8): extra vertices along shores and rivers (x z pairs) and the segments (ax az bx bz) the lattice keeps `clearM` away from */
  water?: { extra: ArrayLike<number>; avoid: ArrayLike<number>; clearM: number }
  /** F2 (cell-banks.ts): bank candidates (x z pairs, found on the main thread on steep ground near a road) and the pitch they were laid on */
  bank?: { xz: ArrayLike<number>; pitch: number }
  /** S2b (terrain-diet.ts): the lattice is thinned by distance to the route; absent = the full lattice (?w3dpop=off) */
  diet?: TerrainDiet
  /**
   * GP3c (geomorph on, with a diet): the R1 lattice (`grid`, unthinned). In the diet's thinned squares both rings lay the R1 lattice,
   * jittered by world index, so an R0 cell holds its R1 cell's vertices there and triangulates them the same way: the geomorph's
   * start surface is R1 itself, not R1 read at R0's own (72 m) points under R1's (84 m) facets. Absent = each ring its own lattice
   */
  morphLattice?: { grid: number }
}

/** GP3c: R0 takes the R1 lattice in a thinned square when R1's spacing there is at most this much coarser than its own */
export const MORPH_LATTICE_MAX_RATIO = 1.25
/** GP3c: the jitter of an aligned lattice point, a share of its spacing (breaks the square lattice's cocircular ties, so Delaunay is unique) */
export const MORPH_LATTICE_JITTER = 0.1

/** Two numbers in [-1, 1) from a world lattice index (both rings get the same) */
function latticeJitter(gi: number, gj: number, out: number[]): void {
  let h = Math.imul(gi | 0, 0x27d4eb2d) ^ Math.imul(gj | 0, 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  out[0] = ((h & 0xffff) / 0x8000) - 1
  out[1] = (((h >>> 16) & 0xffff) / 0x8000) - 1
}

export const VERTEX_BORDER = 0
export const VERTEX_LATTICE = 1
export const VERTEX_ROW = 2
/** A vertex along a shore / river bank (height: the carved DEM, pulled to a road if one is near) */
export const VERTEX_SHORE = 3
// 4 is VERTEX_REFINE (terrain-refine.ts)
/** F2: an interior vertex of a steep bank near a road (cell-banks.ts): the DEM through the road formula, a few decimetres off along the normal */
export const VERTEX_BANK = 5

export interface TerrainPlan {
  /** x z pairs */
  xz: Float64Array
  kind: Uint8Array
  /** Row vertices: the line and the sample it hangs from, and the signed offset (left of travel positive) */
  line: Int32Array
  sample: Int32Array
  off: Float32Array
  nBorder: number
  /** Triangles counter-clockwise seen from above (+y) */
  tris: Uint32Array
}

/** Spatial hash of the lines' segments for "how far is the nearest road" */
class SegmentHash {
  private readonly b = new Map<number, number[]>()
  private readonly ax: number[] = []
  private readonly az: number[] = []
  private readonly bx: number[] = []
  private readonly bz: number[] = []
  private key(i: number, j: number) {
    return i * 1048576 + j
  }
  constructor(lines: readonly TerrainLine[]) {
    for (const l of lines) {
      for (let i = 0; i + 1 < l.x.length; i++) {
        const k = this.ax.length
        this.ax.push(l.x[i])
        this.az.push(l.z[i])
        this.bx.push(l.x[i + 1])
        this.bz.push(l.z[i + 1])
        const i0 = Math.floor(Math.min(l.x[i], l.x[i + 1]) / HASH_M)
        const i1 = Math.floor(Math.max(l.x[i], l.x[i + 1]) / HASH_M)
        const j0 = Math.floor(Math.min(l.z[i], l.z[i + 1]) / HASH_M)
        const j1 = Math.floor(Math.max(l.z[i], l.z[i + 1]) / HASH_M)
        for (let a = i0; a <= i1; a++) {
          for (let c = j0; c <= j1; c++) {
            const kk = this.key(a, c)
            let list = this.b.get(kk)
            if (!list) this.b.set(kk, (list = []))
            list.push(k)
          }
        }
      }
    }
  }
  /** Distance to the nearest centre line, exact within HASH_M (Infinity beyond) */
  nearest(x: number, z: number): number {
    const ci = Math.floor(x / HASH_M)
    const cj = Math.floor(z / HASH_M)
    let best = Infinity
    for (let a = ci - 1; a <= ci + 1; a++) {
      for (let c = cj - 1; c <= cj + 1; c++) {
        const list = this.b.get(this.key(a, c))
        if (!list) continue
        for (const k of list) {
          const dx = this.bx[k] - this.ax[k]
          const dz = this.bz[k] - this.az[k]
          const len2 = dx * dx + dz * dz
          const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - this.ax[k]) * dx + (z - this.az[k]) * dz) / len2)) : 0
          const d = Math.hypot(x - (this.ax[k] + dx * u), z - (this.az[k] + dz * u))
          if (d < best) best = d
        }
      }
    }
    return best
  }
}

/** Vertices sorted into a hash for the minimum-spacing test */
class PointHash {
  private readonly b = new Map<number, number[]>()
  private readonly xz: number[]
  constructor(xz: number[]) {
    this.xz = xz
  }
  private key(i: number, j: number) {
    return i * 1048576 + j
  }
  add(idx: number): void {
    const k = this.key(Math.floor(this.xz[2 * idx] / MIN_SPACING_M), Math.floor(this.xz[2 * idx + 1] / MIN_SPACING_M))
    let list = this.b.get(k)
    if (!list) this.b.set(k, (list = []))
    list.push(idx)
  }
  near(x: number, z: number): boolean {
    const ci = Math.floor(x / MIN_SPACING_M)
    const cj = Math.floor(z / MIN_SPACING_M)
    for (let a = ci - 1; a <= ci + 1; a++) {
      for (let c = cj - 1; c <= cj + 1; c++) {
        const list = this.b.get(this.key(a, c))
        if (!list) continue
        for (const i of list) if (Math.hypot(this.xz[2 * i] - x, this.xz[2 * i + 1] - z) < MIN_SPACING_M) return true
      }
    }
    return false
  }
}

/** Distance from a point to the nearest side of the bounds (negative outside) */
function borderDistance(b: TerrainPlanInput['bounds'], x: number, z: number): number {
  return Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z)
}

/** The vertex set of a cell and its Delaunay triangulation */
export function planTerrain(input: TerrainPlanInput): TerrainPlan {
  const { bounds: b, border, grid, lines } = input
  const xz: number[] = []
  const kind: number[] = []
  const line: number[] = []
  const sample: number[] = []
  const off: number[] = []
  const hash = new PointHash(xz)
  const push = (x: number, z: number, k: number, li: number, si: number, o: number) => {
    xz.push(x, z)
    kind.push(k)
    line.push(li)
    sample.push(si)
    off.push(o)
    hash.add(kind.length - 1)
  }
  const nBorder = border.length / 2
  for (let i = 0; i < nBorder; i++) push(border[2 * i], border[2 * i + 1], VERTEX_BORDER, -1, -1, 0)
  const segs = new SegmentHash(lines)

  // Rows across the roads, the bigger roads first (they win a spacing clash)
  const order = lines.map((_, i) => i).sort((p, q) => CLASS_RANK[lines[p].cls] - CLASS_RANK[lines[q].cls])
  for (const li of order) {
    const l = lines[li]
    const n = l.sx.length
    if (n < 2) continue
    const stride = ROW_STRIDE_M[l.cls] * (l.far ? FAR_STRIDE : 1)
    let lastX = NaN
    let lastZ = NaN
    let lastHead = NaN
    let lastI = -1
    for (let i = 0; i < n; i++) {
      const sx = l.sx[i]
      const sz = l.sz[i]
      // Rows only where a row point could land inside the cell (offsets reach 40 m)
      if (sx < b.minX - 42 || sx > b.maxX + 42 || sz < b.minZ - 42 || sz > b.maxZ + 42) continue
      const p = Math.max(0, i - 1)
      const q = Math.min(n - 1, i + 1)
      let tx = l.sx[q] - l.sx[p]
      let tz = l.sz[q] - l.sz[p]
      const tl = Math.hypot(tx, tz)
      if (tl < 1e-6) continue
      const head = Math.atan2(tz, tx)
      let turn = Math.abs(head - lastHead)
      if (turn > Math.PI) turn = 2 * Math.PI - turn
      if (i > 0 && i < n - 1 && Math.hypot(sx - lastX, sz - lastZ) < stride * 0.7 && !(turn > ROW_TURN_RAD)) continue
      if (i > 0 && i < n - 1 && l.y && lastI >= 0 && straightRun(l, lastI, i + 1, stride * ROW_SPAN)) continue
      lastI = i
      lastX = sx
      lastZ = sz
      lastHead = head
      tx /= tl
      tz /= tl
      const nx = -tz
      const nz = tx
      const own = l.far ? ROW_OFFSETS[l.cls].slice(0, 1) : ROW_OFFSETS[l.cls]
      const offsets = l.bench[i] ? [...own, ...BENCH_ROWS] : own
      for (const o of offsets) {
        for (const sg of [1, -1]) {
          const px = sx + nx * o * sg
          const pz = sz + nz * o * sg
          const bd = borderDistance(b, px, pz)
          if (bd < BORDER_KEEP_M) continue
          if (input.rowsNearBorderOnly && bd > R1_BAND_M) continue
          // Its own row must be (about) the nearest road: otherwise it is the inside of a bend or another road
          if (segs.nearest(px, pz) < o - (0.25 + o * 0.04)) continue
          if (hash.near(px, pz)) continue
          push(px, pz, VERTEX_ROW, li, i, o * sg)
        }
      }
    }
  }

  // Water: vertices along shores and river banks (after the roads, which win a spacing clash)
  const water = input.water
  let waterSegs: SegmentHash | null = null
  if (water && water.extra.length) {
    for (let i = 0; i + 1 < water.extra.length; i += 2) {
      const px = water.extra[i]
      const pz = water.extra[i + 1]
      const bd = borderDistance(b, px, pz)
      if (bd < BORDER_KEEP_M) continue
      if (input.rowsNearBorderOnly && bd > R1_BAND_M) continue
      if (hash.near(px, pz)) continue
      push(px, pz, VERTEX_SHORE, -1, -1, 0)
    }
  }
  if (water && water.avoid.length) {
    const pseudo: TerrainLine[] = []
    for (let i = 0; i + 3 < water.avoid.length; i += 4) {
      pseudo.push({ cls: 'path', x: [water.avoid[i], water.avoid[i + 2]], z: [water.avoid[i + 1], water.avoid[i + 3]], sx: [], sz: [], bench: [] })
    }
    waterSegs = new SegmentHash(pseudo)
  }

  // The lattice, snapped to the world
  const clearBorder = Math.max(10, grid * 0.3)
  const ml = input.morphLattice
  // GP3c: a thinned square lays the R1 lattice (both rings) when R1's thinned spacing is close to this ring's own
  const aligned = (lv: number): boolean => !!ml && lv > 0 && ml.grid * dietStep(ml.grid, lv) <= MORPH_LATTICE_MAX_RATIO * grid * dietStep(grid, lv)
  const jit = [0, 0]
  // `only`: 0 = every point, 1 = the points of unaligned squares, 2 = those of aligned squares
  const lay = (g: number, only: number) => {
    const gx0 = Math.ceil(b.minX / g)
    const gx1 = Math.floor(b.maxX / g)
    const gz0 = Math.ceil(b.minZ / g)
    const gz1 = Math.floor(b.maxZ / g)
    for (let gi = gx0; gi <= gx1; gi++) {
      for (let gj = gz0; gj <= gz1; gj++) {
        let x = gi * g
        let z = gj * g
        const bd = borderDistance(b, x, z)
        if (bd < clearBorder) continue
        if (!keepLattice(input.diet, gi, gj, g, bd)) continue
        if (ml) {
          const lv = latticeLevel(input.diet, x, z, bd)
          const al = aligned(lv)
          if ((only === 1 && al) || (only === 2 && !al)) continue
          if (al) {
            const a = MORPH_LATTICE_JITTER * g * dietStep(g, lv)
            latticeJitter(gi, gj, jit)
            x += a * jit[0]
            z += a * jit[1]
          }
        }
        if ((!input.rowsNearBorderOnly || bd <= R1_BAND_M + GRID_CLEAR_M) && segs.nearest(x, z) < GRID_CLEAR_M) continue
        if (waterSegs && waterSegs.nearest(x, z) < (water as NonNullable<typeof water>).clearM) continue
        if (hash.near(x, z)) continue
        push(x, z, VERTEX_LATTICE, -1, -1, 0)
      }
    }
  }
  if (ml && ml.grid !== grid) {
    lay(grid, 1)
    lay(ml.grid, 2)
  } else lay(grid, 0)

  // F2: bank vertices (after everything else, which wins every clash): a pitch clear of the border, the rows and the shores, clear of the flat band
  const bank = input.bank
  if (bank && bank.xz.length && bank.pitch > 0) {
    const pitch = bank.pitch
    // Row, border and shore vertices (anything a bank vertex must keep a pitch from) in a hash of pitch-sized cells
    const keep = new Map<number, number[]>()
    const kkey = (i: number, j: number) => i * 1048576 + j
    for (let v = 0; v < kind.length; v++) {
      if (kind[v] === VERTEX_LATTICE) continue
      const kk = kkey(Math.floor(xz[2 * v] / pitch), Math.floor(xz[2 * v + 1] / pitch))
      const list = keep.get(kk)
      if (list) list.push(v)
      else keep.set(kk, [v])
    }
    const crowded = (x: number, z: number): boolean => {
      const ci = Math.floor(x / pitch)
      const cj = Math.floor(z / pitch)
      for (let a = ci - 1; a <= ci + 1; a++) {
        for (let c = cj - 1; c <= cj + 1; c++) {
          const list = keep.get(kkey(a, c))
          if (!list) continue
          for (const v of list) if (Math.hypot(xz[2 * v] - x, xz[2 * v + 1] - z) < pitch) return true
        }
      }
      return false
    }
    const clearM = water ? water.clearM : 0
    for (let i = 0; i + 1 < bank.xz.length; i += 2) {
      const px = bank.xz[i]
      const pz = bank.xz[i + 1]
      if (borderDistance(b, px, pz) < pitch) continue
      if (segs.nearest(px, pz) < BANK_MIN_ROAD_M) continue
      if (waterSegs && waterSegs.nearest(px, pz) < clearM) continue
      if (crowded(px, pz)) continue
      if (hash.near(px, pz)) continue
      push(px, pz, VERTEX_BANK, -1, -1, 0)
    }
  }

  const del = new Delaunator(Float64Array.from(xz))
  const tri = del.triangles
  const tris = new Uint32Array(tri.length)
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t]
    const bb = tri[t + 1]
    const c = tri[t + 2]
    const cross = (xz[2 * bb] - xz[2 * a]) * (xz[2 * c + 1] - xz[2 * a + 1]) - (xz[2 * bb + 1] - xz[2 * a + 1]) * (xz[2 * c] - xz[2 * a])
    // Normal y = -cross; keep it positive
    tris[t] = a
    tris[t + 1] = cross > 0 ? c : bb
    tris[t + 2] = cross > 0 ? bb : c
  }
  return { xz: Float64Array.from(xz), kind: Uint8Array.from(kind), line: Int32Array.from(line), sample: Int32Array.from(sample), off: Float32Array.from(off), nBorder, tris }
}

export interface RoadHit {
  y: number
  kind: ProfileKind
  cls: ProfileClass
  /** Metres from the centre line */
  d: number
  /** The way is a dived tunnel (Profile.dive) */
  dive?: boolean
}

/** What terrainHeights reads of the world */
export interface HeightSource {
  dem(x: number, z: number): number
  /** The nearest road within ~48 m with its profile height at that point, or null */
  nearest(x: number, z: number): RoadHit | null
  /** The profile height and kind of line `li` at sample `si` */
  road(li: number, si: number): { y: number; kind: ProfileKind; dive?: boolean } | null
  /** The class of line `li` */
  cls(li: number): ProfileClass
}

/** Ground height at any point: the DEM, pulled to the nearest road when one is near */
export function heightWithRoads(src: HeightSource, x: number, z: number): number {
  const dem = src.dem(x, z)
  const r = src.nearest(x, z)
  return r ? groundHeight(dem, r.y, r.kind, r.cls, r.d, r.dive) : dem
}

export interface TerrainShape {
  /** x, y, z */
  position: Float32Array
  normal: Float32Array
}

const SLICE_MS = 5
/** Border normals look this far each way (the same for both cells sharing the vertex) */
export const BORDER_GRAD_M = 10

/**
 * Heights and normals of a planned terrain, yielding about every SLICE_MS. Border vertices use the full
 * formula (nearest road); lattice vertices are DEM; row vertices use their own road. Interior normals
 * come from the triangles; a border vertex's normal is the height gradient at +-BORDER_GRAD_M of the
 * same function, so two cells sharing the vertex light it identically
 */
export function* terrainHeights(plan: TerrainPlan, src: HeightSource, conform?: (position: Float32Array) => Generator<unknown, Float32Array | void>): Generator<void, TerrainShape> {
  let position = yield* terrainPositions(plan, src)
  if (conform) {
    const g = conform(position)
    for (;;) {
      const r = g.next()
      if (r.done) {
        if (r.value instanceof Float32Array) position = r.value
        break
      }
      yield
    }
  }
  const normal = yield* terrainNormals(position, plan.tris)
  yield* borderNormals(plan, src, normal)
  return { position, normal }
}

export function* terrainPositions(plan: TerrainPlan, src: HeightSource): Generator<void, Float32Array> {
  const n = plan.kind.length
  const position = new Float32Array(n * 3)
  let mark = performance.now()
  const tick = (i: number) => {
    if (i % 32 === 0 && performance.now() - mark > SLICE_MS) return true
    return false
  }
  for (let i = 0; i < n; i++) {
    if (tick(i)) {
      yield
      mark = performance.now()
    }
    const x = plan.xz[2 * i]
    const z = plan.xz[2 * i + 1]
    let h: number
    if (plan.kind[i] === VERTEX_BORDER || plan.kind[i] === VERTEX_SHORE) h = heightWithRoads(src, x, z)
    else if (plan.kind[i] === VERTEX_ROW) {
      const li = plan.line[i]
      const r = src.road(li, plan.sample[i])
      const dem = src.dem(x, z)
      h = r ? groundHeight(dem, r.y, r.kind, src.cls(li), Math.abs(plan.off[i]), r.dive) : dem
    } else if (plan.kind[i] === VERTEX_BANK) {
      // F2: the DEM through the road formula, then a few decimetres along the normal (none within the flat band and the shoulders)
      const r = src.nearest(x, z)
      const dem = src.dem(x, z)
      h = r ? groundHeight(dem, r.y, r.kind, r.cls, r.d, r.dive) : dem
      h += bankOffsetM(x, z, demTan(src.dem, x, z), r ? r.d : Infinity)
    } else h = src.dem(x, z)
    position[3 * i] = x
    position[3 * i + 1] = h
    position[3 * i + 2] = z
  }
  return position
}

export function* terrainNormals(position: Float32Array, t: Uint32Array): Generator<void, Float32Array> {
  const normal = new Float32Array(position.length)
  const n = position.length / 3
  const tick = (i: number) => i > 0 && i % 4096 === 0
  // Face normals summed at the vertices
  for (let k = 0; k < t.length; k += 3) {
    if (tick(k / 3)) {
      yield
    }
    const a = t[k]
    const b = t[k + 1]
    const c = t[k + 2]
    const ux = position[3 * b] - position[3 * a]
    const uy = position[3 * b + 1] - position[3 * a + 1]
    const uz = position[3 * b + 2] - position[3 * a + 2]
    const vx = position[3 * c] - position[3 * a]
    const vy = position[3 * c + 1] - position[3 * a + 1]
    const vz = position[3 * c + 2] - position[3 * a + 2]
    // Area weighted: the unnormalised cross product
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (let j = k; j < k + 3; j++) {
      const v = t[j]
      normal[3 * v] += nx
      normal[3 * v + 1] += ny
      normal[3 * v + 2] += nz
    }
  }
  for (let i = 0; i < n; i++) {
    if (tick(i)) {
      yield
    }
    const len = Math.hypot(normal[3 * i], normal[3 * i + 1], normal[3 * i + 2])
    if (len > 0) {
      normal[3 * i] /= len
      normal[3 * i + 1] /= len
      normal[3 * i + 2] /= len
    } else normal[3 * i + 1] = 1
  }
  return normal
}

export function* borderNormals(plan: TerrainPlan, src: HeightSource, normal: Float32Array): Generator<void, void> {
  for (let i = 0; i < plan.nBorder; i++) {
    if (i && i % 128 === 0) yield
    if (plan.kind[i] === VERTEX_BORDER) {
      const x = plan.xz[2 * i]
      const z = plan.xz[2 * i + 1]
      const e = BORDER_GRAD_M
      const gx = (heightWithRoads(src, x + e, z) - heightWithRoads(src, x - e, z)) / (2 * e)
      const gz = (heightWithRoads(src, x, z + e) - heightWithRoads(src, x, z - e)) / (2 * e)
      const l = Math.hypot(gx, 1, gz)
      normal[3 * i] = -gx / l
      normal[3 * i + 1] = 1 / l
      normal[3 * i + 2] = -gz / l
    }
  }
}

export interface TerrainSlopes {
  /** Steepest triangle: rise over run of its plane (|gradient|) */
  max: number
  /** Triangles steeper than `limit` */
  steep: number
  /** Largest height range inside one triangle, metres */
  maxDy: number
  /** Index of the steepest triangle (3 * index into plan.tris) */
  worst: number
}

/** Slope statistics of a shaped terrain, for the budget tool and the ground-slope tests */
export function terrainSlopes(plan: TerrainPlan, shape: TerrainShape, limit = 1.5): TerrainSlopes {
  const t = plan.tris
  const p = shape.position
  let max = 0
  let steep = 0
  let maxDy = 0
  let worst = -1
  for (let k = 0; k < t.length; k += 3) {
    const a = t[k]
    const b = t[k + 1]
    const c = t[k + 2]
    const ux = p[3 * b] - p[3 * a]
    const uy = p[3 * b + 1] - p[3 * a + 1]
    const uz = p[3 * b + 2] - p[3 * a + 2]
    const vx = p[3 * c] - p[3 * a]
    const vy = p[3 * c + 1] - p[3 * a + 1]
    const vz = p[3 * c + 2] - p[3 * a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const slope = Math.hypot(nx, nz) / Math.max(1e-9, Math.abs(ny))
    if (slope > limit) steep++
    if (slope > max) {
      max = slope
      worst = k
    }
    const dy = Math.max(Math.abs(uy), Math.abs(vy), Math.abs(uy - vy))
    if (dy > maxDy) maxDy = dy
  }
  return { max, steep, maxDy, worst }
}

/** The border points of a cell in one list, each once (north, then east without its first point, south reversed, west reversed) */
export function ringOfBorder(north: ReadonlyArray<[number, number]>, east: ReadonlyArray<[number, number]>, south: ReadonlyArray<[number, number]>, west: ReadonlyArray<[number, number]>): Float64Array {
  // north: west to east; east: north to south; south: west to east; west: north to south
  const pts: Array<[number, number]> = []
  pts.push(...north)
  pts.push(...east.slice(1))
  pts.push(...[...south].reverse().slice(1))
  pts.push(...[...west].reverse().slice(1, -1))
  const out = new Float64Array(pts.length * 2)
  pts.forEach((p, i) => {
    out[2 * i] = p[0]
    out[2 * i + 1] = p[1]
  })
  return out
}

/** The border vertices of a cell (every ring uses BORDER_STEP_M), x z pairs, each once */
export function cellBorder(cell: CellId, proj: LocalProjection, step = BORDER_STEP_M): Float64Array {
  return ringOfBorder(cellEdgePoints(cell, 'north', step, proj), cellEdgePoints(cell, 'east', step, proj), cellEdgePoints(cell, 'south', step, proj), cellEdgePoints(cell, 'west', step, proj))
}

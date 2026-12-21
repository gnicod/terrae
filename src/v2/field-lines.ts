// World v2 F4 landscape lines, pure: which edges of the landuse polygons (fields, meadows) get a hedgerow, a dry-stone wall, a post
// fence or a low stone line, by biome, within 300 m of a road. The planner walks each ring in arc length from a canonical start, cuts
// it into 20-80 m runs with 3-6 m gaps, decides per run (hash of the ring's start and the run number: stable across loads and cells)
// whether it carries a line and which, and returns the pieces that pass the cell's filters (clip, ownership, road distance, built-up,
// water, houses, the lines already there). The builders are components/world-v2/cell-lines.ts.
import { runSync, type Steps } from '../shared/steps'
import type { BiomeId } from '../shared/biome-palette'

type Pt = [number, number]

export type LineKind = 'hedge' | 'wall' | 'fence' | 'stoneline'

export interface KindRow {
  kind: LineKind
  /** Weight among the biome's kinds */
  w: number
  /** Height range, metres */
  h0: number
  h1: number
}

export interface BiomeLines {
  /** Share of the runs that carry a line, the rest stay bare so the land breathes (40-70 %) */
  share: number
  kinds: readonly KindRow[]
}

const hedge = (w: number, h0 = 1.2, h1 = 2): KindRow => ({ kind: 'hedge', w, h0, h1 })
const wall = (w: number, h0: number, h1: number): KindRow => ({ kind: 'wall', w, h0, h1 })

/** Section 2 / F4 of world-v2-fullness.md: the line of each biome's field edges */
export const LINE_TABLE: Record<BiomeId, BiomeLines> = {
  'jura-pastures': { share: 0.65, kinds: [{ kind: 'fence', w: 0.65, h0: 0.9, h1: 1.1 }, wall(0.35, 0.6, 1.1)] },
  'rioja-vines': { share: 0.52, kinds: [wall(0.6, 0.6, 1.1), hedge(0.4, 1, 1.6)] },
  'apulian-olive': { share: 0.67, kinds: [wall(1, 0.6, 1.1)] },
  'dinaric-karst': { share: 0.6, kinds: [wall(1, 0.6, 1.1)] },
  'carpathian-forest': { share: 0.58, kinds: [{ kind: 'fence', w: 0.75, h0: 0.9, h1: 1.1 }, hedge(0.25, 1, 1.6)] },
  'nordic-fjord': { share: 0.55, kinds: [{ kind: 'fence', w: 0.8, h0: 0.9, h1: 1.1 }, wall(0.2, 0.6, 1.1)] },
  'red-centre': { share: 0.4, kinds: [{ kind: 'fence', w: 1, h0: 0.9, h1: 1.1 }] },
  'cape-fynbos': { share: 0.46, kinds: [{ kind: 'fence', w: 0.5, h0: 0.9, h1: 1.1 }, wall(0.5, 0.6, 1.1)] },
  'andean-puna': { share: 0.55, kinds: [wall(1, 0.6, 1.1)] },
  'pacific-rainforest': { share: 0.48, kinds: [{ kind: 'fence', w: 0.7, h0: 0.9, h1: 1.1 }, hedge(0.3, 1, 1.6)] },
  'honshu-cedar': { share: 0.57, kinds: [hedge(0.55, 1, 1.6), wall(0.45, 0.6, 1.1)] },
  'sunda-terraces': { share: 0.61, kinds: [hedge(0.7, 1, 1.6), wall(0.3, 0.6, 1.1)] },
  'northern-farm': { share: 0.4, kinds: [hedge(1, 1.2, 1.7)] },
  temperate: { share: 0.5, kinds: [hedge(1)] },
  'atlantic-green': { share: 0.7, kinds: [hedge(0.8, 1.4, 2), wall(0.2, 0.8, 1)] },
  'alpine-valley': { share: 0.55, kinds: [{ kind: 'fence', w: 0.8, h0: 1.1, h1: 1.1 }, wall(0.2, 0.5, 0.9)] },
  'alpine-high': { share: 0.4, kinds: [{ kind: 'stoneline', w: 1, h0: 0.2, h1: 0.5 }] },
  garrigue: { share: 0.6, kinds: [wall(1, 0.6, 1.2)] },
  meseta: { share: 0.55, kinds: [wall(1, 0.6, 1)] },
  'med-coast': { share: 0.45, kinds: [wall(0.75, 0.6, 1), hedge(0.25, 1, 1.4)] },
  'canary-volcanic': { share: 0.5, kinds: [wall(1, 0.5, 0.9)] },
  // Lavender: low limestone walls and open field edges; the Auvergne: black basalt walls and post fences; the chalk cliff top: a picket
  // fence and hedges; the Dolomites: larch fences; Tuscany: a few dry walls and cypress hedges; the dales: dry-stone walls everywhere;
  // the English lowland: hedgerows
  lavender: { share: 0.4, kinds: [wall(1, 0.5, 0.9)] },
  'volcanic-uplands': { share: 0.65, kinds: [wall(0.65, 0.8, 1.2), { kind: 'fence', w: 0.35, h0: 1.1, h1: 1.1 }] },
  'chalk-coast': { share: 0.5, kinds: [{ kind: 'fence', w: 0.5, h0: 1, h1: 1 }, hedge(0.5, 1.2, 1.8)] },
  dolomites: { share: 0.5, kinds: [{ kind: 'fence', w: 0.85, h0: 1.1, h1: 1.1 }, wall(0.15, 0.5, 0.8)] },
  'tuscan-hills': { share: 0.45, kinds: [wall(0.6, 0.6, 1), hedge(0.4, 1.2, 1.8)] },
  'uk-upland': { share: 0.7, kinds: [wall(1, 1.1, 1.4)] },
  'english-lowland': { share: 0.65, kinds: [hedge(0.85, 1.4, 2), wall(0.15, 0.9, 1.2)] },
}

/** Lines are laid within this of a road; past FAR_M the S size (half the steps, no top face) */
export const LINE_REACH_M = 300
export const LINE_FAR_M = 150
/** S2 diet: the only kinds still drawn past LINE_FAR_M */
export const FAR_KINDS: ReadonlySet<LineKind> = new Set<LineKind>(['hedge', 'wall'])
/** Phones with the lean tier reach less */
export const LINE_REACH_LEAN_M = 200
/** Runs and gaps (metres) */
export const RUN_MIN_M = 20
export const RUN_MAX_M = 80
export const GAP_MIN_M = 3
export const GAP_MAX_M = 6
/** Shortest piece that is laid */
export const PIECE_MIN_M = 6
/** Another line (OSM hedge, wall, fence, an earlier polygon's edge) within this of a sample keeps ours out */
export const LINE_NEAR_M = 3
/** Sampling step along a ring */
export const SAMPLE_M = 3

/** Triangles per metre of each kind (N size, S size): the planner's price, the builders land on it */
export function trisPerM(kind: LineKind, far: boolean): number {
  switch (kind) {
    case 'hedge':
      return far ? 1.4 : 4
    case 'wall':
    case 'stoneline':
      return far ? 1.1 : 3.2
    case 'fence':
      return far ? 1 : 2.4
  }
}

/** Tri caps per cell by the detail tier's terrain density: none on Low, 4k on Medium, 8k on High and up */
export function linesCapFor(density: number): number {
  return density < 1.3 ? 0 : density < 1.8 ? 4000 : 8000
}

/** Lavender rows ride the same cap on High and above */
export const LAVENDER_FROM_DENSITY = 1.8
export const LAVENDER_REACH_M = 120
export const LAVENDER_CAP_TRIS = 3000

export function h32(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12
  h = Math.imul(h, 0x297a2d39)
  h ^= h >>> 15
  return h >>> 0
}
export const u01 = (a: number, b: number): number => h32(a, b) / 4294967296

/** The kind a biome lays at a roll in 0..1 (the weights of its table) */
export function kindOf(biome: BiomeId, roll: number): KindRow {
  const row = LINE_TABLE[biome]
  const sum = row.kinds.reduce((s, k) => s + k.w, 0)
  let acc = 0
  for (const k of row.kinds) {
    acc += k.w / sum
    if (roll < acc) return k
  }
  return row.kinds[row.kinds.length - 1]
}

/** A set of line points, queried by distance: the lines that are already there (OSM hedges, walls, fences) and the ones laid */
export class LineIndex {
  private readonly cells = new Map<number, number[]>()
  private readonly size = 4
  private key(ix: number, iz: number): number {
    return (ix + 20000) * 40000 + (iz + 20000)
  }
  addPoint(x: number, z: number): void {
    const k = this.key(Math.floor(x / this.size), Math.floor(z / this.size))
    const l = this.cells.get(k)
    if (l) l.push(x, z)
    else this.cells.set(k, [x, z])
  }
  /** Points along a polyline at most `step` apart */
  addLine(line: ReadonlyArray<readonly [number, number]>, step = 1.5): void {
    runSync(this.addLineSteps(line, step))
  }
  *addLineSteps(line: ReadonlyArray<readonly [number, number]>, step = 1.5): Steps<void> {
    let count = 0
    for (let i = 0; i < line.length; i++) {
      if (++count % 512 === 0) yield
      this.addPoint(line[i][0], line[i][1])
      if (i === 0) continue
      const [ax, az] = line[i - 1]
      const [bx, bz] = line[i]
      const len = Math.hypot(bx - ax, bz - az)
      const n = Math.floor(len / step)
      for (let q = 1; q < n; q++) {
        if (++count % 512 === 0) yield
        this.addPoint(ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n)
      }
    }
  }
  near(x: number, z: number, r: number): boolean {
    const ix = Math.floor(x / this.size)
    const iz = Math.floor(z / this.size)
    const r2 = r * r
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const l = this.cells.get(this.key(ix + dx, iz + dz))
        if (!l) continue
        for (let i = 0; i < l.length; i += 2) {
          const ex = l[i] - x
          const ez = l[i + 1] - z
          if (ex * ex + ez * ez < r2) return true
        }
      }
    }
    return false
  }
}

export interface LinePolygon {
  ring: ReadonlyArray<readonly [number, number]>
  holes: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
  /** The tile's own square: a ring is walked only inside it (a field cut by two tiles' buffers is laid once, and the buffer's cut edge is no edge) */
  clip: { minX: number; minZ: number; maxX: number; maxZ: number }
}

export interface LineRun {
  kind: LineKind
  /** Height of the line for this run (the builder varies it a little per step) */
  h: number
  /** S size past LINE_FAR_M */
  far: boolean
  pts: Pt[]
  len: number
  /** Nearest road distance along the piece */
  d: number
  /** Stable seed of the run */
  key: number
  biome: BiomeId
  /** Estimated triangles */
  tris: number
}

export interface PlanInput {
  polys: ReadonlyArray<LinePolygon>
  /** The cell's own square */
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  /** Distance to the nearest road, metres */
  roadDist: (x: number, z: number) => number
  /** The painted biome at a point (called once per run, at its middle) */
  biomeAt: (x: number, z: number) => BiomeId
  /** The cell's other rules for a sample: not built up, not water, not a house, not the rider's J13b stretch */
  ok: (x: number, z: number) => boolean
  /** Lines already there and the ones laid; the planner adds each piece it keeps */
  index: LineIndex
  reachM?: number
  /** Nearer than this to a road is no line's (the road's corridor and verge are the builders' to clear) */
  minRoadM?: number
  /** S2: past LINE_FAR_M only these kinds are kept (unset: every kind, today's rule) */
  farKinds?: ReadonlySet<LineKind>
}

function signedArea(r: ReadonlyArray<Pt>): number {
  let a = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1])
  return a / 2
}

/** The ring open (no repeated closing vertex), counter-clockwise, rotated to start at its lowest-x then lowest-z vertex */
export function canonicalRing(ring: ReadonlyArray<readonly [number, number]>): Pt[] {
  let r: Pt[] = ring.map((p) => [p[0], p[1]] as Pt)
  if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1)
  if (r.length < 3) return r
  if (signedArea(r) < 0) r.reverse()
  let best = 0
  for (let i = 1; i < r.length; i++) {
    const a = Math.round(r[i][0] * 4)
    const b = Math.round(r[best][0] * 4)
    if (a < b || (a === b && Math.round(r[i][1] * 4) < Math.round(r[best][1] * 4))) best = i
  }
  return best ? [...r.slice(best), ...r.slice(0, best)] : r
}

/** A ring's identity: its canonical start, to a quarter metre */
export const ringKey = (r: ReadonlyArray<Pt>): number => h32(Math.round(r[0][0] * 4), Math.round(r[0][1] * 4))

interface Slot {
  start: number
  end: number
  /** -1 until decided */
  line: number
  kind?: KindRow
  h: number
  biome: BiomeId
}

/** The run layout of one ring: slot i is [start, end) in arc length; bare slots and gaps carry no line */
function slotAt(slots: Slot[], key: number, i: number): Slot {
  while (slots.length <= i) {
    const n = slots.length
    const prevEnd = n ? slots[n - 1].end : 0
    // First run starts 0-30 m in, so no ring has a run at its very start
    const start = n ? prevEnd + GAP_MIN_M + (GAP_MAX_M - GAP_MIN_M) * u01(key, 2 * n + 2) : 30 * u01(key, 0)
    const end = start + RUN_MIN_M + (RUN_MAX_M - RUN_MIN_M) * u01(key, 2 * n + 1)
    slots.push({ start, end, line: -1, h: 0, biome: 'temperate' })
  }
  return slots[i]
}

/** The lines of a cell's polygons, nearest-to-the-road order is the caller's: runs come out in polygon order */
export function planLines(inp: PlanInput): LineRun[] {
  return runSync(planLineSteps(inp))
}

// Keep the same ring traversal and spatial index across slices. A single
// field can span a whole tile, so a pause only between fields is too late.
export function* planLineSteps(inp: PlanInput): Steps<LineRun[]> {
  const out: LineRun[] = []
  const b = inp.bounds
  const g = { minX: b.minX - 2, maxX: b.maxX + 2, minZ: b.minZ - 2, maxZ: b.maxZ + 2 }
  const reach = inp.reachM ?? LINE_REACH_M
  const minRoad = inp.minRoadM ?? 0
  let work = 0
  for (const p of inp.polys) {
    if (++work >= 64) {
      work = 0
      yield
    }
    // The polygon (ring box) against the cell
    let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity
    for (const [x, z] of p.ring) {
      if (x < bx0) bx0 = x
      if (x > bx1) bx1 = x
      if (z < bz0) bz0 = z
      if (z > bz1) bz1 = z
    }
    if (bx1 < g.minX || bx0 > g.maxX || bz1 < g.minZ || bz0 > g.maxZ) continue
    for (const raw of [p.ring, ...p.holes]) {
      const ring = canonicalRing(raw)
      if (ring.length < 3) continue
      work = yield* walkRing(ring, p.clip, g, inp, reach, minRoad, out, work)
    }
  }
  return out
}

function* walkRing(ring: Pt[], clip: LinePolygon['clip'], g: { minX: number; maxX: number; minZ: number; maxZ: number }, inp: PlanInput, reach: number, minRoad: number, out: LineRun[], work: number): Steps<number> {
  const key = ringKey(ring)
  const n = ring.length
  // Arc length at each vertex (the ring closed)
  const cum = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + Math.hypot(ring[(i + 1) % n][0] - ring[i][0], ring[(i + 1) % n][1] - ring[i][1])
  const total = cum[n]
  if (total < PIECE_MIN_M) return work
  const posAt = (s: number): Pt => {
    let lo = 0
    let hi = n
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1
      if (cum[m] <= s) lo = m
      else hi = m
    }
    const a = ring[lo]
    const c = ring[(lo + 1) % n]
    const t = cum[lo + 1] > cum[lo] ? (s - cum[lo]) / (cum[lo + 1] - cum[lo]) : 0
    return [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t]
  }
  const slots: Slot[] = []
  let si = 0
  const decide = (i: number): Slot => {
    const s = slotAt(slots, key, i)
    if (s.line >= 0) return s
    const [mx, mz] = posAt(Math.min(total, (s.start + s.end) / 2))
    const biome = inp.biomeAt(mx, mz)
    const row = LINE_TABLE[biome]
    if (u01(key, 5000 + i) < row.share) {
      const k = kindOf(biome, u01(key, 6000 + i))
      s.line = 1
      s.kind = k
      s.h = k.h0 + (k.h1 - k.h0) * u01(key, 7000 + i)
    } else s.line = 0
    s.biome = biome
    return s
  }
  let cur: { slot: number; far: boolean; pts: Pt[]; d: number } | null = null
  const flush = () => {
    if (!cur) return
    const c = cur
    cur = null
    if (c.pts.length < 2) return
    let len = 0
    for (let i = 1; i < c.pts.length; i++) len += Math.hypot(c.pts[i][0] - c.pts[i - 1][0], c.pts[i][1] - c.pts[i - 1][1])
    if (len < PIECE_MIN_M) return
    const s = slots[c.slot]
    const kind = s.kind!
    out.push({ kind: kind.kind, h: s.h, far: c.far, pts: c.pts, len, d: c.d, key: h32(key, c.slot * 4 + (c.far ? 1 : 0)), biome: s.biome, tris: Math.round(len * trisPerM(kind.kind, c.far)) })
    inp.index.addLine(c.pts)
  }
  const inClip = (x: number, z: number) => x >= clip.minX && x < clip.maxX && z >= clip.minZ && z < clip.maxZ
  const consider = (x: number, z: number, s: number) => {
    while (slotAt(slots, key, si).end <= s) si++
    const sl = slotAt(slots, key, si)
    if (s < sl.start) return flush()
    if (!inClip(x, z) || x < g.minX || x > g.maxX || z < g.minZ || z > g.maxZ) return flush()
    const d = inp.roadDist(x, z)
    if (!(d <= reach) || d < minRoad) return flush()
    if (!decide(si).line) return flush()
    const far = d > LINE_FAR_M
    if (far && inp.farKinds && !inp.farKinds.has(slots[si].kind!.kind)) return flush()
    if (inp.index.near(x, z, LINE_NEAR_M) || !inp.ok(x, z)) return flush()
    if (cur && (cur.slot !== si || cur.far !== far)) flush()
    if (!cur) cur = { slot: si, far, pts: [], d }
    cur.pts.push([x, z])
    if (d < cur.d) cur.d = d
  }
  for (let i = 0; i < n; i++) {
    const [ax, az] = ring[i]
    const [cx, cz] = ring[(i + 1) % n]
    const len = cum[i + 1] - cum[i]
    if (len <= 0) continue
    // An edge wholly outside the cell's box is skipped (its arc length still counts)
    if ((ax < g.minX && cx < g.minX) || (ax > g.maxX && cx > g.maxX) || (az < g.minZ && cz < g.minZ) || (az > g.maxZ && cz > g.maxZ)) {
      flush()
      continue
    }
    const m = Math.max(1, Math.round(len / SAMPLE_M))
    for (let q = 0; q < m; q++) {
      if (++work >= 64) {
        work = 0
        yield
      }
      consider(ax + ((cx - ax) * q) / m, az + ((cz - az) * q) / m, cum[i] + (len * q) / m)
    }
  }
  // The ring closes on its first vertex
  consider(ring[0][0], ring[0][1], total - 1e-6)
  flush()
  return work + 1
}

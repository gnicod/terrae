// World v2 edge furniture v1 has as terrain shading or not at all (J13b), along the rider's road, pure (arrays in, arrays out):
//
//   retaining walls   where the hillside 9 m out stands BENCH_FROM_M (v1's cut/fill threshold, corridor.ts) or more off the road:
//                     on the cut side a stone wall just past the shoulder, up to WALL_MAX_M, with a cap; on the fill side a stone
//                     face from the shoulder down to the slope (seen from below, it holds the road up)
//   kerbs             in a built-up stretch: a 13 cm lip with a 22 cm top KERB_OFF_M past the asphalt (a gutter strip: every
//                     road's corridor is its half width + 0.3 m and the clearance sweep allows nothing in it), open at a side road
//   bends             the outside of a tight bend (radius under BEND_R_M) out of town gets a barrier whatever the drop
//
// Faces are non-indexed vertex-coloured triangles wound toward the viewer that sees them (the road for a cut wall and a kerb, the
// valley for a fill face); the caller merges them into the cell's road-furniture mesh.
import type { RoadClearance } from '../shared/road-clearance'
import { tangentAt, trackAt, type Track } from '../shared/route-track'

/** v1's cut/fill threshold (lib/world3d/corridor.ts BENCH_FROM_M): the bench starts at this rise or drop */
export const WALL_FROM_M = 3
/** The hillside is read this far out from the centre line (the barrier's drop test reads 9 m too) */
export const WALL_PROBE_M = 9
/** A cut wall stands this high at most (and WALL_MIN_M at least) */
export const WALL_MAX_M = 3.5
export const WALL_MIN_M = 1.2
/** A fill face reaches this far down at most */
export const FILL_MAX_M = 4.5
/** v2 road strip shoulder width (cell-road-mesh.ts SHOULDER_W): the walls stand past it */
const SHOULDER_W = 0.9
const STEP = 4
/** A bend this tight (radius, metres) gets a barrier on its outside */
export const BEND_R_M = 45
/** Kerb lip height, top width */
export const KERB_H = 0.13
export const KERB_W = 0.22
export const KERB_OFF_M = 0.4
export const KERB_URBAN_M = 6
/** Kerb top height jitter, +- metres */
export const KERB_JITTER_M = 0.015

/** Centre of the coping, its full run and rise, and the exposed panel depth. */
export interface WallBay {
  x: number; y: number; z: number
  dx: number; dy: number; dz: number
  height: number
  field: boolean
  stone: Rgb
}

export interface EdgeAcc {
  bays?: WallBay[]
  /** Sparse wall vertices: index, distance along the wall, depth below cap, surface tag. */
  masonry?: number[]
  p: number[]
  c: number[]
}

type V = [number, number, number]
type Rgb = readonly [number, number, number]

/** A quad a b c d (in order round its edge) wound so its normal points along (nx, ny, nz) */
function quad(acc: EdgeAcc, a: V, b: V, c: V, d: V, nx: number, ny: number, nz: number, col: Rgb, endM?: number | 'bank'): void {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
  const cx = uy * vz - uz * vy
  const cy = uz * vx - ux * vz
  const cz = ux * vy - uy * vx
  const order = cx * nx + cy * ny + cz * nz >= 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]
  for (const v of order) {
    if (endM === 'bank') {
      // The bank has no window grid. Reserve a frame for the stone tint.
      if (acc.bays) acc.masonry?.push(acc.p.length / 3, 0, 0, 0)
    } else if (endM !== undefined && acc.masonry) {
      // a,d start the panel and b,c end it. Carry local metres through
      // the winding flip so the courses join on both sides of a bend.
      const along = (endM - STEP) % 256 + (v === a || v === d ? 0 : STEP)
      const depth = ny ? 0 : v === a ? d[1] - a[1] : v === b ? c[1] - b[1] : 0
      acc.masonry.push(acc.p.length / 3, along, depth, ny ? -4 : -3)
    }
    acc.p.push(v[0], v[1], v[2])
  }
  for (let k = 0; k < 6; k++) acc.c.push(col[0], col[1], col[2])
}

/** The stone of a retaining wall by country: sandstone in Spain, grey limestone in France, concrete grey elsewhere */
export function wallStone(country: string | null): Rgb {
  if (country === 'ES' || country === 'AD' || country === 'PT') return [0.62, 0.55, 0.45]
  if (country === 'IT') return [0.51, 0.49, 0.47]
  if (country === 'FR' || country === 'CH') return [0.58, 0.56, 0.52]
  return [0.55, 0.54, 0.52]
}
const KERB: Rgb = [0.52, 0.475, 0.4]

/** A stable 0..1 hash of an integer */
const hash01 = (k: number): number => (((k * 2654435761) >>> 0) % 1000) / 1000

/** A shade of `col` per step (stone is not one flat colour) */
const shade = (col: Rgb, k: number): Rgb => {
  const j = 0.93 + 0.12 * hash01(k)
  return [col[0] * j, col[1] * j, col[2] * j]
}

// Two clear stations can straddle a side road. Test the entire panel,
// including the back edge of its cap, before emitting any of its faces.
interface PanelClearance {
  clearance?: RoadClearance
}

function cutsRoad(rc: RoadClearance | undefined, a: V, b: V, outerA: V, outerB: V, y0: number, y1: number): boolean {
  if (!rc) return false
  const dx = b[0] - a[0], dz = b[2] - a[2]
  const len = Math.hypot(dx, dz)
  if (len < 1e-6) return true
  const ux = dx / len, uz = dz / len
  const ax = outerA[0] - a[0], az = outerA[2] - a[2]
  const bx = outerB[0] - a[0], bz = outerB[2] - a[2]
  const u0 = Math.min(0, ax * ux + az * uz, bx * ux + bz * uz)
  const u1 = Math.max(len, ax * ux + az * uz, bx * ux + bz * uz)
  const v0 = Math.min(0, az * ux - ax * uz, bz * ux - bx * uz)
  const v1 = Math.max(0, az * ux - ax * uz, bz * ux - bx * uz)
  const u = (u0 + u1) / 2, v = (v0 + v1) / 2
  return rc.hitRect(a[0] + ux * u - uz * v, a[2] + uz * u + ux * v, ux, uz,
    (u1 - u0) / 2, (v1 - v0) / 2, y0, y1, 0, true) !== null
}

/** Detail only on a panel that already passed the wall tests. Check the
 * actual oriented footprint again for projecting stones and end caps. */
function bay(acc: EdgeAcc, rc: RoadClearance | undefined, a: V, b: V, backA: V, backB: V,
  footA: V, footB: V, stone: Rgb, field = false): void {
  if (!acc.bays) return
  const dx = (b[0] + backB[0] - a[0] - backA[0]) / 2
  const dz = (b[2] + backB[2] - a[2] - backA[2]) / 2
  const len = Math.hypot(dx, dz)
  if (len < 1) return
  // The streamed track can have irregular station spacing. Fit whole bays
  // to the measured span so a long panel never stretches a single stone.
  const n = Math.max(1, Math.round(len / STEP))
  const dy = b[1] - a[1]
  const height = Math.max(a[1] - footA[1], b[1] - footB[1])
  for (let i = 0; i < n; i++) {
    const t = (i + .5) / n
    const x = (a[0] + backA[0]) / 2 + dx * t
    const z = (a[2] + backA[2]) / 2 + dz * t
    const y = a[1] + dy * t, rise = Math.abs(dy) * .52 / n
    if (rc?.hitRect(x, z, dx / len, dz / len, len * .52 / n, .48,
      y - rise - height * 1.5, y + rise + .15, 0, true)) continue
    acc.bays.push({ x, y, z, dx: dx / n, dy: dy / n, dz: dz / n, height, field, stone })
  }
}

export interface WallInput extends PanelClearance {
  track: Track
  s0: number
  s1: number
  /** Carriageway half width */
  half: number
  groundY: (x: number, z: number) => number
  /** No furniture here (the cell does not own the sample, a bridge...) */
  skip: (s: number) => boolean
  /** The stretch [y0, y1] at (x, z) stands in a carriageway's way (another leg of a hairpin, a side road) */
  blocked: (x: number, y0: number, y1: number, z: number) => boolean
  stone: Rgb
}

export interface WallResult {
  tris: number
  cutM: number
  fillM: number
}

/** Retaining walls on both sides of the stretch [s0, s1) */
export function retainingWalls(acc: EdgeAcc, w: WallInput): WallResult {
  const res: WallResult = { tris: 0, cutM: 0, fillM: 0 }
  const before = acc.p.length
  for (const side of [1, -1] as const) {
    let prev: { foot: V; top: V; back: V; kind: 'cut' | 'fill' } | null = null
    for (let s = Math.ceil(w.s0 / STEP) * STEP; s < w.s1; s += STEP) {
      const c = trackAt(w.track, s)
      const [tx, tz] = tangentAt(w.track, s)
      // Out from the road on this side (side 1: the left of travel)
      const ox = -tz * side
      const oz = tx * side
      const rise = w.groundY(c.x + ox * WALL_PROBE_M, c.z + oz * WALL_PROBE_M) - c.y
      const kind = rise >= WALL_FROM_M ? 'cut' : -rise >= WALL_FROM_M ? 'fill' : null
      if (!kind || w.skip(s)) {
        prev = null
        continue
      }
      const off = w.half + SHOULDER_W + (kind === 'cut' ? 0.15 : 0.05)
      const x = c.x + ox * off
      const z = c.z + oz * off
      let foot: V
      let top: V
      if (kind === 'cut') {
        const h = Math.min(WALL_MAX_M, Math.max(WALL_MIN_M, rise * 0.5, w.groundY(x, z) - c.y + 0.6))
        foot = [x, c.y - 0.3, z]
        top = [x, c.y + Math.min(WALL_MAX_M + 1, h), z]
      } else {
        const g = w.groundY(c.x + ox * (off + 2), c.z + oz * (off + 2))
        foot = [x, Math.max(c.y - FILL_MAX_M, g - 0.4), z]
        top = [x, c.y + 0.02, z]
      }
      const back: V = [top[0] + ox * 0.45, top[1], top[2] + oz * 0.45]
      if (w.blocked(x, foot[1], top[1], z) || (kind === 'cut' && w.blocked(back[0], top[1] - 0.1, top[1], back[2]))) {
        prev = null
        continue
      }
      if (prev && prev.kind === kind && !cutsRoad(w.clearance, prev.top, top,
        kind === 'cut' ? prev.back : prev.top, kind === 'cut' ? back : top,
        Math.min(prev.foot[1], foot[1]), Math.max(prev.top[1], top[1]))) {
        const col = shade(w.stone, Math.round(s / STEP))
        if (kind === 'cut') {
          // The face looks back at the road, the cap up
          // Keep the entire front coplanar inside the cleared panel.
          // A damp lower course and a thin mortar joint sit under the coping.
          const course = (a: number[], b: number[], k: number): [number, number, number] =>
            [a[0], a[1] + (b[1] - a[1]) * k, a[2]]
          const left = course(prev.foot, prev.top, .31), right = course(foot, top, .31)
          const seamL = course(prev.foot, prev.top, .329), seamR = course(foot, top, .329)
          quad(acc, prev.foot, foot, right, left, -ox, 0, -oz, [col[0] * .64, col[1] * .73, col[2] * .68], 'bank')
          quad(acc, left, right, seamR, seamL, -ox, 0, -oz, [col[0] * .51, col[1] * .52, col[2] * .54], 'bank')
          quad(acc, seamL, seamR, top, prev.top, -ox, 0, -oz, col, 'bank')
          quad(acc, prev.top, top, back, prev.back, 0, 1, 0, shade(col, 7), 'bank')
          bay(acc, w.clearance, prev.top, top, prev.back, back, prev.foot, foot, col)
          res.cutM += STEP
        } else {
          // The face looks out over the drop
          quad(acc, prev.foot, foot, top, prev.top, ox, 0, oz, col)
          res.fillM += STEP
        }
      }
      prev = { foot, top, back, kind }
    }
  }
  res.tris = (acc.p.length - before) / 9
  return res
}

export interface KerbInput extends PanelClearance {
  groundY?: (x: number, z: number) => number
  track: Track
  s0: number
  s1: number
  half: number
  skip: (s: number) => boolean
  /** Built-up at (x, z): kerbs only there (asked KERB_URBAN_M past the kerb: the raster reads the road itself as no class) */
  urban: (x: number, z: number) => boolean
  /** A carriageway at (x, y, z) other than this road: a side road's mouth, the kerb opens */
  blocked: (x: number, y: number, z: number) => boolean
}

/** Kerbs on both sides of the stretch where it is built up */
export function kerbs(acc: EdgeAcc, k: KerbInput): { tris: number; metres: number } {
  const before = acc.p.length
  let metres = 0
  for (const side of [1, -1] as const) {
    type Section = { a: V; b: V; t: V; back: V; tx: number; tz: number }
    let prev: Section | null = null
    let open = false
    const cap = (v: Section, dir: number) => quad(acc, v.a, v.b, v.t, v.back, dir * v.tx, 0, dir * v.tz, KERB)
    for (let s = Math.ceil(k.s0 / STEP) * STEP; s < k.s1; s += STEP) {
      const c = trackAt(k.track, s)
      const [tx, tz] = tangentAt(k.track, s)
      const ox = -tz * side
      const oz = tx * side
      const ex = c.x + ox * (k.half + KERB_OFF_M)
      const ez = c.z + oz * (k.half + KERB_OFF_M)
      // The mouth test stands just past the kerb's top
      const px = c.x + ox * (k.half + KERB_OFF_M + KERB_W + 0.3)
      const pz = c.z + oz * (k.half + KERB_OFF_M + KERB_W + 0.3)
      // Its own vertices too: at a bend the run's track and the OSM line part by a few decimetres, and the line's corridor is the rule
      const bx = ex + ox * KERB_W
      const bz = ez + oz * KERB_W
      if (k.skip(s) || !k.urban(ex + ox * KERB_URBAN_M, ez + oz * KERB_URBAN_M) || k.blocked(px, c.y, pz) || k.blocked(ex, c.y, ez) || k.blocked(bx, c.y, bz)) {
        if (prev && open) cap(prev, 1)
        open = false
        prev = null
        continue
      }
      // J13b kerb jitter: the stones are laid by hand, a centimetre or two up or down and not one grey
      const k0 = Math.round(s / STEP) * 2 + (side > 0 ? 1 : 0)
      const j = KERB_JITTER_M * (hash01(k0) - 0.5) * 2
      // Bury both faces in the verge, even on a cross slope. Leave larger
      // drops to retaining walls and include the whole skirt in clearance.
      const base = Math.max(c.y - 1, Math.min(c.y - 0.12, (k.groundY?.(bx, bz) ?? c.y) - 0.06, (k.groundY?.(ex, ez) ?? c.y) - 0.06))
      const a: V = [ex, base, ez]
      const back: V = [bx, base, bz]
      const b: V = [ex, c.y + 0.03 + KERB_H + j, ez]
      const t: V = [bx, c.y + 0.03 + KERB_H + j, bz]
      if (prev && !cutsRoad(k.clearance, prev.b, b, prev.t, t,
        Math.min(prev.a[1], a[1]), Math.max(prev.b[1], b[1]))) {
        if (!open) cap(prev, -1)
        open = true
        const col = shade(KERB, k0)
        quad(acc, prev.a, a, b, prev.b, -ox, 0, -oz, col)
        quad(acc, prev.b, b, t, prev.t, 0, 1, 0, col)
        quad(acc, prev.t, t, back, prev.back, ox, 0, oz, col)
        metres += STEP
      } else if (prev && open) {
        cap(prev, 1)
        open = false
      }
      prev = { a, b, t, back, tx, tz }
    }
    if (prev && open) cap(prev, 1)
  }
  return { tris: (acc.p.length - before) / 9, metres }
}

/**
 * The outside of a tight bend: +1 when the road turns right here (its outside is the left), -1 when it turns left, 0 on a gentle
 * curve. The heading change over 16 m tells the radius
 */
export function bendOutside(track: Track, s: number): 1 | -1 | 0 {
  const SPAN = 8
  if (s < SPAN || s > track.total - SPAN) return 0
  const [ax, az] = tangentAt(track, s - SPAN, 4)
  const [bx, bz] = tangentAt(track, s + SPAN, 4)
  const cross = ax * bz - az * bx
  const turn = Math.atan2(cross, ax * bx + az * bz)
  if (Math.abs(turn) < (2 * SPAN) / BEND_R_M) return 0
  // A left turn (cross > 0 in the frame where (-tz, tx) is the left) has its outside on the right
  return turn > 0 ? -1 : 1
}

// ---- J13b verge kit: what lines a road out of the corridor's reach (the art director's review, 2026-10-15: the second layer by the
// road decides a frame). All merged into the cell's road-furniture mesh: no draw call of its own.
//
//   slope walls   the uphill side where the hillside past the road's bench rises over SLOPE_DEG: a stone wall at the slope's foot,
//                 SLOPE_WALL_MIN_M to SLOPE_WALL_MAX_M tall, holding the bank (v1's terraces, Tibidabo km 2)
//   field edges   out of town by a field or a meadow: a dry-stone wall or a post-and-rail fence FIELD_OFF_M past the shoulder
//   bollards      in a built-up stretch: a post every BOLLARD_EVERY_M on the pavement behind the kerb

/** A hillside steeper than this past the bench gets a wall at its foot */
export const SLOPE_DEG = 15
const SLOPE_TAN = Math.tan((SLOPE_DEG * Math.PI) / 180)
/** The foot is looked for this far out past the shoulder, metre by metre */
export const SLOPE_SCAN_M = 14
export const SLOPE_WALL_MIN_M = 0.9
export const SLOPE_WALL_MAX_M = 2.4
/** A field edge stands this far past the shoulder */
export const FIELD_OFF_M = 1.8
export const FIELD_WALL_H = 0.75
const FIELD_WALL_W = 0.45
/** A fence or a wall per stretch this long (a farmer fences a field, not a metre) */
const FIELD_STRETCH_M = 160
const FENCE_H = 1.05
const WOOD: Rgb = [0.46, 0.36, 0.25]
export const BOLLARD_EVERY_M = 40
export const BOLLARD_H = 0.9
const BOLLARD_W = 0.14
const BOLLARD: Rgb = [0.22, 0.24, 0.21]

export interface VergeResult {
  tris: number
  metres: number
  /** Stations with a slope wall, `station * 2 + (side > 0 ? 1 : 0)`: the field edges leave them */
  taken: Set<number>
}

const stationKey = (s: number, side: 1 | -1) => Math.round(s / STEP) * 2 + (side > 0 ? 1 : 0)

/** Slope walls on the uphill side(s) of the stretch [s0, s1) (see the verge kit above) */
export function slopeWalls(acc: EdgeAcc, w: WallInput & { house: (x: number, z: number) => boolean }): VergeResult {
  const res: VergeResult = { tris: 0, metres: 0, taken: new Set() }
  const before = acc.p.length
  const o0 = w.half + SHOULDER_W + 0.6
  const n = Math.ceil(SLOPE_SCAN_M) + 9
  const g = new Float64Array(n)
  for (const side of [1, -1] as const) {
    let prev: { foot: V; top: V; back: V; off: number } | null = null
    for (let s = Math.ceil(w.s0 / STEP) * STEP; s < w.s1; s += STEP) {
      const c = trackAt(w.track, s)
      const [tx, tz] = tangentAt(w.track, s)
      const ox = -tz * side
      const oz = tx * side
      // The cut wall by the shoulder stands here already
      if (w.skip(s) || w.groundY(c.x + ox * WALL_PROBE_M, c.z + oz * WALL_PROBE_M) - c.y >= WALL_FROM_M) {
        prev = null
        continue
      }
      for (let k = 0; k < n; k++) g[k] = w.groundY(c.x + ox * (o0 + k), c.z + oz * (o0 + k))
      let foot = -1
      for (let k = 0; k + 8 < n && k <= SLOPE_SCAN_M; k++) {
        const lift = g[k] - c.y
        if (lift > 1.5) break
        if (lift > -1 && g[k + 4] - g[k] >= 4 * SLOPE_TAN && g[k + 8] - g[k] >= 6 * SLOPE_TAN) {
          foot = k
          break
        }
      }
      if (foot < 0 || (prev && Math.abs(o0 + foot - prev.off) > 2.5)) {
        prev = null
        if (foot < 0) continue
      }
      const off = o0 + foot
      const x = c.x + ox * off
      const z = c.z + oz * off
      const gy = g[foot]
      const h = Math.min(SLOPE_WALL_MAX_M, Math.max(SLOPE_WALL_MIN_M, (g[foot + 3] - gy) * 0.7 + 0.3))
      const footV: V = [x, gy - 0.3, z]
      const top: V = [x, gy + h, z]
      const back: V = [x + ox * 0.45, gy + h, z + oz * 0.45]
      if (w.blocked(x, footV[1], top[1], z) || w.blocked(back[0], top[1] - 0.1, top[1], back[2]) || w.house(x, z) || w.house(back[0], back[2])) {
        prev = null
        continue
      }
      if (prev && !cutsRoad(w.clearance, prev.top, top, prev.back, back,
        Math.min(prev.foot[1], footV[1]), Math.max(prev.top[1], top[1]))) {
        const col = shade(w.stone, Math.round(s / STEP))
        quad(acc, prev.foot, footV, top, prev.top, -ox, 0, -oz, col, 'bank')
        quad(acc, prev.top, top, back, prev.back, 0, 1, 0, shade(col, 7), 'bank')
        res.metres += STEP
        bay(acc, w.clearance, prev.top, top, prev.back, back, prev.foot, footV, col)
        res.taken.add(stationKey(s, side))
        res.taken.add(stationKey(s - STEP, side))
      }
      prev = { foot: footV, top, back, off }
    }
  }
  res.tris = (acc.p.length - before) / 9
  return res
}

export interface FieldEdgeInput extends PanelClearance {
  track: Track
  s0: number
  s1: number
  half: number
  groundY: (x: number, z: number) => number
  skip: (s: number) => boolean
  /** A field or a meadow (not built up) at (x, z) */
  field: (x: number, z: number) => boolean
  blocked: (x: number, y0: number, y1: number, z: number) => boolean
  house: (x: number, z: number) => boolean
  stone: Rgb
  /** The share of stretches walled in stone (the rest fenced) */
  stoneShare: number
  seed: number
  taken: Set<number>
}

/** Field-edge walls and fences on both sides of the stretch [s0, s1) */
export function fieldEdges(acc: EdgeAcc, f: FieldEdgeInput): { tris: number; wallM: number; fenceM: number } {
  const before = acc.p.length
  let wallM = 0
  let fenceM = 0
  const off = f.half + SHOULDER_W + FIELD_OFF_M
  for (const side of [1, -1] as const) {
    type End = { a: V; b: V; ta: V; tb: V; stone: boolean }
    let prev: End | null = null
    let open = false
    const cap = (v: End, sign: number) => {
      const dx = v.b[0] - v.a[0], dz = v.b[2] - v.a[2]
      quad(acc, v.a, v.b, v.tb, v.ta, sign * side * dz, 0, -sign * side * dx, f.stone, 'bank')
    }
    for (let s = Math.ceil(f.s0 / STEP) * STEP; s < f.s1; s += STEP) {
      const c = trackAt(f.track, s)
      const [tx, tz] = tangentAt(f.track, s)
      const ox = -tz * side
      const oz = tx * side
      const x = c.x + ox * off
      const z = c.z + oz * off
      const stretch = Math.floor(s / FIELD_STRETCH_M) * 2 + (side > 0 ? 1 : 0)
      const stone = hash01(f.seed * 7919 + stretch) < f.stoneShare
      const gy = f.groundY(x, z)
      const top = gy + (stone ? FIELD_WALL_H * (0.9 + 0.2 * hash01(stationKey(s, side) + f.seed)) : FENCE_H)
      if (
        f.skip(s) || f.taken.has(stationKey(s, side)) || Math.abs(gy - c.y) > 1.5 ||
        !f.field(x + ox * 3, z + oz * 3) || f.blocked(x, gy - 0.2, top, z) || f.house(x, z)
      ) {
        if (open && prev) cap(prev, 1)
        open = false
        prev = null
        continue
      }
      const bx = x + ox * FIELD_WALL_W
      const bz = z + oz * FIELD_WALL_W
      const a: V = [x, gy - 0.25, z]
      const b: V = [bx, gy - 0.25, bz]
      const ta: V = [x, top, z]
      const tb: V = [bx, top, bz]
      if (prev && prev.stone === stone && !cutsRoad(f.clearance, prev.ta, ta, prev.tb, tb,
        Math.min(prev.a[1], a[1]), Math.max(prev.ta[1], ta[1]))) {
        if (stone) {
          if (!open) cap(prev, -1)
          open = true
          const col = shade(f.stone, stationKey(s, side) + 3)
          quad(acc, prev.a, a, ta, prev.ta, -ox, 0, -oz, col, s)
          quad(acc, prev.ta, ta, tb, prev.tb, 0, 1, 0, shade(col, 5), s)
          quad(acc, prev.b, b, tb, prev.tb, ox, 0, oz, col, s)
          bay(acc, f.clearance, prev.ta, ta, prev.tb, tb, prev.a, a, col, true)
          wallM += STEP
        } else {
          // Two rails (both faces) and the post at this station (its face to the road)
          const col = shade(WOOD, stationKey(s, side))
          for (const [y0, y1] of [[0.4, 0.52], [0.82, 0.94]] as const) {
            const p0: V = [prev.a[0], prev.a[1] + 0.25 + y0, prev.a[2]]
            const p1: V = [x, gy + y0, z]
            const p2: V = [x, gy + y1, z]
            const p3: V = [prev.a[0], prev.a[1] + 0.25 + y1, prev.a[2]]
            quad(acc, p0, p1, p2, p3, -ox, 0, -oz, col)
            quad(acc, p0, p1, p2, p3, ox, 0, oz, shade(col, 9))
          }
          const ux = tx * 0.05
          const uz = tz * 0.05
          quad(acc, [x - ux, gy - 0.2, z - uz], [x + ux, gy - 0.2, z + uz], [x + ux, gy + FENCE_H, z + uz], [x - ux, gy + FENCE_H, z - uz], -ox, 0, -oz, shade(col, 2))
          fenceM += STEP
        }
      } else if (open && prev) {
        cap(prev, 1)
        open = false
      }
      prev = { a, b, ta, tb, stone }
    }
    if (open && prev) cap(prev, 1)
  }
  return { tris: (acc.p.length - before) / 9, wallM, fenceM }
}

export interface BollardInput {
  track: Track
  s0: number
  s1: number
  half: number
  skip: (s: number) => boolean
  urban: (x: number, z: number) => boolean
  blocked: (x: number, y: number, z: number) => boolean
  house: (x: number, z: number) => boolean
}

/** Bollards every BOLLARD_EVERY_M on the pavement behind the kerb, both sides of a built-up stretch */
export function bollards(acc: EdgeAcc, b: BollardInput): { tris: number; count: number } {
  const before = acc.p.length
  let count = 0
  const off = b.half + KERB_OFF_M + KERB_W + 0.35
  const r = BOLLARD_W / 2
  for (const side of [1, -1] as const) {
    // Staggered a little per side so the two rows do not stand in pairs
    const phase = side > 0 ? 0 : BOLLARD_EVERY_M / 2
    for (let s = Math.ceil((b.s0 - phase) / BOLLARD_EVERY_M) * BOLLARD_EVERY_M + phase; s < b.s1; s += BOLLARD_EVERY_M) {
      if (s < b.s0) continue
      const c = trackAt(b.track, s)
      const [tx, tz] = tangentAt(b.track, s)
      const ox = -tz * side
      const oz = tx * side
      const x = c.x + ox * off
      const z = c.z + oz * off
      if (b.skip(s) || !b.urban(x + ox * KERB_URBAN_M, z + oz * KERB_URBAN_M) || b.blocked(x, c.y, z) || b.blocked(x + ox * 0.5, c.y, z + oz * 0.5) || b.house(x, z)) continue
      const y0 = c.y
      const y1 = c.y + 0.03 + KERB_H + BOLLARD_H
      // Four faces and a top, each wound to look out of the post
      const corners: Array<[number, number]> = [[-r, -r], [r, -r], [r, r], [-r, r]]
      const P = corners.map(([u, v]) => [x + tx * u + ox * v, z + tz * u + oz * v] as [number, number])
      for (let q = 0; q < 4; q++) {
        const [ax, az] = P[q]
        const [bx2, bz2] = P[(q + 1) % 4]
        const mx = (ax + bx2) / 2 - x
        const mz = (az + bz2) / 2 - z
        quad(acc, [ax, y0, az], [bx2, y0, bz2], [bx2, y1, bz2], [ax, y1, az], mx, 0, mz, shade(BOLLARD, q))
      }
      quad(acc, [P[0][0], y1, P[0][1]], [P[1][0], y1, P[1][1]], [P[2][0], y1, P[2][1]], [P[3][0], y1, P[3][1]], 0, 1, 0, shade(BOLLARD, 11))
      count++
    }
  }
  return { tris: (acc.p.length - before) / 9, count }
}

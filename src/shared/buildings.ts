// OSM building footprints as houses in the region's style (zones.ts HOUSE_STYLES): the
// footprint's minimum-area rectangle, a plinth levelled to the highest corner of the ground,
// rendered, stone, brick or timber walls, a gable, hip or flat roof, windows and shutters.
// Pure: writes flat-shaded triangles with colours into plain arrays.

import type { RoadClearance } from './road-clearance'
import { addHaylofts, HAYLOFT_TRIS, streetJoinery, type Face } from './village-joinery'
import type { HouseStyle } from './zones'
import { balconyFloors, closedWindow, FACADE_MAX_FLOORS, packFacade, pitchRawOf, rulesOf, shopBay } from './facade-rules'

export interface Footprint {
  /** Ring in local metres (x, z), first point not repeated */
  ring: Array<[number, number]>
  levels: number
  /** OSM height tag (the roof's top over the ground), metres; none when only floors or nothing is tagged */
  height?: number
  /** Floors or height come from OSM tags (not OMT's untagged 5 m) */
  tagged?: boolean
}

/** Vertical envelope for placement on steep streets and switchbacks.
 * Cover the roof even when the map provides floors but no height tag. */
export function houseClearanceHeight(b: Pick<Footprint, 'height' | 'levels'>, depth: number): number {
  return Math.max(12, b.height ?? 0, b.levels * 3.2 + Math.min(9, depth * 0.45) + 1)
}

export interface Rect {
  cx: number
  cz: number
  /** Length along the ridge and depth across it, metres */
  w: number
  d: number
  /** Unit vector of the ridge (the w axis) in x-z */
  ux: number
  uz: number
}

function hull(points: Array<[number, number]>): Array<[number, number]> {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return p
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: Array<[number, number]> = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: Array<[number, number]> = []
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
    upper.push(q)
  }
  upper.pop()
  lower.pop()
  return lower.concat(upper)
}

/** Minimum-area bounding rectangle of a ring (rotating over the hull's edges), ridge along the long side */
export function minAreaRect(ring: Array<[number, number]>): Rect | null {
  const h = hull(ring)
  if (h.length < 3) return null
  let best: Rect | null = null
  let bestArea = Infinity
  for (let i = 0; i < h.length; i++) {
    const a = h[i]
    const b = h[(i + 1) % h.length]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len < 1e-6) continue
    const ux = (b[0] - a[0]) / len
    const uz = (b[1] - a[1]) / len
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
    for (const q of h) {
      const u = q[0] * ux + q[1] * uz
      const v = -q[0] * uz + q[1] * ux
      if (u < minU) minU = u
      if (u > maxU) maxU = u
      if (v < minV) minV = v
      if (v > maxV) maxV = v
    }
    const area = (maxU - minU) * (maxV - minV)
    if (area < bestArea) {
      bestArea = area
      const cu = (minU + maxU) / 2
      const cv = (minV + maxV) / 2
      const w = maxU - minU
      const d = maxV - minV
      const rect = { cx: cu * ux - cv * uz, cz: cu * uz + cv * ux, w, d, ux, uz }
      // The ridge runs along the long side
      best = w >= d ? rect : { ...rect, w: d, d: w, ux: -uz, uz: ux }
    }
  }
  return best
}

/** A footprint filling less than this share of its rectangle is drawn as two to four rectangles */
export const FOOTPRINT_FILL = 0.85
/** Each piece of a split footprint is at least this wide and this large (m, m²) */
const PIECE_MIN_M = 2.5
const PIECE_MIN_AREA = 8

function ringArea(ring: ReadonlyArray<[number, number]>): number {
  let a = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  return Math.abs(a / 2)
}

/** The part of a ring on one side of the line u·(x, z) = c (side +1: beyond it); Sutherland-Hodgman, any simple ring */
function clipRing(ring: ReadonlyArray<[number, number]>, ux: number, uz: number, c: number, side: 1 | -1): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const f = (p: readonly [number, number]) => side * (p[0] * ux + p[1] * uz - c)
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const fa = f(a)
    const fb = f(b)
    if (fa >= 0) out.push([a[0], a[1]])
    if ((fa >= 0) !== (fb >= 0)) {
      const t = fa / (fa - fb)
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
    }
  }
  return dropSpikes(out)
}

/**
 * A concave ring clipped this way runs out and back along the cut where it left a gap (no
 * area): drop repeated points and the tips of such out-and-back runs until none is left, so a
 * piece's rectangle is its own and not stretched along an old cut
 */
function dropSpikes(ring: Array<[number, number]>): Array<[number, number]> {
  let r = ring
  for (let pass = 0; pass < ring.length && r.length >= 3; pass++) {
    const keep = r.filter((p, i) => {
      const a = r[(i + r.length - 1) % r.length]
      const b = r[(i + 1) % r.length]
      const ax = p[0] - a[0], az = p[1] - a[1]
      const bx = b[0] - p[0], bz = b[1] - p[1]
      if (Math.hypot(ax, az) < 1e-6) return false
      const cross = ax * bz - az * bx
      return !(Math.abs(cross) < 1e-6 * (Math.hypot(ax, az) * Math.hypot(bx, bz) + 1e-9) && ax * bx + az * bz < 0)
    })
    if (keep.length === r.length) break
    r = keep
  }
  return r
}

/** The rectangle around a ring in a given frame (u along ux, uz), ridge along its long side */
function frameRect(ring: ReadonlyArray<[number, number]>, ux: number, uz: number): Rect | null {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
  for (const [x, z] of ring) {
    const u = x * ux + z * uz
    const v = -x * uz + z * ux
    minU = Math.min(minU, u)
    maxU = Math.max(maxU, u)
    minV = Math.min(minV, v)
    maxV = Math.max(maxV, v)
  }
  if (!(maxU - minU > 0 && maxV - minV > 0)) return null
  const cu = (minU + maxU) / 2
  const cv = (minV + maxV) / 2
  const r = { cx: cu * ux - cv * uz, cz: cu * uz + cv * ux, w: maxU - minU, d: maxV - minV, ux, uz }
  return r.w >= r.d ? r : { ...r, w: r.d, d: r.w, ux: -uz, uz: ux }
}

/**
 * An OSM footprint as rectangles (founder, 2026-10-12: houses at the right footprint): its
 * minimum-area rectangle when the footprint fills it (FOOTPRINT_FILL), else cut in two along
 * the rectangle's axes at one of its own corners (the cut that leaves the least rectangle
 * area outside the footprint), and again for a piece that still does not fill its rectangle,
 * up to `max` pieces: an L-shaped farm is two wings, a U-shaped block three, each with its own
 * roof. One rectangle stood up to 8-12 m outside an L's outline (p95, Paris and the Alpe)
 */
export function footprintRects(ring: Array<[number, number]>, max = 4, rect?: Rect): Rect[] {
  const whole = rect ?? minAreaRect(ring)
  if (!whole) return []
  const area = ringArea(ring)
  if (ring.length < 5 || area >= whole.w * whole.d * FOOTPRINT_FILL || max < 2) return [whole]
  // Work in the whole rectangle's frame, centred on it (two axes: along and across)
  const ox = whole.cx
  const oz = whole.cz
  const local = ring.map(([x, z]) => [x - ox, z - oz] as [number, number])
  const axes: Array<[number, number]> = [[whole.ux, whole.uz], [-whole.uz, whole.ux]]
  let best: { a: Array<[number, number]>; b: Array<[number, number]>; ra: Rect; rb: Rect; cost: number } | null = null
  for (const [ax, az] of axes) {
    const cuts = new Set<number>()
    for (const [x, z] of local) cuts.add(Math.round((x * ax + z * az) * 100) / 100)
    for (const c of cuts) {
      const a = clipRing(local, ax, az, c, -1)
      const b = clipRing(local, ax, az, c, 1)
      if (a.length < 3 || b.length < 3) continue
      const aa = ringArea(a)
      const ab = ringArea(b)
      if (aa < PIECE_MIN_AREA || ab < PIECE_MIN_AREA) continue
      const ra = frameRect(a, whole.ux, whole.uz)
      const rb = frameRect(b, whole.ux, whole.uz)
      if (!ra || !rb || ra.d < PIECE_MIN_M || rb.d < PIECE_MIN_M) continue
      // Least rectangle area; on a tie (a U: every single cut leaves one notched piece) the cut
      // that leaves the most area in a piece that fills its rectangle (the next cut fixes the other)
      const filled = (aa >= ra.w * ra.d * FOOTPRINT_FILL ? aa : 0) + (ab >= rb.w * rb.d * FOOTPRINT_FILL ? ab : 0)
      const cost = ra.w * ra.d + rb.w * rb.d - filled * 1e-3
      if (!best || cost < best.cost) best = { a, b, ra, rb, cost }
    }
  }
  if (!best) return [whole]
  const shift = (r: Rect): Rect => ({ ...r, cx: r.cx + ox, cz: r.cz + oz })
  const back = (pts: Array<[number, number]>) => pts.map(([x, z]) => [x + ox, z + oz] as [number, number])
  const fill = (pts: Array<[number, number]>, r: Rect) => ringArea(pts) >= r.w * r.d * FOOTPRINT_FILL
  const out: Rect[] = []
  const pieces: Array<[Array<[number, number]>, Rect]> = [[best.a, best.ra], [best.b, best.rb]]
  // The bigger piece gets any extra cut first
  pieces.sort((p, q) => q[1].w * q[1].d - p[1].w * p[1].d)
  let left = max - 2
  for (const [pts, r] of pieces) {
    if (left > 0 && !fill(pts, r)) {
      const sub = footprintRects(back(pts), left + 1)
      left -= sub.length - 1
      out.push(...sub)
    } else out.push(shift(r))
  }
  // Worth it only when the rectangles stand well inside the one (a tenth of its area less)
  return out.reduce((sum, r) => sum + r.w * r.d, 0) > whole.w * whole.d * 0.9 ? [whole] : out
}

export type Rgb = [number, number, number]

/** P17: one vertex of a facade's window frame: [u metres along the face, v metres over the ground floor, bay pitch (< 0: a glass pane), floor height * 16 + 256 * (door bay + 1)] */
export type WinVert = readonly [number, number, number, number]
const NO_WIN: WinVert = [0, 0, 0, 0]
// Negative pitch tags preserve the glow and fade conventions. The first
// two frame components give the painter a local 0..1 square on each face.
const joineryQuad = (tag: number): readonly [WinVert, WinVert, WinVert, WinVert] =>
  [[0, 0, tag, 0], [1, 0, tag, 0], [1, 1, tag, 0], [0, 1, tag, 0]]
const GLASS_QUAD = joineryQuad(-1)
const ATTIC_QUAD = joineryQuad(-2) // no matching pane on the distant twin
// -3 and -4 belong to the roadside wall and coping.
const DOOR_QUAD = joineryQuad(-5)
const SHUTTER_QUAD = joineryQuad(-6)
/** The code of a window frame's fourth component: floor height and the ground-floor door's bay (-1: none) */
export const winCode = (fl: number, door: number): number => Math.round(fl * 16) + 256 * (door + 1)

/** Flat-shaded triangles with a colour each: positions, normals and colours, 3 per vertex */
export class TriBuilder {
  p: number[] = []
  n: number[] = []
  c: number[] = []
  /** P17: the window frame per vertex (4 numbers each), kept only by a builder made with `win` (the v2 cell mesh) */
  w: number[] | null

  constructor(win = false) {
    this.w = win ? [] : null
  }

  tri(a: number[], b: number[], cc: number[], col: Rgb, win?: readonly [WinVert, WinVert, WinVert]): void {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2]
    const acx = cc[0] - a[0], acy = cc[1] - a[1], acz = cc[2] - a[2]
    let nx = aby * acz - abz * acy
    let ny = abz * acx - abx * acz
    let nz = abx * acy - aby * acx
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l
    ny /= l
    nz /= l
    for (const v of [a, b, cc]) {
      this.p.push(v[0], v[1], v[2])
      this.n.push(nx, ny, nz)
      this.c.push(col[0], col[1], col[2])
    }
    if (this.w) {
      for (let i = 0; i < 3; i++) {
        const q = win ? win[i] : NO_WIN
        this.w.push(q[0], q[1], q[2], q[3])
      }
    }
  }

  quad(a: number[], b: number[], c: number[], d: number[], col: Rgb, win?: readonly [WinVert, WinVert, WinVert, WinVert]): void {
    this.tri(a, b, c, col, win && [win[0], win[1], win[2]])
    this.tri(a, c, d, col, win && [win[0], win[2], win[3]])
  }

  get triangles(): number {
    return this.p.length / 9
  }
}

/** sRGB hex to linear RGB (what three.js vertex colours hold) */
export function hexToLinear(hex: string): Rgb {
  const n = parseInt(hex.replace('#', ''), 16)
  const ch = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return [ch((n >> 16) & 255), ch((n >> 8) & 255), ch(n & 255)]
}

/** A style's hex data as linear colours */
export function resolveStyle(s: HouseStyle): ResolvedStyle {
  const c = hexToLinear
  // A little warmth on walls and roofs (cold slate greys read lifeless in daylight)
  const warm = (rgb: Rgb, to: Rgb, k: number): Rgb => [rgb[0] + (to[0] - rgb[0]) * k, rgb[1] + (to[1] - rgb[1]) * k, rgb[2] + (to[2] - rgb[2]) * k]
  const wallWarm = c('#f2dcb8')
  const roofWarm = c('#8a5a42')
  return {
    id: s.id,
    walls: s.walls.map((h) => warm(c(h), wallWarm, 0.12)),
    timberKind: s.timber.kind,
    timber: s.timber.colours.map(c),
    timberShare: s.timber.share,
    roofShapes: s.roof.shapes,
    pitch: s.roof.pitch,
    overhang: s.roof.overhang,
    roofs: s.roof.colours.map((h) => warm(c(h), roofWarm, 0.22)),
    shutters: s.shutters.colours.map(c),
    shutterShare: s.shutters.share,
    plinthKind: s.plinth.kind,
    plinth: c(s.plinth.colour),
    balconies: s.balconies,
    veranda: s.veranda ? { share: s.veranda.share, post: c(s.veranda.post) } : null,
    waterTank: s.waterTank ?? 0,
    roundHut: s.roundHut ? { share: s.roundHut.share, thatch: warm(c(s.roundHut.thatch), roofWarm, 0.1) } : null,
    curvedGables: !!s.curvedGables,
    stilts: s.stilts ?? 0,
    kasbah: s.kasbah ?? 0,
    glass: c('#2c3542'),
    soffit: c('#5e4330'),
    door: c('#6b4a33'),
  }
}

/** A regional style resolved to linear RGB colours (see zones.ts HOUSE_STYLES for the data) */
export interface ResolvedStyle {
  id: string
  walls: Rgb[]
  /** Optional cladding on the triangular end below the ridge. */
  gable?: Rgb
  timberKind: 'none' | 'upper-floors' | 'half-timber'
  timber: Rgb[]
  timberShare: number
  roofShapes: Array<{ shape: 'gable' | 'hip' | 'flat' | 'shed' | 'mansard'; weight: number }>
  pitch: number
  overhang: number
  roofs: Rgb[]
  shutters: Rgb[]
  shutterShare: number
  plinthKind: 'stone' | 'low' | 'none'
  plinth: Rgb
  balconies: boolean
  /** World families (zones.ts): a veranda on posts, a roof water tank, round huts, curved end gables */
  veranda: { share: number; post: Rgb } | null
  waterTank: number
  roundHut: { share: number; thatch: Rgb } | null
  curvedGables: boolean
  /** Share of low houses on stilts; share of flat-roofed houses with a kasbah corner tower */
  stilts: number
  kasbah: number
  glass: Rgb
  soffit: Rgb
  door: Rgb
}

export type HouseKind = 'house' | 'block' | 'shed'

export interface HouseInput {
  rect: Rect
  levels: number
  kind: HouseKind
  /** Ground heights at the 4 corners and the centre */
  ground: number[]
  /** OSM height tag: the roof's top this far over the lowest ground (the floors follow) */
  height?: number
  /** 0..1 pseudo-random numbers for colour picks (stable per building) */
  rnd: () => number
  /** Windows, shutters, beams (off for far houses: the triangle budget) */
  details: boolean
  /** Epic: window frames and sills, a ridge cap on gable roofs (near houses only) */
  frames?: boolean
  /** Sample only for nearby, detailed village houses. */
  streetDist?: (x: number, z: number) => number
  /** Surface in the same frame as the footprint. Used only at hillside entrances. */
  streetGround?: (x: number, z: number) => number
  /** Optional short-range batch. Glass, shutters and structural parts stay on the main mesh. */
  trim?: TriBuilder
  /** Far house under a triangle budget (J11b): one wall box for all the floors and a plain plinth (shape and colours stay) */
  lod?: boolean
  /** Filled in when given: the chimney's top (smoke rises there) and the ridge line (birds perch there), world x, y, z */
  out?: HouseOut
  /** World v2 S4: the region's facade and roof for this building (decided once, passed to the box and to the twin alike); v1 never sets it and its output is unchanged */
  facade?: HouseFacade
  /** Optional extensions beyond the standard eaves must clear nearby roads. */
  roads?: Pick<RoadClearance, 'hitRect'>
}

/** S4: a regional roof: low tiles with a ridge strip, steep slate with deep eaves, a zinc mansard (colours from the biome row, decided by the caller) */
export interface HouseRoofOpt {
  kind: 'tile' | 'slate' | 'zinc'
  /** The row colour the roof is taken toward, and how far (1: the whole roof; less keeps the house's own picked tone in it); a ridge strip is this roof darker */
  colour: Rgb
  mix: number
}

/** S4: what a building takes from its region (lib/world3d/facade-rules.ts packs it beside the window frame) */
export interface HouseFacade {
  /** The facade style id (FACADE_ROWS) */
  style: number
  /** A town core: shops on the ground floor, the Paris pattern with 5 floors */
  core: boolean
  roof?: HouseRoofOpt
}

export interface HouseOut {
  /** Floors drawn */
  floors?: number
  chimney?: [number, number, number]
  ridge?: [[number, number, number], [number, number, number]]
}

/** Floor height, metres */
const FL = 2.8
/** Most floors a house or block is drawn with (mvt-classes MAX_LEVELS) */
const MAX_LEVELS = 60
/** The plinth never grows taller than this (a house on a cliff edge) */
const MAX_PLINTH_M = 6

/** Size class of a house from its footprint and floors */
export function houseKind(rect: Rect, levels: number): HouseKind {
  if (rect.w * rect.d < 30) return 'shed'
  if (levels >= 4 || rect.w > 26) return 'block'
  return 'house'
}

/** The roof a house gets (by the style's weights); exposed for tests */
export function roofOf(style: ResolvedStyle, kind: HouseKind, r: number): 'gable' | 'hip' | 'flat' | 'shed' | 'mansard' {
  if (kind === 'shed') return style.roofShapes.some((x) => x.shape === 'flat') && r < 0.5 ? 'flat' : 'gable'
  let acc = 0
  const total = style.roofShapes.reduce((s, x) => s + x.weight, 0)
  for (const x of style.roofShapes) {
    acc += x.weight / total
    if (r < acc) return x.shape
  }
  return style.roofShapes[style.roofShapes.length - 1].shape
}

/** A comtois farm: a big low house (one floor and the loft) under a huge roof */
export function isFermeComtoise(style: ResolvedStyle, kind: HouseKind, levels: number, rect: Rect): boolean {
  // Compact village plots keep their mapped storeys. Reserve the low
  // half-hip and tuyé for long, deep footprints with room for a barn bay.
  return style.id === 'franche-comte' && kind === 'house' && levels <= 2 &&
    rect.w >= 16 && rect.d >= 8 && rect.w >= rect.d * 1.28
}

/**
 * The ferme comtoise: low walls, a roof about two thirds of the visible height with wide
 * eaves and a half-hip ("croupe") at the gable ends, the weather gable clad in grey
 * shingles (tavaillons), an arched barn door on the long side, small windows, and the
 * tuyé: the big pyramidal wooden chimney hood on the ridge
 */
function addFerme(G: TriBuilder, style: ResolvedStyle, input: HouseInput): boolean {
  const { rect, ground, rnd, details, out } = input
  const { w, d, ux, uz, cx, cz } = rect
  const gmin = Math.min(...ground)
  const gmax = Math.min(gmin + MAX_PLINTH_M, Math.max(...ground))
  const P = (lx: number, ly: number, lz: number) => [cx + lx * ux - lz * uz, gmin + ly, cz + lx * uz + lz * ux]
  const pick = <T,>(arr: T[]) => arr[Math.floor(rnd() * arr.length) % arr.length]
  const hw = w / 2
  const hd = d / 2
  const H0 = gmax - gmin + 0.12
  const wallH = 3.4
  const wallTop = H0 + wallH
  const wall = pick(style.walls)
  const roofC = pick(style.roofs)
  const shingle: Rgb = style.timber[0] ?? [0.25, 0.25, 0.24]
  const wood: Rgb = [0.2, 0.12, 0.07]
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, col: Rgb, top?: Rgb) => {
    G.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), col)
    G.quad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), col)
    G.quad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), col)
    G.quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), col)
    if (top) G.quad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0), top)
  }
  box(-hw - 0.1, hw + 0.1, -1.2, H0, -hd - 0.1, hd + 0.1, style.plinth)
  box(-hw, hw, H0, wallTop, -hd, hd, wall)
  // Roof: rise twice the wall, eaves 1.3 m out, the top 40% hipped back at both ends
  const rise = Math.max(wallH * 2, hd * 1.1)
  const rY = wallTop + rise
  const slope = rise / hd
  // On narrow farmhouses the original overhang descended through the windows.
  const o = Math.min(1.3, 1.05 / slope)
  const eY = wallTop - o * slope
  const yc = wallTop + rise * 0.6
  const zc = (rY - yc) / slope
  const c = Math.min(hw * 0.4, (rY - yc) / slope)
  const X0 = -hw - o * 0.6
  const X1 = hw + o * 0.6
  for (const sg of [1, -1]) {
    const Z = sg * (hd + o)
    const zcs = sg * zc
    const eaveL = P(X0, eY, Z)
    const eaveR = P(X1, eY, Z)
    const cR = P(hw, yc, zcs)
    const cL = P(-hw, yc, zcs)
    const rR = P(hw - c, rY, 0)
    const rL = P(-hw + c, rY, 0)
    if (sg > 0) {
      G.quad(eaveL, eaveR, cR, cL, roofC)
      G.quad(cL, cR, rR, rL, roofC)
    } else {
      G.quad(eaveR, eaveL, cL, cR, roofC)
      G.quad(cR, cL, rL, rR, roofC)
    }
  }
  // The croupes (half-hips) and the gables under them
  for (const e of [-1, 1]) {
    const xg = e * hw
    G.tri(P(xg, yc, -zc), P(xg, yc, zc), P(e * (hw - c), rY, 0), roofC)
    // Gable: the weather side (the -u end) in grey shingles, the other in the wall colour
    const gc = e < 0 ? shingle : wall
    G.quad(P(xg, wallTop, hd * (e > 0 ? 1 : -1)), P(xg, wallTop, -hd * (e > 0 ? 1 : -1)), P(xg, yc, -zc * (e > 0 ? 1 : -1)), P(xg, yc, zc * (e > 0 ? 1 : -1)), gc)
  }
  // Eave underside
  // Close the overhangs along the roof slopes. A single level slab ran
  // through both short façades at the height of the window lintels.
  for (const sign of [-1, 1]) {
    const z = sign * (hd + o)
    const inner = sign * hd
    G.quad(P(X0, eY - .1, z), P(X1, eY - .1, z), P(X1, wallTop - .1, inner), P(X0, wallTop - .1, inner), style.soffit)
    G.quad(P(X0, eY - .1, z), P(X1, eY - .1, z), P(X1, eY, z), P(X0, eY, z), wood)
  }
  // The tuyé: a wooden hood rising from the ridge, a pyramid on top
  const tx = -hw * 0.15
  box(tx - 1.3, tx + 1.3, rY - 1.5, rY + 1.4, -1.3, 1.3, wood)
  if (out) {
    out.chimney = P(tx, rY + 3.0, 0) as [number, number, number]
    out.ridge = [P(-hw + c, rY, 0) as [number, number, number], P(hw - c, rY, 0) as [number, number, number]]
  }
  G.tri(P(tx - 1.5, rY + 1.4, 1.5), P(tx + 1.5, rY + 1.4, 1.5), P(tx, rY + 3.0, 0), wood)
  G.tri(P(tx + 1.5, rY + 1.4, -1.5), P(tx - 1.5, rY + 1.4, -1.5), P(tx, rY + 3.0, 0), wood)
  G.tri(P(tx + 1.5, rY + 1.4, 1.5), P(tx + 1.5, rY + 1.4, -1.5), P(tx, rY + 3.0, 0), wood)
  G.tri(P(tx - 1.5, rY + 1.4, -1.5), P(tx - 1.5, rY + 1.4, 1.5), P(tx, rY + 3.0, 0), wood)
  if (details && input.streetDist) {
    // Tall haylofts are visible from either approach, often before the
    // house's long street wall comes into view.
    addHaylofts(input.trim ?? G, style, rect, wallTop, P)
  }
  if (!details) return true
  // Arched barn door on the long side: a rectangle and a fan for the arch
  const dz = hd + 0.06
  const dw = Math.min(1.9, hw * 0.3)
  const dx = hw * 0.25
  const dh = 2.3
  G.quad(P(dx - dw, H0, dz), P(dx + dw, H0, dz), P(dx + dw, H0 + dh, dz), P(dx - dw, H0 + dh, dz), wood)
  const K = 8
  for (let k = 0; k < K; k++) {
    const a0 = (k / K) * Math.PI
    const a1 = ((k + 1) / K) * Math.PI
    G.tri(P(dx, H0 + dh, dz), P(dx + Math.cos(a0) * dw, H0 + dh + Math.sin(a0) * dw * 0.6, dz), P(dx + Math.cos(a1) * dw, H0 + dh + Math.sin(a1) * dw * 0.6, dz), wood)
  }
  const joinery = streetJoinery(G, style, input, P, HAYLOFT_TRIS)
  const pane = (face: Face, u: number) => {
    const y = H0 + .84
    const point = (x: number, h: number) => {
      if (face === 'f') return P(u + x, y + h, hd + .08)
      if (face === 'b') return P(u - x, y + h, -hd - .08)
      if (face === 'r') return P(hw + .08, y + h, u - x)
      return P(-hw - .08, y + h, u + x)
    }
    G.quad(point(-.5, 0), point(.5, 0), point(.5, 1.25), point(-.5, 1.25), style.glass, G.w ? GLASS_QUAD : undefined)
    joinery?.window(face, u, y, true)
  }
  // The door stays on the barn side. A rider can approach either gable.
  pane('f', -hw * .73)
  pane('f', -hw * .31)
  if (joinery) {
    for (const u of [-hw * .65, 0, hw * .65]) pane('b', u)
    for (const face of ['r', 'l'] as const) {
      if (hd > 2.5) {
        pane(face, -hd * .49)
        pane(face, hd * .49)
      } else pane(face, 0)
    }
  }
  return true
}

/** S4: a roof slope (eave a-b, ridge c-d) with its top strip (the last 12 %) in the ridge colour: +2 triangles */
function slopeWithRidge(G: TriBuilder, a: number[], b: number[], c: number[], d: number[], col: Rgb, ridge: Rgb): void {
  const t = 0.88
  const m0 = [a[0] + (d[0] - a[0]) * t, a[1] + (d[1] - a[1]) * t, a[2] + (d[2] - a[2]) * t]
  const m1 = [b[0] + (c[0] - b[0]) * t, b[1] + (c[1] - b[1]) * t, b[2] + (c[2] - b[2]) * t]
  G.quad(a, b, m1, m0, col)
  G.quad(m0, m1, c, d, ridge)
}

/** Window frames (Epic) */
const FRAME: Rgb = hexToLinear('#ece8df')

// A street block can have its centre behind a row of small outbuildings.
// Use the radius that fits inside the footprint as a conservative allowance
// for its frontage. Keep the true distance for culling and clearance.
export function frontageRank(rect: Rect, distance: number): number {
  const radius = Math.min(16, rect.w / 2, rect.d / 2)
  return Math.max(0, distance - radius) + (rect.w * rect.d < 30 ? 12 : 0)
}

/** One house into the builder, in its regional style. Returns false when the footprint is too odd to draw */
export function addHouse(G: TriBuilder, style: ResolvedStyle, input: HouseInput): boolean {
  const { rect, levels, kind, ground, rnd, details, out, frames, lod } = input
  const FX = input.facade
  if (input.height === undefined && isFermeComtoise(style, kind, levels, rect) && rect.w <= 60 && rect.d <= 40) return addFerme(G, style, input)
  const { w, d, ux, uz, cx, cz } = rect
  if (!(w > 2 && d > 2) || w > 120 || d > 80) return false
  const gmin = Math.min(...ground)
  const gmax = Math.min(gmin + MAX_PLINTH_M, Math.max(...ground))
  const base = gmin
  const P = (lx: number, ly: number, lz: number) => [cx + lx * ux - lz * uz, base + ly, cz + lx * uz + lz * ux]
  const pick = <T,>(arr: T[]) => arr[Math.floor(rnd() * arr.length) % arr.length]
  // P17: the wall boxes of a house without geometry windows carry the window frame of each face (u along the face from its left edge, v over the
  // ground floor, the bay pitch, floor height and door bay) for the fragment shader's grid; set below once the floors are known
  const fac: { f: { H0: number; hw: number; hd: number; pf: number; pg: number; code: number; codeF: number } | null } = { f: null }
  const frame = (u0: number, y0: number, u1: number, y1: number, pitch: number, code: number): readonly [WinVert, WinVert, WinVert, WinVert] | undefined => {
    const F = fac.f
    if (!F || !G.w) return undefined
    return [[u0, y0 - F.H0, pitch, code], [u1, y0 - F.H0, pitch, code], [u1, y1 - F.H0, pitch, code], [u0, y1 - F.H0, pitch, code]]
  }
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, col: Rgb, top?: Rgb, framed = false, batch = G) => {
    const F = framed ? fac.f : null
    const hw = F ? F.hw : 0
    const hd = F ? F.hd : 0
    batch.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), col, F ? frame(x0 + hw, y0, x1 + hw, y1, F.pf, F.codeF) : undefined)
    batch.quad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), col, F ? frame(x1 + hw, y0, x0 + hw, y1, F.pf, F.code) : undefined)
    batch.quad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), col, F ? frame(z1 + hd, y0, z0 + hd, y1, F.pg, F.code) : undefined)
    batch.quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), col, F ? frame(z0 + hd, y0, z1 + hd, y1, F.pg, F.code) : undefined)
    if (top) batch.quad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0), top)
  }
  // An octagonal prism (round huts, water tanks), centre (lx, lz), radius, from y0 to y1
  const prism = (lx: number, lz: number, rad: number, y0: number, y1: number, col: Rgb, top?: Rgb) => {
    const N = 8
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2
      const a1 = ((k + 1) / N) * Math.PI * 2
      const p0 = [lx + Math.cos(a0) * rad, lz + Math.sin(a0) * rad]
      const p1 = [lx + Math.cos(a1) * rad, lz + Math.sin(a1) * rad]
      G.quad(P(p1[0], y0, p1[1]), P(p0[0], y0, p0[1]), P(p0[0], y1, p0[1]), P(p1[0], y1, p1[1]), col)
      if (top) G.tri(P(lx, y1, lz), P(p1[0], y1, p1[1]), P(p0[0], y1, p0[1]), top)
    }
  }
  // A round hut (rondavel, Sahel hut): small footprints, mud walls under a thatch cone
  if (style.roundHut && w * d < 40 && rnd() < style.roundHut.share) {
    const rad = Math.max(1.8, Math.min(w, d) / 2 + 0.3)
    const H = gmax - base + 0.1 + 2.3
    const wallC = pick(style.walls)
    prism(0, 0, rad, -1.2, H, wallC)
    const N = 10
    const peak = H + rad * 0.95
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2
      const a1 = ((k + 1) / N) * Math.PI * 2
      const ro = rad + 0.45
      G.tri(P(0, peak, 0), P(Math.cos(a1) * ro, H - 0.35, Math.sin(a1) * ro), P(Math.cos(a0) * ro, H - 0.35, Math.sin(a0) * ro), style.roundHut.thatch)
      G.tri(P(0, H - 0.6, 0), P(Math.cos(a0) * ro, H - 0.35, Math.sin(a0) * ro), P(Math.cos(a1) * ro, H - 0.35, Math.sin(a1) * ro), style.soffit)
    }
    if (details) G.quad(P(-0.45, gmax - base + 0.1, rad + 0.02), P(0.45, gmax - base + 0.1, rad + 0.02), P(0.45, gmax - base + 2.0, rad + 0.02), P(-0.45, gmax - base + 2.0, rad + 0.02), style.door)
    return true
  }
  const chalet = style.id === 'alpine-chalet'
  const resort = chalet && kind === 'block'
  let lv = Math.max(1, Math.min(MAX_LEVELS, levels))
  let fl = FL
  // Ground floor sits on the highest corner: a stone plinth shows it, a low or no plinth keeps a thin base
  // Stilts (Southeast Asia, the Amazon): the floor on posts well above level ground (rnd drawn only where a style has them)
  const stilted = style.stilts > 0 && kind === 'house' && lv <= 2 && w <= 16 && d <= 12 && gmax - gmin < 1.2 && rnd() < style.stilts
  const H0 = gmax - base + (stilted ? 1.9 : style.plinthKind === 'stone' ? 0.35 : 0.12)
  const wall = pick(style.walls)
  const timber = style.timber.length ? pick(style.timber) : wall
  const timberOn = style.timberKind !== 'none' && rnd() < style.timberShare
  const shutter = style.shutters.length && rnd() < style.shutterShare ? pick(style.shutters) : null
  const roofPick = pick(style.roofs)
  const shapeDrawn = roofOf(style, kind, rnd())
  // S4: the zinc mansard replaces the shape the house drew (the draws above are kept: nothing re-rolls); tiles and slate re-skin a gable or a hip
  const shape = FX?.roof?.kind === 'zinc' && kind !== 'shed' && !stilted ? 'mansard' : shapeDrawn
  const rf = FX?.roof && !stilted && (FX.roof.kind === 'zinc' ? shape === 'mansard' : shape === 'gable' || shape === 'hip') ? FX.roof : null
  const roofC: Rgb = rf ? [roofPick[0] + (rf.colour[0] - roofPick[0]) * rf.mix, roofPick[1] + (rf.colour[1] - roofPick[1]) * rf.mix, roofPick[2] + (rf.colour[2] - roofPick[2]) * rf.mix] : roofPick
  const ridgeC: Rgb = [roofC[0] * 0.78, roofC[1] * 0.78, roofC[2] * 0.78]
  const hw = w / 2
  const hd = d / 2
  const pitchStyle = kind === 'block' ? Math.min(style.pitch, 0.36) : d > 16 ? Math.min(style.pitch, 0.35) : style.pitch
  const pitch = rf?.kind === 'tile' ? Math.min(pitchStyle, 0.36) : rf?.kind === 'slate' ? Math.max(pitchStyle, 0.7) : pitchStyle
  // An OSM height tag is the roof's top: the walls take what the roof leaves (floors of 2.5-4.2 m)
  if (input.height !== undefined && !stilted) {
    const rise = shape === 'flat' ? 0.45 : shape === 'mansard' ? 2.9 + Math.min(1.2, hd * 0.2) : shape === 'shed' ? d * style.pitch : hd * pitch
    const walls = Math.max(2.5, input.height - H0 - rise)
    lv = Math.max(1, Math.min(MAX_LEVELS, Math.round(walls / 3)))
    fl = Math.max(2.5, Math.min(4.2, walls / lv))
  }
  const wallTop = H0 + lv * fl
  if (out) out.floors = lv
  // The window bays (the same counts the windows below use): along the long walls and along the gables
  const ncL = Math.max(1, Math.min(10, Math.floor((w - 1.2) / 2.6)))
  const ncG = Math.max(1, Math.min(6, Math.floor((d - 1.2) / 3.2)))
  // S4: with a facade the windowed houses carry the frame too (the geo bit: the shader draws the facade features, not the window grid), and the
  // style, floors and core ride in the spare bits (facade-rules.ts); the bay pitch is rounded to the 1/32 m the attribute holds so the rules read it back
  // The door bay and window grid must agree on both twins. If the
  // front drops away, use a window instead of a door high above ground.
  const centreBay = Math.floor(ncL / 2)
  const tDoor = (centreBay + .5) / ncL
  const sill = ground[3] * (1 - tDoor) + ground[2] * tDoor
  const doorBay = resort || (!stilted && Math.abs(base + H0 - sill) > .85) ? -1 : centreBay
  const fxp = FX ? packFacade(FX.style, lv, details, FX.core) : null
  const fxFloors = Math.min(FACADE_MAX_FLOORS, lv)
  const pitchL = fxp ? pitchRawOf(w / ncL) / 32 : w / ncL
  const pitchG = fxp ? pitchRawOf(d / ncG) / 32 : d / ncG
  if (G.w && kind !== 'shed' && (!details || fxp)) {
    fac.f = {
      H0, hw, hd,
      pf: pitchL + (fxp ? fxp.pitchAdd : 0),
      pg: pitchG + (fxp ? fxp.pitchAdd : 0),
      code: winCode(fl, -1) + (fxp ? fxp.codeAdd : 0),
      codeF: winCode(fl, doorBay) + (fxp ? fxp.codeAdd : 0),
    }
  }
  const rl = FX ? rulesOf(FX.style, FX.core, lv) : null
  // The window the shader paints over: a shop bay on the ground floor of a core, a window shuttered shut (the same integer hashes the shader uses)
  const painted = (k: number, f: number, pitchRaw: number) => !!rl && ((rl.shop && f === 0 && shopBay(k, pitchRaw, fxFloors)) || (rl.shutters && closedWindow(k, f, pitchRaw, fxFloors)))
  const prL = pitchRawOf(w / ncL)
  const prG = pitchRawOf(d / ncG)
  if (stilted) {
    // Posts at the corners and along the long sides, the floor slab, a stair up to the front
    const post: Rgb = [0.12, 0.08, 0.05]
    const nu = w > 7 ? 3 : 2
    for (let iu = 0; iu < nu; iu++) {
      const u = -hw + 0.25 + ((w - 0.5) * iu) / (nu - 1)
      for (const v of [-hd + 0.25, hd - 0.25]) box(u - 0.14, u + 0.14, -0.8, H0 - 0.25, v - 0.14, v + 0.14, post)
    }
    box(-hw, hw, H0 - 0.25, H0, -hd, hd, style.soffit)
    G.quad(P(-hw, H0 - 0.25, hd), P(-hw, H0 - 0.25, -hd), P(hw, H0 - 0.25, -hd), P(hw, H0 - 0.25, hd), style.soffit)
    G.quad(P(hw * 0.3 - 0.5, gmax - base, hd + 1.6), P(hw * 0.3 + 0.5, gmax - base, hd + 1.6), P(hw * 0.3 + 0.5, H0, hd), P(hw * 0.3 - 0.5, H0, hd), post)
  } else if (lod) box(-hw, hw, -1.2, H0 + lv * fl, -hd, hd, wall, undefined, true)
  else {
    // Layer exposed foundations on hillsides. Darken the foot into the
    // ground with vertex colours. Only tall plinths need a separate cap.
    const hillside = H0 > 1.15
    const capped = hillside && details && (!FX || !G.w)
    const first = G.p.length
    box(-hw - .12, hw + .12, -1.2, H0, -hd - .12, hd + .12, style.plinth, undefined, hillside && !!FX)
    for (let i = first; hillside && i < G.p.length; i += 3) {
      if (G.p[i + 1] >= base) continue
      G.c[i] *= .49
      G.c[i + 1] *= .53
      G.c[i + 2] *= .61
    }
    if (capped) box(-hw - .14, hw + .14, H0 - .2, H0, -hd - .14, hd + .14, [style.plinth[0] * 1.32, style.plinth[1] * 1.24, style.plinth[2] * 1.14])
  }
  if (!lod || stilted) {
    for (let f = 0; f < lv; f++) {
      const timberFloor = timberOn && style.timberKind === 'upper-floors' && (resort ? f >= lv - 2 : f >= 1)
      box(-hw, hw, H0 + f * fl, H0 + (f + 1) * fl, -hd, hd, timberFloor ? timber : wall, undefined, true)
    }
  }
  // Roof
  const o = kind === 'shed' ? Math.min(0.4, style.overhang) : resort ? 1.3 : rf?.kind === 'slate' ? Math.max(style.overhang, 0.6) : style.overhang
  const X0 = -hw - o
  const X1 = hw + o
  const Z0 = -hd - o
  const Z1 = hd + o
  if (shape === 'flat') {
    // Flat roof with a low parapet
    G.quad(P(-hw, wallTop, hd), P(hw, wallTop, hd), P(hw, wallTop, -hd), P(-hw, wallTop, -hd), roofC)
    box(-hw, hw, wallTop, wallTop + 0.45, -hd, hd, wall)
    // A water tank on the roof (India, Arabia)
    if (style.waterTank > 0 && kind !== 'shed' && rnd() < style.waterTank) {
      const tc: Rgb = rnd() < 0.6 ? [0.02, 0.02, 0.025] : [0.75, 0.72, 0.62]
      const tx = hw * 0.45
      const tz = -hd * 0.4
      box(tx - 0.5, tx + 0.5, wallTop, wallTop + 0.6, tz - 0.5, tz + 0.5, style.plinth)
      prism(tx, tz, 0.55, wallTop + 0.6, wallTop + 1.7, tc, tc)
    }
    // A kasbah corner tower: tapered mud walls a storey above the roof, crenels on top (low compounds and long rows too)
    if (style.kasbah > 0 && kind !== 'shed' && lv <= 3 && w * d >= 60 && rnd() < style.kasbah) {
      const t0 = 1.7
      const t1 = 1.35
      const top = wallTop + fl + 0.6
      const tx = -hw + t0
      const tz = -hd + t0
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      for (let k = 0; k < 4; k++) {
        const [a0, b0] = corners[k]
        const [a1, b1] = corners[(k + 1) % 4]
        G.quad(P(tx + a1 * t0, -1.2, tz + b1 * t0), P(tx + a0 * t0, -1.2, tz + b0 * t0), P(tx + a0 * t1, top, tz + b0 * t1), P(tx + a1 * t1, top, tz + b1 * t1), wall)
      }
      G.quad(P(tx - t1, top, tz + t1), P(tx + t1, top, tz + t1), P(tx + t1, top, tz - t1), P(tx - t1, top, tz - t1), roofC)
      for (const [a, b] of corners) {
        const x0 = a < 0 ? tx - t1 : tx + t1 - 0.55
        const z0 = b < 0 ? tz - t1 : tz + t1 - 0.55
        box(x0, x0 + 0.55, top, top + 0.55, z0, z0 + 0.55, wall, wall)
      }
    }
  } else if (shape === 'mansard') {
    // A Paris mansard: a stone cornice, the steep zinc brisis (2.6 m, 0.9 m in), the low zinc
    // top over it, stone dormers along the long sides and chimney stacks on the party walls
    const zinc = roofC
    const zincTop: Rgb = [zinc[0] * 0.82, zinc[1] * 0.82, zinc[2] * 0.82]
    const ins = Math.min(0.9, hw * 0.3, hd * 0.3)
    const mh = 2.6
    const yT = wallTop + 0.3 + mh
    box(-hw - 0.22, hw + 0.22, wallTop, wallTop + 0.3, -hd - 0.22, hd + 0.22, wall, wall)
    const yb = wallTop + 0.3
    G.quad(P(-hw, yb, hd), P(hw, yb, hd), P(hw - ins, yT, hd - ins), P(-hw + ins, yT, hd - ins), zinc)
    G.quad(P(hw, yb, -hd), P(-hw, yb, -hd), P(-hw + ins, yT, -hd + ins), P(hw - ins, yT, -hd + ins), zinc)
    G.quad(P(hw, yb, hd), P(hw, yb, -hd), P(hw - ins, yT, -hd + ins), P(hw - ins, yT, hd - ins), zinc)
    G.quad(P(-hw, yb, -hd), P(-hw, yb, hd), P(-hw + ins, yT, hd - ins), P(-hw + ins, yT, -hd + ins), zinc)
    // The terrasson: a low hip over the top
    const rY = yT + Math.min(1.2, (hd - ins) * 0.25)
    const rx = Math.max(0, hw - hd)
    G.quad(P(-hw + ins, yT, hd - ins), P(hw - ins, yT, hd - ins), P(rx, rY, 0), P(-rx, rY, 0), zincTop)
    G.quad(P(hw - ins, yT, -hd + ins), P(-hw + ins, yT, -hd + ins), P(-rx, rY, 0), P(rx, rY, 0), zincTop)
    G.tri(P(-hw + ins, yT, -hd + ins), P(-hw + ins, yT, hd - ins), P(-rx, rY, 0), zincTop)
    G.tri(P(hw - ins, yT, hd - ins), P(hw - ins, yT, -hd + ins), P(rx, rY, 0), zincTop)
    if (out && rx > 1) out.ridge = [P(-rx, rY, 0) as [number, number, number], P(rx, rY, 0) as [number, number, number]]
    if (details && kind !== 'shed') {
      // Dormers every 3.2 m on both long faces: a stone front with its window, a zinc cap
      const n = Math.max(1, Math.floor((w - 1.5) / 3.2))
      for (let i = 0; i < n; i++) {
        const x = -hw + ((i + 0.5) * w) / n
        for (const sd of [-1, 1]) {
          const zf = sd * (hd - 0.15)
          const zb = sd * (hd - ins - 0.1)
          box(x - 0.55, x + 0.55, yb + 0.25, yb + 1.85, Math.min(zf, zb), Math.max(zf, zb), wall, zinc)
          G.quad(P(x - 0.35, yb + 0.5, zf + sd * 0.02), P(x + 0.35, yb + 0.5, zf + sd * 0.02), P(x + 0.35, yb + 1.55, zf + sd * 0.02), P(x - 0.35, yb + 1.55, zf + sd * 0.02), style.glass)
        }
      }
      // Chimney stacks on the party walls (the short ends), the tall Paris ones
      for (const ex of [-hw + 0.5, hw - 0.5]) box(ex - 0.35, ex + 0.35, yT - 0.5, rY + 1.4, -hd * 0.5, hd * 0.5, style.plinth, style.plinth)
      if (out) out.chimney = P(hw - 0.5, rY + 1.4, 0) as [number, number, number]
      // The wrought-iron balconies: a continuous one on the second floor and under the cornice
      const iron: Rgb = [0.03, 0.035, 0.04]
      for (const f of (FX && balconyFloors(FX.style, FX.core, lv)) || [2, lv - 1]) {
        if (f < 1 || f >= lv) continue
        const y = H0 + f * fl
        for (const sd of [-1, 1]) {
          const z0 = sd * hd
          const z1 = sd * (hd + 0.55)
          box(-hw + 0.3, hw - 0.3, y - 0.1, y, Math.min(z0, z1), Math.max(z0, z1), wall, wall)
          G.quad(P(-hw + 0.3, y, z1), P(hw - 0.3, y, z1), P(hw - 0.3, y + 0.95, z1), P(-hw + 0.3, y + 0.95, z1), iron)
        }
      }
    }
  } else if (shape === 'shed') {
    // A mono-pitch roof: high at the back, low at the front
    const yb = wallTop + d * style.pitch
    const yf = wallTop
    const slope = (yb - yf) / d
    G.quad(P(X0, yf - o * slope, Z1), P(X1, yf - o * slope, Z1), P(X1, yb + o * slope, Z0), P(X0, yb + o * slope, Z0), roofC)
    G.quad(P(X0, yf - o * slope - 0.12, Z1), P(X0, yb + o * slope - 0.12, Z0), P(X1, yb + o * slope - 0.12, Z0), P(X1, yf - o * slope - 0.12, Z1), style.soffit)
    // The side walls up under it, and the back wall above the front's height
    G.tri(P(-hw, yf, hd), P(-hw, yf, -hd), P(-hw, yb, -hd), wall)
    G.tri(P(hw, yf, -hd), P(hw, yf, hd), P(hw, yb, -hd), wall)
    G.quad(P(hw, yf, -hd), P(-hw, yf, -hd), P(-hw, yb, -hd), P(hw, yb, -hd), wall)
  } else {
    const rY = wallTop + hd * pitch
    const eY = rY - (hd + o) * pitch
    if (shape === 'gable') {
      if (rf) {
        slopeWithRidge(G, P(X0, eY, Z1), P(X1, eY, Z1), P(X1, rY, 0), P(X0, rY, 0), roofC, ridgeC)
        slopeWithRidge(G, P(X1, eY, Z0), P(X0, eY, Z0), P(X0, rY, 0), P(X1, rY, 0), roofC, ridgeC)
      } else {
        G.quad(P(X0, eY, Z1), P(X1, eY, Z1), P(X1, rY, 0), P(X0, rY, 0), roofC)
        G.quad(P(X1, eY, Z0), P(X0, eY, Z0), P(X0, rY, 0), P(X1, rY, 0), roofC)
      }
      G.quad(P(X0, eY - 0.18, Z1), P(X0, rY - 0.18, 0), P(X1, rY - 0.18, 0), P(X1, eY - 0.18, Z1), style.soffit)
      G.quad(P(X1, eY - 0.18, Z0), P(X1, rY - 0.18, 0), P(X0, rY - 0.18, 0), P(X0, eY - 0.18, Z0), style.soffit)
      const gableC = style.gable ?? (chalet && !resort ? timber : wall)
      G.tri(P(-hw, wallTop, hd), P(-hw, wallTop, -hd), P(-hw, rY, 0), gableC)
      G.tri(P(hw, wallTop, -hd), P(hw, wallTop, hd), P(hw, rY, 0), gableC)
      if (out) out.ridge = [P(X0, rY, 0) as [number, number, number], P(X1, rY, 0) as [number, number, number]]
      // Epic: a ridge cap along the top
      if (frames) box(X0, X1, rY - 0.08, rY + 0.14, -0.16, 0.16, roofC, roofC)
    } else {
      // Hip: the ridge is shorter than the house by the depth, four slopes
      const rx = Math.max(0, hw - hd)
      if (rf && rx > 0.2) {
        slopeWithRidge(G, P(X0, eY, Z1), P(X1, eY, Z1), P(rx, rY, 0), P(-rx, rY, 0), roofC, ridgeC)
        slopeWithRidge(G, P(X1, eY, Z0), P(X0, eY, Z0), P(-rx, rY, 0), P(rx, rY, 0), roofC, ridgeC)
      } else {
        G.quad(P(X0, eY, Z1), P(X1, eY, Z1), P(rx, rY, 0), P(-rx, rY, 0), roofC)
        G.quad(P(X1, eY, Z0), P(X0, eY, Z0), P(-rx, rY, 0), P(rx, rY, 0), roofC)
      }
      G.tri(P(X0, eY, Z0), P(X0, eY, Z1), P(-rx, rY, 0), roofC)
      G.tri(P(X1, eY, Z1), P(X1, eY, Z0), P(rx, rY, 0), roofC)
      G.quad(P(X0, eY - 0.12, Z1), P(X0, eY - 0.12, Z0), P(X1, eY - 0.12, Z0), P(X1, eY - 0.12, Z1), style.soffit)
      if (out && rx > 1) out.ridge = [P(-rx, rY, 0) as [number, number, number], P(rx, rY, 0) as [number, number, number]]
    }
    if (details && kind !== 'shed') {
      box(w * 0.22, w * 0.22 + 0.7, rY - 1.2, rY + 0.9, d * 0.12, d * 0.12 + 0.7, style.plinth, style.plinth)
      if (out) out.chimney = P(w * 0.22 + 0.35, rY + 0.9, d * 0.12 + 0.35) as [number, number, number]
    }
  }
  // Cape Dutch: a curved white end gable rising above the thatch at each end
  if (style.curvedGables && shape === 'gable' && kind === 'house') {
    const rY = wallTop + hd * pitch
    const outline: Array<[number, number]> = [[-hd, wallTop], [-hd * 0.62, rY - hd * pitch * 0.45], [-hd * 0.5, rY - 0.1], [-hd * 0.28, rY + 0.25], [0, rY + 0.9], [hd * 0.28, rY + 0.25], [hd * 0.5, rY - 0.1], [hd * 0.62, rY - hd * pitch * 0.45], [hd, wallTop]]
    for (const side of [-1, 1]) {
      const x = side * (hw + 0.06)
      for (let k = 1; k < outline.length; k++) {
        const [z0, y0] = outline[k - 1]
        const [z1, y1] = outline[k]
        if (side > 0) G.tri(P(x, wallTop, 0), P(x, y0, z0 * -1), P(x, y1, z1 * -1), wall)
        else G.tri(P(x, wallTop, 0), P(x, y1, z1), P(x, y0, z0), wall)
      }
    }
  }
  // A veranda along the front: a low roof on posts (outback, farms, porches)
  const deep = 2.2
  // Check only the extra strip on local +Z, including its fascia. Keep
  // the surveyed house and its seed when there is no room for a porch.
  if (style.veranda && kind === 'house' && rnd() < style.veranda.share &&
      !input.roads?.hitRect(cx - uz * (hd + deep / 2), cz + ux * (hd + deep / 2),
        ux, uz, hw + .21, deep / 2 + .01, base + H0 - .1, base + H0 + 2.75)) {
    const yIn = H0 + 2.75
    const yOut = H0 + 2.4
    G.quad(P(-hw - 0.2, yOut, hd + deep), P(hw + 0.2, yOut, hd + deep), P(hw + 0.2, yIn, hd), P(-hw - 0.2, yIn, hd), roofC)
    G.quad(P(-hw - 0.2, yIn - 0.1, hd), P(hw + 0.2, yIn - 0.1, hd), P(hw + 0.2, yOut - 0.1, hd + deep), P(-hw - 0.2, yOut - 0.1, hd + deep), style.soffit)
    const posts = Math.max(2, Math.round(w / 2.6) + 1)
    for (let k = 0; k < posts; k++) {
      const u = -hw + (w * k) / (posts - 1)
      box(u - 0.07, u + 0.07, H0 - 0.05, yOut, hd + deep - 0.2, hd + deep - 0.06, style.veranda.post)
    }
    box(-hw - 0.2, hw + 0.2, H0 - 0.1, H0 + 0.05, hd, hd + deep, style.plinth, style.plinth)
  }
  if (!details || kind === 'shed') return true
  // Small cellar lights tucked below the coping. The v2 facade paints
  // these from the same bay coordinates, including on the distant twin.
  if (!stilted && H0 > 1.15 && (!FX || !G.w)) {
    const y = H0 - .95
    const light = (a: number[], b: number[]) => {
      G.quad(P(a[0], y, a[1]), P(b[0], y, b[1]), P(b[0], y + .56, b[1]), P(a[0], y + .56, a[1]), style.glass)
      if (H0 < 2.45 || !input.streetGround) return
      const x = (a[0] + b[0]) * .5, z = (a[1] + b[1]) * .5
      const pos = P(x, 0, z)
      if (!(input.streetGround(pos[0], pos[2]) < base + H0 - 1.8)) return
      const dx = (b[0] - a[0]) * .64, dz = (b[1] - a[1]) * .64
      // Behind the gate, inside the existing coping. Retain the clear
      // upper vent and pick out the lower storey on the exposed side.
      const pane = (u: number, h: number) => P(x + u * dx + Math.sign(dz) * .015,
        H0 - h, z + u * dz - Math.sign(dx) * .015)
      G.quad(pane(-1, 3.16), pane(1, 3.16), pane(1, 1.58), pane(-1, 1.58), style.glass)
    }
    for (let k = 0; k < ncL; k++) {
      const u = (k + .5) * pitchL - hw
      light([u - .42, hd + .14], [u + .42, hd + .14])
      light([u + .42, -hd - .14], [u - .42, -hd - .14])
    }
    for (let k = 0; k < ncG; k++) {
      const u = (k + .5) * pitchG - hd
      light([hw + .14, u + .42], [hw + .14, u - .42])
      light([-hw - .14, u - .42], [-hw - .14, u + .42])
    }
  }
  const e = 0.05
  // Half-timber: floor beams, posts and corner braces on every wall above the ground floor
  if (timberOn && style.timberKind === 'half-timber') {
    const bw = 0.16
    const faceQuad = (face: 'f' | 'b' | 'r' | 'l', u0: number, u1: number, y0: number, y1: number, col: Rgb) => {
      if (face === 'f') G.quad(P(u0, y0, hd + e), P(u1, y0, hd + e), P(u1, y1, hd + e), P(u0, y1, hd + e), col)
      else if (face === 'b') G.quad(P(u1, y0, -hd - e), P(u0, y0, -hd - e), P(u0, y1, -hd - e), P(u1, y1, -hd - e), col)
      else if (face === 'r') G.quad(P(hw + e, y0, u1), P(hw + e, y0, u0), P(hw + e, y1, u0), P(hw + e, y1, u1), col)
      else G.quad(P(-hw - e, y0, u0), P(-hw - e, y0, u1), P(-hw - e, y1, u1), P(-hw - e, y1, u0), col)
    }
    const from = lv > 1 ? 1 : 0
    for (const face of ['f', 'b', 'r', 'l'] as const) {
      const half = face === 'f' || face === 'b' ? hw : hd
      for (let f = from; f < lv; f++) {
        const y0 = H0 + f * fl
        faceQuad(face, -half, half, y0, y0 + bw, timber)
        const posts = Math.max(2, Math.round((2 * half) / 1.7))
        for (let k = 0; k <= posts; k++) {
          const u = -half + (2 * half * k) / posts
          faceQuad(face, u - bw / 2, u + bw / 2, y0, y0 + fl, timber)
        }
      }
      faceQuad(face, -half, half, wallTop - bw, wallTop, timber)
    }
  }
  const trim = input.trim ?? G
  const joinery = streetJoinery(G, style, input, P)
  if (!stilted) joinery?.cellar(H0)
  // Windows (and shutters where the style has them) on the long walls and the gables
  const win = (face: Face, u: number, y0: number, tag: typeof GLASS_QUAD | typeof ATTIC_QUAD = GLASS_QUAD) => {
    const ww = 0.5
    const wh = 1.25
    const leaves = !rl?.shutters && (face === 'l' || face === 'r' || !shutter) && (shutter !== null || style.id === 'franche-comte')
    const dressed = tag === GLASS_QUAD && joinery?.window(face, u, y0, leaves)
    if (face === 'f' || face === 'b') {
      const zz = face === 'f' ? hd + e * 1.6 : -hd - e * 1.6
      const s = face === 'f' ? 1 : -1
      if (frames && !dressed) {
        // A frame proud of the wall around the glass, and a sill
        const fz = zz - e * 0.6 * s
        trim.quad(P(u - (ww + 0.09) * s, y0 - 0.09, fz), P(u + (ww + 0.09) * s, y0 - 0.09, fz), P(u + (ww + 0.09) * s, y0 + wh + 0.09, fz), P(u - (ww + 0.09) * s, y0 + wh + 0.09, fz), FRAME)
        box(u - ww - 0.14, u + ww + 0.14, y0 - 0.16, y0 - 0.06, face === 'f' ? hd : -hd - 0.16, face === 'f' ? hd + 0.16 : -hd, style.plinth, style.plinth, false, trim)
      }
      G.quad(P(u - ww * s, y0, zz), P(u + ww * s, y0, zz), P(u + ww * s, y0 + wh, zz), P(u - ww * s, y0 + wh, zz), style.glass, G.w ? tag : undefined)
      if (shutter && !resort && !rl?.shutters) {
        G.quad(P(u - (ww + 0.48) * s, y0, zz), P(u - (ww + 0.04) * s, y0, zz), P(u - (ww + 0.04) * s, y0 + wh, zz), P(u - (ww + 0.48) * s, y0 + wh, zz), shutter, G.w ? SHUTTER_QUAD : undefined)
        G.quad(P(u + (ww + 0.04) * s, y0, zz), P(u + (ww + 0.48) * s, y0, zz), P(u + (ww + 0.48) * s, y0 + wh, zz), P(u + (ww + 0.04) * s, y0 + wh, zz), shutter, G.w ? SHUTTER_QUAD : undefined)
      }
    } else {
      const xx = face === 'r' ? hw + e * 1.6 : -hw - e * 1.6
      const s = face === 'r' ? 1 : -1
      if (frames && !dressed) {
        const fx = xx - e * 0.6 * s
        trim.quad(P(fx, y0 - 0.09, u + (ww + 0.09) * s), P(fx, y0 - 0.09, u - (ww + 0.09) * s), P(fx, y0 + wh + 0.09, u - (ww + 0.09) * s), P(fx, y0 + wh + 0.09, u + (ww + 0.09) * s), FRAME)
      }
      // A street can run along the ridge. Keep the end windows dressed
      // on approach even when the detailed joinery faces the long wall.
      if (joinery && !dressed && leaves && style.id === 'franche-comte' && tag === GLASS_QUAD && hd - Math.abs(u) > 1.05) {
        const paint = shutter ?? style.shutters[0]
        for (const side of [-1, 1]) {
          const a = u + (side * .77 + .21) * s
          const b = u + (side * .77 - .21) * s
          G.quad(P(xx, y0, a), P(xx, y0, b), P(xx, y0 + wh, b), P(xx, y0 + wh, a), paint, G.w ? SHUTTER_QUAD : undefined)
        }
      }
      G.quad(P(xx, y0, u + ww * s), P(xx, y0, u - ww * s), P(xx, y0 + wh, u - ww * s), P(xx, y0 + wh, u + ww * s), style.glass, G.w ? tag : undefined)
    }
  }
  for (let f = 0; f < lv; f++) {
    const y0 = H0 + f * fl + 0.85
    for (let k = 0; k < ncL; k++) {
      const u = -hw + (w / ncL) * (k + 0.5)
      if (f === 0 && k === doorBay) {
        G.quad(P(u - 0.55, H0, hd + 0.08), P(u + 0.55, H0, hd + 0.08), P(u + 0.55, H0 + 2.15, hd + 0.08), P(u - 0.55, H0 + 2.15, hd + 0.08), style.door, G.w ? DOOR_QUAD : undefined)
      } else if (!painted(k, f, prL)) win('f', u, y0)
      if (!painted(k, f, prL)) win('b', u, y0)
    }
    for (let k = 0; k < ncG; k++) {
      const u = -hd + (d / ncG) * (k + 0.5)
      if (painted(k, f, prG)) continue
      win('r', u, y0)
      win('l', u, y0)
    }
  }
  // A shallow gable cannot contain a full attic window under its soffit.
  if (shape === 'gable' && kind === 'house' && (hd - .5) * pitch > 1.94) {
    win('r', 0, wallTop + 0.5, ATTIC_QUAD)
    win('l', 0, wallTop + 0.5, ATTIC_QUAD)
  }
  // Balconies: one on chalets, one per floor on resort blocks
  if (style.balconies && shape !== 'mansard') {
    const balcony = (y: number, deep: number) => {
      if (input.roads?.hitRect(cx - uz * (hd + deep / 2), cz + ux * (hd + deep / 2),
        ux, uz, hw - .2, deep / 2, base + y - .14, base + y + .95)) return
      box(-hw + 0.2, hw - 0.2, y - 0.14, y, hd, hd + deep, timber, timber)
      if (style.id === 'spain-med' && joinery?.front === 'f') {
        // Keep a view through the gallery, including when riding past at an angle.
        const iron: Rgb = [.034, .047, .044]
        const z = hd + deep
        const a = hw - .2
        const posts = Math.min(14, Math.max(3, Math.round(2 * a / .78)))
        const bar = (x0: number, x1: number, bottom: number, top: number) =>
          G.quad(P(x0, bottom, z), P(x1, bottom, z), P(x1, top, z), P(x0, top, z), iron)
        bar(-a, a, y + .86, y + .95)
        bar(-a, a, y + .1, y + .15)
        for (let k = 0; k <= posts; k++) {
          const x = (.5 - k / posts) * (2 * a - .075)
          bar(x - .0375, x + .0375, y, y + .86)
        }
        for (const x of [-a, a]) {
          G.quad(P(x, y + .86, hd), P(x, y + .86, z), P(x, y + .95, z), P(x, y + .95, hd), iron)
        }
      } else {
        box(-hw + 0.2, hw - 0.2, y, y + 0.95, hd + deep - 0.08, hd + deep, timber)
      }
    }
    if (kind === 'house' && lv >= 2) balcony(H0 + fl, 1.25)
    if (resort) for (let f = 1; f < Math.min(lv, 8); f++) balcony(H0 + f * fl, 1.5)
  }
  return true
}

/** The rectangle's corners and centre, for the ground heights and the road check */
export function rectProbes(rect: Rect): Array<[number, number]> {
  const { cx, cz, w, d, ux, uz } = rect
  const out: Array<[number, number]> = []
  for (const [a, b] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [0, 0], [0, -0.5], [0, 0.5], [-0.5, 0], [0.5, 0]]) {
    out.push([cx + a * w * ux - b * d * uz, cz + a * w * uz + b * d * ux])
  }
  return out
}

/** Our drawn road: half-width of the asphalt and the shoulder beside it (road-mesh.ts) */
export const ROUTE_HALF_M = 3.0
export const ROUTE_SHOULDER_M = 0.9
/** Building walls stand this far from our centre line: the asphalt, the shoulder and 2 m more */
export const BUILDING_CLEAR_M = ROUTE_HALF_M + ROUTE_SHOULDER_M + 2
/** A footprint is moved at most this far to clear our road (a narrow street), else dropped */
export const BUILDING_MAX_PUSH_M = 4.5

/**
 * A real footprint in a narrow street can stand closer to the centre line than our drawn road
 * is wide: nudge it straight away from the road (at most `maxPush` metres) until every probe
 * clears `clear`. Null when it can't clear (it would sit on the road)
 */
export function nudgeOffRoad(
  rect: Rect,
  probes: (r: Rect) => Array<[number, number]>,
  distance: (x: number, z: number) => { d: number; x: number; z: number },
  clear = BUILDING_CLEAR_M,
  maxPush = BUILDING_MAX_PUSH_M,
): Rect | null {
  let r = rect
  let pushed = 0
  for (let k = 0; k < 6; k++) {
    let worst: { d: number; x: number; z: number; px: number; pz: number } | null = null
    for (const [px, pz] of probes(r)) {
      const n = distance(px, pz)
      if (n.d < clear && (!worst || n.d < worst.d)) worst = { ...n, px, pz }
    }
    if (!worst) return r
    const need = clear - worst.d + 0.05
    if (pushed + need > maxPush) return null
    const ax = worst.px - worst.x
    const az = worst.pz - worst.z
    const len = Math.hypot(ax, az) || 1
    r = { ...r, cx: r.cx + (ax / len) * need, cz: r.cz + (az / len) * need }
    pushed += need
  }
  return null
}

/** The four corners of a rectangle, x-z */
export function rectCorners(r: Rect): Array<[number, number]> {
  const hw = r.w / 2
  const hd = r.d / 2
  const vx = -r.uz
  const vz = r.ux
  return [
    [r.cx + r.ux * hw + vx * hd, r.cz + r.uz * hw + vz * hd],
    [r.cx - r.ux * hw + vx * hd, r.cz - r.uz * hw + vz * hd],
    [r.cx - r.ux * hw - vx * hd, r.cz - r.uz * hw - vz * hd],
    [r.cx + r.ux * hw - vx * hd, r.cz + r.uz * hw - vz * hd],
  ]
}

/**
 * How deep two rectangles cut into each other, metres (separating axes: the smallest overlap
 * of their projections on the four edge directions); 0 when apart or just touching
 */
export function rectPenetration(a: Rect, b: Rect): number {
  const ca = rectCorners(a)
  const cb = rectCorners(b)
  let least = Infinity
  for (const [ax, az] of [[a.ux, a.uz], [-a.uz, a.ux], [b.ux, b.uz], [-b.uz, b.ux]]) {
    let a0 = Infinity
    let a1 = -Infinity
    let b0 = Infinity
    let b1 = -Infinity
    for (const [x, z] of ca) { const p = x * ax + z * az; a0 = Math.min(a0, p); a1 = Math.max(a1, p) }
    for (const [x, z] of cb) { const p = x * ax + z * az; b0 = Math.min(b0, p); b1 = Math.max(b1, p) }
    const o = Math.min(a1, b1) - Math.max(a0, b0)
    if (o <= 0) return 0
    least = Math.min(least, o)
  }
  return least
}

/** Houses may share a wall (terraces) but not cut into each other deeper than this */
export const HOUSE_OVERLAP_M = 0.4

/**
 * A footprint that clears the houses already standing (founder, 2026-10-07: "houses are
 * sometimes colliding"): as is, or shrunk about its centre (85 %, then 70 %), else null
 */
export function clearOfHouses(rect: Rect, near: readonly Rect[]): Rect | null {
  for (const k of [1, 0.85, 0.7]) {
    const r = k === 1 ? rect : { ...rect, w: rect.w * k, d: rect.d * k }
    if (r.w < 3 || r.d < 3) return null
    if (near.every((o) => rectPenetration(r, o) <= HOUSE_OVERLAP_M)) return r
  }
  return null
}

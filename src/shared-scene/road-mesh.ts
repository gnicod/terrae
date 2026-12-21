// The road builder for the roads that stay geometry: our route (with its ivory edge lines)
// and side-road bridge decks. A crowned surface, shoulders, skirts down into the cut, centre
// dashes. The asphalt's grain and tone come from the shared road shader (road-material.ts);
// every other side road is painted into the terrain (road-paint.ts). At a junction mouth our
// shoulder, skirt and edge line open, and the shoulder lies level where the lifted mouth ground meets it.

import * as THREE from 'three'
import type { RoadSection } from '../shared/road-section'
import { roundRoadRows, rowDirection } from './road-curves'
import { bendOffset, bendReach, fitBendRows } from '../shared/road-bend'
import { indexAt, tangentAt, trackAt, type Track } from '../shared/route-track'
import { hasDashes, isUnpavedId, reviewSurface, surfaceIdAt } from '../shared/surface'
import { STRIPE_LEN, STRIPE_W, stripeOffsets } from '../shared/zebras'

/** The course edge on a light road: weathered ivory */
export const COURSE_EDGE = new THREE.Color('#fff5dc')

export interface StripBuf {
  p: number[]
  c: number[]
  i: number[]
  /** Per vertex for the surface look (road-material.ts): lateral metres, metres along, half width (< 0: not the carriageway) */
  r: number[]
  /** Per vertex surface id (lib/world3d/surface.ts) */
  sf: number[]
}

export const newBuf = (): StripBuf => ({ p: [], c: [], i: [], r: [], sf: [] })

export interface RoadLook {
  /** Half of the asphalt, metres */
  half: number
  /** Optional visual cross-section. The centre line always stays on the Track. */
  section?: (s: number) => RoadSection
  asphalt: THREE.Color
  /** Draw continuous course edge paint */
  edgeLines: boolean
  dashes: boolean
  /** One continuous centre stripe between trimmed junction mouths. */
  solidCentre?: boolean
  /** Shoulder, skirt and edge line left out here (a side road joins): side 1 = right of travel */
  open?: (s: number, side: 1 | -1) => boolean
  /** 0..1: the shoulder lies level with the asphalt edge here (the lifted ground of a mouth meets it) */
  flat?: (s: number, side: 1 | -1) => number
  /** No dashes this close to the ends (junctions) */
  dashFreeStart?: number
  dashFreeEnd?: number
  /** Lift of the whole surface */
  lift?: number
  /** No skirt here: a bridge deck (the deck slab draws its own sides) */
  noSkirt?: (s: number) => boolean
  /** Pedestrian crossings (metres along the road): zebra stripes, no centre dash beside them */
  zebras?: number[]
  /** Surface id along the road (lib/world3d/surface.ts); our route defaults to the review override (?w3dsurface=), asphalt without one */
  surface?: (s: number) => number
  /** Ranges (metres along) with no edge lines or dashes: a level crossing's panel lies there (rows on their ends) */
  lineGaps?: Array<[number, number]>
  /** The verge beside an unpaved stretch (the biome's grass); the European green-brown when unset */
  verge?: THREE.Color
  /** Shoulder colour (the biome's: red laterite in the tropics and the savanna); the grey kerb when unset */
  shoulder?: THREE.Color
  /** Foot of retaining walls on steep mapped terrain, in world metres. */
  supportY?: (x: number, z: number) => number
  /** A sloping earth fill on a raised open-world road. */
  embankment?: THREE.Color
  /** A drainage channel along a built-up stretch. */
  drainage?: (s: number) => boolean
  /** Centre dash colour (default DASH white; the Americas paint it yellow, road-markings.ts) */
  dash?: THREE.Color
  /** Optional colour override for the edge lines */
  edgeLine?: THREE.Color
}

export const SHOULDER = new THREE.Color('#cdc6b8')
/** Zebra stripes: road-marking white, a touch under the dashes so they never glare */
export const ZEBRA = new THREE.Color('#e9e8e2')
/** The verge beside an unpaved stretch (the gravel and path looks fray into this green-brown) */
export const VERGE = new THREE.Color().setRGB(0.19, 0.23, 0.09)
const IRON = new THREE.Color('#474448')
const BAR = new THREE.Color('#82796c')
const SKIRT = new THREE.Color('#a69d8a')
export const DASH = new THREE.Color('#f4f3ef')
const SHOULDER_W = 0.9
const SKIRT_W = 0.5
export const FILL_WIDTH = 4.5
export const FILL_DROP = 3
/** Asphalt edge and crown heights over the centre-line height; a level shoulder's outer edge */
const EDGE_Y = 0.05
const CROWN_Y = 0.07
const SHOULDER_OUT_Y = -0.02
const SHOULDER_LEVEL_Y = 0.05
/** Centre dashes: 4 m on, 8 m off, from the start of the road */
const DASH_ON_M = 4
const DASH_PERIOD_M = 12

/**
 * Height of our road's surface over its centre-line height at `l` metres from the centre: the
 * crown, the asphalt edge, the shoulder down to its outer edge (a junction's level shoulder aside)
 */
export function roadProfileY(l: number, half: number): number {
  const a = Math.abs(l)
  if (a <= half) return CROWN_Y + ((EDGE_Y - CROWN_Y) * a) / half
  if (a <= half + SHOULDER_W) return EDGE_Y + ((SHOULDER_OUT_Y - EDGE_Y) * (a - half)) / SHOULDER_W
  return SHOULDER_OUT_Y
}

/** Rows: up to 12 m on straight steady grades, subdivided whenever the road turns horizontally or curves vertically (>3 mm sag) */
export function roadRows(track: Track, from = 0, to = track.n - 1, straightM = 12, turn = 0.018): number[] {
  const rows: number[] = [from]
  let lastHead = Math.atan2(...tangentAt(track, track.s[from]))
  const segGrade = (k: number) => {
    const j = Math.min(track.n - 1, k + 1)
    const i = Math.max(0, j - 1)
    const ds = track.s[j] - track.s[i]
    return ds > 1e-6 ? (track.y[j] - track.y[i]) / ds : 0
  }
  let lastGrade = segGrade(from)
  for (let i = from + 1; i < to; i++) {
    const head = Math.atan2(...tangentAt(track, track.s[i]))
    let dh = Math.abs(head - lastHead)
    if (dh > Math.PI) dh = 2 * Math.PI - dh
    const lastIdx = rows[rows.length - 1]
    const g = segGrade(i)
    let sag = 0
    let lateral = 0
    const nextIdx = Math.min(to, i + 1)
    const span = track.s[nextIdx] - track.s[lastIdx]
    if (span > 1e-6) {
      const y0 = track.y[lastIdx]
      const dy = track.y[nextIdx] - y0
      for (let q = lastIdx + 1; q <= i; q++) {
        const t = (track.s[q] - track.s[lastIdx]) / span
        const chordY = y0 + dy * t
        const dx = track.x[q] - track.x[lastIdx] - (track.x[nextIdx] - track.x[lastIdx]) * t
        const dz = track.z[q] - track.z[lastIdx] - (track.z[nextIdx] - track.z[lastIdx]) * t
        lateral = Math.max(lateral, dx * dx + dz * dz)
        sag = Math.max(sag, Math.abs(track.y[q] - chordY))
      }
    }
    if (track.s[i] - track.s[lastIdx] >= straightM || dh > turn || Math.abs(g - lastGrade) > 0.004 || sag > 0.003 || lateral > 0.04 ** 2) {
      rows.push(i)
      lastHead = head
      lastGrade = g
    }
  }
  if (to > from) rows.push(to)
  return rows
}

/** Row positions (metres along) from sample rows, merged with extra positions inside [from, to], sorted, deduplicated */
export function rowPositions(track: Track, rows: number[], extra: number[] = []): number[] {
  const s0 = track.s[rows[0]]
  const s1 = track.s[rows[rows.length - 1]]
  const all = rows.map((i) => track.s[i]).concat(extra.filter((s) => s > s0 && s < s1)).sort((a, b) => a - b)
  const out: number[] = []
  for (const s of all) if (!out.length || s - out[out.length - 1] > 0.05) out.push(s)
  return out
}

/** The strips of one stretch of road (rows are positions along the track, metres) into base and overlay buffers */
export function addRoadStrips(base: StripBuf, over: StripBuf, track: Track, samples: number[], look: RoadLook): void {
  // A retraced road has no bisector at its tip. End both arms at the
  // same station with their own normal, without twisting the strip.
  let start = 0
  if (look.supportY) for (let r = 1; r + 1 < samples.length; r++) {
    const i = indexAt(track, samples[r])
    if (i < 1 || Math.abs(track.s[i] - samples[r]) > 1e-5) continue
    const ax = track.x[i] - track.x[i - 1], az = track.z[i] - track.z[i - 1]
    const bx = track.x[i + 1] - track.x[i], bz = track.z[i + 1] - track.z[i]
    const dot = ax * bx + az * bz
    if (dot >= 0 || Math.abs(ax * bz - az * bx) > -.001 * dot) continue
    addRoadRun(base, over, track, samples.slice(start, r + 1), look)
    start = r
  }
  addRoadRun(base, over, track, start ? samples.slice(start) : samples, look)
}

function addRoadRun(base: StripBuf, over: StripBuf, track: Track, samples: number[], look: RoadLook): void {
  const h = look.half
  const lift = look.lift ?? 0
  const sample = (s: number) => {
    const p = trackAt(track, s)
    const i = indexAt(track, s)
    // Mapped roads can turn tighter than the pavement. Keep the authored
    // junction rims and bridge decks at their exact original width.
    const live = !!look.supportY && !look.noSkirt?.(s)
    const left = live ? bendReach(track, s, i, -1) : Infinity
    const right = live ? bendReach(track, s, i, 1) : Infinity
    const [tx, tz] = tangentAt(track, s, Math.min(left, right) < 5 ? 4 : 6)
    return { s, x: p.x, y: p.y, z: p.z, lx: -tz, lz: tx, half: h, slope: 0, left, right }
  }
  const frames = roundRoadRows(samples.map(sample), (a, p, tx, tz) => {
    const i = indexAt(track, p.s)
    const left = look.supportY ? bendReach(track, p.s, i, -1) : a.left
    const right = look.supportY ? bendReach(track, p.s, i, 1) : a.right
    return { ...p, lx: -tz, lz: tx, half: a.half, slope: a.slope, left, right }
  },
    (a, b) => {
      const mid = (a.s + b.s) / 2
      return !look.noSkirt?.(mid) && !look.open?.(mid, 1) && !look.open?.(mid, -1) &&
        !look.lineGaps?.some(([start, end]) => a.s < end && b.s > start)
    },
    f => ({ tx: f.lz, tz: -f.lx }))
  // Curvature subdivision creates new rows between the anchor stations.
  if (look.section) for (const f of frames) Object.assign(f, look.section(f.s))
  if (look.supportY) {
    // At a near-reversal a longer chord can pull the tangent backwards
    // over the shorter one. The unit bisector still faces both chords.
    for (let i = 0; i < frames.length; i++) {
      const a = frames[i - 1], f = frames[i], b = frames[i + 1]
      if ((a && (f.x - a.x) * f.lz <= (f.z - a.z) * f.lx) || (b && (b.x - f.x) * f.lz <= (b.z - f.z) * f.lx)) {
        const { tx, tz } = rowDirection(frames, i)
        f.lx = -tz
        f.lz = tx
      }
    }
    fitBendRows(frames)
  }
  const rows = frames.map(f => f.s)
  const fr = new Map(frames.map(f => [f.s, f]))
  // Paint endpoints can fall between rows. Interpolate the actual mesh
  // there so a dash stays on the crown through the whole bend.
  const frameAt = (s: number) => {
    const exact = fr.get(s)
    if (exact) return exact
    let lo = 0
    let hi = frames.length - 1
    if (s < rows[lo] || s > rows[hi]) return { ...sample(s), ...look.section?.(s) }
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (rows[mid] <= s) lo = mid
      else hi = mid
    }
    const a = frames[lo]
    const b = frames[hi]
    const t = (s - a.s) / (b.s - a.s)
    const mix = (x: number, y: number) => x + (y - x) * t
    return { s, x: mix(a.x, b.x), y: mix(a.y, b.y), z: mix(a.z, b.z), lx: mix(a.lx, b.lx), lz: mix(a.lz, b.lz), half: mix(a.half, b.half), slope: mix(a.slope, b.slope),
      left: mix(Math.min(6, a.left), Math.min(6, b.left)), right: mix(Math.min(6, a.right), Math.min(6, b.right)) }
  }
  type F = (s: number, half: number) => number
  const surf = look.surface ?? (look.edgeLines ? (s: number) => surfaceIdAt(s, reviewSurface()) : () => 0)
  const strip = (buf: StripBuf, o0: F, o1: F, y0: F, y1: F, colour: THREE.Color | ((s: number) => THREE.Color), list: number[], carriage = false, margin = false) => {
    if (list.length < 2) return
    const first = buf.p.length / 3
    list.forEach((s, r) => {
      const f = frameAt(s)
      const oa = o0(s, f.half)
      const ob = o1(s, f.half)
      const reach = oa + ob < 0 ? f.left : f.right
      const a = bendOffset(oa, reach, f.half, SHOULDER_W + SKIRT_W)
      const b = bendOffset(ob, reach, f.half, SHOULDER_W + SKIRT_W)
      buf.p.push(f.x + f.lx * a, f.y + y0(s, f.half) + lift + a * f.slope, f.z + f.lz * a, f.x + f.lx * b, f.y + y1(s, f.half) + lift + b * f.slope, f.z + f.lz * b)
      const color = typeof colour === 'function' ? colour(s) : colour
      const wear = buf === over && colour !== IRON && colour !== BAR
        ? 0.82 + 0.16 * Math.sin(s * 0.68 + a) * Math.sin(s * 1.83) : 1
      buf.c.push(color.r * wear, color.g * wear, color.b * wear, color.r * wear, color.g * wear, color.b * wear)
      const width = Math.min(f.half, reach * .8)
      const hw = carriage ? width : margin ? -2 - width : -1
      buf.r.push(a, s, hw, b, s, hw)
      const id = surf(s)
      buf.sf.push(id, id)
      if (r) {
        const q = first + (r - 1) * 2
        buf.i.push(q, q + 1, q + 2, q + 1, q + 3, q + 2)
      }
    })
  }
  const k = (v: number): F => () => v
  const edge = (side: number, extra = 0): F => (_, half) => side * (half + extra)
  /** Rows split where the shoulder on `side` opens for a junction */
  const runs = (side: 1 | -1, skirt = false): number[][] => {
    if (!look.open && !(skirt && look.noSkirt)) return [rows]
    const out: number[][] = []
    let cur: number[] = []
    for (let i = 1; i < rows.length; i++) {
      // The exact mouth ends belong to their adjoining kerbs. An opening
      // narrower than the row spacing can have no interior vertex at all.
      const mid = (rows[i - 1] + rows[i]) / 2
      if (look.open?.(mid, side) || (skirt && look.noSkirt?.(mid))) {
        if (cur.length >= 2) out.push(cur)
        cur = []
      } else {
        if (!cur.length) cur.push(rows[i - 1])
        cur.push(rows[i])
      }
    }
    if (cur.length >= 2) out.push(cur)
    return out
  }
  const outY = (side: 1 | -1): F => (s) => {
    const w = look.flat ? look.flat(s, side) : 0
    return SHOULDER_OUT_Y + (SHOULDER_LEVEL_Y - SHOULDER_OUT_Y) * w
  }
  strip(base, edge(-1), k(0), k(EDGE_Y), k(CROWN_Y), look.asphalt, rows, true)
  strip(base, k(0), edge(1), k(CROWN_Y), k(EDGE_Y), look.asphalt, rows, true)
  // Beside an unpaved stretch the shoulder is an earthy verge, not a kerb
  const kerb = look.shoulder ?? SHOULDER
  const verge = look.verge ?? VERGE
  const shoulder = (s: number) => (isUnpavedId(surf(s)) ? verge : kerb)
  const skirtW = look.embankment ? FILL_WIDTH : SKIRT_W
  const bottom = (side: number): F => {
    const ground = look.supportY
    if (!ground) return k(look.embankment ? SHOULDER_OUT_Y - FILL_DROP : -1.5)
    return (s, half) => {
      // Only called on closed shoulders outside bridge spans. On stacked
      // switchbacks the downhill toe can lie far below the short skirt.
      const f = frameAt(s)
      const off = bendOffset(side * (half + SHOULDER_W + skirtW), side < 0 ? f.left : f.right, half, SHOULDER_W + skirtW)
      const y = ground(f.x + f.lx * off, f.z + f.lz * off)
      return Math.min(-1.5, y - f.y - off * f.slope - 0.75)
    }
  }
  const outL = outY(-1)
  const outR = outY(1)
  for (const run of runs(-1)) strip(base, edge(-1, SHOULDER_W), edge(-1), outL, k(EDGE_Y), shoulder, run, false, true)
  for (const run of runs(-1, true)) strip(base, edge(-1, SHOULDER_W + skirtW), edge(-1, SHOULDER_W), bottom(-1), outL, look.embankment ?? SKIRT, run)
  for (const run of runs(1)) strip(base, edge(1), edge(1, SHOULDER_W), k(EDGE_Y), outR, shoulder, run, false, true)
  for (const run of runs(1, true)) strip(base, edge(1, SHOULDER_W), edge(1, SHOULDER_W + skirtW), outR, bottom(1), look.embankment ?? SKIRT, run)
  const gaps = look.lineGaps ?? []
  const inGap = (s: number) => gaps.some(([a, b]) => s > a + 1e-3 && s < b - 1e-3)
  /** A run cut where a level crossing's panel lies: the segments between rows whose middle is in a gap are left out */
  const noGaps = (run: number[]): number[][] => {
    if (!gaps.length) return [run]
    const out: number[][] = []
    let cur: number[] = []
    for (let r = 0; r + 1 < run.length; r++) {
      if (inGap((run[r] + run[r + 1]) / 2)) {
        if (cur.length >= 2) out.push(cur)
        cur = []
        continue
      }
      if (!cur.length) cur.push(run[r])
      cur.push(run[r + 1])
    }
    if (cur.length >= 2) out.push(cur)
    return out
  }
  if (look.edgeLines) {
    // Ivory paint follows the asphalt. Like real edge
    // lines they stop at a junction mouth: they break where the shoulder opens for a side road
    for (const run of runs(-1)) for (const part of noGaps(run)) strip(over, edge(-1, -0.18), edge(-1, -0.3), k(0.08), k(0.08), look.edgeLine ?? COURSE_EDGE, part)
    for (const run of runs(1)) for (const part of noGaps(run)) strip(over, edge(1, -0.3), edge(1, -0.18), k(0.08), k(0.08), look.edgeLine ?? COURSE_EDGE, part)
  }
  if (look.drainage && rows.length) {
    // Set the cast-iron cover and slats directly on the sloping shoulder.
    // They share the paint buffer and add no draw calls. Only the half of
    // the road with the drain needs an uninterrupted kerb.
    for (let s = Math.ceil(rows[0] / 36) * 36; s < rows[rows.length - 1]; s += 36) {
      if (!look.drainage(s) || surf(s) !== 0 || s < 3 || s > track.total - 3) continue
      const side = (s / 36) % 2 ? 1 : -1
      if ([-1, 0, 1].some(d => look.open?.(s + d, side) || look.noSkirt?.(s + d) || inGap(s + d))) continue
      const grate = (width: number, along: number, length: number, ink: THREE.Color, rise: number) => {
        const a = 0.38 - side * width / 2
        const b = 0.38 + side * width / 2
        const at = (offset: number): F => s => EDGE_Y + (outY(side)(s, h) - EDGE_Y) * offset / SHOULDER_W + rise
        strip(over, edge(side, a), edge(side, b), at(a), at(b), ink, [along - length / 2, along + length / 2])
      }
      grate(0.44, s, 0.72, IRON, 0.012)
      for (let i = -3; i <= 3; i++) grate(0.39, s + i * 0.1, 0.038, BAR, 0.018)
    }
  }
  if (look.solidCentre) {
    strip(over, k(-.07), k(.07), k(.09), k(.09), look.dash ?? DASH, rows)
  } else if (look.dashes) {
    const s0 = rows[0]
    const s1 = rows[rows.length - 1]
    const free0 = look.dashFreeStart ?? 0
    const free1 = track.total - (look.dashFreeEnd ?? 0)
    let cursor = 0
    // Dashes start in this stretch (one stretch draws each dash, even across a stretch end)
    for (let a = Math.ceil(s0 / DASH_PERIOD_M) * DASH_PERIOD_M; a < s1; a += DASH_PERIOD_M) {
      if (a < free0 || a + DASH_ON_M > free1 || !hasDashes(surf(a))) continue
      const centre = frameAt(a + DASH_ON_M / 2)
      if (Math.min(centre.half, centre.left * .8, centre.right * .8) < 2.6) continue
      if (look.zebras && look.zebras.some((zs) => a + DASH_ON_M > zs - ZEBRA_CLEAR_M && a < zs + ZEBRA_CLEAR_M)) continue
      if (gaps.some(([g0, g1]) => a + DASH_ON_M > g0 && a < g1)) continue
      // A four-metre dash follows the same bend as the asphalt below it.
      while (cursor < rows.length && rows[cursor] <= a) cursor++
      const dash = [a]
      while (cursor < rows.length && rows[cursor] < a + DASH_ON_M) dash.push(rows[cursor++])
      dash.push(a + DASH_ON_M)
      strip(over, k(-0.06), k(0.06), k(0.09), k(0.09), look.dash ?? DASH, dash)
    }
  }
  // Zebras in this stretch (the stretch holding a zebra's middle draws it whole)
  for (const zs of look.zebras ?? []) {
    if (zs < rows[0] || zs >= rows[rows.length - 1]) continue
    if (!hasDashes(surf(zs))) continue
    for (const o of stripeOffsets(frameAt(zs).half)) strip(over, k(o - STRIPE_W / 2), k(o + STRIPE_W / 2), k(0.09), k(0.09), ZEBRA, [zs - STRIPE_LEN / 2, zs, zs + STRIPE_LEN / 2])
  }
}

/** No centre dash this close to a zebra's middle */
const ZEBRA_CLEAR_M = 6

/** Buffers into a mesh */
export function stripMesh(buf: StripBuf, mat: THREE.Material): THREE.Mesh | null {
  if (!buf.i.length) return null
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(buf.p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(buf.c, 3))
  if (buf.r.length === buf.p.length) g.setAttribute('aRoad', new THREE.Float32BufferAttribute(buf.r, 3))
  if (buf.sf.length * 3 === buf.p.length) g.setAttribute('aSurf', new THREE.Float32BufferAttribute(buf.sf, 1))
  g.setIndex(buf.i)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  const mesh = new THREE.Mesh(g, mat)
  // The road itself (and its paint): on the road by design (clearance-sweep.ts)
  mesh.userData.roadOk = true
  return mesh
}

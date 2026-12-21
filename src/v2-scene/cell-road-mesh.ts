// World v2 road strips of one cell (job J5): a crowned carriageway, shoulders and skirts for every way
// that touches the cell, one merged mesh, one shared material (road-material.ts roadShading).
//
// The cross-section, colours and attributes are v1's (components/world3d/road-mesh.ts addRoadStrips:
// crown 0.07, edge 0.05, shoulder 0.9 m down to -0.02, skirt 0.5 m down to -1.5, `aRoad`/`aSurf` for the
// shader); that file is bound to the route Track, so the rules are copied, not imported. Rows follow the
// J4 profile samples (the terrain's road rows hang from the same samples, so ground and strip agree).
//
// Clipping: a way is cut at the cell border by the border line itself. A row on the border has its
// vertices where each offset line of the road band meets the line, computed from the cut segment's own two
// stations and the border value both cells hold bit for bit, so neighbours cut a road at identical
// vertices. Other rows are clamped into the cell, so nothing pokes across a border.
//
// Junctions (simplified from lib/world3d/junction-ground.ts, which is bound to the route): where a way
// ends on another's side its strip stops at the other's edge and the other's shoulder and skirt open on
// that side; where two ways cross both open. No magenta edge line (the route overlay is J6/J7).
import { nightOff } from './night-flag'
import { engineDebug } from '../engine/debug'
import { RIDER_LAMP, RIDER_LAMP_GLSL } from './rider-lamp'
import { weather2Off, WEATHER2_UNIFORMS } from './weather-v2'
import { awayDir, dirNear, mouthCut, planMouth, type MouthLine } from '../v2/junction-geometry'
import { roundRoadRows } from '../shared-scene/road-curves'
import { findRingsSteps } from '../v2/roundabouts'
import { addIsland } from './cell-islands'
import { addMedian } from './cell-medians'
import { findMediansSteps } from '../v2/medians'
import * as THREE from 'three'
import { pause, runSync, type Steps } from '../shared/steps'
import type { NetLine } from '../v2/road-network'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import { widthAt } from '../v2/road-width'
import type { ProfileClass, ProfileKind } from '../v2/road-profile'
import { ASPHALT } from '../shared/roads'
import { roadSurfaceId } from '../v2/road-surface'
import { roadShading } from '../shared-scene/road-material'

const SHOULDER = new THREE.Color('#cdc6b8')
const SKIRT = new THREE.Color('#a69d8a')
const ASPHALT_C = new THREE.Color(ASPHALT)
const EDGE_Y = 0.05
const CROWN_Y = 0.07
const SHOULDER_OUT_Y = -0.02
const SHOULDER_W = 0.9
const SKIRT_W = 0.5
const SKIRT_Y = -1.5
/** Station spacing along the road by class, metres */
const STATION_M: Record<ProfileClass, number> = { motorway: 10, primary: 10, secondary: 10, tertiary: 20, residential: 30, path: 30 }
/** Heading change that adds a station on its own (rad), and the least gap it needs */
const TURN_RAD = 0.14
const TURN_MIN_GAP_M = 3
/**
 * P15: near the route (not a far line) a row comes after 5 degrees of turn and 1.2 m, and a row that adds under 3 cm of sideways
 * deviation is the only one thinned: a hairpin of radius 10 m is rows of 8 degrees instead of 17
 */
const NEAR_TURN_RAD = 0.09
const NEAR_TURN_MIN_GAP_M = 1.2
export const NEAR_STATION_STRAIGHT_M = 0.03
/** Where a side road joins: the shoulder opens this far (plus the side road's half width) each way */
const MOUTH_REACH_M = 4
const SLICE_MS = 2

export interface Station {
  s: number
  x: number
  z: number
  y: number
  kind: ProfileKind
  /** Shoulder and skirt open on the left (+offset) / right (-offset) here */
  openL: boolean
  openR: boolean
  /** Skew of a junction end row (see JunctionPlan.sk0) */
  sk?: number
  /** Mitred end row (see JunctionPlan.mit0): the line through the node its vertices lie on */
  mit?: [number, number]
}

export interface JunctionPlan {
  /** Metres cut off the start / end of the way (a side road ends at the other's edge) */
  trim0: number
  trim1: number
  /** The end rows' skew (junction-geometry.ts): metres along the strip's travel direction per metre of lateral offset (0: square) */
  sk0: number
  sk1: number
  /** A mitred end (mitreThrough): the bisector its row lies on, null for none. The skew is then taken from the row's own travel
   * direction, which follows the stations (a chord over metres) and not the node's tangent */
  mit0?: [number, number] | null
  mit1?: [number, number] | null
  /** A fork (a side road leaving the main at a very acute angle) starts at the node on the main's surface: no lane markings for this many metres from that end (J13b) */
  lead0: number
  lead1: number
  /** Ranges along the way [s0, s1] where a side's shoulder opens: +1 left, -1 right */
  opens: Array<{ s0: number; s1: number; side: 1 | -1 }>
}

/** A fork's strip may be this much wider than the main's and still start inside it */
export const FORK_WIDER_M = 0.3
/** Longest stretch of a fork without lane markings */
export const FORK_LEAD_MAX_M = 40

const sideOf = (tx: number, tz: number, dx: number, dz: number): 1 | -1 => (-tz * dx + tx * dz >= 0 ? 1 : -1)

/** A way as the mesh draws it, for the mouth fit */
const mouthLine = (l: NetLine, k: number): MouthLine => ({ x: l.sx, z: l.sz, s: l.profile.s, at: l.profile.nodeAt[k] })

/** Where the ways of `lines` meet: which ends are trimmed and which shoulders open */
export function junctionPlans(lines: readonly NetLine[]): Map<number, JunctionPlan> {
  return runSync(junctionPlansSteps(lines))
}

export function* junctionPlansSteps(lines: readonly NetLine[]): Steps<Map<number, JunctionPlan>> {
  const plans = new Map<number, JunctionPlan>()
  for (const l of lines) plans.set(l.wayId, { trim0: 0, trim1: 0, sk0: 0, sk1: 0, lead0: 0, lead1: 0, opens: [] })
  let visited = 0
  const byNode = new Map<number, Array<{ l: NetLine; k: number }>>()
  for (const l of lines) {
    const osm = l.way.osm
    for (let k = 0; k < osm.length; k++) {
      if (pause(++visited, 1024)) yield
      // 0: a point the bend smoothing inserted, not a node
      if (!osm[k]) continue
      let list = byNode.get(osm[k])
      if (!list) byNode.set(osm[k], (list = []))
      list.push({ l, k })
    }
  }
  const dirAt = (l: NetLine, k: number): [number, number] => {
    const n = l.x.length
    const a = Math.max(0, k - 1)
    const b = Math.min(n - 1, k + 1)
    const dx = l.x[b] - l.x[a]
    const dz = l.z[b] - l.z[a]
    const len = Math.hypot(dx, dz) || 1
    return [dx / len, dz / len]
  }
  const sNode = (l: NetLine, k: number) => l.profile.s[l.profile.nodeAt[k]]
  for (const refs of byNode.values()) {
    if (pause(++visited, 256)) yield
    if (refs.length < 2) continue
    for (const a of refs) {
      const pa = plans.get(a.l.wayId)!
      const n = a.l.x.length
      const atEnd = a.k === 0 || a.k === n - 1
      const sA = sNode(a.l, a.k)
      for (const b of refs) {
        if (b.l === a.l) continue
        const bEnd = b.k === 0 || b.k === b.l.x.length - 1
        const hb = STRIP_HALF_M[b.l.cls]
        if (atEnd) {
          // Our end on the other's side: stop at its edge (two ends meeting simply join)
          if (bEnd) continue
          // Cut along the other's edge line (oblique joins leave no wedge); too oblique a join trims square
          const sideL = mouthLine(a.l, a.k)
          const mainL = mouthLine(b.l, b.k)
          const away = awayDir(sideL, a.k === 0)
          const md = dirNear(mainL.x, mainL.z, mainL.at)
          const [mx, mz] = md ?? [0, 0]
          const [ax, az] = away ?? [0, 0]
          const c0 = md && away ? mouthCut(away, md, hb, a.k === 0) : null
          const cut = c0 ? planMouth(sideL, a.k === 0, STRIP_HALF_M[a.l.cls], mainL, hb, c0) : null
          // A fork (too acute for a cut) starts at the node: its end row lies inside the main's surface, same height, no wedge
          const fork = !cut && !!md && STRIP_HALF_M[a.l.cls] <= hb + FORK_WIDER_M
          const trim = cut ? cut.t0 : fork ? 0 : hb + 0.4
          const sk = cut ? (a.k === 0 ? cut.k : -cut.k) : 0
          const lead = fork ? Math.min(FORK_LEAD_MAX_M, (hb + STRIP_HALF_M[a.l.cls]) / Math.max(0.05, Math.abs(-mz * ax + mx * az))) : 0
          if (a.k === 0) {
            if (trim >= pa.trim0) {
              pa.trim0 = trim
              pa.sk0 = sk
              pa.lead0 = Math.max(pa.lead0, lead)
            }
          } else if (trim >= pa.trim1) {
            pa.trim1 = trim
            pa.sk1 = sk
            pa.lead1 = Math.max(pa.lead1, lead)
          }
        } else {
          const [tx, tz] = dirAt(a.l, a.k)
          const reach = hb + MOUTH_REACH_M
          // The other way's directions away from the node (one for an end, two through)
          const outs: Array<[number, number]> = []
          const m = b.l.x.length
          if (b.k > 0) outs.push([b.l.x[b.k - 1] - b.l.x[b.k], b.l.z[b.k - 1] - b.l.z[b.k]])
          if (b.k < m - 1) outs.push([b.l.x[b.k + 1] - b.l.x[b.k], b.l.z[b.k + 1] - b.l.z[b.k]])
          for (const [dx, dz] of outs) pa.opens.push({ s0: sA - reach, s1: sA + reach, side: sideOf(tx, tz, dx, dz) })
        }
      }
    }
    mitreThrough(refs, plans)
  }
  return plans
}

/** Steepest bend between two ways that end at one node and are mitred (beyond it they end square and overlap) */
export const MITRE_MAX_RAD = (55 * Math.PI) / 180
/** Largest skew of a mitred row once taken from its own travel direction (tan 38.7 degrees) */
const MITRE_SK_MAX = 0.8

/** J13b: two ways that end at one node and carry on through it (way splits along one street) both ended square, which left a wedge
 * of bare terrain on the outside of any bend there (Tibidabo km 4.5). The straightest pair of untrimmed ends is cut along the
 * bisector instead: each row's vertex at offset o lands on the same line through the node, at the same place, so the strips meet
 * edge to edge on both sides */
function mitreThrough(refs: ReadonlyArray<{ l: NetLine; k: number }>, plans: Map<number, JunctionPlan>): void {
  const ends: Array<{ l: NetLine; first: boolean; u: [number, number] }> = []
  for (const r of refs) {
    const n = r.l.x.length
    if (r.k !== 0 && r.k !== n - 1) return
    const first = r.k === 0
    const p = plans.get(r.l.wayId)!
    if (first ? p.trim0 || p.sk0 : p.trim1 || p.sk1) continue
    // Too short a way would have its two end rows cross
    const len = r.l.profile.s.length ? r.l.profile.s[r.l.profile.s.length - 1] : 0
    if (len < 3 * (STRIP_HALF_M[r.l.cls] + SHOULDER_W + SKIRT_W)) continue
    const u = awayDir(mouthLine(r.l, r.k), first)
    if (u) ends.push({ l: r.l, first, u })
  }
  let best: [number, number] | null = null
  let bestDot = Infinity
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      if (ends[i].l === ends[j].l) continue
      const d = ends[i].u[0] * ends[j].u[0] + ends[i].u[1] * ends[j].u[1]
      if (d < bestDot) {
        bestDot = d
        best = [i, j]
      }
    }
  }
  // Straight on: square ends already meet; a bend steeper than MITRE_MAX_RAD would fold the inner rows
  if (!best || bestDot < -Math.cos(0.02) || bestDot > -Math.cos(MITRE_MAX_RAD)) return
  const a = ends[best[0]]
  const b = ends[best[1]]
  const mx0 = a.u[0] + b.u[0]
  const mz0 = a.u[1] + b.u[1]
  const ml = Math.hypot(mx0, mz0)
  if (ml < 1e-6) return
  const mx = mx0 / ml
  const mz = mz0 / ml
  for (const e of [a, b]) {
    // The row's travel direction t and left normal L = (-tz, tx); its vertex at o sits at node + o (L + sk t), on the bisector m
    const tx = e.first ? e.u[0] : -e.u[0]
    const tz = e.first ? e.u[1] : -e.u[1]
    const mL = -tz * mx + tx * mz
    if (Math.abs(mL) < 1e-6) continue
    const sk = (mx * tx + mz * tz) / mL
    const p = plans.get(e.l.wayId)!
    if (e.first) {
      p.sk0 = sk
      p.mit0 = [mx, mz]
    } else {
      p.sk1 = sk
      p.mit1 = [mx, mz]
    }
  }
}

/** A grade change keeps its own station when the last one is at least this far back (metres) */
export const VKINK_MIN_M = 1.5

/** The chord may pass this far under the profile (the ground is conformed CONFORM_UNDER_M under the profile, the crown adds 0.07) */
export const VKINK_UNDER_M = 0.06
/** ... and this far over it (air under the strip, which its skirt hides) */
export const VKINK_OVER_M = 0.3

/**
 * J13b: sample i is a vertical kink the strip must keep: the chord from the last station (`s0`, `y0`) to sample i + 1 passes a sample
 * between them more than VKINK_UNDER_M under the profile (a crest) or VKINK_OVER_M over it (a sag). The eased profile goes level at a
 * junction and bends into the grade a few metres out; a station every 10 m skipped that bend, the strip cut under the crest (0.19 m at
 * Tibidabo km 1, way 1408679284) and the ground, laid 0.2 m under the profile, showed through it as a grass band across the road.
 * Asymmetric so only the kinks that show cost a row (STATION_LEVEL_M both ways added 14k drawn tris at Tibidabo km 1)
 */
export function vkink(ps: ArrayLike<number>, py: ArrayLike<number>, s0: number, y0: number, i: number): boolean {
  if (i + 1 >= ps.length) return false
  const s1 = ps[i + 1]
  const y1 = py[i + 1]
  if (s1 - s0 < 1e-6) return false
  for (let j = i; j >= 0 && ps[j] > s0; j--) {
    const u = (ps[j] - s0) / (s1 - s0)
    const dev = y0 + (y1 - y0) * u - py[j]
    if (dev < -VKINK_UNDER_M || dev > VKINK_OVER_M) return true
  }
  return false
}

/** The stations of a way: thinned samples inside the trims, tunnel samples left out */
export function stationsOf(l: NetLine, plan: JunctionPlan, far = false): Station[] {
  const p = l.profile
  const n = p.s.length
  if (n < 2) return []
  const total = p.s[n - 1]
  const s0 = plan.trim0
  const s1 = total - plan.trim1
  if (s1 - s0 < 1) return []
  const stride = STATION_M[l.cls]
  const turnRad = far ? TURN_RAD : NEAR_TURN_RAD
  const turnGap = far ? TURN_MIN_GAP_M : NEAR_TURN_MIN_GAP_M
  // A skewed end row reaches this far along the way at its outermost vertex: no station inside that, or the strip folds
  const reachOut = STRIP_HALF_M[l.cls] + SHOULDER_W + SKIRT_W
  const g0 = (plan.mit0 ? MITRE_SK_MAX : Math.abs(plan.sk0)) * reachOut + 0.5
  const g1 = (plan.mit1 ? MITRE_SK_MAX : Math.abs(plan.sk1)) * reachOut + 0.5
  const at = (s: number): Station => {
    let i = 0
    while (i < n - 2 && l.profile.s[i + 1] < s) i++
    const a = p.s[i]
    const b = p.s[i + 1]
    const u = b > a ? Math.max(0, Math.min(1, (s - a) / (b - a))) : 0
    return {
      s,
      x: l.sx[i] + (l.sx[i + 1] - l.sx[i]) * u,
      z: l.sz[i] + (l.sz[i + 1] - l.sz[i]) * u,
      y: p.y[i] + (p.y[i + 1] - p.y[i]) * u,
      kind: u < 0.5 ? p.kind[i] : p.kind[i + 1],
      openL: false,
      openR: false,
    }
  }
  const out: Station[] = [at(s0)]
  if (plan.sk0) out[0].sk = plan.sk0
  if (plan.mit0) out[0].mit = plan.mit0
  let lastS = s0
  const headAt = (i: number) => Math.atan2(l.sz[Math.min(n - 1, i + 1)] - l.sz[Math.max(0, i - 1)], l.sx[Math.min(n - 1, i + 1)] - l.sx[Math.max(0, i - 1)])
  let lastHead = headAt(0)
  for (let i = 1; i < n - 1; i++) {
    const s = p.s[i]
    if (s <= s0 + g0 || s >= s1 - g1) continue
    const head = headAt(i)
    let turn = Math.abs(head - lastHead)
    if (turn > Math.PI) turn = 2 * Math.PI - turn
    if ((l.widths && l.widths.half[i] < STRIP_HALF_M[l.cls] - .001) || s - lastS >= stride || (turn > turnRad && s - lastS >= turnGap) || (s - lastS >= VKINK_MIN_M && vkink(p.s, p.y, lastS, out[out.length - 1].y, i))) {
      out.push(at(s))
      lastS = s
      lastHead = head
    }
  }
  out.push(at(s1))
  if (plan.sk1) out[out.length - 1].sk = plan.sk1
  if (plan.mit1) out[out.length - 1].mit = plan.mit1
  for (const st of out) {
    for (const o of plan.opens) {
      if (st.s >= o.s0 && st.s <= o.s1) {
        if (o.side > 0) st.openL = true
        else st.openR = true
      }
    }
  }
  if (l.widths) return out
  return thinStations(out, stride * STATION_SPAN, far ? STATION_STRAIGHT_M : NEAR_STATION_STRAIGHT_M)
}

/** J13: stations that add nothing (on the chord of their neighbours, same kind and junction openings, level to within STATION_LEVEL_M)
 * are dropped, so a straight street costs a section per STATION_SPAN strides instead of one per stride */
export const STATION_SPAN = 4
export const STATION_STRAIGHT_M = 0.1
export const STATION_LEVEL_M = 0.03
export function thinStations(st: Station[], span: number, straightM = STATION_STRAIGHT_M): Station[] {
  if (st.length < 3) return st
  const out: Station[] = [st[0]]
  for (let k = 1; k < st.length - 1; k++) {
    const a = out[out.length - 1]
    const c = st[k]
    const b = st[k + 1]
    let keep = c.kind !== a.kind || c.kind !== b.kind || c.openL !== a.openL || c.openR !== a.openR || c.openL !== b.openL || c.openR !== b.openR
    if (!keep) {
      const dx = b.x - a.x
      const dz = b.z - a.z
      const len = Math.hypot(dx, dz)
      if (len > span || len < 1e-6) keep = true
      else {
        const u = ((c.x - a.x) * dx + (c.z - a.z) * dz) / (len * len)
        const lat = Math.abs((c.x - a.x) * dz - (c.z - a.z) * dx) / len
        keep = u < 0 || u > 1 || lat > straightM || Math.abs(c.y - (a.y + (b.y - a.y) * u)) > STATION_LEVEL_M
      }
    }
    if (keep) out.push(c)
  }
  out.push(st[st.length - 1])
  return out
}

export interface StripBuf {
  p: number[]
  c: number[]
  i: number[]
  r: number[]
  sf: number[]
}

export const newStripBuf = (): StripBuf => ({ p: [], c: [], i: [], r: [], sf: [] })

/** One row of the cross-section: where the vertices sit across the road (offset, height, colour, carriageway flag) */
interface CrossVertex {
  o: number
  y: number
  c: THREE.Color
  carriage: boolean
}

interface RowFrame {
  x: number
  z: number
  /** Left normal */
  lx: number
  lz: number
  y: number
  s: number
  openL: boolean
  openR: boolean
  /** Border cut: the segment it came from and the axis / value of the line, else null */
  cut: null | { ax: number; az: number; tx: number; tz: number; axis: 'x' | 'z'; at: number }
  /** Inner side of a bend: offsets on that side are limited (1 left, -1 right, 0 none) and by how much */
  inner: 0 | 1 | -1
  innerMax: number
  /** Junction end row: shift along the travel direction per metre of lateral offset */
  sk: number
}

/** Cross-section vertices for a class: [left skirt, left shoulder, asphalt, right shoulder, right skirt] groups, as strips */
function crossSection(h: number, cls: ProfileClass, far = false): { asphalt: CrossVertex[]; shoulderL: CrossVertex[]; shoulderR: CrossVertex[]; skirtL: CrossVertex[]; skirtR: CrossVertex[] } {
  // J13b: a way far from the route has no crown (2 cm nobody sees from 220 m; half its carriageway triangles)
  const asphalt = far
    ? [{ o: h, y: EDGE_Y, c: ASPHALT_C, carriage: true }, { o: -h, y: EDGE_Y, c: ASPHALT_C, carriage: true }]
    : [
        { o: h, y: EDGE_Y, c: ASPHALT_C, carriage: true },
        { o: 0, y: CROWN_Y, c: ASPHALT_C, carriage: true },
        { o: -h, y: EDGE_Y, c: ASPHALT_C, carriage: true },
      ]
  const wide = cls !== 'path' && cls !== 'residential'
  const skirts = cls !== 'path' && cls !== 'residential'
  return {
    asphalt,
    shoulderL: wide ? [{ o: h, y: EDGE_Y, c: SHOULDER, carriage: false }, { o: h + SHOULDER_W, y: SHOULDER_OUT_Y, c: SHOULDER, carriage: false }] : [],
    shoulderR: wide ? [{ o: -h, y: EDGE_Y, c: SHOULDER, carriage: false }, { o: -h - SHOULDER_W, y: SHOULDER_OUT_Y, c: SHOULDER, carriage: false }] : [],
    skirtL: skirts ? [{ o: h + SHOULDER_W, y: SHOULDER_OUT_Y, c: SKIRT, carriage: false }, { o: h + SHOULDER_W + SKIRT_W, y: SKIRT_Y, c: SKIRT, carriage: false }] : [],
    skirtR: skirts ? [{ o: -h - SHOULDER_W, y: SHOULDER_OUT_Y, c: SKIRT, carriage: false }, { o: -h - SHOULDER_W - SKIRT_W, y: SKIRT_Y, c: SKIRT, carriage: false }] : [],
  }
}

/** Where the line through (px, pz) along (tx, tz) meets the axis line; null when parallel */
function meet(px: number, pz: number, tx: number, tz: number, axis: 'x' | 'z', at: number): [number, number] | null {
  if (axis === 'x') {
    if (Math.abs(tx) < 1e-9) return null
    const k = (at - px) / tx
    return [at, pz + k * tz]
  }
  if (Math.abs(tz) < 1e-9) return null
  const k = (at - pz) / tz
  return [px + k * tx, at]
}

export interface RoadMeshBounds {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

/** The frames of the rows of one way inside the bounds, in runs (a run breaks where the road leaves and re-enters or crosses a tunnel) */
function runsOf(st: Station[], b: RoadMeshBounds, reach: number): RowFrame[][] {
  const runs: RowFrame[][] = []
  let cur: RowFrame[] = []
  const flush = () => {
    if (cur.length >= 2) runs.push(cur)
    cur = []
  }
  // Strictly inside: a station exactly on a border belongs to neither cell, both cut the neighbouring segments there
  const inside = (x: number, z: number) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ
  // A plain row this close to a border has vertices that would be clamped onto it (not where the neighbour puts
  // them); the cut row takes its place and the strip spans the gap
  const nearCut = (f: RowFrame, cut: Cut) => Math.abs((cut.axis === 'x' ? f.x : f.z) - cut.at) < reach
  const frame = (k: number): RowFrame => {
    const a = st[Math.max(0, k - 1)]
    const c = st[Math.min(st.length - 1, k + 1)]
    const s = st[k]
    let tx = c.x - a.x
    let tz = c.z - a.z
    const tl = Math.hypot(tx, tz) || 1
    tx /= tl
    tz /= tl
    // The inside of a bend: limit the offsets there to the bend's radius
    let inner: 0 | 1 | -1 = 0
    let innerMax = Infinity
    if (k > 0 && k < st.length - 1) {
      const d0x = s.x - a.x
      const d0z = s.z - a.z
      const d1x = c.x - s.x
      const d1z = c.z - s.z
      const l0 = Math.hypot(d0x, d0z)
      const l1 = Math.hypot(d1x, d1z)
      if (l0 > 0.1 && l1 > 0.1) {
        const cross = (d0x * d1z - d0z * d1x) / (l0 * l1)
        const dot = (d0x * d1x + d0z * d1z) / (l0 * l1)
        const ang = Math.abs(Math.atan2(cross, dot))
        if (ang > 0.05) {
          const radius = (l0 + l1) / 2 / ang
          // The path turns toward its left normal (-tz, tx) when cross > 0: that side is the inside
          inner = cross > 0 ? 1 : -1
          innerMax = Math.max(0.8, radius * 0.85)
        }
      }
    }
    let sk = s.sk ?? 0
    if (s.mit) {
      // On the bisector m: o (L + sk t) parallel to m
      const mL = -tz * s.mit[0] + tx * s.mit[1]
      if (Math.abs(mL) > 0.3) sk = Math.max(-MITRE_SK_MAX, Math.min(MITRE_SK_MAX, (s.mit[0] * tx + s.mit[1] * tz) / mL))
    }
    return { x: s.x, z: s.z, lx: -tz, lz: tx, y: s.y, s: s.s, openL: s.openL, openR: s.openR, cut: null, inner, innerMax, sk }
  }
  let skipUntil: Cut | null = null
  for (let k = 0; k < st.length; k++) {
    const s = st[k]
    const here = s.kind !== 'tunnel' && inside(s.x, s.z)
    if (here) {
      const f = frame(k)
      if (skipUntil && nearCut(f, skipUntil)) {
        // dropped
      } else {
        skipUntil = null
        cur.push(f)
      }
    } else if (cur.length) flush()
    // The segment to the next station: a cut where it crosses the border
    if (k + 1 < st.length) {
      const n = st[k + 1]
      if (s.kind === 'tunnel' || n.kind === 'tunnel') {
        if (!here) continue
        continue
      }
      const nin = inside(n.x, n.z)
      if (here === nin) {
        if (!here) {
          // Both outside: the segment may still cross the cell
          const c = clipSegment(s, n, b, 1e-6)
          if (c) runs.push([cutFrame(s, n, c.t0, c.cut0), cutFrame(s, n, c.t1, c.cut1)])
        }
        continue
      }
      const c = clipSegment(s, n, b)
      if (!c) continue
      if (here) {
        // leaving
        const cf = cutFrame(s, n, c.t1, c.cut1)
        if (c.cut1) while (cur.length && nearCut(cur[cur.length - 1], c.cut1)) cur.pop()
        cur.push(cf)
        flush()
      } else {
        // entering: the next stations stay out of the cut's reach too
        cur = [cutFrame(s, n, c.t0, c.cut0)]
        skipUntil = c.cut0 ? c.cut0 : null
      }
    }
  }
  flush()
  return runs
}

interface Cut {
  axis: 'x' | 'z'
  /** The border value the cut lies on */
  at: number
}

/** The part of the segment a-b inside the bounds as parameters, and the border each end was cut on */
function clipSegment(a: Station, b: Station, bb: RoadMeshBounds, minLen = 0): { t0: number; t1: number; cut0: Cut | null; cut1: Cut | null } | null {
  let t0 = 0
  let t1 = 1
  let cut0: Cut | null = null
  let cut1: Cut | null = null
  const dx = b.x - a.x
  const dz = b.z - a.z
  // p: direction component toward the border, q: distance from the start to it (inward positive)
  const test = (p: number, q: number, cut: Cut): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0
    const t = q / p
    if (p < 0) {
      if (t > t1) return false
      if (t >= t0) {
        t0 = t
        cut0 = cut
      }
    } else {
      if (t < t0) return false
      if (t <= t1) {
        t1 = t
        cut1 = cut
      }
    }
    return true
  }
  if (!test(-dx, a.x - bb.minX, { axis: 'x', at: bb.minX })) return null
  if (!test(dx, bb.maxX - a.x, { axis: 'x', at: bb.maxX })) return null
  if (!test(-dz, a.z - bb.minZ, { axis: 'z', at: bb.minZ })) return null
  if (!test(dz, bb.maxZ - a.z, { axis: 'z', at: bb.maxZ })) return null
  if (t1 - t0 < minLen || t1 < t0) return null
  return { t0, t1, cut0, cut1 }
}

/** The frame of the row where segment a-b meets the border at parameter t (cut: the border line it was cut on, null: not a cut) */
function cutFrame(a: Station, b: Station, t: number, cut: Cut | null): RowFrame {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const len = Math.hypot(dx, dz) || 1
  const tx = dx / len
  const tz = dz / len
  // The centre on the border line, computed from the border value (not from t) so both cells get the same bits
  let cx = a.x + dx * t
  let cz = a.z + dz * t
  let u = t
  if (cut) {
    if (cut.axis === 'x') {
      u = (cut.at - a.x) / dx
      cx = cut.at
      cz = a.z + u * dz
    } else {
      u = (cut.at - a.z) / dz
      cz = cut.at
      cx = a.x + u * dx
    }
  }
  return {
    x: cx,
    z: cz,
    lx: -tz,
    lz: tx,
    y: a.y + (b.y - a.y) * u,
    s: a.s + (b.s - a.s) * u,
    openL: a.openL && b.openL,
    openR: a.openR && b.openR,
    cut: cut ? { ax: a.x, az: a.z, tx, tz, axis: cut.axis, at: cut.at } : null,
    inner: 0,
    innerMax: Infinity,
    sk: 0,
  }
}

/** Position of a cross-section vertex of a row */
function vertexAt(f: RowFrame, o: number, b: RoadMeshBounds, ax: { x: number; z: number }): void {
  if (f.cut) {
    // Where this offset line of the band meets the border line (identical in the neighbour)
    const m = meet(f.cut.ax + f.lx * o, f.cut.az + f.lz * o, f.cut.tx, f.cut.tz, f.cut.axis, f.cut.at)
    if (m) {
      ax.x = m[0]
      ax.z = m[1]
      return
    }
  }
  let oo = o
  if (f.inner !== 0 && Math.sign(o) === f.inner && Math.abs(o) > f.innerMax) oo = f.innerMax * f.inner
  // A junction end row is skewed along the side road's travel direction t = (lz, -lx), so it lies on the main's edge
  const sh = f.sk ? oo * f.sk : 0
  ax.x = Math.min(b.maxX, Math.max(b.minX, f.x + f.lx * oo + f.lz * sh))
  ax.z = Math.min(b.maxZ, Math.max(b.minZ, f.z + f.lz * oo - f.lx * sh))
}

/** The strips of one way into the buffers */
type BankToe = (x: number, z: number, y: number) => number

function addWay(buf: StripBuf, l: NetLine, plan: JunctionPlan, b: RoadMeshBounds, far = false, bank?: BankToe): void {
  const h = STRIP_HALF_M[l.cls]
  const cs = crossSection(h, l.cls, far)
  const toe = bank && !far && cs.skirtL.length && !l.profile.straight && !l.profile.dive &&
    l.profile.kind.every(k => k === 'ground') ? bank : undefined
  const sid = roadSurfaceId(l.way.surface, l.cls, l.way.k)
  const tmp = { x: 0, z: 0 }
  const total = l.profile.s.length ? l.profile.s[l.profile.s.length - 1] : 0
  const stations = stationsOf(l, plan, far)
  // Keep the original mouth, cell boundary, bridge and tunnel constraints.
  // Leave the far network at its normal LOD.
  const inside = (p: Station) => p.x > b.minX + h + 3 && p.x < b.maxX - h - 3 &&
    p.z > b.minZ + h + 3 && p.z < b.maxZ - h - 3
  const rounded = far ? stations : roundRoadRows(stations, (a, p) => ({ ...a, ...p }),
    (a, c) => a.kind === 'ground' && c.kind === 'ground' && !a.sk && !c.sk && !a.mit && !c.mit &&
      !a.openL && !a.openR && !c.openL && !c.openR && inside(a) && inside(c))
  for (const run of runsOf(rounded, b, h + 2.5)) {
    // A group is a strip of vertices per row: `verts` across, joined to the next row's
    const group = (verts: CrossVertex[], gate?: (f: RowFrame) => boolean) => {
      if (verts.length < 2) return
      let prev = -1
      let prevOk = false
      for (const f of run) {
        const ok = !gate || gate(f)
        const first = buf.p.length / 3
        if (ok) {
          const half = l.widths ? widthAt(l.widths, f.s) : h
          for (const v of verts) {
            const offset = v.o === 0 ? 0 : v.o + Math.sign(v.o) * (half - h)
            vertexAt(f, offset, b, tmp)
            const foot = v.y === SKIRT_Y && toe && !f.cut && !f.sk
              ? toe(tmp.x, tmp.z, f.y) : f.y + v.y
            buf.p.push(tmp.x, foot, tmp.z)
            buf.c.push(v.c.r, v.c.g, v.c.b)
            buf.r.push(offset, f.s, v.carriage && f.s >= plan.lead0 && f.s <= total - plan.lead1 ? half : v.c === SHOULDER ? -2 - half : -1)
            buf.sf.push(sid)
          }
        }
        if (ok && prevOk) {
          for (let q = 0; q + 1 < verts.length; q++) {
            const a0 = prev + q
            const a1 = prev + q + 1
            const b0 = first + q
            const b1 = first + q + 1
            buf.i.push(a0, a1, b0, a1, b1, b0)
          }
        }
        prev = first
        prevOk = ok
      }
    }
    group(cs.asphalt)
    group(cs.shoulderL, (f) => !f.openL)
    group(cs.shoulderR, (f) => !f.openR)
    group(cs.skirtL, (f) => !f.openL)
    group(cs.skirtR, (f) => !f.openR)
  }
}

/** Orientation: the indices above are written so the faces look up for lines running +x; fix a strip by its first triangle on the fly */
function orient(buf: StripBuf): void {
  const p = buf.p
  const idx = buf.i
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]
    const bb = idx[t + 1]
    const c = idx[t + 2]
    const ux = p[3 * bb] - p[3 * a]
    const uz = p[3 * bb + 2] - p[3 * a + 2]
    const vx = p[3 * c] - p[3 * a]
    const vz = p[3 * c + 2] - p[3 * a + 2]
    // Normal y = (b-a) x (c-a) y component = uz*vx - ux*vz; want > 0
    if (uz * vx - ux * vz < 0) {
      idx[t + 1] = c
      idx[t + 2] = bb
    }
  }
}

/** The centre dash colour, one uniform shared by every road material (cells and route overlay); set once per world (P8) */
export const CENTRE_TINT = { value: new THREE.Color(0.86, 0.85, 0.8) }
/** S10: warm sun colour and low-sun factor for polished wheel-track grazing sheen (updated with the world's light) */
export const ROAD_SUN_TINT = { value: new THREE.Color(1, 0.93, 0.8), low: { value: 0 } }
export const roadCharacterOff = (): boolean => engineDebug().road2Off

/** Shared by every cell: one material (the road shader needs aRoad / aSurf and vertex colours) */
export function createRoadMaterial(): THREE.MeshLambertMaterial {
  const m = roadShading(new THREE.MeshLambertMaterial({ vertexColors: true }), !roadCharacterOff())
  // Lane markings (J13): a centre dash on the paved carriageways wide enough for two lanes, an edge line on the wide ones.
  // aRoad is (offset, s along the way, half width); the lines fade out with distance so they never shimmer
  const prev = m.onBeforeCompile
  // S6: the wet road (weather-v2.ts): the lane marks soften and the asphalt darkens under a stretched sheen of the sky; ?w3dweather2=off draws today's road
  const wx = !weather2Off()
  // S5: the rider's lamp cone at night (rider-lamp.ts); ?w3dnight=off keeps today's source
  const rl = !nightOff()
  // S10: painted 8 m gouache wash (no 14 cm checker), gutter crease and warm low-sun wheel-track sheen; ?w3droad2=off keeps legacy source
  const painted = !roadCharacterOff()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uCentreTint = CENTRE_TINT
    if (wx) {
      sh.uniforms.wxWet = WEATHER2_UNIFORMS.wxWet
      sh.uniforms.wxSky = WEATHER2_UNIFORMS.wxSky
    }
    if (rl) {
      sh.uniforms.uRiderLamp = RIDER_LAMP.pos
      sh.uniforms.uRiderDir = RIDER_LAMP.dir
    }
    if (painted) {
      sh.uniforms.uRoadSun = ROAD_SUN_TINT
      sh.uniforms.uRoadLow = ROAD_SUN_TINT.low
      sh.fragmentShader = sh.fragmentShader.replace(
        'float roadTone(vec2 w) { float gr = fract(sin(dot(floor(w * 7.0), vec2(12.9898, 78.233))) * 43758.5453);\n  return (0.965 + gr * 0.07) * (0.965 + 0.07 * rpNoise(w / 28.0)); }',
        'float roadTone(vec2 w) { float gr = fract(sin(dot(floor(w / 8.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;\n  return (1.0 + gr * 0.035) * (0.975 + 0.05 * rpNoise(w / 28.0)); }',
      )
    }
    sh.fragmentShader = 'uniform vec3 uCentreTint;\n' + (painted ? 'uniform vec3 uRoadSun;\nuniform float uRoadLow;\n' : '') + (rl ? 'uniform vec4 uRiderLamp;\nuniform vec3 uRiderDir;\n' : '') + (wx ? 'uniform float wxWet;\nuniform vec3 wxSky;\n' : '') + sh.fragmentShader
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
${painted ? `if (vRoadUv.z > 0.5 && floor(vSurf + 0.5) < 0.5) {
  float rAx = abs(vRoadUv.x);
  float rTrackPos = vRoadUv.z >= 2.6 ? vRoadUv.z * 0.46 : vRoadUv.z * 0.36;
  float rWheel = exp(-pow((rAx - rTrackPos) / 0.42, 2.0));
  float rGutter = smoothstep(max(0.2, vRoadUv.z - 0.45), vRoadUv.z, rAx);
  float rPatch = step(0.84, fract(sin(dot(floor(vec2(vRoadUv.x * 0.55, vRoadUv.y / 9.5)), vec2(27.1, 91.7))) * 43758.5453));
  diffuseColor.rgb *= 1.0 + 0.055 * rWheel - 0.075 * rGutter - 0.045 * rPatch * (1.0 - rGutter);
}
` : ''}if (vRoadUv.z >= 3.0 && floor(vSurf + 0.5) < 0.5) {
  vec2 mfw = fwidth(vRoadUv.xy);
  float mfade = 1.0 - smoothstep(0.25, 0.6, max(mfw.x, mfw.y));
  float ax = abs(vRoadUv.x);
${painted ? '  mfade *= 0.72 + 0.26 * rpHash(floor(vRoadW.xz * 0.86));\n' : ''}  float dash = (1.0 - smoothstep(0.1, 0.1 + max(0.08, mfw.x * 1.5)${wx ? ' + 0.05 * wxWet' : ''}, ax)) * step(fract(vRoadUv.y / 9.0), 0.38);
  float edge = vRoadUv.z >= 3.6 ? (1.0 - smoothstep(0.05, 0.05 + max(0.04, mfw.x)${wx ? ' + 0.04 * wxWet' : ''}, abs(ax - (vRoadUv.z - 0.45)))) : 0.0;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.85, 0.8), edge * 0.8${wx ? ' * (1.0 - 0.3 * wxWet)' : ''} * mfade);
  diffuseColor.rgb = mix(diffuseColor.rgb, uCentreTint, dash${wx ? ' * (1.0 - 0.3 * wxWet)' : ''} * mfade);
}`,
    )
    if (rl) sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>' + RIDER_LAMP_GLSL)
    if (painted) {
      sh.fragmentShader = sh.fragmentShader.replace(
        'gl_FragColor.rgb += roadSheen(normal) * (1.0 - rsMatte);',
        `{
  float rWheelS = vRoadUv.z > 0.5 ? exp(-pow((abs(vRoadUv.x) - vRoadUv.z * 0.45) / 0.48, 2.0)) : 0.0;
  vec3 rV = normalize(vViewPosition);
  vec3 rH = normalize(sunDirView + rV);
  float rGraze = pow(max(dot(normalize(normal), rH), 0.0), mix(44.0, 22.0, uRoadLow));
  vec3 rTint = mix(vec3(1.0, 0.94, 0.84), uRoadSun, 0.65 * uRoadLow);
  gl_FragColor.rgb += rTint * rGraze * (0.14 + (0.12 + 0.22 * uRoadLow) * rWheelS) * (1.0 - rsMatte);
}`,
      )
    }
    if (wx) {
      // After the lights and the fog-free road shading: darker asphalt (-18 %) and a sheen of the sky stretched along the road (grazing
      // angles, long streaks along the carriageway), capped below the lane marks' own value so the marks are never fainter than it
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <dithering_fragment>',
        `if (wxWet > 0.0 && vRoadUv.z > 0.0) {
  float wxSoak = smoothstep(0.35, 0.7, rpNoise(vRoadW.xz / 9.0));
  float wxP = wxWet * mix(0.7, 1.0, wxSoak) * mix(wxWet, 1.0, wxSoak);
  vec3 wxV = normalize(vViewPosition);
  float wxG = pow(1.0 - max(dot(normalize(normal), wxV), 0.0), 5.0);
  float wxS = mix(0.55, 1.0, smoothstep(0.3, 0.8, rpNoise(vec2(vRoadUv.x * 2.2, vRoadUv.y * 0.18))));
  gl_FragColor.rgb *= 1.0 - 0.18 * wxP * (1.0 - rsMatte);
  gl_FragColor.rgb += wxSky * min(0.2, (0.012 + 0.46 * wxG) * wxS) * wxP * (1.0 - rsMatte);
}
#include <dithering_fragment>`,
      )
    }
  }
  m.customProgramCacheKey = () => 'fx-road7-v2mark' + (wx ? '-wx' : '') + (rl ? '-rl' : '') + (painted ? '-s10' : '')
  m.userData.shared = true
  return m
}

/** The strips of every line, as one mesh (null when nothing to draw) */
export function* buildRoadMesh(lines: readonly NetLine[], bounds: RoadMeshBounds, material: THREE.Material, far?: ReadonlySet<number>, bank?: BankToe): Steps<THREE.Mesh | null> {
  const plans = yield* junctionPlansSteps(lines)
  const buf = newStripBuf()
  let mark = performance.now()
  for (const l of lines) {
    // Only ways that can reach the cell
    addWay(buf, l, plans.get(l.wayId)!, bounds, far?.has(l.wayId) ?? false, bank)
    if (performance.now() - mark > SLICE_MS) {
      yield
      mark = performance.now()
    }
  }
  // The islands of the roundabouts whose centre is in this cell
  let islands = 0
  const rings = yield* findRingsSteps(lines.map((l) => ({ wayId: l.wayId, cls: l.cls, rb: l.way.roundabout === true, osm: l.way.osm, x: l.way.x, z: l.way.z, profile: l.profile })))
  for (const ring of rings) islands += addIsland(buf, ring, bounds)
  // The kerbed island between the two carriageways of a divided road
  let medians = 0
  const ribbons = yield* findMediansSteps(lines.map((l) => ({ wayId: l.wayId, cls: l.cls, ow: (l.way.ow ?? 0) as 0 | 1 | -1, name: l.way.name, ref: l.way.ref, sx: l.sx, sz: l.sz, y: l.profile.y })))
  for (const m of ribbons) medians += addMedian(buf, m, bounds)
  if (!buf.i.length) return null
  yield
  orient(buf)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(buf.p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(buf.c, 3))
  g.setAttribute('aRoad', new THREE.Float32BufferAttribute(buf.r, 3))
  g.setAttribute('aSurf', new THREE.Float32BufferAttribute(buf.sf, 1))
  g.setIndex(buf.i)
  yield
  g.computeVertexNormals()
  g.computeBoundingSphere()
  const mesh = new THREE.Mesh(g, material)
  mesh.matrixAutoUpdate = false
  mesh.userData.roadOk = true
  mesh.userData.road = true
  mesh.userData.islands = islands
  mesh.userData.medians = medians
  return mesh
}

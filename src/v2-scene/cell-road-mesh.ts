// World v2 road strips of one cell (job J5): a crowned carriageway, shoulders and skirts for every way
// that touches the cell, one merged mesh, one shared material (road-material.ts roadShading).
//
// The cross-section, colours and attributes are v1's (components/world3d/road-mesh.ts addRoadStrips:
// crown 0.07, edge 0.05, shoulder 0.9 m down to -0.02, skirt 0.5 m down to -1.5, `aRoad`/`aSurf` for the
// shader); that file is bound to the route Track, so the rules are copied, not imported. Rows follow the
// J4 profile samples (the terrain's road rows hang from the same samples, so ground and strip agree).
//
// Clip the full pavement triangles at cell boundaries. A road may run
// alongside a boundary without its centreline ever entering the cell.
//
// Junctions (simplified from lib/world3d/junction-ground.ts, which is bound to the route): where a way
// ends on another's side its strip stops at the other's edge and the other's shoulder and skirt open on
// that side; where two ways cross both open. No magenta edge line (the route overlay is J6/J7).
import type { RouteIndex } from '../shared/route-index'
import type { Track } from '../shared/route-track'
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
import { CLASS_WEIGHT, type ProfileClass, type ProfileKind } from '../v2/road-profile'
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

interface JunctionDeck {
  s: number
  main: NetLine
  at: number
  half: number
}

export interface JunctionPlan {
  decks?: JunctionDeck[]
  corner?: { at: number; half: number }[]
  deadStart?: boolean
  deadEnd?: boolean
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
    if (refs.length === 1) {
      // A bike starting or turning around at the last node still needs
      // pavement under the wheel beyond the end of the centreline.
      const { l, k } = refs[0]
      const plan = plans.get(l.wayId)!
      if (k === 0) plan.deadStart = true
      if (k === l.x.length - 1) plan.deadEnd = true
      continue
    }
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
          const mouth = c0 ? planMouth(sideL, a.k === 0, STRIP_HALF_M[a.l.cls], mainL, hb, c0) : null
          // A long diagonal across a narrow path can cut away the
          // entire riding lane on the inside of a curved fork.
          const cut = mouth && a.l.cls === 'path' && Math.abs(mouth.k) > 2 ? null : mouth
          // A fork (too acute for a cut) starts at the node: its end row lies inside the main's surface, same height, no wedge
          const fork = !cut && !!md && STRIP_HALF_M[a.l.cls] <= hb + FORK_WIDER_M
          // Cover the small chord error between the sampled main road
          // and its rendered edge, including the inner side of a bend.
          const trim = cut ? Math.max(0, cut.t0 - .2) : fork ? 0 : hb - .2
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
    // A flat side street laid over a sloping main street forms a ledge
    // across the downhill lane. Carry the main deck across the overlap.
    const arms = refs.reduce((n, { l, k }) => n + (k === 0 || k === l.x.length - 1 ? 1 : 2), 0)
    if (arms === 2) {
      // A sharp bend split across two ways leaves an uncovered sector
      // between square end rows. Fill just the common road footprint.
      const [a, b] = refs
      const plan = plans.get(a.l.wayId)!
      const mitre = a.k === 0 ? plan.mit0 : plan.mit1
      const u = awayDir(mouthLine(a.l, a.k), a.k === 0)
      const v = awayDir(mouthLine(b.l, b.k), b.k === 0)
      const at = a.l.profile.nodeAt[a.k], bt = b.l.profile.nodeAt[b.k]
      if (!mitre && u && v && u[0] * v[0] + u[1] * v[1] > -.9999 &&
          a.l.profile.kind[at] === 'ground' && b.l.profile.kind[bt] === 'ground' &&
          Math.abs(a.l.profile.y[at] - b.l.profile.y[bt]) < .1) {
        plan.corner ??= []
        plan.corner.push({ at, half: Math.min(STRIP_HALF_M[a.l.cls], STRIP_HALF_M[b.l.cls]) })
      }
      continue
    }
    const weight = (l: NetLine, k: number) => {
      const plan = plans.get(l.wayId)!
      const through = k > 0 && k < l.x.length - 1
      const continuation = k === 0 ? plan.mit0 : plan.mit1
      return CLASS_WEIGHT[l.cls] + (through ? .25 : continuation ? .125 : 0)
    }
    const top = Math.max(...refs.map(r => weight(r.l, r.k)))
    for (const { l, k } of refs) {
      if (weight(l, k) >= top || l.profile.straight || l.profile.dive) continue
      const own = l.profile.nodeAt[k]
      const plan = plans.get(l.wayId)!
      for (const main of refs) {
        if (weight(main.l, main.k) !== top) continue
        const at = main.l.profile.nodeAt[main.k]
        if (Math.abs(l.profile.y[own] - main.l.profile.y[at]) > 0.1) continue
        plan.decks ??= []
        plan.decks.push({ s: l.profile.s[own], main: main.l, at, half: STRIP_HALF_M[main.l.cls] })
      }
    }
  }
  return plans
}

/** Steepest bend between two ways that end at one node and are mitred (beyond it they end square and overlap) */
export const MITRE_MAX_RAD = (75 * Math.PI) / 180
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
  if (!best || bestDot <= -1 + 1e-10 || bestDot > -Math.cos(MITRE_MAX_RAD)) return
  const a = ends[best[0]]
  const b = ends[best[1]]
  // Test the actual reach of the mitre. Short links at tile cuts are
  // often nearly straight and can easily accommodate both end rows.
  const skew = Math.sqrt((1 + bestDot) / (1 - bestDot))
  for (const { l } of [a, b]) {
    const half = STRIP_HALF_M[l.cls] + (l.cls === 'path' || l.cls === 'residential' ? 0 : SHOULDER_W + SKIRT_W)
    if (l.profile.s[l.profile.s.length - 1] < 2 * skew * half + .1) return
  }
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

/** The stations of a way: thinned samples inside the trims */
export function stationsOf(l: NetLine, plan: JunctionPlan, far = false): Station[] {
  const p = l.profile
  const n = p.s.length
  if (n < 2) return []
  const total = p.s[n - 1]
  const s0 = plan.trim0
  const s1 = total - plan.trim1
  if (s1 - s0 < 1) return []
  // A 30 m chord can bypass a shallow bend by more than the
  // remaining lane of a narrow trail. Keep the samples near the ride
  // and let thinStations remove only those that stay on the chord.
  const stride = !far && l.cls === 'path' ? 4 : STATION_M[l.cls]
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
  const extend = (end: Station, next: Station) => {
    const d = Math.hypot(end.x - next.x, end.z - next.z)
    if (d < .01 || end.kind !== 'ground') return
    end.x += (end.x - next.x) / d
    end.z += (end.z - next.z) / d
  }
  if (plan.deadStart) extend(out[0], out[1])
  if (plan.deadEnd) extend(out[out.length - 1], out[out.length - 2])
  if (plan.sk1) out[out.length - 1].sk = plan.sk1
  if (plan.mit1) out[out.length - 1].mit = plan.mit1
  if (plan.decks || plan.opens.length) {
    // Preserve the actual junction position even on a long straight.
    // Include a row beyond the merge so any crossfall fades locally.
    const add = (t: number) => {
      if (t <= s0 + g0 || t >= s1 - g1 || out.some(row => Math.abs(row.s - t) < 1.2)) return
      out.push(at(t))
    }
    for (const o of plan.opens) add((o.s0 + o.s1) / 2)
    if (plan.decks) for (const { s } of plan.decks) {
      for (const d of [-16, -10, -5, 0, 5, 10, 16]) add(s + d)
    }
    out.sort((a, b) => a.s - b.s)
  }
  for (const st of out) {
    for (const o of plan.opens) {
      if (st.s >= o.s0 && st.s <= o.s1) {
        if (o.side > 0) st.openL = true
        else st.openR = true
      }
    }
  }
  if (l.widths || plan.decks) return out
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
  kind: ProfileKind
  x: number
  z: number
  /** Left normal */
  lx: number
  lz: number
  y: number
  s: number
  openL: boolean
  openR: boolean
  leftMax: number
  rightMax: number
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

export interface RoadMeshBounds {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

// Carry each side independently through straight rows, stopping at a
// junction or a shared cut. The neighbouring cell must own the same seam.
function easeCaps(rows: RowFrame[], direction: 1 | -1): void {
  for (let i = direction > 0 ? 1 : rows.length - 2; i >= 0 && i < rows.length; i += direction) {
    const a = rows[i - direction], b = rows[i]
    if (a.sk || b.sk || a.openL || a.openR || b.openL || b.openR) continue
    const fade = .34 * Math.abs(b.s - a.s)
    b.leftMax = Math.min(b.leftMax, a.leftMax + fade)
    b.rightMax = Math.min(b.rightMax, a.rightMax + fade)
  }
}

/** The frames of the rows of one way inside the bounds, in runs (a run breaks where the road leaves and re-enters or crosses a tunnel) */
function runsOf(st: Station[], b: RoadMeshBounds, reach: number, trail: boolean, paveTube: boolean): RowFrame[][] {
  const runs: RowFrame[][] = []
  let cur: RowFrame[] = []
  const flush = () => {
    if (cur.length >= 2) {
      easeCaps(cur, 1)
      easeCaps(cur, -1)
      runs.push(cur)
    }
    cur = []
  }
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
          // A single row across a sharp corner shortcuts the whole
          // outside lane. Sweep its outer edge about the mapped vertex.
          // Keep enough pavement inside for the centre guide.
          if (ang > (trail ? .85 : 2) && !s.sk && !s.mit && !s.openL && !s.openR) {
            const count = Math.ceil(ang / .24)
            const start = Math.atan2(d0z, d0x)
            for (let j = 0; j <= count; j++) {
              const angle = start + Math.sign(cross) * ang * j / count
              const row = { ...s, lx: -Math.sin(angle), lz: Math.cos(angle), sk: 0,
                leftMax: cross > 0 ? 1.4 : Infinity, rightMax: cross > 0 ? Infinity : 1.4 }
              if (j === count) return row
              cur.push(row)
            }
          }
          const radius = (l0 + l1) / 2 / ang
          // The path turns toward its left normal (-tz, tx) when cross > 0: that side is the inside
          inner = cross > 0 ? 1 : -1
          innerMax = Math.max(1.55, radius * 0.85)
        }
      }
    }
    let sk = s.sk ?? 0
    if (s.mit) {
      // On the bisector m: o (L + sk t) parallel to m
      const mL = -tz * s.mit[0] + tx * s.mit[1]
      if (Math.abs(mL) > 0.3) sk = Math.max(-MITRE_SK_MAX, Math.min(MITRE_SK_MAX, (s.mit[0] * tx + s.mit[1] * tz) / mL))
    }
    return { kind: s.kind, x: s.x, z: s.z, lx: -tz, lz: tx, y: s.y, s: s.s, openL: s.openL, openR: s.openR, leftMax: inner === 1 ? innerMax : Infinity, rightMax: inner === -1 ? innerMax : Infinity, sk }
  }
  // Keep the entire cross-section even when its centre is in the next cell.
  // An oblique end row can reach well beyond the nominal shoulder width.
  const pad = reach * (2 + MITRE_SK_MAX)
  const near = (a: Station, c: Station) =>
    Math.min(a.x, c.x) <= b.maxX + pad && Math.max(a.x, c.x) >= b.minX - pad &&
    Math.min(a.z, c.z) <= b.maxZ + pad && Math.max(a.z, c.z) >= b.minZ - pad
  for (let k = 0; k < st.length; k++) {
    const s = st[k]
    if ((paveTube || s.kind !== 'tunnel') && (near(s, st[k - 1] ?? s) || near(s, st[k + 1] ?? s))) cur.push(frame(k))
    else flush()
  }
  flush()
  return runs
}

// Clip only boundary triangles. Share each new vertex between its incident
// triangles so interpolated lighting, height and lane paint meet at the seam.
function clipStrip(src: StripBuf, dst: StripBuf, bounds: RoadMeshBounds) {
  const planes = [
    [0, bounds.minX, 1], [0, bounds.maxX, -1],
    [2, bounds.minZ, 1], [2, bounds.maxZ, -1],
  ]
  const cuts = new Map<number, number>()
  const mapped = new Map<number, number>()
  const emit = (i: number) => {
    const old = mapped.get(i)
    if (old !== undefined) return old
    const id = dst.sf.length
    mapped.set(i, id)
    dst.sf.push(src.sf[i])
    for (let j = 3 * i; j < 3 * i + 3; j++) {
      dst.p.push(src.p[j])
      dst.r.push(src.r[j])
      dst.c.push(src.c[j])
    }
    return id
  }
  const stride = src.sf.length + 8 * src.i.length
  for (let i = 0; i < src.i.length; i += 3) {
    let polygon = [src.i[i], src.i[i + 1], src.i[i + 2]]
    for (let k = 0; k < planes.length && polygon.length; k++) {
      const [axis, edge, sign] = planes[k]
      const dist = (v: number) => sign * (src.p[3 * v + axis] - edge)
      if (polygon.every(v => dist(v) >= 0)) continue
      const next: number[] = []
      let a = polygon[polygon.length - 1]
      for (const b of polygon) {
        const da = dist(a), db = dist(b)
        if (da * db < 0) {
          const key = (Math.min(a, b) * stride + Math.max(a, b)) * 4 + k
          let v = cuts.get(key)
          if (v === undefined) {
            v = src.sf.length
            cuts.set(key, v)
            const u = da / (da - db)
            src.sf.push(src.sf[a])
            for (const attr of [src.p, src.r, src.c]) for (let j = 0; j < 3; j++) {
              const from = attr[3 * a + j]
              attr.push(from + (attr[3 * b + j] - from) * u)
            }
            src.p[3 * v + axis] = edge
          }
          next.push(v)
        }
        if (db >= 0) next.push(b)
        a = b
      }
      polygon = next
    }
    for (let j = 2; j < polygon.length; j++) dst.i.push(emit(polygon[0]), emit(polygon[j - 1]), emit(polygon[j]))
  }
}

/** Position of a cross-section vertex of a row */
function vertexAt(f: RowFrame, o: number, ax: { x: number; z: number }): void {
  const oo = Math.max(-f.rightMax, Math.min(f.leftMax, o))
  // A junction end row is skewed along the side road's travel direction t = (lz, -lx), so it lies on the main's edge
  const sh = f.sk ? oo * f.sk : 0
  ax.x = f.x + f.lx * oo + f.lz * sh
  ax.z = f.z + f.lz * oo - f.lx * sh
}

// Project onto the local branch only. A nearby switchback or overpass
// may have the same X/Z, but cannot supply the height of this junction.
function joinHeight(decks: JunctionDeck[], station: number, x: number, z: number, base: number, lateral: number): number {
  let best = Infinity, target = base, width = 0, along = 0
  for (const deck of decks) {
    if (Math.abs(station - deck.s) >= 16) continue
    const { main: { sx, sz, profile: { s, y } }, at, half } = deck
    let first = at
    while (first > 0 && s[at] - s[first] < 24) first--
    for (let i = first; i + 1 < s.length && s[i] - s[at] < 24; i++) {
      const dx = sx[i + 1] - sx[i], dz = sz[i + 1] - sz[i]
      const u = Math.max(0, Math.min(1, ((x - sx[i]) * dx + (z - sz[i]) * dz) / (dx * dx + dz * dz || 1)))
      const d = Math.hypot(x - sx[i] - u * dx, z - sz[i] - u * dz)
      if (d >= best) continue
      best = d
      width = half
      along = Math.abs(station - deck.s)
      target = y[i] + u * (y[i + 1] - y[i])
    }
  }
  if (best >= width + 5) return base
  const fade = Math.max(0, (best - width) / 5, (along - 6) / 10)
  // Keep the crown close to the profile used for terrain carving.
  // Allow the outer edge to bank across the adjoining road.
  const drop = Math.min(.45, .08 + .1 * Math.abs(lateral))
  return base + Math.max(-drop, Math.min(.45, target - base)) * (1 - fade * fade * (3 - 2 * fade))
}

/** The strips of one way into the buffers */
export interface RideDeck {
  track: Track
  index: RouteIndex
  drawn?: Uint8Array
  wayId?: Float64Array
}

// Tile roads may overlap for several metres without sharing an OSM node.
// Fade a low ledge down to the ridden pavement. Leave genuine flyovers,
// the matched way itself and unmatched stretches alone.
function clearLane(ride: RideDeck, id: number, x: number, z: number, y: number): number {
  const { track: t, index, drawn, wayId } = ride
  const { i } = index.nearest(x, z, 7)
  if (i < 0 || !drawn?.[i] || wayId?.[i] === id) return y
  let best = Infinity, floor = y
  for (let j = Math.max(0, i - 1); j <= i && j + 1 < t.n; j++) {
    if (!drawn[j] || !drawn[j + 1]) continue
    const dx = t.x[j + 1] - t.x[j], dz = t.z[j + 1] - t.z[j]
    const u = Math.max(0, Math.min(1, ((x - t.x[j]) * dx + (z - t.z[j]) * dz) / (dx * dx + dz * dz || 1)))
    const d = Math.hypot(x - t.x[j] - u * dx, z - t.z[j] - u * dz)
    if (d >= best) continue
    best = d
    floor = t.y[j] + u * (t.y[j + 1] - t.y[j])
  }
  const rise = y - floor
  if (best >= 6 || rise <= 0 || rise >= 2) return y
  const f = Math.max(0, (best - 2) / 4, (rise - 1.3) / .7)
  return floor + rise * f * f * (3 - 2 * f)
}

type BankToe = (x: number, z: number, y: number) => number

function addWay(output: StripBuf, l: NetLine, plan: JunctionPlan, b: RoadMeshBounds, far = false, bank?: BankToe, ride?: RideDeck | null): void {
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
  const inside = (p: Pick<Station, 'x' | 'z'>) => p.x > b.minX + h + 3 && p.x < b.maxX - h - 3 &&
    p.z > b.minZ + h + 3 && p.z < b.maxZ - h - 3
  const rounded = far ? stations : roundRoadRows(stations, (a, p) => ({ ...a, ...p }),
    (a, c) => a.kind === 'ground' && c.kind === 'ground' && !a.sk && !c.sk && !a.mit && !c.mit &&
      !a.openL && !a.openR && !c.openL && !c.openR && inside(a) && inside(c))
  if (plan.corner) for (const { at, half } of plan.corner) {
    const x = l.sx[at], z = l.sz[at], y = l.profile.y[at]
    if (x + half < b.minX || x - half > b.maxX || z + half < b.minZ || z - half > b.maxZ) continue
    const cap = newStripBuf()
    const sides = 16
    for (let i = 0; i <= sides; i++) {
      const angle = 2 * Math.PI * i / sides
      const radius = i ? half : 0
      cap.p.push(x + radius * Math.cos(angle), y + (i ? EDGE_Y : CROWN_Y) - .005, z + radius * Math.sin(angle))
      cap.c.push(ASPHALT_C.r, ASPHALT_C.g, ASPHALT_C.b)
      cap.sf.push(sid)
      cap.r.push(0, l.profile.s[at], -1)
      if (i) cap.i.push(0, i, i % sides + 1)
    }
    clipStrip(cap, output, b)
  }
  // Keep a queryable deck under the rider and guide all the way through a tube.
  // The structure floor below it fills the gap from the shoulders to the walls.
  const paveTube = !far && !l.profile.dive
  for (const run of runsOf(rounded, b, h + 2.5, l.cls === 'path' && !far, paveTube)) {
    const buf = run.every(f => !f.sk && inside(f)) ? output : newStripBuf()
    const decks = plan.decks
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
          const onDeck = decks?.some(d => Math.abs(f.s - d.s) < 16)
          for (const v of verts) {
            const offset = v.o === 0 ? 0 : v.o + Math.sign(v.o) * (half - h)
            vertexAt(f, offset, tmp)
            let base = onDeck && decks ? joinHeight(decks, f.s, tmp.x, tmp.z, f.y, offset) : f.y
            if (ride?.drawn && !far && f.kind === 'ground') base = clearLane(ride, l.wayId, tmp.x, tmp.z, base)
            const foot = v.y === SKIRT_Y && toe && !f.sk && inside(f)
              ? toe(tmp.x, tmp.z, base) : base + v.y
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
    if (buf !== output) clipStrip(buf, output, b)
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
      sh.vertexShader = 'attribute vec4 aStone;\nvarying vec4 vStone;\n' + sh.vertexShader.replace(
        '#include <begin_vertex>', '#include <begin_vertex>\nvStone = aStone;')
      sh.fragmentShader = '#define RP_STONE\nvarying vec4 vStone;\n' + sh.fragmentShader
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
  float rWheelD = (rAx - rTrackPos) / 0.42;
  float rWheel = exp(-rWheelD * rWheelD);
  float rGutter = smoothstep(max(0.2, vRoadUv.z - 0.45), vRoadUv.z, rAx);
  // Weathering follows the shoulder instead of a repeating grid of repairs.
  float rWear = rpNoise(vec2(vRoadUv.x * 1.25, vRoadUv.y * .24));
  float rDust = smoothstep(.40, .82, rWear) * smoothstep(.0, .76, rAx - vRoadUv.z + .86);
  diffuseColor.rgb *= 1.0 + .072 * rWheel - .13 * rGutter + .075 * (rWear - .5);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.28,.225,.16), .24 * rDust);
}
` : ''}if (vRoadUv.z >= 3.0 && floor(vSurf + 0.5) < 0.5) {
  vec2 mfw = fwidth(vRoadUv.xy);
  float mfade = 1.0 - smoothstep(0.25, 0.6, max(mfw.x, mfw.y));
  float ax = abs(vRoadUv.x);
${painted ? '  mfade *= 0.74 + 0.24 * rpNoise(vRoadW.xz * 0.9);\n' : ''}  // Filter both ends of each 3.42 m stripe as well as its width.
  float dashDist = abs(fract(vRoadUv.y / 9.0 - .19 + .5) - .5) * 9.0;
  float dashAA = max(.015, .5 * mfw.y);
  float dash = (1.0 - smoothstep(0.1, 0.1 + max(0.08, mfw.x * 1.5)${wx ? ' + 0.05 * wxWet' : ''}, ax)) * (1.0 - smoothstep(1.71 - dashAA, 1.71 + dashAA, dashDist));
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
  float rSheenD = (abs(vRoadUv.x) - vRoadUv.z * .45) / .48;
  float rWheelS = vRoadUv.z > .5 ? exp(-rSheenD * rSheenD) : 0.;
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
  m.customProgramCacheKey = () => 'fx-road7-v2mark' + (wx ? '-wx' : '') + (rl ? '-rl' : '') + (painted ? '-s10-stone' : '')
  m.userData.shared = true
  return m
}

/** The strips of every line, as one mesh (null when nothing to draw) */
export function* buildRoadMesh(lines: readonly NetLine[], bounds: RoadMeshBounds, material: THREE.Material, far?: ReadonlySet<number>, bank?: BankToe, ride?: RideDeck | null): Steps<THREE.Mesh | null> {
  const plans = yield* junctionPlansSteps(lines)
  const buf = newStripBuf()
  let mark = performance.now()
  for (const l of lines) {
    // Only ways that can reach the cell
    addWay(buf, l, plans.get(l.wayId)!, bounds, far?.has(l.wayId) ?? false, bank, ride)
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

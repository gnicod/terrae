// World v2 junction probe (job J13b), pure: do the ways that meet at an OSM node meet cleanly?
//
// For every node more than one way touches, inside the bounds asked for:
//   T (a way ends on the side of another): the side road's strip stops at `junctionTrim` from the node; the height of its profile
//     there against the other's surface at the node is the STEP; the side road's end point against the other's edge is a GAP
//     (it stops short) or an OVERLAP (its end lies inside the other's carriageway by more than a corner's worth)
//   X (two ways through one node) and ends meeting ends: the two profile heights at the node are the step (the node solve gives them
//     one height; an eased profile that hit a grade cap would not)
// A junction is bad when its step exceeds STEP_TOL_M, or it has an overlap or a gap. Heights are the profile's, which the road
// mesh rows and the terrain's road rows both hang from, so a profile step is a drawn step.
// J13b pass 3 (founder, 2026-10-14: junctions perfect, no exemptions): every class counts. Short connectors, forks, wider side
// roads, joins on a deck, abutments, rings (open, slanted, no island) and medians (steeper across than a verge) are all measured
// and a bad one is in `bad`; `badBy` says which class it is.
import { STRIP_HALF_M } from './cell-terrain'
import { awayDir, dirNear, distToMain, mouthCorner, mouthCut, planMouth, pointAlong, type MouthLine } from './junction-geometry'
import { emptyMedianStats, findMedians, islandTop, MEDIAN_SLOPE_MAX, medianStats, type MedianStats } from './medians'
import { emptyRingStats, findRings, RING_LEVEL_TOL_M, ringStats, type RingStats } from './roundabouts'
import type { ProfileClass } from './road-profile'

/** A side road ends this far (plus the other's half width) from the node: where cell-road-mesh trims it */
export const JUNCTION_TRIM_MARGIN_M = 0.4
export const junctionTrim = (otherHalfM: number): number => otherHalfM + JUNCTION_TRIM_MARGIN_M
/** Height step between the surfaces of two ways at a junction that reads as a ledge, metres */
export const STEP_TOL_M = 0.05
/** A side road's end this far past the other's edge has left a gap (the trim leaves JUNCTION_TRIM_MARGIN_M) */
export const GAP_TOL_M = 1.2
/** A side road's end this far inside the other's carriageway is an overlap */
export const OVERLAP_TOL_M = 1.6
/** A side way with less than this between its junction and the next one (or its end) is a short connector (a class of its own, measured like any other) */
export const SHORT_WAY_M = 24

export interface JunctionLine {
  wayId: number
  cls: ProfileClass
  /** junction=roundabout */
  rb?: boolean
  /** One-way direction against the vertex order and the profile samples' positions: for the dual-carriageway islands */
  ow?: 1 | -1 | 0
  name?: string
  ref?: string
  sx?: ArrayLike<number>
  sz?: ArrayLike<number>
  /** OSM node id of each vertex (0: a point the bend smoothing inserted) */
  osm: ArrayLike<number>
  x: ArrayLike<number>
  z: ArrayLike<number>
  profile: { s: ArrayLike<number>; y: ArrayLike<number>; nodeAt: ArrayLike<number>; straight?: boolean; kind?: ArrayLike<string> }
}

export interface JunctionHit {
  node: number
  kind: 'T' | 'X' | 'end' | 'abut' | 'deck' | 'ring' | 'median'
  /** The class it is counted in (badBy) */
  cls2?: string
  /** Way ids involved: the side road (T) or the first of the pair, then the other */
  ways: [number, number]
  x: number
  z: number
  step: number
  gap: number
  overlap: number
  why: Array<'step' | 'gap' | 'overlap'>
  /** The cut length along the side road (0: no cut) */
  t0: number
  /** Classes (side, main) and how far the two ways' own heights at the node are apart (0: the node was solved, one height) */
  cls: [ProfileClass, ProfileClass]
  nodeDiff: number
  /** The side way's height less the node's at 0, 2, 4.6, 9, 12, 20 m from the node along it (a diagnosis aid) */
  ramp: number[]
  /** The kinds of profile sample within 9 m of the node on the side way (ground, bridge, tunnel, cutting) */
  kinds: string
  /** Did the node get a solved height (an unsolved one keeps each way's own DEM height and no level mouth) */
  solved: boolean
}

export interface JunctionProbeResult {
  /** Junctions looked at (T, X and end-end) */
  junctions: number
  T: number
  X: number
  /** Bad ones (a step over STEP_TOL_M, a gap or an overlap), every class */
  bad: number
  /** The bad ones by class: T, X, end, short, fork, wide, deck, abut, ring-open, ring-slanted, ring-island, median */
  badBy: Record<string, number>
  worstStep: number
  /** Junctions on a short connector (SHORT_WAY_M or shorter than its two mouth cuts) */
  short: number
  /** Bad ones at a node that never got a solved height */
  unsolved: number
  /** Side roads leaving the main at a very acute angle (a fork starts at the node, no wedge to check) */
  forks: number
  /** T joins whose side road is wider than the main (it ends on a narrower road across it) */
  wider: number
  /** Joins at the middle of a bridge or tunnel (stairs and ramps onto a deck): the side way against the deck's height at the node */
  deckJoins: number
  /** Bridge and tunnel ends meeting a road, and the ones with a step */
  abut: number
  abutBad: number
  /** The roundabouts among the lines: slanted, open and island-less rings are each a bad one */
  rings: RingStats
  /** Dual carriageways found, and the ones steeper across than a verge somewhere (their island has a wall face there) */
  medians: MedianStats
  /** Medians built with a retaining wall face (a bad one is an island whose drawn top is steeper than a verge) */
  medianWalls: number
  /** The rings looked at (centre, radius, island radius), for finding one near a route */
  ringList: Array<{ x: number; z: number; r: number; island: number; roundness: number; closed: boolean; ways: number[] }>
  /** The first few offenders, worst step first */
  worst: JunctionHit[]
}

export const emptyJunctions = (): JunctionProbeResult => ({ junctions: 0, T: 0, X: 0, bad: 0, badBy: {}, medianWalls: 0, worstStep: 0, short: 0, unsolved: 0, abut: 0, abutBad: 0, forks: 0, wider: 0, deckJoins: 0, rings: emptyRingStats(), medians: emptyMedianStats(), ringList: [], worst: [] })

/** The profile height at `s` metres along the way (clamped to its ends) */
export function heightAtS(p: JunctionLine['profile'], s: number): number {
  const n = p.s.length
  if (!n) return 0
  if (s <= p.s[0]) return p.y[0]
  if (s >= p.s[n - 1]) return p.y[n - 1]
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (p.s[m] <= s) lo = m
    else hi = m
  }
  const t = (s - p.s[lo]) / (p.s[hi] - p.s[lo] || 1)
  return p.y[lo] + (p.y[hi] - p.y[lo]) * t
}

function kindsNear(l: JunctionLine, k: number): string {
  const kind = l.profile.kind
  if (!kind) return ''
  const sn = l.profile.s[l.profile.nodeAt[k]]
  const out = new Set<string>()
  for (let i = 0; i < l.profile.s.length; i++) if (Math.abs(l.profile.s[i] - sn) <= 9) out.add(kind[i])
  return [...out].join('+')
}

/** Metres of the side way free of other junctions around its node: to the next node shared with another way (or the way's ends) */
function freeRun(r: { l: JunctionLine; k: number }, byNode: Map<number, unknown[]>): number {
  const p = r.l.profile
  const here = p.s[p.nodeAt[r.k]]
  let best = p.s.length ? p.s[p.s.length - 1] : 0
  for (let k = 0; k < r.l.osm.length; k++) {
    if (k === r.k || p.nodeAt[k] === undefined) continue
    if ((byNode.get(r.l.osm[k])?.length ?? 0) < 2) continue
    best = Math.min(best, Math.abs(p.s[p.nodeAt[k]] - here))
  }
  return best
}

/** A way as the mesh draws it: its profile samples (the polyline when a test gives no separate samples) */
const mouthLine = (l: JunctionLine, k: number): MouthLine => ({ x: l.sx ?? l.x, z: l.sz ?? l.z, s: l.profile.s, at: l.profile.nodeAt[k] })

const nodeS = (l: JunctionLine, k: number) => l.profile.s[l.profile.nodeAt[k]]
const nodeY = (l: JunctionLine, k: number) => l.profile.y[l.profile.nodeAt[k]]

export function probeJunctions(lines: readonly JunctionLine[], inBounds: (x: number, z: number) => boolean, keep = 12, solved: (node: number) => boolean = () => true): JunctionProbeResult {
  const out = emptyJunctions()
  const byNode = new Map<number, Array<{ l: JunctionLine; k: number }>>()
  for (const l of lines) {
    for (let k = 0; k < l.osm.length; k++) {
      const id = l.osm[k]
      if (!id || l.profile.nodeAt[k] === undefined) continue
      let list = byNode.get(id)
      if (!list) byNode.set(id, (list = []))
      list.push({ l, k })
    }
  }
  const hits: JunctionHit[] = []
  const bad = (c: string) => {
    out.bad++
    out.badBy[c] = (out.badBy[c] ?? 0) + 1
  }
  for (const [node, refs] of byNode) {
    if (refs.length < 2) continue
    const r0 = refs[0]
    if (!inBounds(r0.l.x[r0.k], r0.l.z[r0.k])) continue
    // Each pair once: a side road against each way it ends on, through ways and ends against each other by height
    for (let i = 0; i < refs.length; i++) {
      for (let j = i + 1; j < refs.length; j++) {
        const a = refs[i]
        const b = refs[j]
        if (a.l === b.l) continue
        // A tagged bridge or tunnel is one straight line between its ends: a ramp or portal, not a junction mouth
        if (a.l.profile.straight || b.l.profile.straight) {
          const inner = (r: { l: JunctionLine; k: number }) => !!r.l.profile.straight && r.k > 0 && r.k < r.l.x.length - 1
          if (inner(a) || inner(b)) {
            // A stair or ramp onto the deck: it must meet the deck's own height at the node
            out.deckJoins++
            const step = Math.abs(nodeY(a.l, a.k) - nodeY(b.l, b.k))
            out.worstStep = Math.max(out.worstStep, step)
            if (step > STEP_TOL_M) {
              bad('deck')
              hits.push({ node, kind: 'deck', cls2: 'deck', ways: [a.l.wayId, b.l.wayId], x: a.l.x[a.k], z: a.l.z[a.k], step, gap: 0, overlap: 0, why: ['step'], t0: 0, cls: [a.l.cls, b.l.cls], nodeDiff: step, ramp: [], kinds: `${a.l.profile.straight ? 'S' : 'r'}${b.l.profile.straight ? 'S' : 'r'}`, solved: solved(node) })
            }
            continue
          }
          // The abutment: where a deck or tunnel ends on a road both stand at the node's height, no step at the ramp's foot
          out.abut++
          const step = Math.abs(nodeY(a.l, a.k) - nodeY(b.l, b.k))
          out.worstStep = Math.max(out.worstStep, step)
          if (step > STEP_TOL_M) {
            bad('abut')
            out.abutBad++
            hits.push({ node, kind: 'abut', cls2: 'abut', ways: [a.l.wayId, b.l.wayId], x: a.l.x[a.k], z: a.l.z[a.k], step, gap: 0, overlap: 0, why: ['step'], t0: 0, cls: [a.l.cls, b.l.cls], nodeDiff: step, ramp: [], kinds: `${a.l.profile.straight ? 'S' : 'r'}${b.l.profile.straight ? 'S' : 'r'} ${a.l.profile.kind ? kindsNear(a.l, a.k) : ''}/${b.l.profile.kind ? kindsNear(b.l, b.k) : ''}`, solved: solved(node) })
          }
          continue
        }
        const aEnd = a.k === 0 || a.k === a.l.x.length - 1
        const bEnd = b.k === 0 || b.k === b.l.x.length - 1
        let side = a
        let main = b
        let kind: JunctionHit['kind'] = 'X'
        if (aEnd && !bEnd) {
          kind = 'T'
        } else if (bEnd && !aEnd) {
          side = b
          main = a
          kind = 'T'
        } else if (aEnd && bEnd) kind = 'end'
        const run = kind !== 'X' ? freeRun(side, byNode) : Infinity
        let isShort = run < SHORT_WAY_M
        out.junctions++
        if (kind === 'T') out.T++
        else if (kind === 'X') out.X++
        const x = main.l.x[main.k]
        const z = main.l.z[main.k]
        const nodeH = nodeY(main.l, main.k)
        let step: number
        let gap = 0
        let overlap = 0
        let t0 = 0
        let fork = false
        let wider = false
        if (kind === 'T') {
          const hb = STRIP_HALF_M[main.l.cls]
          const hs = STRIP_HALF_M[side.l.cls]
          const first = side.k === 0
          const sideL = mouthLine(side.l, side.k)
          const mainL = mouthLine(main.l, main.k)
          const away = awayDir(sideL, first)
          const md = dirNear(mainL.x, mainL.z, mainL.at)
          const c0 = md && away ? mouthCut(away, md, hb, first) : null
          const cut = c0 ? planMouth(sideL, first, hs, mainL, hb, c0) : null
          // Too acute for a cut: a fork starts at the node inside the main's surface (cell-road-mesh FORK_WIDER_M)
          fork = !cut && !!md && hs <= hb + 0.3
          if (fork) out.forks++
          t0 = cut ? cut.t0 : 0
          const trim = cut ? cut.t0 : fork ? 0 : junctionTrim(hb)
          const sEnd = nodeS(side.l, side.k) + (first ? trim : -trim)
          step = Math.abs(heightAtS(side.l.profile, sEnd) - nodeH)
          // The end row's two outer corners against the main's drawn edge: short of it is a gap, past it an overlap
          // A side road wider than the main (a road ending on a footway across it) has no edge to meet: its step still counts
          wider = !cut && !fork && hs > hb + 0.3
          if (wider) out.wider++
          for (const o of fork || wider ? [] : [-hs, hs]) {
            let ex: number
            let ez: number
            if (cut) [ex, ez] = mouthCorner(sideL, first, cut, o)
            else {
              const p = pointAlong(sideL, first, trim)
              ex = p.x + (first ? -p.az : p.az) * o
              ez = p.z + (first ? p.ax : -p.ax) * o
            }
            const d = distToMain(mainL, ex, ez)
            gap = Math.max(gap, d - hb)
            overlap = Math.max(overlap, hb - d)
          }
          gap = Math.max(0, gap)
          overlap = Math.max(0, overlap)
        } else {
          step = Math.abs(nodeY(side.l, side.k) - nodeH)
        }
        if (kind === 'T' && run < 2 * t0 + 12) isShort = true
        if (isShort) out.short++
        out.worstStep = Math.max(out.worstStep, step)
        const why: JunctionHit['why'] = []
        if (step > STEP_TOL_M) why.push('step')
        if (gap > GAP_TOL_M) why.push('gap')
        if (overlap > OVERLAP_TOL_M) why.push('overlap')
        if (why.length) {
          const c2 = isShort ? 'short' : fork ? 'fork' : wider ? 'wide' : kind
          bad(c2)
          if (!solved(node)) out.unsolved++
          hits.push({ node, kind, cls2: c2, ways: [side.l.wayId, main.l.wayId], x, z, step, gap, overlap, why, t0, cls: [side.l.cls, main.l.cls], nodeDiff: Math.abs(nodeY(side.l, side.k) - nodeH), ramp: [0, 2, 4.6, 9, 12, 20].map((d) => +(heightAtS(side.l.profile, nodeS(side.l, side.k) + (side.k === 0 ? d : -d)) - nodeH).toFixed(2)), kinds: `${kindsNear(side.l, side.k)} run${run.toFixed(0)}`, solved: solved(node) })
        }
      }
    }
  }
  const found = findRings(lines)
  const rs = ringStats(found, inBounds)
  out.rings = rs
  out.ringList = found.filter((r) => inBounds(r.x, r.z)).map((r) => ({ x: r.x, z: r.z, r: r.r, island: r.island, roundness: r.roundness, closed: r.closed, ways: r.wayIds }))
  // A ring is one level surface, closed, with its island: each failing ring is one bad junction (its first failing reason)
  for (const r of found) {
    if (!inBounds(r.x, r.z)) continue
    const c2 = !r.closed ? 'ring-open' : r.spread > RING_LEVEL_TOL_M ? 'ring-slanted' : r.bare ? 'ring-island' : ''
    if (!c2) continue
    bad(c2)
    hits.push({ node: 0, kind: 'ring', cls2: c2, ways: [r.wayIds[0], r.wayIds[r.wayIds.length - 1]], x: r.x, z: r.z, step: r.spread, gap: r.closed ? 0 : 1, overlap: 0, why: r.spread > RING_LEVEL_TOL_M ? ['step'] : ['gap'], t0: 0, cls: ['residential', 'residential'], nodeDiff: 0, ramp: [], kinds: `r ${r.r.toFixed(1)} round ${r.roundness.toFixed(2)} ways ${r.wayIds.length} holes ${r.faces} bare ${r.bare}`, solved: true })
  }
  const meds = findMedians(lines.filter((l) => l.sx && l.sz && l.ow).map((l) => ({ wayId: l.wayId, cls: l.cls, ow: l.ow!, name: l.name, ref: l.ref, sx: l.sx!, sz: l.sz!, y: l.profile.y })))
  out.medians = medianStats(meds, inBounds)
  for (const m of meds) {
    const p = m.points[Math.floor(m.points.length / 2)]
    if (!inBounds(p.ax, p.az)) continue
    out.medianWalls += m.walls ? 1 : 0
    // The island as drawn (islandTop): its top steeper across than a verge is a bad one (the rest of a step is the wall face)
    let drawn = 0
    for (const q of m.points) {
      const t = islandTop(q)
      drawn = Math.max(drawn, Math.abs(t.b - t.a) / Math.max(Math.hypot(q.bx - q.ax, q.bz - q.az), 0.5))
    }
    if (drawn <= MEDIAN_SLOPE_MAX + 1e-6) continue
    bad('median')
    let worst = m.points[0]
    for (const q of m.points) if (Math.abs(q.by - q.ay) > Math.abs(worst.by - worst.ay)) worst = q
    const la = lines.find((l) => l.wayId === m.a)
    const lb = lines.find((l) => l.wayId === m.b)
    const kAt = (l: JunctionLine | undefined, i: number | undefined) => (l?.profile.kind && i !== undefined ? `${l.profile.kind[i]}${l.profile.straight ? 'S' : ''}` : '?')
    hits.push({ node: 0, kind: 'median', cls2: 'median', ways: [m.a, m.b], x: worst.ax, z: worst.az, step: Math.abs(worst.by - worst.ay), gap: 0, overlap: 0, why: ['step'], t0: 0, cls: [la?.cls ?? 'primary', lb?.cls ?? 'primary'], nodeDiff: 0, ramp: [], kinds: `slope ${m.crossSlope.toFixed(2)} wide ${m.widest.toFixed(1)} n ${m.points.length} ${kAt(la, worst.ia)}/${kAt(lb, worst.ib)} y ${worst.ay.toFixed(1)}/${worst.by.toFixed(1)}`, solved: true })
  }
  hits.sort((p, q) => q.step - p.step)
  out.worst = hits.slice(0, keep)
  return out
}

export function mergeJunctions(into: JunctionProbeResult, from: JunctionProbeResult, keep = 12): JunctionProbeResult {
  into.junctions += from.junctions
  into.T += from.T
  into.X += from.X
  into.bad += from.bad
  into.medianWalls += from.medianWalls
  for (const [k, v] of Object.entries(from.badBy)) into.badBy[k] = (into.badBy[k] ?? 0) + v
  into.short += from.short
  into.forks += from.forks
  into.wider += from.wider
  into.deckJoins += from.deckJoins
  into.abut += from.abut
  into.abutBad += from.abutBad
  into.unsolved += from.unsolved
  for (const k of Object.keys(from.rings) as Array<keyof RingStats>) into.rings[k] += from.rings[k]
  into.medians.medians += from.medians.medians
  into.medians.steep += from.medians.steep
  into.ringList = [...into.ringList, ...from.ringList]
  into.worstStep = Math.max(into.worstStep, from.worstStep)
  into.worst = [...into.worst, ...from.worst].sort((p, q) => q.step - p.step).slice(0, keep)
  return into
}

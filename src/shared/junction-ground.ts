// Where painted roads must meet geometry exactly, the terrain gets a few more points and
// its own heights (corridor.ts GroundPads):
// - junction mouths: a dense patch beside our road, lifted level with our asphalt edge on
//   the painted mouth and its shoulder (road-paint.ts mouthLift), so the side road runs
//   onto our road with no step
// - roundabouts: the ring and its island on one level
// - side-road deck ends: the ground meets the deck, so the painted approach runs onto it
// Pure (no three.js).

import { pause, runSync, type Steps } from './steps'
import type { GroundPads } from './corridor'
import type { RouteIndex } from './route-index'
import { tangentAt, trackAt, type Track } from './route-track'
import { MOUTH_LIFT_Y, OUR_HALF_M, type PaintSample, type RoadPaint } from './road-paint'
import type { SideRoad } from './side-roads'
import { canonicalS, type LegMerge } from './route-legs'

/** Offsets beside our road (metres from the centre line, on the mouth's side) of the mouth patch rows */
export const MOUTH_OFFSETS = [2.95, 3.45, 3.95, 5.2, 7.5] as const
/** The lift holds level with our edge out to this far from our centre line, then eases back by MOUTH_EASE_M */
export const MOUTH_LEVEL_M = 6
export const MOUTH_EASE_M = 14
/** Ground around a roundabout sits this far under the ring's level (the paint lies on it) */
const RING_SINK_M = 0.03

export interface RingBase {
  x: number
  z: number
  /** Ring road centre-line radius */
  r: number
  /** Ring level */
  y: number
}

export interface PadInput {
  paint: RoadPaint
  route: Track
  index: RouteIndex
  rings?: RingBase[]
  /** Side-road bridge decks */
  bridges?: SideRoad[]
  /** Patch row spacing along our road (phones sparser) */
  step?: number
  /** Passes merged onto earlier ones (route-legs.ts): their points map onto the road as drawn */
  legs?: LegMerge
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Our road's height at the point of its centre line nearest (x, z), interpolated (not the nearest 4 m sample) */
export function routeYAt(route: Track, index: RouteIndex, x: number, z: number, maxR = 40): { y: number; d: number; s: number } | null {
  const n = index.nearest(x, z, maxR + route.s[1])
  if (n.i < 0) return null
  let best = Infinity
  let by = route.y[n.i]
  let bs = route.s[n.i]
  for (const j of [n.i - 1, n.i]) {
    if (j < 0 || j + 1 >= route.n) continue
    const vx = route.x[j + 1] - route.x[j]
    const vz = route.z[j + 1] - route.z[j]
    const len2 = vx * vx + vz * vz
    const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - route.x[j]) * vx + (z - route.z[j]) * vz) / len2)) : 0
    const d = Math.hypot(route.x[j] + vx * u - x, route.z[j] + vz * u - z)
    if (d < best) {
      best = d
      by = route.y[j] + (route.y[j + 1] - route.y[j]) * u
      bs = route.s[j] + (route.s[j + 1] - route.s[j]) * u
    }
  }
  return best <= maxR ? { y: by, d: best, s: bs } : null
}

interface DeckEnd {
  x: number
  z: number
  /** Unit direction out of the deck */
  ux: number
  uz: number
  y: number
  half: number
}

/** The pads: mouth patches, roundabout rings, deck ends */
export function groundPads(input: PadInput): GroundPads {
  return runSync(groundPadsSteps(input))
}

/** groundPads in steps (a yield every few mouths), for the streaming world */
export function* groundPadsSteps({ paint, route, index, rings = [], bridges = [], step = 1, legs }: PadInput): Steps<GroundPads> {
  const points: Array<[number, number]> = []
  /** Metres along our route of each mouth pad point (NaN for the others): its road height is exact there */
  const padS: number[] = []
  /** ... and its offset from our centre line */
  const padO: number[] = []
  const windows: Array<{ s0: number; s1: number; side: 1 | -1 }> = []
  // Around each stretch where the mouth's lifted ground meets our road: rows at our edge every
  // `step`, sparser rows further out (the lift eases back by MOUTH_EASE_M)
  const addRows = (s0: number, s1: number, side: 1 | -1, offsets: readonly number[], every: number) => {
    const n = Math.max(1, Math.round((s1 - s0) / every))
    for (let q = 0; q <= n; q++) {
      const s = s0 + ((s1 - s0) * q) / n
      const p = trackAt(route, s)
      const [tx, tz] = tangentAt(route, s)
      for (const o of offsets) {
        const x = p.x - tz * o * side
        const z = p.z + tx * o * side
        // Inside a bend tighter than the offset (or a hairpin's other leg): not this mouth's ground
        if (o > 3 && index.distanceToLine(x, z, o + 1).d < o - 0.3) continue
        points.push([x, z])
        padS.push(s)
        padO.push(o)
      }
    }
  }
  const plan = paint.shoulderPlan()
  yield
  let fi = 0
  for (const f of plan.flat) {
    if (pause(++fi, 6)) yield
    const s0 = Math.max(0, f.s0 - 3)
    const s1 = Math.min(route.total, f.s1 + 3)
    windows.push({ s0: s0 - 2, s1: s1 + 2, side: f.side })
    // Our edge's rows where the paint meets it (the openings); along the rest of the level stretch
    // two edge rows, sparser (the lifted ground stays flat right up to our edge: no tilted facet
    // catching the sun on the painted mouth); the outer rows over the whole stretch
    const opens = plan.open.filter((o) => o.side === f.side && o.s1 > f.s0 - 1 && o.s0 < f.s1 + 1).map((o) => [Math.max(0, o.s0 - 1.5), Math.min(route.total, o.s1 + 1.5)] as const)
    // With rows on our centre line and wheel track too, so no ground triangle spans our road from the
    // lifted mouth edge to the far side (the clearance pass would then sink the mouth edge)
    for (const [a, b] of opens) addRows(a, b, f.side, [0, 1.5, ...MOUTH_OFFSETS.slice(0, 3)], step)
    let at = s0
    for (const [a, b] of [...opens, [s1, s1] as const].sort((p, q) => p[0] - q[0])) {
      if (a - at > step) addRows(at, a - step / 2, f.side, [MOUTH_OFFSETS[0], MOUTH_OFFSETS[2]], step * 1.5)
      at = Math.max(at, b + step / 2)
    }
    addRows(s0, s1, f.side, MOUTH_OFFSETS.slice(3), step * 3)
  }
  const inWindow = (s: number, side: 1 | -1) => {
    if (legs && legs.any) ({ s, side } = canonicalS(legs, route, s, side))
    return windows.some((w) => w.side === side && s >= w.s0 && s <= w.s1)
  }
  yield
  // Roundabouts: circles at the island, the ring's edges and beyond (not on our road)
  for (const g of rings) {
    for (const rr of [g.r - 4.5, g.r - 2, g.r, g.r + 2.5, g.r + 5, g.r + 9]) {
      if (rr < 1) continue
      const n = Math.max(8, Math.ceil((2 * Math.PI * rr) / 3))
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2
        const x = g.x + Math.cos(a) * rr
        const z = g.z + Math.sin(a) * rr
        if (index.distanceToLine(x, z, 6).d < 4.6) continue
        points.push([x, z])
        padS.push(NaN)
        padO.push(NaN)
      }
    }
  }
  // Deck ends: rows across each end of a side-road bridge, out along the approach
  const ends: DeckEnd[] = []
  for (const b of bridges) {
    const t = b.track
    if (t.n < 2) continue
    for (const atStart of [true, false]) {
      const i = atStart ? 0 : t.n - 1
      const j = atStart ? 1 : t.n - 2
      const dx = t.x[i] - t.x[j]
      const dz = t.z[i] - t.z[j]
      const len = Math.hypot(dx, dz) || 1
      const e: DeckEnd = { x: t.x[i], z: t.z[i], ux: dx / len, uz: dz / len, y: t.y[i], half: b.spec.half }
      ends.push(e)
      for (const a of [0, 1.5, 3, 5, 8, 12]) {
        for (const l of [0, e.half * 0.5, e.half, e.half + 1, e.half + 2.5]) {
          for (const sg of l === 0 ? [1] : [-1, 1]) {
            const x = e.x + e.ux * a - e.uz * l * sg
            const z = e.z + e.uz * a + e.ux * l * sg
            if (index.distanceToLine(x, z, 6).d < 4.6) continue
            points.push([x, z])
            padS.push(NaN)
            padO.push(NaN)
          }
        }
      }
    }
  }
  const tmp: PaintSample = { edge: Infinity, lat: 0, along: 0, surf: 0.5, road: -1 }
  return {
    points,
    dropCorridor: (_x, _z, offset, s) => offset !== 0 && Math.abs(offset) > 2 && Math.abs(offset) < 12 && inWindow(s, offset > 0 ? -1 : 1),
    skipClearance: (s, offset) => Math.abs(offset) >= 1.4 && inWindow(s, offset > 0 ? -1 : 1),
    adjust: (x, z, h, pad, onSide = 0) => {
      let out = h
      // Roundabouts: the ring and its island level (our road's corridor keeps its own)
      for (const g of rings) {
        const dx = x - g.x
        const dz = z - g.z
        if (Math.abs(dx) > g.r + 13 || Math.abs(dz) > g.r + 13) continue
        const d = Math.hypot(dx, dz)
        if (d > g.r + 13) continue
        const nr = index.distanceToLine(x, z, 5)
        if (nr.d < 4.4) continue
        const w = 1 - smoothstep(g.r + 4.5, g.r + 12, d)
        out = out + (g.y - RING_SINK_M - out) * w
      }
      for (const e of ends) {
        const px = x - e.x
        const pz = z - e.z
        const a = px * e.ux + pz * e.uz
        if (a < -0.5 || a > 14) continue
        const l = Math.abs(px * -e.uz + pz * e.ux)
        if (l > e.half + 4) continue
        const w = (1 - smoothstep(3, 12, a)) * (1 - smoothstep(e.half + 1.5, e.half + 4, l))
        out = out + (e.y + MOUTH_LIFT_Y - out) * w
      }
      // Mouths last: the side road runs level onto our edge
      // Pad rows on and in our road (centre, wheel track) keep the usual cut under it
      const lift = pad >= 0 && padO[pad] < OUR_HALF_M - 0.1 ? 0 : paint.mouthLift(x, z, tmp)
      if (lift > 0) {
        const r = routeYAt(route, index, x, z, MOUTH_EASE_M + 2)
        // Pad points are beside our edge by construction (on a bend the polyline can pass a few cm nearer)
        if (r && (pad >= 0 && Number.isFinite(padS[pad]) ? true : r.d >= OUR_HALF_M - 0.1)) {
          // A pad point beside our road takes the road's height at its own row (the road is level across)
          const ps = pad >= 0 ? padS[pad] : NaN
          const level = (Number.isFinite(ps) ? trackAt(route, ps).y : r.y) + MOUTH_LIFT_Y
          // On a side road whose own profile holds the ground (side-road-ground.ts: level with ours
          // out to MOUTH_LEVEL_M, then no steeper than its cap), that profile wins past the level
          // stretch: the usual ease back to the ground on top of it made a 35-45% ramp where our
          // road sits metres under the DEM (Tibidabo, Annecy, 2026-10-11)
          const ease = smoothstep(MOUTH_LEVEL_M, MOUTH_EASE_M, r.d)
          const k = r.d > MOUTH_LEVEL_M ? Math.max(ease, onSide) : ease
          const target = level + (out - level) * k
          out = out + (target - out) * lift
        }
      }
      return out
    },
  }
}

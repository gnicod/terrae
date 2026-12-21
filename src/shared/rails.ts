// Railways from OpenMapTiles (`transportation`, class rail): which lines are drawn, clipped to
// their tile so a line in two tiles' buffers is drawn once, their height along the ground (or
// a bridge deck), the level crossings where one meets our road at grade, and the long lines
// trains run on (pieces chained across tiles and chunks). Pure.

import type { RouteIndex } from './route-index'
import type { Track } from './route-track'
import { stretchAt, type Stretch } from './structures'

/** Rail subclasses drawn (trams, subways, funiculars and monorails are not) */
const DRAWN = new Set(['rail', 'light_rail', 'narrow_gauge', 'preserved'])
/** Service tracks drawn: the main line and spurs (sidings, yards and crossovers are clutter) */
const DRAWN_SERVICE = new Set(['', 'spur'])

/** A rail way drawn in the world, or not */
export function isDrawnRail(cls: string, subclass: string, service: string): boolean {
  return cls === 'rail' && DRAWN.has(subclass) && DRAWN_SERVICE.has(service)
}

export interface RailLine {
  /** Local metres */
  points: Array<[number, number]>
  narrow: boolean
  bridge: boolean
  tunnel: boolean
}

type P = { x: number; y: number }

/**
 * A polyline (tile units) cut to the tile's own square [0, extent]²: the pieces inside it, in
 * order (Liang-Barsky per segment). The buffer around a tile repeats its neighbour's lines:
 * cut to the square, each piece of a line is in exactly one tile
 */
export function clipToSquare(line: readonly P[], extent: number): P[][] {
  const out: P[][] = []
  let cur: P[] = []
  const flush = () => {
    if (cur.length >= 2) out.push(cur)
    cur = []
  }
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]
    const b = line[i]
    let t0 = 0
    let t1 = 1
    const dx = b.x - a.x
    const dy = b.y - a.y
    let ok = true
    for (const [p, q] of [[-dx, a.x], [dx, extent - a.x], [-dy, a.y], [dy, extent - a.y]] as const) {
      if (p === 0) {
        if (q < 0) ok = false
        continue
      }
      const r = q / p
      if (p < 0) t0 = Math.max(t0, r)
      else t1 = Math.min(t1, r)
    }
    if (!ok || t0 > t1) {
      flush()
      continue
    }
    const pa = { x: a.x + dx * t0, y: a.y + dy * t0 }
    const pb = { x: a.x + dx * t1, y: a.y + dy * t1 }
    const last = cur[cur.length - 1]
    if (!last || Math.hypot(last.x - pa.x, last.y - pa.y) > 1e-6) {
      flush()
      cur.push(pa)
    }
    cur.push(pb)
    // Left the square: this piece ends here
    if (t1 < 1) flush()
  }
  flush()
  return out
}

/** Ballast top above the ground, metres */
export const RAIL_LIFT_M = 0.3
/** A rail bridge over our road clears it by this much */
export const RAIL_OVER_ROAD_M = 6.2

/**
 * Heights along a rail piece, sampled every `step` metres: on the ground (a little above it,
 * smoothed over three samples, never under it), or on a bridge straight between its ends'
 * ground and over our road with clearance. Returns the resampled points with y
 */
export function railProfile(line: RailLine, groundY: (x: number, z: number) => number, roadY: (x: number, z: number) => number | null, step = 4): Array<[number, number, number]> {
  const pts: Array<[number, number]> = []
  const L = line.points
  for (let k = 1; k < L.length; k++) {
    const [ax, az] = L[k - 1]
    const [bx, bz] = L[k]
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step))
    for (let q = k === 1 ? 0 : 1; q <= n; q++) pts.push([ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n])
  }
  if (pts.length < 2) return []
  const g = pts.map(([x, z]) => groundY(x, z))
  let y: number[]
  if (line.bridge) {
    const n = pts.length - 1
    y = g.map((_h, k) => g[0] + ((g[n] - g[0]) * k) / Math.max(1, n) + RAIL_LIFT_M)
    // Over our road: up to the clearance, easing back to the ends
    let need = 0
    let at = -1
    pts.forEach(([x, z], k) => {
      const r = roadY(x, z)
      if (r !== null && r + RAIL_OVER_ROAD_M - y[k] > need) {
        need = r + RAIL_OVER_ROAD_M - y[k]
        at = k
      }
    })
    if (at >= 0) y = y.map((v, k) => v + need * Math.sin((Math.max(0, 1 - Math.abs(k - at) / Math.max(1, k <= at ? at : n - at)) * Math.PI) / 2))
  } else {
    y = g.map((h, k) => (g[Math.max(0, k - 1)] + h + g[Math.min(g.length - 1, k + 1)]) / 3 + RAIL_LIFT_M)
    y = y.map((v, k) => Math.max(v, g[k] + 0.12))
  }
  return pts.map(([x, z], k) => [x, z, y[k]])
}

/** A railway this close to our centre line crosses it */
export const CROSS_M = 3
/** ... and a rail piece ending this close, heading across our road */
export const END_M = 9
/** Crossings closer than this along our road are one (the two cut ends of a line, a double track) */
export const SAME_CROSSING_M = 150

export interface LevelCrossing {
  /** Metres along our route */
  s: number
  x: number
  z: number
  /** The railway's direction (unit x, z) */
  rx: number
  rz: number
}

/**
 * Where a railway meets our road at grade: a rail piece (not a bridge or a tunnel) coming within
 * CROSS_M of our centre line (our track's corners are softened by a few metres; no railway runs
 * that close to a road without crossing it), our road not on a bridge or in a tunnel there. One crossing per
 * SAME_CROSSING_M of our road
 */
export function levelCrossings(track: Track, index: RouteIndex, lines: readonly RailLine[], stretches: readonly Stretch[]): LevelCrossing[] {
  const out: LevelCrossing[] = []
  const add = (x: number, z: number, i: number, rx: number, rz: number) => {
    const s = track.s[i]
    if (stretchAt(stretches, s, undefined, 8)) return
    if (out.some((c) => Math.abs(c.s - s) < SAME_CROSSING_M)) return
    out.push({ s, x, z, rx, rz })
  }
  const atGrade = lines.filter((l) => !l.bridge && !l.tunnel)
  // First the lines that run over our road
  for (const line of atGrade) {
    const L = line.points
    for (let k = 1; k < L.length; k++) {
      const [ax, az] = L[k - 1]
      const [bx, bz] = L[k]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 1e-6) continue
      const n = Math.max(1, Math.ceil(len / 1))
      let best: { d: number; x: number; z: number; i: number } | null = null
      for (let q = 0; q <= n; q++) {
        const x = ax + ((bx - ax) * q) / n
        const z = az + ((bz - az) * q) / n
        const near = index.distanceToLine(x, z, CROSS_M + 1)
        if (near.i >= 0 && (!best || near.d < best.d)) best = { d: near.d, x, z, i: near.i }
      }
      if (best && best.d <= CROSS_M) add(best.x, best.z, best.i, (bx - ax) / len, (bz - az) / len)
    }
  }
  // Then: OpenMapTiles often cuts the railway a few metres either side of the road it crosses: a
  // piece ending near our road while heading across it (not alongside) is a crossing too
  for (const line of atGrade) {
    const L = line.points
    if (L.length < 2) continue
    for (const end of [0, L.length - 1] as const) {
      const p = L[end]
      const q = L[end === 0 ? 1 : L.length - 2]
      const near = index.distanceToLine(p[0], p[1], END_M + 1)
      if (near.i < 0 || near.d > END_M) continue
      const dx = p[0] - q[0]
      const dz = p[1] - q[1]
      const dl = Math.hypot(dx, dz) || 1
      const j = Math.min(track.n - 2, near.i)
      const tx = track.x[j + 1] - track.x[j]
      const tz = track.z[j + 1] - track.z[j]
      const cos = Math.abs(dx * tx + dz * tz) / (dl * (Math.hypot(tx, tz) || 1))
      // Alongside (within 25°): a line ending beside the road, not across it
      if (cos > 0.9) continue
      add(track.x[near.i], track.z[near.i], near.i, dx / dl, dz / dl)
    }
  }
  return out.sort((a, b) => a.s - b.s)
}

type P3 = [number, number, number]

/**
 * Rail pieces (with heights) chained end to end into lines (pieces cut at tile edges and chunk
 * joins meet within a metre; pieces cut either side of a road it crosses face each other across
 * a gap): the long lines trains run on
 */
export function chainRails(pieces: ReadonlyArray<readonly P3[]>, join = 1.5, gap = 14): P3[][] {
  const left = pieces.map((p) => [...p]).filter((p) => p.length >= 2)
  const alive = left.map(() => true)
  const grid = new Map<string, number[]>()
  const key = (x: number, z: number) => `${Math.floor(x / join)}:${Math.floor(z / join)}`
  left.forEach((p, i) => {
    for (const e of [p[0], p[p.length - 1]]) {
      const k = key(e[0], e[1])
      const a = grid.get(k) ?? []
      a.push(i)
      grid.set(k, a)
    }
  })
  /** A piece with an end at `pt`: touching it, or across a gap up to `gap` straight ahead of `dir` (a level crossing's cut) */
  const near = (pt: P3, dir: [number, number]): number => {
    const r = Math.ceil(gap / join)
    const cx = Math.floor(pt[0] / join)
    const cz = Math.floor(pt[1] / join)
    let best = -1
    let bestD = Infinity
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (const i of grid.get(`${cx + a}:${cz + b}`) ?? []) {
      if (!alive[i]) continue
      const p = left[i]
      for (const e of [p[0], p[p.length - 1]]) {
        const dx = e[0] - pt[0]
        const dz = e[1] - pt[1]
        const d = Math.hypot(dx, dz)
        const ok = d <= join || (d <= gap && (dx * dir[0] + dz * dir[1]) / d > 0.97)
        if (ok && d < bestD) {
          bestD = d
          best = i
        }
      }
    }
    return best
  }
  const endDir = (c: P3[], atEnd: boolean): [number, number] => {
    const a = atEnd ? c[c.length - 2] : c[1]
    const b = atEnd ? c[c.length - 1] : c[0]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
  }
  const out: P3[][] = []
  for (let i = 0; i < left.length; i++) {
    if (!alive[i]) continue
    alive[i] = false
    let chain = left[i]
    for (let grew = true; grew;) {
      grew = false
      const tail = chain[chain.length - 1]
      const j = near(tail, endDir(chain, true))
      if (j >= 0) {
        const p = left[j]
        const dFirst = Math.hypot(p[0][0] - tail[0], p[0][1] - tail[1])
        const dLast = Math.hypot(p[p.length - 1][0] - tail[0], p[p.length - 1][1] - tail[1])
        // Touching: share the point; across a gap: keep both ends (the train runs straight over it)
        const next = dFirst <= dLast ? p : [...p].reverse()
        chain = chain.concat(Math.min(dFirst, dLast) <= join ? next.slice(1) : next)
        alive[j] = false
        grew = true
        continue
      }
      const head = chain[0]
      const h = near(head, endDir(chain, false))
      if (h >= 0) {
        const p = left[h]
        const dFirst = Math.hypot(p[0][0] - head[0], p[0][1] - head[1])
        const dLast = Math.hypot(p[p.length - 1][0] - head[0], p[p.length - 1][1] - head[1])
        const prev = dLast <= dFirst ? p : [...p].reverse()
        chain = (Math.min(dFirst, dLast) <= join ? prev.slice(0, -1) : prev).concat(chain)
        alive[h] = false
        grew = true
      }
    }
    out.push(chain)
  }
  return out
}

/** Length of a polyline (x, z) */
export function lineLength(pts: ReadonlyArray<readonly number[]>): number {
  let d = 0
  for (let k = 1; k < pts.length; k++) d += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])
  return d
}

/**
 * Where a point lies along a polyline (x, z): metres from its start to the nearest point, or -1
 * when the line passes further than `maxD` (a level crossing on a train's line: the crossing's
 * point lies on the span drawn over our road, a line alongside a few metres off is not on it)
 */
export function sAlong(pts: ReadonlyArray<readonly number[]>, x: number, z: number, maxD = 6): number {
  let best = maxD
  let bestS = -1
  let acc = 0
  for (let k = 1; k < pts.length; k++) {
    const ax = pts[k - 1][0]
    const az = pts[k - 1][1]
    const dx = pts[k][0] - ax
    const dz = pts[k][1] - az
    const len = Math.hypot(dx, dz)
    if (len > 1e-9) {
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (len * len)))
      const d = Math.hypot(ax + dx * t - x, az + dz * t - z)
      if (d <= best) {
        best = d
        bestS = acc + len * t
      }
    }
    acc += len
  }
  return bestS
}

/** The crossing's lights blink from this far before the train's head reaches the crossing (about 18 s at 100 km/h) */
export const CLOSE_AHEAD_M = 500
/** ...and open again once its tail is this far past */
export const CLEAR_M = 15

/**
 * A crossing at `cs` metres along a train's line is closed (lights on) for that train: its head
 * (at `head`, running `dir`) is within CLOSE_AHEAD_M before it, or the train (`trainLen` metres)
 * is still over it or has not cleared it by CLEAR_M
 */
export function crossingClosed(cs: number, head: number, dir: 1 | -1, trainLen: number): boolean {
  const ahead = (cs - head) * dir
  return ahead <= CLOSE_AHEAD_M && ahead >= -(trainLen + CLEAR_M)
}

/** Our centre line to the end of a level crossing's panel: asphalt 3 m, shoulder 0.9 m, 0.5 m more */
export const ROAD_GAP_M = 4.4
/** Facing piece ends at most this far apart are one line cut at a road (OpenMapTiles cuts 5-12 m either side) */
export const SPAN_MAX_M = 32
/** Facing: each end heads at the other within this cosine (about 25°) */
const FACING_COS = 0.9

/** Where a point is against our road: metres along it, and signed metres to the left of travel */
export function roadFrame(track: Track, index: RouteIndex, x: number, z: number, maxR = 60): { s: number; l: number } | null {
  const n = index.nearest(x, z, maxR + track.s[1])
  if (n.i < 0) return null
  let best = { d: Infinity, s: 0, l: 0 }
  for (const j of [n.i - 1, n.i]) {
    if (j < 0 || j + 1 >= track.n) continue
    const ax = track.x[j]
    const az = track.z[j]
    const vx = track.x[j + 1] - ax
    const vz = track.z[j + 1] - az
    const len2 = vx * vx + vz * vz
    if (len2 <= 0) continue
    const u = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2))
    const d = Math.hypot(ax + vx * u - x, az + vz * u - z)
    if (d < best.d) {
      const len = Math.sqrt(len2)
      // Left of travel: (-tz, tx)
      best = { d, s: track.s[j] + u * (track.s[j + 1] - track.s[j]), l: ((x - ax) * -vz + (z - az) * vx) / len }
    }
  }
  return best.d <= maxR ? { s: best.s, l: best.l } : null
}

/**
 * The holes OpenMapTiles leaves in a railway at the roads it crosses, as straight spans to draw
 * (and run trains over): facing piece ends up to SPAN_MAX_M apart, paired best first; a piece end
 * by our road heading across it with no partner is carried straight over our road. Bridges and
 * tunnels are left alone
 */
export function railSpans(track: Track, index: RouteIndex, lines: readonly RailLine[]): RailLine[] {
  type End = { x: number; z: number; dx: number; dz: number; line: number; narrow: boolean }
  const ends: End[] = []
  lines.forEach((line, li) => {
    const L = line.points
    if (line.bridge || line.tunnel || L.length < 2) return
    for (const [e, f] of [[0, 1], [L.length - 1, L.length - 2]]) {
      const dl = Math.hypot(L[e][0] - L[f][0], L[e][1] - L[f][1]) || 1
      ends.push({ x: L[e][0], z: L[e][1], dx: (L[e][0] - L[f][0]) / dl, dz: (L[e][1] - L[f][1]) / dl, line: li, narrow: line.narrow })
    }
  })
  const pairs: Array<{ i: number; j: number; score: number }> = []
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const a = ends[i]
      const b = ends[j]
      if (a.line === b.line) continue
      const gx = b.x - a.x
      const gz = b.z - a.z
      const g = Math.hypot(gx, gz)
      // Under 1.5 m: a tile or chunk join, nothing to fill
      if (g < 1.5 || g > SPAN_MAX_M) continue
      const ca = (gx * a.dx + gz * a.dz) / g
      const cb = (-gx * b.dx - gz * b.dz) / g
      if (ca < FACING_COS || cb < FACING_COS) continue
      pairs.push({ i, j, score: g * (3 - ca - cb) })
    }
  }
  pairs.sort((p, q) => p.score - q.score)
  const used = new Set<number>()
  const out: RailLine[] = []
  for (const p of pairs) {
    if (used.has(p.i) || used.has(p.j)) continue
    used.add(p.i)
    used.add(p.j)
    const a = ends[p.i]
    const b = ends[p.j]
    out.push({ points: [[a.x, a.z], [b.x, b.z]], narrow: a.narrow, bridge: false, tunnel: false })
  }
  // An end by our road heading across with nobody on the far side: straight over to past the far edge
  ends.forEach((a, i) => {
    if (used.has(i)) return
    const f = roadFrame(track, index, a.x, a.z, END_M + 1)
    if (!f || Math.abs(f.l) > END_M) return
    const j = Math.max(0, Math.min(track.n - 2, Math.round(f.s / (track.s[1] - track.s[0] || 1))))
    const tl = Math.hypot(track.x[j + 1] - track.x[j], track.z[j + 1] - track.z[j]) || 1
    const tx = (track.x[j + 1] - track.x[j]) / tl
    const tz = (track.z[j + 1] - track.z[j]) / tl
    // Across: the left offset changes along the end's heading at sin of the crossing angle
    const across = a.dx * -tz + a.dz * tx
    if (Math.abs(across) < 1 - FACING_COS || Math.sign(across) === Math.sign(f.l)) return
    const len = Math.min(40, (Math.abs(f.l) + ROAD_GAP_M + 2) / Math.abs(across))
    out.push({ points: [[a.x, a.z], [a.x + a.dx * len, a.z + a.dz * len]], narrow: a.narrow, bridge: false, tunnel: false })
  })
  return out
}

/**
 * Where railways lie on our road at grade (within ROAD_GAP_M of its centre line): metres along
 * it, merged; the road leaves its lines out there and the crossing panel covers it
 */
export function ourRoadRailRuns(track: Track, index: RouteIndex, lines: readonly RailLine[], stretches: readonly Stretch[] = []): Array<[number, number]> {
  const runs: Array<[number, number]> = []
  for (const line of lines) {
    if (line.bridge || line.tunnel) continue
    const L = line.points
    for (let k = 1; k < L.length; k++) {
      const [ax, az] = L[k - 1]
      const [bx, bz] = L[k]
      const len = Math.hypot(bx - ax, bz - az)
      // Far from our road all along: skip without sampling
      if (index.distanceToLine((ax + bx) / 2, (az + bz) / 2, len / 2 + ROAD_GAP_M + 1).i < 0) continue
      const n = Math.max(1, Math.ceil(len / 0.5))
      for (let q = 0; q <= n; q++) {
        const x = ax + ((bx - ax) * q) / n
        const z = az + ((bz - az) * q) / n
        const f = roadFrame(track, index, x, z, ROAD_GAP_M + 1)
        if (!f || Math.abs(f.l) > ROAD_GAP_M || stretchAt(stretches, f.s, undefined, 8)) continue
        runs.push([f.s - 0.6, f.s + 0.6])
      }
    }
  }
  runs.sort((a, b) => a[0] - b[0])
  const out: Array<[number, number]> = []
  for (const r of runs) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/** A train waits this far before a crossing on our road while the rider is near it */
export const HOLD_BEFORE_M = 60
/** "Near": the rider from this far before the crossing (along our road)... */
export const HOLD_RIDER_BEFORE_M = 800
/** ...to this far past it: the rider never meets a train on the crossing (no barrier ever closes our road) */
export const HOLD_RIDER_AFTER_M = 300
/** A held train brakes and pulls away this hard, m/s² */
export const TRAIN_BRAKE = 1
export const TRAIN_PULL = 0.4

/** Harder than this a train would have to brake to stop: it goes on instead, m/s² */
export const TRAIN_BRAKE_MAX = 3

/**
 * The speed a train running at `v` may keep, given a crossing on our road `ahead` metres before
 * its head and whether the rider is near that crossing: on the braking curve to a stop
 * HOLD_BEFORE_M before it, or free (Infinity). A train that cannot stop within TRAIN_BRAKE_MAX
 * when the rider comes near goes on: it clears the crossing long before the rider gets there
 */
export function holdSpeed(ahead: number, riderNear: boolean, v: number): number {
  if (!riderNear || ahead <= 0) return Infinity
  const room = ahead - HOLD_BEFORE_M
  if (room <= 0) return v < 0.5 ? 0 : Infinity
  if ((v * v) / (2 * room) > TRAIN_BRAKE_MAX) return Infinity
  return Math.sqrt(2 * TRAIN_BRAKE * room)
}

/** The rider (at `riderS` along our road) is near a crossing at `cs` */
export function riderNearCrossing(riderS: number, cs: number): boolean {
  return riderS >= cs - HOLD_RIDER_BEFORE_M && riderS <= cs + HOLD_RIDER_AFTER_M
}

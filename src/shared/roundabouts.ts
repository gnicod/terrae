// Roundabouts, found from geometry (OpenMapTiles has no junction=roundabout tag): short
// road pieces are chained end to end, and a chain that closes on itself (or nearly) into a
// circle of 8-45 m radius is a roundabout. The route making a full turn on its own within
// that size (a U-turn round the island) counts too. A hairpin turns 180°, never 300°, so
// hairpins are never taken for roundabouts.

import { tangentAt, type Track } from './route-track'

export interface Roundabout {
  x: number
  z: number
  /** Radius of the ring road's centre line, metres */
  r: number
}

export const RING_MIN_R = 8
export const RING_MAX_R = 45
/** Spread of the points' distance to the centre, as a share of the radius */
const ROUNDNESS = 0.22
/** Ends closer than this join (pieces of one ring cut by OSM or the tiles) */
const JOIN_M = 1.5

type Pt = [number, number]

/**
 * Join short pieces whose ends touch into chains. Greedy like a plain scan (the chain takes the
 * first remaining piece that touches its tail or head, the last remaining piece starts the next
 * chain), with the ends in a hash so a town's thousands of pieces join in linear time
 */
export function chainPieces(pieces: ReadonlyArray<ReadonlyArray<Pt>>): Pt[][] {
  const left = pieces.map((p) => [...p] as Pt[]).filter((p) => p.length >= 2)
  const close = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= JOIN_M
  const alive = left.map(() => true)
  const grid = new Map<number, number[]>()
  const key = (x: number, z: number) => (Math.floor(x / JOIN_M) + 1e6) * 4e6 + (Math.floor(z / JOIN_M) + 1e6)
  left.forEach((p, i) => {
    for (const e of [p[0], p[p.length - 1]]) {
      const k = key(e[0], e[1])
      let a = grid.get(k)
      if (!a) grid.set(k, (a = []))
      a.push(i)
    }
  })
  /** Remaining pieces with an end near a point */
  const near = (pt: Pt, into: Set<number>) => {
    const cx = Math.floor(pt[0] / JOIN_M)
    const cz = Math.floor(pt[1] / JOIN_M)
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const i of grid.get((cx + a + 1e6) * 4e6 + (cz + b + 1e6)) ?? []) if (alive[i]) into.add(i)
  }
  const out: Pt[][] = []
  let last = left.length - 1
  const cand = new Set<number>()
  for (;;) {
    while (last >= 0 && !alive[last]) last--
    if (last < 0) break
    alive[last] = false
    let chain = left[last]
    let grew = true
    while (grew) {
      grew = false
      cand.clear()
      const head = chain[0]
      const tail = chain[chain.length - 1]
      near(tail, cand)
      near(head, cand)
      for (const i of [...cand].sort((a, b) => a - b)) {
        const p = left[i]
        if (close(tail, p[0])) chain = chain.concat(p.slice(1))
        else if (close(tail, p[p.length - 1])) chain = chain.concat([...p].reverse().slice(1))
        else if (close(head, p[p.length - 1])) chain = p.slice(0, -1).concat(chain)
        else if (close(head, p[0])) chain = [...p].reverse().slice(0, -1).concat(chain)
        else continue
        alive[i] = false
        grew = true
        break
      }
    }
    out.push(chain)
  }
  return out
}

/** Total turning (radians, absolute) along a polyline */
function turning(pts: readonly Pt[]): number {
  let sum = 0
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0])
    const b = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0])
    let d = b - a
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    sum += d
  }
  return Math.abs(sum)
}

/** The ring a chain draws, if it is one: closed (or turning ≥ 300°), round, 8-45 m radius */
export function ringOf(chain: readonly Pt[], { corners = true, minTurnDeg = 300 }: { corners?: boolean; minTurnDeg?: number } = {}): Roundabout | null {
  // OSM rings have many nodes, and no corner: a square block or a car park loop is not one.
  // (The route's own loop enters with a corner: its window skips that rule)
  if (chain.length < 8) return null
  for (let i = 1; corners && i + 1 < chain.length; i++) {
    const a = Math.atan2(chain[i][1] - chain[i - 1][1], chain[i][0] - chain[i - 1][0])
    const b = Math.atan2(chain[i + 1][1] - chain[i][1], chain[i + 1][0] - chain[i][0])
    let d = Math.abs(b - a)
    if (d > Math.PI) d = 2 * Math.PI - d
    if (d > (70 * Math.PI) / 180) return null
  }
  const closed = Math.hypot(chain[0][0] - chain[chain.length - 1][0], chain[0][1] - chain[chain.length - 1][1]) <= JOIN_M * 2
  const pts = closed ? chain.slice(0, -1) : chain
  if (!closed && turning(chain) < (minTurnDeg * Math.PI) / 180) return null
  let cx = 0
  let cz = 0
  for (const [x, z] of pts) { cx += x; cz += z }
  cx /= pts.length
  cz /= pts.length
  if (!closed) {
    // An open arc's mean is off-centre: fit the circle through three spread points
    const a = pts[0]
    const b = pts[Math.floor(pts.length / 3)]
    const c = pts[Math.floor((2 * pts.length) / 3)]
    const fit = circle3(a, b, c)
    if (!fit) return null
    ;[cx, cz] = fit
  }
  const ds = pts.map(([x, z]) => Math.hypot(x - cx, z - cz))
  const r = ds.reduce((s, v) => s + v, 0) / ds.length
  if (r < RING_MIN_R || r > RING_MAX_R) return null
  const spread = Math.sqrt(ds.reduce((s, v) => s + (v - r) ** 2, 0) / ds.length)
  if (spread > r * ROUNDNESS) return null
  return { x: cx, z: cz, r }
}

function circle3(a: Pt, b: Pt, c: Pt): Pt | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1e-9) return null
  const a2 = a[0] ** 2 + a[1] ** 2
  const b2 = b[0] ** 2 + b[1] ** 2
  const c2 = c[0] ** 2 + c[1] ** 2
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d]
}

/** Roundabouts among road lines: only short lines take part (a ring is under 2π·45 m) */
export function findRings(lines: ReadonlyArray<ReadonlyArray<Pt>>): Roundabout[] {
  const maxLen = 2 * Math.PI * RING_MAX_R * 1.2
  const short = lines.filter((l) => {
    let len = 0
    for (let i = 1; i < l.length; i++) len += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1])
    return len <= maxLen
  })
  const out: Roundabout[] = []
  for (const chain of chainPieces(short)) {
    const r = ringOf(chain)
    // The same ring from two tiles' buffers: keep one
    if (r && !out.some((o) => Math.hypot(o.x - r.x, o.z - r.z) < Math.max(4, o.r * 0.5))) out.push(r)
  }
  return out
}

/** Full turns of the route itself within roundabout size (a U-turn round an island) */
export function routeLoops(track: Track): Roundabout[] {
  const out: Roundabout[] = []
  const span = 2 * Math.PI * RING_MAX_R
  const step = 4
  const full = (300 * Math.PI) / 180
  const heads: number[] = []
  for (let s = 0; s <= track.total; s += step) heads.push(Math.atan2(...tangentAt(track, s, 2)))
  // Signed turn between consecutive probes
  const turn: number[] = [0]
  for (let k = 1; k < heads.length; k++) {
    let d = heads[k] - heads[k - 1]
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    turn.push(d)
  }
  const maxK = Math.round(span / step)
  for (let a = 0; a < heads.length; a++) {
    let acc = 0
    for (let b = a + 1; b < Math.min(heads.length, a + maxK); b++) {
      acc += turn[b]
      if (Math.abs(acc) < full) continue
      // Tighten the window from the start: the loop itself, without the straight before it
      let a2 = a
      let rest = acc
      while (a2 + 1 < b && Math.abs(rest - turn[a2 + 1]) >= full) rest -= turn[++a2]
      const pts: Pt[] = []
      for (let k = a2; k <= b; k++) {
        const i = Math.min(track.n - 1, Math.round((k * step) / (track.s[1] - track.s[0])))
        pts.push([track.x[i], track.z[i]])
      }
      const ring = ringOf(pts, { corners: false, minTurnDeg: 270 })
      if (ring && !out.some((o) => Math.hypot(o.x - ring.x, o.z - ring.z) < o.r)) out.push(ring)
      a = b
      break
    }
  }
  return out
}

// World v2 junction mouth (job J13b, junctions perfect): where a side road's strip ends against the main road, pure.
//
// The side strip used to stop square, hb + 0.4 m (the main's half width) from the node: right for a right angle, and at any
// other angle a wedge of the main carriageway covered twice (the acute corner) and a wedge of bare terrain (the other corner).
// Now the end row is cut along the main's edge line: the vertex at lateral offset o of the strip's end row sits where the
// offset line meets that edge, i.e. `t0 + o * k` metres from the node along the side road. No overlap, no gap, flush.

/** The strip ends this far inside the main's edge line (metres): a hair of overlap so no crack opens between the two */
export const MOUTH_OVERLAP_M = 0.03
/** A side road more oblique than this (sine of the angle to the main) keeps the square trim: the cut would reach too far */
export const MOUTH_MIN_SIN = 0.25
/** Longest cut along the side road (metres) */
export const MOUTH_MAX_T = 28

export interface MouthCut {
  /** Metres from the node along the side road where its centre line meets the main's edge */
  t0: number
  /** Metres the end row's vertex moves along the side road, away from the node, per metre of lateral offset (+ is the strip's left normal) */
  k: number
}

/**
 * `a` is the unit direction of the side road away from the node, `m` the unit direction of the main road through it, `hb` the main's
 * half width. The lateral axis is the left normal of the strip's own travel direction `t` (a for a strip that starts at the node,
 * -a for one that ends there). Null when the join is too oblique for a cut (the caller trims square)
 */
export function mouthCut(a: readonly [number, number], m: readonly [number, number], hb: number, startsAtNode: boolean): MouthCut | null {
  // The main's left normal; the side road leaves on the side where n.a > 0 (or the other)
  const nmx = -m[1]
  const nmz = m[0]
  const denom = nmx * a[0] + nmz * a[1]
  if (Math.abs(denom) < MOUTH_MIN_SIN) return null
  const t: [number, number] = startsAtNode ? [a[0], a[1]] : [-a[0], -a[1]]
  // The strip's left normal (-tz, tx)
  const lx = -t[1]
  const lz = t[0]
  const t0 = (hb - MOUTH_OVERLAP_M) / Math.abs(denom)
  if (t0 > MOUTH_MAX_T) return null
  // t(o) = (sg*hb' - o * (nm . l)) / denom, sg = sign(denom): the shift off t0 is -o * (nm . l) / denom
  const k = -(nmx * lx + nmz * lz) / denom
  return { t0, k }
}

/** The side road's end row vertex at lateral offset `o`: metres from the node along the side road */
export const mouthAt = (c: MouthCut, o: number): number => c.t0 + o * c.k

/** How far along the main road either side of the node its direction is measured (a chord of a long segment misses a bend) */
export const MAIN_DIR_REACH_M = 8

/** Point `reach` metres from vertex k along the polyline in direction `dir` (+1 / -1), or the end when it runs out */
function walk(x: ArrayLike<number>, z: ArrayLike<number>, k: number, dir: 1 | -1, reach: number): [number, number] {
  let px = x[k]
  let pz = z[k]
  let left = reach
  for (let i = k + dir; i >= 0 && i < x.length; i += dir) {
    const d = Math.hypot(x[i] - px, z[i] - pz)
    if (d >= left) {
      const u = d > 0 ? left / d : 0
      return [px + (x[i] - px) * u, pz + (z[i] - pz) * u]
    }
    left -= d
    px = x[i]
    pz = z[i]
  }
  return [px, pz]
}

/** Unit direction of a polyline through vertex k, from the points `reach` metres either side (null at a bare end or a zero length) */
export function dirNear(x: ArrayLike<number>, z: ArrayLike<number>, k: number, reach = MAIN_DIR_REACH_M): [number, number] | null {
  if (k <= 0 || k >= x.length - 1) return null
  const [bx, bz] = walk(x, z, k, -1, reach)
  const [fx, fz] = walk(x, z, k, 1, reach)
  const dx = fx - bx
  const dz = fz - bz
  const l = Math.hypot(dx, dz)
  return l > 1e-6 ? [dx / l, dz / l] : null
}

// ---- The cut fitted to the drawn lines ------------------------------------------------------------------------------------------
// mouthCut() assumes both roads are straight. Where the main bends at the node, or the side road bends inside the cut, its corners
// would miss the main's edge by metres (bare terrain) or ride into it. planMouth() starts from that cut and slides each corner of the
// end row along the side road until it sits on the edge of the main's drawn polyline (profile samples, the lines the mesh follows).

/** A road as the mesh draws it: profile sample positions, their arc length, and the sample at the junction node */
export interface MouthLine {
  x: ArrayLike<number>
  z: ArrayLike<number>
  s: ArrayLike<number>
  at: number
}

/** How far either side of the node the main's edge is searched (metres of arc) */
const MAIN_WINDOW_M = 50
const SCAN_STEP_M = 1
/** The fitted cut may reach further than the straight-line one before it gives up (an acute join on a bend) */
export const MOUTH_FIT_MAX_T = 40

interface Along {
  x: number
  z: number
  /** Unit tangent pointing away from the node */
  ax: number
  az: number
}

/** The point `d` metres of arc from the node along the road, going away from it (first: toward higher samples), and its tangent */
export function pointAlong(l: MouthLine, first: boolean, d: number): Along {
  const dir = first ? 1 : -1
  const n = l.x.length
  const s0 = l.s[l.at]
  let j = l.at
  while (j + dir >= 0 && j + dir < n && Math.abs(l.s[j + dir] - s0) < d) j += dir
  let k = j + dir
  if (k < 0 || k >= n) {
    k = j
    j = j - dir
    if (j < 0 || j >= n) return { x: l.x[l.at], z: l.z[l.at], ax: dir, az: 0 }
  }
  const sj = Math.abs(l.s[j] - s0)
  const sk = Math.abs(l.s[k] - s0)
  const dx = l.x[k] - l.x[j]
  const dz = l.z[k] - l.z[j]
  const len = Math.hypot(dx, dz) || 1
  // Past the end: continue along the last segment
  const u = sk > sj ? (d - sj) / (sk - sj) : 0
  return { x: l.x[j] + dx * u, z: l.z[j] + dz * u, ax: dx / len, az: dz / len }
}

/** Unit direction of the road leaving the node, from the point `reach` metres along (null for a zero length) */
export function awayDir(l: MouthLine, first: boolean, reach = 6): [number, number] | null {
  const p = pointAlong(l, first, reach)
  const dx = p.x - l.x[l.at]
  const dz = p.z - l.z[l.at]
  const len = Math.hypot(dx, dz)
  return len > 1e-6 ? [dx / len, dz / len] : null
}

/** Distance from a point to the main's drawn polyline near its node */
export function distToMain(m: MouthLine, px: number, pz: number): number {
  const n = m.x.length
  const s0 = m.s[m.at]
  let lo = m.at
  while (lo > 0 && s0 - m.s[lo] < MAIN_WINDOW_M) lo--
  let hi = m.at
  while (hi < n - 1 && m.s[hi] - s0 < MAIN_WINDOW_M) hi++
  let best = Infinity
  for (let i = lo + 1; i <= hi; i++) {
    const dx = m.x[i] - m.x[i - 1]
    const dz = m.z[i] - m.z[i - 1]
    const l2 = dx * dx + dz * dz
    const t = l2 ? Math.max(0, Math.min(1, ((px - m.x[i - 1]) * dx + (pz - m.z[i - 1]) * dz) / l2)) : 0
    best = Math.min(best, Math.hypot(px - m.x[i - 1] - t * dx, pz - m.z[i - 1] - t * dz))
  }
  return best
}

/** The end row's vertex at lateral offset `o` for a cut, on the drawn side road */
export function mouthCorner(side: MouthLine, first: boolean, c: MouthCut, o: number): [number, number] {
  const p = pointAlong(side, first, c.t0)
  // The strip's left normal: of the away tangent for a strip that starts at the node, of its reverse for one that ends there
  const lx = first ? -p.az : p.az
  const lz = first ? p.ax : -p.ax
  const w = o * c.k
  return [p.x + p.ax * w + lx * o, p.z + p.az * w + lz * o]
}

/**
 * The cut fitted to the drawn main: each corner of the end row slides along the side road to the first spot outside the main's edge
 * (metres `hb` from its polyline, less MOUTH_OVERLAP_M). `c0` is the straight-line estimate; null when no fit is found (the caller starts the side road at the node as a fork, or trims square).
 */
export function planMouth(side: MouthLine, first: boolean, hs: number, main: MouthLine, hb: number, c0: MouthCut): MouthCut | null {
  const target = hb - MOUTH_OVERLAP_M
  let c = c0
  // Most joins are straight and the estimate is already on the edge: nothing to fit
  if (Math.abs(distToMain(main, ...mouthCorner(side, first, c0, hs)) - target) < 0.04 && Math.abs(distToMain(main, ...mouthCorner(side, first, c0, -hs)) - target) < 0.04) return c0
  for (let it = 0; it < 3; it++) {
    const w: number[] = []
    for (const o of [hs, -hs]) {
      const p = pointAlong(side, first, c.t0)
      const lx = first ? -p.az : p.az
      const lz = first ? p.ax : -p.ax
      const dAt = (v: number) => distToMain(main, p.x + p.ax * v + lx * o, p.z + p.az * v + lz * o)
      const lo0 = -c.t0
      // A corner already outside the main's edge at the node (a Y: the side road leaves along the main) has no edge to meet
      if (dAt(lo0) >= target) return null
      let lo = lo0
      let hi = NaN
      for (let v = lo0 + SCAN_STEP_M; v <= MOUTH_FIT_MAX_T - c.t0 + 1; v += SCAN_STEP_M) {
        if (dAt(v) >= target) {
          hi = v
          break
        }
        lo = v
      }
      if (Number.isNaN(hi)) return null
      for (let b = 0; b < 12; b++) {
        const mid = (lo + hi) / 2
        if (dAt(mid) >= target) hi = mid
        else lo = mid
      }
      w.push(hi)
    }
    const t0 = c.t0 + (w[0] + w[1]) / 2
    if (t0 > MOUTH_FIT_MAX_T || t0 < 0) return null
    c = { t0, k: hs > 1e-6 ? (w[0] - w[1]) / (2 * hs) : c.k }
    if (Math.abs(w[0] + w[1]) < 0.02 && it > 0) break
  }
  return c
}

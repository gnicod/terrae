// World v2 terrain refinement (job J13): vertices where a triangle cannot be made to follow the road.
//
// The conform pass (terrain-conform.ts) lowers and props the vertices the planned triangulation has. Where a triangle spans a road
// from far vertices that must not move (a border, another road's row, a bench), lowering cannot work and the road is left under or
// over the ground. Those points get a vertex of their own: the triangle that holds the point is split in three at it, the new vertex
// standing at the height the road wants. A point on an edge splits both triangles that share it, so there is never a crack; a point
// on the border of the cell moves inside instead (the neighbouring cell owns that edge). It costs two triangles and a vertex per point.
import { pause, runSync, type Steps } from '../shared/steps'

const ek = (a: number, b: number) => a < b ? a * 4194304 + b : b * 4194304 + a

// A cell rebuilds its edge index for each refinement round. Store the
// incident triangle slots in one typed array instead of a JS array per
// edge. A split appends at most two triangles. Links are 1-based so the
// zero-filled tail also terminates each list.
function triangleEdges(tris: ArrayLike<number>, extraTriangles: number) {
  const heads = new Map<number, number>()
  const next = new Uint32Array(tris.length + 3 * extraTriangles)
  const key = (t: number, c: number) => ek(tris[3 * t + c], tris[3 * t + (c + 1) % 3])
  const link = (t: number) => {
    for (let c = 0; c < 3; c++) {
      const k = key(t, c)
      const id = 3 * t + c + 1
      let tail = heads.get(k)
      if (!tail) heads.set(k, id)
      else {
        while (next[tail - 1]) tail = next[tail - 1]
        next[tail - 1] = id
      }
    }
  }
  const unlink = (t: number) => {
    for (let c = 0; c < 3; c++) {
      const k = key(t, c)
      const id = 3 * t + c + 1
      let at = heads.get(k)
      if (at === id) heads.set(k, next[id - 1])
      else {
        while (at && next[at - 1] !== id) at = next[at - 1]
        if (at) next[at - 1] = next[id - 1]
      }
      next[id - 1] = 0
    }
  }
  // Ephemeral view consumed immediately, in the same insertion order as link.
  const scratch: number[] = []
  const faces = (k: number) => {
    scratch.length = 0
    for (let at = heads.get(k); at; at = next[at - 1]) scratch.push(Math.floor((at - 1) / 3))
    return scratch
  }
  return { link, unlink, faces, keys: () => heads.keys() }
}

/** The vertex kind of a refinement vertex (the plan's kinds are 0 border, 1 lattice, 2 row, 3 shore) */
export const VERTEX_REFINE = 4

export interface RefinePoint {
  x: number
  z: number
  /** The triangle of the original triangulation that held the point */
  tri: number
  /** Ground height range that is fine at the point; outside it the point is refined */
  lo: number
  hi: number
  /** Height of the vertex that is inserted when the ground is over `hi`, and when it is under `lo` */
  yHi: number
  yLo: number
}

export interface Refined {
  xz: Float64Array
  tris: Uint32Array
  position: Float32Array
  /** Vertices added */
  added: number
  /** Points that already stood in range once the earlier vertices were in, and points too near a corner to split */
  skipped: number
}

/** Refine, look again at the refined mesh, refine again: this many rounds at most */
export const REFINE_ROUNDS = 5

/** A point whose barycentric weight on a corner is under this lies on the edge opposite it */
const MIN_BARY = 0.04
/** Never closer than this to the rim of the mesh, metres */
const MIN_RIM_M = 0.3
/** A refinement corner lowered for a point beside it comes down at most this far, metres */
const MAX_CORNER_DROP_M = 0.3
/** Never closer than this to a corner, metres */
const MIN_CORNER_M = 0.4

/**
 * Split the triangles at the points, the vertex standing at `y`. A point that the earlier vertices have already brought into its
 * range is skipped, so a long road through one big triangle gets a vertex per 2.5 m only where the ground still misses it.
 * Yields in pieces. Does not edit its inputs.
 */
export function* refineTriangles(xz: Float64Array, tris: Uint32Array, position: Float32Array, points: readonly RefinePoint[], freeFrom = xz.length / 2): Steps<Refined> {
  const nv = xz.length / 2
  const nt = tris.length / 3
  // Triangles as growable arrays; a split reuses the old triangle's slot for one of the new ones
  const T: number[] = Array.from(tris)
  const X: number[] = Array.from(xz)
  const Y: number[] = []
  for (let i = 0; i < nv; i++) Y.push(position[3 * i + 1])
  // The slots of each original triangle (a point's triangle is searched among them) and the owner of each slot
  const kids = new Map<number, number[]>()
  const owner: number[] = []
  for (let t = 0; t < nt; t++) owner.push(t)
  const slots = (t0: number): number[] => {
    let a = kids.get(t0)
    if (!a) {
      a = [t0]
      kids.set(t0, a)
    }
    return a
  }
  const { link, unlink, faces } = triangleEdges(T, points.length * 2)
  for (let s = 0; s < nt; s++) {
    if (pause(s, 1024)) yield
    link(s)
  }
  const put = (s: number, a: number, b: number, c: number) => {
    T[3 * s] = a
    T[3 * s + 1] = b
    T[3 * s + 2] = c
  }
  const fresh = (a: number, b: number, c: number, own: number): number => {
    const s = T.length / 3
    T.push(a, b, c)
    owner.push(own)
    slots(own).push(s)
    return s
  }
  let added = 0
  let skipped = 0
  let n = 0
  // A point too near a corner to split: when the corner is a refinement vertex (its own height is free, J13b) and the ground is over
  // the road there, the corner comes down just enough (the road's ground is never raised this way)
  const lowerCorner = (corner: number, w: number, h: number, p: RefinePoint): void => {
    if (corner < freeFrom || h <= p.hi || w < 0.25) return
    const drop = Math.min(MAX_CORNER_DROP_M, (h - p.hi + 0.005) / w)
    // Never under the point's own floor: rounds add up, and Tibidabo km 4.2 had a corner 0.26 m under its road's allowance
    const floor = Number.isFinite(p.lo) ? p.lo + 0.02 : -Infinity
    Y[corner] = Math.max(Math.min(Y[corner], floor), Y[corner] - drop)
  }
  for (const p of points) {
    if (pause(n++, 200)) yield
    if (p.tri < 0 || p.tri >= nt) continue
    const list = slots(p.tri)
    let hitSlot = -1
    let wa = 0
    let wb = 0
    let wc = 0
    for (let k = 0; k < list.length; k++) {
      const s = list[k]
      const ia = T[3 * s]
      const ib = T[3 * s + 1]
      const ic = T[3 * s + 2]
      const det = (X[2 * ib + 1] - X[2 * ic + 1]) * (X[2 * ia] - X[2 * ic]) + (X[2 * ic] - X[2 * ib]) * (X[2 * ia + 1] - X[2 * ic + 1])
      if (Math.abs(det) < 1e-9) continue
      const u = ((X[2 * ib + 1] - X[2 * ic + 1]) * (p.x - X[2 * ic]) + (X[2 * ic] - X[2 * ib]) * (p.z - X[2 * ic + 1])) / det
      const v = ((X[2 * ic + 1] - X[2 * ia + 1]) * (p.x - X[2 * ic]) + (X[2 * ia] - X[2 * ic]) * (p.z - X[2 * ic + 1])) / det
      const w = 1 - u - v
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue
      hitSlot = s
      wa = u
      wb = v
      wc = w
      break
    }
    if (hitSlot < 0) {
      skipped++
      continue
    }
    const ia = T[3 * hitSlot]
    const ib = T[3 * hitSlot + 1]
    const ic = T[3 * hitSlot + 2]
    const h = wa * Y[ia] + wb * Y[ib] + wc * Y[ic]
    if (h >= p.lo && h <= p.hi) {
      skipped++
      continue
    }
    // On an edge (a weight under MIN_BARY): the point is put on that edge and the neighbour is split with it. On the rim of the
    // mesh there is no neighbour (the next cell owns the edge): the point moves inside instead
    const ws = [wa, wb, wc]
    let low = 0
    if (wb < ws[low]) low = 1
    if (wc < ws[low]) low = 2
    let edgeOpp = -1
    let nb = -1
    if (ws[low] < MIN_BARY) {
      // The edge opposite corner `low` joins the other two
      const u = T[3 * hitSlot + ((low + 1) % 3)]
      const v = T[3 * hitSlot + ((low + 2) % 3)]
      const other = faces(ek(u, v)).find((s) => s !== hitSlot)
      if (other !== undefined) {
        edgeOpp = low
        nb = other
      }
    }
    if (edgeOpp >= 0) {
      // Corners in the triangle's order: c0 = opposite, c1 = next, c2 = the one after (counter-clockwise)
      const i0 = T[3 * hitSlot + edgeOpp]
      const i1 = T[3 * hitSlot + ((edgeOpp + 1) % 3)]
      const i2 = T[3 * hitSlot + ((edgeOpp + 2) % 3)]
      const w1 = ws[(edgeOpp + 1) % 3]
      const w2 = ws[(edgeOpp + 2) % 3]
      const f = w1 + w2 > 1e-9 ? w1 / (w1 + w2) : 0.5
      // Not near either end of the edge: a point at a corner is the corner's own business
      const px = f * X[2 * i1] + (1 - f) * X[2 * i2]
      const pz = f * X[2 * i1 + 1] + (1 - f) * X[2 * i2 + 1]
      const d1 = Math.hypot(px - X[2 * i1], pz - X[2 * i1 + 1])
      const d2 = Math.hypot(px - X[2 * i2], pz - X[2 * i2 + 1])
      if (Math.min(d1, d2) < MIN_CORNER_M) {
        if (d1 <= d2) lowerCorner(i1, w1, h, p)
        else lowerCorner(i2, w2, h, p)
        skipped++
        continue
      }
      // The neighbour's corner opposite the edge, and its winding over the edge (it runs i2 -> i1 there)
      let ix = -1
      for (let c = 0; c < 3; c++) {
        const q = T[3 * nb + c]
        if (q !== i1 && q !== i2) ix = q
      }
      const v = X.length / 2
      X.push(px, pz)
      Y.push(h > p.hi ? p.yHi : p.yLo)
      unlink(hitSlot)
      unlink(nb)
      const ownT = owner[hitSlot]
      const ownN = owner[nb]
      // (i0 i1 i2) -> (i0 i1 P) + (i0 P i2); the neighbour (i2 i1 x) -> (i2 P x) + (P i1 x), both with the winding it had
      put(hitSlot, i0, i1, v)
      const sT = fresh(i0, v, i2, ownT)
      put(nb, i2, v, ix)
      const sN = fresh(v, i1, ix, ownN)
      link(hitSlot)
      link(sT)
      link(nb)
      link(sN)
      added++
      continue
    }
    // Inside the triangle by MIN_BARY on every corner: a point near a rim edge moves toward the middle
    const bmin = ws[low]
    if (bmin < MIN_BARY) {
      const k = (MIN_BARY - bmin) / (1 / 3 - bmin)
      wa += k * (1 / 3 - wa)
      wb += k * (1 / 3 - wb)
      wc += k * (1 / 3 - wc)
    }
    const px = wa * X[2 * ia] + wb * X[2 * ib] + wc * X[2 * ic]
    const pz = wa * X[2 * ia + 1] + wb * X[2 * ib + 1] + wc * X[2 * ic + 1]
    const da = Math.hypot(px - X[2 * ia], pz - X[2 * ia + 1])
    const db = Math.hypot(px - X[2 * ib], pz - X[2 * ib + 1])
    const dc = Math.hypot(px - X[2 * ic], pz - X[2 * ic + 1])
    if (Math.min(da, db, dc) < MIN_CORNER_M) {
      const ow = [ws[0], ws[1], ws[2]]
      if (da <= db && da <= dc) lowerCorner(ia, ow[0], h, p)
      else if (db <= dc) lowerCorner(ib, ow[1], h, p)
      else lowerCorner(ic, ow[2], h, p)
      skipped++
      continue
    }
    // Never at the rim of the mesh (the cell border): a vertex a few cm inside it reads as a border vertex at another height
    let rimNear = false
    for (let c = 0; c < 3 && !rimNear; c++) {
      const a = T[3 * hitSlot + c]
      const b = T[3 * hitSlot + ((c + 1) % 3)]
      if (faces(ek(a, b)).length > 1) continue
      const ex = X[2 * b] - X[2 * a]
      const ez = X[2 * b + 1] - X[2 * a + 1]
      const el = Math.hypot(ex, ez)
      if (el > 1e-9 && Math.abs((px - X[2 * a]) * ez - (pz - X[2 * a + 1]) * ex) / el < MIN_RIM_M) rimNear = true
    }
    if (rimNear) {
      skipped++
      continue
    }
    const v = X.length / 2
    X.push(px, pz)
    Y.push(h > p.hi ? p.yHi : p.yLo)
    unlink(hitSlot)
    const own = owner[hitSlot]
    put(hitSlot, ia, ib, v)
    const s1 = fresh(ib, ic, v, own)
    const s2 = fresh(ic, ia, v, own)
    link(hitSlot)
    link(s1)
    link(s2)
    added++
  }
  const nx = new Float64Array(X)
  const outPos = new Float32Array((nx.length / 2) * 3)
  outPos.set(position.subarray(0, 3 * nv))
  // Corners lowered in place (lowerCorner) keep their new height
  for (let i = freeFrom; i < nv; i++) outPos[3 * i + 1] = Y[i]
  for (let i = nv; i < nx.length / 2; i++) {
    outPos[3 * i] = nx[2 * i]
    outPos[3 * i + 1] = Y[i]
    outPos[3 * i + 2] = nx[2 * i + 1]
  }
  return { xz: nx, tris: Uint32Array.from(T), position: outPos, added, skipped }
}

/**
 * J13b sliver repair: a triangle under SLIVER_W_M wide (twice its area over its longest edge) that stands steeper than SLIVER_NY
 * (|normal.y|) over SLIVER_SPAN_M of height reads as a spike on the ground (Nice km 3.5 bank, Paris km 2 portal: refinement fans
 * from one far corner to the vertices along a road edge, each fan blade folding between an edge vertex and a shoulder vertex). A
 * needle (under NEEDLE_W_M wide, over 1 m long) folds the same way at any slope. The harness counts both (groundArtefacts).
 */
export const SLIVER_W_M = 0.5
export const SLIVER_NY = 0.5
export const SLIVER_SPAN_M = 0.3
export const NEEDLE_W_M = 0.02
/** Flips per triangle at most (each flip strictly raises the pair's worst width ratio, so this only bounds the work) */
const FLIPS_PER_TRI = 4

export interface SliverStats {
  bad: number
  flipped: number
  left: number
}

/** The 3D shape of a triangle: width (2 area / longest edge), longest edge, |normal.y|, height span */
function shape(xz: ArrayLike<number>, pos: ArrayLike<number>, a: number, b: number, c: number): { w: number; e: number; ny: number; span: number } {
  const ax = xz[2 * a]
  const az = xz[2 * a + 1]
  const ay = pos[3 * a + 1]
  const ux = xz[2 * b] - ax
  const uy = pos[3 * b + 1] - ay
  const uz = xz[2 * b + 1] - az
  const vx = xz[2 * c] - ax
  const vy = pos[3 * c + 1] - ay
  const vz = xz[2 * c + 1] - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const area2 = Math.hypot(nx, ny, nz)
  const e = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(vx - ux, vy - uy, vz - uz))
  const ys = [ay, pos[3 * b + 1], pos[3 * c + 1]]
  return { w: e > 1e-9 ? area2 / e : 0, e, ny: area2 > 0 ? Math.abs(ny) / area2 : 1, span: Math.max(...ys) - Math.min(...ys) }
}

/** A spike or a needle by the definitions above */
export function isSliver(xz: ArrayLike<number>, pos: ArrayLike<number>, a: number, b: number, c: number): boolean {
  if (a === b || b === c || a === c) return false
  const s = shape(xz, pos, a, b, c)
  if (s.e < 1e-6) return false
  return (s.w < SLIVER_W_M && s.ny < SLIVER_NY && s.span >= SLIVER_SPAN_M) || (s.w < NEEDLE_W_M && s.e > 1 && s.span > 0.05)
}

/**
 * Flip the longest inner edge of each sliver where the two triangles across it make a convex quad and the flipped pair is better
 * (its worse triangle wider for its length than the old pair's worse one). Heights are untouched: only which vertices are joined
 * changes, so a road vertex keeps its height (the caller's last lowering pass looks at the flipped mesh). Rim edges never flip (the
 * neighbouring cell shares them). Returns new triangles; does not edit its inputs.
 */
export function flipSlivers(...args: Parameters<typeof flipSliversSteps>): { tris: Uint32Array; stats: SliverStats } {
  return runSync(flipSliversSteps(...args))
}

export function* flipSliversSteps(xz: ArrayLike<number>, tris: ArrayLike<number>, pos: ArrayLike<number>, maxShift = Infinity): Steps<{ tris: Uint32Array; stats: SliverStats }> {
  const T = Uint32Array.from(tris as ArrayLike<number>)
  const nt = T.length / 3
  const stats: SliverStats = { bad: 0, flipped: 0, left: 0 }
  const { link, unlink, faces } = triangleEdges(T, 0)
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    link(t)
  }
  const bad = (t: number) => isSliver(xz, pos, T[3 * t], T[3 * t + 1], T[3 * t + 2])
  const ratio = (a: number, b: number, c: number) => {
    const s = shape(xz, pos, a, b, c)
    return s.e > 1e-9 ? s.w / s.e : 0
  }
  const orient = (a: number, b: number, c: number) => (xz[2 * b] - xz[2 * a]) * (xz[2 * c + 1] - xz[2 * a + 1]) - (xz[2 * b + 1] - xz[2 * a + 1]) * (xz[2 * c] - xz[2 * a])
  const queue: number[] = []
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    if (bad(t)) queue.push(t)
  }
  stats.bad = queue.length
  const tries = new Uint8Array(nt)
  let visits = 0
  while (queue.length) {
    if (pause(++visits, 128)) yield
    const t = queue.pop()!
    if (tries[t] >= FLIPS_PER_TRI || !bad(t)) continue
    tries[t]++
    // Inner edges, longest first
    const cand: Array<[number, number, number]> = []
    for (let c = 0; c < 3; c++) {
      const u = T[3 * t + c]
      const v = T[3 * t + ((c + 1) % 3)]
      cand.push([c, Math.hypot(xz[2 * v] - xz[2 * u], xz[2 * v + 1] - xz[2 * u + 1]), 0])
    }
    cand.sort((p, q) => q[1] - p[1])
    for (const [c] of cand) {
      const u = T[3 * t + c]
      const v = T[3 * t + ((c + 1) % 3)]
      const a = T[3 * t + ((c + 2) % 3)]
      const o = faces(ek(u, v)).find((q) => q !== t)
      if (o === undefined) continue
      let b = -1
      for (let k = 0; k < 3; k++) {
        const q = T[3 * o + k]
        if (q !== u && q !== v) b = q
      }
      if (b < 0 || b === a) continue
      // t runs u -> v -> a; the quad in that winding is u b v a; the new pair (u b a) and (b v a) keep it when the quad is convex
      const s0 = Math.sign(orient(u, v, a))
      const o1 = orient(u, b, a)
      const o2 = orient(b, v, a)
      if (Math.sign(o1) !== s0 || Math.sign(o2) !== s0 || Math.abs(o1) < 1e-6 || Math.abs(o2) < 1e-6) continue
      if (faces(ek(a, b)).length) continue
      const before = Math.min(ratio(u, v, a), ratio(T[3 * o], T[3 * o + 1], T[3 * o + 2]))
      const after = Math.min(ratio(u, b, a), ratio(b, v, a))
      if (after <= before * 1.05) continue
      // The biggest height change is at the intersection of the old
      // and new diagonals. After fitting the roads there is no later
      // pass to catch a triangle that now pokes through the shoulder.
      if (Number.isFinite(maxShift)) {
        const along = o1 / (o1 + o2)
        const across = orient(u, v, a) / (orient(u, v, a) - orient(u, v, b))
        const beforeY = pos[3 * u + 1] + along * (pos[3 * v + 1] - pos[3 * u + 1])
        const afterY = pos[3 * a + 1] + across * (pos[3 * b + 1] - pos[3 * a + 1])
        if (Math.abs(afterY - beforeY) > maxShift) continue
      }
      unlink(t)
      unlink(o)
      T[3 * t] = u
      T[3 * t + 1] = b
      T[3 * t + 2] = a
      T[3 * o] = b
      T[3 * o + 1] = v
      T[3 * o + 2] = a
      link(t)
      link(o)
      stats.flipped++
      if (bad(t)) queue.push(t)
      if (bad(o)) queue.push(o)
      break
    }
  }
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    if (bad(t)) stats.left++
  }
  return { tris: T, stats }
}

/**
 * J13b: Lawson flips back to a Delaunay triangulation in plan after a refinement round. The plan's triangulation is Delaunay
 * (cell-terrain.ts) and a 1 -> 3 split at each road point is not: points along a road that runs toward a corner of the big triangle they
 * fall in make a fan of blades all lined up on that corner (Nice km 3.5: 30 m blades from a beach vertex to the promenade edge, 4.9 m
 * tall). A quality flip cannot undo a lined-up fan one edge at a time; the incircle flips can (each flip is monotone toward the Delaunay
 * triangulation, so they end). Rim edges never flip. Heights are untouched; the next conform look and the last lowering pass see
 * the flipped mesh.
 */
export function legalizeDelaunay(...args: Parameters<typeof legalizeDelaunaySteps>): { tris: Uint32Array; flipped: number } {
  return runSync(legalizeDelaunaySteps(...args))
}

export function* legalizeDelaunaySteps(xz: ArrayLike<number>, tris: ArrayLike<number>): Steps<{ tris: Uint32Array; flipped: number }> {
  const T = Uint32Array.from(tris as ArrayLike<number>)
  const nt = T.length / 3
  const { link, unlink, faces, keys } = triangleEdges(T, 0)
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    link(t)
  }
  const orient = (a: number, b: number, c: number) => (xz[2 * b] - xz[2 * a]) * (xz[2 * c + 1] - xz[2 * a + 1]) - (xz[2 * b + 1] - xz[2 * a + 1]) * (xz[2 * c] - xz[2 * a])
  /** > 0 when d is inside the circle through a b c (a b c counter-clockwise in this orient's sense) */
  const incircle = (a: number, b: number, c: number, d: number) => {
    const dx = xz[2 * d]
    const dz = xz[2 * d + 1]
    const ax = xz[2 * a] - dx
    const az = xz[2 * a + 1] - dz
    const bx = xz[2 * b] - dx
    const bz = xz[2 * b + 1] - dz
    const cx = xz[2 * c] - dx
    const cz = xz[2 * c + 1] - dz
    return (ax * ax + az * az) * (bx * cz - cx * bz) - (bx * bx + bz * bz) * (ax * cz - cx * az) + (cx * cx + cz * cz) * (ax * bz - bx * az)
  }
  const stack: number[] = []
  for (const k of keys()) {
    if (pause(stack.length, 4096)) yield
    stack.push(k)
  }
  let flipped = 0
  const limit = 20 * nt
  let visits = 0
  while (stack.length && flipped < limit) {
    if (pause(++visits, 1024)) yield
    const k = stack.pop()!
    const l = faces(k)
    if (!l || l.length !== 2) continue
    const [t, o] = l
    // The edge u v as t runs it (u -> v -> a), the far corner b of o
    let c = 0
    let u = -1
    let v = -1
    for (; c < 3; c++) {
      u = T[3 * t + c]
      v = T[3 * t + ((c + 1) % 3)]
      if (ek(u, v) === k) break
    }
    if (c === 3) continue
    const a = T[3 * t + ((c + 2) % 3)]
    let b = -1
    for (let q = 0; q < 3; q++) {
      const x = T[3 * o + q]
      if (x !== u && x !== v) b = x
    }
    if (b < 0 || b === a) continue
    const s0 = orient(u, v, a)
    if (Math.abs(s0) < 1e-12) continue
    // Signed so that "inside" is positive whatever the winding
    const inc = incircle(u, v, a, b) * Math.sign(s0)
    const scale = Math.max(Math.abs(xz[2 * u] - xz[2 * b]), Math.abs(xz[2 * u + 1] - xz[2 * b + 1]), Math.abs(xz[2 * v] - xz[2 * a]), Math.abs(xz[2 * v + 1] - xz[2 * a + 1]), 1e-6)
    if (inc <= 1e-9 * scale ** 4) continue
    const o1 = orient(u, b, a)
    const o2 = orient(b, v, a)
    if (Math.sign(o1) !== Math.sign(s0) || Math.sign(o2) !== Math.sign(s0) || Math.abs(o1) < 1e-9 || Math.abs(o2) < 1e-9) continue
    if (faces(ek(a, b)).length) continue
    unlink(t)
    unlink(o)
    T[3 * t] = u
    T[3 * t + 1] = b
    T[3 * t + 2] = a
    T[3 * o] = b
    T[3 * o + 1] = v
    T[3 * o + 2] = a
    link(t)
    link(o)
    flipped++
    stack.push(ek(u, b), ek(b, v), ek(v, a), ek(a, u))
  }
  return { tris: T, flipped }
}

/** A sliver's vertex moves this far at most (a bank eases, the ground does not rebuild) */
export const EASE_MAX_M = 1.5
const EASE_STEPS = 12

/**
 * J13b: the slivers no flip can fix (Tibidabo km 0.5 and 4.5: a fill bank dropping 1.2-1.8 m within a metre of the road edge, every
 * neighbour sharing the steep vertex) ease instead: a vertex the caller lets move (`movable`: not a rim, shore or carriageway vertex)
 * steps toward the mean height of the triangle's other two, by the smallest of EASE_STEPS steps up to EASE_MAX_M that leaves fewer
 * slivers among all the triangles round it. Edits `pos` in place (y only); the caller's last lowering pass runs after it, so a raised
 * bank vertex never ends over a road.
 */
export function easeSlivers(...args: Parameters<typeof easeSliversSteps>): { eased: number; left: number } {
  return runSync(easeSliversSteps(...args))
}

export function* easeSliversSteps(xz: ArrayLike<number>, tris: ArrayLike<number>, pos: Float32Array, movable: (i: number) => boolean): Steps<{ eased: number; left: number }> {
  const nt = tris.length / 3
  const bad = (t: number) => isSliver(xz, pos, tris[3 * t], tris[3 * t + 1], tris[3 * t + 2])
  const round: number[] = []
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    if (bad(t)) round.push(t)
  }
  if (!round.length) return { eased: 0, left: 0 }
  const around = new Map<number, number[]>()
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    for (let c = 0; c < 3; c++) {
      const v = tris[3 * t + c]
      const l = around.get(v)
      if (l) l.push(t)
      else around.set(v, [t])
    }
  }
  const badAround = (v: number) => {
    let n = 0
    for (const t of around.get(v) ?? []) if (bad(t)) n++
    return n
  }
  let eased = 0
  let visits = 0
  for (const t of round) {
    if (pause(++visits, 64)) yield
    if (!bad(t)) continue
    let best: { v: number; y: number; dy: number } | null = null
    for (let c = 0; c < 3; c++) {
      const v = tris[3 * t + c]
      if (!movable(v)) continue
      const o1 = tris[3 * t + ((c + 1) % 3)]
      const o2 = tris[3 * t + ((c + 2) % 3)]
      const y0 = pos[3 * v + 1]
      const goal = (pos[3 * o1 + 1] + pos[3 * o2 + 1]) / 2
      const reach = Math.max(-EASE_MAX_M, Math.min(EASE_MAX_M, goal - y0))
      if (Math.abs(reach) < 1e-3) continue
      const before = badAround(v)
      for (let k = 1; k <= EASE_STEPS; k++) {
        const dy = (reach * k) / EASE_STEPS
        if (best && Math.abs(dy) >= Math.abs(best.dy)) break
        pos[3 * v + 1] = y0 + dy
        const after = badAround(v)
        pos[3 * v + 1] = y0
        if (after < before) {
          best = { v, y: y0 + dy, dy }
          break
        }
      }
    }
    if (best) {
      pos[3 * best.v + 1] = best.y
      eased++
    }
  }
  let left = 0
  for (let t = 0; t < nt; t++) {
    if (pause(t, 1024)) yield
    if (bad(t)) left++
  }
  return { eased, left }
}

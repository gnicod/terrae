// World v2 roundabouts (job J13b, junctions perfect): rings assembled from the ways OSM tags junction=roundabout, pure.
//
// A ring is one or more `rb` ways chained through shared OSM nodes. Its profile is already level (road-profile `rb`), so the ring is
// one surface at one height; what is left to build is the island in the middle, and what is left to check is that the ring closes,
// is level, that every hole it encloses has its island, and that every arm meets it flush (the arms are T junctions against the
// ring: probeJunctions covers them).
//
// Pass 3 (founder, 2026-10-14: no exemptions):
// - closeRings: a chain OSM leaves open (a piece of the ring tagged without junction=roundabout, Place Saint-Georges) is closed
//   through the same-named carriageways that join its loose ends, which then become ring ways; a tagged piece that cannot be closed
//   that way is an arc, not a ring (Place de la Concorde's 30 m), and is drawn as the road it is.
// - findRings: the holes of the ring graph are its planar faces (a chain of two roundabouts, a ring with a tagged slip road: one
//   hole each), and each hole gets the island that fits it: the hole inset by the strip (a polygon, for lumpy rings), else the
//   largest disc clear of every strip, else, for a mini ring with no room inside the strips, a low painted dome on the ring.
import { pause, runSync, type Steps } from '../shared/steps'
import { STRIP_HALF_M } from './cell-terrain'
import type { ProfileClass } from './road-profile'

export interface RingLine {
  wayId: number
  cls: ProfileClass
  rb?: boolean
  osm: ArrayLike<number>
  x: ArrayLike<number>
  z: ArrayLike<number>
  /** nodeAt: the profile sample of each vertex (identity when absent) */
  profile: { y: ArrayLike<number>; nodeAt?: ArrayLike<number> }
}

export interface Island {
  /** raised: a kerbed island at kerb height; mini: a low painted dome a car can cross (mini roundabout) */
  kind: 'raised' | 'mini'
  /** Centroid (ownership: the cell holding it builds it) */
  x: number
  z: number
  /** Ring surface height round the hole */
  y: number
  /** The island's outline (x, z pairs, counter-clockwise in x/z), the kerb's outer edge */
  outer: number[]
  /** The cap's outline, same vertex count as outer (the kerb band is between them) */
  inner: number[]
  /** Equivalent radius sqrt(area / pi) of the outline */
  r: number
}

export interface Ring {
  /** Centre of the ring's vertices */
  x: number
  z: number
  /** Mean radius of the ring's vertices round the centre */
  r: number
  /** Half width of the widest ring strip */
  half: number
  /** Mean surface height of the ring */
  y: number
  /** Highest minus lowest profile height over the ring's nodes (0: one level) */
  spread: number
  /** Share of the vertices' radii off the mean (round: small) */
  roundness: number
  /** The chain encloses at least one hole */
  closed: boolean
  wayIds: number[]
  /** Holes (bounded faces of the ring graph) */
  faces: number
  /** Holes left without an island */
  bare: number
  islands: Island[]
  /** The largest island's equivalent radius (0: none) */
  island: number
}

/** A ring is a ring when its radii stay within this share of the mean (stats only: islands follow the hole's shape) */
export const RING_ROUND = 0.45
/** Kerb strip around the island, metres */
export const KERB_M = 0.35
/** Island at least this wide (radius, metres) is worth building */
export const ISLAND_MIN_R = 0.8
/** Level spread of a ring above this is a slope across the ring, metres */
export const RING_LEVEL_TOL_M = 0.05
/** Island edge this far off the strip edge, metres */
export const ISLAND_GAP_M = 0.1
/** Mini dome radius bounds, metres */
export const MINI_R = [0.8, 1.6] as const
/** A hole up to this equivalent radius with no room for a raised island gets the mini dome */
export const MINI_HOLE_R = 8
/** A gap OSM leaves in a ring is closed through same-named carriageways up to this long, metres */
export const CLOSE_MAX_M = 90

/** The island radius that fits inside a ring of centre radius `r` and strip half width `half` (0 when too small) */
export const islandRadius = (r: number, half: number): number => {
  const ri = r - half - ISLAND_GAP_M
  return ri >= ISLAND_MIN_R ? ri : 0
}

// ---------------------------------------------------------------------------------------------------------------------------
// closeRings

export interface RingWay {
  id: number
  k: string
  name?: string
  roundabout: boolean
  osm: ArrayLike<number>
  x: ArrayLike<number>
  z: ArrayLike<number>
}

/** Classes a ring can be closed through (carriageways, not paths) */
const CLOSER_K = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'road'])

const wayLen = (w: Pick<RingWay, 'x' | 'z'>): number => {
  let s = 0
  for (let i = 1; i < w.x.length; i++) s += Math.hypot(w.x[i] - w.x[i - 1], w.z[i] - w.z[i - 1])
  return s
}

/**
 * Closes the rings OSM leaves open and finds the arcs, on one tile's ways (they are whole ways, so a ring and the carriageways at
 * its ends come together). Returns the ways to tag as ring ways (closers) and the tagged ways that are no ring (arcs).
 */
export function closeRings(ways: readonly RingWay[]): { closers: number[]; arcs: number[] } {
  const rb = ways.filter((w) => w.roundabout && w.osm.length >= 2)
  const closers: number[] = []
  const arcs: number[] = []
  if (!rb.length) return { closers, arcs }
  const groups = groupByNodes(rb.map((w) => w.osm))
  // Candidate closers by end node
  const byEnd = new Map<number, RingWay[]>()
  for (const w of ways) {
    if (w.roundabout || !CLOSER_K.has(w.k) || w.osm.length < 2) continue
    for (const id of [w.osm[0], w.osm[w.osm.length - 1]]) {
      let l = byEnd.get(id)
      if (!l) byEnd.set(id, (l = []))
      l.push(w)
    }
  }
  for (const members of groups) {
    const ls = members.map((i) => rb[i])
    const loose = looseEnds(ls.map((l) => l.osm))
    if (!loose.length) continue
    const names = new Set(ls.map((l) => l.name ?? ''))
    const total = ls.reduce((s, l) => s + wayLen(l), 0)
    const cap = Math.min(CLOSE_MAX_M, Math.max(30, 1.5 * total))
    const used = new Set<number>()
    const open = new Set(loose)
    // Pair the loose ends greedily by the shortest same-named path between them (Dijkstra over whole ways, end to end)
    for (;;) {
      let best: { len: number; ways: number[]; a: number; b: number } | null = null
      for (const a of open) {
        const p = shortestTo(a, open, byEnd, names, used, cap)
        if (p && (!best || p.len < best.len)) best = { ...p, a }
      }
      if (!best) break
      for (const id of best.ways) {
        used.add(id)
        closers.push(id)
      }
      open.delete(best.a)
      open.delete(best.b)
    }
    // A tagged chain with no cycle even with its closers is an arc
    const all = [...ls.map((l) => l.osm), ...ways.filter((w) => used.has(w.id)).map((w) => w.osm)]
    if (!hasCycle(all)) for (const l of ls) arcs.push(l.id)
  }
  closers.sort((a, b) => a - b)
  arcs.sort((a, b) => a - b)
  return { closers: [...new Set(closers)], arcs }
}

function shortestTo(from: number, targets: Set<number>, byEnd: Map<number, RingWay[]>, names: Set<string>, used: Set<number>, cap: number): { len: number; ways: number[]; b: number } | null {
  const dist = new Map<number, number>([[from, 0]])
  const via = new Map<number, { way: number; prev: number }>()
  const done = new Set<number>()
  for (;;) {
    let u = -1
    let du = Infinity
    for (const [n, d] of dist) if (!done.has(n) && d < du) {
      u = n
      du = d
    }
    if (u < 0 || du > cap) return null
    done.add(u)
    if (u !== from && targets.has(u)) {
      const out: number[] = []
      for (let n = u; n !== from; n = via.get(n)!.prev) out.push(via.get(n)!.way)
      return { len: du, ways: out, b: u }
    }
    for (const w of byEnd.get(u) ?? []) {
      if (used.has(w.id) || !names.has(w.name ?? '')) continue
      const v = w.osm[0] === u ? w.osm[w.osm.length - 1] : w.osm[0]
      const d = du + wayLen(w)
      if (d < (dist.get(v) ?? Infinity)) {
        dist.set(v, d)
        via.set(v, { way: w.id, prev: u })
      }
    }
  }
}

/** Union-find of node lists sharing an OSM node: the groups, as indices */
function groupByNodes(lists: readonly ArrayLike<number>[]): number[][] {
  const parent = lists.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const byNode = new Map<number, number>()
  lists.forEach((l, i) => {
    for (let k = 0; k < l.length; k++) {
      const id = l[k]
      if (!id) continue
      const j = byNode.get(id)
      if (j === undefined) byNode.set(id, i)
      else parent[find(i)] = find(j)
    }
  })
  const groups = new Map<number, number[]>()
  lists.forEach((_, i) => {
    const g = find(i)
    let list = groups.get(g)
    if (!list) groups.set(g, (list = []))
    list.push(i)
  })
  return [...groups.values()]
}

/** Nodes of the chain with one edge only (after the chain is read as a graph of consecutive nodes) */
function looseEnds(lists: readonly ArrayLike<number>[]): number[] {
  const deg = new Map<number, Set<number>>()
  const link = (a: number, b: number) => {
    if (!a || !b || a === b) return
    let s = deg.get(a)
    if (!s) deg.set(a, (s = new Set()))
    s.add(b)
  }
  for (const l of lists) for (let k = 1; k < l.length; k++) {
    link(l[k - 1], l[k])
    link(l[k], l[k - 1])
  }
  return [...deg].filter(([, s]) => s.size === 1).map(([n]) => n).sort((a, b) => a - b)
}

function hasCycle(lists: readonly ArrayLike<number>[]): boolean {
  const parent = new Map<number, number>()
  const find = (i: number): number => {
    const p = parent.get(i) ?? i
    if (p === i) return i
    const r = find(p)
    parent.set(i, r)
    return r
  }
  const seen = new Set<string>()
  for (const l of lists) for (let k = 1; k < l.length; k++) {
    const a = l[k - 1]
    const b = l[k]
    if (!a || !b || a === b) continue
    const key = a < b ? `${a}:${b}` : `${b}:${a}`
    if (seen.has(key)) continue
    seen.add(key)
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return true
    parent.set(ra, rb)
  }
  return false
}

// ---------------------------------------------------------------------------------------------------------------------------
// findRings

interface V {
  x: number
  z: number
  y: number
  adj: Set<string>
}

interface Seg {
  ax: number
  az: number
  bx: number
  bz: number
  /** Clearance the island keeps from this segment */
  c: number
}

/** Rings among the lines: groups of `rb` ways sharing OSM nodes, each hole with its island */
export function findRings(lines: readonly RingLine[]): Ring[] {
  return runSync(findRingsSteps(lines))
}

export function* findRingsSteps(lines: readonly RingLine[]): Steps<Ring[]> {
  const rb = lines.filter((l) => l.rb && l.x.length >= 2)
  if (!rb.length) return []
  const others = lines.filter((l) => !l.rb)
  const out: Ring[] = []
  for (const members of groupByNodes(rb.map((l) => l.osm))) {
    const ls = members.map((i) => rb[i])
    // The ring graph: one vertex per OSM node (a vertex with no id is its own)
    const vs = new Map<string, V>()
    for (const l of ls) {
      let prev = ''
      for (let k = 0; k < l.x.length; k++) {
        const key = l.osm[k] ? String(l.osm[k]) : `w${l.wayId}:${k}`
        let v = vs.get(key)
        if (!v) {
          const at = l.profile.nodeAt ? l.profile.nodeAt[k] : k
          vs.set(key, (v = { x: l.x[k], z: l.z[k], y: l.profile.y[Math.min(at, l.profile.y.length - 1)], adj: new Set() }))
        }
        if (prev && prev !== key) {
          v.adj.add(prev)
          vs.get(prev)!.adj.add(key)
        }
        prev = key
      }
    }
    if (vs.size < 3) continue
    let cx = 0
    let cz = 0
    let ys = 0
    let lo = Infinity
    let hi = -Infinity
    for (const v of vs.values()) {
      cx += v.x
      cz += v.z
      ys += v.y
      lo = Math.min(lo, v.y)
      hi = Math.max(hi, v.y)
    }
    cx /= vs.size
    cz /= vs.size
    let r = 0
    for (const v of vs.values()) r += Math.hypot(v.x - cx, v.z - cz)
    r /= vs.size
    let dev = 0
    for (const v of vs.values()) dev = Math.max(dev, Math.abs(Math.hypot(v.x - cx, v.z - cz) - r))
    const half = Math.max(...ls.map((l) => STRIP_HALF_M[l.cls]))
    // Holes: the bounded faces of the graph once its spurs are pruned
    const core = prune(vs)
    const faces = core.size >= 3 ? boundedFaces(core) : []
    // What an island keeps clear of: the ring's strips, and every other road's strip
    const ringSegs: Seg[] = []
    for (const [key, v] of core) for (const n of v.adj) if (key < n) {
      const w = core.get(n)!
      ringSegs.push({ ax: v.x, az: v.z, bx: w.x, bz: w.z, c: half + ISLAND_GAP_M })
    }
    const islands: Island[] = []
    let bare = 0
    for (const f of faces) {
      const isl = yield* islandFor(f, half, ringSegs, others, core)
      if (isl) islands.push(isl)
      else bare++
    }
    out.push({
      x: cx,
      z: cz,
      r,
      half,
      y: ys / vs.size,
      spread: hi - lo,
      roundness: r > 0 ? dev / r : 1,
      closed: faces.length > 0,
      wayIds: ls.map((l) => l.wayId).sort((a, b) => a - b),
      faces: faces.length,
      bare,
      islands,
      island: islands.reduce((m, i) => Math.max(m, i.r), 0),
    })
  }
  return out
}

/** The graph without its dangling chains (a tagged slip road, an arc) */
function prune(vs: Map<string, V>): Map<string, V> {
  const g = new Map<string, V>()
  for (const [k, v] of vs) g.set(k, { ...v, adj: new Set(v.adj) })
  for (let again = true; again; ) {
    again = false
    for (const [k, v] of g) if (v.adj.size <= 1) {
      for (const n of v.adj) g.get(n)?.adj.delete(k)
      g.delete(k)
      again = true
    }
  }
  return g
}

const area = (p: readonly number[]): number => {
  let a = 0
  for (let i = 0, n = p.length / 2; i < n; i++) {
    const j = (i + 1) % n
    a += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]
  }
  return a / 2
}

/** The bounded faces of a planar graph (each traced counter-clockwise in x/z: positive area); the outer faces are dropped */
function boundedFaces(g: Map<string, V>): Array<{ pts: number[]; ys: number[] }> {
  // Neighbours of each vertex by angle
  const order = new Map<string, string[]>()
  for (const [k, v] of g) order.set(k, [...v.adj].sort((a, b) => {
    const A = g.get(a)!
    const B = g.get(b)!
    return Math.atan2(A.z - v.z, A.x - v.x) - Math.atan2(B.z - v.z, B.x - v.x) || (a < b ? -1 : 1)
  }))
  const used = new Set<string>()
  const faces: Array<{ pts: number[]; ys: number[] }> = []
  const keys = [...g.keys()].sort()
  for (const u0 of keys) for (const v0 of order.get(u0)!) {
    if (used.has(`${u0}>${v0}`)) continue
    const pts: number[] = []
    const ys: number[] = []
    let u = u0
    let v = v0
    let ok = true
    for (let guard = 0; ; guard++) {
      if (guard > 4 * g.size + 8) {
        ok = false
        break
      }
      used.add(`${u}>${v}`)
      const U = g.get(u)!
      pts.push(U.x, U.z)
      ys.push(U.y)
      // Next: at v, the neighbour just clockwise of u (the face on the left of u->v)
      const nb = order.get(v)!
      const i = nb.indexOf(u)
      const w = nb[(i - 1 + nb.length) % nb.length]
      u = v
      v = w
      if (u === u0 && v === v0) break
    }
    if (!ok || pts.length < 6) continue
    if (area(pts) > 1e-6) faces.push({ pts, ys })
  }
  return faces
}

/** Point to segment distance */
const segDist = (px: number, pz: number, s: Seg): number => {
  const dx = s.bx - s.ax
  const dz = s.bz - s.az
  const L = dx * dx + dz * dz
  const t = L > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / L)) : 0
  return Math.hypot(px - s.ax - t * dx, pz - s.az - t * dz)
}

const inside = (p: readonly number[], x: number, z: number): boolean => {
  let c = false
  for (let i = 0, n = p.length / 2, j = n - 1; i < n; j = i++) {
    const xi = p[2 * i]
    const zi = p[2 * i + 1]
    const xj = p[2 * j]
    const zj = p[2 * j + 1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c
  }
  return c
}

const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean => {
  const d1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax)
  const d2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax)
  const d3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx)
  const d4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx)
  return d1 * d2 < 0 && d3 * d4 < 0
}

/** No two non-adjacent edges cross */
function simple(p: readonly number[]): boolean {
  const n = p.length / 2
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n
    for (let j = i + 2; j < n; j++) {
      const j2 = (j + 1) % n
      if (j2 === i) continue
      if (cross(p[2 * i], p[2 * i + 1], p[2 * i2], p[2 * i2 + 1], p[2 * j], p[2 * j + 1], p[2 * j2], p[2 * j2 + 1])) return false
    }
  }
  return true
}

/** The polygon offset inwards by d (mitred; a counter-clockwise polygon) */
export function insetPolygon(p: readonly number[], d: number): number[] {
  const n = p.length / 2
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const h = (i - 1 + n) % n
    const j = (i + 1) % n
    let ax = p[2 * i] - p[2 * h]
    let az = p[2 * i + 1] - p[2 * h + 1]
    let bx = p[2 * j] - p[2 * i]
    let bz = p[2 * j + 1] - p[2 * i + 1]
    const la = Math.hypot(ax, az) || 1
    const lb = Math.hypot(bx, bz) || 1
    ax /= la
    az /= la
    bx /= lb
    bz /= lb
    // Inward normal of a counter-clockwise edge (x, z): (-z, x)
    const nx = -az - bz
    const nz = ax + bx
    const ln = Math.hypot(nx, nz)
    const cos = ln > 1e-9 ? (-az * nx + ax * nz) / ln : 1
    const m = d / Math.max(cos, 0.2)
    out.push(p[2 * i] + (ln > 1e-9 ? (nx / ln) * m : -az * d), p[2 * i + 1] + (ln > 1e-9 ? (nz / ln) * m : ax * d))
  }
  return out
}

/** Is the outline clear of every segment (by its clearance) and does no segment cross into it? */
function clear(poly: readonly number[], segs: readonly Seg[]): boolean {
  const n = poly.length / 2
  for (const s of segs) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const x = poly[2 * i]
      const z = poly[2 * i + 1]
      if (segDist(x, z, s) < s.c - 0.05) return false
      if (segDist((x + poly[2 * j]) / 2, (z + poly[2 * j + 1]) / 2, s) < s.c - 0.05) return false
      if (cross(x, z, poly[2 * j], poly[2 * j + 1], s.ax, s.az, s.bx, s.bz)) return false
    }
    if (inside(poly, s.ax, s.az) || inside(poly, s.bx, s.bz)) return false
  }
  return true
}

const disc = (x: number, z: number, r: number, segs = 28): number[] => {
  const out: number[] = []
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs
    out.push(x + r * Math.cos(a), z + r * Math.sin(a))
  }
  return out
}

const centroid = (p: readonly number[]): [number, number] => {
  const a = area(p)
  let x = 0
  let z = 0
  for (let i = 0, n = p.length / 2; i < n; i++) {
    const j = (i + 1) % n
    const c = p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]
    x += (p[2 * i] + p[2 * j]) * c
    z += (p[2 * i + 1] + p[2 * j + 1]) * c
  }
  return Math.abs(a) > 1e-9 ? [x / (6 * a), z / (6 * a)] : [p[0], p[1]]
}

function* islandFor(f: { pts: number[]; ys: number[] }, half: number, ringSegs: readonly Seg[], others: readonly RingLine[], core: Map<string, V>): Steps<Island | null> {
  const pts = f.pts
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 0; i < pts.length; i += 2) {
    minX = Math.min(minX, pts[i])
    maxX = Math.max(maxX, pts[i])
    minZ = Math.min(minZ, pts[i + 1])
    maxZ = Math.max(maxZ, pts[i + 1])
  }
  const y = f.ys.reduce((s, v) => s + v, 0) / f.ys.length
  const d = half + ISLAND_GAP_M
  // The other roads that come near the hole (an arm's first metres, a road through the middle of a big place)
  const segs: Seg[] = [...ringSegs.filter((s) => Math.max(s.ax, s.bx) >= minX - d && Math.min(s.ax, s.bx) <= maxX + d && Math.max(s.az, s.bz) >= minZ - d && Math.min(s.az, s.bz) <= maxZ + d)]
  const onRing = (x: number, z: number) => {
    for (const v of core.values()) if (Math.abs(v.x - x) < 1e-6 && Math.abs(v.z - z) < 1e-6) return true
    return false
  }
  let checked = 0
  for (const l of others) {
    const c = STRIP_HALF_M[l.cls] + ISLAND_GAP_M
    for (let k = 1; k < l.x.length; k++) {
      if (pause(++checked, 1024)) yield
      const s = { ax: l.x[k - 1], az: l.z[k - 1], bx: l.x[k], bz: l.z[k], c }
      if (Math.max(s.ax, s.bx) < minX - c || Math.min(s.ax, s.bx) > maxX + c || Math.max(s.az, s.bz) < minZ - c || Math.min(s.az, s.bz) > maxZ + c) continue
      // An arm meeting the ring: its piece within the ring's strip is the mouth, not the hole
      if (onRing(s.ax, s.az) || onRing(s.bx, s.bz)) {
        const inner = onRing(s.ax, s.az) ? { x: s.bx, z: s.bz } : { x: s.ax, z: s.az }
        if (!inside(pts, inner.x, inner.z)) continue
      }
      segs.push(s)
    }
  }
  const req = Math.sqrt(area(pts) / Math.PI)
  const mk = (kind: Island['kind'], outer: number[], kerb: number): Island => {
    let inner = kerb > 0 ? insetPolygon(outer, kerb) : outer.slice()
    if (kerb > 0 && (!simple(inner) || area(inner) <= 0)) inner = outer.slice()
    const [x, z] = centroid(outer)
    return { kind, x, z, y, outer, inner, r: Math.sqrt(Math.abs(area(outer)) / Math.PI) }
  }
  // 1. The hole inset by the strip: the island follows the hole's shape
  const inset = insetPolygon(pts, d)
  if (area(inset) >= Math.PI * ISLAND_MIN_R * ISLAND_MIN_R && simple(inset) && clear(inset, segs)) return mk('raised', inset, KERB_M)
  // 2. The largest disc clear of every strip (a grid search over the hole, then refined)
  let best = { x: 0, z: 0, c: -Infinity }
  const clearance = (x: number, z: number) => {
    let c = Infinity
    for (const s of segs) c = Math.min(c, segDist(x, z, s) - s.c)
    return c
  }
  const step = Math.max(0.25, Math.max(maxX - minX, maxZ - minZ) / 32)
  for (let x = minX + step / 2; x < maxX; x += step) for (let z = minZ + step / 2; z < maxZ; z += step) {
    if (pause(++checked, 64)) yield
    if (!inside(pts, x, z)) continue
    const c = clearance(x, z)
    if (c > best.c) best = { x, z, c }
  }
  for (let s = step / 2; s > 0.02; s /= 2) for (const [dx, dz] of [[s, 0], [-s, 0], [0, s], [0, -s]]) {
    const x = best.x + dx
    const z = best.z + dz
    if (pause(++checked, 64)) yield
    if (!inside(pts, x, z)) continue
    const c = clearance(x, z)
    if (c > best.c) best = { x, z, c }
  }
  if (best.c - 0.05 >= ISLAND_MIN_R) {
    const o = disc(best.x, best.z, best.c - 0.05)
    return mk('raised', o, Math.min(KERB_M, (best.c - 0.05) / 2))
  }
  // 3. A mini ring: no room inside the strips, a low painted dome at the hole's middle (crossable, as a mini roundabout is)
  if (req <= MINI_HOLE_R) {
    const [x, z] = centroid(pts)
    if (inside(pts, x, z)) return mk('mini', disc(x, z, Math.max(MINI_R[0], Math.min(MINI_R[1], 0.45 * req)), 20), 0)
  }
  return null
}

/** Counts for the probe: rings, rings left open, rings off level, rings off round, rings with a hole left bare */
export interface RingStats {
  rings: number
  open: number
  slanted: number
  lumpy: number
  noIsland: number
  /** Holes and the islands they got (raised, mini) */
  holes: number
  raised: number
  mini: number
}

export const emptyRingStats = (): RingStats => ({ rings: 0, open: 0, slanted: 0, lumpy: 0, noIsland: 0, holes: 0, raised: 0, mini: 0 })

export function ringStats(rings: readonly Ring[], inBounds: (x: number, z: number) => boolean = () => true): RingStats {
  const s = emptyRingStats()
  for (const r of rings) {
    if (!inBounds(r.x, r.z)) continue
    s.rings++
    if (!r.closed) s.open++
    if (r.spread > RING_LEVEL_TOL_M) s.slanted++
    if (r.roundness > RING_ROUND) s.lumpy++
    if (r.bare) s.noIsland++
    s.holes += r.faces
    for (const i of r.islands) s[i.kind]++
  }
  return s
}

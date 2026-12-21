// World v2 rails of a cell (job J12): the vector tile's railways (data.mvt.rails, local metres, each piece clipped to the
// cell's own square so a line is drawn once) as ONE vertex-coloured mesh: a ballast bed with its two rails on the drawn
// ground, a deck on piers where the line is on a bridge, and a flush panel with the rails set in it where the line runs
// over a road at grade (the bed ramps down to the road's height over 3 m, as v1 does).
//
// This is the lean cousin of the v1 chunk builder (components/world3d/rail-scene.ts). P13a: sleepers (tops only, within v1's
// SLEEPER_REACH_M of the route, not on the lean tier) and v1's level-crossing signals (cross, lights, half barrier) where a line
// crosses the route at grade; the signals go to the world, which hands them to the trains (blinking lights, arms) with the
// pieces it chains for buildTrains. Heights come from the cell's terrain sampler and the road network, so a line follows the
// ground that is drawn. Tunnel lines are not drawn (nothing underground). The mesh is `roadOk`: it lies on roads by design.
import * as THREE from 'three'
import type { Steps } from '../shared/steps'
import { levelCrossings, lineLength, railProfile, type RailLine } from '../shared/rails'
import type { Track } from '../shared/route-track'
import type { RouteIndex } from '../shared/route-index'
import { addCrossingSignal, SLEEPER_REACH_M, Tris as SignalTris, type CrossingSignal } from '../shared-scene/rail-scene'
import type { DistanceField } from '../v2/distance-field'
import type { RoadNetwork } from '../v2/road-network'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { WaterProbe } from '../v2/cell-placement'

type P3 = [number, number, number]
type V = [number, number, number]

const C = (hex: string) => new THREE.Color(hex)
const BALLAST = C('#8b857c')
const BALLAST_DARK = C('#6f6a62')
const RAIL = C('#55524e')
const RAIL_TOP = C('#b3b0aa')
const DECK = C('#a7a39a')
const PANEL = C('#6b6862')
const PANEL_ALT = C('#615e58')
const FLANGEWAY = C('#2b2a28')
const SLEEPER = C('#6e5f4e')

const GAUGE = 1.435
const NARROW_GAUGE = 1.0
/** Ballast and rails come down to the road's height over this many metres before a road */
const RAMP_M = 3
/** The panel: this far either side of the track's middle */
const PANEL_HALF_M = 1.5
const SLAB_M = 1.2
/** Metres between profile samples on the open ground */
export const RAIL_STEP_M = 6
/** FIX-RAILS: triangles the rail lines may always spend in a cell, whatever the allowance (about 600 m of lean line) */
export const RAIL_LINE_FLOOR = 600

/** Triangles per metre of a full ground line (ballast 3 quads + 2 rails of 3 quads each, every 6 m) */
export const RAIL_TRIS_PER_M = 3
/** ... and of the lean form (the rails' tops only) */
export const RAIL_TRIS_PER_M_LEAN = 1.7
/** P13a: a sleeper is one top quad every 0.65 m (v1's spacing) */
export const SLEEPER_STEP_M = 0.65
export const SLEEPER_TRIS_PER_M = 2 / SLEEPER_STEP_M
const SLEEPER_HALF_ALONG = 0.12
const SLEEPER_HALF_ACROSS = 1.3
/** Distance to the route (Infinity beyond maxR) */
export type RouteDist = (x: number, z: number, maxR: number) => number

/** Memoised "within v1's sleeper reach of the route" on a 10 m grid */
export function sleeperReach(routeDist: RouteDist): (x: number, z: number) => boolean {
  const memo = new Map<number, boolean>()
  return (x, z) => {
    const k = (Math.floor(x / 10) + 100000) * 200000 + (Math.floor(z / 10) + 100000)
    let v = memo.get(k)
    if (v === undefined) memo.set(k, (v = routeDist((Math.floor(x / 10) + 0.5) * 10, (Math.floor(z / 10) + 0.5) * 10, SLEEPER_REACH_M) <= SLEEPER_REACH_M))
    return v
  }
}

/** Metres of a line the cell owns that lie within the sleepers' reach of the route */
export function sleeperMetres(pts: ReadonlyArray<readonly number[]>, bounds: Bounds, reach: (x: number, z: number) => boolean): number {
  let m = 0
  for (let i = 1; i < pts.length; i++) {
    const mx = (pts[i][0] + pts[i - 1][0]) / 2
    const mz = (pts[i][1] + pts[i - 1][1]) / 2
    if (mx >= bounds.minX && mx < bounds.maxX && mz >= bounds.minZ && mz < bounds.maxZ && reach(mx, mz)) m += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  }
  return m
}

/** Pieces of a line made of the segments the cell owns (middles inside the bounds) */
export function ownedRuns(line: RailLine, bounds: Bounds): RailLine[] {
  const out: RailLine[] = []
  let cur: Array<[number, number]> = []
  const flush = () => {
    if (cur.length >= 2) out.push({ ...line, points: cur })
    cur = []
  }
  for (let i = 1; i < line.points.length; i++) {
    const a = line.points[i - 1]
    const b = line.points[i]
    const mx = (a[0] + b[0]) / 2
    const mz = (a[1] + b[1]) / 2
    if (mx >= bounds.minX && mx < bounds.maxX && mz >= bounds.minZ && mz < bounds.maxZ) {
      if (!cur.length) cur.push(a)
      cur.push(b)
    } else flush()
  }
  flush()
  return out
}

/** The level crossings of the route and these lines that this cell owns (a line cut at the cell's edge is not a crossing there) */
export function ownedCrossings(track: Track, index: RouteIndex, lines: ReadonlyArray<RailLine>, bounds: Bounds, atGrade: (x: number, z: number) => boolean) {
  const runs = lines.flatMap((l) => (l.bridge || l.tunnel ? [] : ownedRuns(l, bounds)))
  return levelCrossings(track, index, runs, []).filter((c) => c.x >= bounds.minX && c.x < bounds.maxX && c.z >= bounds.minZ && c.z < bounds.maxZ && atGrade(c.x, c.z))
}

/** Triangles a cell's rails will ask for, from the tile's lines (the ledger's demand; tunnels are not drawn) */
export function railDemand(rails: ReadonlyArray<RailLine>, bounds?: Bounds, sleeperDist?: RouteDist): number {
  let m = 0
  let sl = 0
  const reach = bounds && sleeperDist ? sleeperReach(sleeperDist) : null
  for (const l of rails) {
    if (l.tunnel || l.points.length < 2) continue
    m += ownedLength(l.points, bounds)
    if (reach) sl += sleeperMetres(l.points, bounds!, reach)
  }
  return Math.round(m * RAIL_TRIS_PER_M + sl * SLEEPER_TRIS_PER_M)
}

type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number }

/** Metres of a line whose segments the cell owns (by their middles); the whole line without bounds. A tile's line runs far past the cell */
export function ownedLength(pts: ReadonlyArray<readonly number[]>, bounds?: Bounds): number {
  if (!bounds) return lineLength(pts as ReadonlyArray<readonly [number, number]>)
  let m = 0
  for (let i = 1; i < pts.length; i++) {
    const mx = (pts[i][0] + pts[i - 1][0]) / 2
    const mz = (pts[i][1] + pts[i - 1][1]) / 2
    if (mx >= bounds.minX && mx < bounds.maxX && mz >= bounds.minZ && mz < bounds.maxZ) m += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  }
  return m
}

/** The material of the rails: the panels lie on the asphalt, so the mesh is pulled toward the camera a little */
export function createRailMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 })
  m.userData.shared = true
  return m
}

export interface RailsArgs {
  rails: ReadonlyArray<RailLine>
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  sampler: TerrainSampler
  net: RoadNetwork
  field: DistanceField | null
  water: WaterProbe | null
  material: THREE.Material
  /** Triangles this cell may spend on rails */
  allow: number
  /** P13a: the route's distance (sleepers within v1's reach of it; none without, none on the lean tier) */
  routeDist?: RouteDist
  lean?: boolean
  /** P13a: the route's track and index (level-crossing signals; none without) */
  route?: () => { track: Track; index: RouteIndex } | null
}

export interface CellRailsInfo {
  lines: number
  metres: number
  bridges: number
  /** Road crossings at grade (a panel each) */
  panels: number
  /** P13a: sleepers drawn, and level-crossing signals built (two approaches each) */
  sleepers: number
  signals: number
  tris: number
  /** Lines left out for want of budget */
  skipped: number
  form: 'full' | 'lean' | 'none'
  ms: number
}

export interface RailsResult {
  mesh: THREE.Mesh | null
  /** The pieces drawn, with heights: the world chains them into the lines the trains run on */
  pieces: Array<{ key: string; pts: P3[] }>
  /** P13a: v1's level-crossing signals for the trains to blink */
  signals: CrossingSignal[]
  info: CellRailsInfo
}

class Tris {
  p: number[] = []
  c: number[] = []
  quad(a: V, b: V, c: V, d: V, col: THREE.Color) {
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2])
    for (let i = 0; i < 6; i++) this.c.push(col.r, col.g, col.b)
  }
  /** A box: centre, unit axis u, half sizes along u, up and across */
  box(cx: number, cy: number, cz: number, ux: number, uz: number, hu: number, hv: number, hw: number, col: THREE.Color) {
    const wx = -uz
    const wz = ux
    const v = (su: number, sv: number, sw: number): V => [cx + ux * hu * su + wx * hw * sw, cy + hv * sv, cz + uz * hu * su + wz * hw * sw]
    this.quad(v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), col)
    this.quad(v(-1, -1, -1), v(1, -1, -1), v(1, 1, -1), v(-1, 1, -1), col)
    this.quad(v(1, -1, 1), v(-1, -1, 1), v(-1, 1, 1), v(1, 1, 1), col)
    this.quad(v(-1, -1, 1), v(-1, -1, -1), v(-1, 1, -1), v(-1, 1, 1), col)
    this.quad(v(1, -1, -1), v(1, -1, 1), v(1, 1, 1), v(1, 1, -1), col)
  }
  get triangles() {
    return this.p.length / 9
  }
}

/** What a point of a railway is over: a road at grade (the panel's height there), the ramp before one, or open ground */
interface Cover {
  on: boolean
  y: number
  /** Metres past the road's edge (Infinity: no road near) */
  out: number
}
const OPEN: Cover = { on: false, y: 0, out: Infinity }

export function* buildCellRails(a: RailsArgs): Steps<RailsResult> {
  const t0 = performance.now()
  const info: CellRailsInfo = { lines: 0, metres: 0, bridges: 0, panels: 0, sleepers: 0, signals: 0, tris: 0, skipped: 0, form: 'none', ms: 0 }
  const lines = a.rails.filter((l) => !l.tunnel && l.points.length >= 2)
  if (!lines.length) return { mesh: null, pieces: [], signals: [], info }
  // P13a: a cell with no allowance for rails (the rider's road furniture took it) still gets its level-crossing signals
  // FIX-RAILS: the lines themselves (the rails' tops, a few hundred triangles) are never starved: they get at least RAIL_LINE_FLOOR, and the nearest line of a cell is always drawn;
  // the sleepers and the full form stay under the allowance
  const lineAllow = Math.max(a.allow, RAIL_LINE_FLOOR)
  const drawLines = true
  const { bounds, sampler, net, field } = a
  const groundY = (x: number, z: number) => sampler.heightAt(x, z)
  const roadY = (x: number, z: number): number | null => {
    const h = net.roadAt(x, z, 10)
    return h && h.kind !== 'tunnel' ? h.y : null
  }
  const cover = (x: number, z: number): Cover => {
    const e = field ? field.at(x, z) : Infinity
    if (e > RAMP_M + 0.5) return OPEN
    const h = net.roadAt(x, z, 14)
    // Only a road at grade is crossed: a bridge or a tunnel road, or one in a cutting, is not
    if (!h || h.kind !== 'ground') return OPEN
    return { on: e <= 0.3, y: h.y + 0.04, out: Math.max(0, e) }
  }
  const owns = (x: number, z: number) => x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ

  // The budget picks the form: the full line if every metre fits, else the rails' tops, else the nearest lines
  let metresAll = 0
  for (const l of lines) metresAll += ownedLength(l.points, bounds)
  const full = metresAll * RAIL_TRIS_PER_M <= lineAllow
  const perM = full ? RAIL_TRIS_PER_M : RAIL_TRIS_PER_M_LEAN
  const reach = !a.lean && a.routeDist ? sleeperReach(a.routeDist) : null
  info.form = !drawLines ? 'none' : full ? 'full' : 'lean'
  // Nearest the roads first: a budget cut drops the far lines
  const order = lines
    .map((l) => {
      let d = Infinity
      if (field) for (let i = 0; i < l.points.length; i += Math.max(1, Math.floor(l.points.length / 5))) d = Math.min(d, field.at(l.points[i][0], l.points[i][1]))
      return { l, d }
    })
    .sort((p, q) => p.d - q.d)

  // Sleepers take at most half the allowance, lines nearest the roads (the rider's) first
  let sleeperSpent = 0
  const T = new Tris()
  const pieces: RailsResult['pieces'] = []
  let spent = 0
  let mark = performance.now()
  for (const { l: line } of drawLines ? order : []) {
    const len = ownedLength(line.points, bounds)
    if (len < 1) continue
    // the nearest line is always drawn (lean when the allowance is small), the next ones only while they fit
    if (spent > 0 && spent + len * perM > lineAllow * 1.08) {
      info.skipped++
      continue
    }
    const sleeperM = reach ? sleeperMetres(line.points, bounds, reach) : 0
    const sleepers = sleeperM > 0 && spent + len * perM + sleeperM * SLEEPER_TRIS_PER_M <= a.allow && sleeperSpent + sleeperM * SLEEPER_TRIS_PER_M <= a.allow * 0.5
    if (sleepers) sleeperSpent += sleeperM * SLEEPER_TRIS_PER_M
    let sleepAt = 0.3
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
    const prof0 = railProfile(line, groundY, roadY, RAIL_STEP_M)
    if (prof0.length < 2) continue
    const p0 = prof0[0]
    const p1 = prof0[prof0.length - 1]
    pieces.push({ key: `${Math.round(p0[0])}:${Math.round(p0[1])}:${Math.round(p1[0])}:${Math.round(p1[1])}`, pts: prof0 })
    const half = (line.narrow ? NARROW_GAUGE : GAUGE) / 2
    // Near a road: every metre, so the panel and the ramps follow it
    const prof: P3[] = [prof0[0]]
    for (let k = 1; k < prof0.length; k++) {
      const [ax, az, ay] = prof0[k - 1]
      const [bx, bz, by] = prof0[k]
      const seg = Math.hypot(bx - ax, bz - az)
      const roadNear = !line.bridge && field !== null && [0, 0.5, 1].some((t) => field.at(ax + (bx - ax) * t, az + (bz - az) * t) < seg + RAMP_M)
      const n = roadNear ? Math.max(1, Math.ceil(seg / 1)) : 1
      for (let q = 1; q <= n; q++) prof.push([ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n, ay + ((by - ay) * q) / n])
    }
    const cov: Cover[] = prof.map(([x, z]) => (line.bridge ? OPEN : cover(x, z)))
    const ramp = (k: number) => Math.min(1, cov[k].out / RAMP_M)
    const yAt = (k: number) => (cov[k].out < RAMP_M ? cov[k].y + (prof[k][2] - cov[k].y) * ramp(k) : prof[k][2])
    let slab = 0
    let along = 0
    let onPanel = false
    const before = T.triangles
    for (let k = 1; k < prof.length; k++) {
      const [ax, az] = prof[k - 1]
      const [bx, bz] = prof[k]
      const sl = Math.hypot(bx - ax, bz - az)
      along += sl
      sleepAt -= sl
      const mx = (ax + bx) / 2
      const mz = (az + bz) / 2
      if (sl < 1e-6 || !owns(mx, mz)) continue
      // Standing in water without a bridge under it: left out
      if (!line.bridge && a.water && a.water.waterAt(mx, mz)) continue
      const ux = (bx - ax) / sl
      const uz = (bz - az) / sl
      const wx = -uz
      const wz = ux
      const at = (x: number, y: number, z: number, o: number, dy = 0): V => [x + wx * o, y + dy, z + wz * o]
      if (cov[k - 1].on || cov[k].on) {
        // Over a road: a panel of slabs with the rails flush in it, at the road's own height
        const ya = cov[k - 1].on ? cov[k - 1].y : cov[k].y
        const yb = cov[k].on ? cov[k].y : cov[k - 1].y
        slab += sl
        if (!onPanel) info.panels++
        onPanel = true
        const tone = Math.floor(slab / SLAB_M) % 2 ? PANEL : PANEL_ALT
        for (let q = 0; q < 2; q++) {
          const o0 = -PANEL_HALF_M + q * PANEL_HALF_M
          T.quad(at(ax, ya, az, o0), at(ax, ya, az, o0 + PANEL_HALF_M), at(bx, yb, bz, o0 + PANEL_HALF_M), at(bx, yb, bz, o0), tone)
        }
        for (const sg of [-1, 1]) {
          const o = sg * half
          if (full) T.quad(at(ax, ya, az, o - sg * 0.035 - sg * 0.07, 0.004), at(ax, ya, az, o - sg * 0.035, 0.004), at(bx, yb, bz, o - sg * 0.035, 0.004), at(bx, yb, bz, o - sg * 0.035 - sg * 0.07, 0.004), FLANGEWAY)
          T.quad(at(ax, ya, az, o - 0.035, 0.008), at(ax, ya, az, o + 0.035, 0.008), at(bx, yb, bz, o + 0.035, 0.008), at(bx, yb, bz, o - 0.035, 0.008), RAIL_TOP)
        }
        continue
      }
      onPanel = false
      const ay = yAt(k - 1)
      const by = yAt(k)
      if (line.bridge) {
        T.quad(at(ax, ay, az, -2.2), at(ax, ay, az, 2.2), at(bx, by, bz, 2.2), at(bx, by, bz, -2.2), DECK)
        if (full) {
          T.quad(at(ax, ay, az, -2.2, -1.1), at(ax, ay, az, -2.2), at(bx, by, bz, -2.2), at(bx, by, bz, -2.2, -1.1), DECK)
          T.quad(at(bx, by, bz, 2.2, -1.1), at(bx, by, bz, 2.2), at(ax, ay, az, 2.2), at(ax, ay, az, 2.2, -1.1), DECK)
        }
        const d0 = Math.floor((along - sl) / 24)
        const d1 = Math.floor(along / 24)
        if (d1 > d0) {
          const pierOnRoad = (px: number, pz: number) => (field !== null && field.at(px, pz) <= 2.4) || (!!a.routeDist && a.routeDist(px, pz, 8) <= 6.2)
          let px = bx
          let pz = bz
          let py = by
          let ok = !pierOnRoad(px, pz)
          if (!ok) {
            for (const off of [-4, 4, -8, 8]) {
              const cx = bx + ux * off
              const cz = bz + uz * off
              if (owns(cx, cz) && !pierOnRoad(cx, cz)) {
                px = cx
                pz = cz
                py = by + (sl > 1e-3 ? ((by - ay) / sl) * off : 0)
                ok = true
                break
              }
            }
          }
          if (ok) {
            const g = groundY(px, pz)
            const h = py - 1.1 - g
            if (h > 1) T.box(px, g + h / 2, pz, ux, uz, 0.6, h / 2, 1.4, DECK)
          }
        }
      } else {
        T.quad(at(ax, ay, az, -1.35), at(ax, ay, az, 1.35), at(bx, by, bz, 1.35), at(bx, by, bz, -1.35), BALLAST)
        T.quad(at(ax, ay, az, -2.1, -0.45), at(ax, ay, az, -1.35), at(bx, by, bz, -1.35), at(bx, by, bz, -2.1, -0.45), BALLAST_DARK)
        T.quad(at(bx, by, bz, 2.1, -0.45), at(bx, by, bz, 1.35), at(ax, ay, az, 1.35), at(ax, ay, az, 2.1, -0.45), BALLAST_DARK)
      }
      const ha = line.bridge ? 0.15 : 0.008 + 0.142 * ramp(k - 1)
      const hb = line.bridge ? 0.15 : 0.008 + 0.142 * ramp(k)
      for (const sg of [-1, 1]) {
        const o = sg * half
        T.quad(at(ax, ay, az, o - 0.035, ha), at(ax, ay, az, o + 0.035, ha), at(bx, by, bz, o + 0.035, hb), at(bx, by, bz, o - 0.035, hb), RAIL_TOP)
        if (full) {
          T.quad(at(ax, ay, az, o - 0.035, 0.02), at(ax, ay, az, o - 0.035, ha), at(bx, by, bz, o - 0.035, hb), at(bx, by, bz, o - 0.035, 0.02), RAIL)
          T.quad(at(bx, by, bz, o + 0.035, 0.02), at(bx, by, bz, o + 0.035, hb), at(ax, ay, az, o + 0.035, ha), at(ax, ay, az, o + 0.035, 0.02), RAIL)
        }
      }
      // P13a: sleepers near the route (none on the ramp), one top quad each at a steady 0.65 m along the line
      if (sleepers && cov[k].out > 1 && cov[k - 1].out > 1 && reach!(mx, mz)) {
        for (let u = Math.max(0, sleepAt); u < sl; u += SLEEPER_STEP_M) {
          const t = u / sl
          const cx = ax + (bx - ax) * t
          const cz = az + (bz - az) * t
          const cy = ay + (by - ay) * t + 0.09
          const hu = SLEEPER_HALF_ALONG
          const hw = SLEEPER_HALF_ACROSS
          T.quad([cx - ux * hu - wx * hw, cy, cz - uz * hu - wz * hw], [cx - ux * hu + wx * hw, cy, cz - uz * hu + wz * hw], [cx + ux * hu + wx * hw, cy, cz + uz * hu + wz * hw], [cx + ux * hu - wx * hw, cy, cz + uz * hu - wz * hw], SLEEPER)
          info.sleepers++
          sleepAt = u + SLEEPER_STEP_M
        }
      }
    }
    spent += T.triangles - before
    info.lines++
    info.metres += len
    if (line.bridge) info.bridges++
  }
  // P13a: level crossings of the route at grade that this cell owns: v1's cross, lights and half barrier on each approach
  const signals: CrossingSignal[] = []
  const frame = a.route?.()
  if (frame) {
    yield
    const atGrade = (x: number, z: number) => {
      const h = net.roadAt(x, z, 12)
      return !h || h.kind === 'ground'
    }
    // Only lines that come near the route (a crossing is within CROSS_M of it; the ends within END_M): sampled every 20 m
    const near = lines.filter((l) => {
      if (l.bridge) return false
      for (let i = 0; i < l.points.length; i++) {
        const [x, z] = l.points[i]
        if (frame.index.distanceToLine(x, z, 40).i >= 0) return true
        if (i === 0) continue
        const [px, pz] = l.points[i - 1]
        const n = Math.ceil(Math.hypot(x - px, z - pz) / 20)
        for (let q = 1; q < n; q++) if (frame.index.distanceToLine(px + ((x - px) * q) / n, pz + ((z - pz) * q) / n, 30).i >= 0) return true
      }
      return false
    })
    const S = new SignalTris()
    for (const c of ownedCrossings(frame.track, frame.index, near, bounds, atGrade)) signals.push(addCrossingSignal(S, c, frame.track, groundY))
    if (S.triangles) {
      T.p.push(...S.p)
      T.c.push(...S.c)
    }
    info.signals = signals.length
  }
  let mesh: THREE.Mesh | null = null
  if (T.triangles > 0) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(T.c, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    mesh = new THREE.Mesh(g, a.material)
    mesh.matrixAutoUpdate = false
    mesh.userData.kind = 'rails'
    mesh.userData.roadOk = true
    info.tris = T.triangles
  }
  info.metres = Math.round(info.metres)
  info.ms = performance.now() - t0
  return { mesh, pieces, signals, info }
}

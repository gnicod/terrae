// Railways in the world: a ballast bed with its two rails (sleepers on the richer tiers, near
// the road), decks and piers where a line is on a bridge, level crossings where a line meets our
// road at grade (the rails across our asphalt, a St Andrew's cross, two red lights and a half
// barrier on each approach: the lights blink and the arms come down while a train comes), and
// now and then a train running a long line (life-scene style: off with the living extras, still
// under reduced motion).

import * as THREE from 'three'
import { trackAt, tangentAt, type Track } from '../shared/route-track'
import type { RouteIndex } from '../shared/route-index'
import { crossingClosed, holdSpeed, lineLength, railProfile, riderNearCrossing, roadFrame, ROAD_GAP_M, sAlong, TRAIN_BRAKE_MAX, TRAIN_PULL, type LevelCrossing, type RailLine } from '../shared/rails'
import { ROUTE_HALF_M as OUR_HALF } from '../shared/buildings'
import { roadProfileY } from './road-mesh'
import type { Steps } from '../shared/steps'
import { seeded, tintWhiteOnly } from './gouache'
import type { Chunk } from './world-chunk'

type Toon = (o: THREE.MeshLambertMaterialParameters, rim?: boolean) => THREE.MeshLambertMaterial
type P3 = [number, number, number]

const C = (hex: string) => new THREE.Color(hex)
const BALLAST = C('#8b857c')
const BALLAST_DARK = C('#6f6a62')
const RAIL = C('#55524e')
const RAIL_TOP = C('#b3b0aa')
const SLEEPER = C('#6e5f4e')
const DECK = C('#a7a39a')
const WHITE = C('#f4f2ec')
const RED = C('#c62a25')
const POST = C('#9aa0a8')
const LAMP_BOARD = C('#1d1f22')

/** Rails are drawn this far from our road at most (and sleepers within SLEEPER_REACH_M on High and Ultra) */
export const RAIL_REACH_M = 1400
export const SLEEPER_REACH_M = 350
const GAUGE = 1.435
const NARROW_GAUGE = 1.0

/** Triangles with colours, one mesh at the end */
export class Tris {
  p: number[] = []
  c: number[] = []
  quad(a: THREE.Vector3Like, b: THREE.Vector3Like, c: THREE.Vector3Like, d: THREE.Vector3Like, col: THREE.Color) {
    this.p.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z)
    for (let i = 0; i < 6; i++) this.c.push(col.r, col.g, col.b)
  }
  /** A box: centre, half sizes along its own axes (u along, v up, w across), colour */
  box(cx: number, cy: number, cz: number, ux: number, uz: number, hu: number, hv: number, hw: number, col: THREE.Color, top = col) {
    const wx = -uz
    const wz = ux
    const v = (su: number, sv: number, sw: number) => ({ x: cx + ux * hu * su + wx * hw * sw, y: cy + hv * sv, z: cz + uz * hu * su + wz * hw * sw })
    this.quad(v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), top)
    this.quad(v(-1, -1, -1), v(1, -1, -1), v(1, 1, -1), v(-1, 1, -1), col)
    this.quad(v(1, -1, 1), v(-1, -1, 1), v(-1, 1, 1), v(1, 1, 1), col)
    this.quad(v(-1, -1, 1), v(-1, -1, -1), v(-1, 1, -1), v(-1, 1, 1), col)
    this.quad(v(1, -1, -1), v(1, -1, 1), v(1, 1, 1), v(1, 1, -1), col)
  }
  get triangles() {
    return this.p.length / 9
  }
}

export interface RailBuildInput {
  group: THREE.Object3D
  own: <T extends { dispose(): void }>(x: T) => T
  toon: Toon
  cull: Chunk[]
  track: Track
  index: RouteIndex
  lines: readonly RailLine[]
  crossings: readonly LevelCrossing[]
  owns: (x: number, z: number) => boolean
  groundY: (x: number, z: number) => number
  /** Our road's height near a point, or null when it is far */
  roadY: (x: number, z: number) => number | null
  sleepers: boolean
  drawDistance: number
  /** Side roads painted on the ground (a railway over one gets a crossing panel, not ballast) */
  sideRoads: ReadonlyArray<{ track: Track; half: number }>
}

/** A level crossing on our road for the trains: where (its lights blink while one comes; trains wait for the rider) */
export interface CrossingSignal {
  key: string
  /** Metres along our road */
  s: number
  x: number
  z: number
  approaches: Array<{
    /** Direction of travel on this approach (unit x, z) */
    fx: number
    fz: number
    /** Between the two lights, on the face the traffic sees */
    lx: number
    ly: number
    lz: number
  }>
}

export interface RailBuild {
  /** The pieces drawn, with heights (the shell chains them into lines for the trains); key: one per tile piece */
  pieces: Array<{ key: string; pts: P3[] }>
  triangles: number
  crossings: number
  signals: CrossingSignal[]
  /** Where railways cross painted side roads (review: the panels there) */
  sideCrossings: Array<{ x: number; z: number; y: number; dx: number; dz: number }>
}

/** Ballast and rails come down to the crossing panel over this many metres before a road */
const RAMP_M = 3
/** A painted side road's panel reaches this far past its asphalt */
const SIDE_PANEL_PAD_M = 0.6
/** The crossing panel: this far either side of the track's middle, slabs this long */
const PANEL_HALF_M = 1.5
const SLAB_M = 1.2
const PANEL = C('#6b6862')
const PANEL_ALT = C('#615e58')
const FLANGEWAY = C('#2b2a28')

/** What a point of a railway is over: a road (the panel's height there), the ramp before one, or the open ground */
interface Cover {
  /** On a road: the crossing panel goes here */
  on: boolean
  /** The panel's height (on), or the nearest road edge's (off, within RAMP_M) */
  y: number
  /** Off a road: metres past its edge (Infinity: no road near) */
  out: number
}

/**
 * One level crossing's signals into `T`: on each approach, before the rails on the right of travel, a post with a St Andrew's cross,
 * the lights' black board and a half barrier standing up. Returns the signal the trains blink and drop the arms of
 * (shared with World v2's cell rails: the geometry is the same pure function of the route's track and the ground)
 */
export function addCrossingSignal(T: Tris, c: LevelCrossing, track: Track, groundY: (x: number, z: number) => number): CrossingSignal {
  const signal: CrossingSignal = { key: `${Math.round(c.x)}:${Math.round(c.z)}`, s: c.s, x: c.x, z: c.z, approaches: [] }
  // Clear of the rails: a shallow crossing puts them far along our road at the posts' offset
  const [ctx, ctz] = tangentAt(track, c.s)
  const sin = Math.max(0.15, Math.abs(c.rx * ctz - c.rz * ctx))
  const back = Math.min(40, 7 + (4.8 * Math.sqrt(1 - sin * sin)) / sin)
  for (const dir of [1, -1] as const) {
    // The approach: before the rails on the right of travel
    const s = c.s - dir * back
    const q = trackAt(track, s)
    const [tx, tz] = tangentAt(track, s)
    const fx = tx * dir
    const fz = tz * dir
    const x = q.x - fz * 4.8
    const z = q.z + fx * 4.8
    const g = groundY(x, z)
    // Post and the St Andrew's cross (a red board behind a white one: the red border), facing the traffic
    T.box(x, g + 1.25, z, fx, fz, 0.05, 1.25, 0.05, POST)
    const yaw = Math.atan2(fz, fx)
    for (const tilt of [0.75, -0.75]) {
      // The boards lie in the plane facing the traffic: across the road, tilted ±43° from the vertical
      const ax = Math.cos(yaw + Math.PI / 2)
      const az = Math.sin(yaw + Math.PI / 2)
      const cy = g + 2.35
      const hl = 0.62
      const pts = (inset: number, push: number) => {
        const dx = Math.cos(tilt)
        const dy = Math.sin(tilt)
        const ex = ax * dx * (hl - inset)
        const ez = az * dx * (hl - inset)
        const ey = dy * (hl - inset)
        const nx = -ax * dy * (0.11 - inset)
        const nz = -az * dy * (0.11 - inset)
        const ny = dx * (0.11 - inset)
        const back = { x: -fx * push, z: -fz * push }
        return [
          { x: x + back.x - ex - nx, y: cy - ey - ny, z: z + back.z - ez - nz },
          { x: x + back.x + ex - nx, y: cy + ey - ny, z: z + back.z + ez - nz },
          { x: x + back.x + ex + nx, y: cy + ey + ny, z: z + back.z + ez + nz },
          { x: x + back.x - ex + nx, y: cy - ey + ny, z: z + back.z - ez + nz },
        ]
      }
      const red = pts(0, 0.02)
      T.quad(red[0], red[1], red[2], red[3], RED)
      T.quad(red[3], red[2], red[1], red[0], RED)
      const white = pts(0.035, 0.035)
      T.quad(white[0], white[1], white[2], white[3], WHITE)
    }
    // The two red lights' black board under the cross (the lamps are the trains' to light)
    T.box(x - fx * 0.06, g + 1.55, z - fz * 0.06, fx, fz, 0.02, 0.2, 0.42, LAMP_BOARD)
    // The half barrier, up: its housing and the arm standing in red and white bands
    const bx = x - fx * 0.9
    const bz = z - fz * 0.9
    T.box(bx, g + 0.55, bz, fx, fz, 0.18, 0.55, 0.18, POST)
    for (let band = 0; band < 8; band++) T.box(bx - fx * 0.25, g + 1.1 + band * 0.55 + 0.275, bz - fz * 0.25, fx, fz, 0.07, 0.275, 0.08, band % 2 ? WHITE : RED)
    signal.approaches.push({ fx, fz, lx: x - fx * 0.09, ly: g + 1.55, lz: z - fz * 0.09 })
  }
  return signal
}

/** A chunk's railways and level crossings (in steps: a yield per line) */
export function* buildRailsSteps(r: RailBuildInput): Steps<RailBuild> {
  const T = new Tris()
  /** The crossings over roads: panels and flush rails, drawn over the asphalt (depth bias) */
  const X = new Tris()
  const pieces: RailBuild['pieces'] = []
  const sideCrossings: RailBuild['sideCrossings'] = []
  const near = (x: number, z: number) => r.index.distanceToLine(x, z, RAIL_REACH_M).i >= 0
  // Painted side roads as segments on a 20 m grid (only the cells railways pass need them)
  const CELL = 20
  const sideCells = new Map<number, Array<[number, number, number, number, number]>>()
  const cellKey = (cx: number, cz: number) => (cx + 50000) * 100000 + (cz + 50000)
  for (const sr of r.sideRoads) {
    const t = sr.track
    for (let i = 1; i < t.n; i++) {
      const pad = sr.half + SIDE_PANEL_PAD_M + RAMP_M
      const x0 = Math.floor((Math.min(t.x[i - 1], t.x[i]) - pad) / CELL)
      const x1 = Math.floor((Math.max(t.x[i - 1], t.x[i]) + pad) / CELL)
      const z0 = Math.floor((Math.min(t.z[i - 1], t.z[i]) - pad) / CELL)
      const z1 = Math.floor((Math.max(t.z[i - 1], t.z[i]) + pad) / CELL)
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const k = cellKey(cx, cz)
        let list = sideCells.get(k)
        if (!list) sideCells.set(k, (list = []))
        list.push([t.x[i - 1], t.z[i - 1], t.x[i], t.z[i], sr.half])
      }
    }
  }
  /** Metres past the asphalt edge of the nearest painted side road (negative: on it) */
  const sideOut = (x: number, z: number): number => {
    const list = sideCells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)))
    if (!list) return Infinity
    let best = Infinity
    for (const [ax, az, bx, bz, half] of list) {
      const vx = bx - ax
      const vz = bz - az
      const l2 = vx * vx + vz * vz
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0
      best = Math.min(best, Math.hypot(ax + vx * u - x, az + vz * u - z) - half - SIDE_PANEL_PAD_M)
    }
    return best
  }
  const cover = (x: number, z: number): Cover => {
    const f = roadFrame(r.track, r.index, x, z, ROAD_GAP_M + RAMP_M + 1)
    if (f) {
      const p = trackAt(r.track, f.s)
      // Our road far above or below (a bridge, a cutting): not a crossing
      if (Math.abs(p.y - r.groundY(x, z)) < 2.5) {
        const a = Math.abs(f.l)
        const edge = Math.max(r.groundY(x, z), p.y + roadProfileY(ROAD_GAP_M, OUR_HALF))
        if (a <= ROAD_GAP_M) return { on: true, y: (a <= OUR_HALF + 0.9 ? p.y + roadProfileY(f.l, OUR_HALF) : edge) + 0.016, out: 0 }
        return { on: false, y: edge + 0.016, out: a - ROAD_GAP_M }
      }
    }
    const o = sideOut(x, z)
    if (o <= RAMP_M) return { on: o <= 0, y: r.groundY(x, z) + 0.03, out: Math.max(0, o) }
    return { on: false, y: 0, out: Infinity }
  }
  for (const line of r.lines) {
    if (line.tunnel || line.points.length < 2) continue
    if (!line.points.some(([x, z]) => near(x, z))) continue
    yield
    const prof0 = railProfile(line, r.groundY, r.roadY)
    if (prof0.length < 2) continue
    const a0 = prof0[0]
    const a1 = prof0[prof0.length - 1]
    pieces.push({ key: `${Math.round(a0[0])}:${Math.round(a0[1])}:${Math.round(a1[0])}:${Math.round(a1[1])}`, pts: prof0 })
    const half = (line.narrow ? NARROW_GAUGE : GAUGE) / 2
    // Near a road: every 0.5 m, so the panel and the ramps follow it
    const prof: P3[] = [prof0[0]]
    for (let k = 1; k < prof0.length; k++) {
      const [ax, az, ay] = prof0[k - 1]
      const [bx, bz, by] = prof0[k]
      const len = Math.hypot(bx - ax, bz - az)
      const roadNear = !line.bridge && [0, 0.5, 1].some((t) => cover(ax + (bx - ax) * t, az + (bz - az) * t).out < len + RAMP_M)
      const n = roadNear ? Math.max(1, Math.ceil(len / 0.5)) : 1
      for (let q = 1; q <= n; q++) prof.push([ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n, ay + ((by - ay) * q) / n])
    }
    const cov = prof.map(([x, z]) => (line.bridge ? { on: false, y: 0, out: Infinity } : cover(x, z)))
    // Off a road the bed comes down to the road's edge over RAMP_M (and the rails onto it)
    const ramp = (k: number) => Math.min(1, cov[k].out / RAMP_M)
    const yAt = (k: number) => (cov[k].out < RAMP_M ? cov[k].y + (prof[k][2] - cov[k].y) * ramp(k) : prof[k][2])
    let slab = 0
    for (let k = 1; k < prof.length; k++) {
      const [ax, az] = prof[k - 1]
      const [bx, bz] = prof[k]
      const mx = (ax + bx) / 2
      const mz = (az + bz) / 2
      if (!r.owns(mx, mz)) continue
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 1e-6) continue
      const ux = (bx - ax) / len
      const uz = (bz - az) / len
      const wx = -uz
      const wz = ux
      const at = (x: number, y: number, z: number, o: number, dy = 0) => ({ x: x + wx * o, y: y + dy, z: z + wz * o })
      if (cov[k - 1].on || cov[k].on) {
        // Over a road: a panel of slabs with the rails flush in it, at the road's own height
        const py = (x: number, z: number, fallback: number) => {
          const c = cover(x, z)
          return c.on ? c.y : fallback
        }
        const ya = cov[k - 1].on ? cov[k - 1].y : cov[k].y
        const yb = cov[k].on ? cov[k].y : cov[k - 1].y
        const pa = (o: number, dy = 0) => ({ x: ax + wx * o, y: py(ax + wx * o, az + wz * o, ya) + dy, z: az + wz * o })
        const pb = (o: number, dy = 0) => ({ x: bx + wx * o, y: py(bx + wx * o, bz + wz * o, yb) + dy, z: bz + wz * o })
        slab += len
        if (!cov[k - 1].on && !roadFrame(r.track, r.index, bx, bz, ROAD_GAP_M + 1) && !sideCrossings.some((c) => Math.hypot(c.x - bx, c.z - bz) < 30)) sideCrossings.push({ x: bx, z: bz, y: yb, dx: ux, dz: uz })
        // In four strips across, so it follows the road's crown
        const tone = Math.floor(slab / SLAB_M) % 2 ? PANEL : PANEL_ALT
        for (let q = 0; q < 4; q++) {
          const o0 = -PANEL_HALF_M + (q * PANEL_HALF_M) / 2
          const o1 = o0 + PANEL_HALF_M / 2
          X.quad(pa(o0), pa(o1), pb(o1), pb(o0), tone)
        }
        for (const sg of [-1, 1]) {
          const o = sg * half
          // The groove beside each rail on its inner side, then the polished head
          const gi = o - sg * 0.035
          const go = gi - sg * 0.07
          X.quad(pa(Math.min(gi, go), 0.004), pa(Math.max(gi, go), 0.004), pb(Math.max(gi, go), 0.004), pb(Math.min(gi, go), 0.004), FLANGEWAY)
          X.quad(pa(o - 0.035, 0.008), pa(o + 0.035, 0.008), pb(o + 0.035, 0.008), pb(o - 0.035, 0.008), RAIL_TOP)
        }
        continue
      }
      const ay = yAt(k - 1)
      const by = yAt(k)
      if (line.bridge) {
        // A deck: slab with its sides, a pier every 24 m down to the ground
        T.quad(at(ax, ay, az, -2.2), at(ax, ay, az, 2.2), at(bx, by, bz, 2.2), at(bx, by, bz, -2.2), DECK)
        T.quad(at(ax, ay, az, -2.2, -1.1), at(ax, ay, az, -2.2), at(bx, by, bz, -2.2), at(bx, by, bz, -2.2, -1.1), DECK)
        T.quad(at(bx, by, bz, 2.2, -1.1), at(bx, by, bz, 2.2), at(ax, ay, az, 2.2), at(ax, ay, az, 2.2, -1.1), DECK)
        const d0 = Math.floor(lineLength(prof.slice(0, k)) / 24)
        const d1 = Math.floor(lineLength(prof.slice(0, k + 1)) / 24)
        if (d1 > d0) {
          const pierOnRoad = (px: number, pz: number) => r.index.distanceToLine(px, pz, OUR_HALF + 3.2).i >= 0 || sideOut(px, pz) < 2.2
          let px = bx
          let pz = bz
          let py = by
          let ok = !pierOnRoad(px, pz)
          if (!ok) {
            for (const off of [-4, 4, -8, 8]) {
              const cx = bx + ux * off
              const cz = bz + uz * off
              if (r.owns(cx, cz) && !pierOnRoad(cx, cz)) {
                px = cx
                pz = cz
                py = by + (len > 1e-3 ? ((by - ay) / len) * off : 0)
                ok = true
                break
              }
            }
          }
          if (ok) {
            const g = r.groundY(px, pz)
            const h = py - 1.1 - g
            if (h > 1) T.box(px, g + h / 2, pz, ux, uz, 0.6, h / 2, 1.4, DECK)
          }
        }
      } else {
        // Ballast: a flat top with sloping sides down into the ground
        T.quad(at(ax, ay, az, -1.35), at(ax, ay, az, 1.35), at(bx, by, bz, 1.35), at(bx, by, bz, -1.35), BALLAST)
        T.quad(at(ax, ay, az, -2.1, -0.45), at(ax, ay, az, -1.35), at(bx, by, bz, -1.35), at(bx, by, bz, -2.1, -0.45), BALLAST_DARK)
        T.quad(at(bx, by, bz, 2.1, -0.45), at(bx, by, bz, 1.35), at(ax, ay, az, 1.35), at(ax, ay, az, 2.1, -0.45), BALLAST_DARK)
      }
      // The two rails: a polished top and the web's sides (down onto the panel's height on the ramp)
      const ha = line.bridge ? 0.15 : 0.008 + 0.142 * ramp(k - 1)
      const hb = line.bridge ? 0.15 : 0.008 + 0.142 * ramp(k)
      for (const sg of [-1, 1]) {
        const o = sg * half
        T.quad(at(ax, ay, az, o - 0.035, ha), at(ax, ay, az, o + 0.035, ha), at(bx, by, bz, o + 0.035, hb), at(bx, by, bz, o - 0.035, hb), RAIL_TOP)
        T.quad(at(ax, ay, az, o - 0.035, 0.02), at(ax, ay, az, o - 0.035, ha), at(bx, by, bz, o - 0.035, hb), at(bx, by, bz, o - 0.035, 0.02), RAIL)
        T.quad(at(bx, by, bz, o + 0.035, 0.02), at(bx, by, bz, o + 0.035, hb), at(ax, ay, az, o + 0.035, ha), at(ax, ay, az, o + 0.035, 0.02), RAIL)
      }
      // Sleepers near the road on the rich tiers (none on the ramp)
      if (r.sleepers && cov[k].out > 1 && cov[k - 1].out > 1 && r.index.distanceToLine(mx, mz, SLEEPER_REACH_M).i >= 0) {
        for (let u = 0.3; u < len; u += 0.65) {
          const t = u / len
          T.box(ax + (bx - ax) * t, ay + (by - ay) * t + 0.04, az + (bz - az) * t, ux, uz, 0.12, 0.05, 1.3, SLEEPER)
        }
      }
    }
  }
  yield
  // Level crossings on our road: a cross, two lights and a half barrier (always up: a rider on a
  // trainer cannot stop, the trains wait for them instead) on each approach
  let crossings = 0
  const signals: CrossingSignal[] = []
  for (const c of r.crossings) {
    if (!r.owns(c.x, c.z)) continue
    crossings++
    signals.push(addCrossingSignal(T, c, r.track, r.groundY))
  }
  if (T.triangles) {
    const g = r.own(new THREE.BufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(T.c, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    const m = new THREE.Mesh(g, r.toon({ vertexColors: true, side: THREE.DoubleSide }))
    m.userData.kind = 'rails'
    // Rails cross the road at level crossings, their signals stand at its edge: by design
    m.userData.roadOk = true
    r.group.add(m)
    const c = g.boundingSphere!.center
    r.cull.push({ obj: m, cx: c.x, cz: c.z, far: Math.max(g.boundingSphere!.radius + 2500, 6000 * r.drawDistance) })
  }
  if (X.triangles) {
    const g = r.own(new THREE.BufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(X.p, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(X.c, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    // Over the asphalt and its lines (our road's overlay is at -8 units)
    const m = new THREE.Mesh(g, r.own(r.toon({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -10 })))
    m.userData.kind = 'rails'
    m.userData.roadOk = true
    r.group.add(m)
    const c = g.boundingSphere!.center
    r.cull.push({ obj: m, cx: c.x, cz: c.z, far: g.boundingSphere!.radius + 2500 * r.drawDistance })
  }
  return { pieces, triangles: T.triangles + X.triangles, crossings, signals, sideCrossings }
}

/** An occupancy test for rail beds (trees, fields and herds keep off): a 5 m grid of the lines */
export function railOccupancy(lines: readonly RailLine[]): (x: number, z: number) => boolean {
  const cells = new Set<number>()
  const key = (cx: number, cz: number) => (cx + 50000) * 100000 + (cz + 50000)
  for (const l of lines) {
    if (l.tunnel) continue
    for (let k = 1; k < l.points.length; k++) {
      const [ax, az] = l.points[k - 1]
      const [bx, bz] = l.points[k]
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 2.5))
      for (let q = 0; q <= n; q++) cells.add(key(Math.floor((ax + ((bx - ax) * q) / n) / 5), Math.floor((az + ((bz - az) * q) / n) / 5)))
    }
  }
  return (x, z) => {
    const cx = Math.floor(x / 5)
    const cz = Math.floor(z / 5)
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (cells.has(key(cx + a, cz + b))) return true
    return false
  }
}

// ---------- trains ----------

/**
 * A stylized European regional / express passenger coach (~115 triangles), facing +x, 20 m long, on y = 0;
 * pure #ffffff body panels take LIVERIES, with chamfered roof crown, panoramic window band, doors, gangways & twin-axle bogies
 */
function carGeometry(): THREE.BufferGeometry {
  const T = new Tris()
  const W = C('#ffffff')
  const DARK = C('#20242c')
  const UNDER = C('#4b515a')
  const ROOF = C('#6c727b')
  const ROOF_TOP = C('#7d848e')
  const STRIPE = C('#f3f1ea')
  // Underframe skirt, main livery body & inter-coach gangway bellows
  T.box(0, 0.84, 0, 1, 0, 9.5, 0.32, 1.38, UNDER)
  T.box(0, 2.38, 0, 1, 0, 9.8, 1.24, 1.5, W)
  for (const x of [-9.92, 9.92]) T.box(x, 2.28, 0, 1, 0, 0.14, 1.05, 1.05, DARK)
  // Chamfered roof crown (sloped side cantrails + central roof fairing + HVAC pod)
  const roofL0 = 3.62, roofL1 = 3.92, roofL2 = 4.04
  for (const s of [-1, 1]) {
    const z0 = 1.5 * s, z1 = 1.24 * s, z2 = 0.72 * s
    const a = { x: -9.8, y: roofL0, z: z0 }, b = { x: 9.8, y: roofL0, z: z0 }
    const c = { x: 9.8, y: roofL1, z: z1 }, d = { x: -9.8, y: roofL1, z: z1 }
    const e = { x: 9.6, y: roofL2, z: z2 }, f = { x: -9.6, y: roofL2, z: z2 }
    if (s > 0) {
      T.quad(a, b, c, d, ROOF)
      T.quad(d, c, e, f, ROOF_TOP)
    } else {
      T.quad(b, a, d, c, ROOF)
      T.quad(c, d, f, e, ROOF_TOP)
    }
  }
  T.quad({ x: -9.6, y: roofL2, z: -0.72 }, { x: -9.6, y: roofL2, z: 0.72 }, { x: 9.6, y: roofL2, z: 0.72 }, { x: 9.6, y: roofL2, z: -0.72 }, ROOF_TOP)
  T.box(0, 4.11, 0, 1, 0, 2.6, 0.08, 0.85, ROOF)
  // Panoramic dark window band, crisp cream waist stripe & double passenger doors near each bogie
  T.box(0, 2.94, 0, 1, 0, 9.35, 0.43, 1.525, DARK)
  T.box(0, 2.34, 0, 1, 0, 9.72, 0.085, 1.52, STRIPE)
  T.box(0, 1.32, 0, 1, 0, 9.72, 0.07, 1.515, STRIPE)
  for (const x of [-6.2, 6.2]) {
    T.box(x, 2.26, 0, 1, 0, 0.72, 1.04, 1.53, DARK)
    T.box(x, 2.26, 0, 1, 0, 0.04, 1.05, 1.535, STRIPE)
  }
  // Sculpted twin-axle bogies with wheelsets
  for (const bx of [-6.5, 6.5]) {
    T.box(bx, 0.44, 0, 1, 0, 1.55, 0.2, 1.16, DARK)
    for (const ax of [-0.95, 0.95]) {
      T.box(bx + ax, 0.34, 0, 1, 0, 0.36, 0.34, 1.06, UNDER)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(T.c, 3))
  g.computeVertexNormals()
  return g
}

/** Liveries that read against fields, forest, rock and sky (no greens, no pale greys) */
const LIVERIES = ['#d0102a', '#1f56b8', '#f2b705', '#e8641b', '#f4f4f2'].map(C)

const LAMP_OFF = C('#3a1512')
const LAMP_ON = C('#ff2a14')
const HEADLIGHT = C('#fff3c4')
/** Level crossings drawn at once at most (two arms and four lights each) */
const MAX_SIGNALS = 24
const CAR_M = 20.6

interface Train {
  line: number
  /** Metres along the line of the front car */
  s: number
  dir: 1 | -1
  v: number
  cars: number
  livery: number
  active: boolean
  /** Seconds until the next train may come */
  wait: number
  /** Speed now (under `v` while it waits for the rider at a crossing), m/s */
  cur: number
}

export interface Trains {
  setLines(lines: P3[][]): void
  /** The level crossings of the live chunks: their arms and lights close while a train comes */
  setCrossings(signals: CrossingSignal[]): void
  /**
   * `fwd`: the camera's view direction (review near entry: in front of it); `still`: reduced
   * motion (the lights hold); `riderS`: the rider along our road (trains wait for them at its crossings)
   */
  update(dt: number, cam: THREE.Vector3, fwd?: THREE.Vector3, still?: boolean, riderS?: number): void
  setVisible(on: boolean): void
  stats(): string
}

/** Lines shorter than this carry no train */
export const TRAIN_LINE_M = 1200

/** Now and then a train: `count` at most at a time (the detail level's), one instanced draw */
export function buildTrains(scene: THREE.Object3D, toon: Toon, own: <T extends { dispose(): void }>(x: T) => T, count: number, nearEntry = false, forceClosed = false): Trains {
  let near = nearEntry
  // Review (?w3dtrain=near): the first train enters close to the camera; ?w3dtrain=closed: every crossing's lights on
  const enter: [number, number] = near ? [150, 400] : [700, 1600]
  const geo = own(carGeometry())
  const mat = own(tintWhiteOnly(toon({ vertexColors: true }, true)))
  const maxCars = count * 6
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, maxCars))
  mesh.count = 0
  mesh.frustumCulled = false
  mesh.userData.caster = true
  scene.add(mesh)
  // The lights, crossings' and headlights: one unlit instanced draw
  const lampMax = MAX_SIGNALS * 4 + count * 2
  const lamps = new THREE.InstancedMesh(own(new THREE.BoxGeometry(0.08, 0.26, 0.26)), own(new THREE.MeshBasicMaterial({ color: '#ffffff' })), lampMax)
  lamps.count = 0
  lamps.frustumCulled = false
  scene.add(lamps)
  /** Live crossings, each with where it lies on the trains' lines, and whether its lights are on */
  let signals: Array<CrossingSignal & { on: Array<{ line: number; s: number }>; lit: boolean }> = []
  let blinkT = 0
  let riderAt = -Infinity
  const rand = seeded(9173)
  let lines: Array<{ pts: P3[]; acc: number[]; len: number }> = []
  const trains: Train[] = Array.from({ length: count }, (_x, i) => ({ line: -1, s: 0, dir: 1, v: 0, cars: 4, livery: i % LIVERIES.length, active: false, wait: i * 25, cur: 0 }))
  const M = new THREE.Matrix4()
  const Q = new THREE.Quaternion()
  const E = new THREE.Euler()
  const V = new THREE.Vector3()
  const S = new THREE.Vector3(1, 1, 1)
  let visible = true
  const lastCam = new THREE.Vector3()
  const at = (l: { pts: P3[]; acc: number[] }, s: number): { x: number; y: number; z: number; tx: number; tz: number; ty: number } => {
    const acc = l.acc
    let lo = 0
    let hi = acc.length - 1
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1
      if (acc[m] <= s) lo = m
      else hi = m
    }
    const a = l.pts[lo]
    const b = l.pts[hi]
    const span = acc[hi] - acc[lo] || 1
    const t = Math.max(0, Math.min(1, (s - acc[lo]) / span))
    return { x: a[0] + (b[0] - a[0]) * t, y: a[2] + (b[2] - a[2]) * t, z: a[1] + (b[1] - a[1]) * t, tx: (b[0] - a[0]) / span, tz: (b[1] - a[1]) / span, ty: (b[2] - a[2]) / span }
  }
  const spawn = (tr: Train, cam: THREE.Vector3, fwd?: THREE.Vector3) => {
    // A long line near the camera; enter at a point 700-1600 m away along it, coming nearer
    const nearLines = lines.map((l, i) => ({ l, i, d: Math.min(...l.pts.filter((_p, k) => k % 8 === 0).map((p) => Math.hypot(p[0] - cam.x, p[1] - cam.z))) })).filter((x) => x.d < 2500)
    if (!nearLines.length) return
    // Every 50 m of the near lines at the right distance from the camera: one of them, at random
    const spots: Array<{ i: number; s: number }> = []
    for (const { l, i } of nearLines) {
      for (let s = 150; s < l.len - 150; s += 50) {
        const p = at(l, s)
        const d = Math.hypot(p.x - cam.x, p.z - cam.z)
        // Review near entry: in front of the camera
        const ahead = !near || !fwd || ((p.x - cam.x) * fwd.x + (p.z - cam.z) * fwd.z) / Math.max(1, d * Math.hypot(fwd.x, fwd.z)) > 0.6
        // Never on (or just before) a crossing the rider is near: trains wait for the rider there
        const clear = !signals.some((sg) => riderNearCrossing(riderAt, sg.s) && sg.on.some((o) => o.line === i && Math.abs(o.s - s) < 150))
        if (d >= enter[0] && d <= enter[1] && ahead && clear) spots.push({ i, s })
      }
    }
    if (!spots.length) return
    const spot = spots[Math.floor(rand() * spots.length)]
    tr.line = spot.i
    tr.s = spot.s
    tr.dir = rand() < 0.5 ? 1 : -1
    tr.v = 22 + rand() * 10
    tr.cur = tr.v
    tr.cars = 3 + Math.floor(rand() * 4)
    tr.livery = Math.floor(rand() * LIVERIES.length)
    tr.active = true
  }
  /** Where each crossing lies on the current lines (a double track: on both) */
  const locate = () => {
    for (const sg of signals) {
      sg.on = []
      lines.forEach((l, i) => {
        const s = sAlong(l.pts, sg.x, sg.z)
        if (s >= 0) sg.on.push({ line: i, s })
      })
    }
  }
  /** The crossings' lights: on while a train comes on a line through the crossing (blinking in turn) */
  const placeSignals = (dt: number, cam: THREE.Vector3, still: boolean) => {
    blinkT = (blinkT + dt) % 1
    let nl = 0
    for (const sg of signals) {
      sg.lit = visible && (forceClosed || trains.some((tr) => tr.active && sg.on.some((o) => o.line === tr.line && crossingClosed(o.s, tr.s, tr.dir, tr.cars * CAR_M))))
      if (Math.hypot(sg.x - cam.x, sg.z - cam.z) > 2500) continue
      for (const a of sg.approaches) {
        if (nl + 2 > lampMax) break
        // Two lights side by side, in turn (both steady under reduced motion: no flashing)
        Q.setFromEuler(E.set(0, Math.atan2(-a.fz, a.fx), 0))
        for (const side of [-1, 1]) {
          lamps.setMatrixAt(nl, M.compose(V.set(a.lx - a.fz * side * 0.21, a.ly, a.lz + a.fx * side * 0.21), Q, S))
          lamps.setColorAt(nl++, sg.lit && (still || (blinkT < 0.5) === (side < 0)) ? LAMP_ON : LAMP_OFF)
        }
      }
    }
    return nl
  }
  return {
    setCrossings(next) {
      signals = next.slice(0, MAX_SIGNALS).map((sg) => ({ ...sg, on: [], lit: false }))
      locate()
    },
    setLines(next) {
      const old = lines
      lines = next.filter((p) => lineLength(p) >= TRAIN_LINE_M).map((pts) => {
        const acc = [0]
        for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]))
        return { pts, acc, len: acc[acc.length - 1] }
      })
      // A running train keeps its line when the line is still there (same first point), else it leaves
      for (const tr of trains) {
        if (!tr.active) continue
        const was = old[tr.line]
        const i = was ? lines.findIndex((l) => l.pts[0][0] === was.pts[0][0] && l.pts[0][1] === was.pts[0][1] && l.len === was.len) : -1
        if (i >= 0) tr.line = i
        else tr.active = false
      }
      locate()
    },
    setVisible(on) {
      visible = on
      mesh.visible = on
      // Without the living extras no train comes: the lights are out
      if (!on) {
        lamps.count = placeSignals(0, lastCam, true)
        lamps.visible = lamps.count > 0
        if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true
        lamps.instanceMatrix.needsUpdate = true
      }
    },
    stats: () => {
      const on = trains.filter((t) => t.active)
      const where = on.map((t) => { const p = at(lines[t.line], t.s); return `${Math.round(Math.hypot(p.x - lastCam.x, p.z - lastCam.z))} m at ${p.x.toFixed(0)},${p.y.toFixed(1)},${p.z.toFixed(0)}` })
      const lit = signals.filter((sg) => sg.lit).length
      const held = on.filter((t) => t.cur < t.v - 0.5).length
      return `${on.length}/${count} trains on ${lines.length} lines${where.length ? ` (${where.join('; ')})` : ''}${held ? ` · ${held} waiting` : ''} · ${lit}/${signals.length} crossings lit`
    },
    update(dt, cam, fwd, still = false, riderS = -Infinity) {
      lastCam.copy(cam)
      riderAt = riderS
      if (!visible) return
      let n = 0
      for (const tr of trains) {
        if (!tr.active) {
          tr.wait -= dt
          if (tr.wait <= 0 && lines.length) spawn(tr, cam, fwd)
          if (!tr.active) {
            if (tr.wait <= 0) tr.wait = 5
            continue
          }
        }
        const l = lines[tr.line]
        // A crossing on our road ahead while the rider is near it: brake to wait before it, then pull away
        let target = tr.v
        for (const sg of signals) {
          for (const o of sg.on) {
            if (o.line !== tr.line) continue
            target = Math.min(target, holdSpeed((o.s - tr.s) * tr.dir, riderNearCrossing(riderS, sg.s), tr.cur))
          }
        }
        tr.cur = target < tr.cur ? Math.max(target, tr.cur - TRAIN_BRAKE_MAX * dt) : Math.min(target, tr.cur + TRAIN_PULL * dt)
        tr.s += tr.cur * dt * tr.dir
        const tail = tr.s - tr.dir * CAR_M * tr.cars
        const head = at(l, tr.s)
        if (tr.s < 0 || tr.s > l.len || tail < -CAR_M || tail > l.len + CAR_M || Math.hypot(head.x - cam.x, head.z - cam.z) > 3500) {
          tr.active = false
          // Occasional: the next one in 20-60 s
          tr.wait = 20 + rand() * 40
          enter[0] = 700
          enter[1] = 1600
          near = false
          continue
        }
        for (let k = 0; k < tr.cars && n < maxCars; k++) {
          const s = tr.s - tr.dir * (k + 0.5) * CAR_M
          if (s < 0 || s > l.len) continue
          const p = at(l, s)
          const fx = p.tx * tr.dir
          const fz = p.tz * tr.dir
          E.set(0, Math.atan2(-fz, fx), Math.atan(p.ty * tr.dir))
          M.compose(V.set(p.x, p.y + 0.17, p.z), Q.setFromEuler(E), S)
          mesh.setMatrixAt(n, M)
          mesh.setColorAt(n, LIVERIES[tr.livery])
          n++
        }
      }
      mesh.count = n
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      // The crossings, then each train's two headlights on its leading face
      let nl = placeSignals(dt, cam, still)
      for (const tr of trains) {
        if (!tr.active || nl + 2 > lampMax) continue
        const l = lines[tr.line]
        const s = Math.max(0, Math.min(l.len, tr.s))
        const p = at(l, s)
        const fx = p.tx * tr.dir
        const fz = p.tz * tr.dir
        Q.setFromEuler(E.set(0, Math.atan2(-fz, fx), 0))
        for (const side of [-1, 1]) {
          lamps.setMatrixAt(nl, M.compose(V.set(p.x - fx * 0.45 - fz * side * 0.95, p.y + 1.6, p.z - fz * 0.45 + fx * side * 0.95), Q, S))
          lamps.setColorAt(nl++, HEADLIGHT)
        }
      }
      lamps.count = nl
      lamps.visible = nl > 0
      lamps.instanceMatrix.needsUpdate = true
      if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true
    },
  }
}

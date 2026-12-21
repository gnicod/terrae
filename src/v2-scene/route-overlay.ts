// World v2 route overlay (job J7): what the route adds to a world that is the road network.
//
// The world is built from the roads around the rider (cells); the route is only drawn on top of it:
//   - the course edge: the two thin ivory lines along the carriageway edge of the matched ways (v1's colour
//     and width, road-mesh.ts), a separate mesh of the stretch around the rider (never part of a cell, so a
//     route change touches no cell)
//   - the start and finish arches
//   - a hook for the climb signs (J13): `signs`, `poseAt(s)` and `onRebuild`
// `rebuildFrom(s)` is the swap: the line is cut again from that distance on, from the new Track, in a few
// milliseconds and with no world work.
import * as THREE from 'three'
import type { Track } from '../shared/route-track'
import { COURSE_EDGE } from '../shared-scene/road-mesh'
import { COURSE_MAGENTA } from '../shared-scene/gouache'
import type { OverlayTrack } from '../v2/overlay-track'
import { bendReach } from '../shared/road-bend'
import { ROUTE_ROAD_CROWN_Y, drapeY, offRoadRuns, routeRoadGeometry } from '../v2/route-road'
import { breakAtJoin, edgeAt, edgePieces } from '../v2/route-edge'
import { ASPHALT } from '../shared/roads'
import { SURFACE_ID } from '../shared/surface'
import { createRoadMaterial } from './cell-road-mesh'


/** The line lies this far over the road centre height (over the crown, under nothing else) */
const LINE_Y = 0.3 // P15: the strip now follows the profile row by row and rose through a 9 cm line (tibidabo km 2)
/** Carriageway half width where no road is matched */
const GAP_HALF_M = 3
/** The route road's skirt colour (cell-road-mesh.ts SKIRT) */
const ROAD_SKIRT = new THREE.Color('#a69d8a')
const ROAD_C = new THREE.Color(ASPHALT)

/** The line runs from this far behind the rider to this far ahead */
export const BEHIND_M = 150
export const AHEAD_M = 1800
/** The window is cut again once the rider has moved this far from where it was cut */
const RECUT_M = 250
/** A sample this close (metres along) to a route junction leaves the line broken: the shoulder opens there */
const JUNCTION_GAP_M = 5

export interface SignPose {
  x: number
  y: number
  z: number
  /** Radians, atan2(dx, -dz) */
  heading: number
}

export class RouteOverlay {
  readonly group = new THREE.Group()
  /** J13 puts the climb signs here (children are kept across a recut; a swap tells `onRebuild`) */
  readonly signs = new THREE.Group()
  onRebuild: ((overlay: RouteOverlay) => void) | null = null
  /** Increments with each route change (swap) */
  version = 0
  private ot: OverlayTrack
  private readonly guide: THREE.Mesh
  private line: THREE.Mesh
  private readonly mat: THREE.MeshBasicMaterial
  /** The route road over stretches the network has no road for (J10b) */
  private readonly roadMesh: THREE.Mesh
  private readonly roadMat: THREE.MeshLambertMaterial
  private readonly start: THREE.Group
  private readonly finish: THREE.Group
  private cutAt = -1e9
  private cutTo = 0
  private dirty = true
  /** Last cut: samples and ms */
  lastCut = { samples: 0, ms: 0 }
  /** The route road of the last cut: stretches and metres */
  lastRoad = { runs: 0, metres: 0, draped: 0, offSamples: 0, maxLevelLift: 0 }
  /** Set by the world: whether the road network of the cell under a point is held (before it is, a gap is unknown, not a gap) */
  roadsHeld: (x: number, z: number) => boolean = () => true
  /** Set by the world: the planner's surface look id at metres along the route */
  surfaceIdAt: (s: number) => number = () => SURFACE_ID.asphalt
  /** Set by the world: the drawn ground at a point (NaN unknown); the route road and its course line lie on it off the network (J13b) */
  roadY?: (x: number, z: number, expected: number) => number
  groundAt: ((x: number, z: number) => number) | null = null

  private readonly courseArches: boolean

  constructor(ot: OverlayTrack, courseArches = true) {
    this.courseArches = courseArches
    this.ot = ot
    this.mat = new THREE.MeshBasicMaterial({ color: COURSE_EDGE, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    this.line = new THREE.Mesh(new THREE.BufferGeometry(), this.mat)
    this.line.renderOrder = 2
    this.line.frustumCulled = false
    this.guide = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      color: 0xc04967, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }))
    this.guide.name = 'route-guide'
    this.guide.renderOrder = 3
    this.line.name = 'route-edge'
    this.group.name = 'route-overlay'
    this.roadMat = createRoadMaterial()
    this.roadMat.userData.shared = false
    // Where it joins a cell road the two lie at the same height: the route road wins the depth test there
    this.roadMat.polygonOffset = true
    this.roadMat.polygonOffsetFactor = -1
    this.roadMat.polygonOffsetUnits = -1
    this.roadMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.roadMat)
    this.roadMesh.frustumCulled = false
    this.roadMesh.name = 'route-road'
    this.roadMesh.userData.road = true
    this.group.add(this.roadMesh, this.line, this.guide, this.signs)
    this.start = arch(COURSE_MAGENTA, new THREE.Color('#ffffff'))
    this.finish = arch(new THREE.Color('#ffffff'), new THREE.Color('#15151a'))
    this.group.add(this.start, this.finish)
    this.placeArches()
  }

  /** The route this overlay draws */
  get track(): Track {
    return this.ot.track
  }

  /** Draw another route (a swap): the line is cut again at the next update, arches re-placed */
  setOverlayTrack(ot: OverlayTrack): void {
    this.ot = ot
    this.version++
    this.dirty = true
    this.placeArches()
  }

  /** The route changed or got heights from `s` on: cut the line again at the next update */
  rebuildFrom(s: number): void {
    if (s <= this.cutTo + 1) this.dirty = true
  }

  /** The pose of the road at metres along the route (signs, markers) */
  poseAt(s: number): SignPose {
    const t = this.ot.track
    const d = Math.max(0, Math.min(t.total, s))
    let lo = 0
    let hi = t.n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (t.s[mid] <= d) lo = mid
      else hi = mid
    }
    const span = t.s[hi] - t.s[lo]
    const u = span > 0 ? (d - t.s[lo]) / span : 0
    const a = Math.max(0, lo - 1)
    const b = Math.min(t.n - 1, hi + 1)
    return {
      x: t.x[lo] + (t.x[hi] - t.x[lo]) * u,
      y: t.y[lo] + (t.y[hi] - t.y[lo]) * u,
      z: t.z[lo] + (t.z[hi] - t.z[lo]) * u,
      heading: Math.atan2(t.x[b] - t.x[a], -(t.z[b] - t.z[a])),
    }
  }

  /** Cut the line again when the rider moved on or something changed. Returns true when it cut */
  update(riderS: number): boolean {
    if (!this.dirty && Math.abs(riderS - this.cutAt) < RECUT_M) return false
    this.cut(riderS)
    return true
  }

  private placeArches(): void {
    const t = this.ot.track
    if (!this.courseArches || t.n < 2) {
      this.start.visible = false
      this.finish.visible = false
      return
    }
    const p0 = this.poseAt(0)
    const p1 = this.poseAt(t.total)
    this.start.visible = true
    this.finish.visible = true
    this.start.position.set(p0.x, p0.y, p0.z)
    this.start.rotation.y = -p0.heading
    this.finish.position.set(p1.x, p1.y, p1.z)
    this.finish.rotation.y = -p1.heading
  }

  private cut(riderS: number): void {
    const t0 = performance.now()
    const t = this.ot.track
    this.dirty = false
    this.cutAt = riderS
    const m = this.ot.matcher
    const a = Math.max(0, m.indexAt(riderS - BEHIND_M))
    const b = Math.min(t.n - 1, m.indexAt(riderS + AHEAD_M))
    // The extent asked for, not the extent found: a window clipped by the route's end must still redraw when cells land under it
    this.cutTo = Math.max(t.s[b] ?? 0, riderS + AHEAD_M)
    const count = b - a + 1
    this.line.geometry.dispose()
    this.guide.geometry.dispose()
    this.guide.geometry = new THREE.BufferGeometry()
    this.cutRoad(a, b)
    if (count < 2) {
      this.line.geometry = new THREE.BufferGeometry()
      this.lastCut = { samples: 0, ms: performance.now() - t0 }
      return
    }
    // A route junction leaves the line broken around it
    const brk = new Uint8Array(count)
    const opening = (s: number) => {
      const lo = Math.max(a, m.indexAt(s - JUNCTION_GAP_M))
      const hi = Math.min(b, m.indexAt(s + JUNCTION_GAP_M))
      for (let i = lo; i <= hi; i++) brk[i - a] = 1
    }
    for (const j of m.junctions(t.s[a], t.s[b])) opening(j.s)
    for (let i = a; i <= b; i++) {
      if (breakAtJoin(t.x, t.z, this.ot.drawn, i) ||
          Math.min(bendReach(t, t.s[i], i, -1), bendReach(t, t.s[i], i, 1)) < 3.75) opening(t.s[i])
    }
    // One cross-section of four vertices per row: a row per sample, and P15 rows between two samples where the route bends (the
    // samples are 4 m apart: on a hairpin of radius 8 m that is 29 degrees of polygon in a bright line)
    const pos: number[] = []
    const idx: number[] = []
    let rows = 0
    let closeToRider = false
    let prevRow = -1
    let prevBroken = true
    const dirAt = (i: number): [number, number] => {
      const ia = Math.max(0, i - 1)
      const ib = Math.min(t.n - 1, i + 1)
      let tx = t.x[ib] - t.x[ia]
      let tz = t.z[ib] - t.z[ia]
      const len = Math.hypot(tx, tz) || 1
      tx /= len
      tz /= len
      return [tx, tz]
    }
    const halfAt = (i: number): { h: number; off: boolean } => {
      // Off the drawn network the line edges the route road (J13b: it hung at a matched way's width beside the narrow path, in the air)
      const off = !this.ot.drawn[i]
      const h = off && !this.roadsHeld(t.x[i], t.z[i]) ? GAP_HALF_M : this.ot.halfAt(t.s[i])
      return { h, off }
    }
    const pushRow = (x: number, y: number, z: number, tx: number, tz: number, h: number, off: boolean): number => {
      // Right of travel (x east, z south, y up): (-tz, tx)... either side is drawn, so only the pair matters
      const nx = -tz
      const nz = tx
      const o1 = h - 0.26
      const o2 = h - 0.18
      for (const o of [-o2, -o1, o1, o2]) {
        const vx = x + nx * o
        const vz = z + nz * o
        let line = (off ? drapeY(this.groundAt, x, y, z, vx, vz) : y) + LINE_Y
        if (closeToRider && !off && this.roadY) {
          const deck = this.roadY(vx, vz, y + .05)
          if (Number.isFinite(deck)) line = deck + .04
        }
        pos.push(vx, line, vz)
      }
      return rows++
    }
    const link = (p: number, c: number) => {
      // left strip (0,1) and right strip (2,3)
      idx.push(p * 4, p * 4 + 1, c * 4, p * 4 + 1, c * 4 + 1, c * 4)
      idx.push(p * 4 + 2, p * 4 + 3, c * 4 + 2, p * 4 + 3, c * 4 + 3, c * 4 + 2)
    }
    // Shoulders open at junctions. Keep the centre guide continuous through the turn.
    const guide: number[] = []
    const triangles: number[] = []
    const guideRow = (x: number, y: number, z: number, tx: number, tz: number, off: boolean) => {
      const n = guide.length / 3
      const crown = y + ROUTE_ROAD_CROWN_Y
      const deck = closeToRider && !off ? this.roadY?.(x, z, crown) : undefined
      const base = deck !== undefined && Number.isFinite(deck) ? deck
        : off ? drapeY(this.groundAt, x, y, z, x, z) + ROUTE_ROAD_CROWN_Y : crown
      for (const o of [-0.062, 0.062]) guide.push(x - tz * o, base + 0.04, z + tx * o)
      if (n) triangles.push(n - 2, n - 1, n, n - 1, n + 1, n)
    }
    // Round only the painted guide inside a mapped junction. Limit the
    // inset to half a metre and sample the deck at the shifted position.
    const inset = (i: number) => {
      const x = t.x[i], z = t.z[i]
      if (!brk[i - a] || i <= 0 || i >= t.n - 1 ||
          !this.ot.drawn[i - 1] || !this.ot.drawn[i] || !this.ot.drawn[i + 1]) return { x, z }
      const dx = t.x[i - 1] + t.x[i + 1] - 2 * x
      const dz = t.z[i - 1] + t.z[i + 1] - 2 * z
      const w = Math.min(0.18, 0.5 / Math.max(0.001, Math.hypot(dx, dz)))
      return { x: x + w * dx, z: z + w * dz }
    }
    const mid = { x: 0, z: 0, tx: 0, tz: 0 }
    let prevGuide = inset(a)
    let prevDir: [number, number] = [1, 0]
    let prevHalf = { h: GAP_HALF_M, off: false }
    for (let k = 0; k < count; k++) {
      const i = a + k
      const dir = dirAt(i)
      closeToRider = Math.abs(t.s[i] - riderS) < RECUT_M + 125
      const half = halfAt(i)
      const point = k ? inset(i) : prevGuide
      if (k > 0) {
        const paintEdges = !brk[k] && !brk[k - 1]
        const edgeSteps = edgePieces(prevDir[0], prevDir[1], dir[0], dir[1])
        const stride = closeToRider ? Math.ceil(4 / edgeSteps) : 1
        const pieces = edgeSteps * stride
        for (let q = 1; q < pieces; q++) {
          // Where both edges are painted neither endpoint is inset.
          const u = q / pieces
          edgeAt(prevGuide.x, prevGuide.z, prevDir[0], prevDir[1], point.x, point.z, dir[0], dir[1], u, mid)
          const y = t.y[i - 1] + (t.y[i] - t.y[i - 1]) * u
          guideRow(mid.x, y, mid.z, mid.tx, mid.tz, u < 0.5 ? prevHalf.off : half.off)
          if (!paintEdges || q % stride) continue
          const hh = prevHalf.h + (half.h - prevHalf.h) * u
          const row = pushRow(mid.x, y, mid.z, mid.tx, mid.tz, hh, u < 0.5 ? prevHalf.off : half.off)
          link(prevRow, row)
          prevRow = row
        }
      }
      guideRow(point.x, t.y[i], point.z, dir[0], dir[1], half.off)
      prevGuide = point
      const row = pushRow(t.x[i], t.y[i], t.z[i], dir[0], dir[1], half.h, half.off)
      if (k > 0 && !brk[k] && !brk[k - 1] && !prevBroken) link(prevRow, row)
      prevRow = row
      prevBroken = !!brk[k]
      prevDir = dir
      prevHalf = half
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setIndex(idx)
    this.line.geometry = g
    this.guide.geometry.setAttribute('position', new THREE.Float32BufferAttribute(guide, 3))
    this.guide.geometry.setIndex(triangles)
    this.lastCut = { samples: count, ms: performance.now() - t0 }
    this.onRebuild?.(this)
  }

  /** The route road over the off-network stretches of samples [a, b] (a narrow gravel path along the overlay track) */
  private cutRoad(a: number, b: number): void {
    const t = this.ot.track
    this.roadMesh.geometry.dispose()
    const runs = offRoadRuns(t.s, this.ot.drawn, (i) => this.roadsHeld(t.x[i], t.z[i]), a, b)
    if (!runs.length) {
      this.roadMesh.geometry = new THREE.BufferGeometry()
      this.lastRoad = { runs: 0, metres: 0, draped: 0, offSamples: 0, maxLevelLift: 0 }
      return
    }
    const buf = routeRoadGeometry(t, runs, this.ot.drawn, this.surfaceIdAt, {
      road: [ROAD_C.r, ROAD_C.g, ROAD_C.b],
      skirt: [ROAD_SKIRT.r, ROAD_SKIRT.g, ROAD_SKIRT.b],
    }, this.groundAt, this.ot.onRoad, (i) => this.ot.matchedSurfaceId(i))
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(buf.p, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(buf.c, 3))
    g.setAttribute('aRoad', new THREE.Float32BufferAttribute(buf.r, 3))
    g.setAttribute('aSurf', new THREE.Float32BufferAttribute(buf.sf, 1))
    g.setIndex(buf.i)
    g.computeVertexNormals()
    this.roadMesh.geometry = g
    this.lastRoad = { runs: buf.runs, metres: Math.round(buf.metres), draped: buf.draped, offSamples: buf.offSamples, maxLevelLift: buf.maxLevelLift }
  }

  dispose(): void {
    this.line.geometry.dispose()
    this.mat.dispose()
    this.roadMesh.geometry.dispose()
    this.roadMat.dispose()
    this.group.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh && m !== this.line && m !== this.roadMesh) {
        m.geometry.dispose()
        ;(m.material as THREE.Material).dispose()
      }
    })
    this.group.removeFromParent()
  }
}

/** A gate across the road: two posts and a bar, 8 m wide, 4 m high */
function arch(post: THREE.Color, bar: THREE.Color): THREE.Group {
  const g = new THREE.Group()
  const mp = new THREE.MeshBasicMaterial({ color: post })
  const mb = new THREE.MeshBasicMaterial({ color: bar })
  const postGeo = new THREE.BoxGeometry(0.35, 4, 0.35)
  for (const sx of [-4, 4]) {
    const p = new THREE.Mesh(postGeo, mp)
    p.position.set(sx, 2, 0)
    g.add(p)
  }
  const top = new THREE.Mesh(new THREE.BoxGeometry(8.35, 0.7, 0.3), mb)
  top.position.set(0, 3.85, 0)
  g.add(top)
  const cap = new THREE.Mesh(new THREE.BoxGeometry(8.35, 0.12, 0.34), mp)
  cap.position.set(0, 4.25, 0)
  g.add(cap)
  g.name = 'route-arch'
  return g
}

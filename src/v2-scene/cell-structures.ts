// World v2 structures of a cell (job P4), R0 only: what holds the road up or closes it in.
//
//   bridges   every bridge run of the cell's roads (the rider's and the network's within NET_RANGE_M of the route): v1's deck builder
//             (structures-scene addDeck: slab, parapets, pillars or stone arches over water). A run under 8 m gets the deck only.
//   tunnels   a dark tube (walls, crown, floor with centre dashes, lamps) over every tunnel run of the rider's road that is not a dive.
//             The roof is kept under the drawn ground; the portals are cell-extras'. Network roads in tunnel get nothing.
//
// A structure is owned by the cell holding its run's middle. Everything is one merged geometry (one draw call per cell), built once;
// the ledger is asked for the plan's estimate before the cell's dressing is priced (`want`), and the plan keeps to STRUCTURES_CAP.
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import type { HouseZone } from '../shared/zones'
import { addDeck, STONE_ZONES, Tris } from '../shared-scene/structures-scene'
import { runsOf, type RoadLine } from '../v2/cell-placement'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import { roofHeight, tubeSection, TUBE_MIN_M } from '../v2/tube'

type V = [number, number, number]

/** Triangles one cell may spend on structures (the rider's tubes and bridges first) */
export const STRUCTURES_CAP = 14000
/** ... of which the network's bridges (not the rider's) may take this much */
export const NETWORK_CAP = 5000
/** Network bridges further from the route than this are not drawn (the rider never sees them) */
export const NET_RANGE_M = 500
/** A bridge run shorter than this is not drawn at all (a culvert) and under BRIDGE_PIERS_M it gets the deck only */
export const BRIDGE_MIN_M = 4
export const BRIDGE_PIERS_M = 8
/** A run is the rider's when the route passes this close to one of its probe points */
const TUBE_RIDER_M = 6
const BRIDGE_RIDER_M = 8
/** Tube section spacing, metres, and the coarsest the cap may force */
export const TUBE_STEP_M = 4
export const TUBE_VERGE_M = 1.4
const FLOOR_Y = -.05
const TUBE_STEP_MAX_M = 24
const TUBE_SECTION_TRIS = 16
/** Lamps every 22 m, centre dashes every 8 m */
const LAMP_EVERY_M = 22
const DASH_EVERY_M = 8

const WALL = new THREE.Color('#4b4d53')
const CROWN = new THREE.Color('#3c3e44')
const FLOOR = new THREE.Color('#36373b')
const DASH = new THREE.Color('#d8d8cf')
const LAMP = new THREE.Color('#ffe7a3').multiplyScalar(2.6)

export interface StructureItem {
  kind: 'bridge' | 'tube'
  track: Track
  cls: RoadLine['cls']
  half: number
  rider: boolean
  /** The ledger's guess of its triangles */
  est: number
  /** Tube section spacing (bridges: 4, v1's) */
  step: number
  /** Metres from the route (0 for the rider's, Infinity when unknown) */
  d: number
}

export interface StructurePlan {
  items: StructureItem[]
  /** Triangles asked of the ledger */
  want: number
  /** Runs left out for the cap */
  skipped: number
}

export interface CellStructuresInfo {
  bridges: number
  tubes: number
  tubeM: number
  bridgeTris: number
  tubeTris: number
  tris: number
  want: number
  skipped: number
  /** The biggest single structure, triangles */
  maxItemTris: number
  ms: number
}

export const EMPTY_PLAN: StructurePlan = { items: [], want: 0, skipped: 0 }

const bridgeEst = (len: number): number => Math.round(len * (len <= 90 ? 10 : 6) + 60)
const tubeEst = (len: number, step: number): number => Math.round((len / step + 1) * TUBE_SECTION_TRIS + len / DASH_EVERY_M * 2 + len / LAMP_EVERY_M * 2 + 20)

const midOf = (t: Track): { x: number; z: number } => trackAt(t, t.total / 2)

// A hillside can span several cells. All of them need the same openings,
// even though only the cell at the midpoint builds the shell.
export function riderTubes(line: RoadLine, routeDist: (x: number, z: number, maxR: number) => number): Track[] {
  if (line.profile.dive) return []
  return runsOf(line, k => k === 'tunnel').filter(t => t.total >= TUBE_MIN_M &&
    [.25, .5, .75].some(f => {
      const p = trackAt(t, t.total * f)
      return routeDist(p.x, p.z, TUBE_RIDER_M + 4) <= TUBE_RIDER_M
    }))
}

/**
 * The structures this cell owns: the rider's tunnel tubes, then the bridges (the rider's first, then the network's by distance from the
 * route), kept to the cap. A tube that would not fit takes a coarser section spacing. Without `routeDist` there is no rider's road: every
 * bridge counts as the rider's and no tube is made
 */
export function* planStructures(lines: ReadonlyArray<RoadLine>, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, routeDist: ((x: number, z: number, maxR: number) => number) | undefined, cap = STRUCTURES_CAP): Steps<StructurePlan> {
  const owns = (x: number, z: number) => x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ
  const tubes: StructureItem[] = []
  const bridges: StructureItem[] = []
  let mark = performance.now()
  for (const line of lines) {
    const n = Math.min(line.sx.length, line.sz.length, line.profile.y.length)
    let hasBridge = false
    let hasTunnel = false
    for (let i = 0; i < n; i++) {
      const k = line.profile.kind[i]
      if (k === 'bridge') hasBridge = true
      else if (k === 'tunnel') hasTunnel = true
    }
    const half = STRIP_HALF_M[line.cls]
    if (hasBridge) {
      for (const t of runsOf(line, (k) => k === 'bridge')) {
        if (t.total < BRIDGE_MIN_M) continue
        const m = midOf(t)
        if (!owns(m.x, m.z)) continue
        const d = routeDist ? routeDist(m.x, m.z, NET_RANGE_M) : 0
        if (d > NET_RANGE_M) continue
        bridges.push({ kind: 'bridge', track: t, cls: line.cls, half, rider: d <= BRIDGE_RIDER_M, est: bridgeEst(t.total), step: 4, d })
      }
    }
    if (hasTunnel && routeDist) {
      for (const t of riderTubes(line, routeDist)) {
        const m = midOf(t)
        if (owns(m.x, m.z)) tubes.push({ kind: 'tube', track: t, cls: line.cls, half, rider: true, est: tubeEst(t.total, TUBE_STEP_M), step: TUBE_STEP_M, d: 0 })
      }
    }
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
  }
  bridges.sort((a, b) => Number(b.rider) - Number(a.rider) || a.d - b.d)
  const items: StructureItem[] = []
  let want = 0
  let net = 0
  let skipped = 0
  for (const it of [...tubes, ...bridges]) {
    const left = cap - want
    if (it.kind === 'tube' && it.est > left) {
      // A coarser spacing, down to what is left (at least the coarsest the tube may take)
      let step = it.step
      while (step < TUBE_STEP_MAX_M && tubeEst(it.track.total, step) > left) step += 2
      it.step = step
      it.est = tubeEst(it.track.total, step)
    }
    if (it.est > left || (!it.rider && net + it.est > NETWORK_CAP)) {
      skipped++
      continue
    }
    want += it.est
    if (!it.rider) net += it.est
    items.push(it)
  }
  return { items, want, skipped }
}

/** A point at distance s, `o` metres right of the centre line, `dy` over the road */
function at(t: Track, s: number, o: number, dy: number): V {
  const p = trackAt(t, s)
  const [tx, tz] = tangentAt(t, s)
  return [p.x - tz * o, p.y + dy, p.z + tx * o]
}

export function tubeRoofAt(t: Track, s: number, groundY: (x: number, z: number) => number): number {
  const p = trackAt(t, s)
  const g = groundY(p.x, p.z)
  return roofHeight(Number.isFinite(g) ? g - p.y : 8, Math.min(s, t.total - s))
}

/** The tube over a tunnel run: walls and crown at every `step` metres (the crown under the drawn ground), a floor, centre dashes and lamps */
export function addTube(T: Tris, t: Track, half: number, step: number, groundY: (x: number, z: number) => number): void {
  const w = half + TUBE_VERGE_M
  const ss: number[] = []
  for (let s = 0; s < t.total; s += step) ss.push(s)
  ss.push(t.total)
  const sections: V[][] = []
  for (const s of ss) {
    const roof = tubeRoofAt(t, s, groundY)
    sections.push(tubeSection(w, roof).map(([o, dy]) => at(t, s, o, dy === 0 ? FLOOR_Y : dy)))
  }
  for (let k = 1; k < ss.length; k++) {
    const A = sections[k - 1]
    const B = sections[k]
    for (let j = 1; j < A.length; j++) T.quad(A[j - 1], B[j - 1], B[j], A[j], j === 1 || j === A.length - 1 ? WALL : CROWN)
    // Share vertices at the foot of the wall so the foundation is watertight.
    T.quad(A[A.length - 1], B[B.length - 1], B[0], A[0], FLOOR)
  }
  for (let s = DASH_EVERY_M / 2; s + 2.4 < t.total; s += DASH_EVERY_M) T.quad(at(t, s, -0.12, 0.02), at(t, s + 2.4, -0.12, 0.02), at(t, s + 2.4, 0.12, 0.02), at(t, s, 0.12, 0.02), DASH)
  for (let s = LAMP_EVERY_M / 2; s + 2.4 < t.total; s += LAMP_EVERY_M) {
    const roof = sections[Math.min(sections.length - 1, Math.round(s / Math.max(1, t.total) * (sections.length - 1)))][3]
    const y = roof[1] - trackAt(t, s).y - 0.08
    T.quad(at(t, s, -0.4, y), at(t, s + 2.4, -0.4, y), at(t, s + 2.4, 0.4, y), at(t, s, 0.4, y), LAMP)
  }
}

export interface StructuresArgs {
  plan: StructurePlan
  /** The drawn ground under (x, z) */
  groundY: (x: number, z: number) => number
  /** Water under (x, z): a short bridge over it is arched */
  overWater: (x: number, z: number) => boolean
  zoneAt: (x: number, z: number, y: number) => HouseZone
  /** Height-band road clearance test so overpass piers never land on an underlying road */
  pierBlocked?: (x: number, yLow: number, yHigh: number, z: number, r: number) => boolean
}

export interface CellStructures {
  geometry: THREE.BufferGeometry | null
  info: CellStructuresInfo
}

const triCount = (T: Tris): number => T.p.length / 9

export function* buildCellStructures(a: StructuresArgs): Steps<CellStructures> {
  const t0 = performance.now()
  stepLabel.now = 'structures'
  const info: CellStructuresInfo = { bridges: 0, tubes: 0, tubeM: 0, bridgeTris: 0, tubeTris: 0, tris: 0, want: a.plan.want, skipped: a.plan.skipped, maxItemTris: 0, ms: 0 }
  const P: Float32Array[] = []
  const C: Float32Array[] = []
  let mark = performance.now()
  for (const it of a.plan.items) {
    const T = new Tris()
    const t = it.track
    if (it.kind === 'bridge') {
      const m = trackAt(t, t.total / 2)
      const zone = a.zoneAt(m.x, m.z, m.y)
      const big = it.cls === 'motorway' || it.cls === 'primary'
      const stoneZone = STONE_ZONES.has(zone)
      const short = t.total < BRIDGE_PIERS_M
      // A short run keeps to the deck: its "ground" is the deck's own height, so the support plan finds nothing to hold up
      const yMid = trackAt(t, t.total / 2).y
      addDeck(T, { track: t, s0: 0, s1: t.total, half: it.half, stone: stoneZone && !big && t.total < 120, metal: big || !stoneZone || t.total >= 120 }, short ? () => yMid : a.groundY, a.overWater, a.pierBlocked)
      info.bridges++
      info.bridgeTris += triCount(T)
    } else {
      addTube(T, t, it.half, it.step, a.groundY)
      info.tubes++
      info.tubeM += t.total
      info.tubeTris += triCount(T)
    }
    info.maxItemTris = Math.max(info.maxItemTris, triCount(T))
    P.push(Float32Array.from(T.p))
    C.push(Float32Array.from(T.c))
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
  }
  info.tris = Math.round(info.bridgeTris + info.tubeTris)
  info.bridgeTris = Math.round(info.bridgeTris)
  info.tubeTris = Math.round(info.tubeTris)
  let geometry: THREE.BufferGeometry | null = null
  if (P.length) {
    const cat = (list: Float32Array[]) => {
      let n = 0
      for (const x of list) n += x.length
      const out = new Float32Array(n)
      let o = 0
      for (const x of list) {
        out.set(x, o)
        o += x.length
      }
      return out
    }
    geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(cat(P), 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(cat(C), 3))
    geometry.computeVertexNormals()
    geometry.computeBoundingSphere()
  }
  info.ms = +(performance.now() - t0).toFixed(1)
  return { geometry, info }
}

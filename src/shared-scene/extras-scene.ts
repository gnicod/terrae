// OSM extras in a chunk (wave B, extras-source.ts): stone walls and fences where OSM draws them,
// power lines on pylons or poles with sagging cables, wind turbines with slowly turning blades,
// memorials as plain stone slabs, wayside crosses, village fountains, ski lifts with their cables
// and km stones; the landmarks seen from afar (guyed masts, telecom towers, lookouts, observatory
// domes, lighthouses, mine headframes, water towers, obelisks). Only what OSM has; nothing invented. Hedges and tree rows go into the chunk's
// trees (world-chunk.ts). Per chunk: one merged prop mesh (vertex colours), one cable line set,
// one instanced turbine-blade draw.
import * as THREE from 'three'
import { pause, runSync, type Steps } from '../shared/steps'
import { POINT_KINDS, type ExtraKind, type WorldExtra } from './extras-source'
import { spanBlocked } from '../shared/road-clearance'
import { hasSummitModel } from '../shared/skyline'
import { addBoat } from './sea-boats'

/** The kinds buildExtras draws (the chunk hands it just these; a new kind goes here too) */
export const EXTRAS_DRAWN: readonly ExtraKind[] = [
  'wall', 'fence', 'power_line', 'minor_line', 'aerialway', 'wind_turbine', 'memorial', 'wayside_cross', 'wayside_shrine', 'cross',
  'fountain', 'drinking_water', 'water_well', 'lavoir', 'milestone', 'mast', 'tower', 'observatory', 'lighthouse', 'headframe', 'water_tower', 'monument',
  'pier', 'breakwater', 'slipway', 'marina', 'dam', 'weir', 'snow_fence', 'snow_net',
]

export interface ExtrasInput {
  toLngLat?: (x: number, z: number) => [number, number]
  extras: WorldExtra[]
  groundY: (x: number, z: number) => number
  /** This chunk draws the point / the line vertex */
  owns: (x: number, z: number) => boolean
  /** Distance to our road */
  roadDist: (x: number, z: number) => number
  /** Country at a point (crosses by region) */
  countryAt: (x: number, z: number) => string | null
  /** The road-clearance rule (lib/world3d/road-clearance.ts): this point stands in a carriageway's way */
  blockedAt?: (x: number, y: number, z: number) => boolean
  /** True when (x, z) is clear of standing buildings (and still water) by `r` metres */
  offBuilding?: (x: number, z: number, r?: number) => boolean
  /** Optional sink receiving placed point/tower footprints so procedural trees keep off them */
  occupiedOut?: Array<{ x: number; z: number; r: number }>
  /** Built up or next to the sea: a fence there is a painted metal railing, not a farm fence */
  urban?: (x: number, z: number) => boolean
  /** Exact rendered still-water surface height at (x, z), or null on dry land */
  waterLevelAt?: (x: number, z: number) => number | null
  /** Nearby marina features shared across batches in World v2 so piers see marinas from earlier batches */
  marinas?: ReadonlyArray<WorldExtra>
  /** Nearby piers shared across batches in World v2 so multi-pier marinas detect clusters across batches */
  contextPiers?: ReadonlyArray<WorldExtra>
  /** Shared boat positions placed across batches in World v2 for marina density/spacing checks */
  placedBoats?: Array<[number, number]>
  /** Phones: shorter reaches, no turbine blades animation detail */
  lean: boolean
  seed: number
}

export interface ExtrasOut {
  props: THREE.BufferGeometry | null
  cables: THREE.BufferGeometry | null
  /** Turbine hubs: position and yaw (blades turn in the vertex shader) */
  turbines: Array<{ x: number; y: number; z: number; yaw: number; r: number }>
  stats: Record<string, number>
}

/** How far from our road each kind is drawn (metres) */
export const REACH: Record<string, number> = { wall: 600, fence: 300, power_line: 3000, minor_line: 800, power_tower: 3000, power_pole: 800, wind_turbine: 8000, memorial: 400, wayside_cross: 400, wayside_shrine: 400, fountain: 300, drinking_water: 200, water_well: 250, lavoir: 300, aerialway: 3000, milestone: 60, cross: 1500, mast: 6000, tower: 3000, observatory: 5000, lighthouse: 5000, headframe: 2500, water_tower: 2000, monument: 800, pier: 1500, breakwater: 2000, slipway: 300, marina: 1800, dam: 4000, weir: 600, snow_fence: 800, snow_net: 1500 }

class Props {
  readonly P: number[] = []
  readonly C: number[] = []
  private readonly col = new THREE.Color()
  tri(a: number[], b: number[], c: number[], hex: string) {
    this.col.set(hex)
    // Use the GPU buffer precision for both landmark placement and span
    // tests. Converting after the checks can move a face across a road.
    this.P.push(
      Math.fround(a[0]), Math.fround(a[1]), Math.fround(a[2]),
      Math.fround(b[0]), Math.fround(b[1]), Math.fround(b[2]),
      Math.fround(c[0]), Math.fround(c[1]), Math.fround(c[2]),
    )
    for (let k = 0; k < 3; k++) this.C.push(this.col.r, this.col.g, this.col.b)
  }
  quad(a: number[], b: number[], c: number[], d: number[], hex: string) {
    this.tri(a, b, c, hex)
    this.tri(a, c, d, hex)
  }
  /** A box around (x, y0, z), turned by yaw, half sizes hx, hz, from y0 to y1 */
  box(x: number, z: number, y0: number, y1: number, hx: number, hz: number, yaw: number, hex: string, top = hex) {
    const c = Math.cos(yaw)
    const s = Math.sin(yaw)
    const P = (u: number, y: number, v: number) => [x + u * c - v * s, y, z + u * s + v * c]
    this.quad(P(-hx, y0, hz), P(hx, y0, hz), P(hx, y1, hz), P(-hx, y1, hz), hex)
    this.quad(P(hx, y0, -hz), P(-hx, y0, -hz), P(-hx, y1, -hz), P(hx, y1, -hz), hex)
    this.quad(P(hx, y0, hz), P(hx, y0, -hz), P(hx, y1, -hz), P(hx, y1, hz), hex)
    this.quad(P(-hx, y0, -hz), P(-hx, y0, hz), P(-hx, y1, hz), P(-hx, y1, -hz), hex)
    this.quad(P(-hx, y1, hz), P(hx, y1, hz), P(hx, y1, -hz), P(-hx, y1, -hz), top)
  }
  /** An n-sided tapered prism */
  prism(x: number, z: number, y0: number, y1: number, r0: number, r1: number, n: number, hex: string) {
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2
      const a1 = ((k + 1) / n) * Math.PI * 2
      this.quad([x + Math.cos(a1) * r0, y0, z + Math.sin(a1) * r0], [x + Math.cos(a0) * r0, y0, z + Math.sin(a0) * r0], [x + Math.cos(a0) * r1, y1, z + Math.sin(a0) * r1], [x + Math.cos(a1) * r1, y1, z + Math.sin(a1) * r1], hex)
    }
  }
  /** A dome (half sphere) of radius r on (x, y, z): n sides, `rings` bands */
  dome(x: number, z: number, y: number, r: number, n: number, rings: number, hex: string) {
    for (let j = 0; j < rings; j++) {
      const a0 = (j / rings) * Math.PI / 2
      const a1 = ((j + 1) / rings) * Math.PI / 2
      const r0 = Math.cos(a0) * r
      const r1 = Math.cos(a1) * r
      const y0 = y + Math.sin(a0) * r
      const y1 = y + Math.sin(a1) * r
      if (j === rings - 1) {
        for (let k = 0; k < n; k++) {
          const b0 = (k / n) * Math.PI * 2
          const b1 = ((k + 1) / n) * Math.PI * 2
          this.tri([x + Math.cos(b1) * r0, y0, z + Math.sin(b1) * r0], [x + Math.cos(b0) * r0, y0, z + Math.sin(b0) * r0], [x, y + r, z], hex)
        }
      } else this.prism(x, z, y0, y1, r0, r1, n, hex)
    }
  }
  /** Where the next part starts (for undo) */
  mark(): number {
    return this.P.length
  }
  /** Drop everything built since `m` when any of its points is blocked; true when dropped */
  dropIfBlocked(m: number, blocked: (x: number, y: number, z: number) => boolean): boolean {
    for (let i = m; i < this.P.length; i += 3) {
      if (!blocked(this.P[i], this.P[i + 1], this.P[i + 2])) continue
      this.P.length = m
      this.C.length = m
      return true
    }
    return false
  }
  /** Drop the triangles (built since `m`) with a blocked point: a wall or a pier gapped where it crosses a road */
  dropBlockedTris(m: number, blocked: (x: number, y: number, z: number) => boolean): number {
    let w = m
    let dropped = 0
    for (let t = m; t + 8 < this.P.length; t += 9) {
      let bad = false
      for (let q = 0; q < 9 && !bad; q += 3) bad = blocked(this.P[t + q], this.P[t + q + 1], this.P[t + q + 2])
      const p = this.P
      if (bad || spanBlocked(p[t], p[t + 1], p[t + 2], p[t + 3], p[t + 4], p[t + 5], p[t + 6], p[t + 7], p[t + 8], blocked)) {
        dropped++
        continue
      }
      for (let q = 0; q < 9; q++) {
        this.P[w + q] = this.P[t + q]
        this.C[w + q] = this.C[t + q]
      }
      w += 9
    }
    this.P.length = w
    this.C.length = w
    return dropped
  }
  geometry(): THREE.BufferGeometry | null {
    if (!this.P.length) return null
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

/** A lattice pylon (4 splayed legs, 2 braces, cross arms), height h */
function pylon(p: Props, x: number, y: number, z: number, yaw: number, h: number) {
  const steel = '#8f959a'
  const b = h * 0.12
  const t = h * 0.03
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  const P = (u: number, yy: number, v: number) => [x + u * c - v * s, y + yy, z + u * s + v * c]
  for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const e = 0.12
    p.quad(P(su * b - e, -0.5, sv * b), P(su * b + e, -0.5, sv * b), P(su * t + e, h, sv * t), P(su * t - e, h, sv * t), steel)
    p.quad(P(su * b, -0.5, sv * b - e), P(su * b, -0.5, sv * b + e), P(su * t, h, sv * t + e), P(su * t, h, sv * t - e), steel)
  }
  // Cross arms at 0.75 h and 0.9 h, across the line (along u)
  for (const f of [0.74, 0.9]) {
    const w = h * (f > 0.8 ? 0.22 : 0.3)
    p.box(x, z, y + h * f, y + h * f + 0.5, w, 0.25, yaw, steel)
  }
}

/** Cable attachment points (local u offsets and heights) for a pylon of height h, or a pole */
function attach(h: number, pole: boolean): Array<[number, number]> {
  if (pole) return [[-0.6, h - 0.2], [0.6, h - 0.2]]
  // One circuit: the two lower arm ends and one upper
  return [[-h * 0.28, h * 0.74], [h * 0.28, h * 0.74], [h * 0.2, h * 0.9]]
}

/** Extras keep this far from our road's centre line (the asphalt, its shoulder and a little) */
const ROAD_KEEP_M = 4.2

/** Boats per chunk at most (the K10 budget: about 60 triangles each) */
const MAX_BOATS = 240

/** Radius of a thing drawn as an area (the longest side from the backend, `size`), clamped; `def` when unknown */
function areaRadius(e: WorldExtra, def: number, lo: number, hi: number): number {
  const size = Number(e.tags.size)
  return Number.isFinite(size) && size > 0 ? Math.max(lo, Math.min(hi, size / 2)) : def
}

/** How wide a thing at a spot stands (its footprint radius, metres) */
function spotRadius(e: WorldExtra): number {
  switch (e.kind) {
    case 'fountain': return areaRadius(e, 1.6, 1, 3.5) + 0.2
    case 'water_well': return areaRadius(e, 0.8, 0.5, 1.6) + 0.4
    case 'lavoir': return Math.max(3, Math.min(Number(e.tags.size) || 6, 14)) * 0.5 + 0.4
    case 'water_tower': return 3
    case 'wind_turbine': return 2.8
    case 'observatory': return 5.2
    case 'lighthouse': return 3.2
    case 'headframe': return 3.6
    case 'tower': return 3.4
    case 'monument': return 2.4
    case 'memorial': return 1.5
    case 'mast': return 1.2
    case 'drinking_water': return 0.3
    default: return 1
  }
}

/**
 * The nearest spot to (x, z), within 9 m, whose ring of radius r is clear (`blocked` false at its
 * centre and every 45 degrees on the ring); (x, z) itself when it is; null when none is
 */
export function clearSpot(x: number, z: number, r: number, blocked: (x: number, z: number, centreX: number, centreZ: number) => boolean): [number, number] | null {
  const free = (px: number, pz: number) => {
    if (blocked(px, pz, px, pz)) return false
    for (let k = 0; k < 8; k++) if (blocked(px + Math.cos((k * Math.PI) / 4) * r, pz + Math.sin((k * Math.PI) / 4) * r, px, pz)) return false
    return true
  }
  if (free(x, z)) return [x, z]
  for (let d = 0.5; d <= 9 + 1e-9; d += 0.5) {
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI) / 8
      const px = x + Math.cos(a) * d
      const pz = z + Math.sin(a) * d
      if (free(px, pz)) return [px, pz]
    }
  }
  return null
}

/** Point in a closed ring (even-odd) */
function inRing(ring: ReadonlyArray<[number, number]>, x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/** Minimum horizontal distance from (x, z) to any segment of a polygon ring */
function pointToRingDist(ring: ReadonlyArray<[number, number]>, x: number, z: number): number {
  let best = Infinity
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j]
    const [bx, bz] = ring[i]
    const dx = bx - ax
    const dz = bz - az
    const l2 = dx * dx + dz * dz
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)))
  }
  return best
}

function centroid(L: ReadonlyArray<[number, number]>): [number, number] {
  let x = 0
  let z = 0
  for (const [a, b] of L) {
    x += a
    z += b
  }
  return [x / L.length, z / L.length]
}

/** A height tag in metres when it is sane (between lo and hi), else the default */
function tagNum(v: string | undefined, lo: number, hi: number, def: number): number {
  const n = parseFloat(v ?? '')
  return Number.isFinite(n) && n >= lo && n <= hi ? n : def
}

export function buildExtras(input: ExtrasInput): ExtrasOut {
  return runSync(buildExtrasSteps(input))
}

// Keep the random stream and the occupancy list together across frames.
export function* buildExtrasSteps(input: ExtrasInput): Steps<ExtrasOut> {
  const p = new Props()
  const cable: number[] = []
  const turbines: ExtrasOut['turbines'] = []
  const stats: Record<string, number> = {}
  const count = (k: string, n = 1) => (stats[k] = (stats[k] ?? 0) + n)
  const near = (k: string, x: number, z: number) => input.roadDist(x, z) <= (REACH[k] ?? 300) * (input.lean ? 0.6 : 1)
  let rs = input.seed
  const rnd = () => (rs = (rs * 16807) % 2147483647) / 2147483647
  // ---- harbours (K10): piers and pontoons, breakwaters, slipways; boats moored along piers & inside marinas ----
  const seenMarinas = new Set<string>()
  const marinaRings: Array<Array<[number, number]>> = []
  const marinaPoints: Array<[number, number]> = []
  for (const src of [input.extras, input.marinas ?? []]) {
    for (const e of src) {
      if (e.kind !== 'marina' || seenMarinas.has(e.id)) continue
      seenMarinas.add(e.id)
      if (e.line && e.line.length >= 4) marinaRings.push(e.line)
      else if (e.point) marinaPoints.push(e.point)
    }
  }
  const nearMarina = (x: number, z: number, pad = 18) =>
    marinaRings.some((ring) => inRing(ring, x, z) || pointToRingDist(ring, x, z) <= pad) ||
    marinaPoints.some((pt) => Math.hypot(x - pt[0], z - pt[1]) <= 140)
  const placed: Array<[number, number]> = input.placedBoats ?? []
  let boats = placed.length
  const pointToLineDist = (line: ReadonlyArray<[number, number]>, x: number, z: number): number => {
    let best = Infinity
    for (let i = 0; i + 1 < line.length; i++) {
      const [ax, az] = line[i]
      const [bx, bz] = line[i + 1]
      const dx = bx - ax
      const dz = bz - az
      const l2 = dx * dx + dz * dz
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0
      best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)))
    }
    return best
  }
  const seenPiers = new Set<string>()
  const allPiers: Array<{ id: string; line: Array<[number, number]> }> = []
  for (const src of [input.extras, input.contextPiers ?? []]) {
    for (const e of src) {
      if (e.kind !== 'pier' || !e.line || e.line.length < 2 || seenPiers.has(e.id)) continue
      seenPiers.add(e.id)
      allPiers.push({ id: e.id, line: e.line })
    }
  }
  const sampleLinePts = (L: ReadonlyArray<[number, number]>) => {
    const out: Array<[number, number]> = []
    for (let i = 0; i < L.length; i++) {
      out.push(L[i])
      if (i + 1 < L.length) out.push([(L[i][0] + L[i + 1][0]) / 2, (L[i][1] + L[i + 1][1]) / 2])
    }
    return out
  }
  const piersWithin = (a: ReadonlyArray<[number, number]>, b: ReadonlyArray<[number, number]>, maxD: number) => {
    for (const [x, z] of sampleLinePts(a)) if (pointToLineDist(b, x, z) <= maxD) return true
    for (const [x, z] of sampleLinePts(b)) if (pointToLineDist(a, x, z) <= maxD) return true
    return false
  }
  // Multi-pier harbours (2+ pontoons/quays within 65 m) moor boats even when OSM omitted leisure=marina
  const clusteredPierIds = new Set<string>()
  for (let i = 0; i < allPiers.length; i++) {
    for (let j = i + 1; j < allPiers.length; j++) {
      if (piersWithin(allPiers[i].line, allPiers[j].line, 65)) {
        clusteredPierIds.add(allPiers[i].id)
        clusteredPierIds.add(allPiers[j].id)
      }
    }
  }
  const recordBoat = (bx: number, bz: number, water: number, yaw: number, len: number, sail: boolean) => {
    const kind = addBoat(p, cable, { x: bx, z: bz, water, yaw, len, sail, underSail: false, rnd })
    placed.push([bx, bz])
    boats++
    count(kind === 'sailing' ? 'sailing boats' : 'motor boats')
  }
  const canPlaceBoat = (bx: number, bz: number, water: number, minSep = 3.8): boolean => {
    if (boats >= MAX_BOATS) return false
    if (input.roadDist(bx, bz) < 7) return false
    if (input.blockedAt?.(bx, water + 1, bz)) return false
    if (input.waterLevelAt && input.waterLevelAt(bx, bz) === null && input.groundY(bx, bz) > water + 0.35) return false
    for (let i = 0; i < placed.length; i++) {
      if (Math.hypot(placed[i][0] - bx, placed[i][1] - bz) < minSep) return false
    }
    return true
  }
  const waterSurfaceOf = (pts: ReadonlyArray<[number, number]>, fallback: number): number => {
    if (!input.waterLevelAt) return fallback
    const levels: number[] = []
    const sample = (x: number, z: number) => {
      const w = input.waterLevelAt!(x, z)
      if (w !== null && Number.isFinite(w)) levels.push(w)
    }
    for (let i = 0; i < pts.length; i++) {
      const [ax, az] = pts[i]
      sample(ax, az)
      if (i + 1 < pts.length) {
        const [bx, bz] = pts[i + 1]
        const mx = (ax + bx) / 2
        const mz = (az + bz) / 2
        sample(mx, mz)
        const len = Math.hypot(bx - ax, bz - az)
        if (len >= 1) {
          const nx = -(bz - az) / len
          const nz = (bx - ax) / len
          sample(mx + nx * 4, mz + nz * 4)
          sample(mx - nx * 4, mz - nz * 4)
        }
      }
    }
    if (!levels.length) return fallback
    levels.sort((a, b) => a - b)
    return levels[Math.floor(levels.length / 2)]
  }
  const harbour = (e: WorldExtra, L: Array<[number, number]>) => {
    const closed = L.length >= 4 && Math.hypot(L[0][0] - L[L.length - 1][0], L[0][1] - L[L.length - 1][1]) < 0.5
    // Prefer rendered sea/lake surface height so carved seabed never submerges piers or moored boats
    const ys = L.map(([x, z]) => input.groundY(x, z)).filter(Number.isFinite)
    if (!ys.length) return
    const water = waterSurfaceOf(L, Math.min(...ys))
    if (e.kind === 'pier' && closed) {
      // A pier drawn as an area: its deck, triangulated, on posts round the edge; moor boats along water-facing edges inside/near a marina
      const [cx, cz] = centroid(L)
      const nearAny = input.owns(cx, cz) || L.some(([x, z]) => input.owns(x, z))
      if (!nearAny || (!near('pier', cx, cz) && !L.some(([x, z]) => near('pier', x, z)))) return
      const ring = L.slice(0, -1).map(([x, z]) => new THREE.Vector2(x, z))
      if (THREE.ShapeUtils.isClockWise(ring)) ring.reverse()
      if (input.owns(cx, cz) && near('pier', cx, cz)) {
        const deck = water + 1.0
        for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(ring, [])) {
          p.tri([ring[a].x, deck, ring[a].y], [ring[c].x, deck, ring[c].y], [ring[b].x, deck, ring[b].y], '#8a7458')
        }
        for (let i = 0; i < ring.length; i++) {
          const A = ring[i]
          const B = ring[(i + 1) % ring.length]
          p.quad([A.x, deck - 0.35, A.y], [B.x, deck - 0.35, B.y], [B.x, deck, B.y], [A.x, deck, A.y], '#6e5c45')
          if (i % 2 === 0) p.box(A.x, A.y, water - 2, deck, 0.15, 0.15, 0, '#4f4334')
        }
        count('piers')
      }
      const inHarbourCluster = clusteredPierIds.has(e.id)
      if (inHarbourCluster || nearMarina(cx, cz, 18) || L.some(([x, z]) => nearMarina(x, z, 18))) {
        for (let i = 0; i < ring.length && boats < MAX_BOATS; i++) {
          const A = ring[i]
          const B = ring[(i + 1) % ring.length]
          const len = Math.hypot(B.x - A.x, B.y - A.y)
          if (len < 7) continue
          const ux = (B.x - A.x) / len
          const uz = (B.y - A.y) / len
          const mx = (A.x + B.x) / 2
          const mz = (A.y + B.y) / 2
          let nx = -uz
          let nz = ux
          if (inRing(L, mx + nx * 2.5, mz + nz * 2.5)) {
            nx = uz
            nz = -ux
            if (inRing(L, mx + nx * 2.5, mz + nz * 2.5)) continue
          }
          const berths = Math.floor(len / 4.6)
          const yawOut = Math.atan2(nz, nx)
          for (let k = 0; k < berths && boats < MAX_BOATS; k++) {
            if (rnd() < 0.22) continue
            const t = (k + 0.5) / berths
            const L2 = 7 + rnd() * 5
            const off = 0.8 + L2 / 2
            const bxp = A.x + (B.x - A.x) * t + nx * off
            const bzp = A.y + (B.y - A.y) * t + nz * off
            if (!input.owns(bxp, bzp) || !near('pier', bxp, bzp) || (!inHarbourCluster && !nearMarina(bxp, bzp, 18))) continue
            if (input.waterLevelAt && input.waterLevelAt(bxp, bzp) === null) continue
            if (!canPlaceBoat(bxp, bzp, water, 4.2)) continue
            recordBoat(bxp, bzp, water, yawOut, L2, rnd() < 0.62)
          }
        }
      }
      return
    }
    const W = e.kind === 'breakwater' ? 0 : tagNum(e.tags.width, 1, 30, e.kind === 'slipway' ? 4 : 2.6)
    let built = false
    for (let i = 0; i + 1 < L.length; i++) {
      const [ax, az] = L[i]
      const [bx, bz] = L[i + 1]
      const mx = (ax + bx) / 2
      const mz = (az + bz) / 2
      if (!input.owns(mx, mz) || !near(e.kind, mx, mz)) continue
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 0.5) continue
      const yaw = Math.atan2(bz - az, bx - ax)
      const ux = (bx - ax) / len
      const uz = (bz - az) / len
      built = true
      if (e.kind === 'breakwater') {
        // Dressed Mediterranean harbour quay & coastal rubble mound: sloped limestone wall, bright flagstone walkway, warm armour boulders
        const top = water + 2.0
        const Q = (t: number, v: number, y: number) => [ax + (bx - ax) * t - uz * v, y, az + (bz - az) * t + ux * v]
        for (const sd of [-1, 1]) {
          const a = Q(0, sd * 5.6, water - 2)
          const b = Q(1, sd * 5.6, water - 2)
          const c = Q(1, sd * 1.8, top)
          const d = Q(0, sd * 1.8, top)
          if (sd > 0) p.quad(a, b, c, d, '#cbbda6')
          else p.quad(b, a, d, c, '#cbbda6')
        }
        p.quad(Q(0, -1.8, top), Q(1, -1.8, top), Q(1, 1.8, top), Q(0, 1.8, top), '#e2d8c4')
        // Low seawall parapet edge along outer half of the breakwater
        p.quad(Q(0, 1.45, top), Q(1, 1.45, top), Q(1, 1.45, top + 0.6), Q(0, 1.45, top + 0.6), '#d8cbb4')
        p.quad(Q(0, 1.45, top + 0.6), Q(1, 1.45, top + 0.6), Q(1, 1.8, top + 0.6), Q(0, 1.8, top + 0.6), '#efe6d5')
        const n = Math.max(1, Math.round(len / 3))
        for (let k = 0; k < n; k++) {
          const t = (k + rnd()) / n
          const v = (rnd() * 2 - 1) * 4.4
          const h = top - (Math.max(0, Math.abs(v) - 1.8) / 3.8) * 3.8
          const r = 0.75 + rnd() * 0.9
          p.box(ax + (bx - ax) * t - uz * v, az + (bz - az) * t + ux * v, h - r * 0.6, h + r * 0.45, r, r * 0.8, rnd() * 3, rnd() < 0.5 ? '#9e917d' : '#c0b29b')
        }
        // Coastal harbour entrance beacon at seaward end of long breakwaters
        if (len >= 25) {
          const da = Math.hypot(ax, az)
          const db = Math.hypot(bx, bz)
          const [tx, tz] = db >= da ? [bx, bz] : [ax, az]
          const onSeaEnd = input.waterLevelAt ? input.waterLevelAt(tx, tz) !== null : true
          if (input.owns(tx, tz) && onSeaEnd && input.roadDist(tx, tz) > 10) {
            p.prism(tx, tz, water - 1, top + 0.9, 1.9, 1.65, 8, '#cbbda6')
            p.prism(tx, tz, top + 0.9, top + 4.4, 1.25, 0.95, 8, '#f7f4ec')
            p.prism(tx, tz, top + 4.4, top + 5.1, 0.9, 0.9, 8, '#263445')
            p.prism(tx, tz, top + 5.1, top + 5.8, 1.05, 0.15, 8, '#c94e32')
          }
        }
        count('breakwater m', len)
        continue
      }
      if (e.kind === 'slipway') {
        // A concrete ramp down into the water, following the ground
        const y0 = input.groundY(ax, az)
        const y1 = input.groundY(bx, bz)
        const Q = (t: number, v: number, y: number) => [ax + (bx - ax) * t - uz * v, y + 0.05, az + (bz - az) * t + ux * v]
        p.quad(Q(0, -W / 2, y0), Q(1, -W / 2, y1), Q(1, W / 2, y1), Q(0, W / 2, y0), '#b9b4aa')
        count('slipways')
        continue
      }
      // A pier or pontoon: warm cedar/teak deck 1 m over the water on posts every 4 m + mooring bollards
      const deck = water + 1.0
      p.box(mx, mz, deck - 0.35, deck, len / 2 + 0.05, W / 2, yaw, '#7b6043', '#a88760')
      const n = Math.max(1, Math.round(len / 4))
      for (let k = 0; k <= n; k++) {
        const t = k / n
        for (const sd of [-1, 1]) {
          const px = ax + (bx - ax) * t - uz * sd * (W / 2 - 0.15)
          const pz = az + (bz - az) * t + ux * sd * (W / 2 - 0.15)
          p.box(px, pz, water - 2, deck - 0.3, 0.13, 0.13, yaw, '#4f4334')
          if (k % 2 === 0 && W >= 2) p.box(px, pz, deck, deck + 0.32, 0.09, 0.09, yaw, '#ece9e1')
        }
      }
      count('pier m', len)
      // In a marina or multi-pier harbour: boats moored stern-to along both sides, about one in five berths empty
      if (!clusteredPierIds.has(e.id) && !nearMarina(mx, mz, 18)) continue
      const berths = Math.floor(len / 4.2)
      for (let k = 0; k < berths && boats < MAX_BOATS; k++) {
        for (const sd of [-1, 1]) {
          if (rnd() < 0.2) continue
          const t = (k + 0.5) / berths
          const L2 = 7 + rnd() * 5
          const off = W / 2 + 0.6 + L2 / 2
          const bxp = ax + (bx - ax) * t - uz * sd * off
          const bzp = az + (bz - az) * t + ux * sd * off
          if (!canPlaceBoat(bxp, bzp, water, 3.6)) continue
          // Bow away from the pier
          recordBoat(bxp, bzp, water, yaw + (sd > 0 ? Math.PI / 2 : -Math.PI / 2), L2, rnd() < 0.6)
        }
      }
    }
    if (built && e.kind === 'pier') count('piers')
  }
  /**
   * A dam along its crest line: the concrete wall from the crest down to the ground wherever the
   * ground falls away below it (the valley it closes), a parapet on top; a weir: a low sill
   * across the river. Earth dams come with the terrain already: only their crest road shows
   */
  const damWall = (e: WorldExtra, L: Array<[number, number]>) => {
    const pts: Array<[number, number, number]> = []
    for (let i = 0; i + 1 < L.length; i++) {
      const [ax, az] = L[i]
      const [bx, bz] = L[i + 1]
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 6))
      for (let k = 0; k < n; k++) {
        const x = ax + ((bx - ax) * k) / n
        const z = az + ((bz - az) * k) / n
        pts.push([x, z, input.groundY(x, z)])
      }
    }
    const last = L[L.length - 1]
    pts.push([last[0], last[1], input.groundY(last[0], last[1])])
    const ys = pts.map((q) => q[2]).filter(Number.isFinite)
    if (ys.length < 2) return
    const weir = e.kind === 'weir'
    // The crest: the abutments' height (the dam ties into the valley sides at both ends)
    const crest = weir ? Math.min(...ys) + 1.2 : Math.min(Math.max(ys[0], ys[ys.length - 1]), Math.max(...ys))
    let built = 0
    if (weir) {
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, az] = pts[i]
        const [bx, bz] = pts[i + 1]
        const mx = (ax + bx) / 2
        const mz = (az + bz) / 2
        if (!input.owns(mx, mz) || !near(e.kind, mx, mz)) continue
        const len = Math.hypot(bx - ax, bz - az)
        if (len < 0.1) continue
        if (input.blockedAt?.(mx, crest - 0.5, mz)) continue
        p.box(mx, mz, crest - 3, crest, len / 2 + 0.05, 0.6, Math.atan2(bz - az, bx - ax), '#a9a59c')
        built += len
      }
      if (built) count('weir m', built)
      return
    }
    // One continuous wall along the crest: per point its normal (the neighbouring segments'
    // average) and the ground under it (the crest line's and 12 m either side: the coarse
    // terrain smooths the valley the dam closes, so its face would be lost under the slope)
    const N = pts.length
    const nrm = pts.map((_, i) => {
      const a = pts[Math.max(0, i - 1)]
      const b = pts[Math.min(N - 1, i + 1)]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] as [number, number]
    })
    const foot = pts.map(([x, z, gy], i) => {
      let g = Number.isFinite(gy) ? gy : crest
      for (const o of [-12, 12]) {
        const q = input.groundY(x + nrm[i][0] * o, z + nrm[i][1] * o)
        if (Number.isFinite(q)) g = Math.min(g, q)
      }
      return Math.min(g, crest)
    })
    // The downstream side: the lower ground 25 m out from the middle of the crest
    const m = Math.floor(N / 2)
    const gA = input.groundY(pts[m][0] + nrm[m][0] * 25, pts[m][1] + nrm[m][1] * 25)
    const gB = input.groundY(pts[m][0] - nrm[m][0] * 25, pts[m][1] - nrm[m][1] * 25)
    const dn = (Number.isFinite(gA) ? gA : 0) < (Number.isFinite(gB) ? gB : 0) ? 1 : -1
    const P = (i: number, o: number, y: number) => [pts[i][0] + nrm[i][0] * o * dn, y, pts[i][1] + nrm[i][1] * o * dn]
    const HALF = 3
    for (let i = 0; i + 1 < N; i++) {
      const j = i + 1
      const mx = (pts[i][0] + pts[j][0]) / 2
      const mz = (pts[i][1] + pts[j][1]) / 2
      if (!input.owns(mx, mz) || !near(e.kind, mx, mz)) continue
      if (crest - Math.min(foot[i], foot[j]) < 1.5) continue
      // The crest road, the parapets each side, the upstream face plumb, the downstream face battered (0.7 : 1)
      p.quad(P(i, -HALF, crest), P(j, -HALF, crest), P(j, HALF, crest), P(i, HALF, crest), '#9e9a91')
      for (const o of [-HALF, HALF]) p.quad(P(i, o, crest), P(j, o, crest), P(j, o, crest + 1.1), P(i, o, crest + 1.1), '#d6d2c8')
      p.quad(P(i, -HALF, foot[i] - 2), P(j, -HALF, foot[j] - 2), P(j, -HALF, crest), P(i, -HALF, crest), '#bdb9af')
      const bi = HALF + (crest - foot[i]) * 0.7
      const bj = HALF + (crest - foot[j]) * 0.7
      p.quad(P(i, HALF, crest), P(j, HALF, crest), P(j, bj, foot[j] - 2), P(i, bi, foot[i] - 2), '#cbc7bd')
      built += Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1])
    }
    if (built) count('dam m', built)
  }
  /** Snow fences (slatted timber on posts) and avalanche nets (steel posts leaning out, the net between) along their lines */
  const snowGuard = (e: WorldExtra, L: Array<[number, number]>) => {
    const net = e.kind === 'snow_net'
    let built = 0
    for (let i = 0; i + 1 < L.length; i++) {
      const [ax, az] = L[i]
      const [bx, bz] = L[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 0.5) continue
      const yaw = Math.atan2(bz - az, bx - ax)
      const ux = (bx - ax) / len
      const uz = (bz - az) / len
      const n = Math.max(1, Math.ceil(len / (net ? 4 : 3)))
      for (let k = 0; k < n; k++) {
        const x0 = ax + ux * (len * k) / n
        const z0 = az + uz * (len * k) / n
        const x1 = ax + ux * (len * (k + 1)) / n
        const z1 = az + uz * (len * (k + 1)) / n
        const cx = (x0 + x1) / 2
        const cz = (z0 + z1) / 2
        if (!input.owns(cx, cz) || !near(e.kind, cx, cz)) continue
        const y0 = input.groundY(x0, z0)
        const y1 = input.groundY(x1, z1)
        if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue
        const ym = (y0 + y1) / 2
        if (input.blockedAt?.(cx, ym + 0.6, cz) || (input.offBuilding && !input.offBuilding(cx, cz, 0.4))) continue
        const half = len / n / 2
        if (net) {
          // The post leaning downhill (across the line), the net panel from its top to the ground uphill
          const H = 3.5
          const lean = 1.2
          const top0 = [x0 - uz * lean, y0 + H, z0 + ux * lean]
          const top1 = [x1 - uz * lean, y1 + H, z1 + ux * lean]
          p.box(x0 - uz * lean * 0.5, z0 + ux * lean * 0.5, y0 - 0.3, y0 + H, 0.08, 0.08, yaw, '#5d6268')
          p.quad([x0, y0 + 0.2, z0], [x1, y1 + 0.2, z1], top1, top0, '#6f747a')
        } else {
          p.box(x0, z0, y0 - 0.3, y0 + 2.6, 0.08, 0.08, yaw, '#5b4a38')
          for (const h of [0.6, 1.2, 1.8, 2.4]) p.box(cx, cz, (y0 + y1) / 2 + h - 0.12, (y0 + y1) / 2 + h + 0.12, half, 0.025, yaw, '#7d6c57')
        }
        built += half * 2
      }
    }
    if (built) count(net ? 'snow net m' : 'snow fence m', built)
  }
  const waterClear4 = (x: number, z: number): boolean => {
    if (!input.waterLevelAt) return true
    if (input.waterLevelAt(x, z) === null) return false
    for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4]] as const) {
      if (input.waterLevelAt(x + dx, z + dz) === null) return false
    }
    return true
  }
  const marinaFallback = (e: WorldExtra) => {
    if (e.line && e.line.length >= 4) {
      const ring = e.line
      const [cx, cz] = centroid(ring)
      if (!near('marina', cx, cz) && !ring.some(([vx, vz]) => near('marina', vx, vz))) return
      let alreadyInMarina = 0
      for (let i = 0; i < placed.length; i++) {
        if (inRing(ring, placed[i][0], placed[i][1])) alreadyInMarina++
      }
      if (alreadyInMarina >= 6) return
      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      let bestLen = 0
      let axisYaw = 0
      for (let i = 0; i < ring.length; i++) {
        const [x, z] = ring[i]
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minZ = Math.min(minZ, z)
        maxZ = Math.max(maxZ, z)
        if (i > 0) {
          const segLen = Math.hypot(x - ring[i - 1][0], z - ring[i - 1][1])
          if (segLen > bestLen) {
            bestLen = segLen
            axisYaw = Math.atan2(z - ring[i - 1][1], x - ring[i - 1][0])
          }
        }
      }
      if (maxX - minX < 18 || maxZ - minZ < 18) return
      // Resolve basin water level from interior water samples first, falling back to ring/ground heights
      const intLevels: number[] = []
      const ringGrounds = ring.map(([x, z]) => input.groundY(x, z)).filter(Number.isFinite)
      const fallbackY = ringGrounds.length ? Math.min(...ringGrounds) : 0
      if (input.waterLevelAt) {
        const stepX = Math.max(12, (maxX - minX) / 8)
        const stepZ = Math.max(12, (maxZ - minZ) / 8)
        for (let sx = minX + 4; sx <= maxX - 4; sx += stepX) {
          for (let sz = minZ + 4; sz <= maxZ - 4; sz += stepZ) {
            if (!inRing(ring, sx, sz)) continue
            const w = input.waterLevelAt(sx, sz)
            if (w !== null && Number.isFinite(w)) intLevels.push(w)
          }
        }
      }
      intLevels.sort((a, b) => a - b)
      const water = intLevels.length ? intLevels[Math.floor(intLevels.length / 2)] : waterSurfaceOf(ring, fallbackY)
      const ux = Math.cos(axisYaw)
      const uz = Math.sin(axisYaw)
      const nx = -uz
      const nz = ux
      // Project bounding box corners onto (u, v) axes to scan oriented rows cleanly
      let u0 = Infinity
      let u1 = -Infinity
      let v0 = Infinity
      let v1 = -Infinity
      for (const [rx, rz] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ]]) {
        const du = (rx - cx) * ux + (rz - cz) * uz
        const dv = (rx - cx) * nx + (rz - cz) * nz
        u0 = Math.min(u0, du)
        u1 = Math.max(u1, du)
        v0 = Math.min(v0, dv)
        v1 = Math.max(v1, dv)
      }
      let added = 0
      for (let dv = v0 + 9; dv <= v1 - 9 && added < 48 && boats < MAX_BOATS; dv += 22) {
        const rowSide = Math.round((dv - v0) / 22) % 2 === 0 ? 1 : -1
        for (let du = u0 + 9; du <= u1 - 9 && added < 48 && boats < MAX_BOATS; du += 5.8) {
          if (rnd() < 0.2) continue
          const bx = cx + du * ux + dv * nx
          const bz = cz + du * uz + dv * nz
          if (!input.owns(bx, bz) || !inRing(ring, bx, bz) || pointToRingDist(ring, bx, bz) < 7.5) continue
          if (input.roadDist(bx, bz) < 12) continue
          if (input.waterLevelAt) {
            if (!waterClear4(bx, bz)) continue
          } else if (input.groundY(bx, bz) > water + 0.4) continue
          const wAt = input.waterLevelAt?.(bx, bz) ?? water
          if (!canPlaceBoat(bx, bz, wAt, 5.2)) continue
          const L2 = 7 + rnd() * 5
          recordBoat(bx, bz, wAt, axisYaw + (rowSide > 0 ? Math.PI / 2 : -Math.PI / 2), L2, rnd() < 0.62)
          added++
        }
      }
      return
    }
    if (e.point && input.waterLevelAt) {
      const [x, z] = e.point
      if (!near('marina', x, z)) return
      let nearby = 0
      for (let i = 0; i < placed.length; i++) {
        if (Math.hypot(placed[i][0] - x, placed[i][1] - z) <= 120) nearby++
      }
      if (nearby >= 6) return
      let added = 0
      const baseYaw = rnd() * Math.PI
      for (let dx = -100; dx <= 100 && added < 14 && boats < MAX_BOATS; dx += 16) {
        for (let dz = -100; dz <= 100 && added < 14 && boats < MAX_BOATS; dz += 16) {
          if (dx * dx + dz * dz > 110 * 110 || rnd() < 0.28) continue
          const bx = x + dx + (rnd() - 0.5) * 4
          const bz = z + dz + (rnd() - 0.5) * 4
          if (!input.owns(bx, bz) || input.roadDist(bx, bz) < 14) continue
          if (!waterClear4(bx, bz)) continue
          const wAt = input.waterLevelAt(bx, bz)
          if (wAt === null || !canPlaceBoat(bx, bz, wAt, 9)) continue
          const L2 = 7.5 + rnd() * 4.5
          recordBoat(bx, bz, wAt, baseYaw + (rnd() - 0.5) * 0.25, L2, rnd() < 0.6)
          added++
        }
      }
    }
  }
  const pendingMarinas: WorldExtra[] = []
  let work = 0
  for (const e of input.extras) {
    if (pause(++work, 32)) yield
    if (e.kind === 'marina') {
      pendingMarinas.push(e)
      continue
    }
    // ---- lines ----
    if (e.line) {
      const L = e.line
      if (e.kind === 'wall' || e.kind === 'fence') {
        const wall = e.kind === 'wall'
        const dry = wall && /dry_stone|stone/.test(e.tags.wall ?? 'dry_stone')
        for (let i = 0; i + 1 < L.length; i++) {
          const [ax, az] = L[i]
          const [bx, bz] = L[i + 1]
          const mx = (ax + bx) / 2
          const mz = (az + bz) / 2
          if (!input.owns(mx, mz) || !near(e.kind, mx, mz)) continue
          const len = Math.hypot(bx - ax, bz - az)
          if (len < 0.5) continue
          const yaw = Math.atan2(bz - az, bx - ax)
          // Short pieces following the ground
          const nPieces = Math.max(1, Math.ceil(len / 4))
          const half0 = len / nPieces / 2
          for (let k = 0; k < nPieces; k++) {
            if (pause(++work, 32)) yield
            const t0 = k / nPieces
            const t1 = (k + 1) / nPieces
            const x0 = ax + (bx - ax) * t0
            const z0 = az + (bz - az) * t0
            const x1 = ax + (bx - ax) * t1
            const z1 = az + (bz - az) * t1
            const cx = (x0 + x1) / 2
            const cz = (z0 + z1) / 2
            // Where OSM draws a wall or fence across our road or a side road, or inside a house: keep both ends & midpoint well clear
            if (input.roadDist(cx, cz) < Math.max(5.5, ROAD_KEEP_M + half0)) continue
            if (input.roadDist(x0, z0) < ROAD_KEEP_M + 1.0 || input.roadDist(x1, z1) < ROAD_KEEP_M + 1.0) continue
            const y = input.groundY(cx, cz)
            if (
              input.blockedAt?.(cx, y + 0.5, cz) ||
              input.blockedAt?.(x0, y + 0.5, z0) ||
              input.blockedAt?.(x1, y + 0.5, z1) ||
              (input.offBuilding && !input.offBuilding(cx, cz, 0.45))
            ) continue
            const half = (len / nPieces) / 2 + 0.02
            if (wall) p.box(cx, cz, y - 0.3, y + (dry ? 1.0 : 1.3), half, dry ? 0.32 : 0.2, yaw, dry ? '#c7baa2' : '#d8ceba', dry ? '#e2d7c2' : '#eae2d2')
            else if (input.urban?.(cx, cz)) {
              // A railing: slim pale metal posts, a handrail and a mid rail (a seafront balustrade, a town fence)
              p.box(x0, z0, y - 0.1, y + 1.0, 0.03, 0.03, yaw, '#dfe3e6')
              p.box(cx, cz, y + 0.94, y + 1.02, half, 0.035, yaw, '#e9ecee')
              p.box(cx, cz, y + 0.48, y + 0.52, half, 0.015, yaw, '#dfe3e6')
              count('railing m', half * 2)
            } else {
              p.box(x0, z0, y - 0.2, y + 1.1, 0.05, 0.05, yaw, '#6b5a45')
              p.box(cx, cz, y + 0.75, y + 0.85, half, 0.02, yaw, '#7a6a55')
              p.box(cx, cz, y + 0.35, y + 0.45, half, 0.02, yaw, '#7a6a55')
            }
          }
          count(e.kind, len)
        }
      } else if (e.kind === 'power_line' || e.kind === 'minor_line' || (e.kind === 'aerialway' && /^(chair_lift|gondola|cable_car|mixed_lift|drag_lift|t-bar|j-bar|platter|rope_tow)$/.test(e.tags.aerialway ?? ''))) {
        const pole = e.kind === 'minor_line'
        const lift = e.kind === 'aerialway'
        const h = lift ? 9 : pole ? 9 : 34
        // Towers at the line's vertices (OSM draws power lines tower to tower); aerialways get a
        // pylon every ~120 m between their stations
        const pts: Array<[number, number]> = []
        if (lift) {
          for (let i = 0; i + 1 < L.length; i++) {
            const [ax, az] = L[i]
            const [bx, bz] = L[i + 1]
            const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 120))
            for (let k = 0; k < n; k++) pts.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n])
          }
          pts.push(L[L.length - 1])
        } else pts.push(...L)
        const tops: Array<Array<[number, number, number]>> = []
        for (let i = 0; i < pts.length; i++) {
          if (pause(++work, 32)) yield
          const [x, z] = pts[i]
          const a = pts[Math.max(0, i - 1)]
          const b = pts[Math.min(pts.length - 1, i + 1)]
          const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2
          const y = input.groundY(x, z)
          // A tower or pole is never put up on a road or inside a building (cables still span over)
          const end = lift && (i === 0 || i === pts.length - 1)
          const footR = lift ? (end ? 6.5 : 1.0) : pole ? 0.5 : h * 0.12 + 0.6
          const roadClear = !input.blockedAt || (!input.blockedAt(x, y + 1, z) && ![0, 1, 2, 3].some((q) => input.blockedAt!(x + Math.cos((q * Math.PI) / 2) * footR, y + 1, z + Math.sin((q * Math.PI) / 2) * footR)))
          const bldClear = !input.offBuilding || input.offBuilding(x, z, footR * 0.85)
          const mine = input.owns(x, z) && near(e.kind, x, z) && input.roadDist(x, z) >= ROAD_KEEP_M + (lift || pole ? 1 : 4) && roadClear && bldClear
          if (mine) {
            if (lift) {
              if (end) p.box(x, z, y - 0.5, y + 6, 4, 6, yaw - Math.PI / 2, '#b9b4aa', '#6f747a')
              else {
                p.prism(x, z, y - 0.5, y + h, 0.45, 0.35, 6, '#7d8389')
                p.box(x, z, y + h, y + h + 0.4, 2.4, 0.25, yaw, '#7d8389')
              }
              count('lift towers')
            } else if (pole) {
              p.prism(x, z, y - 0.5, y + h, 0.16, 0.12, 5, '#6b5a45')
              p.box(x, z, y + h - 0.35, y + h - 0.2, 0.75, 0.06, yaw, '#6b5a45')
              count('poles')
            } else {
              pylon(p, x, y, z, yaw, h)
              count('pylons')
            }
            input.occupiedOut?.push({ x, z, r: Math.max(1.5, footR) })
          }
          const c = Math.cos(yaw)
          const s = Math.sin(yaw)
          tops.push((lift ? [[-2.2, h + 0.2], [2.2, h + 0.2]] as Array<[number, number]> : attach(h, pole)).map(([u, hh]) => [x + u * c, y + hh, z + u * s] as [number, number, number]))
        }
        // Cables between consecutive towers, sagging ~3 % of the span, drawn by the chunk owning the span's middle
        for (let i = 0; i + 1 < tops.length; i++) {
          const [mx, mz] = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2]
          if (!input.owns(mx, mz) || !near(e.kind, mx, mz)) continue
          const span = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
          const sag = Math.min(12, span * (lift ? 0.02 : 0.03))
          const N = Math.max(4, Math.min(16, Math.round(span / 25)))
          for (let w = 0; w < tops[i].length && w < tops[i + 1].length; w++) {
            const A = tops[i][w]
            const B = tops[i + 1][w]
            let prev = A
            for (let k = 1; k <= N; k++) {
              const t = k / N
              const q: [number, number, number] = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t - sag * 4 * t * (1 - t), A[2] + (B[2] - A[2]) * t]
              cable.push(...prev, ...q)
              prev = q
            }
          }
          count('cable spans')
        }
      } else if (e.kind === 'pier' || e.kind === 'breakwater' || e.kind === 'slipway') {
        harbour(e, L)
      } else if (e.kind === 'dam' || e.kind === 'weir') {
        damWall(e, L)
      } else if (e.kind === 'snow_fence' || e.kind === 'snow_net') {
        snowGuard(e, L)
      }
      continue
    }
    // ---- points ----
    if (!e.point) continue
    let [x, z] = e.point
    if (!input.owns(x, z) || !near(e.kind, x, z)) continue
    if (input.toLngLat && (e.kind === 'mast' || e.kind === 'tower' || e.kind === 'observatory')
        && hasSummitModel(...input.toLngLat(x, z))) continue
    // An OSM point on our road (a cross on the junction's node, a mapping slip) is not built there;
    // km stones stand at the edge by design
    if (input.roadDist(x, z) < (e.kind === 'milestone' ? 3.4 : ROAD_KEEP_M + 1)) continue
    // A thing OSM puts at a street's edge (a fountain, a well, a cross) stands in OUR drawn corridor,
    // which is wider than the real street: moved aside by a few metres rather than lost
    const sr = spotRadius(e)
    if ((input.blockedAt || input.offBuilding) && POINT_KINDS.has(e.kind)) {
      // The thing is built at its centre's ground level, whatever the ground does around it
      const spot = clearSpot(x, z, sr, (px, pz, cx, cz) => {
        if (input.offBuilding && !input.offBuilding(px, pz, 0.3)) return true
        if (!input.blockedAt) return false
        const g = input.groundY(cx, cz)
        return input.blockedAt(px, g - 0.3, pz) || input.blockedAt(px, g + 0.6, pz) || input.blockedAt(px, g + 2.4, pz)
      })
      if (spot && (spot[0] !== x || spot[1] !== z)) {
        count('moved off a road')
        count(`moved off a road: ${Math.round(Math.hypot(spot[0] - x, spot[1] - z))} m`)
        ;[x, z] = spot
      }
    }
    if (input.offBuilding && e.kind !== 'milestone' && !input.offBuilding(x, z, Math.min(2.4, sr * 0.7))) {
      count('kept off a building')
      continue
    }
    const y = input.groundY(x, z)
    const yaw = rnd() * Math.PI * 2
    const m0 = p.mark()
    switch (e.kind) {
      case 'wind_turbine': {
        const H = Number(e.tags.height) > 30 && Number(e.tags.height) < 250 ? Number(e.tags.height) * 0.7 : 90
        p.prism(x, z, y - 1, y + 3.5, 2.55, 2.25, 10, '#dfe3e6')
        p.prism(x, z, y + 3.5, y + H, 2.25, 1.18, 10, '#eef0f2')
        // Sculpted aerodynamic nacelle + tapered rear cooling fairing + nose hub collar
        const c = Math.cos(yaw), sn = Math.sin(yaw)
        p.box(x - c * 0.4, z - sn * 0.4, y + H - 1.3, y + H + 2.25, 4.4, 1.65, yaw, '#e8eaec', '#f3f4f6')
        p.box(x - c * 4.9, z - sn * 4.9, y + H - 0.9, y + H + 1.85, 0.9, 1.25, yaw, '#dcdfe2')
        p.box(x + c * 4.3, z + sn * 4.3, y + H - 0.85, y + H + 1.7, 0.8, 1.22, yaw, '#eef0f2')
        turbines.push({ x: x + c * 5.3, y: y + H + 0.4, z: z + sn * 5.3, yaw, r: H * 0.55 })
        count('turbines')
        break
      }
      case 'memorial': {
        // A plain stone stele on a two-step plinth: no text, no figure (roadmap taste rules)
        p.box(x, z, y - 0.3, y + 0.25, 1.4, 1.0, yaw, '#b5aea2')
        p.box(x, z, y + 0.25, y + 0.5, 1.0, 0.7, yaw, '#aaa396')
        p.box(x, z, y + 0.5, y + 2.6, 0.45, 0.22, yaw, '#c3bcb0', '#b5aea2')
        count('memorials')
        break
      }
      case 'wayside_cross':
      case 'cross': {
        const alpine = ['AT', 'CH', 'DE', 'LI', 'SI'].includes(input.countryAt(x, z) ?? '')
        const wood = alpine || e.tags.material === 'wood'
        const col = wood ? '#6b4f34' : '#a9a294'
        const H = e.kind === 'cross' ? 4.5 : 3
        if (!wood) p.box(x, z, y - 0.3, y + 0.5, 0.5, 0.5, yaw, '#9f988b')
        p.box(x, z, y, y + H, 0.09, 0.09, yaw, col)
        p.box(x, z, y + H * 0.66, y + H * 0.74, 0.55, 0.08, yaw, col)
        // The Alpine crucifix's little roof
        if (alpine) p.box(x, z, y + H, y + H + 0.12, 0.35, 0.3, yaw, '#4a3a2a')
        count('crosses')
        break
      }
      case 'wayside_shrine': {
        // Stepped stone plinth, limewashed shrine pillar with recessed dark niche, and overhanging pitched tile gable
        const c = Math.cos(yaw), sn = Math.sin(yaw)
        const P2 = (u: number, yy: number, v: number) => [x + u * c - v * sn, y + yy, z + u * sn + v * c]
        p.box(x, z, y - 0.3, y + 0.28, 0.74, 0.62, yaw, '#b2aba0')
        p.box(x, z, y + 0.28, y + 1.85, 0.58, 0.48, yaw, '#ebe5d7')
        p.box(x + c * 0.52, z + sn * 0.52, y + 0.92, y + 1.62, 0.08, 0.26, yaw, '#2f3540')
        const eave = 1.82, peak = 2.34, rx = 0.76, rz = 0.68
        p.quad(P2(-rx, eave, rz), P2(rx, eave, rz), P2(rx, peak, 0), P2(-rx, peak, 0), '#9c4332')
        p.quad(P2(rx, eave, -rz), P2(-rx, eave, -rz), P2(-rx, peak, 0), P2(rx, peak, 0), '#8e3b2e')
        p.tri(P2(0.58, 1.85, -0.48), P2(0.58, 1.85, 0.48), P2(0.58, peak - 0.04, 0), '#e6dfd0')
        p.tri(P2(-0.58, 1.85, 0.48), P2(-0.58, 1.85, -0.48), P2(-0.58, peak - 0.04, 0), '#e6dfd0')
        count('shrines')
        break
      }
      case 'fountain':
      case 'drinking_water': {
        if (e.kind === 'fountain') {
          // A sculpted village fountain: stone basin with coping lip, blue-slate water pool, tiered pedestal, upper spill bowl & finial
          const r = areaRadius(e, 1.6, 1, 3.5)
          p.prism(x, z, y - 0.3, y + 0.54, r * 0.96, r * 0.96, 10, '#a69f91')
          p.prism(x, z, y + 0.54, y + 0.66, r, r, 10, '#bab3a5')
          p.prism(x, z, y + 0.62, y + 0.64, r - 0.18, r - 0.18, 10, '#5885a8')
          p.prism(x, z, y - 0.2, y + 1.28, 0.32, 0.22, 8, '#b2aba0')
          const bowlR = Math.min(r * 0.44, 0.85)
          p.prism(x, z, y + 1.24, y + 1.42, 0.2, bowlR, 8, '#bdb6a8')
          p.prism(x, z, y + 1.41, y + 1.43, bowlR * 0.85, bowlR * 0.85, 8, '#6694b6')
          p.prism(x, z, y + 1.4, y + 1.92, 0.16, 0.06, 6, '#b5aea0')
        } else {
          p.prism(x, z, y - 0.2, y + 1.05, 0.18, 0.15, 6, '#6f777f')
          p.dome(x, z, y + 1.05, 0.16, 6, 2, '#828a92')
        }
        count('fountains')
        break
      }
      case 'water_well': {
        // A stone wellhead with coping lip, dark water, timber frame, windlass beam & pitched tile gable
        const r = areaRadius(e, 0.8, 0.5, 1.6)
        const c = Math.cos(yaw), sn = Math.sin(yaw)
        const P2 = (u: number, yy: number, v: number) => [x + u * c - v * sn, y + yy, z + u * sn + v * c]
        p.prism(x, z, y - 0.3, y + 0.78, r * 0.96, r * 0.96, 10, '#a69f91')
        p.prism(x, z, y + 0.78, y + 0.88, r, r, 10, '#b9b2a4')
        p.prism(x, z, y + 0.84, y + 0.86, r - 0.18, r - 0.18, 10, '#2b3a44')
        p.box(x - c * r * 0.92, z - sn * r * 0.92, y, y + 2.15, 0.07, 0.07, yaw, '#6b4f34')
        p.box(x + c * r * 0.92, z + sn * r * 0.92, y, y + 2.15, 0.07, 0.07, yaw, '#6b4f34')
        p.box(x, z, y + 1.38, y + 1.5, r * 0.9, 0.07, yaw, '#58402a')
        const rx = r + 0.32, rz = r + 0.46
        p.quad(P2(-rx, 2.08, rz), P2(rx, 2.08, rz), P2(rx, 2.52, 0), P2(-rx, 2.52, 0), '#9c5c3c')
        p.quad(P2(rx, 2.08, -rz), P2(-rx, 2.08, -rz), P2(-rx, 2.52, 0), P2(rx, 2.52, 0), '#8a5034')
        count('wells')
        break
      }
      case 'lavoir': {
        // Traditional French village wash-house: low stone trough with clear water under a pitched terracotta roof on timber/stone posts
        const sz = Math.max(3, Math.min(Number(e.tags.size) || 6, 14))
        const hx = sz * 0.5
        const hz = Math.max(1.2, sz * 0.25)
        const c = Math.cos(yaw), s2 = Math.sin(yaw)
        const P2 = (u: number, yy: number, v: number) => [x + u * c - v * s2, y + yy, z + u * s2 + v * c]
        p.box(x, z, y - 0.3, y + 0.72, hx, hz, yaw, '#a9a294', '#bcb5a7')
        p.box(x, z, y + 0.71, y + 0.73, hx - 0.26, hz - 0.26, yaw, '#5885a8')
        for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          p.box(x + (u * (hx - 0.16)) * c - (v * (hz - 0.16)) * s2, z + (u * (hx - 0.16)) * s2 + (v * (hz - 0.16)) * c, y, y + 2.48, 0.11, 0.11, yaw, '#765b42')
        }
        p.box(x, z, y + 2.38, y + 2.5, hx - 0.05, hz - 0.05, yaw, '#6b513a')
        const rx = hx + 0.38, rz = hz + 0.38, eave = 2.46, ridge = 3.18
        p.quad(P2(-rx, eave, rz), P2(rx, eave, rz), P2(rx, ridge, 0), P2(-rx, ridge, 0), '#b8623c')
        p.quad(P2(rx, eave, -rz), P2(-rx, eave, -rz), P2(-rx, ridge, 0), P2(rx, ridge, 0), '#a65634')
        p.tri(P2(hx - 0.08, eave, -hz + 0.08), P2(hx - 0.08, eave, hz - 0.08), P2(hx - 0.08, ridge - 0.05, 0), '#765b42')
        p.tri(P2(-hx + 0.08, eave, hz - 0.08), P2(-hx + 0.08, eave, -hz + 0.08), P2(-hx + 0.08, ridge - 0.05, 0), '#765b42')
        count('lavoirs')
        break
      }
      case 'mast': {
        // A guyed mast, its guy wires to three anchors; red and white bands (aviation marking)
        // from 45 m, plain steel below. On a roof: left to the building (its height is not ours)
        if (e.tags.location === 'roof' || e.tags.location === 'rooftop') break
        // A small antenna (a tagged height under 8 m) is not a landmark
        const tagged = parseFloat(e.tags.height ?? '')
        if (Number.isFinite(tagged) && tagged < 8) break
        if (e.tags['tower:type'] === 'lighting') {
          // A floodlight mast (a stadium, a car park): a steel pole and its lamp head, no guys
          const H = tagNum(e.tags.height, 8, 60, 18)
          p.prism(x, z, y - 0.5, y + H, 0.25, 0.15, 6, '#9aa0a6')
          p.box(x, z, y + H - 0.6, y + H + 0.6, 1.2, 0.4, yaw, '#7d8389')
          count('floodlight masts')
          break
        }
        const H = tagNum(e.tags.height, 8, 400, 25)
        const marked = H >= 45
        const bands = marked ? 7 : 1
        for (let b = 0; b < bands; b++) p.prism(x, z, y - 0.5 + (b * (H + 0.5)) / bands, y - 0.5 + ((b + 1) * (H + 0.5)) / bands, 0.7, 0.7, 4, !marked ? '#9aa0a6' : b % 2 ? '#f1efe9' : '#c8352b')
        for (let k = 0; k < (H >= 20 ? 3 : 0); k++) {
          const a = yaw + (k / 3) * Math.PI * 2
          const ax = x + Math.cos(a) * H * 0.45
          const az = z + Math.sin(a) * H * 0.45
          const ay = input.groundY(ax, az)
          for (const f of [0.45, 0.8]) cable.push(x, y + H * f, z, ax, Number.isFinite(ay) ? ay : y, az)
        }
        count('masts')
        break
      }
      case 'tower': {
        const type = e.tags['tower:type'] ?? ''
        const lattice = e.tags['tower:construction'] === 'lattice' || e.tags['tower:construction'] === 'freestanding'
        if (!type) {
          // An untyped tower could be anything: nothing invented
        } else if (type === 'communication' || type === 'radar') {
          const H = tagNum(e.tags.height, 10, 400, 40)
          if (lattice || H < 30) {
            // A lattice telecom tower: the pylon's legs, dish and panel antennas near the top
            pylon(p, x, y, z, yaw, H)
            p.prism(x, z, y + H, y + H + H * 0.15, 0.25, 0.12, 4, '#8f959a')
            for (const f of [0.7, 0.82]) p.box(x, z, y + H * f, y + H * f + 1.4, H * 0.06 + 0.4, H * 0.06 + 0.4, yaw, '#d9dcde')
          } else {
            // A concrete telecom tower: a tapering grey shaft, the equipment floors wider near the
            // top, the red and white antenna mast above (the Ventoux, the Pic du Midi, Mont Aigoual)
            const r = Math.min(7, 2 + H * 0.05)
            const shaft = H * 0.72
            p.prism(x, z, y - 1, y + shaft, r, r * 0.7, 10, '#d6d3cc')
            p.prism(x, z, y + shaft, y + shaft + H * 0.08, r * 1.7, r * 1.7, 12, '#c9c6bf')
            p.prism(x, z, y + shaft + H * 0.08, y + shaft + H * 0.1, r * 1.75, r * 1.2, 12, '#9ea3a8')
            p.prism(x, z, y + shaft + H * 0.1, y + shaft + H * 0.14, r * 1.1, r * 1.1, 12, '#e6e3dc')
            const m0 = y + shaft + H * 0.14
            const bands = 5
            for (let b = 0; b < bands; b++) p.prism(x, z, m0 + (b * (H - shaft - H * 0.14)) / bands, m0 + ((b + 1) * (H - shaft - H * 0.14)) / bands, r * 0.18 + 0.3, r * 0.14 + 0.25, 6, b % 2 ? '#f1efe9' : '#c8352b')
          }
          count('telecom towers')
        } else if (type === 'observation' || type === 'lookout') {
          // A lookout: a light lattice, the platform and its little roof
          const H = tagNum(e.tags.height, 5, 80, 16)
          pylon(p, x, y, z, yaw, H)
          p.box(x, z, y + H, y + H + 0.3, 2.2, 2.2, yaw, '#7a6a55')
          for (const [u, v] of [[-2, -2], [2, -2], [2, 2], [-2, 2]]) p.box(x + u * Math.cos(yaw) - v * Math.sin(yaw), z + u * Math.sin(yaw) + v * Math.cos(yaw), y + H, y + H + 2.4, 0.08, 0.08, yaw, '#6b5a45')
          p.box(x, z, y + H + 2.4, y + H + 2.7, 2.5, 2.5, yaw, '#7b3a2c')
          count('lookouts')
        } else if (type === 'defensive' || type === 'watchtower' || type === 'fortification') {
          // A stone tower (defensive, watch): round, a slightly wider crenellated top
          const H = tagNum(e.tags.height, 5, 60, 14)
          p.prism(x, z, y - 1, y + H, 3.2, 2.9, 10, '#b8b0a2')
          p.prism(x, z, y + H, y + H + 1.2, 3.3, 3.3, 10, '#aaa293')
          count('stone towers')
        }
        // Others (bell towers and minarets come with their buildings; diving, climbing, cooling, ...) are left out
        break
      }
      case 'observatory': {
        // A white dome on a drum, the shutter slit dark
        const r = 5
        p.prism(x, z, y - 1, y + 6, r, r, 14, '#e9e7e1')
        p.dome(x, z, y + 6, r * 1.02, 14, 4, '#f4f3ef')
        p.box(x, z, y + 6.5, y + 6 + r * 0.98, 0.6, r * 0.6, yaw, '#3a3f45')
        count('observatories')
        break
      }
      case 'lighthouse': {
        // A tapered white tower with red bands, the gallery, the lantern and its red cap
        const H = tagNum(e.tags.height, 6, 80, 22)
        const red = e.tags.colour !== 'white'
        const bands = 5
        for (let b = 0; b < bands; b++) {
          const y0 = y - 1 + (b * (H + 1)) / bands
          const y1 = y - 1 + ((b + 1) * (H + 1)) / bands
          const t0 = b / bands
          const t1 = (b + 1) / bands
          p.prism(x, z, y0, y1, 3 - t0 * 1.2, 3 - t1 * 1.2, 10, red && b % 2 ? '#c8352b' : '#f3f1ec')
        }
        p.prism(x, z, y + H, y + H + 0.4, 2.4, 2.4, 10, '#2f3338')
        p.prism(x, z, y + H + 0.4, y + H + 2.6, 1.3, 1.3, 8, '#e9e3b8')
        p.prism(x, z, y + H + 2.6, y + H + 3.6, 1.5, 0.2, 8, '#a8322c')
        count('lighthouses')
        break
      }
      case 'headframe': {
        // A mine headframe: two steel legs leaning to the top, a back strut, the two sheave wheels
        const H = tagNum(e.tags.height, 10, 80, 26)
        const c = Math.cos(yaw)
        const sn = Math.sin(yaw)
        const P = (u: number, yy: number, v: number) => [x + u * c - v * sn, y + yy, z + u * sn + v * c]
        const steel = '#4a4f55'
        for (const v of [-2.2, 2.2]) {
          p.quad(P(-3, -0.5, v - 0.3), P(-3, -0.5, v + 0.3), P(0, H, v * 0.6 + 0.3), P(0, H, v * 0.6 - 0.3), steel)
          p.quad(P(-3.4, -0.5, v), P(-2.6, -0.5, v), P(0.3, H, v * 0.6), P(-0.3, H, v * 0.6), steel)
          p.quad(P(H * 0.6, -0.5, v * 0.5 - 0.3), P(H * 0.6, -0.5, v * 0.5 + 0.3), P(0.2, H * 0.9, v * 0.5 + 0.3), P(0.2, H * 0.9, v * 0.5 - 0.3), steel)
        }
        p.box(x, z, y + H - 0.3, y + H + 0.4, 1.2, 2.2, yaw, steel)
        for (const v of [-0.8, 0.8]) {
          const wx = x - v * sn
          const wz = z + v * c
          // A sheave wheel, upright across the frame
          for (let k = 0; k < 8; k++) {
            const a0 = (k / 8) * Math.PI * 2
            const a1 = ((k + 1) / 8) * Math.PI * 2
            const R = 2.4
            const Q = (a: number, d: number) => [wx + Math.cos(a) * R * c - d * sn, y + H + 1.2 + Math.sin(a) * R, wz + Math.cos(a) * R * sn + d * c]
            p.quad(Q(a0, -0.12), Q(a1, -0.12), Q(a1, 0.12), Q(a0, 0.12), '#2f3338')
          }
        }
        count('headframes')
        break
      }
      case 'water_tower': {
        // A concrete column and its bowl (the common European chateau d'eau)
        const H = tagNum(e.tags.height, 8, 70, 26)
        p.prism(x, z, y - 1, y + H * 0.72, 1.8, 1.6, 10, '#d8d4cb')
        p.prism(x, z, y + H * 0.72, y + H * 0.88, 1.6, 6.5, 12, '#cfcac0')
        p.prism(x, z, y + H * 0.88, y + H, 6.5, 6.5, 12, '#e2ded5')
        p.prism(x, z, y + H, y + H + 0.6, 6.5, 5.5, 12, '#bdb8ae')
        count('water towers')
        break
      }
      case 'monument': {
        // Massing only (the roadmap's taste rule): an obelisk on a stepped plinth
        const H = tagNum(e.tags.height, 3, 60, 10)
        p.box(x, z, y - 0.3, y + 0.5, 2.2, 2.2, yaw, '#b5aea2')
        p.box(x, z, y + 0.5, y + 1.4, 1.4, 1.4, yaw, '#c3bcb0')
        p.prism(x, z, y + 1.4, y + 1.4 + H * 0.92, 0.9 * Math.SQRT2, 0.55 * Math.SQRT2, 4, '#cdc6ba')
        p.prism(x, z, y + 1.4 + H * 0.92, y + 1.4 + H, 0.55 * Math.SQRT2, 0.01, 4, '#bdb6aa')
        count('monuments')
        break
      }
      case 'milestone': {
        // A km stone: white with a red (N roads) or yellow (D roads) cap
        const red = /^N/i.test(e.tags.ref ?? '') || e.tags['milestone:type'] === 'national'
        p.box(x, z, y - 0.2, y + 0.55, 0.2, 0.13, yaw, '#f2f0ea')
        p.box(x, z, y + 0.55, y + 0.75, 0.2, 0.13, yaw, red ? '#c0392b' : '#f2c230')
        count('km stones')
        break
      }
    }
    // The road-clearance rule: a landmark, cross or fountain reaching into a carriageway is not built
    if (input.blockedAt && p.dropIfBlocked(m0, input.blockedAt)) {
      count('kept off a road')
      count(`kept off a road: ${e.kind}`)
    } else if (p.mark() > m0) {
      input.occupiedOut?.push({ x, z, r: Math.max(1.4, spotRadius(e) + 0.6) })
    }
  }
  for (const m of pendingMarinas) marinaFallback(m)
  // ...and line pieces (walls, fences, piers, dams, snow fences) gap where they would cross one
  if (input.blockedAt) {
    const gaps = p.dropBlockedTris(0, input.blockedAt)
    if (gaps) count('triangles gapped at roads', gaps)
  }
  let cables: THREE.BufferGeometry | null = null
  if (cable.length) {
    cables = new THREE.BufferGeometry()
    cables.setAttribute('position', new THREE.Float32BufferAttribute(cable, 3))
    cables.computeBoundingSphere()
  }
  return { props: p.geometry(), cables, turbines, stats: Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, Math.round(v)])) }
}

/** The blade set: conical hub spinner + three 3D pitched airfoil blades around the hub in the x-y plane, radius 1 (instances scale it) */
export function bladeGeometry(): THREE.BufferGeometry {
  const P: number[] = []
  const tri = (a: number[], b: number[], c: number[]) => P.push(...a, ...b, ...c)
  // Central aerodynamic nose spinner cone pointing forward (+z / -z symmetric)
  const spN = 6
  const spR = 0.048
  for (let i = 0; i < spN; i++) {
    const a0 = (i / spN) * Math.PI * 2
    const a1 = ((i + 1) / spN) * Math.PI * 2
    const p0 = [Math.cos(a0) * spR, Math.sin(a0) * spR, -0.02]
    const p1 = [Math.cos(a1) * spR, Math.sin(a1) * spR, -0.02]
    tri(p0, p1, [0, 0, 0.068])
    tri(p1, p0, [0, 0, -0.05])
  }
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2
    const c = Math.cos(a)
    const s = Math.sin(a)
    const R = (u: number, v: number, w: number) => [u * c - v * s, u * s + v * c, w]
    // Sculpted 3D pitched airfoil blade: root collar -> wide mid-chord shoulder -> swept slender wingtip, faceted on both sides
    const rootL = R(0.04, -0.022, 0.008), rootT = R(0.04, 0.024, -0.008), rootSp = R(0.04, 0.0, 0.022), rootBk = R(0.04, 0.0, -0.018)
    const midL = R(0.26, -0.036, 0.012), midT = R(0.26, 0.046, -0.014), midSp = R(0.26, -0.004, 0.024), midBk = R(0.26, -0.004, -0.02)
    const outL = R(0.72, -0.02, 0.006), outT = R(0.72, 0.022, -0.007), outSp = R(0.72, -0.002, 0.012), outBk = R(0.72, -0.002, -0.01)
    const tip = R(1.0, -0.006, 0.002)
    const quad = (p0: number[], p1: number[], p2: number[], p3: number[]) => {
      tri(p0, p1, p2)
      tri(p0, p2, p3)
    }
    // Front cambered facets
    quad(rootL, midL, midSp, rootSp)
    quad(rootSp, midSp, midT, rootT)
    quad(midL, outL, outSp, midSp)
    quad(midSp, outSp, outT, midT)
    tri(outL, tip, outSp)
    tri(outSp, tip, outT)
    // Back cambered facets
    quad(midL, rootL, rootBk, midBk)
    quad(midBk, rootBk, rootT, midT)
    quad(outL, midL, midBk, outBk)
    quad(outBk, midBk, midT, outT)
    tri(tip, outL, outBk)
    tri(outBk, outT, tip)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.computeVertexNormals()
  return g
}

/** Blades turning in the vertex shader: about 13 rpm, a phase per turbine from its position */
export function bladeMaterial(m: THREE.MeshLambertMaterial, time: { value: number }): THREE.MeshLambertMaterial {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.bladeTime = time
    sh.vertexShader = 'uniform float bladeTime;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
{ float ph = instanceMatrix[3].x * 0.013 + instanceMatrix[3].z * 0.007; float a = bladeTime * 1.36 + ph; float c = cos(a); float s = sin(a);
  transformed.xy = vec2(transformed.x * c - transformed.y * s, transformed.x * s + transformed.y * c); }
#endif`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|blades`
  return m
}

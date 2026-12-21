// Moored harbour boats and open-sea sailing/motor boats (shared by World v1 and World v2).
import * as THREE from 'three'
import { LIFE_UNIFORMS } from './gouache'
import { runSync, type Steps } from '../shared/steps'
import { models } from './ride-model'
import type { WorldExtra } from './extras-source'

/** One transform per visible offshore batch. The live water check
 * leaves 55 m offshore and 12 m around a mooring. Follow the
 * simulation clock so pauses and reduced motion freeze the swell. */
export function seaMotion(mesh: THREE.Mesh) {
  const centre = mesh.geometry.boundingSphere?.center
  const phase = centre ? centre.x * .007 + centre.z * .011 : 0
  mesh.onBeforeRender = () => {
    const t = LIFE_UNIFORMS.lifeTime.value
    if (mesh.parent) mesh.matrixWorld.multiplyMatrices(mesh.parent.matrixWorld, mesh.matrix)
    else mesh.matrixWorld.copy(mesh.matrix)
    const e = mesh.matrixWorld.elements
    e[12] += 1.65 * Math.sin(.22 * t + phase)
    e[13] += .11 * Math.sin(1.7 * t + phase)
    e[14] += .8 * Math.cos(.22 * t + phase)
  }
}

export interface BoatSink {
  tri(a: number[], b: number[], c: number[], hex: string): void
  quad(a: number[], b: number[], c: number[], d: number[], hex: string): void
  box(x: number, z: number, y0: number, y1: number, hx: number, hz: number, yaw: number, hex: string, top?: string): void
  prism(x: number, z: number, y0: number, y1: number, r0: number, r1: number, n: number, hex: string): void
}

export interface AddBoatOptions {
  x: number
  z: number
  water: number
  yaw: number
  len: number
  sail: boolean
  underSail?: boolean
  rnd: () => number
}

/** Draw one sculpted boat on the water surface at (x, water, z); returns 'sailing' or 'motor' */
export function addBoat(p: BoatSink, cable: number[] | null, opts: AddBoatOptions): 'sailing' | 'motor' {
  const { x, z, water, yaw, len, sail, underSail = false, rnd } = opts
  const c = Math.cos(yaw)
  const sn = Math.sin(yaw)
  const w = len * 0.32
  const P = (u: number, y: number, v: number) => [x + u * c - v * sn, water + y, z + u * sn + v * c]
  const rHull = rnd()
  const hull = rHull < 0.78 ? '#f2f1ec' : rHull < 0.9 ? '#1f3a68' : '#8a2420'
  const h = len / 2

  // Hull: pointed bow (+u), flat transom (-u), flared sides up to the gunwale
  const bot = [P(-h * 0.92, -0.5, -w * 0.32), P(h * 0.62, -0.5, -w * 0.18), P(h * 0.62, -0.5, w * 0.18), P(-h * 0.92, -0.5, w * 0.32)]
  const deck = [P(-h, 0.7, -w / 2), P(h * 0.55, 0.7, -w / 2), P(h, 0.85, 0), P(h * 0.55, 0.7, w / 2), P(-h, 0.7, w / 2)]
  const keel = P(h * 0.95, -0.2, 0)
  p.quad(bot[0], bot[1], deck[1], deck[0], hull)
  p.quad(bot[2], bot[3], deck[4], deck[3], hull)
  p.tri(bot[1], keel, deck[2], hull)
  p.tri(bot[1], deck[2], deck[1], hull)
  p.tri(keel, bot[2], deck[3], hull)
  p.tri(keel, deck[3], deck[2], hull)
  p.quad(bot[3], bot[0], deck[0], deck[4], hull)
  p.tri(deck[0], deck[1], deck[4], '#c9b48e')
  p.tri(deck[1], deck[3], deck[4], '#c9b48e')
  p.tri(deck[1], deck[2], deck[3], '#c9b48e')

  // Cabin / wheelhouse, dark window ribbon, cockpit bench
  const cu = sail ? -h * 0.12 : -h * 0.04
  const cabTop = water + (sail ? 1.38 : 1.72)
  p.box(x + cu * c, z + cu * sn, water + 0.7, cabTop, h * (sail ? 0.36 : 0.4), w * 0.31, yaw, '#ebe9e2', '#dcd8cf')
  p.box(x + (cu + h * 0.04) * c, z + (cu + h * 0.04) * sn, water + 1.02, cabTop - 0.12, h * (sail ? 0.37 : 0.41), w * 0.32, yaw, '#273342')
  p.box(x - h * 0.68 * c, z - h * 0.68 * sn, water + 0.7, water + 0.92, h * 0.2, w * 0.36, yaw, '#dfdacf')

  // Subtle white foam V-wake behind boats moving in open water
  if (underSail) {
    const wakeCol = '#e7f1f6'
    const s0 = P(-h * 0.95, 0.04, 0)
    const wl = P(-h * 1.95, 0.03, -w * 0.72)
    const wc = P(-h * 1.75, 0.03, 0)
    const wr = P(-h * 1.95, 0.03, w * 0.72)
    p.tri(s0, wl, wc, wakeCol)
    p.tri(s0, wc, wr, wakeCol)
  }

  if (sail) {
    const mu = h * 0.2
    const mx = x + mu * c
    const mz = z + mu * sn
    const mastH = len * (underSail ? 1.25 : 1.15)
    const top = water + 0.7 + mastH
    p.prism(mx, mz, water + 0.7, top, 0.075, 0.05, 4, '#d9dcde')
    // Boom extending aft from the mast
    const boomY = 1.65
    const boomLen = h * 0.92
    p.box(x + (mu - boomLen / 2) * c, z + (mu - boomLen / 2) * sn, water + boomY - 0.05, water + boomY + 0.05, boomLen / 2, 0.045, yaw, '#cfd4d8')

    if (underSail) {
      // Crisp 3D cambered mainsail + jib, visible from both sides with separated camber facets
      const accent = rnd()
      const mainHex = '#f7f5ef'
      const jibHex = accent < 0.16 ? '#e8dfd1' : '#f4f1e8'
      const tackA = P(mu - 0.1, boomY + 0.06, -0.025)
      const tackB = P(mu - 0.1, boomY + 0.06, 0.025)
      const headA = P(mu, mastH + 0.65, -0.02)
      const headB = P(mu, mastH + 0.65, 0.02)
      const clew = P(mu - boomLen * 0.96, boomY + 0.08, 0.18)
      const bellyA = P(mu - boomLen * 0.44, boomY + mastH * 0.36, 0.22 + len * 0.035)
      const bellyB = P(mu - boomLen * 0.44, boomY + mastH * 0.36, 0.18 + len * 0.035)
      p.tri(tackA, clew, bellyA, mainHex)
      p.tri(tackA, bellyA, headA, mainHex)
      p.tri(bellyA, clew, headA, '#ede9df')
      p.tri(tackB, bellyB, clew, '#ede9df')
      p.tri(tackB, headB, bellyB, '#ede9df')
      p.tri(bellyB, headB, clew, mainHex)

      // Foresail / jib from upper stay to bow
      const jHeadA = P(mu + 0.05, mastH + 0.48, -0.02)
      const jHeadB = P(mu + 0.05, mastH + 0.48, 0.02)
      const jTack = P(h * 0.94, 0.92, 0)
      const jClew = P(mu + 0.12, boomY - 0.1, 0.28 + len * 0.025)
      p.tri(jTack, jClew, jHeadA, jibHex)
      p.tri(jTack, jHeadB, jClew, '#e7e2d7')
    } else {
      // Furled sail cover along the boom when moored in a marina
      const furlHex = rnd() < 0.55 ? '#dce2e8' : '#2c4466'
      p.box(x + (mu - boomLen * 0.48) * c, z + (mu - boomLen * 0.48) * sn, water + boomY + 0.02, water + boomY + 0.24, boomLen * 0.46, 0.11, yaw, furlHex)
      if (cable) {
        cable.push(mx, top, mz, ...P(h * 0.98, 0.85, 0), mx, top, mz, ...P(-h, 0.7, 0))
      }
    }
    return 'sailing'
  }

  // Motor boat / coastal cruiser small radar & navigation mast arch
  p.box(x + (cu - h * 0.18) * c, z + (cu - h * 0.18) * sn, cabTop, cabTop + 0.45, 0.06, w * 0.26, yaw, '#dfe3e6')
  return 'motor'
}

export interface SeaBoatsInput {
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  owns: (x: number, z: number) => boolean
  roadDist: (x: number, z: number) => number
  /** Exact rendered sea surface Y if (x, z) is strictly open sea well offshore, else null */
  openSeaLevelAt: (x: number, z: number) => number | null
  blockedAt?: (x: number, y: number, z: number) => boolean
  /** A separate shallow-water check for moorings. The open-sea fleet
   * retains its full 55 m clearance. */
  coast?: {
    bounds: SeaBoatsInput['bounds']
    waterAt: (x: number, z: number) => number | null
    features: readonly WorldExtra[]
    toLngLat: (x: number, z: number) => readonly number[]
  }
  lean: boolean
  seed: number
}

export interface SeaBoatsOut {
  geometry: THREE.BufferGeometry | null
  sailing: number
  motor: number
  moored?: number
}

/** Deterministic integer hash PRNG per world grid cell so boats match cleanly across chunk/cell boundaries */
function cellRng(gx: number, gz: number, seed: number): () => number {
  let s = (Math.imul(gx | 0, 374761393) ^ Math.imul(gz | 0, 668265263) ^ Math.imul(seed | 0, 1274126177)) >>> 0
  if (s === 0) s = 1
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

class SeaProps implements BoatSink {
  readonly P: number[] = []
  readonly C: number[] = []
  private readonly col = new THREE.Color()

  tri(a: number[], b: number[], c: number[], hex: string) {
    this.col.set(hex)
    this.P.push(...a, ...b, ...c)
    for (let k = 0; k < 3; k++) this.C.push(this.col.r, this.col.g, this.col.b)
  }

  quad(a: number[], b: number[], c: number[], d: number[], hex: string) {
    this.tri(a, b, c, hex)
    this.tri(a, c, d, hex)
  }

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

  prism(x: number, z: number, y0: number, y1: number, r0: number, r1: number, n: number, hex: string) {
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2
      const a1 = ((k + 1) / n) * Math.PI * 2
      this.quad(
        [x + Math.cos(a1) * r0, y0, z + Math.sin(a1) * r0],
        [x + Math.cos(a0) * r0, y0, z + Math.sin(a0) * r0],
        [x + Math.cos(a0) * r1, y1, z + Math.sin(a0) * r1],
        [x + Math.cos(a1) * r1, y1, z + Math.sin(a1) * r1],
        hex,
      )
    }
  }
}

// The Blender fleet used on the Catalunya coast, expanded straight into
// the existing sea batch. Share the swell and material with offshore boats.
function vessel(p: SeaProps, name: 'barca' | 'llaut' | 'yacht' | 'buoy', x: number, y: number, z: number, angle: number, size: number) {
  const mesh = models[name]
  const c = Math.cos(angle) * size, s = Math.sin(angle) * size
  const colours = mesh.c.map(hex => new THREE.Color('#' + hex))
  for (let i = 0; i < mesh.f.length; i += 4) {
    const col = colours[mesh.f[i + 3]]
    for (let j = 0; j < 3; j++) {
      const k = mesh.f[i + j] * 3
      const u = mesh.p[k], v = mesh.p[k + 2]
      p.P.push(x + c * u - s * v, y + size * mesh.p[k + 1], z + s * u + c * v)
      p.C.push(col.r, col.g, col.b)
    }
  }
}

const ANCHOR_GRID = 68
type Anchor = { x: number; z: number; water: number; d: number; yaw: number; roll: number }

/** Reserve the full extent of piers and marina basins, including the
 * boats the harbour builder will berth alongside the pontoons. */
function harbourBounds(features: readonly WorldExtra[]) {
  const zones: SeaBoatsInput['bounds'][] = []
  for (const f of features) {
    if (f.kind !== 'marina' && f.kind !== 'breakwater' && f.kind !== 'pier' && f.kind !== 'slipway') continue
    const pad = f.kind === 'marina' && !f.line ? 155 : 28
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    for (const [x, z] of f.line ?? (f.point ? [f.point] : [])) {
      minX = Math.min(minX, x - pad)
      maxX = Math.max(maxX, x + pad)
      minZ = Math.min(minZ, z - pad)
      maxZ = Math.max(maxZ, z + pad)
    }
    zones.push({ minX, maxX, minZ, maxZ })
  }
  return zones
}

function* moorings(input: SeaBoatsInput, coast: NonNullable<SeaBoatsInput['coast']>, p: SeaProps): Steps<Anchor[]> {
  const taken = harbourBounds(coast.features)
  const { minX, minZ, maxX, maxZ } = coast.bounds
  const anchors: Anchor[] = []
  let probes = 0
  for (let gx = Math.floor(minX / ANCHOR_GRID); gx <= Math.floor(maxX / ANCHOR_GRID); gx++) {
    for (let gz = Math.floor(minZ / ANCHOR_GRID); gz <= Math.floor(maxZ / ANCHOR_GRID); gz++) {
      if (++probes % 32 === 0) yield
      const rnd = cellRng(gx, gz, 8099)
      const x = (gx + .22 + .56 * rnd()) * ANCHOR_GRID
      const z = (gz + .22 + .56 * rnd()) * ANCHOR_GRID
      if (x < minX || z < minZ || x >= maxX || z >= maxZ || !input.owns(x, z)) continue
      const d = input.roadDist(x, z)
      if (!(d >= 32 && d <= 128)) continue
      const water = coast.waterAt(x, z)
      if (water === null || !Number.isFinite(water) || input.blockedAt?.(x, water + 2, z)) continue
      if (taken.some(b => x >= b.minX && z >= b.minZ && x <= b.maxX && z <= b.maxZ)) continue
      // An eleven-metre vessel, mooring buoy and the full sway envelope
      // must fit in the water. A lake or sand bar cannot own the rim.
      let clear = true
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4
        if (coast.waterAt(x + Math.cos(a) * 12, z + Math.sin(a) * 12) !== water) {
          clear = false
          break
        }
      }
      if (!clear) continue
      anchors.push({ x, z, water, d, yaw: .44 + rnd() * .85, roll: rnd() })
    }
  }
  anchors.sort((a, b) => a.d - b.d)
  anchors.length = Math.min(anchors.length, input.lean ? 5 : 8)
  let fishing = false
  for (const a of anchors) {
    const { x, z, water, yaw, roll } = a
    const [lng, lat] = coast.toLngLat(x, z)
    const westernMed = lat > 36 && lat < 44.6 && lng > -1.7 && lng < 16
    const name = !fishing && westernMed ? 'barca' : westernMed && roll < .6 ? 'llaut' : 'yacht'
    if (name === 'barca') fishing = true
    vessel(p, name, x, water + .07, z, name === 'barca' ? yaw : yaw - Math.PI / 2, .88 + roll * .13)
    if (roll < .55) vessel(p, 'buoy', x + 7 * Math.cos(yaw), water, z + 7 * Math.sin(yaw), yaw, 1)
    yield
  }
  return anchors
}

const SEA_GRID_M = 170
const MAX_SEA_BOATS = 18
const MIN_SEA_ROAD_M = 65
const MAX_SEA_ROAD_M = 1450

/** Scatter a few sailboats and coastal motor boats offshore across open sea water */
export function buildSeaBoats(input: SeaBoatsInput): SeaBoatsOut {
  return runSync(buildSeaBoatsSteps(input))
}

export function* buildSeaBoatsSteps(input: SeaBoatsInput): Steps<SeaBoatsOut> {
  const { minX, minZ, maxX, maxZ } = input.bounds
  if (!(minX < maxX && minZ < maxZ)) return { geometry: null, sailing: 0, motor: 0 }

  const gx0 = Math.floor(minX / SEA_GRID_M)
  const gx1 = Math.floor(maxX / SEA_GRID_M)
  const gz0 = Math.floor(minZ / SEA_GRID_M)
  const gz1 = Math.floor(maxZ / SEA_GRID_M)
  const p = new SeaProps()
  const prob = input.lean ? 0.22 : 0.36
  const near = input.coast ? yield* moorings(input, input.coast, p) : []
  let sailing = 0
  let motor = 0
  const limit = MAX_SEA_BOATS - near.length
  let scanned = 0

  for (let gx = gx0; gx <= gx1 && sailing + motor < limit; gx++) {
    for (let gz = gz0; gz <= gz1 && sailing + motor < limit; gz++) {
      if (++scanned % 64 === 0) yield
      const rnd = cellRng(gx, gz, input.seed)
      if (rnd() > prob) continue
      const bx = (gx + 0.18 + rnd() * 0.64) * SEA_GRID_M
      const bz = (gz + 0.18 + rnd() * 0.64) * SEA_GRID_M
      if (!input.owns(bx, bz)) continue
      const rd = input.roadDist(bx, bz)
      if (rd < MIN_SEA_ROAD_M || rd > MAX_SEA_ROAD_M) continue
      if (near.some(a => Math.hypot(a.x - bx, a.z - bz) < 28)) continue
      const water = input.openSeaLevelAt(bx, bz)
      if (water === null || !Number.isFinite(water)) continue
      if (input.blockedAt?.(bx, water + 2, bz)) continue

      const sail = rnd() < 0.7
      const len = sail ? 11 + rnd() * 6 : 9 + rnd() * 4.5
      const yaw = rnd() * Math.PI * 2
      const kind = addBoat(p, null, { x: bx, z: bz, water, yaw, len, sail, underSail: true, rnd })
      if (kind === 'sailing') sailing++
      else motor++
    }
  }

  if (!p.P.length) return { geometry: null, sailing: 0, motor: 0 }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(p.P, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(p.C, 3))
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return { geometry, sailing, motor, moored: near.length }
}

// What sits around the route besides terrain and houses: the other roads, roundabout
// islands, town entry and exit signs, and fields (crop strips, vine rows, orchards, grass
// tufts). Each part is chunked by area so off-screen chunks are culled.

import * as THREE from 'three'
import { rideModel } from './ride-model'
import { roadsideVines, vineAllowance, vinePose } from './vine-row'
import type { KoppenCode, Region, RenderBiome } from '../shared/biome'
import type { RoadClearance } from '../shared/road-clearance'
import type { Track } from '../shared/route-track'
import type { DistanceField, RouteIndex } from '../shared/route-index'
import type { SideRoad } from '../shared/side-roads'
import { findRings, routeLoops, type Roundabout } from '../shared/roundabouts'
import { builtRuns, townSigns, SIGN_STYLES, BUILT_STEP_M, type BuiltRun, type TownSign } from '../shared/towns'
import { cropOf, fieldCells, inField, rowItems, type FieldPolygon } from '../shared/fields'
import { EU_CROPS } from '../shared/crop-palette'

/** Field strip slots from here on are EUCROPMAP crops (crop-palette.ts EU_CROPS), two per crop */
const EU_SLOT = 1000
import { BUILDING_CODE, GROUND_CODE } from '../shared/mvt-classes'
import { countryOf, type HouseZone } from '../shared/zones'
import { CROPS, pickOf, type Crop, type SeasonLook } from '../shared/season'
import { tangentAt, trackAt } from '../shared/route-track'
import type { WorldData } from './world-data'
import { lavenderPaint } from './lavender-paint'
import { fx, seeded, tintWhiteOnly, windy } from './gouache'
import type { Chunk } from './world-chunk'
import type { DetailGeometry } from '../shared/detail'
import type { Summit } from '../shared/life'
import type { CameraOccluders } from '../shared/occluders'
import { pause, runSync, type Steps } from '../shared/steps'

export interface BuildCtx {
  /** Where the meshes go (a chunk's group) */
  scene: THREE.Object3D
  data: WorldData
  track: Track
  index: RouteIndex
  field: DistanceField
  groundY: (x: number, z: number) => number
  own: <T extends { dispose(): void }>(x: T) => T
  chunks: Chunk[]
  toon: (o: THREE.MeshLambertMaterialParameters, rim?: boolean) => THREE.MeshLambertMaterial
  /** The lean base (Low and Medium): shorter side-road reach and paint distances */
  low: boolean
  /** Geometry multipliers of the detail level the world is built at (lib/world3d/detail.ts) */
  geo: DetailGeometry
  /** The season table at a place, for the season shown now (it changes live) */
  lookAt: (x: number, z: number) => SeasonLook
  /** A shared colour for a hex */
  col: (hex: string) => THREE.Color
  /** Register a repaint: run once after the build and again on every season change */
  onRepaint: (fn: () => void) => void
  zoneAt: (x: number, z: number, y: number) => HouseZone
  /** True on or next to a side road (fields, vines and orchards keep off) */
  nearRoad: (x: number, z: number) => boolean
  /** House footprints already placed (trees, vines and islands keep off them) */
  footprints: Array<{ x: number; z: number; r: number }>
  /** The stretch of route this build places along (a chunk's [s0, s1)) */
  range: { s0: number; s1: number }
  /** The ground this build draws on (a chunk's own: one owner per point) */
  owns: (x: number, z: number) => boolean
  /** Seed for this build's random placements (the same chunk always comes out the same) */
  seed: number
  /** Whole-world caps times this (a chunk's share of a 15 km reference world) */
  share: number
  /** The route's climbs (from the whole profile, once per world) */
  summits?: Summit[]
  /** Where on Earth a point is (lib/world3d/biome.ts): the region and render biome, for the fauna */
  bedrockAt?: (x: number, z: number) => import('../shared/rock').RockClass | null
  biomeAt?: (x: number, z: number, y: number) => { region: Region; biome: RenderBiome; koppen?: KoppenCode; dryness?: number } | null
  /** A field's real crop (EUCROPMAP majority, crops-source.ts), '' when unknown */
  fieldCrop?: (ring: ReadonlyArray<readonly [number, number]>) => string
  /** That crop's two strip colours for the month shown, at a place (crop-palette.ts), null = no calendar */
  cropColours?: (crop: string, x: number, z: number) => [string, string] | null
  /** The road-clearance rule (lib/world3d/road-clearance.ts): a placement of radius r and height h at (x, z) would stand in a carriageway's way */
  blocked?: (x: number, z: number, r?: number, h?: number, edge?: boolean) => boolean
  cropClearance?: RoadClearance
  awayFromBuilding?: (x: number, z: number, r: number) => boolean
  /** Exact height-band clearance test for elevated structure piers (yLow..yHigh) */
  pierBlocked?: (x: number, yLow: number, yHigh: number, z: number, r: number) => boolean
  /** Chase-camera occluder registry for overpass soffits and gallery roofs */
  occluders?: CameraOccluders
  /** Placed roadside props (signs, crossing signals, pylons, terraces, spectators) so procedural trees and life never overlap them */
  occupied?: Array<{ x: number; z: number; r: number }>
  /** Built up or next to the sea: no meadow flowers on the verge there (a pavement, a promenade) */
  noMeadow?: (x: number, z: number) => boolean
  /** Paved ground painted over the OSM grass (an urban seafront's promenade): no grass tufts there */
  paved?: (x: number, z: number) => boolean
}

/** A whole-world cap for one build (at least one) */
export function capFor(ctx: Pick<BuildCtx, 'share'>, n: number): number {
  return Math.max(1, Math.round(n * ctx.share))
}

/** Collect triangles with colours into per-cell buffers, then one mesh per cell */
class CellMeshes {
  private cells = new Map<string, { p: number[]; slot: number[] }>()
  private readonly size: number
  constructor(size: number) {
    this.size = size
  }
  private cell(x: number, z: number) {
    const k = `${Math.floor(x / this.size)}:${Math.floor(z / this.size)}`
    let b = this.cells.get(k)
    if (!b) this.cells.set(k, (b = { p: [], slot: [] }))
    return b
  }
  /** A quad a-b-c-d, faced up, painted later from its slot (see build) */
  quad(a: number[], b: number[], c: number[], d: number[], slot: number) {
    const buf = this.cell((a[0] + c[0]) / 2, (a[2] + c[2]) / 2)
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
    const order = ny >= 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]
    for (const v of order) {
      buf.p.push(v[0], v[1], v[2])
      buf.slot.push(slot)
    }
  }
  get triangles() {
    let n = 0
    for (const b of this.cells.values()) n += b.p.length / 9
    return n
  }
  /** One mesh per cell; colours from `paint(slot, x, y, z)`, repainted on a season change */
  *buildSteps(ctx: BuildCtx, mat: THREE.Material, far: number, paint: (slot: number, x: number, y: number, z: number) => THREE.Color): Steps<void> {
    for (const b of this.cells.values()) {
      if (!b.p.length) continue
      yield
      const g = ctx.own(new THREE.BufferGeometry())
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3))
      const colour = new THREE.Float32BufferAttribute(new Float32Array(b.p.length), 3)
      g.setAttribute('color', colour)
      g.computeVertexNormals()
      g.computeBoundingSphere()
      const mesh = new THREE.Mesh(g, mat)
      mesh.userData.kind = 'fields'
      ctx.scene.add(mesh)
      const c = g.boundingSphere!.center
      ctx.chunks.push({ obj: mesh, cx: c.x, cz: c.z, far })
      const p = b.p
      const slot = b.slot
      ctx.onRepaint(() => {
        for (let i = 0; i < slot.length; i++) {
          const k = paint(slot[i], p[3 * i], p[3 * i + 1], p[3 * i + 2])
          colour.setXYZ(i, k.r, k.g, k.b)
        }
        colour.needsUpdate = true
      })
    }
  }
}

/** An instanced item: where it stands and a stable 0..1 number its colour is picked with */
interface Item {
  m: THREE.Matrix4
  x: number
  z: number
  k: number
  /** Drawn when below the season's share (flowers: denser in spring); sorted on it per cell */
  rank?: number
}

/**
 * Instanced items in culled cells, painted from the season table and repainted live.
 * `share` (optional): the season's share of each cell's items to draw (items sorted by rank,
 * so the instance count alone thins them out; none left = the cell's chunk switches off)
 */
function instancedCells(ctx: BuildCtx, geo: THREE.BufferGeometry, mat: THREE.Material, items: Item[], cell: number, far: number, paint: (look: SeasonLook, it: Item) => string, share?: (look: SeasonLook) => number, fade?: (d: number) => number) {
  const cells = new Map<string, Item[]>()
  for (const it of items) {
    const k = `${Math.floor(it.x / cell)}:${Math.floor(it.z / cell)}`
    let a = cells.get(k)
    if (!a) cells.set(k, (a = []))
    a.push(it)
  }
  for (const list of cells.values()) {
    if (share) list.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
    const m = new THREE.InstancedMesh(geo, mat, list.length)
    m.userData.kind = geo.name || 'plants'
    list.forEach((it, i) => {
      m.setMatrixAt(i, it.m)
      m.setColorAt(i, ctx.col('#ffffff'))
    })
    m.computeBoundingSphere()
    ctx.scene.add(m)
    const c = m.boundingSphere!.center
    const chunk: Chunk = { obj: m, cx: c.x, cz: c.z, far }
    ctx.chunks.push(chunk)
    let shareNow = 1
    /** Items drawn for a share (ranks are sorted): binary search */
    const countFor = (s: number) => {
      let lo = 0
      let hi = list.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if ((list[mid].rank ?? 0) < s) lo = mid + 1
        else hi = mid
      }
      return lo
    }
    // Distance fade: far cells draw only their best-ranked share (the instance count, no extra draw call)
    if (share && fade) {
      // From the camera to the nearest of the cell's items' box (a cell holds the rider's own verge too)
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
      for (const it of list) {
        x0 = Math.min(x0, it.x)
        x1 = Math.max(x1, it.x)
        z0 = Math.min(z0, it.z)
        z1 = Math.max(z1, it.z)
      }
      chunk.lod = (_d, camX, camZ) => {
        const dx = Math.max(0, x0 - camX, camX - x1)
        const dz = Math.max(0, z0 - camZ, camZ - z1)
        m.count = countFor(shareNow * fade(Math.hypot(dx, dz)))
      }
    }
    ctx.onRepaint(() => {
      const look = ctx.lookAt(c.x, c.z)
      list.forEach((it, i) => m.setColorAt(i, ctx.col(paint(ctx.lookAt(it.x, it.z), it))))
      m.instanceColor!.needsUpdate = true
      if (share) {
        shareNow = Math.max(0, Math.min(1, share(look)))
        const n = countFor(shareNow)
        m.count = n
        chunk.off = n === 0
      }
    })
  }
}

/** Merge parts (geometry, matrix, colour) into one vertex-coloured geometry */
function mergeParts(ctx: Pick<BuildCtx, 'own'>, parts: Array<[THREE.BufferGeometry, THREE.Matrix4, THREE.Color]>, flat = false): THREE.BufferGeometry {
  const p: number[] = []
  const n: number[] = []
  const c: number[] = []
  for (const [geo, m, col] of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone()
    g.applyMatrix4(m)
    if (flat) g.computeVertexNormals()
    p.push(...g.attributes.position.array)
    n.push(...g.attributes.normal.array)
    for (let i = 0; i < g.attributes.position.count; i++) c.push(col.r, col.g, col.b)
    g.dispose()
    geo.dispose()
  }
  const out = ctx.own(new THREE.BufferGeometry())
  out.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  out.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3))
  out.setAttribute('color', new THREE.Float32BufferAttribute(c, 3))
  return out
}


// ---------- where the side roads are (trees, vines and fields keep off them) ----------

/** A 5 m occupancy grid of side-road surfaces (asphalt + shoulder + a margin) */
export function roadOccupancy(roads: SideRoad[]): (x: number, z: number) => boolean {
  const occupied = new Map<number, number>()
  const key = (x: number, z: number) => (Math.floor(x / 5) + 50000) * 100000 + (Math.floor(z / 5) + 50000)
  for (const r of roads) {
    const t = r.track
    for (let i = 0; i < t.n; i++) {
      const k = key(t.x[i], t.z[i])
      occupied.set(k, Math.max(occupied.get(k) ?? 0, r.spec.half + 0.9))
    }
  }
  return (x: number, z: number) => {
    for (let a = -2; a <= 2; a++) {
      for (let b = -2; b <= 2; b++) {
        const h = occupied.get(key(x + a * 5, z + b * 5))
        if (h !== undefined && Math.hypot(a * 5, b * 5) < h + 3.5) return true
      }
    }
    return false
  }
}

// ---------- roundabouts ----------

/** Roundabouts within 400 m of our road: rings found in the road pieces, and our route's own loops (a chunk's own: buildRoundabouts) */
export function ringsNear(data: Pick<WorldData, 'roads'>, track: Track, field: DistanceField, loops: readonly Roundabout[] = routeLoops(track)): Roundabout[] {
  return runSync(ringsNearSteps(data, track, field, loops))
}

/** ringsNear in steps (a yield every few hundred road lines) */
export function* ringsNearSteps(data: Pick<WorldData, 'roads'>, track: Track, field: DistanceField, loops: readonly Roundabout[] = routeLoops(track)): Steps<Roundabout[]> {
  const lines: Array<Array<[number, number]>> = []
  for (let i = 0; i < data.roads.length; i++) {
    if (pause(i, 300)) yield
    const r = data.roads[i]
    if (r.cls !== 'path' && r.cls !== 'track' && r.points.some(([x, z]) => field.at(x, z) < 600)) lines.push(r.points)
  }
  yield
  const rings = findRings(lines)
  yield
  for (const loop of loops) if (!rings.some((r) => Math.hypot(r.x - loop.x, r.z - loop.z) < r.r)) rings.push(loop)
  return rings.filter((r) => field.at(r.x, r.z) <= 400)
}

export function buildRoundabouts(ctx: BuildCtx, found?: Roundabout[]): Roundabout[] {
  const { data, track, index, field, groundY } = ctx
  const rings = found ?? ringsNear(data, track, field)
  const parts: Array<[THREE.BufferGeometry, THREE.Matrix4, THREE.Color]> = []
  const kept: Roundabout[] = []
  const grass = new THREE.Color('#7fae46')
  const curb = new THREE.Color('#cfc8ba')
  const FLOWERS = ['#f2c94c', '#e86f8a', '#f4f1ea', '#9b7fd1', '#f29e4c'].map((h) => new THREE.Color(h))
  for (const ring of rings) {
    if (field.at(ring.x, ring.z) > 400 || !ctx.owns(ring.x, ring.z)) continue
    const toRoute = index.distanceToLine(ring.x, ring.z, ring.r + 10).d
    // The island stays inside the ring road and clear of our road (3.9 m shoulder + a margin)
    const ri = Math.min(ring.r - 4.2, (Number.isFinite(toRoute) ? toRoute : Infinity) - 4.6)
    if (ri < 2.2) continue
    const near = index.nearest(ring.x, ring.z, ring.r + 15)
    const y = near.i >= 0 ? track.y[near.i] : groundY(ring.x, ring.z)
    const T = (x: number, yy: number, z: number, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, yy, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz))
    parts.push([new THREE.CylinderGeometry(ri, ri + 0.15, 0.5, 28, 1, false), T(ring.x, y + 0.05, ring.z), curb])
    parts.push([new THREE.CircleGeometry(ri - 0.25, 28).rotateX(-Math.PI / 2), T(ring.x, y + 0.31, ring.z), grass])
    const r = seeded(Math.round(ring.x * 7 + ring.z * 13))
    const nFl = Math.min(24, Math.round(ri * 3))
    for (let k = 0; k < nFl; k++) {
      const a = r() * Math.PI * 2
      const d = (0.35 + r() * 0.55) * (ri - 0.6)
      parts.push([new THREE.IcosahedronGeometry(0.22, 0), T(ring.x + Math.cos(a) * d, y + 0.45, ring.z + Math.sin(a) * d), FLOWERS[k % FLOWERS.length]])
    }
    if (r() < 0.6 || ri < 4) {
      // One tree in the middle
      parts.push([new THREE.CylinderGeometry(0.22, 0.3, 2.4, 6), T(ring.x, y + 1.5, ring.z), new THREE.Color('#6b4a33')])
      parts.push([new THREE.IcosahedronGeometry(Math.min(2.6, ri * 0.55), 0), T(ring.x, y + 3.7, ring.z), new THREE.Color('#5e9a3e')])
    } else {
      // A small stone sculpture: a plinth and a leaning block
      parts.push([new THREE.BoxGeometry(1.4, 0.8, 1.4), T(ring.x, y + 0.7, ring.z), new THREE.Color('#b9b2a5')])
      parts.push([new THREE.BoxGeometry(0.7, 2.6, 0.5), new THREE.Matrix4().compose(new THREE.Vector3(ring.x, y + 2.3, ring.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, r() * 3, 0.2)), new THREE.Vector3(1, 1, 1)), new THREE.Color('#8f8a96')])
    }
    ctx.footprints.push({ x: ring.x, z: ring.z, r: ri })
    kept.push(ring)
  }
  if (parts.length) {
    const g = mergeParts(ctx, parts, true)
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, ctx.own(ctx.toon({ vertexColors: true }, true)))
    // A roundabout's island is part of the road (clearance-sweep.ts)
    mesh.userData.kind = 'roundabouts'
    mesh.userData.roadOk = true
    ctx.scene.add(mesh)
  }
  return kept
}

// ---------- town signs ----------

const SIGN_W = 2.1
const SIGN_H = 0.86
const SIGN_Y = 1.4

/** The sign face drawn on a canvas cell: panel, border, name, and the red bar on exit signs */
function drawSign(g: CanvasRenderingContext2D, w: number, h: number, sign: TownSign, country: keyof typeof SIGN_STYLES) {
  const st = SIGN_STYLES[country]
  g.fillStyle = st.background
  g.fillRect(0, 0, w, h)
  const bw = Math.round(h * 0.07)
  g.strokeStyle = st.border
  g.lineWidth = bw
  g.strokeRect(bw * 1.2, bw * 1.2, w - bw * 2.4, h - bw * 2.4)
  const text = st.uppercase ? sign.name.toLocaleUpperCase() : sign.name
  let size = h * 0.42
  g.font = `700 ${size}px 'Barlow Condensed', 'Arial Narrow', sans-serif`
  while (g.measureText(text).width > w * 0.84 && size > 12) {
    size -= 2
    g.font = `700 ${size}px 'Barlow Condensed', 'Arial Narrow', sans-serif`
  }
  g.fillStyle = st.text
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, w / 2, h / 2 + size * 0.04)
  if (sign.kind === 'exit') {
    g.strokeStyle = st.exitBar
    g.lineWidth = h * 0.11
    g.beginPath()
    g.moveTo(w * 0.08, h * 0.88)
    g.lineTo(w * 0.92, h * 0.12)
    g.stroke()
  }
}

/** Signs and runs are read this far beyond a chunk's ends (a town across the join comes out the same in both) */
export const RUN_MARGIN_M = 1000

/** The built-up stretches of our route (residential land or buildings beside the road), from OSM, around the build's range (metres along the route) */
export function builtRunsAlong(ctx: BuildCtx): BuiltRun[] {
  return runSync(builtRunsAlongSteps(ctx))
}

/** builtRunsAlong in steps */
export function* builtRunsAlongSteps(ctx: BuildCtx): Steps<BuiltRun[]> {
  const { data, track } = ctx
  if (!data.osmOk) return []
  const flags: boolean[] = []
  // Whole steps from the route's start, so two chunks read the same samples
  const from = Math.max(0, Math.floor((ctx.range.s0 - RUN_MARGIN_M) / BUILT_STEP_M)) * BUILT_STEP_M
  const to = Math.min(track.total, ctx.range.s1 + RUN_MARGIN_M)
  for (let s = from; s <= to; s += BUILT_STEP_M) {
    if (pause(flags.length, 300)) yield
    const p = trackAt(track, s)
    const [tx, tz] = tangentAt(track, s, 10)
    let on = false
    for (const o of [0, -18, 18, -36, 36]) {
      const code = data.groundAt(p.x - tz * o, p.z + tx * o)
      if (code === GROUND_CODE.residential || code === BUILDING_CODE) {
        on = true
        break
      }
    }
    flags.push(on)
  }
  return builtRuns(flags).map((r) => ({ s0: r.s0 + from, s1: r.s1 + from }))
}

export function buildTownSigns(ctx: BuildCtx, runs: BuiltRun[]): TownSign[] {
  const { data, track, groundY } = ctx
  if (!data.osmOk) return []
  // Signs on this build's stretch only (a run cut at the read margin makes no sign inside it)
  const signs = townSigns(track, runs, data.places).filter((x) => x.s >= ctx.range.s0 && x.s < ctx.range.s1 && !ctx.blocked?.(x.x, x.z, 0.55, 2.4, true)).slice(0, 40)
  for (const sg of signs) ctx.occupied?.push({ x: sg.x, z: sg.z, r: 1.6 })
  return buildTownSignMeshes(signs, {
    own: ctx.own,
    toon: ctx.toon,
    add: (m) => ctx.scene.add(m),
    groundY,
    countryAt: (x, z) => {
      const [lng, lat] = data.proj.toLngLat(x, z)
      return countryOf(lng, lat)
    },
  })
}

/** What the town sign meshes need from their world (v1's chunk context, or World v2's rig) */
export interface TownSignIo {
  /** Optional ride-owned materials survive geometry and atlas replacement. */
  materials?: { faces: THREE.MeshBasicMaterial; posts: THREE.MeshLambertMaterial }
  own: <T extends { dispose(): void }>(x: T) => T
  toon: BuildCtx['toon']
  add: (m: THREE.Mesh) => void
  groundY: (x: number, z: number) => number
  countryAt: (x: number, z: number) => keyof typeof SIGN_STYLES
}

/** Two draws for any number of signs: the faces (one text atlas) and the posts and backs (vertex colours). Returns the signs it drew */
export function buildTownSignMeshes(signs: TownSign[], io: TownSignIo): TownSign[] {
  const { groundY } = io
  const ctx = io
  if (!signs.length) return []
  // One canvas atlas: 512 x 212 cells, two per row
  const CW = 512
  const CH = 212
  const rows = Math.ceil(signs.length / 2)
  const cv = document.createElement('canvas')
  cv.width = 1024
  cv.height = Math.min(4096, 2 ** Math.ceil(Math.log2(rows * CH)))
  const g = cv.getContext('2d')
  const faceP: number[] = []
  const faceUv: number[] = []
  const backParts: Array<[THREE.BufferGeometry, THREE.Matrix4, THREE.Color]> = []
  const grey = new THREE.Color('#9aa0a8')
  signs.forEach((sign, i) => {
    const cx = (i % 2) * CW
    const cy = Math.floor(i / 2) * CH
    if (g) {
      g.save()
      g.translate(cx, cy)
      drawSign(g, CW, CH, sign, io.countryAt(sign.x, sign.z))
      g.restore()
    }
    const base = groundY(sign.x, sign.z)
    const m = new THREE.Matrix4().compose(new THREE.Vector3(sign.x, base, sign.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), sign.yaw), new THREE.Vector3(1, 1, 1))
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(m)
    const hw = SIGN_W / 2
    const quad = [v(-hw, SIGN_Y, 0.04), v(hw, SIGN_Y, 0.04), v(hw, SIGN_Y + SIGN_H, 0.04), v(-hw, SIGN_Y + SIGN_H, 0.04)]
    const u0 = cx / cv.width
    const u1 = (cx + CW) / cv.width
    const v0 = 1 - (cy + CH) / cv.height
    const v1 = 1 - cy / cv.height
    const uv = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]
    for (const k of [0, 1, 2, 0, 2, 3]) {
      faceP.push(quad[k].x, quad[k].y, quad[k].z)
      faceUv.push(uv[k][0], uv[k][1])
    }
    backParts.push([new THREE.BoxGeometry(SIGN_W + 0.04, SIGN_H + 0.04, 0.05), m.clone().multiply(new THREE.Matrix4().makeTranslation(0, SIGN_Y + SIGN_H / 2, 0)), grey])
    for (const px of [-hw + 0.2, hw - 0.2]) backParts.push([new THREE.CylinderGeometry(0.035, 0.035, SIGN_Y + SIGN_H, 6), m.clone().multiply(new THREE.Matrix4().makeTranslation(px, (SIGN_Y + SIGN_H) / 2, -0.04)), grey])
  })
  const tex = ctx.own(new THREE.CanvasTexture(cv))
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  const fg = ctx.own(new THREE.BufferGeometry())
  fg.setAttribute('position', new THREE.Float32BufferAttribute(faceP, 3))
  fg.setAttribute('uv', new THREE.Float32BufferAttribute(faceUv, 2))
  fg.computeBoundingSphere()
  const faces = io.materials?.faces ?? ctx.own(fx(new THREE.MeshBasicMaterial({ map: tex })))
  faces.map = tex
  const signFaces = new THREE.Mesh(fg, faces)
  const bg = mergeParts(ctx, backParts)
  bg.computeBoundingSphere()
  const signBacks = new THREE.Mesh(bg, io.materials?.posts ?? ctx.own(ctx.toon({ vertexColors: true })))
  for (const m of [signFaces, signBacks]) {
    m.userData.kind = 'town signs'
    m.userData.edge = true
    io.add(m)
  }
  return signs
}

// ---------- fields ----------

export interface FieldStats {
  cells: number
  vines: number
  orchardTrees: number
  tufts: number
  /** Verge flowers built (the season draws a share of them) */
  flowers: number
}

/** Verge flowers per km of route (both verges, at the full spring density) on Low; detail levels multiply it */
export const FLOWERS_PER_KM = 1600
/** Share of verge flowers drawn by distance from the camera to a cell's near side: all within 25 m, 5% from 130 m (a head is about a pixel there) */
export function flowerFade(d: number): number {
  return d <= 25 ? 1 : Math.max(0.05, 1 - ((d - 25) / 105) * 0.95)
}
/** Meadow tufts per km of route on Low; detail levels multiply it */
export const TUFTS_PER_KM = 300

/** A 22 × 14 m strip can span an entire road with all four corners clear.
 * Test the whole rotated footprint and the height range of both triangles. */
export function cropCrossesRoad(rule: RoadClearance, v: number[][]): boolean {
  const [a, b, c, d] = v
  const dx = b[0] - a[0], dz = b[2] - a[2]
  const len = Math.hypot(dx, dz)
  const width = Math.hypot(d[0] - a[0], d[2] - a[2])
  if (len < .01 || width < .01) return true
  return rule.hitRect(
    (a[0] + c[0]) / 2, (a[2] + c[2]) / 2, dx / len, dz / len, len / 2, width / 2,
    Math.min(a[1], b[1], c[1], d[1]), Math.max(a[1], b[1], c[1], d[1]),
  ) !== null
}

export function buildFields(ctx: BuildCtx): FieldStats {
  return runSync(buildFieldsSteps(ctx))
}

/** buildFields in steps (yields inside its loops), for the streaming world */
export function* buildFieldsSteps(ctx: BuildCtx): Steps<FieldStats> {
  const { data, track, index, field, groundY, geo } = ctx
  const { s0, s1 } = ctx.range
  const km = (s1 - s0) / 1000
  const fd = geo.flowerDensity
  const td = geo.treeDensity
  const cap = { cells: capFor(ctx, 9000 * fd), vines: capFor(ctx, 3000 * td), orchard: capFor(ctx, 1200 * td), tufts: Math.round(Math.min(9000, km * TUFTS_PER_KM) * fd) }
  const REACH = 350 * geo.drawDistance
  const near: Array<{ f: FieldPolygon; d: number }> = []
  for (let i = 0; i < data.fields.length; i++) {
    if (pause(i, 400)) yield
    const f = data.fields[i]
    let d = Infinity
    for (let k = 0; k < f.ring.length; k += Math.max(1, Math.floor(f.ring.length / 12))) d = Math.min(d, field.at(f.ring[k][0], f.ring[k][1]))
    if (d < REACH) near.push({ f, d })
  }
  near.sort((a, b) => a.d - b.d)
  yield
  const cm = new CellMeshes(1000)
  const vines: Item[] = []
  const lavender: Item[] = []
  const lavenderCap = Math.min(capFor(ctx, 1400 * td), Math.ceil(km * 240 * td))
  const trees: Item[] = []
  const clearOfRoad = (x: number, z: number, m: number) => index.distanceToLine(x, z, m + 2).d >= m
  let cells = 0
  const UPV = new THREE.Vector3(0, 1, 0)
  const perVineyard = vineAllowance(near, cap.vines)
  const roadDistance = (x: number, z: number) => field.at(x, z)
  // Fit both crops to six-metre bays within the surveyed field polygon.
  function* rows(f: FieldPolygon, items: Item[], limit: number, k: number) {
    const herb = items === lavender
    let checked = 0
    for (const it of roadsideVines(f, roadDistance, limit - items.length)) {
      if (pause(++checked, 32)) yield
      if (items.length >= limit) break
      if (!clearOfRoad(it.x, it.z, 7.5) || ctx.nearRoad(it.x, it.z)) continue
      if (ctx.awayFromBuilding?.(it.x, it.z, 3.6) === false || ctx.blocked?.(it.x, it.z, 3.6, 2.7)) continue
      const pose = vinePose(it.x, it.z, it.yaw, groundY)
      if (!pose) continue
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, it.yaw, pose.tilt))
      m.scale(new THREE.Vector3(pose.scale * (herb ? .75 : 1), 1, herb ? 1.2 : 1)).setPosition(it.x, pose.y, it.z)
      items.push({ m, k, x: it.x, z: it.z })
    }
  }
  let fi = 0
  for (const { f } of near) {
    if (pause(++fi, 4)) yield
    const r = seeded(Math.round(f.ring[0][0] * 11 + f.ring[0][1] * 3))
    if (f.kind === 'farmland') {
      if (cells >= cap.cells) continue
      const c0 = f.ring[0]
      const zone = ctx.zoneAt(c0[0], c0[1], groundY(c0[0], c0[1]))
      // The real crop where EUCROPMAP knows it (slots from EU_SLOT), else the zone's mix
      const eu = EU_CROPS.indexOf((ctx.fieldCrop?.(f.ring) ?? '') as (typeof EU_CROPS)[number])
      const crop = eu >= 0 && ctx.cropColours ? EU_SLOT / 2 + eu : CROPS.indexOf(cropOf(zone, r()))
      const flowering = eu < 0 && CROPS[crop] === 'lavender' && lavender.length < lavenderCap
      const start = lavender.length
      if (flowering) yield* rows(f, lavender, Math.min(lavenderCap, start + 220), r())
      const groundCrop = lavender.length > start ? CROPS.indexOf('ploughed') : crop
      for (const cell of fieldCells(f)) {
        if (cells >= cap.cells) break
        if (!cell.corners.every(([x, z]) => clearOfRoad(x, z, 5) && !ctx.nearRoad(x, z) && !ctx.blocked?.(x, z, 0, 0.5))) continue
        const v = cell.corners.map(([x, z]) => [x, groundY(x, z) + 0.12, z])
        if (ctx.cropClearance && cropCrossesRoad(ctx.cropClearance, v)) continue
        cm.quad(v[0], v[1], v[2], v[3], groundCrop * 2 + (cell.strip % 2))
        cells++
      }
    } else if (f.kind === 'vineyard') {
      if (vines.length < cap.vines) yield* rows(f, vines, Math.min(cap.vines, vines.length + perVineyard), r())
    } else {
      if (trees.length >= cap.orchard) continue
      for (const it of rowItems(f, 6, 6, cap.orchard - trees.length)) {
        if (!clearOfRoad(it.x, it.z, 6) || ctx.nearRoad(it.x, it.z) || ctx.blocked?.(it.x, it.z, 2.5, 4)) continue
        const s = 0.85 + r() * 0.3
        const m = new THREE.Matrix4().compose(new THREE.Vector3(it.x, groundY(it.x, it.z) - 0.05, it.z), new THREE.Quaternion().setFromAxisAngle(UPV, r() * 6.28), new THREE.Vector3(s, s, s))
        trees.push({ m, k: r(), x: it.x, z: it.z })
      }
    }
  }
  // Crop strips: each vertex keeps its crop and strip (the slot); the season table colours it,
  // snow above the season's snow line
  const snowCol = ctx.col('#eef1f6')
  yield
  yield* cm.buildSteps(ctx, ctx.own(ctx.toon({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })), 2500, (slot, x, y, z) => {
    const look = ctx.lookAt(x, z)
    if (y + track.baseAlt > look.snowLineM) return snowCol
    if (slot >= EU_SLOT) {
      const cc = ctx.cropColours?.(EU_CROPS[(slot - EU_SLOT) >> 1], x, z)
      if (cc) return ctx.col(cc[slot & 1])
    }
    return ctx.col(look.crops[CROPS[(slot >> 1) % CROPS.length] as Crop][slot & 1])
  })

  const T = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz))
  if (lavender.length) {
    const geo = ctx.own(rideModel('lavandin'))
    instancedCells(ctx, geo, ctx.own(lavenderPaint(ctx.toon({ vertexColors: true, flatShading: false, side: THREE.DoubleSide }))), lavender, 180, 360, (look, it) => pickOf(look.crops.lavender, it.k))
  }
  if (vines.length) {
    const geo = ctx.own(rideModel('vine-bay'))
    instancedCells(ctx, geo, ctx.own(tintWhiteOnly(ctx.toon({ vertexColors: true, side: THREE.DoubleSide }))), vines, 600, 1600, (look, it) => pickOf(look.vines, it.k))
  }
  if (trees.length) {
    const geo = mergeParts(ctx, [[new THREE.CylinderGeometry(0.12, 0.16, 1.3, 5), T(0, 0.65, 0), new THREE.Color('#7a5a40')], [new THREE.IcosahedronGeometry(1.5, 0), T(0, 2.1, 0, 1, 0.85, 1), new THREE.Color('#ffffff')]], true)
    instancedCells(ctx, geo, ctx.own(tintWhiteOnly(ctx.toon({ vertexColors: true }, true))), trees, 600, 1800, (look, it) => pickOf(look.orchard, it.k))
  }

  // Grass tufts on meadows and grass by the road (where the eye is), a density per km
  const tufts: Item[] = []
  const meadowsNear = data.meadows.filter((m) => m.ring.some(([x, z]) => field.at(x, z) < 120))
  const isGrass = (x: number, z: number) => data.groundAt(x, z) === GROUND_CODE.grass || meadowsNear.some((m: FieldPolygon) => inField(m, x, z))
  const rr = seeded(Math.round(ctx.seed + 1))
  yield
  for (let k = 0; k < cap.tufts * 4 && tufts.length < cap.tufts; k++) {
    if (pause(k, 600)) yield
    const s = s0 + rr() * (s1 - s0)
    const side = rr() < 0.5 ? -1 : 1
    const off = 4.8 + Math.pow(rr(), 2) * 45
    const p = trackAt(track, s)
    const [tx, tz] = tangentAt(track, s)
    const x = p.x - tz * off * side
    const z = p.z + tx * off * side
    if (!ctx.owns(x, z) || !isGrass(x, z) || !clearOfRoad(x, z, 4.6) || ctx.nearRoad(x, z) || ctx.paved?.(x, z) || ctx.blocked?.(x, z, 0.4, 1)) continue
    const sc = 0.8 + rr() * 0.9
    tufts.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, groundY(x, z) + 0.08, z), new THREE.Quaternion().setFromAxisAngle(UPV, rr() * 6.28), new THREE.Vector3(sc, sc, sc)), k: rr(), x, z, rank: Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1 })
  }
  if (tufts.length) {
    const p: number[] = []
    for (let b = 0; b < 5; b++) {
      const a = b * 1.26
      const dx = Math.cos(a) * 0.08
      const dz = Math.sin(a) * 0.08
      p.push(-dx, 0, -dz, dx, 0, dz, Math.cos(a + 1.2) * 0.14, 0.34 + (b % 2) * 0.12, Math.sin(a + 1.2) * 0.14)
    }
    const tg = new THREE.BufferGeometry()
    tg.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
    tg.computeVertexNormals()
    const geo = mergeParts(ctx, [[tg, new THREE.Matrix4(), new THREE.Color('#ffffff')]])
    instancedCells(ctx, geo, ctx.own(windy(ctx.toon({ vertexColors: true, side: THREE.DoubleSide }), 0.3, 'plant')), tufts, 150, 450, (look, it) => pickOf(look.tufts, it.k), (look) => look.tuftShare ?? 1, (d) => (d <= 40 ? 1 : Math.max(0.15, 1 - ((d - 40) / 160) * 0.85)))
  }

  // Wildflowers on the verges: a density per km of route (not a total spread over the route),
  // built once at the full spring density. Each flower has a rank: the season shows the share
  // of each cell under its density (the instance count) and picks the species colours
  let flowers = 0
  {
    const items: Item[] = []
    const target = Math.ceil(km * FLOWERS_PER_KM * fd)
    const fr = seeded(Math.round(ctx.seed + 3))
    yield
    for (let k = 0; k < target * 3 && items.length < target; k++) {
      if (pause(k, 300)) yield
      const s = s0 + fr() * (s1 - s0)
      const side = fr() < 0.5 ? -1 : 1
      // Clusters close to the road (4-15 m) where the eye is
      const off = 4.4 + Math.pow(fr(), 1.6) * 11
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const cx0 = p.x - tz * off * side
      const cz0 = p.z + tx * off * side
      // Verges flower whatever the field behind them: not on water, buildings, rock or in forest
      const vc = data.groundAt(cx0, cz0)
      if (vc === GROUND_CODE.water || vc === BUILDING_CODE || vc === GROUND_CODE.rock || vc === GROUND_CODE.wood || vc === GROUND_CODE.residential) continue
      if (ctx.noMeadow?.(cx0, cz0)) continue
      // Nor on a cliff or a steep cut (the slope's rock): more than about 35 degrees over 3 m
      if (Math.hypot(groundY(cx0 + 1.5, cz0) - groundY(cx0 - 1.5, cz0), groundY(cx0, cz0 + 1.5) - groundY(cx0, cz0 - 1.5)) / 3 > 0.7) continue
      // A cluster: 5-9 flowers of one or two species within a metre and a half
      const k1 = fr()
      const k2 = fr()
      const nC = 5 + Math.floor(fr() * 5)
      for (let q = 0; q < nC && items.length < target; q++) {
        const x = cx0 + (fr() - 0.5) * 3
        const z = cz0 + (fr() - 0.5) * 3
        if (!ctx.owns(x, z) || !clearOfRoad(x, z, 4.4) || ctx.nearRoad(x, z) || ctx.blocked?.(x, z, 0.3, 1)) continue
        const sc = 0.52 + fr() * 0.52
        items.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, groundY(x, z) - 0.035, z), new THREE.Quaternion().setFromAxisAngle(UPV, fr() * 6.28), new THREE.Vector3(sc, sc, sc)), k: fr() < 0.7 ? k1 : k2, rank: fr(), x, z })
      }
    }
    if (items.length) {
      // Stylised: a 0.55 m stem (an open 3-sided prism), a leaf and a shallow flower cup
      // (reads at riding speed): 18 triangles a flower. Only the head takes the season's colour
      const stem = new THREE.CylinderGeometry(0.012, 0.017, 0.55, 3, 1, true)
      const geo = mergeParts(ctx, [[stem, T(0, 0.275, 0), new THREE.Color('#4a7a34')], [new THREE.TetrahedronGeometry(0.09, 0), T(0.07, 0.2, 0, 1.6, 0.4, 0.8), new THREE.Color('#557f3a')], [new THREE.OctahedronGeometry(0.108, 0), T(0, 0.55, 0, 1, 0.42, 1), new THREE.Color('#ffffff')]], true)
      geo.name = 'flowers'
      // Small cells, culled close: only the verges near the rider are drawn
      instancedCells(ctx, geo, ctx.own(windy(tintWhiteOnly(ctx.toon({ vertexColors: true })), 0.15, 'plant')), items, 200, 300, (look, it) => pickOf(look.flowers.species, it.k), (look) => look.flowers.density, flowerFade)
      flowers = items.length
    }
  }
  return { cells, vines: vines.length, orchardTrees: trees.length, tufts: tufts.length, flowers }
}

// World v2 ground cover of a cell (job J13d phase 4, item 2): verge flowers and meadow plants (tufts) along the rider's runs, the
// look of v1's gouache verges. Instanced, in sectors (lib/world-v2/cell-cover.ts), swaying in the wind (`windy(..., 'plant')`, the
// v1 amplitudes), tinted by the season's palette, with the season's share and a distance fade set on the instance count by
// `lod(x, z)` (the world calls it a few times a second): a sector far from the camera is not drawn at all, so the frame's triangles
// and calls follow the rider, not the cell. One mesh per sector per kind.
//
// Placement is cell-native: clusters of 5-9 flowers (v1) at 1 to 14 m off the road's edge on open ground (not water, houses, rock,
// forest, residential), clear of every road (the J9 clearance index and the distance field), of houses and of water, and not on a
// cliff; tufts scatter wider (up to 40 m) on grass only.
import * as THREE from 'three'
import { defaultStone, stoneExposure } from './exposed-stone'
import { rockAt } from '../shared/rock'
import { rockTintAt } from '../shared/rock-look'
import { packCover, plantBuffer, type Plant as Item } from '../v2/cover-pack'
import type { WorldV2Client } from './world-v2-client'
import { wait, stepLabel, type Steps } from '../shared/steps'
import { tangentAt, trackAt } from '../shared/route-track'
import { GROUND_CODE, BUILDING_CODE } from '../shared/mvt-classes'
import { pickOf } from '../shared/season'
import type { DetailGeometry } from '../shared/detail'
import { tintWhiteOnly, windy } from '../shared-scene/gouache'
import { waterBlocked, type WaterProbe } from '../v2/cell-placement'
import { hash01, rng } from '../v2/cell-flora'
import { boxDist, CLUSTER_MEAN, countFor, coverCaps, coverPriced, FLOWER_SECTOR_M, flowerReach, TUFT_SECTOR_M, tuftReach } from '../v2/cell-cover'
import { CELL_MAX_KIT, flowerHeads, kitDensityOf, kitGroundOf, KIT_MULT, NO_COVER_BIOMES, planVergeSteps, TEMPERATE_ROW } from '../v2/verge-kit'
import { mixHex } from '../shared/biome-look'
import { buildKit, createKitMat, vergeOff, type KitBuild } from './verge-kit'
import { planSkirtSteps } from '../v2/forest-skirt'
import { grovesOff } from './groves'
import type { CellId } from '../v2/cells'
import type { DistanceField } from '../v2/distance-field'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { CellData } from './cell-data'
import type { BuildCtx } from './cell-stream'
import type { BuildingsReuse } from './cell-buildings'
import type { GroundData } from './ground-sources'
import type { GroundLookHandle } from './ground-look'
import type { RiderRun } from './cell-extras'
import { rasterProbe, tileAffine } from './cell-vegetation'

export interface CoverMats {
  scree: THREE.Material
  flower: THREE.Material
  tuft: THREE.Material
  /** F1: the verge kit's flat-shaded material (shared) */
  kit: THREE.Material
  dispose(): void
}

export function createCoverMats(): CoverMats {
  // v1's amplitudes: tufts 0.3, flowers 0.15 (the height above the foot squared, a 0.58 m flower head moves a few centimetres)
  // L1: flat shaded like v1's toon(): every face takes its own normal, so the small plants read as cut paper, not smooth blobs
  const flower = windy(tintWhiteOnly(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: true })), 0.15, 'plant')
  const tuft = windy(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: true }), 0.3, 'plant')
  flower.userData.shared = true
  tuft.userData.shared = true
  const scree = new THREE.MeshLambertMaterial({ flatShading: true, side: THREE.DoubleSide })
  scree.userData.shared = true
  const kit = createKitMat()
  return {
    scree,
    flower,
    tuft,
    kit,
    dispose() {
      scree.dispose()
      flower.dispose()
      tuft.dispose()
      kit.dispose()
    },
  }
}

export interface CoverArgs {
  worker?: Pick<WorldV2Client, 'cover'>
  data: CellData
  cell: CellId
  ctx: BuildCtx
  runs: ReadonlyArray<RiderRun>
  field: DistanceField | null
  sampler: TerrainSampler
  water: WaterProbe | null
  reuse: BuildingsReuse | null
  geometry: DetailGeometry
  mats: CoverMats
  /** Share of the full density the ledger's grant pays for (mix.cover over the ask), 1 untouched */
  scale: number
  /** F1: the share of the kit's own price the grant pays for (1 untouched); the kit is paid before the flowers */
  kitScale?: number
  look?: GroundLookHandle
  ground?: { look: GroundLookHandle; data: GroundData }
}

/**
 * The share of the rider's verges that are open ground (flowers grow there), 0 to 1: sampled every 12 m along the runs at 3 and 9 m
 * off the road's edge, both sides, with the placement's own ground rule. The ledger asks for the cover this share of the way, so a
 * cell whose road runs through forest or a village does not hold back the trees for flowers that will not be laid (Alpe km 9: the
 * verges are wood and residential, and the full ask took 19k triangles off the trees)
 */
export function coverOpenShare(a: { data: CellData; cell: CellId; ctx: BuildCtx; runs: ReadonlyArray<RiderRun>; ground?: { data: GroundData } }): number {
  return coverShares(a).open
}

// Only a fraction of residential land is a garden. Bare map coverage
// allows a few beds by houses, never on a known built or wet pixel.
const gardenShare = (wc: number) => wc === 30 ? 0.25 : wc === 0 ? 0.12 : 0

const KIT_CODES = { water: GROUND_CODE.water, building: BUILDING_CODE, ice: GROUND_CODE.ice, rock: GROUND_CODE.rock, wood: GROUND_CODE.wood, residential: GROUND_CODE.residential }

/**
 * `open`: the flowers' share (above). `kit`: the verge kit's own eligible share (F1): everything but water, ice, building footprints
 * (the road, shoulders and the mown strip are kept clear by the placement itself), so forest, rock and village verges ask for a kit
 */
export function coverShares(a: { data: CellData; cell: CellId; ctx: BuildCtx; runs: ReadonlyArray<RiderRun>; ground?: { data: GroundData } }): { open: number; kit: number } {
  const uv = tileAffine(a.cell, a.ctx)
  const osmCode = rasterProbe(a.data, uv)
  const wcAt = a.ground ? (x: number, z: number) => a.ground!.data.landcoverAt(x, z) : () => 0
  let open = 0
  let kit = 0
  let all = 0
  for (const run of a.runs) {
    for (let s = 3; s < run.track.total; s += 12) {
      const p = trackAt(run.track, s)
      const [tx, tz] = tangentAt(run.track, s)
      for (const side of [-1, 1]) {
        for (const o of [3, 9]) {
          const x = p.x - tz * (run.half + o) * side
          const z = p.z + tx * (run.half + o) * side
          if (x < a.ctx.bounds.minX || x >= a.ctx.bounds.maxX || z < a.ctx.bounds.minZ || z >= a.ctx.bounds.maxZ) continue
          all++
          const osm = osmCode(x, z)
          const wc = osm === 0 || osm === GROUND_CODE.residential ? wcAt(x, z) : 0
          if (kitGroundOf(osm, wc, KIT_CODES)) kit++
          if (osm === GROUND_CODE.residential) {
            open += gardenShare(wc)
            continue
          }
          // Mapped rock spends the same cover grant on scree instead of flowers.
          if (osm === GROUND_CODE.water || osm === BUILDING_CODE || osm === GROUND_CODE.wood || osm === GROUND_CODE.ice) continue
          if (wc === 10 || wc === 50 || wc === 80 || wc === 70) continue
          open++
        }
      }
    }
  }
  return all > 0 ? { open: open / all, kit: kit / all } : { open: 0, kit: 0 }
}

export interface CellCoverInfo {
  flowers: number
  tufts: number
  /** F1: verge kit objects laid, and the triangles of their sectors (full mesh + low twin) */
  kit: number
  kitTris: number
  scree?: number
  /** F3: forest-skirt domes among the kit objects */
  skirt?: number
  sectors: number
  /** What the ledger is charged: the window of the run the rider sees at once (coverPriced) */
  tris: number
  /** Triangles actually laid */
  laid: number
  calls: number
  ms: number
}

export interface CellCover {
  group: THREE.Group
  info: CellCoverInfo
  /** Season / grids changed: re-tint and re-count the instances */
  repaint(look: GroundLookHandle): Steps<void>
  /** Camera moved: the share each sector draws. Returns the instances drawn */
  lod(camX: number, camZ: number): number
}

const STEM = new THREE.Color('#4a7a34')
const WHITE = new THREE.Color('#ffffff')
const LEAF_ROOT = new THREE.Color('#9c9b82')

/** A flower: a 0.55 m stem blade and a shallow petal fan, 4 triangles, open (seen from above and aside, the material is double sided) */
export function flowerGeometry(): THREE.BufferGeometry {
  const p: number[] = []
  const c: number[] = []
  const tri = (a: number[], b: number[], d: number[], col: THREE.Color) => {
    p.push(...a, ...b, ...d)
    for (let i = 0; i < 3; i++) c.push(col.r, col.g, col.b)
  }
  const heart = [0, 0.54, 0]
  tri([-0.018, 0, 0], [0.018, 0, 0], heart, STEM)
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI * 2 / 3
    const petal = (t: number) => [0.17 * Math.cos(t), 0.64, 0.17 * Math.sin(t)]
    tri(heart, petal(a - 0.88), petal(a + 0.88), WHITE)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3))
  g.computeVertexNormals()
  return g
}

/** A tuft: five narrow blades with a shaded base, tinted by the instance */
export function tuftGeometry(): THREE.BufferGeometry {
  const p: number[] = []
  const c: number[] = []
  for (let b = 0; b < 5; b++) {
    const a = b * 2.4
    const width = .024 + .007 * (b % 3)
    const dx = Math.cos(a) * width, dz = Math.sin(a) * width
    const x = Math.sin(a) * .057, z = -Math.cos(a) * .057
    p.push(x - dx, 0, z - dz, x + dx, 0, z + dz, x * 2.6 + .055, .23 + (b * 3 % 5) * .048, z * 2.6)
    for (let i = 0; i < 2; i++) c.push(LEAF_ROOT.r, LEAF_ROOT.g, LEAF_ROOT.b)
    c.push(1, .97, .78)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3))
  g.computeVertexNormals()
  return g
}

// Three tilted faces sunk into the terrain. Shares the flower instance
// budget, worker packing, sector culling and distance thinning.
export function screeGeometry() {
  const geo = new THREE.BufferGeometry()
  const a = [-1, -.24, -.43], b = [.28, -.16, .86], c = [.94, -.26, -.5], top = [-.15, .55, .1]
  geo.setAttribute('position', new THREE.Float32BufferAttribute([
    ...a, ...b, ...top, ...b, ...c, ...top, ...c, ...a, ...top,
  ], 3))
  geo.computeVertexNormals()
  geo.name = 'scree'
  return geo
}

interface Sector {
  mesh: THREE.InstancedMesh
  items: Item[]
  ranks: Float32Array
  kind: 'flowers' | 'tufts' | 'scree'
  box: [number, number, number, number]
  /** The season's share (0-1) */
  share: number
  cx: number
  cz: number
}

export function* buildCellCover(a: CoverArgs): Steps<CellCover> {
  const t00 = performance.now()
  const { data, cell, ctx, runs, field, sampler, water, reuse, geometry } = a
  const { bounds } = ctx
  const group = new THREE.Group()
  group.name = 'cover'
  const info: CellCoverInfo = { flowers: 0, tufts: 0, kit: 0, kitTris: 0, sectors: 0, tris: 0, laid: 0, calls: 0, ms: 0 }
  const sectors: Sector[] = []
  const lod = (): number => 0
  const runM = runs.reduce((s, r) => s + r.track.total, 0)
  const legacy = vergeOff()
  const caps = coverCaps(a.scale, runM, geometry.flowerDensity, geometry.treeDensity, legacy)
  const kitDensity = legacy ? 0 : kitDensityOf(geometry.flowerDensity) * Math.min(1, a.kitScale ?? 1)
  if (!runs.length || (caps.flowers < 1 && caps.tufts < 1 && !(kitDensity > 0))) {
    return { group, info, *repaint() {}, lod }
  }

  const uv = tileAffine(cell, ctx)
  const osmCode = rasterProbe(data, uv)
  const wcAt = a.ground ? (x: number, z: number) => a.ground!.data.landcoverAt(x, z) : () => 0
  const owns = (x: number, z: number) => {
    const [u, v] = uv(x, z)
    return u >= 0 && u < 1 && v >= 0 && v < 1 && x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ
  }
  const edge = (x: number, z: number) => (field ? field.at(x, z) : Infinity)
  const rc = reuse?.cc.rc ?? null
  const standing = reuse?.standing ?? null
  const groundY = (x: number, z: number) => sampler.heightAt(x, z)
  const offHouse = (x: number, z: number, pad: number) => {
    if (!standing) return true
    for (const h of standing.near({ cx: x, cz: z, w: 1, d: 1, ux: 1, uz: 0 } as never, pad)) {
      const dx = x - h.cx
      const dz = z - h.cz
      const lx = Math.abs(dx * h.ux + dz * h.uz) - h.w / 2
      const lz = Math.abs(-dx * h.uz + dz * h.ux) - h.d / 2
      if (Math.max(lx, lz) < pad) return false
    }
    return true
  }
  const inWater = (x: number, z: number) => !!water && waterBlocked(water, { cx: x, cz: z, w: 1, d: 1, ux: 1, uz: 0 } as never)
  /** Keep meadows separate from the small beds next to village houses. */
  const groundOk = (x: number, z: number, tuft: boolean): boolean => {
    const osm = osmCode(x, z)
    if (osm === GROUND_CODE.residential) return !tuft && gardenShare(wcAt(x, z)) > 0 && !offHouse(x, z, 9)
    if (osm === GROUND_CODE.water || osm === BUILDING_CODE || osm === GROUND_CODE.rock || osm === GROUND_CODE.wood || osm === GROUND_CODE.ice) return false
    const wc = osm === 0 ? wcAt(x, z) : 0
    if (wc === 10 || wc === 50 || wc === 80 || wc === 70) return false
    if (tuft) return osm === GROUND_CODE.grass || (osm === 0 && (wc === 0 || wc === 30 || wc === 40))
    return true
  }
  const steep = (x: number, z: number) => Math.hypot(groundY(x + 1.5, z) - groundY(x - 1.5, z), groundY(x, z + 1.5) - groundY(x, z - 1.5)) / 3 > 0.7

  const rnd = rng(Math.imul(cell.x, 2654435761) ^ Math.imul(cell.y, 40503) ^ 0x2c6b)
  const scree: Item[] = []
  const exposed = (x: number, z: number) => {
    if (legacy || !a.ground) return false
    const code = osmCode(x, z), wc = wcAt(x, z)
    const y = groundY(x, z)
    if (!Number.isFinite(y) || (code !== GROUND_CODE.rock && wc !== 60 && y < 1600)) return false
    return stoneExposure(code, wc, y, 1, ...ctx.proj.toLngLat(x, z)) > .5
  }
  const flowers: Item[] = []
  const tufts: Item[] = []
  let mark = performance.now()
  const slice = function* (): Steps<void> {
    if (performance.now() - mark > 1.5) {
      yield
      mark = performance.now()
    }
  }
  /** One item on the ground if it is clear; ground height under it */
  const clear = (x: number, z: number, minEdge: number, r: number): number | null => {
    if (!owns(x, z) || edge(x, z) < minEdge) return null
    const y = groundY(x, z)
    if (!Number.isFinite(y) || y > 2800) return null
    if (rc && rc.hitR(x, y - 0.3, y + 1, z, r) !== null) return null
    if (!offHouse(x, z, 0.6) || inWater(x, z)) return null
    return y
  }

  stepLabel.now = 'cover lay'
  const fPerM = Math.min(caps.flowers / runM, 99)
  const tPerM = Math.min(caps.tufts / runM, 99)
  for (const run of runs) {
    const L = run.track.total
    // Each run takes its share of the cap by length; clusters that land on forest, rock or a cliff are tried again (3x the count)
    const fRun = Math.min(caps.flowers, flowers.length + scree.length + Math.round(L * fPerM))
    const nClusters = Math.ceil((L * fPerM) / CLUSTER_MEAN) * 3
    for (let n = 0; n < nClusters && flowers.length + scree.length < fRun; n++) {
      yield* slice()
      const s = rnd() * L
      const side = rnd() < 0.5 ? -1 : 1
      // Concentrate colour just beyond the shoulder while retaining some outer patches.
      const off = run.half + 1.45 + Math.pow(rnd(), 2.8) * 10
      const p = trackAt(run.track, s)
      const [tx, tz] = tangentAt(run.track, s)
      const cx = p.x - tz * off * side
      const cz = p.z + tx * off * side
      if (!owns(cx, cz)) continue
      if (exposed(cx, cz)) {
        for (let j = 0; j < 9 && flowers.length + scree.length < fRun; j++) {
          const x = cx + (rnd() - .5) * 4, z = cz + (rnd() - .5) * 4
          const size = .05 + .36 * Math.pow(rnd(), 2.8)
          const y = clear(x, z, .92 + size, size)
          if (y === null || !exposed(x, z)) continue
          scree.push({ x, y, z, yaw: rnd() * 6.28, s: size, k: rnd(), rank: rnd() })
        }
        continue
      }
      if (!groundOk(cx, cz, false) || steep(cx, cz)) continue
      const garden = osmCode(cx, cz) === GROUND_CODE.residential
      if (garden && (off < run.half + 2.4 || rnd() > 0.35)) continue
      const k1 = rnd()
      const k2 = rnd()
      const nC = 5 + Math.floor(rnd() * 5)
      for (let q = 0; q < nC && flowers.length + scree.length < fRun; q++) {
        // Narrow tended beds follow the roadside, wild flowers spread freely.
        const u = (rnd() - 0.5) * 3, v = (rnd() - 0.5) * (garden ? 0.8 : 3)
        const x = cx + (garden ? tx * u - tz * v : u)
        const z = cz + (garden ? tz * u + tx * v : v)
        if (!groundOk(x, z, false) || exposed(x, z)) continue
        const y = clear(x, z, 1.2, 0.3)
        if (y === null) continue
        const sc = garden ? 0.62 + rnd() * 0.3 : 0.68 + rnd() * 0.6
        flowers.push({ x, y: y - 0.02, z, yaw: rnd() * 6.28, s: sc, k: rnd() < 0.7 ? k1 : k2, rank: rnd() })
      }
    }
    const tRun = tufts.length + Math.round(L * tPerM)
    for (let n = 0; n < Math.round(L * tPerM) * 3 && tufts.length < Math.min(tRun, caps.tufts); n++) {
      if (n % 8 === 0) yield* slice()
      const s = rnd() * L
      const side = rnd() < 0.5 ? -1 : 1
      const off = run.half + 0.9 + Math.pow(rnd(), 3) * 26
      const p = trackAt(run.track, s)
      const [tx, tz] = tangentAt(run.track, s)
      const x = p.x - tz * off * side
      const z = p.z + tx * off * side
      if (!owns(x, z) || !groundOk(x, z, true) || exposed(x, z)) continue
      const y = clear(x, z, 1.0, 0.4)
      if (y === null) continue
      const sc = 1 + rnd() * 1.1
      tufts.push({ x, y: y - 0.02, z, yaw: rnd() * 6.28, s: sc, k: rnd(), rank: hash01(x * 12.9898, z * 78.233) })
    }
  }
  info.scree = scree.length
  info.flowers = flowers.length
  info.tufts = tufts.length

  // F1 verge kit: boulders, scrub domes and a stone line in clusters, by the biome of the place
  let kit: KitBuild | null = null
  if (kitDensity > 0) {
    yield
    stepLabel.now = 'forest skirt'
    const lk = a.look ?? a.ground?.look
    // F3: the forest skirt (shrub domes at the foot of a wood that faces the rider's road) is laid first, out of the same item cap
    const skirt = grovesOff()
      ? []
      : yield* planSkirtSteps({
          runs,
          seed: (Math.imul(cell.x, 2246822519) ^ Math.imul(cell.y, 3266489917) ^ 0x5b17) >>> 0,
          density: kitDensity,
          probes: {
            owns,
            wood: (x, z) => {
              const osm = osmCode(x, z)
              return osm === GROUND_CODE.wood || (osm === 0 && wcAt(x, z) === 10)
            },
            open: (x, z) => {
              if (!offHouse(x, z, 3) || exposed(x, z)) return false
              const osm = osmCode(x, z)
              const g = kitGroundOf(osm, osm === 0 || osm === GROUND_CODE.residential ? wcAt(x, z) : 0, KIT_CODES)
              return g !== null && g !== KIT_MULT.built
            },
            clear: (x, z, minEdge, r) => clear(x, z, minEdge, r),
            steep,
            biomeAt: (x, z) => {
              if (!lk) return { a: 'temperate', b: null, t: 0 }
              const m = lk.mixAt(x, z)
              return { a: m.a, b: m.b, t: m.t }
            },
          },
        })
    yield
    stepLabel.now = 'verge clusters'
    const items = yield* planVergeSteps({
      runs,
      seed: (Math.imul(cell.x, 2654435761) ^ Math.imul(cell.y, 40503) ^ 0x7e91) >>> 0,
      density: kitDensity,
      maxItems: CELL_MAX_KIT - skirt.length,
      probes: {
        owns,
        ground: (x, z) => {
          const osm = osmCode(x, z)
          // Within 3 m of a house footprint it is garden wall and paving: the timid residential row
          if (exposed(x, z)) return null
          if (!offHouse(x, z, 3)) return KIT_MULT.built
          return kitGroundOf(osm, osm === 0 || osm === GROUND_CODE.residential ? wcAt(x, z) : 0, KIT_CODES)
        },
        clear: (x, z, minEdge, r) => clear(x, z, minEdge, r),
        steep,
        biomeAt: (x, z) => {
          if (!lk) return { a: 'temperate', b: null, t: 0 }
          const m = lk.mixAt(x, z)
          return { a: m.a, b: m.b, t: m.t }
        },
        shrub: (x, z) => osmCode(x, z) === 0 && wcAt(x, z) === 20,
      },
    })
    yield
    info.skirt = skirt.length
    items.push(...skirt)
    kit = yield* buildKit(items, a.mats.kit, lk)
    group.add(kit.group)
    info.kit = items.length
    info.kitTris = Math.round(kit.laid)
  }

  yield
  stepLabel.now = 'cover build'
  const flowerGeo = flowerGeometry()
  const tuftGeo = tuftGeometry()
  if (geometry.enhancedVegetation) {
    // Small flowers and secondary shoots peek through the windblown grass.
    flowerGeo.scale(.44, .68, .44)
    tuftGeo.scale(.62, .56, .62)
  }
  flowerGeo.name = 'flowers'
  tuftGeo.name = 'plants'
  function* lay(items: Item[], kind: Sector['kind'], size: number, geo: THREE.BufferGeometry, mat: THREE.Material, perTris: number): Steps<void> {
    if (!items.length) return
    stepLabel.now = 'cover dispatch'
    const job = items.length >= 128 ? a.worker?.cover?.(items, size) : null
    const { matrices, offsets, order } = (yield* wait(job)) ?? packCover(plantBuffer(items), size)
    yield
    stepLabel.now = 'cover instances'
    geo.computeBoundingSphere()
    const reach = geo.boundingSphere!.center.length() + geo.boundingSphere!.radius
    for (let sector = 1; sector < offsets.length; sector++) {
      yield* slice()
      stepLabel.now = 'cover instances'
      const start = offsets[sector - 1], end = offsets[sector]
      const list: Item[] = []
      const mesh = new THREE.InstancedMesh(geo, mat, end - start)
      mesh.instanceMatrix.array.set(matrices.subarray(start * 16, end * 16))
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3 * (end - start)).fill(1), 3)
      const bounds = new THREE.Box3()
      const pos = new THREE.Vector3()
      let margin = 0
      mesh.userData.kind = geo.name
      mesh.userData.caster = false
      let x0 = Infinity
      let x1 = -Infinity
      let z0 = Infinity
      let z1 = -Infinity
      for (let i = start; i < end; i++) {
        if ((i - start) % 64 === 63) yield* slice()
        const it = items[order[i]]
        list.push(it)
        margin = Math.max(margin, reach * it.s)
        bounds.expandByPoint(pos.set(it.x, it.y, it.z))
        x0 = Math.min(x0, it.x)
        x1 = Math.max(x1, it.x)
        z0 = Math.min(z0, it.z)
        z1 = Math.max(z1, it.z)
      }
      mesh.instanceMatrix.needsUpdate = true
      mesh.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere())
      mesh.boundingSphere.radius += margin + .31
      mesh.count = 0
      mesh.visible = false
      group.add(mesh)
      sectors.push({ mesh, items: list, ranks: Float32Array.from(list, (it) => it.rank), kind, box: [x0, x1, z0, z1], share: 1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 })
      info.tris += list.length * perTris
    }
  }
  if (scree.length) yield* lay(scree, 'scree', FLOWER_SECTOR_M, screeGeometry(), a.mats.scree, 3)
  yield* lay(flowers, 'flowers', FLOWER_SECTOR_M, flowerGeo, a.mats.flower, 4)
  yield
  yield* lay(tufts, 'tufts', TUFT_SECTOR_M, tuftGeo, a.mats.tuft, 5)
  info.laid = Math.round(info.tris)
  info.tris = coverPriced(flowers.length + scree.length, tufts.length, runM, info.kitTris)
  info.sectors = sectors.length + (kit ? kit.sectors.length : 0)
  info.calls = info.sectors
  info.ms = performance.now() - t00

  const C = new THREE.Color()
  const cream = new THREE.Color('#ffedb9'), groundInk = new THREE.Color()
  function* paint(sec: Sector, look: GroundLookHandle): Steps<void> {
    yield* slice()
    const mid = look.lookAt(sec.cx, sec.cz)
    // F1: the verge flowers take their heads from the biome row (muted, clustered), the Canary lava none at all
    const bm = legacy ? null : look.mixAt(sec.cx, sec.cz)
    const none = !!bm && NO_COVER_BIOMES.has(bm.a) && bm.t < 0.5
    const heads = bm && bm.a !== 'temperate' ? flowerHeads(bm.a) : null
    sec.share = sec.kind === 'scree' ? 1 : none ? 0 : Math.max(0, Math.min(1, sec.kind === 'flowers' ? mid.flowers.density : (mid.tuftShare ?? 1)))
    const mesh = sec.mesh
    for (let i = 0; i < sec.items.length; i++) {
      if (i && i % 32 === 0) yield* slice()
      const it = sec.items[i]
      const lk = look.lookAt(it.x, it.z)
      if (sec.kind === 'scree') {
        const [lng, lat] = ctx.proj.toLngLat(it.x, it.z)
        const tint = rockTintAt(lng, lat, it.y, rockAt(lng, lat))
        if (tint) C.set(tint.scree)
        else C.copy(look.groundLookAt(it.x, it.z).rock ?? defaultStone)
        C.multiplyScalar(.32 + it.k * .5)
        const snowLine = look.snowLineAt(it.x, it.z, 0)
        C.lerp(WHITE, THREE.MathUtils.smoothstep(it.y, snowLine - 40, snowLine + 60) * .74)
      } else if (sec.kind === 'flowers') {
        if (legacy) C.set(pickOf(lk.flowers.species, it.k))
        // Keep a little cream in the seasonal colours outside the regional palettes.
        else if (heads) C.set(heads[Math.min(heads.length - 1, Math.floor(it.k * heads.length))])
        else C.set(mixHex(pickOf(lk.flowers.species, it.k), TEMPERATE_ROW.scree, 0.2))
        if (geometry.enhancedVegetation) C.lerp(cream, .29)
      } else {
        C.set(pickOf(lk.tufts, it.k))
        if (geometry.enhancedVegetation) C.lerp(groundInk.set(lk.grass.low), .55)
      }
      mesh.setColorAt(i, C)
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }
  const first = a.look ?? a.ground?.look
  if (first) {
    stepLabel.now = 'cover paint'
    for (const sec of sectors) yield* paint(sec, first)
  }
  let camX = Infinity
  let camZ = Infinity
  const apply = (sec: Sector): number => {
    const d = boxDist(sec.box[0], sec.box[1], sec.box[2], sec.box[3], camX, camZ)
    const n = countFor(sec.ranks, sec.share * (sec.kind === 'tufts' ? tuftReach(d) : flowerReach(d)))
    sec.mesh.count = n
    sec.mesh.visible = n > 0
    return n
  }
  return {
    group,
    info,
    *repaint(look) {
      if (kit) yield* kit.repaint(look)
      mark = performance.now()
      for (const sec of sectors) {
        yield* paint(sec, look)
        apply(sec)
      }
    },
    lod(x, z) {
      camX = x
      camZ = z
      let n = 0
      for (const sec of sectors) n += apply(sec)
      if (kit) kit.lod(x, z)
      return n
    },
  }
}

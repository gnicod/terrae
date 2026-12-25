// World v2 cell builder (job J5): the real ground and roads of one cell.
//
//   R0  conforming terrain (lib/world-v2/cell-terrain.ts: border + world lattice 40 m + rows across every road),
//       a crowned strip for every way (cell-road-mesh.ts), tinted from the vector tile's landcover
//   R1  the same terrain on an 80 m lattice (rows only within 60 m of the border, so roads crossing an R0
//       border are flat on both sides), roads painted into the ground from a 5 m distance raster
//
// A build is a generator (CellStream's Slicer): wait for the cell's data, profile the roads (J4), plan the
// terrain in the world-v2 worker (job `tri`), then heights, normals, colours, geometry and the strips in
// pieces of at most ~6 ms. Per-cell state for the dev hooks lives in group.userData.
import { lanesFrom } from '../v2/traffic-runs'
import * as THREE from 'three'
import { sampleGeometry } from './shader-warm'
import { pause, stepLabel, wait, type Steps } from '../shared/steps'
import { tileFraction } from '../shared/tiles'
import { cellBorder, heightWithRoads, latticeFor, R1_BAND_M, STRIP_HALF_M, borderNormals, terrainNormals, terrainPositions, VERTEX_BANK, VERTEX_SHORE, type HeightSource, type RoadHit, type TerrainLine, type TerrainPlan, type TerrainPlanInput } from '../v2/cell-terrain'
import { DistanceField, type DistanceFieldData } from '../v2/distance-field'
import type { NetLine } from '../v2/road-network'
import type { Ring } from '../v2/cell-plan'
import type { CellId } from '../v2/cells'
import { ASPHALT } from '../shared/roads'
import { BUILDING_CODE, GROUND_CODE } from '../shared/mvt-classes'
import { WaterRegistry } from '../v2/water-registry'
import { bridgeOverWater } from '../v2/water-bridges'
import { makeWaterV2, isWaterV2 } from './water-v2'
import { beachWeights, prepareWater, waterGeometry, SHORE_CLEAR_M, type CellWater } from './cell-water'
import { RIVERBED_CODE, SHORE_CODE } from '../shared-scene/world-chunk'
import { mottle } from '../v2/water-paint'
import { RASTER_PX } from '../shared-scene/mvt-decode'
import type { BuildCtx, CellBuilder } from './cell-stream'
import type { CellData, CellDataStore } from './cell-data'
import type { WorldV2Client } from './world-v2-client'
import { indexGroundMesh } from './ground-heights'
import { buildRoadMesh, createRoadMaterial, type RideDeck } from './cell-road-mesh'
import { appendToBuildings, buildCellBuildings, CELL_TRIS, nearBuildingsWant, createHouseMaterial, type BuildingsEnv, type BuildingsReuse, type CellBuildingsInfo } from './cell-buildings'
import { CellClearance } from '../v2/cell-placement'
import { TerrainSampler } from '../v2/terrain-sampler'
import { CONFORM_UNDER_M } from '../v2/terrain-conform'
import { splitForCulling } from './cull-split'
import { sectorizeMesh } from './dressing-sectors'
import { SECTOR_M } from '../v2/sectors'
import { fitTerrain, NEAR_ROUTE_PITCH_M, REFINE_ROUTE_M, terrainFloor } from '../v2/terrain-fit'
import { addTerrainAO, valleyAOSteps } from '../shared-scene/baked-ao'
import { contactAOSteps, POOL_CROWN_DEPTH, POOL_CROWN_K, POOL_WALL_DEPTH, POOL_WALL_M, type PoolDisc, type PoolRect } from './contact-ao'
import { poolsOn } from './l2-switches'
import { SPECIES } from '../shared/trees'
import type { GroundData } from './ground-sources'
import type { GroundLookHandle } from './ground-look'
import { stoneAttribute, stonePainter } from './exposed-stone'
import { rasterProbe, tileAffine, buildCellVegetation, forestAsk, nearTreesWant, woodScale, CARD_TRIS, CARDS_R0, FULL_TREE_TRIS, TREES_FULL_R0, type CellVegetationInfo, type VegetationResult } from './cell-vegetation'
import { createTreeMats, type TreeMats } from './cell-trees'
import { shadeTerrain } from './terrain-look'
import { followMorph, morphAttributes, outgoingTerrain, withGeomorph, type CellMorph } from './geomorph'
import { mownSteps } from '../v2/mown-band'
import { GEOMETRY, type DetailGeometry } from '../shared/detail'
import { buildCellLife, type CellLifeInfo, type LifeArgs } from './cell-life'
import { buildCellCover, coverShares, createCoverMats, type CellCover, type CoverMats } from './cell-cover'
import { coverWant, COVER_WINDOW_M } from '../v2/cell-cover'
import { coverSplit, kitDensityOf, KIT_TRIS_PER_M } from '../v2/verge-kit'
import { vergeOff } from './verge-kit'
import { SKIRT_TRIS_PER_M } from '../v2/forest-skirt'
import { grovesOff } from './groves'
import { hillsideCards, mountainCards } from './hillside'
import { linesCapFor } from '../v2/field-lines'
import { linesOff } from './cell-lines'
import { bankPitchFor, planBankPoints } from '../v2/cell-banks'
import { keepBank, terrainDietSteps } from '../v2/terrain-diet'
import { popOff } from '../v2/diet'
import { engineDebug } from '../engine/debug'
import { bankPaintSteps, banksOff, paintBank, type BankPaint } from './cell-banks'
import { mountainPaintSteps, paintHollowSnow, type MountainPaint } from './mountain-paint'
import { mountOff } from './mountain-look'
import { buildCellEpic, createEpicMats, STRIPS_FROM_DENSITY, type CellEpic, type CellEpicInfo, type EpicMats } from './cell-epic'
import { buildCellFields, createFieldMats, type CellFields, type CellFieldsInfo, type FieldMats } from './cell-fields'
import { LIFE_KIT } from '../shared-scene/life-scene'
import { meshTris } from './tri-count'
import type { BudgetLedger, CellBudget } from '../v2/cell-budget'
import { cellKey } from '../v2/cells'
import { urbanGround } from './far-urban'
import { adoptMaterial } from './v2-look'
import { buildParcelGrid, PARCEL_STEP_M, PARCEL_STEP_R1_M, type ParcelGrid } from '../v2/field-patchwork'
import { createParcelRaster, withParcels, type ParcelRaster } from './parcel-material'
import { cutTubeOpenings } from './tube-opening'
import { buildCellStructures, EMPTY_PLAN, planStructures, type CellStructuresInfo, type StructurePlan } from './cell-structures'
import { buildCellExtras, createExtrasMats, disposeExtrasMats, extrasWant, furnitureWant, nearFeaturesWant, riderRuns, runMetres, DEFAULT_ALLOW, type CellExtrasInfo, type LateExtras, type RiderRun, type SnowHandle } from './cell-extras'
import type { ExtrasData } from './extras-data'
import type { ProfileClass } from '../v2/road-profile'

/** Road line gathering reaches this far beyond the cell (a bank is up to 44 m, rows 40 m) */
const LINES_GROW_M = 50
/** A road this far (by the distance raster) cannot pull the ground: skip the nearest-road query */
const DF_REJECT_M = 56
/** Nearest-road search radius for a border vertex, metres */
const NEAR_M = 48
/** J13b seams: a border vertex reads the roads within NEAR_M, a strip end the road at the edge: what moves there matters */
const DRIFT_BAND_M = NEAR_M + 2
const PIECE_MS = 6
/** P3: within this distance of our route the ground takes no scree band (v1 world-chunk nyAt: banks beside the road stay grass) */
const SCREE_FREE_M = 40
const SCREE_FREE_NY = 0.93
/** ... unless the face is a real cut (slope normal's up component under this) */
const CUT_FACE_NY = 0.62
/** An R0 cell waits this long for the ground grids of its z10 cells (then paints without and repaints when they land) */
const GROUND_WAIT_MS = 3500

// Terrain tint without a ground look (tests, the far-less builder): a neutral meadow, rock, sand and snow. The world
// passes the J10 ground look (ground-look.ts), which paints with the v1 palette by season, biome, crop and landcover
const LOW = new THREE.Color('#5e8f3d')
const HIGH = new THREE.Color('#7b9a55')
const FLOOR = new THREE.Color('#44743a')
const FARM = [new THREE.Color('#a9b45f'), new THREE.Color('#8fa850'), new THREE.Color('#c2b36a'), new THREE.Color('#7e9b4a')]
const ROCK = new THREE.Color('#8b8680')
const SAND = new THREE.Color('#d6c79a')
const SNOW = new THREE.Color('#f2f4f7')
const RESIDENTIAL = new THREE.Color('#9aa58a')
const WATER = new THREE.Color('#5d8fb0')
const ASPHALT_COLOUR = new THREE.Color(ASPHALT)
const TMP = new THREE.Color()

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Ground colour of a terrain vertex: altitude, landcover code, slope */
export function groundColour(out: THREE.Color, alt: number, ny: number, code: number, x: number, z: number): THREE.Color {
  out.copy(LOW).lerp(HIGH, Math.max(0, Math.min(1, (alt - 800) / 1200)))
  if (code === GROUND_CODE.farmland) {
    const a = 0.45
    const u = x * Math.cos(a) + z * Math.sin(a)
    const w = -x * Math.sin(a) + z * Math.cos(a)
    const cell = Math.floor(u / 46) * 7 + Math.floor(w / 150) * 13
    out.copy(FARM[((cell % 4) + 4) % 4])
  } else if (code === GROUND_CODE.wood) out.lerp(FLOOR, 0.8)
  else if (code === BUILDING_CODE || code === GROUND_CODE.residential) out.lerp(RESIDENTIAL, code === BUILDING_CODE ? 0.55 : 0.28)
  else if (code === GROUND_CODE.rock) out.lerp(ROCK, 0.65)
  else if (code === GROUND_CODE.sand) out.copy(SAND)
  else if (code === GROUND_CODE.ice) out.copy(SNOW)
  else if (code === GROUND_CODE.water) out.copy(WATER)
  // Steep ground is bare rock, the snow line whitens the high ground
  out.lerp(ROCK, 0.85 * smooth(0.9, 0.7, ny))
  out.lerp(SNOW, smooth(2200, 2600, alt) * smooth(0.6, 0.9, ny))
  return out
}

/** L1: the ground's fine speckle starts at the medium tier (patches are on every tier) */
const hasSpeckle = (g: DetailGeometry): boolean => g.terrainDensity >= GEOMETRY.medium.terrainDensity

/** The terrain material painted with roads from a distance raster (R1): asphalt mixed in where the raster says road */
function paintedTerrainMaterial(field: DistanceFieldData, strata: boolean, speckle: boolean, enhanced = false): { material: THREE.MeshLambertMaterial; texture: THREE.DataTexture } {
  const { nx, nz, cell, d } = field
  const bytes = new Uint8Array(nx * nz)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(255 * Math.max(0, Math.min(1, 0.5 - d[i] / cell)))
  const texture = new THREE.DataTexture(bytes, nx, nz, THREE.RedFormat, THREE.UnsignedByteType)
  texture.unpackAlignment = 1
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true
  const material = new THREE.MeshLambertMaterial({ vertexColors: true })
  material.onBeforeCompile = (sh) => {
    sh.uniforms.paintTex = { value: texture }
    sh.uniforms.paintOrigin = { value: new THREE.Vector2(field.bounds.minX, field.bounds.minZ) }
    sh.uniforms.paintCell = { value: cell }
    sh.uniforms.paintN = { value: new THREE.Vector2(nx, nz) }
    sh.uniforms.paintColour = { value: ASPHALT_COLOUR }
    sh.vertexShader = 'varying vec2 vPaintXZ;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvPaintXZ = position.xz;')
    sh.fragmentShader =
      'varying vec2 vPaintXZ;\nfloat rpFacet = 0.0;\n#define RP_FACET rpFacet\nuniform sampler2D paintTex;\nuniform vec2 paintOrigin;\nuniform float paintCell;\nuniform vec2 paintN;\nuniform vec3 paintColour;\n' +
      sh.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n{ vec2 puv = ((vPaintXZ - paintOrigin) / paintCell + 0.5) / paintN; float pa = texture2D(paintTex, puv).r; diffuseColor.rgb = mix(diffuseColor.rgb, paintColour, pa); rpFacet = pa; }',
      )
  }
  material.customProgramCacheKey = () => 'v2-paint'
  // LV3: the town ground from the near map (far cities on)
  return { material: urbanGround(shadeTerrain(material, strata, speckle, enhanced)), texture }
}

/** A promise that stops being waited for after ms (the work goes on) */
function raceMs(p: Promise<unknown>, ms: number): Promise<unknown> {
  let timer = 0
  return Promise.race([p, new Promise((res) => { timer = window.setTimeout(res, ms) })]).finally(() => window.clearTimeout(timer))
}

interface Shared {
  terrain: THREE.MeshLambertMaterial
  road: THREE.MeshLambertMaterial
  water: THREE.ShaderMaterial
  house: THREE.MeshLambertMaterial
}

/** What a cell's water cost and where it came from (group.userData.water) */
export interface CellWaterInfo {
  source: CellWater['source']
  bodies: number
  /** The still bodies' levels (m), in order */
  levels: number[]
  rivers: number
  /** Main thread ms of the prepare + surface pieces (the wait for nothing: no worker job) */
  ms: number
  /** ms by phase (dev: where the water time goes) */
  by: Record<string, number>
  /** The longest single piece of the water steps, ms, and the step it ended in */
  maxPieceMs?: number
  maxPieceAt?: string
  tris: number
  calls: number
  /** P9: colour classes of the cell's bodies and rivers (class id -> count) and the intermittent water left to the dry bed */
  classes?: Record<string, number>
  dryBeds?: number
  /** S3: the reflection vertices (strength over 0.05), the shore samples with a rise and the beach strip quads */
  paint?: { refl: number; band: number; beachQuads: number }
}

/** Time the work a step generator does itself (not the time it is parked), forwarding what it is sent */
function* timed<T>(g: Steps<T>, acc: { ms: number; by: Record<string, number>; max?: number; maxAt?: string }): Steps<T> {
  let sent: unknown
  for (;;) {
    const t = performance.now()
    const r = g.next(sent)
    const dt = performance.now() - t
    acc.ms += dt
    acc.by[stepLabel.now] = (acc.by[stepLabel.now] ?? 0) + dt
    if (acc.max !== undefined && dt > acc.max) {
      acc.max = dt
      acc.maxAt = stepLabel.now
    }
    if (r.done) return r.value
    sent = yield r.value
  }
}

/** The ways an R1 cell profiles: those with a vertex near its border (the rows and border heights need them) */
export function nearBorder(w: { x: ArrayLike<number>; z: ArrayLike<number> }, b: BuildCtx['bounds'], band = R1_BAND_M + 40): boolean {
  for (let i = 0; i < w.x.length; i++) {
    const x = w.x[i]
    const z = w.z[i]
    if (x < b.minX - 50 || x > b.maxX + 50 || z < b.minZ - 50 || z > b.maxZ + 50) continue
    if (Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z) <= band) return true
  }
  return false
}

export interface CellTerrainInfo {
  /** Border vertices: x z pairs and their heights, for the seam probe */
  borderXZ: Float64Array
  borderY: Float32Array
  tris: number
  verts: number
  planMs: number
  /** S2b: vertices by kind (border, lattice, row, shore, refine, bank: cell-terrain.ts VERTEX_*) */
  kinds?: number[]
  /** Dev: what the border height is made of at a point (dem, the carved dem, the nearest road) */
  probe?: (x: number, z: number) => string
}

/** What a cell keeps to repaint its ground colours when the season or the ground grids change (group.userData.repaint) */
export interface CellRepaint {
  /** The ground look's stamp the colours were last written at */
  stamp: number
  /** Rewrite the colours in pieces */
  run(): Steps<void>
}

export interface CellBuilderHandle {
  build: CellBuilder
  shaderSamples(): readonly THREE.Mesh[]
  dispose(): void
  /** The session's water levels (one per body) and the cost of the last cell's water */
  water: { registry: WaterRegistry; lastMs: number }
  /** S3: the shared water material (create-world-v2.ts feeds it the light and the air's sea) */
  waterMaterial: THREE.ShaderMaterial
}

/**
 * J13b: is a line far from the route (no sample within REFINE_ROUTE_M)? Asked on a WORLD-anchored grid of NEAR_ROUTE_PITCH_M kept per
 * route function, so the two cells a way crosses give it the same answer (its strip is cut at the border: both halves alike)
 */
const farMemo = new WeakMap<object, Map<number, boolean>>()
export function lineIsFar(sx: ArrayLike<number>, sz: ArrayLike<number>, routeDist: (x: number, z: number, maxR: number) => number): boolean {
  let memo = farMemo.get(routeDist)
  if (!memo) farMemo.set(routeDist, (memo = new Map()))
  for (let i = 0; i < sx.length; i++) {
    const gi = Math.floor(sx[i] / NEAR_ROUTE_PITCH_M)
    const gj = Math.floor(sz[i] / NEAR_ROUTE_PITCH_M)
    const k = gi * 1048576 + gj
    let near = memo.get(k)
    if (near === undefined) {
      // The square's centre, with half its diagonal of slack so a sample anywhere in it is covered
      near = routeDist((gi + 0.5) * NEAR_ROUTE_PITCH_M, (gj + 0.5) * NEAR_ROUTE_PITCH_M, REFINE_ROUTE_M + NEAR_ROUTE_PITCH_M) <= REFINE_ROUTE_M + NEAR_ROUTE_PITCH_M
      memo.set(k, near)
    }
    if (near) return false
  }
  return true
}

/** The dense-cell rule's hooks (J11b): the world's ledger, and how far a point is from the route (Infinity beyond maxR) */
export interface CellBudgetWiring {
  ledger: BudgetLedger
  routeDist: (x: number, z: number, maxR: number) => number
  /** The route's own polylines inside the bounds where no drawn road carries it (J13b: verge trees follow them) */
  /** P13a: the route's track and index (the rails' level-crossing signals) */
  route?: () => RideDeck | null
  routeGaps?: (b: { minX: number; maxX: number; minZ: number; maxZ: number }) => Array<{ sx: number[]; sz: number[]; cls?: ProfileClass }>
}

/** The first R1 cells appear well after take-off. Prepare the real road
 * and parcel material chains with single-texel inputs. The stand-ins never
 * enter the scene or upload textures and are only made for parallel GL. */
export function roadPaintSamples(geometry: DetailGeometry, parcels: boolean) {
  const bounds = { minX: 0, minZ: 0, maxX: 5, maxZ: 5 }
  const field = { bounds, cell: 5, nx: 1, nz: 1, d: new Float32Array(1) }
  const shape = sampleGeometry(true)
  const textures: THREE.Texture[] = []
  const meshes = (parcels ? [false, true] : [false]).map(farm => {
    const { material, texture } = paintedTerrainMaterial(field, geometry.strata, hasSpeckle(geometry), geometry.enhancedVegetation)
    textures.push(texture)
    if (farm) {
      const parcel = createParcelRaster({ nx: 1, nz: 1, minX: 0, minZ: 0, step: PARCEL_STEP_R1_M })
      textures.push(parcel.texture)
      withParcels(material, parcel)
    }
    adoptMaterial(material)
    const mesh = new THREE.Mesh(shape, material)
    mesh.receiveShadow = true
    return mesh
  })
  return {
    meshes,
    dispose() {
      for (const mesh of meshes) mesh.material.dispose()
      for (const t of textures) t.dispose()
      shape.dispose()
    },
  }
}

/** J12: the session's extras feeds, and whether the detail tier is lean (shorter reaches, fewer rails and posts) */
export interface CellExtrasWiring {
  detailWalls?: boolean
  data: ExtrasData
  lean?: boolean
}

/** Rough triangle demand of an R0 cell's trees, life and fields at full J11 caps (what a sparse cell leaves unused is given to the dense ones) */
const LIFE_WANT = 3000
const FIELDS_WANT = 1500
const BLD_PER_FOOTPRINT = 100

export function createCellBuilder(store: CellDataStore, worker: WorldV2Client, opts: { conform?: boolean; refine?: boolean; sunDir?: THREE.Vector3; water?: boolean; buildings?: boolean; buildingsEnv?: BuildingsEnv; ground?: { look: GroundLookHandle; data: GroundData }; trees?: boolean; geometry?: DetailGeometry; budget?: CellBudgetWiring; extras?: CellExtrasWiring; route?: () => LifeArgs['route']; outgoing?: (cell: CellId) => THREE.Group | null } = {}): CellBuilderHandle {
  const shared: Shared = {
    terrain: urbanGround(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), (opts.geometry ?? GEOMETRY.low).strata, hasSpeckle(opts.geometry ?? GEOMETRY.low), opts.geometry?.enhancedVegetation)),
    road: createRoadMaterial(),
    water: makeWaterV2(opts.sunDir),
    house: createHouseMaterial(),
  }
  shared.terrain.userData.shared = true
  // GP3 (EngineDebug.geomorph): the R0 terrain's material eases from the R1 surface it replaces (geomorph.ts), made on first use
  let morphTerrain: THREE.MeshLambertMaterial | null = null
  let morphRoad: THREE.MeshLambertMaterial | null = null
  const morphRoadMaterial = (): THREE.MeshLambertMaterial => {
    if (!morphRoad) {
      morphRoad = withGeomorph(createRoadMaterial())
      morphRoad.userData.shared = true
    }
    return morphRoad
  }
  const morphMaterial = (): THREE.MeshLambertMaterial => {
    if (!morphTerrain) {
      morphTerrain = withGeomorph(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), geometry.strata, hasSpeckle(geometry), geometry.enhancedVegetation))
      morphTerrain.userData.shared = true
    }
    return morphTerrain
  }
  shared.water.userData.shared = true
  const geometry = opts.geometry ?? GEOMETRY.low
  const epicFoliage = geometry.enhancedVegetation === true
  const treeMats: TreeMats | null = opts.trees === false ? null : createTreeMats(epicFoliage)
  // The life of the cells: one animated material for all (the animation runs in its vertex shader)
  const lifeMat: THREE.Material | null = opts.trees === false ? null : LIFE_KIT.lifeMaterial((p) => new THREE.MeshLambertMaterial(p))
  if (lifeMat) lifeMat.userData.shared = true
  const fieldMats: FieldMats | null = opts.trees === false ? null : createFieldMats()
  const coverMats: CoverMats | null = opts.trees === false ? null : createCoverMats()
  // P13b: v1's Epic rocks, grass tufts and crop strips (nothing is made on a tier without them)
  const epicMats: EpicMats | null = opts.trees === false || !(geometry.rocks || geometry.grassDensity > 0 || geometry.treeDensity >= STRIPS_FROM_DENSITY) ? null : createEpicMats(treeMats?.canopy?.map)
  const extrasMats = opts.extras ? createExtrasMats() : null
  // Keep the program references alive between streaming cells. Otherwise
  // releasing the last road tile also evicts its compiled program.
  let samples: ReturnType<typeof roadPaintSamples> | undefined
  const registry = new WaterRegistry()
  const waterState = { registry, lastMs: 0 }
  let filtered: unknown = null

  function* build(cell: CellId, ring: Ring, ctx: BuildCtx): Steps<THREE.Group> {
    const { bounds } = ctx
    const group = new THREE.Group()
    const data: CellData = yield* wait(store.ensure(cell, ring))
    group.userData.cellData = data
    // The extras feed starts now (it is a network fetch): the cell's features attach late if it has not landed by their step
    if (ring === 0 && opts.extras) void opts.extras.data.ensureNear(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ).catch(() => undefined)
    let snowHandle: SnowHandle | null = null
    const net = data.network
    net.addWays(data.graph.ways)
    // Water first: roads over it become bridges when they are profiled (the filter reads the registry)
    if (filtered !== net) {
      filtered = net
      net.setProfileFilter(
        (x, z, p) => {
          let minX = Infinity
          let minZ = Infinity
          let maxX = -Infinity
          let maxZ = -Infinity
          for (let i = 0; i < x.length; i++) {
            if (x[i] < minX) minX = x[i]
            if (x[i] > maxX) maxX = x[i]
            if (z[i] < minZ) minZ = z[i]
            if (z[i] > maxZ) maxZ = z[i]
          }
          return registry.anyWaterIn(minX - 4, minZ - 4, maxX + 4, maxZ + 4) ? bridgeOverWater(x, z, p, (px, pz) => {
          const w = registry.waterAt(px, pz)
          // P9: a seasonal (intermittent) stream is drawn but a road fords it: no deck, no lifted run
          return w && w.eph ? null : w
        }) : p
        },
        () => registry.version,
      )
    }
    const wacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
    const cw: CellWater | null = opts.water === false ? null : yield* timed(prepareWater(data, cell, bounds, { proj: ctx.proj, registry, dryBedAt: opts.ground ? (x, z) => !!opts.ground!.look.groundLookAt(x, z).dryBeds : undefined }), wacc)
    // P11: the ambient soundscape reads the cell's lake, sea and river shores off it
    group.userData.cellWater = cw
    // Roads: R0 profiles every way of the slice, R1 only those near its border
    // GP2 (EngineDebug.farCarve): an R1 cell profiles and carves every road too, so the near detail swapping in later does not cut the hill
    const carveAll = ring === 0 || engineDebug().farCarve
    const ways = carveAll ? data.graph.ways : data.graph.ways.filter((w) => nearBorder(w, bounds))
    yield
    stepLabel.now = 'road profiles'
    yield* net.ensureProfilesSteps({ dem: data.dem, graph: { ways }, bounds })
    // A neighbour may have learnt of water after these ways were profiled
    stepLabel.now = 'water refilter'
    yield* timed(net.refilterSteps(ways.map((w) => w.id)), wacc)
    stepLabel.now = 'road field'
    const fieldData: DistanceFieldData | null = data.graph.ways.length ? yield* wait(net.distanceField(bounds, ring === 0 ? undefined : 5)) : null
    const field = fieldData ? new DistanceField(fieldData) : null
    group.userData.field = field

    stepLabel.now = 'road lines'
    const lines = net.linesNear(bounds, LINES_GROW_M, carveAll ? undefined : (_cls, e) => nearBorder(e.way, bounds))
    // J13b seams: the roads the border was made of, so the world can tell when a neighbour's junctions moved them (roadDrift)
    // Keep an exact reference to the drawn profiles in diagnostic mode.
    // Nearby cells can update the network after this terrain has baked.
    if (engineDebug().hooks && ring === 0) group.userData.drawnLines = lines
    const borderRoads = net.borderSnapshot(bounds, DRIFT_BAND_M)
    // ... and the water near it (the carve reads the session's water): a changed signature is a drift of Infinity
    if (ring === 0) {
      let checked = net.version
      let px = NaN, pz = NaN
      group.userData.movedNear = (x: number, z: number): boolean => {
        if (checked === net.version && Math.abs(px - x) < 40 && Math.abs(pz - z) < 40) return false
        checked = net.version
        px = x
        pz = z
        return net.movedNear(borderRoads, bounds, x, z, 220)
      }
    }
    let seen = ''
    let last = 0
    group.userData.waterStale = (): boolean => cw?.stale() ?? false
    group.userData.roadDrift = (): number => {
      const v = `${net.version}/${registry.version}`
      if (v === seen) return last
      seen = v
      last = Math.max(net.drift(borderRoads, bounds, DRIFT_BAND_M), cw?.stale() ? Infinity : 0)
      return last
    }
    // J13b: an R0 line that never comes within REFINE_ROUTE_M of the route is far (fewer rows, cell-terrain.ts TerrainLine.far)
    const routeDist = ring === 0 ? opts.budget?.routeDist : undefined
    const farWays = new Set<number>()
    yield
    stepLabel.now = 'terrain road distance'
    if (routeDist) {
      for (let i = 0; i < lines.length; i++) {
        if (i && i % 16 === 0) yield
        const l = lines[i]
        if (lineIsFar(l.sx, l.sz, routeDist)) farWays.add(l.wayId)
      }
    }
    const terrainLines: TerrainLine[] = lines.map((l) => ({ cls: l.cls, x: l.x, z: l.z, sx: l.sx, sz: l.sz, bench: l.bench, y: l.profile.y, far: farWays.has(l.wayId) }))
    const input: TerrainPlanInput = { bounds, border: cellBorder(cell, ctx.proj), grid: latticeFor(ring, geometry.terrainDensity, engineDebug().denseTerrain), rowsNearBorderOnly: !carveAll, lines: terrainLines }
    // S2b: the lattice thins with the distance to the route, decided per world square once (?w3dpop=off: the full lattice)
    yield
    stepLabel.now = 'terrain density'
    const diet = opts.budget?.routeDist && !popOff() ? yield* terrainDietSteps(bounds, opts.budget.routeDist) : undefined
    if (diet) input.diet = diet
    // GP3c: with the geomorph both rings lay the R1 lattice in the thinned squares (R0 holds R1's vertices: the ease starts on R1 itself)
    if (diet && engineDebug().geomorph) input.morphLattice = { grid: latticeFor(1, geometry.terrainDensity, engineDebug().denseTerrain) }
    // F2: bank vertices on steep ground within 60 m of a road (cell-banks.ts), found here where the DEM and the distance field are
    const bankPitch = ring === 0 && field && !banksOff() ? bankPitchFor(geometry.terrainDensity) : 0
    let bankCandidates = 0
    if (bankPitch > 0 && field) {
      yield
      stepLabel.now = 'bank points'
      const bf = field
      const xz = yield* planBankPoints({
        bounds,
        pitch: bankPitch,
        dem: (x, z) => data.dem.groundAt(x, z),
        // The field measures to the road's edge: the centre line is about a half width further
        roadDist: (x, z) => bf.at(x, z) + 4,
        skip: cw ? (x, z) => registry.waterAt(x, z) !== null : undefined,
      })
      // S2b: beyond DIET_NEAR_M of the route one candidate in four stays
      let kept: Float64Array = xz
      if (diet) {
        const k: number[] = []
        for (let i = 0; i + 1 < xz.length; i += 2) if (keepBank(diet, xz[i], xz[i + 1], bankPitch)) k.push(xz[i], xz[i + 1])
        kept = Float64Array.from(k)
      }
      bankCandidates = kept.length / 2
      if (bankCandidates) input.bank = { xz: kept, pitch: bankPitch }
    }
    if (cw && ring === 0 && cw.extra.length) input.water = { extra: cw.extra, avoid: cw.avoid, clearM: SHORE_CLEAR_M }
    const t0 = performance.now()
    stepLabel.now = 'terrain plan'
    const tri: { plan: TerrainPlan; ms: number } = yield* wait(worker.tri(input))
    group.userData.triMs = tri.ms
    group.userData.triWall = performance.now() - t0
    const plan = tri.plan

    // Heights and normals
    const lineByIndex: NetLine[] = lines
    const inField = (x: number, z: number) => x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ
    const src: HeightSource = {
      dem: cw ? (x, z) => cw.carve(data.dem.groundAt(x, z), x, z) : (x, z) => data.dem.groundAt(x, z),
      nearest: (x, z): RoadHit | null => {
        if (field && inField(x, z) && field.at(x, z) > DF_REJECT_M) return null
        const h = net.roadAt(x, z, NEAR_M)
        return h ? { y: h.y, kind: h.kind, cls: h.cls, d: h.d, dive: h.dive } : null
      },
      road: (li, si) => {
        const p = lineByIndex[li]?.profile
        return p && si < p.y.length ? { y: p.y[si], kind: p.kind[si], dive: p.dive } : null
      },
      cls: (li) => lineByIndex[li].cls,
    }
    let position = yield* terrainPositions(plan, src)
    if (ring === 0 && opts.conform !== false) {
      stepLabel.now = 'terrain conformity'
      const track = opts.budget?.route?.()?.track
      const fitInput = {
        plan, position, bounds, refine: opts.refine !== false,
        lines: lines.map(l => ({ cls: l.cls, sx: l.sx, sz: l.sz, half: l.widths?.half, y: l.profile.y, kind: l.profile.kind })),
        route: track && { n: track.n, x: track.x, z: track.z, s: track.s },
      }
      // A caller with a custom distance function but no route snapshot
      // must use that exact function on the local, sliced path.
      const fit = (routeDist && !opts.budget?.route ? null : yield* wait(worker.fit(fitInput)))
        ?? (yield* fitTerrain(fitInput, routeDist))
      Object.assign(plan, fit.plan)
      position = fit.position
      group.userData.conform = fit.info
      if (fitInput.refine) {
        // Use the latest road profiles before lighting the mesh. This
        // catches any carriageway vertex missed by the probes at a join.
        let lowered = 0
        for (let i = plan.nBorder; i < plan.kind.length; i++) {
          if (pause(i, 1000)) yield
          const floor = terrainFloor(plan, fitInput.lines, i)
          if (floor === Infinity) continue
          const h = net.roadAt(plan.xz[2 * i], plan.xz[2 * i + 1], 8)
          if (!h || h.kind === 'tunnel') continue
          // Paths lack a shoulder. A 30 cm inset leaves a quarter of
          // the trail exposed to the bank of an adjacent switchback.
          const half = net.halfWidthAt(h.wayId, h.t) ?? STRIP_HALF_M[h.cls]
          if (h.d > half + (h.cls === 'path' ? 1e-5 : -.3)) continue
          const bed = net.trailBedAt(plan.xz[2 * i], plan.xz[2 * i + 1], h)
          const top = Math.max(bed - CONFORM_UNDER_M, floor)
          if (position[3 * i + 1] > top) {
            position[3 * i + 1] = top
            lowered++
          }
        }
        fit.info.vertexLowered = lowered
      }
    }
    const normal = (plan.kind.length >= 2048 ? yield* wait(worker.normals(position, plan.tris)) : null)
      ?? (yield* terrainNormals(position, plan.tris))
    yield* borderNormals(plan, src, normal)
    const shape = { position, normal }
    // Overlap the verge raster with ground grids and colour. Keep readable inputs for fallback.
    const roads = ring === 0 ? lines.map(l => ({ cls: l.cls, sx: l.sx, sz: l.sz, kind: l.profile.kind })) : []
    const verge = roads.length && plan.kind.length >= 2048 ? worker.mown?.(plan.xz, roads) : null
    yield

    // The ground grids (landcover, crops, forest, satellite) of the cell's z10 cells: an R0 cell waits for them a
    // while, so the first view is painted right; later or slower they repaint the ground when they land
    const ground = opts.ground
    if (ground) {
      stepLabel.now = 'ground grids'
      const asked = ground.data.ensureNear(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)
      if (ring === 0) yield* wait(raceMs(asked, GROUND_WAIT_MS))
    }

    let vegetation: VegetationResult | null = null

    let fields: CellFields | null = null
    let cover: CellCover | null = null
    let epic: CellEpic | null = null

    // Colours (landcover from the cell's vector tile, altitude, slope; the season's palette over the grids)
    stepLabel.now = 'ground colours'
    const n = plan.kind.length
    const colour = new Float32Array(n * 3)
    const codes = new Uint8Array(n)
    // The slope the colour reads (P3, v1's colorizeSteps nyAt): beside our own road the banks stay grass, no scree band, unless
    // they are a real cut face (steeper than ny 0.62)
    const nys = new Float32Array(n)
    const stone = stoneAttribute(n)
    const paintStone = ground && stonePainter(ground, ctx.proj.toLngLat)
    let paintMargins: (() => Steps<void>) | undefined
    // F2: rock faces (> 35 degrees) and the scree fans below them, near the roads, over the ground look's colour
    let bankPaint: BankPaint | null = null
    if (ground && field && ring === 0 && !banksOff() && bankPitch > 0) {
      stepLabel.now = 'bank colours'
      const bf = field
      bankPaint = yield* bankPaintSteps({ n, xz: plan.xz, normal: shape.normal, dem: (x, z) => data.dem.groundAt(x, z), edgeDist: (x, z) => bf.at(x, z), steep: bankCandidates > 0, isBank: (i) => plan.kind[i] === VERTEX_BANK })
    }
    // S8: snow patches in the DEM's hollows under the snow line, scree fans below rock faces beyond F2's 60 m (mountain-paint.ts)
    let mount: MountainPaint | null = null
    if (ground && ring === 0 && !mountOff()) {
      stepLabel.now = 'mountain colours'
      const mf = field
      const look = ground.look
      mount = yield* mountainPaintSteps({ n, xz: plan.xz, y: (i) => shape.position[3 * i + 1], normal: shape.normal, dem: (x, z) => data.dem.groundAt(x, z), edgeDist: (x, z) => (mf ? mf.at(x, z) : Infinity), snowLineAt: (x, z, nz) => look.snowLineAt(x, z, nz) })
    }
    // Both paints of a vertex, on the first paint and on every repaint (the weights are geometry, the line and the colours follow the season)
    const mountInto = (i: number, alt: number, nz: number, x: number, z: number, code: number): void => {
      if (!mount || !ground) return
      const fw = mount.fan[i]
      if (fw > 0) paintBank(TMP, ground.look.groundLookAt(x, z).rock, ground.look.mixAt(x, z).a === 'canary-volcanic', code, 0, fw)
      const sw = mount.snow[i]
      if (sw > 0) paintHollowSnow(TMP, sw, alt, ground.look.snowLineAt(x, z, nz), code || ground.look.fillGround(x, z), x, z)
    }
    const roadSide = ring === 0 ? opts.budget?.routeDist : undefined
    // S3: the sea's beach on the terrain beside it (flat ground within 25 m of the shore: shingle or sand by the place's rock)
    let beachW: Float32Array | null = null
    if (cw && ground && isWaterV2(shared.water) && cw.bodies.some((b) => b.sea)) {
      stepLabel.now = 'beach'
      beachW = yield* beachWeights(cw, plan.xz, shape.position, n)
    }
    const lakes = ring === 0 ? cw?.bodies.filter(b => !b.sea) : undefined
    const shoreAnchors: [number, number][] = []
    const beachTmp = new THREE.Color()
    const beachInto = (out: THREE.Color, x: number, z: number, w: number) => {
      const bc = ground!.look.groundLookAt(x, z).beach
      if (!bc) return
      out.lerp(beachTmp.copy(bc).multiplyScalar(mottle(x, z)), w)
    }
    const paintedAt = ground ? ground.look.stamp() : 0
    const raster = data.mvtOk ? data.mvt.raster : null
    // S7b: the cell tile's farmland parcels, rasterised once per build; the raster below carries their tones to the terrain fragment
    const parcels = ground?.look.parcels
    const parcelInfo = { parcels: 0, gridMs: 0, fillMs: 0, texels: 0, bytes: 0 }
    let parcelGrid: ParcelGrid | null = null
    if (parcels && data.mvtOk && data.mvt.fields.length) {
      stepLabel.now = 'parcels'
      parcelGrid = buildParcelGrid(data.mvt.fields.filter((f) => f.kind === 'farmland'), bounds, ring === 0 ? PARCEL_STEP_M : PARCEL_STEP_R1_M)
      if (parcelGrid) {
        parcelInfo.parcels = parcelGrid.count
        parcelInfo.gridMs = +parcelGrid.ms.toFixed(2)
      }
    }
    let mark = performance.now()
    for (let i = 0; i < n; i++) {
      if (pause(i, 64) && performance.now() - mark > PIECE_MS) {
        yield
        mark = performance.now()
      }
      const x = plan.xz[2 * i]
      const z = plan.xz[2 * i + 1]
      let code = 0
      if (raster) {
        const [lng, lat] = ctx.proj.toLngLat(x, z)
        const { u, v } = tileFraction(lng, lat, cell)
        const px = Math.min(RASTER_PX - 1, Math.max(0, Math.floor(u * RASTER_PX)))
        const py = Math.min(RASTER_PX - 1, Math.max(0, Math.floor(v * RASTER_PX)))
        code = raster[py * RASTER_PX + px]
      }
      // The ribbon carries the water colour. A blue terrain vertex underneath
      // it would interpolate across the entire dry triangle on the bank.
      if (cw?.riverIndex && (code === GROUND_CODE.water || plan.kind[i] === VERTEX_SHORE)) {
        const river = cw.riverIndex.nearest(x, z)
        if (river && (code === GROUND_CODE.water || river.d <= river.half + 2.7 && (code === 0 || code === GROUND_CODE.grass))) code = RIVERBED_CODE
      }
      // A lake carries its own water mesh. Shade the first dry triangles
      // with shingle, including the submerged end of a shoreline triangle.
      if (lakes?.length && (code === GROUND_CODE.water || plan.kind[i] === VERTEX_SHORE && code !== BUILDING_CODE)) {
        const y = shape.position[3 * i + 1]
        for (const lake of lakes) {
          if (Math.abs(y - lake.level) > 6 || !Number.isFinite(lake.shape.shoreDist(x, z, 12))) continue
          code = SHORE_CODE
          if (plan.kind[i] === VERTEX_SHORE && y > lake.level && shoreAnchors.length < 1500) shoreAnchors.push([x, z])
          break
        }
      }
      codes[i] = code
      paintStone?.(stone, i, x, shape.position[3 * i + 1], z, shape.normal[3 * i + 1], shape.normal[3 * i + 2], code, beachW?.[i])
      let ny = shape.normal[3 * i + 1]
      if (roadSide && ny < SCREE_FREE_NY && ny > CUT_FACE_NY && roadSide(x, z, SCREE_FREE_M) < SCREE_FREE_M) ny = SCREE_FREE_NY + 0.01
      nys[i] = ny
      if (ground) ground.look.colourAt(TMP, shape.position[3 * i + 1], ny, shape.normal[3 * i + 2], x, z, code)
      else groundColour(TMP, shape.position[3 * i + 1], ny, code, x, z)
      if (bankPaint && ground && (bankPaint.rock[i] > 0 || bankPaint.fan[i] > 0)) paintBank(TMP, ground.look.groundLookAt(x, z).rock, ground.look.mixAt(x, z).a === 'canary-volcanic', code, bankPaint.rock[i], bankPaint.fan[i])
      if (mount) mountInto(i, shape.position[3 * i + 1], shape.normal[3 * i + 2], x, z, code)
      if (beachW && beachW[i] > 0.004 && code !== BUILDING_CODE) beachInto(TMP, x, z, beachW[i])
      colour[3 * i] = TMP.r
      colour[3 * i + 1] = TMP.g
      colour[3 * i + 2] = TMP.b
    }
    yield

    // Geometry
    stepLabel.now = 'geometry'
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(shape.position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3))
    g.setAttribute('color', new THREE.BufferAttribute(colour, 3))
    g.setIndex(new THREE.BufferAttribute(n < 65536 ? Uint16Array.from(plan.tris) : plan.tris, 1))
    g.computeBoundingSphere()
    // Baked ambient shade in the valleys (baked-ao.ts); every terrain material reads it
    const ao = addTerrainAO(g, shape.position)
    stepLabel.now = 'valley ao'
    yield
    yield* valleyAOSteps(ao, (x, z) => src.dem(x, z), 30, 250)
    // L1: the mown verge along the drawn roads (R0 measures it, R1 is painted and far from the rider: zeros keep the attribute bound)
    stepLabel.now = 'mown band'
    const weights = (yield* wait(verge)) ?? (roads.length ? yield* mownSteps(plan.xz, roads) : new Uint8Array(n))
    g.setAttribute('aStone', stone)
    g.setAttribute('aMown', new THREE.BufferAttribute(weights, 1, true))
    yield
    stepLabel.now = 'forest floor'
    // L1c: 1 on a wood's ground (the forest floor reads darker, warmer and greyer than the open grass; the colour alone could not tell it from a shaded meadow)
    const woodFlag = new Uint8Array(n)
    for (let i = 0; i < n; i++) if (codes[i] === GROUND_CODE.wood) woodFlag[i] = 255
    g.setAttribute('aWood', new THREE.BufferAttribute(woodFlag, 1, true))
    // GP3: the R0 terrain that replaces an R1 cell starts on its surface (light and colours too) and eases to its own at the swap
    let morph: CellMorph | null = null
    if (ring === 0 && engineDebug().geomorph) {
      stepLabel.now = 'geomorph'
      const old = opts.outgoing?.(cell) ?? null
      const out = old ? yield* outgoingTerrain(old, bounds) : null
      morph = yield* morphAttributes(g, plan.xz, plan.nBorder, out)
    }
    let material: THREE.Material = morph ? morphMaterial() : shared.terrain
    let painted: ReturnType<typeof paintedTerrainMaterial> | null = null
    if (ring === 1 && fieldData) {
      painted = paintedTerrainMaterial(fieldData, geometry.strata, hasSpeckle(geometry), geometry.enhancedVegetation)
      material = painted.material
      g.addEventListener('dispose', () => painted?.texture.dispose())
    }
    // S7b: a farm cell has its own terrain material (a clone of the shared chain) that samples the cell's parcel raster
    let parcelRaster: ParcelRaster | null = null
    if (parcels && parcelGrid) {
      yield
      stepLabel.now = 'parcel raster'
      const rasterTime = { ms: 0, by: {} }
      parcelRaster = createParcelRaster(parcelGrid)
      parcelInfo.texels = yield* timed(parcels.fillSteps(parcelRaster.bytes, parcelGrid), rasterTime)
      parcelInfo.bytes = parcelRaster.bytes.length
      parcelRaster.texture.needsUpdate = true
      parcelInfo.fillMs = +rasterTime.ms.toFixed(2)
      const own = urbanGround(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), geometry.strata, hasSpeckle(geometry), geometry.enhancedVegetation))
      material = withParcels(painted ? painted.material : morph ? withGeomorph(own) : own, parcelRaster)
      const tex = parcelRaster.texture
      g.addEventListener('dispose', () => tex.dispose())
      group.userData.parcels = parcelInfo
    }
    // The drawn ground as a sampler (buildings and trees stand on it)
    const wantBuildings = ring === 0 && opts.buildings !== false && data.mvtOk
    const bacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
    let sampler: TerrainSampler | null = null
    if (wantBuildings || treeMats) {
      sampler = new TerrainSampler(plan.xz, (i) => shape.position[3 * i + 1], plan.tris, bounds, (x, z) => heightWithRoads(src, x, z))
      stepLabel.now = 'buildings sampler'
      yield* timed(sampler.index(), bacc)
      // The route overlay rides this ground where no road is (J13): the rider never sinks into the drawn terrain
      group.userData.sampler = sampler
    }
    yield
    const drawn = sampler ? (x: number, z: number) => sampler!.heightAt(x, z) : src.dem
    const repaintOpenings = routeDist && (yield* cutTubeOpenings(g, lines, routeDist, drawn))
    if (morph && repaintOpenings) morph.attr = g.attributes.aMorph as THREE.BufferAttribute
    const mesh = new THREE.Mesh(g, material)
    mesh.matrixAutoUpdate = false
    mesh.userData.terrain = true
    // Dev: the harness's plan plot lays the raster over the vertex colours as the shader does
    if (parcelRaster) mesh.userData.parcelRaster = parcelRaster
    group.add(mesh)
    // J13b seams: the border vertices are what a neighbour shares; the water is stale only when it carves them differently
    cw?.watch(plan.xz, plan.nBorder, (x, z) => data.dem.groundAt(x, z))
    const borderY = new Float32Array(plan.nBorder)
    for (let i = 0; i < plan.nBorder; i++) borderY[i] = shape.position[3 * i + 1]
    // Dev (seamAt in the review harness): what a border height is made of at a point
    const probe = (x: number, z: number): string => {
      const r = src.nearest(x, z)
      const road = r ? `${r.cls} y=${r.y.toFixed(1)} ${r.kind} d=${r.d.toFixed(1)}` : 'none'
      const water = cw ? `bodies=${cw.bodies.length} rivers=${cw.rivers.length} src=${cw.source} near=${JSON.stringify(cw.riverIndex?.nearest(x, z))}` : 'none'
      return `dem=${data.dem.groundAt(x, z).toFixed(1)} carved=${src.dem(x, z).toFixed(1)} road=${road} h=${heightWithRoads(src, x, z).toFixed(1)} water=${water}`
    }
    const kinds = [0, 0, 0, 0, 0, 0]
    for (let i = 0; i < n; i++) kinds[plan.kind[i]] = (kinds[plan.kind[i]] ?? 0) + 1
    const info: CellTerrainInfo = { borderXZ: plan.xz.slice(0, plan.nBorder * 2), borderY, tris: g.index!.count / 3, verts: g.attributes.position.count, planMs: tri.ms, kinds, probe }
    group.userData.terrain = info
    if (bankPitch > 0) {
      let bankVerts = 0
      for (let i = 0; i < n; i++) if (plan.kind[i] === VERTEX_BANK) bankVerts++
      group.userData.banks = { pitch: bankPitch, candidates: bankCandidates, verts: bankVerts, tris: bankVerts * 2, rocks: bankPaint?.rocks ?? 0, fans: bankPaint?.fans ?? 0 }
    }
    group.userData.terrainMesh = mesh
    yield
    stepLabel.now = 'terrain culling'
    // J13b: drawn in 2 x 2 parts so the frustum drops the ones out of view (cull-split.ts); the full mesh stays for the probes
    const parts = ring === 0 ? splitForCulling(mesh) : []
    if (morph) {
      // Hidden until the swap (the R1 terrain is drawn under it until then): create-world-v2's onSwap starts the morph and shows it
      group.userData.morph = morph
      group.userData.morphMeshes = [mesh, ...parts]
      for (const m of parts) m.visible = false
      if (!parts.length) mesh.visible = false
    }
    if (ground) {
      const stoneAttr = g.getAttribute('aStone') as THREE.BufferAttribute
      const colourAttr = g.getAttribute('color') as THREE.BufferAttribute
      const repaint: CellRepaint = {
        stamp: paintedAt,
        *run() {
          const stamp = ground.look.stamp()
          const pos = g.getAttribute('position')
          const nor = g.getAttribute('normal')
          const arr = colourAttr.array as Float32Array
          let t = performance.now()
          for (let i = 0; i < n; i++) {
            if (pause(i, 64) && performance.now() - t > PIECE_MS) {
              yield
              t = performance.now()
            }
            paintStone?.(stoneAttr, i, pos.getX(i), pos.getY(i), pos.getZ(i), nor.getY(i), nor.getZ(i), codes[i], beachW?.[i])
            ground.look.colourAt(TMP, pos.getY(i), nys[i], nor.getZ(i), pos.getX(i), pos.getZ(i), codes[i])
            if (bankPaint && (bankPaint.rock[i] > 0 || bankPaint.fan[i] > 0)) paintBank(TMP, ground.look.groundLookAt(pos.getX(i), pos.getZ(i)).rock, ground.look.mixAt(pos.getX(i), pos.getZ(i)).a === 'canary-volcanic', codes[i], bankPaint.rock[i], bankPaint.fan[i])
            if (mount) mountInto(i, pos.getY(i), nor.getZ(i), pos.getX(i), pos.getZ(i), codes[i])
            if (beachW && beachW[i] > 0.004 && codes[i] !== BUILDING_CODE) beachInto(TMP, pos.getX(i), pos.getZ(i), beachW[i])
            arr[3 * i] = TMP.r
            arr[3 * i + 1] = TMP.g
            arr[3 * i + 2] = TMP.b
          }
          repaintOpenings?.()
          colourAttr.needsUpdate = true
          stoneAttr.needsUpdate = true
          if (paintMargins) yield* paintMargins()
          // S7b: the parcels' tones follow the season and the biome grids too
          if (parcelRaster && parcelGrid && parcels) {
            stepLabel.now = 'parcel repaint'
            // The resident texture may be read even if the repaint is
            // superseded by a new season or a tile arriving mid-pass.
            const next = new Uint8Array(parcelRaster.bytes.length)
            yield* parcels.fillSteps(next, parcelGrid)
            if (stamp === ground.look.stamp()) {
              parcelRaster.bytes.set(next)
              parcelRaster.texture.needsUpdate = true
            }
          }
          // The trees take the season and the grids too (colours, bare crowns)
          if (vegetation?.trees && vegetation.paint) {
            stepLabel.now = 'trees repaint'
            yield* vegetation.trees.repaint(vegetation.paint)
          }
          if (fields) {
            stepLabel.now = 'fields repaint'
            yield* fields.repaint(ground.look)
          }
          if (cover) {
            stepLabel.now = 'cover repaint'
            yield* cover.repaint(ground.look)
          }
          if (epic) {
            stepLabel.now = 'epic repaint'
            yield* epic.repaint(ground.look)
          }
          if (snowHandle) {
            stepLabel.now = 'snow repaint'
            yield* snowHandle.show(ground.look.season)
          }
          repaint.stamp = stamp
        },
      }
      group.userData.repaint = repaint
    }
    yield

    // Water surface (R0 only; R1 has it painted into the ground)
    if (cw) {
      const info: CellWaterInfo = { source: cw.source, bodies: cw.bodies.length, levels: cw.bodies.map((b) => +b.level.toFixed(2)), rivers: cw.rivers.length, ms: 0, by: {}, tris: 0, calls: 0, classes: cw.classes, dryBeds: cw.dryBeds }
      if (ring === 0 && (cw.bodies.length || cw.rivers.length)) {
        const paint = isWaterV2(shared.water)
          ? { data, cell, proj: ctx.proj, roadDist: field ? (x: number, z: number) => field.at(x, z) : undefined, beachColour: ground ? (out: THREE.Color, x: number, z: number) => { const bc = ground.look.groundLookAt(x, z).beach; if (bc) out.copy(bc); else out.set('#dccb9e') } : undefined }
          : undefined
        const wg = yield* timed(waterGeometry(cw, bounds, (x, z) => cw.carve(data.dem.groundAt(x, z), x, z), paint, worker), wacc)
        if (wg) {
          const wm = new THREE.Mesh(wg.geometry, shared.water)
          wm.matrixAutoUpdate = false
          wm.userData.water = true
          wm.renderOrder = 1
          group.add(wm)
          group.userData.waterMesh = wm
          info.tris = wg.tris
          if (wg.paint) info.paint = wg.paint
          info.calls = 1
        }
      }
      info.ms = wacc.ms
      info.maxPieceMs = +wacc.max.toFixed(1)
      info.maxPieceAt = wacc.maxAt
      for (const [k, v] of Object.entries(wacc.by)) info.by[k] = +v.toFixed(1)
      waterState.lastMs = wacc.ms
      group.userData.water = info
    }
    yield

    // On stacked hairpins it is impossible to lift a single height field
    // under both roads. Tie the upper edge to the bank where there is
    // enough lateral room, keeping the lower carriageway clear.
    const toe = sampler && ring === 0 ? (x: number, z: number, y: number) => {
      const h = sampler.heightAt(x, z)
      if (!Number.isFinite(h) || h >= y - 1.4) return y - 1.5
      const other = net.roadAt(x, z, 7)
      if (other && other.y < y - 1 && other.d < STRIP_HALF_M[other.cls] + 1.2) return y - 1.5
      return Math.max(y - 8, h - .24)
    } : undefined
    // Roads as geometry (R0 only; R1 has them painted)
    if (ring === 0 && lines.length) {
      // GP3: on a morphing cell the roads ride the terrain's ease (their offsets are read off the drawn terrain's sampler, below)
      const follow = !!morph && ((opts.buildings !== false && data.mvtOk) || !!treeMats)
      const roads = yield* buildRoadMesh(lines, bounds, follow ? morphRoadMaterial() : shared.road, farWays, toe, opts.budget?.route?.())
      if (roads) {
        const rg = roads.geometry
        const pos = rg.getAttribute('position')
        const uv = rg.getAttribute('aRoad')
        const surface = rg.getAttribute('aSurf')
        const margins = stoneAttribute(pos.count)
        rg.setAttribute('aStone', margins)
        if (paintStone) {
          const osm = rasterProbe(data, tileAffine(cell, ctx))
          paintMargins = function* () {
            for (let i = 0; i < pos.count; i++) {
              if (i && i % 2048 === 0) yield
              if (uv.getZ(i) >= -2 || surface.getX(i) >= 1.5) continue
              const x = pos.getX(i), z = pos.getZ(i)
              paintStone(margins, i, x, pos.getY(i), z, 1, 0, osm(x, z))
            }
            margins.needsUpdate = true
          }
          yield* paintMargins()
        }
        group.add(roads)
        yield* indexGroundMesh(mesh)
        yield* indexGroundMesh(roads)
        group.userData.roads = roads
        const roadParts = splitForCulling(roads)
        if (follow) group.userData.morphRoads = [roads, ...roadParts]
      }
    }
    yield

    // The dense-cell rule (J11b): this cell's share of the world's triangle cap, from what its terrain, roads and water already
    // cost and what its dressing would like. Without a budget wiring every cell keeps the J11 caps
    let bplan: CellBudget | null = null
    // J13b: the rider's runs, found before the plan so the furniture is priced by the metres of the rider's road (and reused by the extras)
    let runs: RiderRun[] | undefined
    let nearExtras = { furniture: 0, features: 0 }
    let nearBld = 0
    let nearTrees = 0
    // FR1: how much of a forest stretch the rider's road has in this cell, and what the ledger is asked for it
    let wood = 0
    let woodAsk = 0
    let coverAsk = 0
    let kitAsk = 0
    let groveCap = 0
    // Keep silhouettes in the high-detail ring even when route trees consume
    // the whole flexible tree allocation. Price the four-triangle worst case.
    const hillCards = ring === 0 && treeMats && data.mvtOk && !grovesOff()
      ? hillsideCards(geometry.treeDensity)
      : 0
    const mountain = treeMats && data.mvtOk && !grovesOff() ? mountainCards(geometry.treeDensity, bounds, drawn) : 0
    let flowerAsk0 = 0
    let coverShare: { open: number; kit: number } | null = null
    let routeGaps: Array<{ sx: number[]; sz: number[]; cls?: ProfileClass }> = []
    if (ring === 0 && opts.budget?.routeDist) {
      stepLabel.now = 'rider runs'
      runs = yield* riderRuns(lines, opts.budget.routeDist, bounds)
      const gaps = opts.budget.routeGaps?.(bounds) ?? []
      routeGaps = gaps
      let gapM = 0
      for (const g of gaps) for (let i = 1; i < g.sx.length; i++) gapM += Math.hypot(g.sx[i] - g.sx[i - 1], g.sz[i] - g.sz[i - 1])
      const riderM = runMetres(runs) + gapM
      if (opts.extras) nearExtras = { furniture: furnitureWant(riderM), features: nearFeaturesWant(opts.extras.data, bounds, opts.budget.routeDist) }
      // The windowed houses and the verge trees the rider passes (v1's density within 120 m and 60 m of the road)
      if (treeMats) {
        nearTrees = nearTreesWant(riderM, geometry.treeDensity)
        wood = woodScale({ data, cell, ctx, ground, routeDist: opts.budget.routeDist })
        woodAsk = forestAsk(wood, geometry.treeDensity)
      }
      // Ground cover (J13d phase 4): the verge flowers and plants of the rider's runs, all of it by the route
      if (coverMats) {
        const { open, kit: kitShare } = coverShares({ data, cell, ctx, runs, ground })
        const legacy = vergeOff()
        const kd = legacy ? 0 : kitDensityOf(geometry.flowerDensity)
        // The flowers ask by the open ground; the kit asks by its own eligibility (forest, rock and village verges too), and pays first
        const flowerAsk = open < 0.03 ? 0 : Math.round(coverWant(runMetres(runs), geometry.flowerDensity, geometry.treeDensity, 0, legacy) * open)
        kitAsk = kd > 0 && kitShare > 0 ? Math.round(Math.min(runMetres(runs), COVER_WINDOW_M) * KIT_TRIS_PER_M * kd * kitShare) : 0
        // F3: the forest skirts ride in the kit's sector meshes and are paid with the kit
        if (kd > 0 && !grovesOff()) kitAsk += Math.round(Math.min(runMetres(runs), COVER_WINDOW_M) * SKIRT_TRIS_PER_M * kd)
        coverAsk = flowerAsk + kitAsk
        flowerAsk0 = flowerAsk
        coverShare = { open, kit: kitShare }
      }
      if (opts.buildings !== false && data.mvtOk) nearBld = yield* nearBuildingsWant(data.mvt.buildings, bounds, opts.budget.routeDist)
    }
    // P4: the bridges and tunnel tubes of the cell: planned now (the ledger prices them as fixed), built once the drawn ground exists
    let structPlan: StructurePlan = EMPTY_PLAN
    if (ring === 0 && lines.length) {
      stepLabel.now = 'structures plan'
      structPlan = yield* planStructures(lines, bounds, opts.budget?.routeDist)
    }
    if (ring === 0 && opts.budget) {
      const terrainTris = (group.userData.terrain as CellTerrainInfo | undefined)?.tris ?? 0
      // S2b: the landscape lines are a priced category of their own, at their cap (they were drawn but in nobody's account)
      const lineEst = opts.budget.ledger.planOnce && opts.extras && data.mvtOk && !linesOff() ? linesCapFor(geometry.terrainDensity) : 0
      // Fixed mesh allowance even in cities where the optional life share
      // reaches zero. Each tree costs at most 32 triangles in the existing draw.
      if (lifeMat && lines.length && geometry.lifeDensity > 0) {
        groveCap = Math.round(Math.min(1.4, geometry.lifeDensity) * (runs?.length ? 112 : 24))
      }
      const fixed = (hillCards + mountain) * 4 + groveCap * 32 + terrainTris + (group.userData.roads ? meshTris(group.userData.roads as THREE.Mesh) : 0) + ((group.userData.water as CellWaterInfo | undefined)?.tris ?? 0) + structPlan.want + lineEst
      const d = geometry.treeDensity
      const footprints = data.mvtOk ? data.mvt.buildings.length : 0
      bplan = opts.budget.ledger.plan(cellKey(cell), {
        fixed,
        terrain: terrainTris,
        lines: lineEst,
        want: {
          bld: opts.buildings === false ? 0 : Math.min(CELL_TRIS, footprints * BLD_PER_FOOTPRINT),
          // The rider's verge trees may ask for more full trees than the J11 cap (J13b)
          trees: treeMats ? Math.max(Math.round(TREES_FULL_R0 * d), nearTrees) * FULL_TREE_TRIS + Math.round(CARDS_R0 * d) * CARD_TRIS + woodAsk : 0,
          life: lifeMat ? Math.round(LIFE_WANT * geometry.lifeDensity) : 0,
          fields: fieldMats ? FIELDS_WANT : 0,
          cover: coverAsk,
          extras: opts.extras ? extrasWant(data, opts.extras.data, bounds, !!opts.budget?.routeDist, runs ? runMetres(runs) : undefined, opts.extras.lean ? undefined : opts.budget?.routeDist) : 0,
        },
        wood: woodAsk,
        // The wood by the road is the rider's view: its fill is granted first, like the verge trees (a floor under the cell's share)
        near: { bld: nearBld, trees: nearTrees * FULL_TREE_TRIS + woodAsk, life: 0, fields: 0, extras: nearExtras.furniture + nearExtras.features, cover: coverAsk },
      })
      group.userData.budget = bplan
    }

    if (sampler) {
      const mr = group.userData.morphRoads as THREE.Mesh[] | undefined
      if (morph && mr) {
        stepLabel.now = 'geomorph roads'
        const rg = mr[0].geometry
        yield* followMorph(rg, morph, sampler)
        for (const part of mr.slice(1)) for (const k of ['aMorph', 'aMorphN', 'aMorphC']) part.geometry.setAttribute(k, rg.getAttribute(k))
      }
    }

    // Buildings (R0 only): houses, churches, landmarks and farm pieces on the drawn ground, clear of every road and the water
    let reuse: BuildingsReuse | null = null
    let lineBudget = opts.extras && !linesOff() ? linesCapFor(geometry.terrainDensity) : 0
    if (wantBuildings && sampler) {
      const built = yield* timed(buildCellBuildings({ data, cell, ctx, lines, gaps: routeGaps, field, sampler, water: cw ? registry : null, material: shared.house, env: opts.buildingsEnv, gardenCap: Math.floor(lineBudget / 4), maxTris: bplan ? Math.max(1500, bplan.mix.bld) : undefined, routeDist: opts.budget?.routeDist }), bacc)
      if (built.mesh) {
        group.add(built.mesh)
        group.userData.buildingsMesh = built.mesh
        // Pass 3: the building LOD's index lives on the one cell mesh (never sectored)
        const lod = built.mesh.userData.bldLod as ((x: number, z: number, budget: number) => number) | undefined
        if (lod) group.userData.bldLod = lod
        // J13b: drawn in sectors (the frustum drops the houses behind and beside the rider)
        else sectorizeMesh(built.mesh, SECTOR_M.buildings)
      }
      reuse = built.reuse
      lineBudget -= built.info.gardenTris ?? 0
      built.info.ms = bacc.ms
      built.info.maxPieceMs = bacc.max
      built.info.maxPieceAt = bacc.maxAt
      built.info.by = Object.fromEntries(Object.entries(bacc.by).map(([k, v]) => [k, Math.round(v)]))
      group.userData.buildings = built.info satisfies CellBuildingsInfo
    }
    yield

    // Trees (R0: full instanced trees near the roads and cards beyond; R1: cards), by landcover, clear of roads, houses and water
    if (treeMats && sampler) {
      const vacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
      vegetation = yield* timed(buildCellVegetation({ data, cell, ring, ctx, lines, field, sampler, water: cw ? registry : null, reuse, mats: treeMats, geometry, allow: bplan?.mix.trees, hillCards, mountain, shoreAnchors, ground,
        route: ring === 0 && opts.budget?.routeDist && nearTrees > 0
          ? { dist: opts.budget.routeDist, full: bplan ? Math.min(nearTrees, Math.floor(bplan.near.trees / FULL_TREE_TRIS)) : nearTrees, wood, gaps: routeGaps }
          : undefined,
      }), vacc)
      if (vegetation.trees) {
        group.add(vegetation.trees.group)
        const tr = vegetation.trees
        group.userData.treeLod = (x: number, z: number) => tr.lod(x, z)
      }
      if (ring === 0) group.userData.lanes = lanesFrom(lines)
      // S2b pop probe: the sites as built (count, species and position against the cell's first build)
      group.userData.treeSites = vegetation.sites
      group.userData.trees = { ...vegetation.info, maxPieceMs: +vacc.max.toFixed(1), maxPieceAt: vacc.maxAt } satisfies CellVegetationInfo & { maxPieceMs: number; maxPieceAt: string }
    }
    yield

    // L2 contact pools (R0): the shade under each full tree's crown and round each house's walls, multiplied into the terrain's baked
    // aAO (v1's discAOSteps, world3d/baked-ao.ts), so things sit on the ground at every tier, shadows or none. Worker time only
    if (ring === 0 && poolsOn() && (vegetation?.sites.length || reuse)) {
      stepLabel.now = 'contact pools'
      const t0 = performance.now()
      const discs: PoolDisc[] = []
      for (const t of vegetation?.sites ?? []) {
        if (!t.full) continue
        const info = SPECIES[t.sp]
        if (info.height < 2) continue
        const reach = info.crownR * t.s * POOL_CROWN_K * (epicFoliage ? 1.15 : 1)
        const depth = info.height < 6 ? POOL_CROWN_DEPTH.low : epicFoliage ? .67 : POOL_CROWN_DEPTH.tall
        discs.push([t.x, t.z, reach, depth])
      }
      const rects: PoolRect[] = (reuse?.standing.all() ?? []).map((r) => ({ cx: r.cx, cz: r.cz, ux: r.ux, uz: r.uz, w: r.w, d: r.d, reach: POOL_WALL_M, depth: POOL_WALL_DEPTH }))
      yield* contactAOSteps(ao, discs, rects)
      group.userData.pools = { discs: discs.length, rects: rects.length, ms: +(performance.now() - t0).toFixed(1) }
      yield
    }

    const facc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
    // Fields (R0): vine rows and orchard trees from the tile's landuse, tinted by season
    if (fieldMats && sampler && ring === 0) {
      fields = yield* timed(buildCellFields({ data, cell, ctx, field, sampler, water: cw ? registry : null, reuse, look: ground?.look, mats: fieldMats, scale: bplan && bplan.mix.fields < FIELDS_WANT ? bplan.mix.fields / FIELDS_WANT : undefined }), facc)
      group.add(fields.group)
      group.userData.fields = { ...fields.info, maxPieceMs: +facc.max.toFixed(1) } satisfies CellFieldsInfo & { maxPieceMs: number }
    }
    yield

    // Ground cover (R0): verge flowers and meadow plants along the rider's runs, in sectors the world fades by the camera's distance
    if (coverMats && sampler && ring === 0 && runs && runs.length && coverAsk > 0) {
      const cacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
      const coverGrant = bplan ? coverSplit(bplan.dense ? (bplan.mix.cover ?? 0) : coverAsk, coverAsk, kitAsk) : { kit: 1, rest: 1 }
      cover = yield* timed(buildCellCover({ worker, data, cell, ctx, runs, field, sampler, water: cw ? registry : null, reuse, geometry, mats: coverMats, scale: flowerAsk0 > 0 ? coverGrant.rest : 0, kitScale: coverGrant.kit, look: ground?.look, ground }), cacc)
      group.add(cover.group)
      group.userData.cover = { ...cover.info, openShare: coverShare ? +coverShare.open.toFixed(2) : 0, kitShare: coverShare ? +coverShare.kit.toFixed(2) : 0, coverAsk, kitAsk, grant: bplan ? (bplan.dense ? (bplan.mix.cover ?? 0) : coverAsk) : -1, maxPieceMs: +cacc.max.toFixed(1) }
      group.userData.coverLod = (x: number, z: number) => cover!.lod(x, z)
    }
    yield

    // Epic ground (R0): grass tufts along the rider's road, rock outcrops, crop strips
    if (epicMats && sampler && ring === 0) {
      const eacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
      epic = yield* timed(buildCellEpic({ data, cell, ctx, runs: runs ?? [], field, sampler, water: cw ? registry : null, reuse, geometry, mats: epicMats, terrain: { position: shape.position, index: plan.tris }, routeDist: opts.budget?.routeDist, ground }), eacc)
      group.add(epic.group)
      group.userData.epic = { ...epic.info, maxPieceMs: +eacc.max.toFixed(1) } satisfies CellEpicInfo & { maxPieceMs: number }
      group.userData.epicLod = (x: number, z: number) => epic!.lod(x, z)
    }
    yield

    // Life (R0): herds, flocks, smoke, perched birds and walkers in one animated mesh
    if (lifeMat && sampler && ring === 0) {
      const lacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
      const life = yield* timed(buildCellLife({ worker, data, cell, ctx, field, sampler, lines, groveCap, rivers: cw?.rivers, water: cw ? registry : null, reuse, geometry, material: lifeMat, route: opts.route?.(), scale: bplan && bplan.mix.life < LIFE_WANT * geometry.lifeDensity ? bplan.mix.life / (LIFE_WANT * geometry.lifeDensity) : undefined, ground }), lacc)
      for (const m of life.meshes) group.add(m)
      group.userData.meadow = life.meadow
      group.userData.life = { ...life.info, maxPieceMs: +lacc.max.toFixed(1), maxPieceAt: lacc.maxAt } satisfies CellLifeInfo & { maxPieceMs: number; maxPieceAt: string }
    }

    // Structures (R0): deck, parapets and piers under the bridges, the dark tube round the rider's tunnels; one merged mesh
    if (ring === 0 && structPlan.items.length) {
      let structCc = reuse?.cc ?? null
      if (!structCc && structPlan.items.some((it) => it.kind === 'bridge')) {
        const grow = 30
        structCc = new CellClearance({ minX: bounds.minX - grow, maxX: bounds.maxX + grow, minZ: bounds.minZ - grow, maxZ: bounds.maxZ + grow })
        for (const l of lines) structCc.addLine(l)
      }
      const built = yield* buildCellStructures({
        plan: structPlan,
        groundY: drawn,
        overWater: (x, z) => !!cw && registry.waterAt(x, z) !== null,
        zoneAt: (x, z, y) => {
          if (!ground) return 'generic'
          const [lng, lat] = ctx.proj.toLngLat(x, z)
          return ground.look.env.zoneAt(lng, lat, y)
        },
        pierBlocked: structCc ? (x, y0, y1, z, r) => structCc!.rc.hitR(x, y0, y1, z, r) !== null : undefined,
      })
      if (built.geometry) {
        const sm = new THREE.Mesh(built.geometry, shared.house)
        sm.userData.kind = 'structures'
        // Decks and tubes hold the road up or round it: by design
        sm.userData.roadOk = true
        group.add(sm)
      }
      group.userData.structures = built.info satisfies CellStructuresInfo
    }
    // Extras (R0): the rider's road furniture, rails, zebras and the OSM features, on the drawn ground, clear of roads, houses and water
    if (ring === 0 && opts.extras && extrasMats && sampler) {
      const xacc = { ms: 0, max: 0, maxAt: '', by: {} as Record<string, number> }
      const ex = yield* timed(
        buildCellExtras({ detailWalls: opts.extras.detailWalls, data, cell, ctx, lines, net, field, sampler, water: cw ? registry : null, reuse, feed: opts.extras.data, routeDist: opts.budget?.routeDist, route: opts.budget?.route, houseMat: shared.house, mats: extrasMats, lean: opts.extras.lean ?? false, allow: bplan ? bplan.mix.extras : DEFAULT_ALLOW, near: bplan ? splitNear(bplan.near.extras, nearExtras) : undefined, runs, look: ground?.look, lineTail: { ok: () => !!group.userData.buildingsMesh, sphere: () => { const bm = group.userData.buildingsMesh as THREE.Mesh | undefined; if (!bm) return null; if (!bm.geometry.boundingSphere) bm.geometry.computeBoundingSphere(); return bm.geometry.boundingSphere }, attach: (p, c, keep) => { const bm = group.userData.buildingsMesh as THREE.Mesh | undefined; if (!bm) return false; const lod = appendToBuildings(bm, p, c); if (lod) group.userData.bldLod = lod; if (keep) bm.geometry.boundingSphere = keep; return true } }, landLines: { capTris: lineBudget, density: geometry.terrainDensity } }),
        xacc,
      )
      group.add(ex.group)
      // J13b: the road furniture and the props are drawn in sectors too
      const sectored: THREE.Mesh[] = []
      ex.group.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.isMesh && (m.userData.kind === 'road furniture' || m.userData.kind === 'extras')) sectored.push(m)
      })
      for (const m of sectored) sectorizeMesh(m, m.userData.kind === 'extras' ? SECTOR_M.extras : SECTOR_M.furniture)
      snowHandle = ex.snow
      if (ex.snow && ground) yield* ex.snow.show(ground.look.season)
      const info = ex.info
      group.userData.extras = Object.assign(info, { maxPieceMs: +xacc.max.toFixed(1), maxPieceAt: xacc.maxAt }) satisfies CellExtrasInfo & { maxPieceMs: number; maxPieceAt: string }
      group.userData.lines = info.lines
      group.userData.smudges = info.smudges
      if (ex.group.userData.wallBays) group.userData.wallBays = ex.group.userData.wallBays
      if (ex.group.userData.lamps) group.userData.lamps = ex.group.userData.lamps
      group.userData.railPieces = ex.pieces
      group.userData.railSignals = ex.signals
      if (ex.late) group.userData.lateExtras = ex.late satisfies LateExtras
    }
    return group
  }

  return {
    build,
    shaderSamples: () => (samples ??= roadPaintSamples(geometry, !!opts.ground?.look.parcels)).meshes,
    dispose: () => {
      samples?.dispose()
      shared.terrain.dispose()
      morphTerrain?.dispose()
      morphRoad?.dispose()
      shared.road.dispose()
      shared.water.dispose()
      shared.house.dispose()
      treeMats?.dispose()
      lifeMat?.dispose()
      fieldMats?.dispose()
      coverMats?.dispose()
      epicMats?.dispose()
      if (extrasMats) disposeExtrasMats(extrasMats)
    },
    water: waterState,
    waterMaterial: shared.water,
  }
}

/**
 * The extras' near grant shared by the furniture and the features: the rider's road furniture first (one mesh, no extra draw call),
 * the features the rest. J13b: in proportion, Alpe km 9's funded features added two meshes and four calls (161 on the 160 cap)
 */
export function splitNear(granted: number, ask: { furniture: number; features: number }): { furniture: number; features: number } {
  if (!(granted > 0)) return { furniture: 0, features: 0 }
  const furniture = Math.floor(Math.min(granted, Math.max(0, ask.furniture)))
  return { furniture, features: Math.floor(Math.min(Math.max(0, ask.features), granted - furniture)) }
}

/** The road material's sun direction needs the view-space sun each frame (set by the world) */
export { ROAD_UNIFORMS } from '../shared-scene/road-material'

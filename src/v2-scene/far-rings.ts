// World v2 far rings (job J6): what the rider sees past the near cells, centred on the RIDER (never on a
// route). R2 is the z10 DEM ground out to 20 km (one grid, lowered under the near rings in the vertex
// shader), the open sea, the WSF3D city blocks per z10 cell; R3 is the horizon ring out to 110 km and the
// summit patches. One build makes ONE group of all of them; the group is swapped in with a 1 s dither
// cross-fade and the old one is kept until the new one is whole (two material sets, A and B).
//
// Builds are generators run in pieces by their own Slicer: ticked only when the cell stream is idle (the
// cells keep their budget), with a small starvation guard so a ride that never lets the stream rest still
// gets its far ground.
import { rangeAir } from '../shared-scene/range-air'
import { mountainLight } from '../shared-scene/mountain-light'
import { weather2Off } from './weather-v2'
import { adoptMaterial } from './v2-look'
import { citySeatOf, reseatCities, type CitySeat, type FarNearGround } from './far-city-seat'
import * as THREE from 'three'
import { sampleGeometry } from './shader-warm'
import { DEM_HORIZON_ZOOM, DEM_PEAK_ZOOM, EARTH_R_REFRACTED_M, MAX_DEM_HORIZON_TILES, horizonGrid, horizonGridSteps, patchGrid, patchHeightAt, peakPlan, pickPeaks, ringHeightAt } from '../shared/horizon'
import { cellHash, cityTierFor, type BuiltGrid, type CityTier } from '../shared/city-far'
import { Slicer, pause, stepLabel, wait, type Steps } from '../shared/steps'
import type { LocalProjection } from '../shared/projection'
import { R2_ZOOM, farPlan, farState, recentre, tilesInSquare, type CoverRect, type FarCell, type FarPlan, type FarState } from '../v2/far-plan'
import { LONG_GRID_PIECE, crestHeight, longViewPlan } from '../v2/long-view'
import { buildFarTerrain, farGridStep, farHeightAt, seaQuads, type FarTerrain } from '../v2/far-terrain'
import { cityNight } from './town-glow'
import { engineDebug } from '../engine/debug'
import { compactIndex, upNormals } from './gpu-compact'
import { CITY_FREE, CITY_SKIP, buildCityBlocks, cityBoxGeometry, cityMaterial, type CityFarCtx } from '../shared-scene/city-far-scene'
import { withAlpenglow } from '../shared-scene/alpenglow'
import { groundColour } from './cell-builder'
import { facetFar } from './terrain-look'
import { mountOff, withMountFar } from './mountain-look'
import { disposeGroup } from './cell-stream'
import { FAR_HAZE_UNIFORMS, LONG_SKY_PARS, LONG_SKY_UNIFORMS, LONG_VIEW_UNIFORMS, backdropOff, clearAirOn, longViewOn } from './far-haze'
import type { BuiltUpCells, FarDem } from './far-data'
import { URBAN_MAP_UNIFORMS, cityGrainOn, fillUrbanMap, urbanRadius, urbanTint, withCityRank, withUrbanFar, type UrbanGrids } from './far-urban'
import { SKY_CAP_K, SKY_CORE_R, SKY_RANK_R, coreAmount, placeRank, skyHeight, skyWeight, skylineBlocks, skylineMesh } from './far-skyline'
import { withFarSea } from './far-sea'
import { farDraw, farPatches, SINK_UNDER_NEAR_M } from '../shared-scene/far-draw'

/** Slice of the far build per frame while the cell stream rests, ms (a piece is one slice or less: the card's 8 ms) */
const PIECE_BUDGET_MS = 5
/** E7a-2: the slice a frame while a loader waits on the first horizon (the plane's loading screen), ms */
const FIRST_BUDGET_MS = 20
/** The stream busy this long without a pause: the far build gets STARVE_BUDGET_MS a frame regardless */
const STARVE_AFTER_MS = 5000
const STARVE_BUDGET_MS = 3
const FADE_MS = 1000
/** LV1: vertices coloured per piece of a ring or peak build */
const COLOUR_PIECE = 96
/** After a failed build, wait this long before trying again */
const RETRY_MS = 10000
/** The cities wait this long for their grids; a late grid is picked up by the next build */
const CITY_WAIT_MS = 12000
/** The near coverage grows back at this speed, metres a second (it shrinks at once) */
const COVER_GROW_MPS = 600
/** The Earth's curve is taken off from this distance (R1 is flat; no step at its edge) */
const CURVE_FROM_M = 4500
/** City blocks inside the near coverage by more than this are not drawn */
const CITY_HIDE_M = 150
const SEA_COLOUR = new THREE.Color('#4a7fa6')
const SEA_FLOOR_COLOUR = new THREE.Color('#5d8fb0')
/** City walls and roofs (linear RGB) */
const WALLS: Array<[number, number, number]> = [[0.62, 0.57, 0.5], [0.66, 0.62, 0.56], [0.55, 0.52, 0.49], [0.7, 0.64, 0.52]]
const ROOFS: Array<[number, number, number]> = [[0.34, 0.14, 0.1], [0.26, 0.24, 0.24], [0.4, 0.2, 0.14]]
/** LV3 (far cities on): the blocks in the pale town colours, roofs that catch the sun (light tile, pale grey, cream) */
const WALLS_URBAN: Array<[number, number, number]> = [[0.78, 0.72, 0.62], [0.82, 0.78, 0.7], [0.72, 0.69, 0.64], [0.84, 0.76, 0.6]]
const ROOFS_URBAN: Array<[number, number, number]> = [[0.66, 0.36, 0.24], [0.62, 0.6, 0.58], [0.72, 0.44, 0.3], [0.76, 0.72, 0.64]]
const NO_COVER = new THREE.Vector4(1e9, 1e9, -1e9, -1e9)
const TMP = new THREE.Color()

type Uniform<T> = { value: T }

export interface MatSet {
  fade: Uniform<THREE.Vector2>
  terrain: THREE.MeshLambertMaterial
  horizon: THREE.MeshLambertMaterial
  sea: THREE.MeshLambertMaterial
  city: THREE.MeshLambertMaterial
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * The far shader pieces on a Lambert material: the dither cross-fade (complementary between the two sets),
 * the Earth's curve about the camera from CURVE_FROM_M, and for the R2 ground the lowering under the near
 * rings (uHole = the rectangle the near rings fully cover, aLow = the lowest ground within a grid step).
 * City blocks keep cityMaterial's own rise and curve and only hide inside the coverage
 */
export function patchFar(m: THREE.MeshLambertMaterial, fade: Uniform<THREE.Vector2>, hole: Uniform<THREE.Vector4>, kind: 'ground' | 'ring' | 'city'): THREE.MeshLambertMaterial {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  // LV1: the long layered haze (far-haze.ts LONG_VIEW_GLSL, after the PF3 snap)
  const lv = longViewOn()
  const ca = clearAirOn()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uFade = fade
    sh.uniforms.uHole = hole
    sh.uniforms.farHazeS = FAR_HAZE_UNIFORMS.farHazeS
    sh.uniforms.farHazeB = FAR_HAZE_UNIFORMS.farHazeB
    if (lv) Object.assign(sh.uniforms, LONG_VIEW_UNIFORMS, LONG_SKY_UNIFORMS)
    const decl = `uniform vec4 uHole;\nvarying vec2 vFarXZ;\n${kind === 'ground' ? 'attribute float aLow;\n' : ''}`
    // F5: the world xz of the fragment, for the haze curve's blend with the distance outside the near cells' rectangle (fogWP: the fog chunk's world point)
    let vs = decl + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\n#ifdef USE_FOG\nvFarXZ = (modelMatrix * fogWP).xz;\n#endif')
    if (kind === 'city') {
      vs = vs.replace('#include <project_vertex>', `#include <project_vertex>
#ifdef USE_INSTANCING
{
  vec2 farC = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
  float farIn = min(min(farC.x - uHole.x, uHole.z - farC.x), min(farC.y - uHole.y, uHole.w - farC.y));
  if (farIn > ${CITY_HIDE_M.toFixed(1)}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
#endif`)
    } else {
      vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>
${kind === 'ground' ? `{
  float farIn = min(min(position.x - uHole.x, uHole.z - position.x), min(position.z - uHole.y, uHole.w - position.z));
  transformed.y = mix(transformed.y, aLow - ${SINK_UNDER_NEAR_M.toFixed(1)}, smoothstep(40.0, 400.0, farIn));
}` : ''}
{
  vec2 farD = position.xz - cameraPosition.xz;
  transformed.y -= max(dot(farD, farD) - ${(CURVE_FROM_M * CURVE_FROM_M).toFixed(1)}, 0.0) / ${(2 * EARTH_R_REFRACTED_M).toFixed(1)};
}`)
    }
    sh.vertexShader = vs
    sh.fragmentShader = 'uniform vec2 uFade;\nuniform vec4 uHole;\nvarying vec2 vFarXZ;\nuniform vec4 farHazeS;\nuniform vec2 farHazeB;\n' + (lv ? 'uniform vec2 farLongA;\n' + LONG_SKY_PARS : '') + sh.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
{
  float farH = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if ((farH < uFade.x) == (uFade.y > 0.5)) discard;
}`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|far-${kind}${backdropOff() ? '' : '|fh'}${lv ? '|lv' : ''}${ca ? '|ca' : ''}`
  // F5: the haze curve of the far rings (far-haze.ts); the fog chunk reads it under this define
  if (!backdropOff()) m.defines = { ...(m.defines ?? {}), RP_FARHAZE: '' }
  if (lv) m.defines = { ...(m.defines ?? {}), RP_LONGVIEW: '' }
  if (ca) m.defines = { ...(m.defines ?? {}), RP_CLEARAIR: '' }
  m.userData.shared = true
  // S6: the far cloud shade softens with the far haze (weather-v2.ts withFarShade, applied where the look adopts the material)
  if (!weather2Off()) m.userData.farWeather = true
  // The coverage rectangle the shader lowers the ground under (read by the dev hooks and the harness)
  m.userData.hole = hole
  return m
}

/** One set of the far materials (A or B of the cross-fade) */
export function makeFarMats(fade: Uniform<THREE.Vector2>, hole: Uniform<THREE.Vector4>, urban = false): MatSet {
  // P3: the far ground is cut into facets and catches the alpenglow like v1's far layer (world-scene.ts farGround)
  // S8: painted contours and rock beds on the mountains (mountain-look.ts); ?w3dmount=off leaves the chain as it was
  const mount0 = <M extends THREE.MeshLambertMaterial>(m: M): M => (mountOff() ? m : rangeAir(withMountFar(mountainLight(m))))
  // LV3: the town piece (post-fog lift, city lights) on the far ground and ring, only with far cities on
  // LV7: with the city grain the town share and colour come from the fine map in the shader
  const grain = urban && cityGrainOn()
  const mount = <M extends THREE.MeshLambertMaterial>(m: M): M => (urban ? withUrbanFar(mount0(m), grain) : mount0(m))
  const terrain = withAlpenglow(facetFar(mount(patchFar(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }), fade, hole, 'ground'))), true)
  const horizon = withAlpenglow(facetFar(mount(patchFar(new THREE.MeshLambertMaterial({ vertexColors: true }), fade, hole, 'ring'))), true)
  const sea0 = patchFar(new THREE.MeshLambertMaterial({ color: SEA_COLOUR, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }), fade, hole, 'ring')
  // LV3: the far sea in the near open sea's own colour (far-sea.ts: no seam where the near rings end), only with far cities on
  const sea = urban ? withFarSea(sea0) : sea0
  const city0 = cityNight(patchFar(cityMaterial((o) => new THREE.MeshLambertMaterial(o), { value: 1 }), fade, hole, 'city'))
  // LV4: place rank (post-fog lift, night glow) and the skyline's height with distance, only with far cities on
  const city = urban ? withCityRank(city0, grain) : city0
  return { fade, terrain, horizon, sea, city }
}

export interface FarBuild {
  group: THREE.Group
  plan: FarPlan
  state: FarState
  set: MatSet
  terrain: FarTerrain
  /** R2 z10 cells with their DEM tile held */
  cells: number
  cityBlocks: number
  cityCells: number
  /** TV landmarks (J13): the R3 peaks picked (x, z, ground height) and every city block's centre (x, z pairs) */
  peakList: Array<{ x: number; z: number; h: number }>
  cityXz: Float32Array
  /** The city blocks as one instanced mesh, and their seat on the live near cells (far cities on: far-city-seat.ts) */
  cityMesh: THREE.InstancedMesh | null
  seat: CitySeat | null
  hasRing: boolean
  peaks: number
  calls: number
  tris: number
  /** Main-thread ms of the build, and its longest piece */
  ms: number
  maxPieceMs: number
  /** The slowest pieces, `step:ms` */
  slow: string
  meshes: THREE.Mesh[]
  ranges: Array<ReturnType<typeof farDraw>>
  /** The colour rewrites (season, grids landed) of this build's meshes, and the ground stamp it was painted at */
  paints: Array<() => Steps<void>>
  paintStamp: number
}

export interface FarStats {
  /** LV3 (far cities on): the town boxes held, asked, failed, in flight, and whether the shown build is painted with them */
  urban?: { held: number; calls: number; failed: number; version: number; busy: number; painted: boolean }
  /** Far cities on: the blocks within reach of the near cells, their cells, those standing on near ground, the slowest re-seat */
  citySeat?: { blocks: number; cells: number; lifted: number; maxMs: number }
  /** R2 z10 cells of the shown build */
  cells: number
  horizon: boolean
  /** Draw calls and triangles of the shown build (a fading pair draws both: see callsNow) */
  calls: number
  tris: number
  callsNow: number
  trisNow: number
  buildMs: number
  maxPieceMs: number
  slow: string
  builds: number
  recentres: number
  building: boolean
  fading: boolean
  cityBlocks: number
  peaks: number
  failed: number
  /** Colour rewrites of the shown build (a season, a grid landed) */
  repaints: number
  demCalls: number
  builtCalls: number
  builtViaLine: number
  lastError: string
}

export interface FarProbeRay {
  az: number
  km: number
  hit: 'far' | 'horizon' | 'sky' | null
}

export interface FarProbeResult {
  rays: FarProbeRay[]
  far: number
  horizon: number
  sky: number
  nulls: number
}

/** The far ground's look (J10): the same palette, season and landcover as the near cells, so the valley floor matches */
export interface FarGround {
  colourAt(out: THREE.Color, alt: number, ny: number, x: number, z: number): THREE.Color
  /** Moves whenever a colour may have changed (a season, a grid landed) */
  stamp(): number
  /** Ask for the landcover of the cells; settles when they are answered or given up on */
  ensure(cells: readonly FarCell[]): Promise<void>
}

/** The far ground's landcover is waited for this long before the first paint (a later grid repaints) */
const GROUND_WAIT_MS = 3000
/** A repaint of the shown build gets this many ms a frame while the cells build, and PIECE_BUDGET_MS when they rest */
const REPAINT_BUSY_MS = 2

export interface FarRingsOptions {
  ground?: FarGround
  geo: { terrainDensity: number; drawDistance: number }
  /** Sea level in the frame (absolute-metre heights: 0) */
  seaY?: number
  dem: FarDem
  built: BuiltUpCells
  /** LV3: the coarse built-up share that turns the far ground to town (far cities on) */
  urban?: UrbanGrids
  /** Far cities on: the live near cells' drawn ground, the blocks inside them stand on it (far-city-seat.ts) */
  near?: FarNearGround
}

/** A promise that gives up waiting after ms (the work goes on; its result is only used if it came) */
function raceTimeout(p: Promise<unknown>, ms: number): Promise<unknown> {
  let timer = 0
  return Promise.race([p, new Promise((res) => { timer = window.setTimeout(res, ms) })]).finally(() => window.clearTimeout(timer))
}

export class FarRings {
  private readonly parent: THREE.Object3D
  private readonly proj: LocalProjection
  private readonly geo: FarRingsOptions['geo']
  private readonly seaY: number
  readonly dem: FarDem
  readonly built: BuiltUpCells
  readonly urban: UrbanGrids | null
  private readonly ground: FarGround | null
  private readonly near: FarNearGround | null
  private repaint: Steps<void> | null = null
  private repaints = 0
  /** statsNow()'s one object, its keys in stats()'s order */
  private readonly statsOut: FarStats = { cells: 0, horizon: false, calls: 0, tris: 0, callsNow: 0, trisNow: 0, buildMs: 0, maxPieceMs: 0, slow: '', builds: 0, recentres: 0, building: false, fading: false, cityBlocks: 0, peaks: 0, failed: 0, repaints: 0, demCalls: 0, builtCalls: 0, builtViaLine: 0, lastError: '' }
  private readonly hole: Uniform<THREE.Vector4> = { value: NO_COVER.clone() }
  private readonly sets: [MatSet, MatSet]
  private nextSet = 0
  private cur: FarBuild | null = null
  private fading: { old: FarBuild | null; t0: number } | null = null
  private slicer: Slicer<FarBuild> | null = null
  private ctl: AbortController | null = null
  private starvedSince = 0
  private retryAt = 0
  private rider: { x: number; z: number } | null = null
  /** LV1: the eye's height (absolute metres), for the flying reach */
  private eyeY: number | null = null
  private target: CoverRect | null = null
  private cover: CoverRect | null = null
  private coverAt = 0
  private builds = 0
  private recentres = 0
  private failed = 0
  private lastError = ''
  private disposed = false
  private readonly view = new THREE.Frustum()
  private readonly clip = new THREE.Matrix4()
  private readonly eye = new THREE.Vector3()
  drawnTris = 0
  drawnCalls = 0

  /** Called after Three updates camera matrices and before it builds the
   * render lists. Each side of a recenter fade keeps its own index ranges. */
  prepareDraw(camera: THREE.Camera): void {
    this.view.setFromProjectionMatrix(this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    this.eye.setFromMatrixPosition(camera.matrixWorld)
    this.drawnTris = this.drawnCalls = 0
    if (this.cur) this.drawBuild(this.cur)
    if (this.fading?.old) this.drawBuild(this.fading.old)
  }

  private drawBuild(b: FarBuild): void {
    this.drawnTris += b.tris
    this.drawnCalls += b.calls
    for (const range of b.ranges) {
      this.drawnTris += range.update(this.view, this.eye) - range.total
      this.drawnCalls += range.groups.length - 1
    }
  }

  constructor(parent: THREE.Object3D, proj: LocalProjection, opts: FarRingsOptions) {
    this.parent = parent
    this.proj = proj
    this.geo = opts.geo
    this.seaY = opts.seaY ?? 0
    if (opts.urban) URBAN_MAP_UNIFORMS.uUrbSeaY.value = this.seaY
    this.dem = opts.dem
    this.built = opts.built
    this.urban = opts.urban ?? null
    this.ground = opts.ground ?? null
    this.near = opts.urban ? opts.near ?? null : null
    this.sets = [this.makeSet(), this.makeSet()]
  }

  private makeSet(): MatSet {
    const set = makeFarMats({ value: new THREE.Vector2(1, 0) }, this.hole, !!this.urban)
    // The DEM can arrive between look sweeps. Both sides of the fade
    // must have their final haze, cloud and colour hooks before first use.
    for (const mat of [set.terrain, set.horizon, set.sea, set.city]) adoptMaterial(mat)
    return set
  }

  /** Compile-only stand-ins. Both sets share program keys. Match the
   * vertex colours of the relief and the instance colours of the city
   * without waiting for any terrain, shoreline or building geometry. */
  shaderSamples(): THREE.Mesh[] {
    const { terrain, horizon, sea, city } = this.sets[0]
    const plain = sampleGeometry()
    const relief = sampleGeometry(true)
    const blocks = new THREE.InstancedMesh(plain, city, 1)
    blocks.setColorAt(0, new THREE.Color())
    return [new THREE.Mesh(relief, terrain), new THREE.Mesh(relief, horizon), new THREE.Mesh(plain, sea), blocks]
  }

  /** The rider's place in the session frame: the rings are rebuilt around it when `recentre` says so */
  setRider(x: number, z: number): void {
    this.rider = { x, z }
  }

  /** LV1: the eye's height in the frame (the camera's y): a build started over LONG_VIEW_FLY_AGL_M above the ground reaches further */
  setEye(y: number): void {
    this.eyeY = y
  }

  /** LV1: the reach of the ring shown (the larger while two cross-fade), 0 before the first build */
  reachM(): number {
    return Math.max(this.cur?.plan.horizon.reachM ?? 0, this.fading?.old?.plan.horizon.reachM ?? 0)
  }

  /** The rectangle the near rings fully cover (far-plan coverRect); the far ground is lowered under it */
  setCover(rect: CoverRect | null): void {
    this.target = rect
  }

  /** One frame: the coverage and fade follow, a rebuild starts when the rider left, the build runs in its slice (`first`: a loader waits on it, a bigger slice) */
  tick(now: number, cellsBusy: boolean, first = false): void {
    if (this.disposed) return
    this.advanceCover(now)
    this.advanceFade(now)
    if (this.near) this.reseat()
    if (!this.slicer && !this.fading && this.rider && now >= this.retryAt && recentre(this.cur?.state ?? null, this.rider, this.proj)) this.start()
    if (!this.slicer) {
      this.starvedSince = 0
      this.tickRepaint(cellsBusy)
      return
    }
    this.repaint = null
    if (!cellsBusy) {
      this.starvedSince = 0
      this.slicer.tick(first ? FIRST_BUDGET_MS : PIECE_BUDGET_MS)
    } else {
      if (!this.starvedSince) this.starvedSince = now
      if (now - this.starvedSince > STARVE_AFTER_MS) this.slicer.tick(STARVE_BUDGET_MS)
    }
  }

  /** The shown build's colours follow the ground look (a season, a grid landed): rewritten in slices, nearest the budget */
  private tickRepaint(cellsBusy: boolean): void {
    const cur = this.cur
    const ground = this.ground
    if (!cur || !ground || this.fading) return
    if (!this.repaint) {
      if (cur.paintStamp === this.stampNow()) return
      const stamp = this.stampNow()
      const jobs = cur.paints
      this.repaint = (function* () {
        for (const j of jobs) yield* j()
        cur.paintStamp = stamp
      })()
    }
    const t0 = performance.now()
    const budget = cellsBusy ? REPAINT_BUSY_MS : PIECE_BUDGET_MS
    while (performance.now() - t0 < budget) {
      const r = this.repaint.next()
      if (r.done) {
        this.repaint = null
        this.repaints++
        return
      }
    }
  }

  private advanceCover(now: number): void {
    const dt = this.coverAt ? Math.min(0.25, (now - this.coverAt) / 1000) : 0
    this.coverAt = now
    const t = this.target
    if (!t) this.cover = null
    else if (!this.cover) this.cover = { ...t }
    else {
      const g = COVER_GROW_MPS * dt
      const c = this.cover
      // Smaller at once, bigger at a walking pace
      c.minX = t.minX > c.minX ? t.minX : Math.max(t.minX, c.minX - g)
      c.minZ = t.minZ > c.minZ ? t.minZ : Math.max(t.minZ, c.minZ - g)
      c.maxX = t.maxX < c.maxX ? t.maxX : Math.min(t.maxX, c.maxX + g)
      c.maxZ = t.maxZ < c.maxZ ? t.maxZ : Math.min(t.maxZ, c.maxZ + g)
    }
    if (this.cover) this.hole.value.set(this.cover.minX, this.cover.minZ, this.cover.maxX, this.cover.maxZ)
    else this.hole.value.copy(NO_COVER)
  }

  private advanceFade(now: number): void {
    const f = this.fading
    if (!f || !this.cur) return
    const p = Math.min(1, (now - f.t0) / FADE_MS)
    this.cur.set.fade.value.set(p, 0)
    if (f.old) f.old.set.fade.value.set(p, 1)
    if (p >= 1) {
      if (f.old) disposeGroup(f.old.group)
      this.cur.set.fade.value.set(1, 0)
      this.fading = null
    }
  }

  private start(): void {
    const rider = this.rider!
    let plan = farPlan(rider, this.proj, this.geo)
    if (longViewOn()) {
      // LV1: the reach by tier and by the eye's height over the ground under it (unknown ground: not flying)
      const g = this.dem.heightAt(rider.x, rider.z, R2_ZOOM) ?? this.dem.heightAt(rider.x, rider.z, DEM_HORIZON_ZOOM)
      const agl = this.eyeY !== null && g !== null ? this.eyeY - g : 0
      plan = { ...plan, horizon: longViewPlan(plan.horizon, this.geo, agl) }
    }
    const set = this.sets[this.nextSet]
    const ctl = new AbortController()
    this.ctl = ctl
    this.slicer = new Slicer(
      this.build(plan, ctl.signal, set),
      (b) => this.finish(b),
      (e) => {
        this.slicer = null
        this.ctl = null
        this.failed++
        this.lastError = e instanceof Error ? e.message : String(e)
        this.retryAt = performance.now() + RETRY_MS
      },
    )
  }

  private finish(b: FarBuild): void {
    const st = this.slicer?.stats
    this.slicer = null
    this.ctl = null
    if (this.disposed) {
      disposeGroup(b.group)
      return
    }
    b.ms = +(st?.totalMs ?? 0).toFixed(1)
    b.maxPieceMs = +(st?.maxMs ?? 0).toFixed(2)
    b.slow = (st?.top ?? []).map(([ms, at]) => `${at}:${ms}`).join(' ')
    const old = this.cur
    if (old) this.recentres++
    this.builds++
    this.nextSet = 1 - this.nextSet
    this.parent.add(b.group)
    b.set.fade.value.set(0, 0)
    if (old) old.set.fade.value.set(0, 1)
    this.cur = b
    this.fading = { old, t0: performance.now() }
    if (this.near) this.reseat()
  }

  /** Far cities on: the shown builds' blocks inside live near cells stand on their drawn ground (only the cells that changed) */
  private reseat(): void {
    const near = this.near!
    for (const b of [this.cur, this.fading?.old]) {
      if (!b?.cityMesh) continue
      b.seat ??= citySeatOf(b.cityMesh, near, b.plan.centre)
      reseatCities(b.seat, b.cityMesh, near)
    }
  }

  /** One build: the data, then the ground, sea, cities, ring and peaks as one group */
  private *build(plan: FarPlan, signal: AbortSignal, set: MatSet): Steps<FarBuild> {
    const { proj, dem, built, seaY } = this
    stepLabel.now = 'plan'
    const cx = plan.centre.x
    const cz = plan.centre.z
    const clipCells = tilesInSquare(cx, cz, plan.clipM, R2_ZOOM, proj)
    // LV1: a plan made with the long view on (longViewPlan adds maxTiles)
    const lvTiles = (plan.horizon as { maxTiles?: number }).maxTiles
    const lv = lvTiles !== undefined
    const maxHz = lvTiles ?? MAX_DEM_HORIZON_TILES
    const hzTiles = tilesInSquare(cx, cz, plan.horizon.reachM, DEM_HORIZON_ZOOM, proj).slice(0, maxHz)
    dem.retain(new Set([...clipCells, ...hzTiles].map((c) => c.key)))
    built.retain(new Set(plan.cells.map((c) => c.key)))
    const demReady = dem.ensure([...clipCells, ...hzTiles], signal)
    const builtReady = built.ensure(plan.cells, signal)
    const paintStamp = this.stampNow()
    const groundReady = this.ground ? this.ground.ensure(clipCells) : null
    // LV3: the town share past R2, asked after R2's own cells (the anonymous limit is shared); a late box repaints
    const urban = this.urban
    const urbanReady = urban ? builtReady.catch(() => undefined).then(() => urban.ensure(cx, cz, signal)) : null
    stepLabel.now = 'wait dem'
    yield* wait(demReady)
    if (groundReady) {
      stepLabel.now = 'wait ground'
      yield* wait(raceTimeout(groundReady, GROUND_WAIT_MS))
    }
    if (urbanReady) {
      stepLabel.now = 'wait urban'
      yield* wait(raceTimeout(urbanReady, GROUND_WAIT_MS))
    }
    stepLabel.now = 'dem ready'
    if (signal.aborted) throw new Error('far build cancelled')
    const group = new THREE.Group()
    group.name = 'far rings'
    // F5: what the backdrop adds to the far look (haze curve + slope bands are shader/colour only; the banks are instances of the cumulus mesh, sky-clouds.ts)
    group.userData.backdrop = { haze: !backdropOff(), bands: !backdropOff(), bandTris: 0, bandCalls: 0 }
    const meshes: THREE.Mesh[] = []
    const ranges: FarBuild['ranges'] = []
    const add = function* (geo: THREE.BufferGeometry, mat: THREE.Material, kind: string, name: string): Steps<void> {
      const patches = engineDebug().gpuOff ? [] : yield* farPatches(geo)
      const mesh = new THREE.Mesh(geo, patches.length ? [mat] : mat)
      // Let opaque roads, forest and near relief reject hidden fragments
      // before shading distant ridges. The late sky follows at .25.
      mesh.renderOrder = .1
      mesh.name = name
      mesh.userData.kind = kind
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = false
      group.add(mesh)
      if (patches.length) {
        ranges.push(farDraw(geo, patches))
        // Raycast all azimuths, including behind the camera. Single-material
        // Mesh.raycast ignores draw groups and shares the same index buffer.
        const probe = new THREE.Mesh(geo, mat)
        probe.userData.kind = kind
        meshes.push(probe)
      } else meshes.push(mesh)
    }
    const paints: Array<() => Steps<void>> = []
    const colour = this.colourFn(plan.centre)
    // LV3: each far vertex's town share (aUrban) for the shader's lift and lights, rewritten with the colours
    const urbanAttr = function* (geo: THREE.BufferGeometry): Steps<void> {
      if (!urban) return
      const a = new Float32Array((geo.getAttribute('position') as THREE.BufferAttribute).count)
      geo.setAttribute('aUrban', new THREE.BufferAttribute(a, 1))
      yield* urbanShares(geo, urban, cx, cz)
      paints.push(() => urbanShares(geo, urban, cx, cz))
    }
    if (urban) {
      // LV3: the near map the cells' ground reads (filled now, again when a box lands)
      stepLabel.now = 'urban map'
      const grain = cityGrainOn()
      yield* fillUrbanMap(urban, cx, cz, grain)
      paints.push(() => fillUrbanMap(urban, cx, cz, grain))
    }
    let tris = 0
    let calls = 0

    stepLabel.now = 'terrain grid'
    // R2: one grid over the clip square, the DEM's z10 heights (z8 where a z10 tile is missing)
    const heightZ10 = (x: number, z: number) => dem.heightAt(x, z, R2_ZOOM) ?? dem.heightAt(x, z, DEM_HORIZON_ZOOM)
    const terrain = yield* buildFarTerrain({
      clip: { minX: cx - plan.clipM, minZ: cz - plan.clipM, maxX: cx + plan.clipM, maxZ: cz + plan.clipM },
      step: farGridStep(this.geo.terrainDensity, engineDebug().denseTerrain),
      heightAt: heightZ10,
      seaY,
    })
    yield
    if (terrain.idx.length) {
      stepLabel.now = 'terrain geometry'
      const geo = yield* this.terrainGeometry(terrain, plan.centre)
      yield* urbanAttr(geo)
      yield* add(geo, set.terrain, 'far-terrain', 'far terrain')
      paints.push(() => repaintTerrain(geo, terrain, seaY, colour))
      tris += terrain.idx.length / 3
      calls++
    }
    stepLabel.now = 'sea'
    const quads = seaQuads(terrain, seaY)
    yield
    if (quads.length) {
      const geo = seaGeometry(terrain, quads, seaY)
      yield* add(geo, set.sea, 'sea', 'far sea')
      tris += quads.length * 2
      calls++
    }

    let cityBlocks = 0
    let cityXz: Float32Array = new Float32Array(0)
    let cityMeshOut: THREE.InstancedMesh | null = null
    let cityCells = 0
    const drawDistance = () => this.geo.drawDistance
    const cityCtx = (...a: Parameters<FarRings['cityCtx']>) => this.cityCtx(...a)
    // The cities into one instanced mesh. `drawn`: the ground drawn at a point (far cities on: the R2 grid, the ring's and the peak
    // patches' own triangles, the highest of them), so a block stands on what is seen there; null: the R2 grid's, else the DEM's
    const cities = function* (drawn: ((x: number, z: number) => number | null) | null): Steps<void> {
      stepLabel.now = 'cities'
      // The cities, per z10 cell (nearest first) into one instanced mesh; a grid that is late waits for the next build
      yield* wait(raceTimeout(builtReady, CITY_WAIT_MS))
      stepLabel.now = 'cities'
      if (signal.aborted) throw new Error('far build cancelled')
      const tier = cityTierFor(drawDistance())
      let room = tier.maxBlocks
      const parts: THREE.InstancedMesh[] = []
      // The R2 blocks stand only where the R2 grid is drawn (as before), on the highest ground drawn there (the ring pokes over its edge)
      const r2Drawn = drawn && ((x: number, z: number) => (farHeightAt(terrain, x, z) === null ? null : drawn(x, z)))
      for (const cell of plan.cells) {
        const grid = built.grid(cell.key)
        if (!grid || room <= 0) continue
        const ctx = cityCtx(cell, grid, terrain, { ...tier, maxBlocks: room }, plan.centre, r2Drawn)
        const res = yield* buildCityBlocks(ctx, set.city)
        if (res.mesh) {
          parts.push(res.mesh)
          room -= res.count
          cityCells++
        }
        yield
      }
      // LV4: the skyline past the R2 blocks, from the coarse grids, into the same instanced mesh
      if (urban && urban.grids().length) {
        stepLabel.now = 'skyline'
        const rs = plan.cells
        const skip = rs.length ? { x0: Math.min(...rs.map((c) => c.minX)), z0: Math.min(...rs.map((c) => c.minZ)), x1: Math.max(...rs.map((c) => c.maxX)), z1: Math.max(...rs.map((c) => c.maxZ)) } : null
        const blocks = yield* skylineBlocks({
          grids: urban.grids(),
          toLocal: (lng, lat) => proj.toLocal(lng, lat),
          density: (x, z, r) => urban.density(x, z, r),
          centre: plan.centre,
          skip,
          cap: Math.round(tier.maxBlocks * SKY_CAP_K),
          ...(cityGrainOn() ? { grain: true, merge: true } : {}),
        })
        const ringBase = (x: number, z: number) => dem.heightAt(x, z, DEM_HORIZON_ZOOM) ?? dem.heightAt(x, z, R2_ZOOM)
        const ringH = (x: number, z: number) => (lv ? crestHeight(ringBase, plan.horizon, cx, cz, x, z, plan.clipM) : ringBase(x, z))
        const sky = skylineMesh(blocks, drawn ?? ((x, z) => {
          const y = farHeightAt(terrain, x, z) ?? ringH(x, z)
          return y === null || y < seaY + 0.8 ? null : y
        }), WALLS_URBAN, set.city, plan.centre)
        if (sky) {
          parts.push(sky)
          cityCells++
        }
        yield
      }
      const cityMesh = mergeCityMeshes(parts, set.city)
      if (cityMesh) {
        cityMeshOut = cityMesh
        cityBlocks = cityMesh.count
        cityXz = new Float32Array(cityBlocks * 2)
        const im = cityMesh.instanceMatrix.array
        for (let k = 0; k < cityBlocks; k++) {
          cityXz[2 * k] = im[16 * k + 12]
          cityXz[2 * k + 1] = im[16 * k + 14]
        }
        cityMesh.frustumCulled = false
        group.add(cityMesh)
        tris += cityMesh.count * 10
        calls++
      }
      yield
    }
    // Far cities off: the cities before the ring, as they always were
    if (!urban) yield* cities(null)

    // R3: the horizon ring around the build's centre, sunk under R2 where that exists; the summits as finer patches
    const hz = plan.horizon
    const x0 = terrain.x0
    const z0 = terrain.z0
    const x1 = terrain.x0 + (terrain.nx - 1) * terrain.step
    const z1 = terrain.z0 + (terrain.nz - 1) * terrain.step
    const heightHz = (x: number, z: number) => dem.heightAt(x, z, DEM_HORIZON_ZOOM)
    const sinkAt = (x: number, z: number) => {
      const inside = Math.min(x - x0, x1 - x, z - z0, z1 - z)
      if (inside <= 0 || farHeightAt(terrain, x, z) === null) return 0
      return 40 + 560 * smoothstep(0, 2500, inside)
    }
    let asked = 0
    let got = 0
    stepLabel.now = 'ring grid'
    // LV1: beyond the R2 square the ring takes the crest about each vertex, not a point
    const ringAt = (x: number, z: number) => heightHz(x, z) ?? dem.heightAt(x, z, R2_ZOOM)
    const crest = lv
    const gridIn = {
      plan: hz,
      cx,
      cz,
      heightAt: (x: number, z: number) => {
        asked++
        const h = crest ? crestHeight(ringAt, hz, cx, cz, x, z, plan.clipM) : ringAt(x, z)
        if (h !== null) got++
        return h
      },
      sinkAt,
      floorY: seaY - 2,
    }
    // LV2: the dense ring (256 x 30 at High, seven samples a vertex) goes up in pieces
    const ring = lv ? yield* horizonGridSteps(gridIn, LONG_GRID_PIECE) : horizonGrid(gridIn)
    yield
    let hasRing = false
    let peakCount = 0
    // The ring's and the peak patches' drawn ground, for the far cities that stand on them
    let ringPos: Float32Array | null = null
    const patches: Array<{ x: number; z: number; sizeM: number; stepM: number; pos: Float32Array }> = []
    const peakList: Array<{ x: number; z: number; h: number }> = []
    stepLabel.now = 'peaks'
    if (got > asked * 0.6) {
      const pp = peakPlan(this.geo)
      const pts: Array<{ x: number; z: number; h: number }> = []
      const eyeY = (heightZ10(cx, cz) ?? 0) + 2
      for (let r = 16000; r <= hz.reachM; r += 2000) {
        for (let k = 0; k < 360; k++) {
          const x = cx + Math.cos((k * Math.PI) / 180) * r
          const z = cz + Math.sin((k * Math.PI) / 180) * r
          const h = heightHz(x, z)
          // Only the ground standing at least minRiseM over the eye can be a summit (pickPeaks asks the same)
          if (h !== null && h - eyeY >= 1200) pts.push({ x, z, h })
        }
        if (pause(r / 2000, 1)) yield
      }
      const peaks = pickPeaks(pts, { x: cx, y: eyeY, z: cz }, pp.count, { minRiseM: 1200, minDistM: 16000, sepM: pp.sizeM })
      yield
      if (peaks.length) {
        const half = pp.sizeM / 2
        const want = new Map<string, FarCell>()
        for (const pk of peaks) for (const t of tilesInSquare(pk.x, pk.z, half, DEM_PEAK_ZOOM, proj)) want.set(t.key, t)
        yield* wait(dem.ensure([...want.values()].slice(0, 12), signal))
        if (signal.aborted) throw new Error('far build cancelled')
        stepLabel.now = 'peak patches'
        const P: number[] = []
        const I: number[] = []
        for (const pk of peaks) {
          const g = patchGrid(pk.x, pk.z, pp.sizeM, pp.stepM, (x, z) => dem.heightAt(x, z, DEM_PEAK_ZOOM) ?? heightHz(x, z), sinkAt, 450)
          const base = P.length / 3
          patches.push({ x: pk.x, z: pk.z, sizeM: pp.sizeM, stepM: pp.stepM, pos: g.pos })
          for (let k = 0; k < g.pos.length; k++) P.push(g.pos[k])
          for (let k = 0; k < g.idx.length; k++) I.push(g.idx[k] + base)
          // The ring under the patch sinks out of the depth fight
          for (let q = 0; q < ring.raw.length; q++) {
            if (Math.abs(ring.pos[3 * q] - pk.x) < half + 1500 && Math.abs(ring.pos[3 * q + 2] - pk.z) < half + 1500) ring.pos[3 * q + 1] -= 300
          }
          yield
        }
        stepLabel.now = 'peak geometry'
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
        geo.setIndex(I)
        yield
        geo.computeVertexNormals()
        yield
        const peakAlt = (x: number, z: number, y: number) => y + sinkAt(x, z)
        geo.setAttribute('color', yield* ringColourSteps(geo, peakAlt, seaY, colour))
        paints.push(() => repaintRing(geo, peakAlt, seaY, colour))
        yield* urbanAttr(geo)
        geo.computeBoundingSphere()
        yield* add(geo, set.horizon, 'horizon', 'peaks')
        tris += I.length / 3
        calls++
        peakCount = peaks.length
        for (const pk of peaks) peakList.push({ x: pk.x, z: pk.z, h: pk.h })
        yield
      }
      stepLabel.now = 'ring geometry'
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(ring.pos, 3))
      geo.setIndex(new THREE.BufferAttribute(ring.idx, 1))
      compactIndex(geo)
      geo.computeVertexNormals()
      yield
      stepLabel.now = 'ring colours'
      // Colour by the height before the sinking (ring.raw), sea colour at and under sea level
      const ringAlt = (_x: number, _z: number, _y: number, q: number) => ring.raw[q]
      geo.setAttribute('color', yield* ringColourSteps(geo, ringAlt, seaY, colour))
      paints.push(() => repaintRing(geo, ringAlt, seaY, colour))
      yield* urbanAttr(geo)
      geo.computeBoundingSphere()
      yield* add(geo, set.horizon, 'horizon', 'horizon ring')
      tris += ring.idx.length / 3
      calls++
      hasRing = true
      ringPos = ring.pos
    }
    yield
    if (urban) {
      // Far cities on: the cities after the ring and the peaks, on the ground drawn there. The ring is 2-3 km between rings at
      // 30 km and its triangles span a town's valley well above the floor the DEM gives at the block: the blocks stood under it
      const drawnAt = (x: number, z: number): number | null => {
        let y = farHeightAt(terrain, x, z)
        const r = ringPos ? ringHeightAt(ringPos, hz, cx, cz, x, z) : null
        if (r !== null && (y === null || r > y)) y = r
        for (const p of patches) {
          const h = patchHeightAt(p.pos, p.x, p.z, p.sizeM, p.stepM, x, z)
          if (h !== null && (y === null || h > y)) y = h
        }
        return y === null || y < seaY + 0.8 ? null : y
      }
      yield* cities(drawnAt)
    }
    return {
      group,
      plan,
      state: farState(plan),
      set,
      terrain,
      cells: plan.cells.filter((c) => dem.has(c)).length,
      cityBlocks,
      cityCells,
      peakList,
      cityXz,
      cityMesh: cityMeshOut,
      seat: null,
      hasRing,
      peaks: peakCount,
      calls,
      tris: Math.round(tris),
      ms: 0,
      maxPieceMs: 0,
      slow: '',
      meshes,
      ranges,
      paints,
      paintStamp,
    }
  }

  /** The colour of a far vertex: the ground look where there is one, else the neutral palette */
  private colourFn(centre?: { x: number; z: number }): (out: THREE.Color, alt: number, ny: number, x: number, z: number) => THREE.Color {
    const g = this.ground
    const base: (out: THREE.Color, alt: number, ny: number, x: number, z: number) => THREE.Color = g ? (out, alt, ny, x, z) => g.colourAt(out, alt, ny, x, z) : (out, alt, ny, x, z) => groundColour(out, alt, ny, 0, x, z)
    const urban = this.urban
    if (!urban || !centre) return base
    // LV7: with the city grain the far shader lays the town colour from the fine map (a crisp edge), not the vertices
    if (cityGrainOn()) return base
    // LV3: the ground turned to town by its built share, filtered about as wide as the far mesh's spacing there
    return (out, alt, ny, x, z) => urbanTint(base(out, alt, ny, x, z), urban.density(x, z, urbanRadius(Math.hypot(x - centre.x, z - centre.z))), x, z)
  }

  /** The stamp the shown build's colours were painted at: the ground look's, moved by a town box landing (LV3) */
  private stampNow(): number {
    return (this.ground?.stamp() ?? 0) + (this.urban ? this.urban.version * 1e7 : 0)
  }

  /** Heights, normals, colours and the lowering attribute of the R2 grid, in pieces of rows */
  private *terrainGeometry(t: FarTerrain, centre?: { x: number; z: number }): Steps<THREE.BufferGeometry> {
    const colour = this.colourFn(centre)
    const { nx, nz, step, h } = t
    const nv = nx * nz
    const pos = new Float32Array(nv * 3)
    const nor = new Float32Array(nv * 3)
    const col = new Float32Array(nv * 3)
    const low = new Float32Array(nv)
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const q = j * nx + i
        if (pause(q, COLOUR_PIECE)) yield
        const x = t.x0 + i * step
        const z = t.z0 + j * step
        const y = h[q]
        pos[3 * q] = x
        pos[3 * q + 2] = z
        if (Number.isNaN(y)) {
          nor[3 * q + 1] = 1
          continue
        }
        pos[3 * q + 1] = y
        low[q] = t.low[q]
        const hl = i > 0 && !Number.isNaN(h[q - 1]) ? h[q - 1] : y
        const hr = i < nx - 1 && !Number.isNaN(h[q + 1]) ? h[q + 1] : y
        const hu = j > 0 && !Number.isNaN(h[q - nx]) ? h[q - nx] : y
        const hd = j < nz - 1 && !Number.isNaN(h[q + nx]) ? h[q + nx] : y
        const gx = (hr - hl) / (2 * step)
        const gz = (hd - hu) / (2 * step)
        const ny = 1 / Math.sqrt(1 + gx * gx + gz * gz)
        nor[3 * q] = -gx * ny
        nor[3 * q + 1] = ny
        nor[3 * q + 2] = -gz * ny
        if (t.sea && t.sea[q] && y < this.seaY + 0.5) TMP.copy(SEA_FLOOR_COLOUR)
        else colour(TMP, y, ny, x, z)
        col[3 * q] = TMP.r
        col[3 * q + 1] = TMP.g
        col[3 * q + 2] = TMP.b
      }
    }
    yield
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geo.setAttribute('aLow', new THREE.BufferAttribute(low, 1))
    geo.setIndex(new THREE.BufferAttribute(t.idx, 1))
    compactIndex(geo)
    geo.computeBoundingSphere()
    return geo
  }

  private cityCtx(cell: FarCell, grid: BuiltGrid, terrain: FarTerrain, tier: CityTier, rider: { x: number; z: number }, drawn: ((x: number, z: number) => number | null) | null = null): CityFarCtx {
    const { proj, seaY } = this
    return {
      grid,
      tier,
      proj,
      bounds: { x0: cell.minX, z0: cell.minZ, x1: cell.maxX, z1: cell.maxZ },
      rider,
      // Only the blocks inside this cell's own lng/lat box (a neighbour's grid places the rest)
      kindAt: (x, z) => {
        const [lng, lat] = proj.toLngLat(x, z)
        return lng >= cell.west && lng < cell.east && lat >= cell.south && lat < cell.north ? CITY_FREE : CITY_SKIP
      },
      groundAt: drawn ?? ((x, z) => {
        const y = farHeightAt(terrain, x, z)
        return y === null || y < seaY + 0.8 ? null : y
      }),
      curveAt: () => 1,
      colours: () => (this.urban ? { walls: WALLS_URBAN, roofs: ROOFS_URBAN } : { walls: WALLS, roofs: ROOFS }),
      houseCullM: 0,
      rankAt: this.urban ? (x, z): [number, number, number] => [placeRank(this.urban!.density(x, z, SKY_RANK_R)), skyWeight(coreAmount(this.urban!.density(x, z, SKY_CORE_R))), 0] : undefined,
      heightOf: this.urban
        ? (x, z, h) => {
            const u = this.urban!
            const k = (s: number) => cellHash(Math.floor(x / 150), Math.floor(z / 150), s)
            return skyHeight(h, coreAmount(u.density(x, z, SKY_CORE_R)), placeRank(u.density(x, z, SKY_RANK_R)), k(4), k(5))
          }
        : undefined,
    }
  }

  /**
   * The far landmark a TV shot can look toward (J13): the highest R3 peak, else the nearest city block to (x, z). Null: none built yet.
   * Positions are the ones the meshes stand at (the peak patches are the DEM's own heights, the blocks the instance centres)
   */
  landmark(x: number, z: number): { kind: 'peak' | 'city'; x: number; z: number } | null {
    const c = this.cur
    if (!c) return null
    let best: { x: number; z: number; h: number } | null = null
    for (const p of c.peakList) if (!best || p.h > best.h) best = p
    if (best) return { kind: 'peak', x: best.x, z: best.z }
    let bd = Infinity
    let bi = -1
    for (let k = 0; k < c.cityXz.length / 2; k++) {
      const d = (c.cityXz[2 * k] - x) ** 2 + (c.cityXz[2 * k + 1] - z) ** 2
      if (d < bd) {
        bd = d
        bi = k
      }
    }
    return bi >= 0 ? { kind: 'city', x: c.cityXz[2 * bi], z: c.cityXz[2 * bi + 1] } : null
  }

  /**
   * S5 town glow: the horizontal unit direction from (x, z) toward the far city blocks (weighted by nearness, so the nearest mass wins)
   * and how much there is of it, 0..1 (600 blocks and up is full). Null: no city built
   */
  townGlow(x: number, z: number): { dx: number; dz: number; amount: number } | null {
    const c = this.cur
    if (!c || c.cityXz.length < 2) return null
    let sx = 0
    let sz = 0
    let w = 0
    const n = c.cityXz.length / 2
    for (let k = 0; k < n; k++) {
      const dx = c.cityXz[2 * k] - x
      const dz = c.cityXz[2 * k + 1] - z
      const d = Math.hypot(dx, dz)
      if (d < 1) continue
      const wk = 1 / (1 + (d / 2500) ** 2)
      sx += (dx / d) * wk
      sz += (dz / d) * wk
      w += wk
    }
    const len = Math.hypot(sx, sz)
    if (len < 1e-6 || w <= 0) return null
    return { dx: sx / len, dz: sz / len, amount: Math.min(1, w / 120) * Math.min(1, len / w * 1.6) }
  }

  stats(): FarStats {
    // LV3: the town boxes' state only with far cities on (the ride's stats keep their keys)
    const seat = this.cur?.seat
    return this.urban ? { ...this.statsNow(), urban: { ...this.urban.stats(), painted: !!this.cur && this.cur.paintStamp === this.stampNow() }, ...(seat ? { citySeat: { blocks: seat.idx.length, cells: seat.cells, lifted: seat.lifted, maxMs: +seat.maxMs.toFixed(2) } } : {}) } : { ...this.statsNow() }
  }

  /** stats() into one reused object (E4: the per-frame readers allocate nothing); read it before the next call */
  statsNow(): Readonly<FarStats> {
    const c = this.cur
    const f = this.fading?.old
    const o = this.statsOut
    o.cells = c?.cells ?? 0
    o.horizon = !!c?.hasRing
    o.calls = c?.calls ?? 0
    o.tris = c?.tris ?? 0
    o.callsNow = (c?.calls ?? 0) + (f?.calls ?? 0)
    o.trisNow = (c?.tris ?? 0) + (f?.tris ?? 0)
    o.buildMs = c?.ms ?? 0
    o.maxPieceMs = c?.maxPieceMs ?? 0
    o.slow = c?.slow ?? ''
    o.builds = this.builds
    o.recentres = this.recentres
    o.building = !!this.slicer
    o.fading = !!this.fading
    o.cityBlocks = c?.cityBlocks ?? 0
    o.peaks = c?.peaks ?? 0
    o.failed = this.failed
    o.repaints = this.repaints
    o.demCalls = this.dem.calls
    o.builtCalls = this.built.calls
    o.builtViaLine = this.built.viaLine
    o.lastError = this.lastError
    return o
  }

  /** The pieces' stats of the build in progress (for the dev probe) */
  sliceStats() {
    return this.slicer?.stats ?? null
  }

  /**
   * Dev probe: 16 rays from the eye (every 22.5 degrees) at each distance toward the DEM's ground there,
   * against the far meshes only (ground, sea, ring, peaks): far ground or sea = 'far', ring or peak = 'horizon',
   * nothing and no DEM there = 'sky', nothing where the DEM has ground = null (a hole)
   */
  probe(eye: THREE.Vector3, distancesM: readonly number[] = [8000, 40000]): FarProbeResult {
    const rays: FarProbeRay[] = []
    const meshes = this.cur?.meshes ?? []
    const rc = new THREE.Raycaster()
    const dir = new THREE.Vector3()
    for (const d of distancesM) {
      for (let k = 0; k < 16; k++) {
        const az = k * 22.5
        const a = (az * Math.PI) / 180
        const x = eye.x + Math.sin(a) * d
        const z = eye.z - Math.cos(a) * d
        const h = this.dem.heightAt(x, z, R2_ZOOM) ?? this.dem.heightAt(x, z, DEM_HORIZON_ZOOM)
        let hit: FarProbeRay['hit'] = null
        if (h === null) hit = 'sky'
        else {
          dir.set(x - eye.x, Math.max(h, this.seaY) - 5 - eye.y, z - eye.z).normalize()
          rc.set(eye, dir)
          rc.far = 400000
          const r = rc.intersectObjects(meshes, false)[0]
          if (r) hit = r.object.userData.kind === 'horizon' ? 'horizon' : 'far'
        }
        rays.push({ az, km: d / 1000, hit })
      }
    }
    const n = (v: FarProbeRay['hit']) => rays.filter((r) => r.hit === v).length
    return { rays, far: n('far'), horizon: n('horizon'), sky: n('sky'), nulls: n(null) }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.slicer?.cancel()
    this.ctl?.abort()
    this.slicer = null
    if (this.cur) disposeGroup(this.cur.group)
    if (this.fading?.old) disposeGroup(this.fading.old.group)
    this.cur = null
    this.fading = null
    for (const s of this.sets) for (const m of [s.terrain, s.horizon, s.sea, s.city]) m.dispose()
  }
}

/** The sea's quads (lower-left vertex indices of the grid) as flat triangles at sea level */
function seaGeometry(t: FarTerrain, quads: number[], seaY: number): THREE.BufferGeometry {
  const remap = new Int32Array(t.nx * t.nz).fill(-1)
  const P: number[] = []
  const I: number[] = []
  const vert = (q: number) => {
    if (remap[q] < 0) {
      remap[q] = P.length / 3
      const i = q % t.nx
      const j = (q - i) / t.nx
      P.push(t.x0 + i * t.step, seaY, t.z0 + j * t.step)
    }
    return remap[q]
  }
  for (const a of quads) {
    const b = a + 1
    const c = a + t.nx
    const d = c + 1
    I.push(vert(a), vert(c), vert(b), vert(b), vert(c), vert(d))
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  // P3: the sea is flat, every normal is (0, 1, 0): the shared attribute
  geo.setAttribute('normal', upNormals(P.length))
  geo.setIndex(I)
  geo.computeBoundingSphere()
  return geo
}

type FarColour = (out: THREE.Color, alt: number, ny: number, x: number, z: number) => THREE.Color

/** The R2 grid's colours rewritten in place, in pieces of rows */
function* repaintTerrain(geo: THREE.BufferGeometry, t: FarTerrain, seaY: number, colour: FarColour): Steps<void> {
  const attr = geo.getAttribute('color') as THREE.BufferAttribute
  const pos = geo.getAttribute('position')
  const nor = geo.getAttribute('normal')
  const col = attr.array as Float32Array
  for (let j = 0; j < t.nz; j++) {
    for (let i = 0; i < t.nx; i++) {
      const q = j * t.nx + i
      if (pause(q, COLOUR_PIECE)) yield
      const y = t.h[q]
      if (Number.isNaN(y)) continue
      if (t.sea && t.sea[q] && y < seaY + 0.5) TMP.copy(SEA_FLOOR_COLOUR)
      else colour(TMP, y, nor.getY(q), pos.getX(q), pos.getZ(q))
      col[3 * q] = TMP.r
      col[3 * q + 1] = TMP.g
      col[3 * q + 2] = TMP.b
    }
  }
  attr.needsUpdate = true
}

/** A ring's or patch's colours rewritten in place, in pieces */
function* repaintRing(geo: THREE.BufferGeometry, altOf: (x: number, z: number, y: number, q: number) => number, seaY: number, colour: FarColour): Steps<void> {
  const attr = geo.getAttribute('color') as THREE.BufferAttribute
  const pos = geo.getAttribute('position')
  const nor = geo.getAttribute('normal')
  const col = attr.array as Float32Array
  for (let q = 0; q < pos.count; q++) {
    if (pause(q, COLOUR_PIECE)) yield
    const x = pos.getX(q)
    const z = pos.getZ(q)
    const alt = altOf(x, z, pos.getY(q), q)
    if (alt <= seaY + 0.5) TMP.copy(SEA_FLOOR_COLOUR)
    else colour(TMP, alt, Math.max(0, nor.getY(q)), x, z)
    col[3 * q] = TMP.r
    col[3 * q + 1] = TMP.g
    col[3 * q + 2] = TMP.b
  }
  attr.needsUpdate = true
}

/** Bound the number of biome and landcover lookups per slice, including repaints. */
function* ringColourSteps(geo: THREE.BufferGeometry, altOf: (x: number, z: number, y: number, q: number) => number, seaY: number, colour: FarColour): Steps<THREE.BufferAttribute> {
  const pos = geo.getAttribute('position')
  const nor = geo.getAttribute('normal')
  const col = new Float32Array(pos.count * 3)
  for (let q = 0; q < pos.count; q++) {
    if (pause(q, COLOUR_PIECE)) yield
    const x = pos.getX(q)
    const z = pos.getZ(q)
    const alt = altOf(x, z, pos.getY(q), q)
    if (alt <= seaY + 0.5) TMP.copy(SEA_FLOOR_COLOUR)
    else colour(TMP, alt, Math.max(0, nor.getY(q)), x, z)
    col[3 * q] = TMP.r
    col[3 * q + 1] = TMP.g
    col[3 * q + 2] = TMP.b
  }
  return new THREE.BufferAttribute(col, 3)
}

/** The per-cell city meshes as one instanced mesh (one draw call), their buffers copied over and freed */
function mergeCityMeshes(parts: THREE.InstancedMesh[], mat: THREE.Material): THREE.InstancedMesh | null {
  if (!parts.length) return null
  if (parts.length === 1) return parts[0]
  let n = 0
  for (const p of parts) n += p.count
  const geo = cityBoxGeometry()
  const roofs = new Float32Array(n * 3)
  const fades = new Float32Array(n * 3)
  const ranks = parts.some((p) => p.geometry.getAttribute('aRank')) ? new Float32Array(n * 3) : null
  const mesh = new THREE.InstancedMesh(geo, mat, n)
  const colours = new Float32Array(n * 3)
  let o = 0
  for (const p of parts) {
    mesh.instanceMatrix.array.set(p.instanceMatrix.array.subarray(0, p.count * 16), o * 16)
    if (p.instanceColor) colours.set(p.instanceColor.array.subarray(0, p.count * 3), o * 3)
    roofs.set((p.geometry.getAttribute('aRoof') as THREE.InstancedBufferAttribute).array.subarray(0, p.count * 3), o * 3)
    fades.set((p.geometry.getAttribute('aFade') as THREE.InstancedBufferAttribute).array.subarray(0, p.count * 3), o * 3)
    const rk = p.geometry.getAttribute('aRank') as THREE.InstancedBufferAttribute | undefined
    if (ranks && rk) ranks.set(rk.array.subarray(0, p.count * 3), o * 3)
    o += p.count
    p.geometry.dispose()
    p.dispose()
  }
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colours, 3)
  geo.setAttribute('aRoof', new THREE.InstancedBufferAttribute(roofs, 3))
  geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(fades, 3))
  if (ranks) geo.setAttribute('aRank', new THREE.InstancedBufferAttribute(ranks, 3))
  mesh.instanceMatrix.needsUpdate = true
  mesh.computeBoundingSphere()
  mesh.name = 'distant cities'
  mesh.userData.kind = 'city-far'
  return mesh
}

/** LV3: the town share (0..1) of each vertex of a far geometry into its aUrban, filtered by its distance from the build centre */
function* urbanShares(geo: THREE.BufferGeometry, urban: UrbanGrids, cx: number, cz: number): Steps<void> {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const attr = geo.getAttribute('aUrban') as THREE.BufferAttribute
  const a = attr.array as Float32Array
  for (let q = 0; q < pos.count; q++) {
    if (pause(q, COLOUR_PIECE)) yield
    const x = pos.getX(q)
    const z = pos.getZ(q)
    a[q] = urban.density(x, z, urbanRadius(Math.hypot(x - cx, z - cz)))
  }
  attr.needsUpdate = true
}

// World v2 entry (job J1) with the cell stream (job J2): the same WorldHandle as the v1 world. A CellStream
// keeps the cells around the rider built; the canvas says data-world="v2" and the cell hooks (data-cells-live,
// ...) for the e2e specs. J6 adds the far rings around the rider (far-rings.ts): the z10 ground to 20 km, the
// sea and cities, the horizon to 110 km; fog and a 125 km far plane come with them.
//
// J7 puts the route on the world as an overlay: the route polyline is map-matched to the road network
// (lib/world-v2/map-match.ts), the Track the rider follows has the network's road heights
// (lib/world-v2/overlay-track.ts, v1's Track shape, s = metres along the route like v1), the course edge and
// the start and finish arches are a separate mesh (route-overlay.ts), and the rider, cameras, look-around and
// physics are v1's (rider-rig.ts). swapAhead cuts the route again from a junction on without touching a cell.
import type { WorldDevProbe, HudState, SwapResult, SwapSources, WorldHandle, WorldOptions, RouteWorld, RaceRig, RaceRigFactory, CameraTake } from '../engine/route-contracts'
import { RideResolution } from '../shared-scene/ride-resolution'
import { needsRidePacing, RidePacer } from './ride-pacer'
import { CLOUD_SHADOW, CLOUD_SHADOW_N } from '../shared-scene/cloud-shadow'
import * as THREE from 'three'
import type { RoutePoint } from '../engine/route-point'
import { gradeAt, trackAt } from '../shared/route-track'
import { localProjection } from '../shared/projection'
import { restPose, createGroundQuery, GroundRay, groundCellOf, pointInto, type VehicleGround } from '../engine'
import { ASPHALT_CRR, reviewSurface, routeSurface, type RouteSurface, type SurfaceStretch } from '../shared/surface'
import { GRASS_UNIFORMS } from '../shared-scene/epic-scene'
import type { CellEpicInfo } from './cell-epic'
import { cellIndexOf, cellKey, cellOf, nearestCellKey, type CellId } from '../v2/cells'
import { netClock } from '../v2/net-clock'
import { RouteStreamPolicy } from '../engine'
import type { Ring } from '../v2/cell-plan'
import { CellStream, type CellStreamStats } from './cell-stream'
import { TerrainSampler } from '../v2/terrain-sampler'
import { bendStats, type BendStats } from '../v2/bend-probe'
import { probeJunctions, type JunctionProbeResult } from '../v2/junction-probe'
import { deckHeight, groundHeights } from './ground-heights'
import { emptyProbe, mergeProbe, probeRoads, type RoadProbeResult } from '../v2/road-probe'
import { CellDataStore, type CellData, type CellDataStats } from './cell-data'
import { browserFetchers } from './cell-data-browser'
import { CENTRE_TINT } from './cell-road-mesh'
import { CENTRE_WHITE, centreTintAt } from '../v2/centre-tint'
import { createCellBuilder, type CellRepaint, type CellTerrainInfo } from './cell-builder'
import { setGroundDetail } from './ground-detail'
import type { CellVegetationInfo } from './cell-vegetation'
import { LOD_NEAR_CELL_MAX, LOD_NEAR_RESERVE_TRIS } from './cell-trees'
import { BLD_LOD_RESERVE_TRIS } from './cell-buildings'
import { GroundData } from './ground-sources'
import { BlobCellStore, BlobExtrasData, BlobGroundData, apiBlobSource, httpBlobSource } from './blob-data'
import { BakeTracker, type BakeClient } from './blob-bake'
import { HybridNetwork } from './blob-network'
import { BLOB_VERSION } from '../v2/cell-blob'
import { createGroundLook } from './ground-look'
import { AIR_EASE_S, BIOME_AIR_UNIFORMS, createBiomeAir } from './biome-air'
import { lowSunShare, publishGrade } from './painted-light'
import { ROAD_SUN_TINT } from './cell-road-mesh'
import { publishPaintedSky } from './painted-sky'
import { createLampLayer, LAMP_MAX } from './street-lamp-layer'
import { LAMP_STRIDE } from '../v2/street-lamps'
import { nightOff } from './night-flag'
import { setRiderLamp } from './rider-lamp'
import { NIGHT_UNIFORMS } from './painted-night'
import { setWaterV2 } from './water-v2'
import { setFarSea } from './far-sea'
import { horizonBot } from './gouache-air'
import { PAPER_FACETS, ROCK_FALLBACK } from './paper-facets'
import { paletteRow } from '../shared/biome-palette'
import type { CellBuildingsInfo } from './cell-buildings'
import { ROAD_UNIFORMS } from '../shared-scene/road-material'
import { WATER_UNIFORMS } from '../shared-scene/water-material'
import { RoadNetwork, type NetworkStats } from '../v2/road-network'
import { createRoadMatcher } from './road-match-client'
import { createWorldV2Client } from './world-v2-client'
import type { ControllerFactory, SceneController } from './controller'
import { DETAIL_LEVELS, GEOMETRY, richBase } from '../shared/detail'
import { FX, LIFE_UNIFORMS, LIGHT, setFxStyle, type Light } from '../shared-scene/gouache'
import { COMBINE_FRAG, PostPipeline, QualityGovernor, type PostQuality } from '../shared-scene/post'
import { DEFAULT_WORLD_THEME, type WorldTheme } from '../shared/world-theme'
import { facetShareOf, styleModeOf, tuneThemeLight } from '../shared-scene/world-theme-shader'
import { roadsideWall } from './wall-model'
import { createWallDetail, type WallModel } from './wall-detail'
import { createMeadow } from '../shared-scene/meadow'
import { ShaderWarm } from './shader-warm'
import { freezeCell, freezeRoot } from './static-matrix'
import { monthForPick } from '../shared/season'
import { RAIN_UNIFORMS, snowCapsTarget, Weather2, weather2Off, WEATHER2_INFO, WEATHER2_UNIFORMS, weatherTargets, withRainFrag } from './weather-v2'
import { castOff } from './l2-switches'
import { adoptTree, installLookFog, shadowBox, type AdoptOptions, type LookShadows } from './v2-look'
import { RouteIndex } from '../shared/route-index'
import { CAR_LIFT_M, createTraffic } from './traffic'
import { meshTris } from './tri-count'
import { CaptureQueue } from '../engine/capture-canvas'
import { formatHide, hideTagOf, parseHide as readHideList, type HideChip } from '../v2/hide-switches'
import { setEngineDebug, type EngineDevHooks, type HideSource } from '../engine/debug'
import { BudgetLedger, FAR_GUESS, admitR1, r1Estimate, type CellBudget } from '../v2/cell-budget'
import { dietCapsOff, dietOff, popOff } from '../v2/diet'
import { POP_R_M, popRow, type PopSite } from '../v2/pop-probe'
import { SEASON_BIT, climbSummits, type Summit } from '../shared/life'
import { cellBounds, cellCentre, neighbours } from '../v2/cells'
import { routeCellKeys } from '../v2/route-cells'
import { coverRect, type GridCell } from '../v2/far-plan'
import { FarRings, type FarProbeResult, type FarStats } from './far-rings'
import { LONG_VIEW_UNIFORMS, backdropOff, clearAirCombine, clearAirOn, longViewCombine, longViewOn } from './far-haze'
import { altStretch, cameraFarFor } from '../v2/long-view'
import { FarMarks, marksOff } from './far-marks-layer'
import { BuiltUpCells, FarBlobs, FarDem, farBlobFetch, farBlobTiles, type FarBlobSource } from './far-data'
import { UrbanGrids, urbanFarOn } from './far-urban'
import { browserTileFetcher } from '../engine/dem'
import { FAR_BLOB_VERSION } from '../v2/far-blob'
import { isCarriageway, resampleRoute } from '../v2/map-match'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import { routeRoadHalf, routeRoadSurface } from '../v2/route-road'
import { roadSurfaceId } from '../v2/road-surface'
import { RouteScape } from '../v2/route-scape'
import { scapeCellOf } from './scape-feed'
import type { CellWater } from './cell-water'
import { OverlayTrack, type OverlayStats } from '../v2/overlay-track'
import { prepareTurn } from '../v2/prepare-turn'
import { AHEAD_M, BEHIND_M, RouteOverlay } from './route-overlay'
import type { CameraMode } from '../engine/route-contracts'
import { createSkyRig } from './sky-rig'
import { createOpening, type Opening } from './opening'
import { cellSignData } from './cell-sign-data'
import { ExtrasData } from './extras-data'
import type { CellExtrasInfo, LateExtras } from './cell-extras'
import { buildTrains } from '../shared-scene/rail-scene'
import { createWorldEngine, type RideControl } from '../engine/engine'
import { createEngineStream, PREFETCH_R1 } from '../engine/engine-stream'
import { fixedBodyOf } from '../engine/stream-budget'
import { createAttrSink } from '../engine/attr-sink'
import { createEngineLive, liveAccount } from './engine-live'
import type { RoutePlugin } from './route-plugin'
import { createRideStats } from './ride-game-stats'
import { createRideTelemetry } from './ride-game-telemetry'
import { morphNow, morphOffsetAt, pinMorphClock, startMorph, tickMorphClock, type CellMorph } from './geomorph'

/** Plain sky blue until the sky comes over from v1 (J13); the fog fades the far ground into it */
const CLEAR_COLOUR = 0x9fc3e6
/** The far plane reaches past the horizon ring (110 km); depth precision is the J6 note in world-v2/README.md */
const CAMERA_FAR_M = 125000
/** J13d: the look sweep (new far sets, cars, race props into v1's look) runs this often, ms */
const LOOK_SWEEP_MS = 500
/** The haze floor stands this far above the route's lowest point (v1: FX.hFog.y = minY + 40) */
const HAZE_FLOOR_M = 40
const EYE_M = 1.5
/** ST1: the probe's default distances ahead, km */
const AHEAD_PROBE_KM = [0, 0.5, 1, 2, 3, 4, 6]
/** A swap this close ahead of the rider (or behind) is too late: the rider is on the old road past the junction (v1's value) */
const SWAP_MIN_AHEAD_M = 10
/** Metres around the rider re-matched and re-heighted every frame */
const NEAR_BEHIND_M = 40
const NEAR_AHEAD_M = 300

/** The dev probe v2 hands the review tool and the e2e specs: v1's shape plus the cell stream */
export interface WorldV2DevProbe extends WorldDevProbe {
  /** Ride at a fixed speed, km/h (0 pauses; the power model is back with setPower) */
  play(kph: number): void
  /** Put the rider this far along the route, km */
  seekKm(km: number): void
  stats(): CellStreamStats
  /** The cell data store's counters (J3) */
  dataStats(): CellDataStats
  /** The road network's counters (J4): ways profiled, nodes solved, profile ms per way, distance field ms */
  network(): NetworkStats
  /** J13: the road-above probe over every live R0 cell: ground over the road surface (poke-through) and roads in the air */
  roadProbe(near?: { x: number; z: number; r: number }): RoadProbeResult
  /** J13b: junctions of the live R0 cells: steps, gaps and overlaps where ways meet at an OSM node */
  junctionProbe(keep?: number): JunctionProbeResult
  /** J13: heading changes along the roads of the live R0 cells (kinks are bends the smoothing left as polygons) */
  bends(): BendStats
  /** RT1: the rider's own cell and the first other cell on the route within 100 m, with the ring each is drawn in (null = not drawn) */
  riderCells(): { own: string; ownRing: number | null; ahead: string | null; aheadRing: number | null; aheadM: number; queued: number }
  /** ST1: the ring drawn under the points this many km ahead along the camera's heading (null = no cell drawn there): the pop-in probe */
  aheadRings(km?: readonly number[]): Array<number | null>
  /** GP2: the ground at a point as the vehicles read it (the drawn terrain, else the DEM), the ring of its cell and the nearest road within 40 m (metres from its centre line): the carve-pop probe */
  groundPoint(x: number, z: number): { ring: number | null; y: number; dem: number; roadD: number | null; roadY: number | null; drawn: number; mesh: number | null; dy: number | null }
  /** GP3: pin the geomorph clock (seconds; null = the wall clock), and the morphing cells (their swap time, largest offset, vertices sampled) */
  morph(pin?: number | null): { now: number; cells: Array<{ key: string; start: number; maxDy: number; sampled: number; ms: number }> }
  /** SL1: the route lookahead, the stream budget spent, the cells entered before they were live, and the holds of the ride */
  lookahead(): LookaheadInfo
  /** SL1: every tile fetch waits this long first (ms, 0 = off): the harness's slow tile */
  netDelay(ms: number): void
  /** Draw calls, triangles, heap, geometry bytes and cell build ms by ring (J5) */
  render(): RenderStats
  /** The far rings' counters (J6) */
  far(): FarStats
  /** 16 rays from the eye at 8 km and at 40 km against the far meshes: far ground, horizon, sky or null (a hole) (J6) */
  farProbe(): FarProbeResult
  /** The route overlay's counters (J7) */
  overlay(): OverlayInfo
  /** P11: the soundscape bits at a distance along the route, and what the bake has read so far */
  scapeAt(s: number): number
  scapeStats(): { cells: number; rebaked: number; lastMs: number; steps: number; known: number }
  /** The ground look's counters (J10) */
  ground(): GroundInfo
  /** Mean vertex colour of the live R0 terrain (J10) */
  groundMean(): { r: number; g: number; b: number; n: number }
}

/** SL1: what the route lookahead did over the ride so far */
export interface LookaheadInfo {
  on: boolean
  lookaheadM: number
  aheadCells: number
  /** Route cells further out than the lookahead, R1 */
  holds: number
  holdMs: number
  holding: string | null
  holdGiveUps: number
  /** Stream budget this frame / the most the ride set / the most one tick spent, ms (riding frames only) */
  budgetMs: number
  budgetMaxMs: number
  streamMsMax: number
  /** E5: the ms the last stream tick spent, the frame body EMA the budget read */
  spentMs: number; bodyMs: number
  roadsReasked: number
  /** Cells the rider entered that were not R0 live (with their roads): the count, and the last ones: where, whether cold, how many metres before the edge their build started (-1 unknown) */
  enteredCold: number
  entered: Array<{ key: string; cold: boolean; startedM: number | null; s: number }>
}

/** The ground look's counters (J10): the sources, the look cells, the repaint queue */
export interface GroundInfo extends ReturnType<GroundData['stats']> {
  look: ReturnType<ReturnType<typeof createGroundLook>['stats']>
  stale: number
  repainted: number
  farRepaints: number
}

/** The route overlay's counters (J7): version, the last cut of the edge line, the last swap, the matched share */
export interface OverlayInfo {
  version: number
  cutMs: number
  cutSamples: number
  /** The route road over stretches with no road in the network: stretches and metres in the last cut (J10b) */
  routeRoad: { runs: number; metres: number }
  swapMs: number
  track: OverlayStats
}

/** What the J5 budgets read: renderer.info of the last frame plus the build timings of the cells that went live */
export interface RenderStats {
  calls: number
  tris: number
  heapMb: number
  geoMb: number
  buildMs: { r0: { p50: number; p95: number; n: number }; r1: { p50: number; p95: number; n: number } }
  roadBad: number
  roadProbes: number
  seamMax: number
  /** J13b: footprints the live R0 cells own, the houses, churches and landmarks built from them, and why the rest were not */
  bldFootprints: number
  bldBuilt: number
  bldDropped: { road: number; water: number; neighbour: number; budget: number }
  /** J13b: the caps apply to what is drawn: renderer.info of the last frame (calls, tris above) under these names, and what the live cells built */
  drawnTris: number
  drawnCalls: number
  builtTris: number
  /** J13d: the sun's shadow pass and the post passes of the last frame, counted apart from the scene pass (calls, tris above) */
  shadowCalls: number
  shadowTris: number
  postCalls: number
  /** The post tier drawing now and whether the sun casts */
  post: PostQuality
  shadows: boolean
}

const pct = (a: number[], q: number) => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}

/** A road above or below the ground by more than this is a bad probe */
const ROAD_ABOVE_MAX = 0.5
const ROAD_BELOW_MAX = 0.05

/** v2's options over the shared WorldOptions (E8b): what the engine does with the route and who moves */
export interface WorldV2Options extends WorldOptions {
  /** Override the nearest four-metre masonry panels, or use false for continuous walls only. */
  wallModel?: WallModel | false
  /** Optional independent camera and vehicle supplied by the host. */
  controller?: ControllerFactory
  /** Set false when points only establish the local coordinates for a controller. */
  drawRoute?: boolean
  /** Open-ended rides have no start or finish gantry. */
  courseArches?: boolean
  /** Spacing in metres for map matching. Short free rides can follow tight trail bends more closely. */
  routeSampleM?: 1 | 2 | 4
  /**
   * E8d, the race as a game plugin: ghosts, the peloton, race props, climb signs and the TV cameras (race-rig.ts createRaceRig).
   * The ride adapter (ride-world-v2.ts) plugs it in; absent = none of them (with drawRoute false there is none either)
   */
  raceRig?: RaceRigFactory
  /** E8d: who asks the backend to bake the route's cells (the ride adapter passes its API client); absent = no bake request */
  bake?: BakeClient | null
  /** E8e: where the dev tools' handles go (the ride adapter puts them on window: ride-debug.ts rideDevHooks); absent = nowhere */
  devHooks?: EngineDevHooks
  /** E8e: the hidden scene families (BB1) and their live changes (the ride adapter's: ?w3dhide or storage); absent = none hidden */
  hide?: HideSource | null
}

/** A scene handle with loading progress and control over the streaming budget. */
export interface WorldV2Build {
  /** Sample loaded inland water around the rider, for a scenic opening view. */
  nearLake: () => boolean
  handle: WorldHandle
  /** Current loading progress */
  loading: () => WorldLoading
  /** GL1: keep the stream's load budget after the band stood, ms a frame (0 = normal); a game holding its start while the world loads */
  holdLoad: (ms: number) => void
}

/** What the world is loading now, for a game's loading bars; read it a few times a second, not every frame */
export interface WorldLoading {
  /** The rider's immediate neighbourhood. Only detailed cells carry actual water meshes. */
  core: { total: number; ready: number; missing: number; lakeMeshes: number }
  /** Near cells (R0 detail and R1) drawn, and not finished yet (building, revealing or queued) */
  cellsLive: number
  cellsBuilding: number
  /** Data tiles (roads, buildings, landcover, heights) being fetched or decoded now */
  tilesPending: number
  /** The far view (R2 ground, R3 horizon ring) is rebuilding around the camera, the horizon ring has stood once */
  farBuilding: boolean
  horizon: boolean
  /** GL1: shader variants still compiling (0 when the warm-up is off or idle) */
  shaders: number
}

export function buildWorldV2(stage: HTMLElement, points: readonly RoutePoint[], opts: WorldV2Options, plugin?: RoutePlugin): WorldV2Build {
  if (!plugin && !opts.controller) throw new Error('A route requires a RoutePlugin')
  const endpoints = opts.endpoints
  const drawRoute = opts.drawRoute !== false
  // E8e: the switches this world runs with (the ride adapter's ?w3d…, a game's own, or none); the deep builders read them too
  const debug = setEngineDebug(opts.debug)
  const canvas = document.createElement('canvas')
  const captures = new CaptureQueue()
  canvas.className = 'absolute inset-0 w-full h-full block touch-none'
  canvas.dataset.testid = 'world3d-canvas'
  canvas.dataset.world = 'v2'
  canvas.dataset.intro = 'done'
  stage.appendChild(canvas)

  // J13d: v1's light model (v2-look.ts): the height fog and valley haze chunks before any material compiles, the tier's pixel
  // ratio, fog, sun shadow and post pass
  installLookFog()
  let det = opts.detail ?? DETAIL_LEVELS.medium
  // Match the lifetime of the streamed geometry. A live tier change must not
  // leave the old trees with the new lighting, or rebuild an active ride.
  const enhanced = det.tier === 'epic' && det.enhancedVegetation === true
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
  // Synchronous program logs stall first use on integrated graphics.
  if (renderer.debug) renderer.debug.checkShaderErrors = debug.hooks
  const resolution = new RideResolution(opts.gpuRenderer ?? '')
  CLOUD_SHADOW.csCount.value = resolution.integrated ? 4 : CLOUD_SHADOW_N
  renderer.setClearColor(CLEAR_COLOUR, 1)
  const scene = new THREE.Scene()
  const meadow = createMeadow(scene)
  const walls = opts.wallModel === false ? null : createWallDetail(scene, opts.wallModel ?? roadsideWall)
  const camera = new THREE.PerspectiveCamera(60, 1, 0.5, CAMERA_FAR_M)
  camera.position.set(0, EYE_M, 0)
  scene.fog = new THREE.Fog(CLEAR_COLOUR, det.fogNearM, det.fogFarM)
  const hemi = new THREE.HemisphereLight(0xffffff, 0x8a9a7a, 1.6)
  const sun = new THREE.DirectionalLight(0xfff2dd, 1.2)
  sun.position.set(300, 500, 200)
  scene.add(hemi, sun)
  // The sun's shadow map at the tier's size and reach about the rider (v1 world-scene.ts); Epic soft-edged
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = det.tier === 'high' || det.tier === 'ultra' || det.tier === 'epic' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap
  shadowBox(sun, det, enhanced)
  // The draw budgets read the scene pass alone: the shadow pass is counted apart (it runs inside renderer.render), the post
  // passes after the scene pass (PostPipeline.onScene). The headless harness has no shadow pass and no GL for the post pass
  renderer.info.autoReset = false
  const draws = { calls: 0, tris: 0, shadowCalls: 0, shadowTris: 0, postCalls: 0 }
  const shadowMap = renderer.shadowMap as THREE.WebGLShadowMap
  if (typeof shadowMap.render === 'function') {
    const shadowRender = shadowMap.render.bind(shadowMap)
    shadowMap.render = (lights, sc, cam) => {
      const c0 = renderer.info.render.calls
      const t0 = renderer.info.render.triangles
      shadowRender(lights, sc, cam)
      draws.shadowCalls += renderer.info.render.calls - c0
      draws.shadowTris += renderer.info.render.triangles - t0
    }
  }
  const gl = typeof renderer.getContext === 'function' && !!renderer.getContext()
  let topQuality: PostQuality = gl ? det.post : 'off'
  const governor = new QualityGovernor(topQuality)
  governor.auto = !opts.quality || opts.quality === 'auto'
  let quality: PostQuality = !gl ? 'off' : opts.quality && opts.quality !== 'auto' ? opts.quality : topQuality
  // S6: the painted rain lives in a combine variant (v1's source and ?w3dweather2=off keep the plain pass)
  // LV2: with the long view the combine leaves a far fragment's sky share unhazed (far-haze.ts longViewCombine)
  const post = new PostPipeline(renderer, LIGHT, quality, longViewOn()
    ? { frag: (clearAirOn() ? clearAirCombine : (f: string) => f)(longViewCombine(weather2Off() ? COMBINE_FRAG : withRainFrag(COMBINE_FRAG))), uniforms: weather2Off() ? {} : RAIN_UNIFORMS }
    : weather2Off() ? undefined : { frag: withRainFrag(COMBINE_FRAG), uniforms: RAIN_UNIFORMS })
  let themeNow: WorldTheme = opts.theme ?? DEFAULT_WORLD_THEME
  canvas.dataset.theme = themeNow
  FX.facet.value = facetShareOf(themeNow)
  setFxStyle(styleModeOf(themeNow))
  PAPER_FACETS.pfFacet.value = facetShareOf(themeNow)
  post.setTheme(themeNow)
  post.setEpic(det.tier === 'epic')
  // P1: the shader variants in the scene compile before they are drawn (?w3dwarm=off, ?w3dperf=off)
  // P2: the scene root never moves (?w3dstatic=off, ?w3dperf=off)
  if (!debug.staticOff) freezeRoot(scene)
  // Only where programs link in parallel (KHR_parallel_shader_compile): without it compileAsync links on the spot, and a
  // headless SwiftShader probe blocked twice as long after take-off with the warm-up as without
  const shaderWarm = debug.warmOff || !renderer.extensions?.has?.('KHR_parallel_shader_compile') ? null : new ShaderWarm(renderer, scene, camera, () => post.sceneTarget())
  post.setReflections(det.tier === 'high' || det.tier === 'ultra' || det.tier === 'epic')
  post.onScene = () => {
    draws.calls = renderer.info.render.calls - draws.shadowCalls
    draws.tris = renderer.info.render.triangles - draws.shadowTris
  }

  // BB1-3: the founder's hide switches (Garage > Settings, hide-switches.ts): a family of the scene is left out of the draw, the
  // `visible` flags put back right after, so the builders and the opening keep owning them. Nothing runs while the list is empty
  let hidden = new Set<HideChip>(opts.hide?.read() ?? [])
  canvas.dataset.hide = formatHide([...hidden])
  const hideSaved: THREE.Object3D[] = []
  const hideScene = () => {
    const walk = (o: THREE.Object3D) => {
      for (const c of o.children) {
        const tag = hideTagOf(c)
        if (tag && hidden.has(tag)) {
          if (c.visible) {
            c.visible = false
            hideSaved.push(c)
          }
        } else walk(c)
      }
    }
    walk(scene)
  }
  const unhideScene = () => {
    for (const o of hideSaved) o.visible = true
    hideSaved.length = 0
  }
  const setHidden = (list: readonly string[]) => {
    hidden = new Set(readHideList(list.join(',')))
    canvas.dataset.hide = formatHide([...hidden])
  }
  const unhide = opts.hide?.subscribe(() => setHidden(opts.hide?.read() ?? [])) ?? (() => {})

  let viewHeightPx = 800
  const resize = () => {
    const w = Math.max(1, stage.clientWidth)
    const h = Math.max(1, stage.clientHeight)
    const ratio = resolution.ratio(w, h, Math.min(window.devicePixelRatio || 1, det.pixelRatio), governor.auto)
    if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio)
    viewHeightPx = h * renderer.getPixelRatio()
    renderer.setSize(w, h, false)
    post.setSize(w, h, renderer.getPixelRatio())
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  resize()
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
  observer?.observe(stage)

  const devKm = debug.km
  const startM = Math.max(0, opts.startM ?? (devKm > 0 ? devKm * 1000 : 0))
  const hud: HudState = {
    distanceM: startM, totalM: 0, altitudeM: points[0]?.elevation ?? 0, grade: 0, speedKmh: 0, toGoM: 0,
    finished: false, looking: false, lookPitch: 0, crr: ASPHALT_CRR, surfaceId: 0, town: null, scape: 0, tunnel: false,
    x: 0, z: 0, heading: 0, ghosts: [], tv: null,
  }

  // The session frame: origin at the first point (never rebuilt: a swap keeps it, so cells stay valid)
  const proj = localProjection(points[0]?.lng ?? 0, points[0]?.lat ?? 0)
  /** The planner's points as a polyline in the session frame: x, z, metres along it and the planner's elevation */
  const polyline = (pts: readonly RoutePoint[]) => {
    const n = pts.length
    const px = new Float64Array(n)
    const pz = new Float64Array(n)
    const ps = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const [x, z] = proj.toLocal(pts[i].lng, pts[i].lat)
      px[i] = x
      pz[i] = z
      if (i > 0) ps[i] = ps[i - 1] + Math.hypot(x - px[i - 1], z - pz[i - 1])
    }
    const elevAt = (s: number) => {
      if (n < 2) return pts[0]?.elevation ?? 0
      let lo = 0
      let hi = n - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (ps[mid] <= s) lo = mid
        else hi = mid - 1
      }
      const i = Math.min(lo, n - 2)
      const len = ps[i + 1] - ps[i]
      const t = len > 1e-6 ? Math.max(0, Math.min(1, (s - ps[i]) / len)) : 0
      const e0 = Number.isFinite(pts[i].elevation) ? pts[i].elevation : 0
      const e1 = Number.isFinite(pts[i + 1].elevation) ? pts[i + 1].elevation : e0
      return e0 + (e1 - e0) * t
    }
    return { px, pz, ps, elevAt, plannerTotal: n ? pts[n - 1].distance - pts[0].distance : 0 }
  }
  const viewParam = debug.view
  // ?w3dview=saddle[,yawDeg[,pitchDeg]]: the eye on the saddle looking along the route (yaw from it: 180 = behind)
  // ?w3dview=cx,cy,cz,tx,ty,tz: camera and target as offsets from the rider (y from the road under it)
  const saddle = viewParam?.startsWith('saddle') ? viewParam.split(',').slice(1).map(Number) : null
  const view = viewParam && !saddle ? viewParam.split(',').map(Number) : null

  // E1: what drives the bike (lib/world-engine); where it is and how fast it goes is the bike's `pose`, set up with the track
  const state: RideControl = {
    k: 1,
    paused: opts.paused ?? true,
    boost: false,
    countdown: false,
    get finished() { return hud.finished },
    set finished(v) { hud.finished = v },
  }

  // One CellDataStore per session, on the session projection (never a per-cell one). The stream frees a
  // cell through its onFree hook, which drops the cell's claim; the data of the live cells is kept in
  // `live` (set by onLive from group.userData.cellData) for the data-* hooks
  const remote = browserFetchers(proj, endpoints)
  // SL1 dev params (debug.hooks only): ?w3dlookahead=off turns the route lookahead, the budget ramp and the hold off (the before numbers);
  // ?w3dnetdelay=<ms> makes every roads tile fetch wait first (the Overpass case, 50-65 s on 2026-10-16; &w3dnetall=1 delays the other tiles too)
  const lookaheadOn = debug.lookahead
  // ?w3dcpu=N: the stream gets 1/N of its budget (a phone N times slower than this box; the harness's phone proxy)
  const cpuScale = debug.cpuScale
  if (debug.netDelayMs > 0) netClock.delayMs = debug.netDelayMs
  const slow = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => (netClock.delayMs > 0 ? netClock.sleep(netClock.delayMs).then(() => f(...a)) : f(...a))
  const fetchers = debug.hooks
    ? { ...remote.fetchers, ...(debug.netAll ? { dem: slow(remote.fetchers.dem), hires: slow(remote.fetchers.hires), mvt: slow(remote.fetchers.mvt) } : {}), roads: slow(remote.fetchers.roads) }
    : remote.fetchers
  const worker = createWorldV2Client()
  // J16: with worldv2 on the cells come from the backend's baked blobs (<api>/world/cells/14/x/y.bin?v=N), each cell falling back to the
  // live tile assembly when the server has none (404), an older format, a bad blob or no network. ?w3dblobs=<url> reads another
  // source with no fallback (the harness: a missing blob must show), ?w3dblobs=off keeps the live path alone
  const blobsParam = debug.blobs
  const blobsExplicit = !!blobsParam && blobsParam !== 'off'
  const blobsOn = blobsParam !== 'off'
  // ?w3dfall=1 gives an explicit source the per-cell fallback too (the harness: R0-only blobs against live neighbours)
  const blobsFallback = !blobsExplicit || debug.blobsFallback
  const roadNetwork = blobsOn ? new HybridNetwork((input) => worker.field(input)) : new RoadNetwork((input) => worker.field(input))
  // GS1: the controller's origin is never the bake's, so a baked way may hold a sample more or less: profiled here, not the cell live
  const matcher = createRoadMatcher(roadNetwork)
  const reportMatch = () => {
    const { jobs, samples, stale, fallback } = matcher.stats
    canvas.dataset.matchWorker = `jobs=${jobs} samples=${samples} stale=${stale} fallback=${fallback}`
  }
  if (opts.controller && debug.misfitLocal) roadNetwork.misfitLocal = true
  if (debug.smoothOff) roadNetwork.smooth = false
  // The production endpoint serves z14 road cells only. Use its live terrain
  // sources directly for z10, reserving far blobs for an explicit offline atlas.
  const farBlobs = blobsExplicit ? new FarBlobs(httpBlobSource(blobsParam, undefined, `fv=${FAR_BLOB_VERSION}`) as unknown as FarBlobSource) : null
  const farFetch = farBlobs ? farBlobFetch(farBlobs) : undefined
  const blobGround = blobsOn ? new BlobGroundData(proj, { api: endpoints.api, decode: (j) => worker.decodeGrid(j), fetchImpl: farFetch }) : null
  const blobExtras = blobsOn ? new BlobExtrasData(proj, { api: endpoints.api, fetchImpl: endpoints.worldFetch }) : null
  const tier = opts.detail?.tier ?? 'medium'
  const cellBlobSource = () => (blobsExplicit ? httpBlobSource(blobsParam, undefined, `v=${BLOB_VERSION}`) : apiBlobSource(endpoints.api))
  const liveFallback = blobsOn && blobsFallback ? new CellDataStore(proj, tier, fetchers, { network: roadNetwork }) : null
  const blobStore = blobsOn
    ? new BlobCellStore(proj, tier, {
        decode: worker.decodeBlob,
        source: debug.hooks ? slow(cellBlobSource()) : cellBlobSource(),
        network: roadNetwork,
        ground: blobGround,
        extras: blobExtras,
        fallback: liveFallback,
      })
    : null
  const store: CellDataStore = blobStore ?? new CellDataStore(proj, tier, fetchers, { network: roadNetwork })
  // SL1: the store that reads tiles live (the whole store, or the blob store's fallback): its tile state says downloading vs building
  const liveStore: CellDataStore | null = blobStore ? liveFallback : store
  // One bake request per route (the track the world projects from), the status polled every 10 s: silent when nothing can bake
  const bake = blobsOn && !blobsExplicit && drawRoute && opts.bake ? new BakeTracker(opts.bake) : null
  bake?.start(points)
  // The ground look (J10): the grids of landcover, crops, forest and satellite per z10 cell, the season palette over them
  const ground: GroundData = blobGround ?? new GroundData(proj, { api: endpoints.api, decode: (j) => worker.decodeGrid(j), fetchImpl: farFetch })
  // P8: the centre dash is yellow in the Americas (set once from the start; a track swap keeps the start)
  const tint = centreTintAt(points[0]?.lng ?? 0, points[0]?.lat ?? 0, points[0]?.elevation ?? 0, debug.region)
  if (tint === CENTRE_WHITE) CENTRE_TINT.value.setRGB(0.86, 0.85, 0.8) // the shader's own white, unchanged from before
  else CENTRE_TINT.value.set(tint)
  // PF1: the cell's altitude for the biome rules comes from the live ground (set below, once the ground query exists)
  let altSource: ((x: number, z: number) => number) | null = null
  const look = createGroundLook({ proj, data: ground, season: opts.season, baseAlt: points[0]?.elevation ?? 0, altAt: (x, z) => altSource?.(x, z) ?? NaN })
  // The dense-cell rule (J11b): every R0 cell asks the ledger for its share of the triangle cap (w3dbudget=off in dev turns it off)
  const ledger = new BudgetLedger()
  // E2: what to build where (lib/world-engine): the route's next cells first, the rings, the tier's caps. The track is read at each walk
  // (a swap replaces ot below; the walk notices by its length)
  const policy = new RouteStreamPolicy({ proj, track: () => ot.track, on: lookaheadOn, diet: !dietOff() && !dietCapsOff(), pop: !popOff() })
  // S2: the ledger aims at the tier's drawn cap (?w3ddiet=off: the one 405k pair of every tier, as before)
  ledger.setCaps(policy.caps(det.tier))
  // S2b: a cell's grant is decided once (?w3dpop=off: J13b's plan-then-cut)
  ledger.planOnce = !popOff()
  const budgetOn = !debug.budgetOff
  // The extras (J12): the OSM features and crossings per tile (one session feed), w3dextras=off in dev turns the cells' extras off
  const extrasOn = !debug.extrasOff
  const extrasData: ExtrasData = blobExtras ?? new ExtrasData(proj, { api: endpoints.api, fetchImpl: endpoints.worldFetch })
  const signDataOf = (d: CellData) => { const b = cellBounds(d.cell, proj); return cellSignData(d, proj, extrasData.extrasIn(b.minX, b.minZ, b.maxX, b.maxZ)) }
  // P5: the climbs' tops of the rider's route, found once per track (spectators line their last stretch)
  let summitsFor: object | null = null
  let summitsOf: Summit[] = []
  const routeLife = () => {
    const t = ot.track
    if (summitsFor !== t) {
      summitsFor = t
      summitsOf = climbSummits(t.s, t.y, t.n)
    }
    return { track: t, summits: summitsOf }
  }
  // S2b: the route cells of the R0 window (the ledger shares the near reserve over them), per track and rider cell
  const routeKeyAt = { x: 0, y: 0, z: 0 }
  let routeCellsFor: object | null = null
  let routeCellsAll = new Set<string>()
  let routeCellsAt = ''
  let routeCellsR0 = new Set<string>()
  ledger.routeKeys = () => {
    const t = ot.track
    if (!drawRoute || !t || !(t.total > 0)) return undefined
    if (routeCellsFor !== t) {
      routeCellsFor = t
      routeCellsAll = routeCellKeys((s) => trackAt(t, s), t.total, (x, z) => cellKey(cellOf(x, z, proj)))
      routeCellsAt = ''
    }
    const p = pointInto(t, pose.s, routeKeyAt)
    const own = cellOf(p.x, p.z, proj)
    const k = cellKey(own)
    if (k !== routeCellsAt) {
      routeCellsAt = k
      routeCellsR0 = new Set(neighbours(own, 1).map(cellKey).filter((c) => routeCellsAll.has(c)))
    }
    return routeCellsR0
  }
  const builder = createCellBuilder(store, worker, { conform: !debug.conformOff, refine: !debug.refineOff, extras: extrasOn ? { data: extrasData, detailWalls: !!walls, lean: !richBase(opts.detail ?? { tier: 'low' }) } : undefined, budget: budgetOn ? { ledger, routeDist: (x, z, r) => routeDistR(x, z, r), route: () => routeFrame(), routeGaps: (b) => routeGapLines(b) } : undefined, route: () => routeLife(), ground: { look, data: ground }, buildingsEnv: look.env, sunDir: sun.position.clone().normalize(), water: !debug.waterOff, buildings: !debug.buildingsOff, trees: !debug.treesOff, geometry: enhanced ? { ...GEOMETRY.epic, enhancedVegetation: true } : opts.detail ? GEOMETRY[opts.detail.tier] : GEOMETRY.low,
    // GP3: the R1 cell an R0 build replaces (its terrain is the surface the geomorph starts from)
    outgoing: debug.geomorph ? (c) => { const g = liveGroups.get(cellKey(c)); return g && g.ring === 1 ? g.group : null } : undefined })
  const live = new Map<string, CellData>()
  const liveGroups = new Map<string, { cell: CellId; ring: Ring; group: THREE.Group }>()
  // E4: the one ground reader (lib/world-engine/ground-query.ts): heights, roads, surface and water over the live cells
  const groundQ = createGroundQuery({ proj, roads: store.network, water: builder.water.registry, coverAt: (x, z) => ground.landcoverAt(x, z) })
  // J13d: the opening (opening.ts) owns the camera until its swoop ends; cells that come in during it rise out of the ground
  let opening: Opening | null = null
  let lightNow: Light | null = null
  const buildMs: Record<Ring, number[]> = { 0: [], 1: [] }
  // Seams: the largest |dh| over the border vertices two live neighbours share, per pair
  const seams = new Map<string, number>()
  /** Where the worst vertex of each pair stands: x, z, the two heights and the two rings (review harness) */
  const seamAt = new Map<string, string>()
  const borderMaps = new Map<string, Map<string, number>>()
  let seamMax = 0
  const raycaster = new THREE.Raycaster()
  // The road probe reads the full terrain and road meshes, which sit on the culling layer (cull-split.ts)
  raycaster.layers.enableAll()
  const groundRay = new GroundRay(raycaster)
  let liveVersion = 0
  const borderKeyMap = (info: CellTerrainInfo) => {
    const m = new Map<string, number>()
    for (let i = 0; i < info.borderY.length; i++) m.set(`${info.borderXZ[2 * i].toFixed(2)},${info.borderXZ[2 * i + 1].toFixed(2)}`, info.borderY[i])
    return m
  }
  const refreshSeamMax = () => {
    let m = 0
    for (const v of seams.values()) m = Math.max(m, v)
    seamMax = m
  }
  // J13b: over the drawn cap the R0 cells the rider left go down to R1 (back on under OVER_CAP_OFF of it); the ledger's and the LOD pass's counters (engine-live.ts)
  const acct = liveAccount()
  /** S2b pop probe (dev): each R0 cell's first build in its R0 life (tree sites, building count, grant) and its builds since */
  const popFirst = new Map<string, { sites: readonly PopSite[]; bld: number; granted: number; builds: number }>()
  const bldCount = (u: Record<string, unknown>) => { const b = u.buildings as CellBuildingsInfo | undefined; return b ? b.houses + b.churches + b.landmarks : 0 }
  /** S2b: the rider within POP_R_M of the cell's square (its plan is kept whatever the re-plan finds) */
  const riderNear = (key: string): boolean => {
    const g = liveGroups.get(key)
    if (!g) return false
    const b = cellBounds(g.cell, proj)
    const px = actorGroup.position.x
    const pz = actorGroup.position.z
    const dx = Math.max(b.minX - px, 0, px - b.maxX)
    const dz = Math.max(b.minZ - pz, 0, pz - b.maxZ)
    return Math.hypot(dx, dz) <= POP_R_M
  }
  // J13b seams: a cell is built again when a junction a neighbour solved later moved a road it drew (roadDrift); a few times at most
  const heals = new Map<string, number>()
  /** J13b: the dressing a live R0 cell built (what the re-plan weighs against the pool) */
  const dressingSpent = (key: string): number | undefined => {
    const u = liveGroups.get(key)?.group.userData
    if (!u) return undefined
    const t = (o: unknown) => (o as { tris?: number } | undefined)?.tris ?? 0
    return t(u.buildings) + t(u.trees) + t(u.life) + t(u.fields) + t(u.extras) + t(u.cover) + t(u.epic)
  }
  // J13d look: shadows drawn while the post tier is not 'off' (v1), the rider casting on every tier
  let riderGroup: THREE.Object3D | null = null
  const riderPart = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === riderGroup) return true
    return false
  }
  // ?w3dcast=off (dev): the rider's shadow only, as on the low tier
  const lookShadows = (): LookShadows => ({ on: true, casters: castOff() ? 'rider' : det.shadowCasters })
  const CELL_LOOK: AdoptOptions = { cloud: true, shadows: true, compiled: false }
  /** Everything else in the scene into the look: the far sets (cloud shade, no shadow), the rider, cars, trains, race props */
  const lookSweep = (compiled: boolean) => {
    const sh = lookShadows()
    sun.castShadow = sh.on
    for (const c of scene.children) {
      if (c.userData.lookSkip === true) continue
      const ground = c.userData.lookGround === true
      const farSet = c.name === 'far rings'
      adoptTree(c, sh, riderPart, { cloud: ground || farSet, shadows: !farSet, compiled: compiled && !ground })
    }
  }
  let lookAt = 0
  /** The haze floor: the route's lowest point (v1 FX.hFog.y), again when the route changes */
  const hazeFloor = (track: { n: number; y: ArrayLike<number> }) => {
    if (track.n < 2) return
    let lo = Infinity
    for (let i = 0; i < track.n; i++) if (Number.isFinite(track.y[i])) lo = Math.min(lo, track.y[i])
    if (Number.isFinite(lo)) FX.hFog.value.y = lo + HAZE_FLOOR_M
  }
  const cells = new CellStream(scene, proj, builder.build, {
    slack: () => !budgetOn || !acct.overCap,
    dataState: lookaheadOn && liveStore ? (c, r) => liveStore.dataState(c, r) : undefined,
    // The idle ring stops growing at the cap (R1 is optional: the far ground shows where it is not built)
    admit: (cell) => {
      if (!budgetOn || acct.builtTotal <= 0) return true
      const r1: number[] = []
      for (const g of liveGroups.values()) if (g.ring === 1) r1.push(meshTris(g.group))
      // On paced Intel rides, looking away from the mountains must not
      // spend the saved triangles on optional cells behind the rider.
      // Let the route lookahead keep its existing priority and budget.
      const protect = pacer && (det.tier === 'low' || det.tier === 'medium') && !policy.walk.keys.includes(cellKey(cell))
      const reserve = protect ? far.statsNow().tris - far.drawnTris : 0
      return admitR1(acct.builtTotal, r1, ledger.visible, ledger.cap, reserve)
    },
    // GP3: a morphing R0 cell's terrain shows and starts easing from the R1 surface the frame its old version goes
    onSwap: debug.geomorph ? (_cell, _ring, group) => {
      const m = group.userData.morph as CellMorph | undefined
      if (!m) return
      startMorph(m)
      for (const o of group.userData.morphMeshes as THREE.Object3D[]) o.visible = true
    } : undefined,
    onLive: (cell, ring, group) => {
      const key = cellKey(cell)
      // J13d: into v1's look before its first frame (no material compiles twice): haze, cloud shade, the sun's shadow
      group.userData.lookGround = true
      // P2: nothing in a cell moves but the opening's rise (which flags itself): its matrices are built once
      if (!debug.staticOff) freezeCell(group)
      adoptTree(group, lookShadows(), riderPart, CELL_LOOK)
      const d = group.userData.cellData as CellData | undefined
      if (d) {
        live.set(key, d)
        // P6/P7: the town and col signs follow the cells as they come
        if (race && d.mvtOk) race.addCell(signDataOf(d))
        // P11: the ambient sound of the stretch follows the cells too (the water was prepared before the cell went live)
        if (d.mvtOk) scape.addCell(key, scapeCellOf(d, (group.userData.cellWater as CellWater | null | undefined) ?? null, proj))
        else scape.release(key)
      }
      // A replacement stand starts with only silhouettes after clearance.
      // Set its actual shares before it enters the scene, even when the
      // next periodic detail update is several frames away.
      group.userData.treeLod?.(camera.position.x, camera.position.z)
      liveGroups.set(key, { cell, ring, group })
      meadow.set(key, group.userData.meadow)
      walls?.set(key, group.userData.wallBays)
      // A rebuild without data keeps the DEM the cell had (as `live` keeps its data)
      groundQ.cells.set(cell, groundCellOf(group, ring, d?.dem ?? groundQ.cells.get(cell)?.dem ?? null))
      if (opening && opening.phase !== 'done') {
        const [cx, cz] = cellCentre(cell, proj)
        const gy = groundQ.demAt(cx, cz)
        opening.rise(group, performance.now(), Number.isFinite(gy) ? gy : 0)
      }
      // A cell drawn at R1 has no dressing: its demand leaves the ledger (it is priced in the world's fixed cost)
      if (ring === 1) ledger.delete(key)
      if (debug.hooks) {
        if (ring === 1) popFirst.delete(key)
        else {
          const f = popFirst.get(key)
          if (f) f.builds++
          else popFirst.set(key, { sites: (group.userData.treeSites as PopSite[] | undefined) ?? [], bld: bldCount(group.userData), granted: (group.userData.budget as CellBudget | undefined)?.total ?? 0, builds: 1 })
        }
      }
      buildMs[ring].push(cells.stats().lastBuildMs)
      if (buildMs[ring].length > 400) buildMs[ring].shift()
      const info = group.userData.terrain as CellTerrainInfo | undefined
      if (info) {
        const mine = borderKeyMap(info)
        borderMaps.set(key, mine)
        for (const [ok, o] of liveGroups) {
          if (ok === key || Math.abs(o.cell.x - cell.x) > 1 || Math.abs(o.cell.y - cell.y) > 1) continue
          const theirs = borderMaps.get(ok)
          if (!theirs) continue
          let worst = 0
          let where = ''
          for (const [k, y] of mine) {
            const y2 = theirs.get(k)
            if (y2 !== undefined && Math.abs(y - y2) > worst) {
              worst = Math.abs(y - y2)
              where = `${k} ${key}=${y.toFixed(1)}(r${ring}) ${ok}=${y2.toFixed(1)}(r${o.ring})`
            }
          }
          const pair = key < ok ? `${key}|${ok}` : `${ok}|${key}`
          seams.set(pair, worst)
          seamAt.set(pair, where)
        }
        refreshSeamMax()
      }
      liveVersion++
      const stats = worker.stats
      canvas.dataset.terrainWorker = `fits=${stats.fits} normals=${stats.normals} fallback=${stats.fallbacks} ms=${Math.round(stats.terrainMs)}`
    },
    onFree: (cell) => {
      store.release(cell)
      const key = cellKey(cell)
      liveGroups.delete(key)
      meadow.set(key)
      walls?.set(key)
      groundQ.cells.delete(cell)
      heals.delete(key)
      ledger.delete(key)
      popFirst.delete(key)
      borderMaps.delete(key)
      for (const k of [...seams.keys()]) if (k.startsWith(`${key}|`) || k.endsWith(`|${key}`)) seams.delete(k)
      refreshSeamMax()
      scape.release(key)
      if (live.delete(key)) liveVersion++
    },
  }, policy.rings())
  // The far rings around the rider (J6): their own slicer, ticked when the stream rests
  const farTiles = endpoints.dem ?? browserTileFetcher(endpoints.terrarium)
  const far = new FarRings(scene, proj, { dem: new FarDem(proj, farBlobs ? farBlobTiles(farBlobs, farTiles) : farTiles), built: new BuiltUpCells(endpoints.api, farBlobs ? farFetch : undefined), urban: urbanFarOn() ? new UrbanGrids(endpoints.api, proj) : undefined, near: urbanFarOn() ? { epoch: () => groundQ.cells.epoch, cellAt: (x, z) => cellIndexOf(x, z, proj), surface: (i) => groundQ.cells.at(i)?.sampler ?? null } : undefined, geo: opts.detail ?? DETAIL_LEVELS.medium, ground: { colourAt: backdropOff() ? look.farColourAt : look.farBackdropAt, stamp: look.stamp, ensure: (cells) => ground.landcover.ensure(cells) } })
  scene.onBeforeRender = (_renderer, _scene, activeCamera) => far.prepareDraw(activeCamera)
  // LV1: the long view follows the eye (the haze bands' stretch with height, the flying reach) and the far plane follows the ring's reach
  const longView = longViewOn()
  const tickLongView = () => {
    far.setEye(camera.position.y)
    const reach = far.reachM()
    LONG_VIEW_UNIFORMS.farLongA.value.set(altStretch(camera.position.y - FX.hFog.value.y), reach || 110000)
    const cf = cameraFarFor(reach)
    if (camera.far !== cf) {
      camera.far = cf
      camera.updateProjectionMatrix()
    }
  }

  // S9: the landmarks of the far rings (turbines, pylons, lift towers, bell towers, masts, lighthouses, water towers); only ?w3dmarks=on builds them
  const marks = marksOff() ? null : new FarMarks(scene, proj, { api: endpoints.api, dem: far.dem, fetchImpl: endpoints.worldFetch })
  /** data-* attributes, written only when they change */
  const attr = createAttrSink(canvas)
  const setAttr = attr.str

  // ---------- the route as an overlay on the road network (J7) ----------
  // The ground the overlay track rides where no road is: the DRAWN terrain of the live cell (J13: the DEM differs from the 40 m
  // triangulation by a metre on a slope, and a rider or a route road at DEM height sank into the hill), else the DEM (heightAt)
  altSource = groundQ.heightAt
  const overlayTrackOf = (pts: readonly RoutePoint[]) => {
    const poly = polyline(pts)
    const track = new OverlayTrack(store.network, resampleRoute(poly.px, poly.pz, poly.ps, opts.routeSampleM), poly.elevAt, groundQ.heightAt)
    track.gapLift = 0.1
    return { ot: track, poly }
  }
  const first = overlayTrackOf(points)
  let ot = first.ot
  // P11: the ambient soundscape of the route, baked cell by cell as they go live (a swap bakes it again from the live cells)
  let scape = new RouteScape(ot.track)
  let surfaceScale = ot.track.total > 0 ? first.poly.plannerTotal / ot.track.total : 1
  let surface: RouteSurface = routeSurface(opts.surface, surfaceScale, reviewSurface())
  const overlay = new RouteOverlay(ot, opts.courseArches)
  overlay.roadsHeld = (x, z) => !!groundQ.cellAt(x, z)?.dem
  overlay.surfaceIdAt = (s) => surface.idAt(s)
  overlay.groundAt = groundQ.heightAt
  const roadY = (x: number, z: number, expected: number) => {
    const mesh = groundQ.cellAt(x, z)?.roads
    return mesh ? deckHeight(groundHeights(groundRay, mesh, x, z), expected) : NaN
  }
  overlay.roadY = roadY
  if (drawRoute) scene.add(overlay.group)
  // Cars on every road of the R0 cells (J11): one instanced mesh, lanes from the live cells, planned in slices
  const traffic = createTraffic(opts.detail ? GEOMETRY[opts.detail.tier].lifeDensity : 1)
  scene.add(traffic.mesh)
  // S5: the street lamps of the night (two instanced draws for the whole world, invisible by day); the cells hand in sites (cell-extras.ts)
  const lampLayer = nightOff() ? null : createLampLayer({ pools: richBase(opts.detail ?? { tier: 'low' }) })
  if (lampLayer) {
    scene.add(lampLayer.posts)
    if (lampLayer.pools) scene.add(lampLayer.pools)
  }
  let lampVersion = -1
  let lampAt = 0
  let townAt = 0
  const lampTick = (t: number) => {
    if (!lampLayer) return
    lampLayer.update()
    if (NIGHT_UNIFORMS.night.value <= 0.001) return
    if (t - townAt > 1500) {
      townAt = t
      const tg = far.townGlow(hud.x, hud.z)
      NIGHT_UNIFORMS.town.value.set(tg?.dx ?? 0, 0, tg?.dz ?? 1, tg?.amount ?? 0)
    }
    if (lampVersion === liveVersion && t - lampAt < 2000) return
    lampVersion = liveVersion
    lampAt = t
    const rows: Array<{ d: number; a: Float32Array }> = []
    for (const g of liveGroups.values()) {
      const a = g.group.userData.lamps as Float32Array | undefined
      if (!a) continue
      for (let o = 0; o + LAMP_STRIDE <= a.length; o += LAMP_STRIDE) rows.push({ d: Math.hypot(a[o] - hud.x, a[o + 2] - hud.z), a: a.subarray(o, o + LAMP_STRIDE) })
    }
    rows.sort((p, q) => p.d - q.d)
    const out = new Float32Array(Math.min(rows.length, LAMP_MAX) * LAMP_STRIDE)
    for (let i = 0; i < out.length / LAMP_STRIDE; i++) out.set(rows[i].a, i * LAMP_STRIDE)
    lampLayer.set(out)
  }
  // Other cyclists on the rider's road (P5): v1's lanes and gaps on the overlay track, three instanced draws for the whole world
  const cyclists = plugin?.createCrowd(opts.detail ? GEOMETRY[opts.detail.tier].lifeDensity : 1, look.season, ot.track, Math.min(ot.track.total, startM))
  const crowdGroup = cyclists?.group ?? new THREE.Group()
  if (cyclists) scene.add(crowdGroup)
  // E8b: no route, no one riding it
  if (!drawRoute) cyclists?.setOn(false)
  // Trains on the chained rail pieces of the live cells (J12): one instanced draw, a few at a time
  const trainOwned: Array<{ dispose(): void }> = []
  const trains = buildTrains(scene, (p) => new THREE.MeshLambertMaterial(p), (x) => {
    trainOwned.push(x)
    return x
  }, Math.max(1, Math.min(3, Math.round(opts.detail ? GEOMETRY[opts.detail.tier].lifeDensity : 1))))
  let routeIndex: RouteIndex | null = null
  let routeIndexFor: object | null = null
  let routeBox = { x0: 0, x1: 0, z0: 0, z1: 0 }
  const routeDistR = (x: number, z: number, maxR: number): number => {
    // E8b: a world from a seed has no route for the dressing to keep near (or off)
    if (!drawRoute) return Infinity
    if (routeIndexFor !== ot.track) {
      routeIndexFor = ot.track
      routeIndex = new RouteIndex(ot.track)
      const t = ot.track
      routeBox = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
      for (let i = 0; i < t.n; i++) {
        routeBox.x0 = Math.min(routeBox.x0, t.x[i])
        routeBox.x1 = Math.max(routeBox.x1, t.x[i])
        routeBox.z0 = Math.min(routeBox.z0, t.z[i])
        routeBox.z1 = Math.max(routeBox.z1, t.z[i])
      }
    }
    // Beyond the route's bounding box by maxR: nothing to search
    if (x < routeBox.x0 - maxR || x > routeBox.x1 + maxR || z < routeBox.z0 - maxR || z > routeBox.z1 + maxR) return Infinity
    return routeIndex!.nearest(x, z, maxR).d
  }
  const routeDist = (x: number, z: number): number => routeDistR(x, z, 60)
  /** P13a: the route's track and index for the cells' level-crossing signals (built on first use) */
  const routeFrame = () => {
    if (!drawRoute) return null
    routeDistR(0, 0, 1)
    return routeIndex ? { track: ot.track, index: routeIndex, drawn: ot.drawn, wayId: ot.matcher.wayId } : null
  }
  /** The route's unit direction at the sample nearest (x, z) within 8 m (traffic: which way a lane runs against the rider's) */
  const routeTangent = (x: number, z: number): [number, number] | null => {
    if (routeDistR(x, z, 8) > 8) return null
    const t = ot.track
    const i = routeIndex!.nearest(x, z, 8).i
    if (i < 0) return null
    const a = Math.max(0, i - 1)
    const b = Math.min(t.n - 1, i + 1)
    const dx = t.x[b] - t.x[a]
    const dz = t.z[b] - t.z[a]
    const L = Math.hypot(dx, dz)
    return L > 1e-6 ? [dx / L, dz / L] : null
  }
  /** The runs of the route inside `b` that no drawn road carries (J13b): the verge trees of a path across a hill follow them */
  const routeGapLines = (b: { minX: number; maxX: number; minZ: number; maxZ: number }): Array<{ sx: number[]; sz: number[]; cls: 'path' | 'tertiary' }> => {
    const t = ot.track
    const out: Array<{ sx: number[]; sz: number[]; cls: 'path' | 'tertiary' }> = []
    if (!drawRoute) return out
    let cur: { sx: number[]; sz: number[]; cls: 'path' | 'tertiary' } | null = null
    for (let i = 0; i < t.n; i++) {
      const inside = !ot.drawn[i] && t.x[i] >= b.minX && t.x[i] < b.maxX && t.z[i] >= b.minZ && t.z[i] < b.maxZ
      // J13b: over an underground match the route road is a carriageway (ROUTE_ROAD_UNDER_HALF_M): its verge trees stand off it
      const cls = ot.onRoad[i] ? 'tertiary' : 'path'
      if (inside) {
        if (!cur || cur.cls !== cls) out.push((cur = { sx: [], sz: [], cls }))
        cur.sx.push(t.x[i])
        cur.sz.push(t.z[i])
      } else cur = null
    }
    return out.filter((g) => g.sx.length >= 2)
  }
  // What the R0 cells' budget cannot touch: the far rings, the overlay, the cars, and the R1 cells (their mean while some are unbuilt)
  let race: RaceRig | null = null
  ledger.worldFixed = () => {
    const r1: number[] = []
    for (const g of liveGroups.values()) if (g.ring === 1) r1.push(meshTris(g.group))
    return Math.max(far.stats().tris, FAR_GUESS) + (enhanced ? LOD_NEAR_CELL_MAX * 525 : LOD_NEAR_RESERVE_TRIS) + BLD_LOD_RESERVE_TRIS + meshTris(overlay.group) + meshTris(traffic.mesh) + meshTris(crowdGroup) + (race ? race.tris() : 0) + r1Estimate(r1)
  }
  const actor = plugin?.createActor(scene, groundQ.floorAt, (opts.detail ?? DETAIL_LEVELS.medium).hiPolyRiders ? 2.5 : 1,
    groundQ.drawnAt, ot.track, Math.min(ot.track.total, startM), roadY)
  const actorGroup = actor?.group ?? new THREE.Group()
  riderGroup = actorGroup
  actorGroup.visible = !!actor && ot.track.n >= 2 && !saddle
  const pose = actor?.pose ?? restPose()
  hud.totalM = ot.track.total
  hud.toGoM = Math.max(0, ot.track.total - pose.s)
  ot.refresh(pose.s - NEAR_BEHIND_M, pose.s + NEAR_AHEAD_M)
  /** Rolling resistance at metres along the route: the matched way's, else the planner's surface stretches */
  const crrAtS = (s: number): number => {
    const t = ot.track
    if (t.n < 2) return surface.crrAt(s)
    const c = ot.crr[ot.matcher.indexAt(s)]
    return c > 0 ? c : surface.crrAt(s)
  }
  /** What the bike rides on: the grade along the overlay track and the surface's rolling resistance, and the point query */
  const rideGround: VehicleGround = { heightAt: groundQ.heightAt, roadAt: groundQ.roadAt, surfaceAt: groundQ.surfaceAt, waterAt: groundQ.waterAt, gradeAt: (s) => actor?.gradeAt(s) ?? 0, crrAt: crrAtS }
  const controller: SceneController | undefined = opts.controller?.({
    scene, proj, camera, canvas, rider: actorGroup, cells, far,
    demAt: groundQ.demAt, ground: rideGround, hud, attr, control: state, draws, opts,
    stream: () => engineStream, origin: first.poly, start: pose, diet: !dietOff() && !dietCapsOff(),
    pop: !popOff(), predict: debug.streamPredict, r0Near: debug.r0Near,
  })

  /** One swap at a time (the view queues them, this keeps the order if it does not) */
  let swapQueue: Promise<unknown> = Promise.resolve()
  let lastSwapMs = 0
  const markRoute = () => {
    const t = ot.track
    const [lng, lat] = t.n ? proj.toLngLat(t.x[t.n - 1], t.z[t.n - 1]) : [0, 0]
    setAttr('route-version', String(overlay.version))
    setAttr('route-end', `${lng.toFixed(5)},${lat.toFixed(5)}`)
    setAttr('route-km', (t.total / 1000).toFixed(2))
  }

  // E4: the rider's tile as one integer (no CellId and no key string a frame while the cell is the same)
  const r1Plan = { cell: -1, at: 0, version: -1 }
  const r0Rect = (c: CellId) => {
    const r = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity }
    for (const cc of neighbours(c, 1)) {
      const b = cellBounds(cc, proj)
      r.minX = Math.min(r.minX, b.minX)
      r.minZ = Math.min(r.minZ, b.minZ)
      r.maxX = Math.max(r.maxX, b.maxX)
      r.maxZ = Math.max(r.maxZ, b.maxZ)
    }
    return r
  }
  const updateCover = (x: number, z: number, t: number) => {
    const i = cellIndexOf(x, z, proj)
    if (i === r1Plan.cell && r1Plan.version === liveVersion && t - r1Plan.at < 1000) return
    r1Plan.cell = i
    const c = cellOf(x, z, proj)
    r1Plan.version = liveVersion
    r1Plan.at = t
    const grid: GridCell[] = neighbours(c, 3).map((cc) => ({ x: cc.x, y: cc.y, ...cellBounds(cc, proj), live: cells.ringOf(cc) !== null }))
    far.setCover(coverRect(c, grid))
    // The near cells' extras (R0, the 3x3 around the rider) draw their own turbines and pylons: the far kit stands down there
    marks?.setNear(r0Rect(c))
  }
  // Road probes: every 50 m ridden, the road mesh height under the camera against the terrain mesh height
  /** J13d: how far a drawn car's y is from the drawn road under it (dev hooks only: a few rays a tick, the cars within 250 m) */
  let trafficDyMax = 0
  let trafficDyN = 0
  /** The same against the profile height the rider rides (the road network's y at the car) */
  let trafficDyRoad = 0
  let dyCursor = 0
  const measureCarHeights = () => {
    const ps = traffic.positions()
    for (let k = 0; k < 3 && ps.length; k++) {
      const p = ps[dyCursor++ % ps.length]
      if (Math.hypot(p[0] - camera.position.x, p[2] - camera.position.z) > 250) continue
      const gc = groundQ.cellAt(p[0], p[2])
      const roads = gc?.roads
      if (!gc || gc.ring !== 0 || !roads) continue
      const net = groundQ.roadAt(p[0], p[2])
      if (net && net.d < 5 && net.kind !== 'tunnel') trafficDyRoad = Math.max(trafficDyRoad, Math.abs(net.y - (p[1] - CAR_LIFT_M)))
      let best = Infinity
      for (const h of groundHeights(groundRay, roads, p[0], p[2])) best = Math.min(best, Math.abs(h - (p[1] - CAR_LIFT_M)))
      if (best === Infinity) continue
      trafficDyN++
      if (best < 5) trafficDyMax = Math.max(trafficDyMax, best)
    }
  }
  let roadBad = 0
  let roadProbes = 0
  /** J13b: where the last bad probe was (x,z: what), for the hooks */
  let roadBadAt = ''
  const probeRoad = (x: number, z: number) => {
    const gc = groundQ.cellAt(x, z)
    if (!gc || gc.ring !== 0) return
    const hit = groundQ.roadAt(x, z)
    if (!hit || hit.d > 2.5 || hit.kind === 'tunnel') return
    const { terrain, roads } = gc
    if (!terrain || !roads) return
    const t = groundHeights(groundRay, terrain, x, z)[0]
    const r = groundHeights(groundRay, roads, x, z)[0]
    if (t === undefined || r === undefined) {
      roadProbes++
      roadBad++
      roadBadAt = `${Math.round(x)},${Math.round(z)}:${t !== undefined ? 'no-road' : 'no-ground'}`
      return
    }
    roadProbes++
    const dh = r - t
    if (dh < -ROAD_BELOW_MAX || (hit.kind !== 'bridge' && dh > ROAD_ABOVE_MAX)) {
      roadBad++
      roadBadAt = `${Math.round(x)},${Math.round(z)}:${dh.toFixed(2)} ${hit.kind}`
    }
  }
  // ---------- SL1: the road ahead is built before the rider gets there ----------
  // The route's next cells go first in the plan (policy.focus -> cells.setAhead), the stream budget rises as the nearest unbuilt one
  // nears, and the ride holds (pose.s stops, the speed is kept) when the rider is about to enter, or stands in, a cell that is not R0
  // live (hold.update, lib/world-engine/stream-hold.ts); the bookkeeping is the engine's (lib/world-engine/engine-stream.ts). E5 dev: ?w3dbody=N pins the frame body (the harness), ?w3dstream=fixed the pre-E5 budget (A/B)
  const pacer: RidePacer | null = !controller && needsRidePacing(opts.gpuRenderer ?? '') ? new RidePacer() : null
  const pacedLoad: boolean = !!pacer && (det.tier === 'low' || det.tier === 'medium')
  const engineStream = createEngineStream<CellStreamStats>({
    firstCellMs: pacedLoad ? 12 : undefined,
    previewMs: pacedLoad ? 6 : undefined,
    backgroundMs: pacedLoad ? 3 : undefined,
    proj, policy: controller?.policy ?? policy, cells, liveStore, lookahead: lookaheadOn, cpuScale, fixedBodyMs: fixedBodyOf(debug.bodyMs), streamFixed: debug.streamFixed, prefetchR1: controller?.prefetchR1 ?? PREFETCH_R1, control: state, pose: controller?.pose ?? pose, rider: hud,
    roadsOk: (k) => live.get(k)?.graph.roadsOk !== false,
    prefetch: (next) => store.prefetch(next),
    horizon: () => far.statsNow().horizon,
  })
  const hold = engineStream.hold
  const streamPolicy = () => controller?.policy ?? policy

  let raf = 0
  let disposed = false
  /** P4: the camera trails the rider by this much; it keeps below the hill while that point is in a tube too */
  const TUBE_CAM_BACK_M = 8
  /** The bike's pose for this frame (its one pose() call); the rider, the cell stream and the far rings stand on it, the camera follows */
  const place = (dt: number) => {
    if (controller) return controller.place()
    const track = ot.track
    if (track.n < 2) return
    const p = pose.pos
    const inTube = ot.inTube(pose.s)
    // One wheel can already be in the opening while the other is still outside.
    actor?.place(track, dt, ot.halfAt(pose.s), inTube || ot.inTube(pose.s - 1) || ot.inTube(pose.s + 1))
    if (saddle) {
      // Review tool: the eye on the saddle, looking along the route (turned by yaw/pitch from it)
      const yaw = ((saddle[0] || 0) * Math.PI) / 180
      const pitch = ((saddle[1] || 0) * Math.PI) / 180
      const a = pose.heading + yaw
      camera.position.set(p.x, p.y + EYE_M, p.z)
      camera.lookAt(p.x + Math.sin(a) * 50, p.y + EYE_M + Math.tan(pitch) * 50, p.z - Math.cos(a) * 50)
    } else if (view) {
      // Review tool: camera and target as offsets from the rider
      camera.position.set(p.x + view[0], p.y + view[1], p.z + view[2])
      camera.lookAt(p.x + view[3], p.y + view[4], p.z + view[5])
    } else {
      actor?.updateCamera(camera, track, dt, inTube || ot.inTube(pose.s - TUBE_CAM_BACK_M), surface.idAt(pose.s))
    }
    // E2: the stream's centre and the route's lists (handed over on the frame they changed), the far rings on the same centre
    const f = policy.focus(pose)
    cells.setRider(f.x, f.z, f.heading)
    if (f.fresh) cells.setAhead(f.ahead, f.routeR1)
    far.setRider(f.x, f.z)
    marks?.setRider(f.x, f.z)
    hud.x = p.x
    hud.z = p.z
    hud.heading = pose.heading
    hud.altitudeM = p.y
    // P4: the tunnel flag (the ambient engine echoes on it) is true while the rider rides inside a drawn tube
    hud.tunnel = inTube
    // P11: what is around the road here (houses, water, pasture, wood), read off the soundscape the cells baked
    hud.scape = scape.at(pose.s)
  }
  place(0)
  // PF1: the biome's air on the rider's light (biome-air.ts). sky-rig.ts applies the part's light and calls onLight; the biome tints that
  // light (sky stops, haze, key, shadow) and the result is written over the same uniforms, so the hour stays the rider's
  const forcedBiome = look.forcedBiome()
  const air = createBiomeAir(forcedBiome?.id ?? 'temperate', look.season)
  let airDirty = false
  const wx2 = new Weather2()
  let wxFirst = true
  let wxAge = 0
  let airFirst = true
  let rockFirst = true
  let rockKeyNow = ''
  const rockTarget = new THREE.Color()
  const skyUniforms = (): Record<string, { value: THREE.Color }> | null => {
    for (const o of scene.children) {
      const u = (o as THREE.Mesh).material && ((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms
      if (o.userData.hide === 'sky' && u?.top && u?.mid && u?.bot) return u as Record<string, { value: THREE.Color }>
    }
    return null
  }
  const skyBounce = new THREE.Color('#c6d6de')
  const pushAir = () => {
    const base = lightNow
    if (!base) return
    const airM = air.modify(base)
    const m = tuneThemeLight(airM, themeNow, NIGHT_UNIFORMS.night.value)
    if (m !== base || airDirty || enhanced) {
      hemi.color.copy(m.hemiSky)
      if (enhanced) hemi.color.lerp(skyBounce, .52 * Math.min(1, Math.max(0, (m.el - 5) / 24)) * (1 - NIGHT_UNIFORMS.night.value))
      hemi.groundColor.copy(m.hemiGround)
      hemi.intensity = m.hemiI * Math.PI
      sun.color.copy(m.sun)
      sun.intensity = m.sunI * Math.PI
      FX.hFog.value.x = m.haze
      renderer.setClearColor(m.fog)
      ;(scene.fog as THREE.Fog | null)?.color.copy(m.fog)
      const su = skyUniforms()
      if (su) {
        su.top.value.copy(m.top)
        su.mid.value.copy(m.mid)
        horizonBot(su.bot.value, m.bot, m.fog)
      }
      airDirty = m !== base
    }
    post.setLight(m)
    // S6: the sky the wet road mirrors
    WEATHER2_UNIFORMS.wxSky.value.copy(m.mid)
    // S14 & S10: keep the painted dome's horizon glow and the road's low-sun wheel-track sheen synced with the biome-modified light
    publishPaintedSky(m, NIGHT_UNIFORMS.night.value)
    ROAD_SUN_TINT.value.copy(m.sun)
    ROAD_SUN_TINT.low.value = lowSunShare(m.el) * Math.max(0, 1 - NIGHT_UNIFORMS.night.value)
    // S1: the part's painted light (shadow tone, key, rim, clouds) from the light as the biome has modified it, so it eases with it
    publishGrade(m, BIOME_AIR_UNIFORMS.airShadow.value, BIOME_AIR_UNIFORMS.airAmt.value, NIGHT_UNIFORMS.night.value, enhanced)
    // S3: the water under the same light (v2 never fed it one: it was midday at every hour), the air's sea colour and the shore tones
    setWaterV2(builder.waterMaterial, m, air.state)
    // LV3: the far sea takes the near open sea's colour (far cities on: the far sea material reads these)
    if (urbanFarOn()) setFarSea(builder.waterMaterial)
  }
  // The sky (J13, sky-rig.ts): dome, sun, light, fog, weather, wind, clouds, skyline and snow on the plain scene
  const riderPos = new THREE.Vector3()
  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const sky = createSkyRig({
    scene, renderer, canvas, sun, hemi, proj, points, baseAlt: points[0]?.elevation ?? 0, season: look.season, light: opts.light,
    nearFogM: det.fogNearM, farFogM: det.fogFarM, onLight: (l) => { lightNow = l; pushAir(); traffic.setSunElevation(l.el - 60 * NIGHT_UNIFORMS.night.value) },
    cloudSea: det.tier !== 'low',
    onDeck: (amt, top) => { post.setValleyFog(amt, top); canvas.dataset.deck = `${amt.toFixed(2)} ${Math.round(top)}` }, demAt: (x, z) => { const h = groundQ.heightAt(x, z); return Number.isFinite(h) ? h : null }, reducedMotion,
  })
  // Ghosts, the peloton, race props, climb signs and the TV cameras (J13, race-rig.ts): on the overlay track, counted in the ledger
  race = !drawRoute || !opts.raceRig ? null : opts.raceRig({
    scene, canvas, proj, points, sunDir: sky.sunDir, pixelRatio: renderer.getPixelRatio(), hiPoly: (opts.detail ?? DETAIL_LEVELS.medium).hiPolyRiders,
    lean: !richBase(opts.detail ?? { tier: 'low' }), low: (opts.detail?.tier ?? 'medium') === 'low', reducedMotion, tv: opts.tv,
    groundY: (x, z) => { const g = groundQ.floorAt(x, z); if (Number.isFinite(g)) return g; const h = groundQ.heightAt(x, z); return Number.isFinite(h) ? h : 0 },
    terrainY: (x, z) => { const h = groundQ.heightAt(x, z); return Number.isFinite(h) ? h : null },
    liveHeight: (x, z) => { const h = groundQ.drawnAt(x, z); return Number.isFinite(h) ? h : null },
    waterAt: (x, z) => groundQ.waterAt(x, z) !== null,
    landmark: (x, z) => far.landmark(x, z),
    liveSignData: () => {
      // Snapshot membership now, but defer the feature queries to the
      // sign pass. New arrivals already go through race.addCell.
      const cells = [...live.entries()]
      return (function* () {
        for (const [key, data] of cells) {
          if (data.mvtOk && live.get(key) === data) yield signDataOf(data)
        }
      })()
    },
  }, ot.track)
  const camTake = { fov: 58 }
  markRoute()
  // J13d: everything built so far into v1's look before the first frame compiles it
  hazeFloor(ot.track)
  lookSweep(false)
  shaderWarm?.warm(scene, [...far.shaderSamples(), ...builder.shaderSamples()])
  // J13d: the opening (v1's loading scene on v2): the route over the relief of its region, then one swoop into the ride camera.
  // ?w3dintro=0 (dev) skips it: the harness and the review tool's ride passes measure the ride, not the opening
  const introOff = debug.introOff
  // ?w3dnan=nan|inf|ninf (dev, BB1-2): one small clip-space quad whose fragment is NaN / +1e30 / -1e30, to see how far the post chain spreads it
  const nanMode = debug.nan
  if (nanMode) {
    const v = nanMode === 'inf' ? 'vec4(1e30)' : nanMode === 'ninf' ? 'vec4(-1e30)' : 'vec4(vec3(z0 / z0), 1.0)'
    const nanMat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, vertexShader: 'void main(){ gl_Position = vec4(position.xy * 0.07 + vec2(-0.55, 0.1), 0.0, 1.0); }', fragmentShader: `uniform float z0; void main(){ gl_FragColor = ${v}; }`, uniforms: { z0: { value: 0 } } })
    const nanQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), nanMat)
    nanQuad.frustumCulled = false
    nanQuad.renderOrder = 1e6
    scene.add(nanQuad)
  }
  if (!introOff && drawRoute && ot.track.n >= 2 && !view && !saddle && lightNow && !controller) {
    const L: Light = lightNow
    const stillOpening = reducedMotion || (opts.detail?.tier ?? 'medium') === 'low'
    opening = createOpening({
      scene, camera, track: ot.track, startS: pose.s, still: stillOpening,
      veilColour: new THREE.Color(L.fog).lerp(new THREE.Color(L.hemiGround), 0.45),
      fogNearM: det.fogNearM, fogFarM: det.fogFarM,
      setFog: (n, f) => sky.setFogDistances(n, f), setAir: (k) => post.setAir(k), setSky: (k) => sky.setOpening(k),
      // The far rings' own DEM (z10 Terrarium tiles) is the relief's source: one fetch for both
      tiles: {
        ensure: (_user, need, signal) => far.dem.ensure(need.demFar, signal),
        coarseDem: (x, z) => far.dem.heightAt(x, z, 10),
        release: () => undefined,
      },
      proj, sunDir: sky.sunDir, season: look.season,
      tint: (x, z) => {
        const lk = look.lookAt(x, z)
        const g = look.groundLookAt(x, z)
        return { low: lk.grass.low, high: lk.grass.high, forest: lk.canopy.conifer[0] ?? lk.canopy.broad[0] ?? lk.grass.floor, rock: '#' + (g.rock ?? new THREE.Color(lk.ground.rock)).getHexString(), snowLineM: g.snow, cover: ground.landcoverAt(x, z) }
      },
      horizonUp: () => far.stats().horizon,
    })
    actorGroup.visible = false
  }
  // The wide pass includes a small reserve. Between cell arrivals it
  // stays valid until the rider approaches either end of that reserve.
  let overlayAt = -Infinity
  let wideAt = -Infinity, wideVersion = -1, wideLive = -1
  let wideTrack: OverlayTrack | null = null
  let matching = false
  let matchedGeometry = -1
  let overlayLive = -1
  let nearTrack: OverlayTrack | null = null
  let nearFrom = -1, nearTo = -1, nearVersion = -1
  const refreshOverlay = (t: number) => {
    const s = pose.s
    // A cell came in or went: a stretch that was unknown is a gap now (or the road it was missing is there)
    const changed = overlayLive !== liveVersion
    if (changed) {
      overlayLive = liveVersion
      overlay.rebuildFrom(s + AHEAD_M)
    }
    // Successive frames usually cover exactly the same samples. Ground
    // replacements, profile changes and route swaps invalidate immediately.
    const from = ot.matcher.indexAt(s - NEAR_BEHIND_M)
    const to = ot.matcher.indexAt(s + NEAR_AHEAD_M)
    if (changed || ot !== nearTrack || nearVersion !== roadNetwork.version || from !== nearFrom || to !== nearTo) {
      nearTrack = ot
      nearFrom = from
      nearTo = to
      nearVersion = roadNetwork.version
      if (ot.refresh(s - NEAR_BEHIND_M, s + NEAR_AHEAD_M) > 0) overlay.rebuildFrom(s + NEAR_AHEAD_M)
    }
    if (!matching && t - overlayAt > 250 && (ot !== wideTrack || wideVersion !== roadNetwork.version ||
      wideLive !== liveVersion || Math.abs(s - wideAt) >= 32 || t - overlayAt > 2000)) {
      const track = ot
      const geometry = roadNetwork.geometryVersion
      const retry = matchedGeometry !== geometry || wideTrack !== track
      overlayAt = t
      wideAt = s
      wideTrack = ot
      wideVersion = roadNetwork.version
      wideLive = liveVersion
      const start = s - BEHIND_M - 40
      const end = s + AHEAD_M + 40
      // Only the immediate safety window is synchronous. Keep using the
      // current overlay while the rest is matched. Don't rescan stable
      // gaps every two seconds when only the DEM has changed.
      matching = true
      const current = () => !disposed && ot === track
      void matcher.match(track.matcher, start, end, retry, current).then(ok => {
        matching = false
        if (!current()) return
        reportMatch()
        if (geometry !== roadNetwork.geometryVersion || Math.abs(pose.s - s) > 40) {
          wideTrack = null
          return
        }
        matchedGeometry = geometry
        if (track.refresh(start, end, !ok && retry) > 0) overlay.rebuildFrom(s + AHEAD_M)
      })
    }
    overlay.update(s)
  }
  // A season change or a landed grid repaints the live cells' ground, nearest the rider first, in slices
  let repainting: { key: string; group: THREE.Group; gen: Generator } | null = null
  let repaintedCells = 0
  const staleCells = (): number => {
    const stamp = look.stamp()
    let n = 0
    for (const g of liveGroups.values()) {
      const r = g.group.userData.repaint as CellRepaint | undefined
      if (r && r.stamp !== stamp) n++
    }
    return n
  }
  // E5: the nearest due cell by the rider's cell as one integer (no CellId per group), the predicates made once
  let stampNow = 0
  const repaintDue = (g: { group: THREE.Group }) => { const r = g.group.userData.repaint as CellRepaint | undefined; return !!r && r.stamp !== stampNow }
  const lateDue = (g: { group: THREE.Group }) => !!(g.group.userData.lateExtras as LateExtras | undefined)?.ready()
  const tickRepaint = (busy: boolean) => {
    if (!repainting) {
      stampNow = look.stamp()
      const key = nearestCellKey(liveGroups, hud.x, hud.z, proj, repaintDue, 0.5)
      if (key === null) return
      const group = liveGroups.get(key)!.group
      repainting = { key, group, gen: (group.userData.repaint as CellRepaint).run() }
    }
    const t0 = performance.now()
    const budget = busy ? 1.5 : 4
    while (performance.now() - t0 < budget) {
      if (liveGroups.get(repainting.key)?.group !== repainting.group) {
        repainting = null
        return
      }
      if (repainting.gen.next().done) {
        repainting = null
        repaintedCells++
        return
      }
    }
  }
  // The features of cells whose extras feed had not landed at their build attach here, one cell at a time within a small budget
  let lateRun: { key: string; group: THREE.Group; gen: Generator; late: LateExtras; ms: number; max: number } | null = null
  const tickLate = (busy: boolean) => {
    if (!lateRun) {
      const key = nearestCellKey(liveGroups, hud.x, hud.z, proj, lateDue, 0)
      if (key === null) return
      const group = liveGroups.get(key)!.group
      const late = group.userData.lateExtras as LateExtras
      lateRun = { key, group, gen: late.run(), late, ms: 0, max: 0 }
    }
    const t0 = performance.now()
    const budget = busy ? 1.5 : 4
    while (performance.now() - t0 < budget) {
      if (liveGroups.get(lateRun.key)?.group !== lateRun.group) {
        lateRun = null
        return
      }
      const p0 = performance.now()
      const done = lateRun.gen.next().done
      const dt = performance.now() - p0
      lateRun.ms += dt
      lateRun.max = Math.max(lateRun.max, dt)
      if (done) {
        const info = lateRun.group.userData.extras as CellExtrasInfo | undefined
        if (info) {
          info.lateMs = lateRun.ms
          info.lateMaxMs = lateRun.max
        }
        delete lateRun.group.userData.lateExtras
        lateRun = null
        liveVersion++
        return
      }
    }
  }
  // ---------- E3: the frame is the world engine's tick (lib/world-engine/engine.ts) with the ride game's hooks (ride-game.ts) ----------
  const camFwd = new THREE.Vector3()
  const engineLive = createEngineLive({
    acct, liveGroups, camera, traffic, trains, far, cyclists: { group: crowdGroup }, overlay, ledger, budgetOn, drawnTris: () => draws.tris, cells, dressingSpent, riderNear, heals,
  })
  // The headless harness (tools/world-v2-harness) calls the probes itself once per sample: w3dautoprobe=off skips this copy
  const autoProbe = debug.autoProbe
  const game = controller ?? (actor && cyclists && actor.game({
    dev: debug.hooks, setAttr, attr, control: state, stream: engineStream, hud, opts, camera, canvas, scene, race: () => race, opening: () => opening, ot: () => ot,
    surface: () => surface, crrAt: crrAtS, reviewView: !!view, saddle: !!saddle, groundY: groundQ.floorAt, liveCoreNow: () => cells.stats().liveCore, probeRoad, draws, quality: () => quality,
    stats: createRideStats({ setAttr, attr, acct, stream: engineStream, cells, policy, pose, hud, proj, far, sky, look, cyclists, traffic, ground, staleCells, live, liveGroups, extrasData, routeLife, ledger }),
    telemetry: createRideTelemetry({
      dev: debug.hooks, setAttr, attr, acct, ledger, det: () => det, store, blobStore, farBlobs, bake, traffic, camera, measureCarHeights, renderStats: () => renderStats(), ot: () => ot, overlay, scape: () => scape,
      probes: {
        get roadProbes() { return roadProbes }, get roadBad() { return roadBad }, get roadBadAt() { return roadBadAt }, get seamMax() { return seamMax },
        get trafficDyMax() { return trafficDyMax }, get trafficDyN() { return trafficDyN }, get trafficDyRoad() { return trafficDyRoad },
      },
      live, liveGroups, proj, pose, hud, cells, liveVersion: () => liveVersion, autoProbe, roadProbe: () => roadProbe(), junctionProbe: () => junctionProbe(), bends: () => bends(),
      water: builder.water, air,
    }),
  }))
  if (!game) throw new Error('Missing scene controller')
  const engine = createWorldEngine<CameraTake>({
    control: state,
    pose: controller?.pose ?? pose,
    route: () => ot.track,
    ride: (sdt) => {
      if (controller) return controller.step(sdt)
      return actor?.step(sdt, rideGround) ?? false
    },
    overlay: drawRoute ? refreshOverlay : () => {},
    place,
    camera: {
      take: (take) => {
        camera.position.set(take.pose.pos.x, take.pose.pos.y, take.pose.pos.z)
        camera.lookAt(take.pose.look.x, take.pose.look.y, take.pose.look.z)
        if (camera.fov !== take.pose.fov || camera.near !== take.pose.near) {
          camera.fov = take.pose.fov
          camera.near = take.pose.near
          camera.updateProjectionMatrix()
        }
      },
      restore: () => {
        camera.fov = camTake.fov
        camera.near = 0.3
        camera.updateProjectionMatrix()
      },
    },
    stream: engineStream,
    live: engineLive,
    world: {
      clocks: (dt) => {
        WATER_UNIFORMS.time.value += dt
        GRASS_UNIFORMS.grassTime.value += dt
        LIFE_UNIFORMS.lifeTime.value += dt
        LIFE_UNIFORMS.lifeSeason.value = SEASON_BIT[look.season]
      },
      life: (dt) => {
        trains.update(dt, camera.position, camera.getWorldDirection(camFwd), false, pose.s)
        traffic.tick(1.5, routeDist, routeTangent)
        cyclists?.update(reducedMotion ? 1e-4 : dt, pose.s, state.paused || hud.finished ? 0 : pose.speed, ot.track, (s) => ot.halfAt(s), actor?.lean ?? 0)
        traffic.update(dt, camera.position, cyclists?.poses())
        riderPos.set(hud.x, hud.altitudeM, hud.z)
      },
      air: (dt) => {
        // PF1: the biome under the rider sets the air target (hysteresis 0.6 / 0.4), the air eases over about 60 s; a forced biome or the first frame snaps
        const bm = look.mixAt(hud.x, hud.z)
        if (air.setMix({ a: bm.a, b: bm.b, t: bm.t }, look.season) && (airFirst || forcedBiome)) air.snap()
        airFirst = false
        // S6: the weather answers on the ground: overcast palette and snow caps through the air state, rain strokes and the wet road eased here
        let wxPush = false
        if (!weather2Off()) {
          const sk = sky.weather?.sky ?? null
          // The sky's weather may arrive a frame after the first one (a ?w3dweather pick, a restored ride): the first weather seen in the first 3 s snaps
          wxAge += dt
          const wxSnap = wxFirst && (sk !== null || wxAge > 3)
          const cl = look.climateAt(hud.x, hud.z)
          const cover = cl ? cl.info.snowCover[monthForPick(look.season, cl.lat)] ?? 0 : 0
          if (air.setWeather(weatherTargets(sk).overcast, snowCapsTarget(sk, cover)) && (wxSnap || forcedBiome)) { air.snap(); wxPush = true }
          wx2.set(sk, sky.weather?.wet)
          wx2.step(dt, wxSnap)
          if (wxSnap) wxFirst = false
          RAIN_UNIFORMS.rainAmt.value = reducedMotion || hud.tunnel ? 0 : wx2.rain
          RAIN_UNIFORMS.rainT.value = (RAIN_UNIFORMS.rainT.value + dt * (reducedMotion ? 0.5 : 1)) % 1000
          WEATHER2_INFO.rain = wx2.rain
          WEATHER2_INFO.wet = wx2.wet
          WEATHER2_INFO.overcast = air.state.overcast
          WEATHER2_INFO.snowCaps = air.state.caps
          WEATHER2_INFO.farShadow = CLOUD_SHADOW.csK.value
        }
        if (air.step(dt) || forcedBiome || wxPush) pushAir()
        // PF2: the rock facets take the rider's biome row rock colour, eased like the air (a forced biome or the first frame snaps)
        const rockKey = `${air.primary}|${look.season}`
        if (rockKey !== rockKeyNow) {
          rockKeyNow = rockKey
          rockTarget.set(air.primary === 'temperate' ? ROCK_FALLBACK : paletteRow(air.primary, look.season).rock)
        }
        const rockTo = rockTarget
        if (rockFirst || forcedBiome) PAPER_FACETS.pfRock.value.copy(rockTo)
        else PAPER_FACETS.pfRock.value.lerp(rockTo, 1 - Math.exp((-dt * 3) / AIR_EASE_S))
        rockFirst = false
        const biomeTag = `${air.primary}:${bm.w.toFixed(2)}`
        if (canvas.dataset.w3dBiome !== biomeTag) {
          canvas.dataset.w3dBiome = biomeTag
          sky.setBiome(air.primary)
        }
      },
      sky: (dt) => {
        sky.update(dt, riderPos, camera, pose.s, ot.track, hud.tunnel, hud.scape)
        const weather = sky.weather?.sky
        const fair = (!weather || weather === 'clear' || weather === 'partly') && (lightNow?.el ?? 0) > 8 && NIGHT_UNIFORMS.night.value < .1
        walls?.update(hud.x, hud.z, richBase(det))
        meadow.update(hud.x, hud.z, reducedMotion ? 0 : dt, look.season, fair, !hud.tunnel && (!opening || opening.phase === 'done'))
        ROAD_UNIFORMS.sunDirView.value.copy(sky.sunDir).transformDirection(camera.matrixWorldInverse)
      },
    },
    detail: (t, busy, farFirst) => {
      tickRepaint(busy)
      tickLate(busy)
      updateCover(hud.x, hud.z, t)
      setGroundDetail(hud.x, hud.z, look.season)
      if (longView) tickLongView()
      far.tick(t, busy, farFirst)
      marks?.tick(t, busy, camera, viewHeightPx)
    },
    look: (t, rawMs) => {
      if (pacer) {
        const urgent = state.boost || engineStream.hold.decision.holding ||
          (engineStream.ready && engineStream.hold.decision.nearestCold <= 650)
        const quiet = pacedLoad && !debug.streamFixed && cpuScale === 1 && !urgent && pacer.settling(t, engineStream.ready)
        worker.terrainRestMs = quiet ? (engineStream.ready ? 10 : 7) :
          engineStream.ready ? (resolution.underPressure ? 10 : 4) :
            engineStream.st.liveCore && !state.boost && !debug.streamFixed ? 5 : 0
      }
      if (t - lookAt > LOOK_SWEEP_MS) {
        lookAt = t
        hazeFloor(ot.track)
        lookSweep(true)
      }
      // The loader and intro have their own budgets. They cannot tell
      // us whether the road will fit at the requested resolution.
      if (governor.auto && (!pacer || (engineStream.ready && (!opening || opening.phase === 'done')))
        && resolution.step(pacer?.resolutionMs(rawMs) ?? rawMs)) resize()
      const nextQ = governor.step(Math.min(100, Math.max(1, rawMs)), quality)
      if (nextQ !== quality) {
        quality = nextQ
        post.quality = quality
        lookSweep(true)
      }
    },
    render: (f) => {
      if (pacer && !opening && !f.ready && !f.loaded && !captures.pending
        && (det.tier === 'low' || det.tier === 'medium') && !pacer.preview(f.t, f.liveChanged)) {
        f.drawFrame = false
        return performance.now()
      }
      renderer.info.reset()
      if (debug.geomorph) tickMorphClock()
      draws.shadowCalls = 0
      draws.shadowTris = 0
      const drawAt = performance.now()
      setRiderLamp(actor?.aimLamp, controller || ot.track.n < 2 || nightOff() ? 0 : NIGHT_UNIFORMS.night.value)
      const hiding = hidden.size > 0
      if (hiding) hideScene()
      // The `post` chip forces the plain render (the post chain's own maths is not touched)
      post.quality = hidden.has('post') ? 'off' : quality
      if (f.drawFrame && !post.render(scene, camera, sky.sunDir, f.drawFocus, f.dt)) {
        renderer.setRenderTarget(null)
        renderer.render(scene, camera)
        post.onScene?.()
      }
      if (captures.pending) captures.flush(canvas)
      if (hiding) unhideScene()
      shaderWarm?.tick(f.t)
      draws.postCalls = renderer.info.render.calls - draws.calls - draws.shadowCalls
      return drawAt
    },
    liveVersion: () => liveVersion,
    hooks: game.hooks,
    bodyClock: engineStream.body.fixedMs === null ? () => performance.now() : null,
  })
  let rideFrame = 0
  const frame = (t: number) => {
    if (disposed) return
    raf = requestAnimationFrame(frame)
    // Keep loading, the opening camera and captures responsive. Pass real
    // timestamps through so a skipped callback never slows the bike clock.
    const spare = !!pacer && !pacer.settling(t, engineStream.ready) && !debug.streamFixed && cpuScale === 1 && !resolution.underPressure && engineStream.loaded
      && engineStream.st.liveCore >= 9 && !engineStream.hold.decision.holding && engineStream.hold.decision.nearestCold > 650
    if (pacer && !pacer.take(t, engineStream.ready && (!opening || opening.phase === 'done')
      && !captures.pending && !state.boost && (det.tier === 'low' || det.tier === 'medium'), spare)) {
      // Only borrow from surplus streaming. No simulation, upload or scene
      // swap on a skipped refresh. The next normal tick pays for this slice.
      if (spare) {
        const budget = pacer.spareBudget(performance.now(), engineStream.budgetNow)
        if (budget) cells.advanceBuild(budget)
      }
      return
    }
    lampTick(t)
    const current = engine.tick(t)
    game.after(current)
    if (current.drawFrame) attr.num('ride-frame', ++rideFrame)
  }

  raf = requestAnimationFrame(frame)

  // The opening: the aerial view while the cells build (a still under reduced motion and on the Low tier), then the swoop
  setAttr('intro', opening ? 'aerial' : 'still')

  const seekM = (m: number) => {
    actor?.seek(m)
    hud.finished = false
  }
  const overlayInfo = (): OverlayInfo => ({
    version: overlay.version,
    cutMs: +overlay.lastCut.ms.toFixed(2),
    cutSamples: overlay.lastCut.samples,
    routeRoad: overlay.lastRoad,
    swapMs: lastSwapMs,
    track: ot.stats(),
  })
  /**
   * The route changed from the junction at point `junctionIdx` on (free ride turn, leaving the plan): the Track and the
   * overlay are cut again from there. The matcher runs independently of the cell and far-ring streams: the stream follows the rider as
   * before and the new road is matched against the cells that are live (the rest as they come in).
   */
  const applySwap = async (pts: readonly RoutePoint[], junctionIdx: number, sources?: SwapSources): Promise<SwapResult | null> => {
    void sources
    if (disposed || pts.length < 2) return null
    const t0 = performance.now()
    const next = overlayTrackOf(pts)
    const built = performance.now()
    const keepS = next.poly.ps[Math.max(0, Math.min(pts.length - 1, junctionIdx))]
    const old = ot
    const prepared = await prepareTurn(next.ot, old, keepS, {
      behind: NEAR_BEHIND_M, ahead: AHEAD_M + 40, minAhead: SWAP_MIN_AHEAD_M,
      riderS: () => pose.s, version: () => roadNetwork.version,
      cancelled: () => disposed || ot !== old,
      matchAhead: (from, to) => matcher.match(next.ot.matcher, from, to, true, () => !disposed && ot === old),
      now: () => performance.now(), pause: () => new Promise(resolve => setTimeout(resolve, 0)),
    })
    if (!prepared || disposed || ot !== old || pose.s > keepS - SWAP_MIN_AHEAD_M) return null
    // Publish in one turn of the event loop. There is no frame with the
    // new line and an old bike follower, racer, grade or soundscape.
    reportMatch()
    const commit = performance.now()
    ot = next.ot
    actor?.setTrack(ot.track)
    race?.retrack(ot.track, pts)
    scape = scape.retrack(ot.track)
    surfaceScale = ot.track.total > 0 ? next.poly.plannerTotal / ot.track.total : 1
    overlay.setOverlayTrack(ot)
    overlay.update(pose.s)
    if (pose.s < ot.track.total) hud.finished = false
    hud.totalM = ot.track.total
    markRoute()
    const done = performance.now()
    lastSwapMs = +(done - t0).toFixed(1)
    setAttr('swap-ms', String(lastSwapMs))
    setAttr('swap-apply-ms', (done - commit).toFixed(1))
    setAttr('swap-match-max-ms', prepared.peakMs.toFixed(1))
    setAttr('swap-track-ms', (built - t0).toFixed(1))
    setAttr('swap-slices', String(prepared.slices))
    return {
      route: { proj, track: ot.track } as unknown as RouteWorld,
      keepS,
      stale: [],
      spliceMs: +(commit - t0).toFixed(1),
      applyMs: +(done - commit).toFixed(1),
      onMain: true,
    }
  }
  const buildingTotals = () => {
    let bldFootprints = 0
    let bldBuilt = 0
    const bldDropped = { road: 0, water: 0, neighbour: 0, budget: 0 }
    for (const g of liveGroups.values()) {
      const b = g.group.userData.buildings as CellBuildingsInfo | undefined
      if (!b) continue
      bldFootprints += b.owned
      bldBuilt += b.houses + b.churches + b.landmarks
      bldDropped.road += b.dropped.road
      bldDropped.water += b.dropped.water
      bldDropped.neighbour += b.dropped.neighbour
      bldDropped.budget += b.dropped.budget
    }
    let builtTris = 0
    for (const g of liveGroups.values()) builtTris += meshTris(g.group)
    return { bldFootprints, bldBuilt, bldDropped, drawnTris: draws.tris, drawnCalls: draws.calls, builtTris: Math.round(builtTris) }
  }
  const renderStats = (): RenderStats => {
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
    return {
      calls: draws.calls,
      tris: draws.tris,
      shadowCalls: draws.shadowCalls,
      shadowTris: draws.shadowTris,
      postCalls: draws.postCalls,
      post: quality,
      shadows: quality !== 'off',
      heapMb: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : 0,
      geoMb: +(cells.stats().gpuBytes / 1048576).toFixed(2),
      buildMs: {
        r0: { p50: pct(buildMs[0], 0.5), p95: pct(buildMs[0], 0.95), n: buildMs[0].length },
        r1: { p50: pct(buildMs[1], 0.5), p95: pct(buildMs[1], 0.95), n: buildMs[1].length },
      },
      roadBad,
      roadProbes,
      seamMax,
      ...buildingTotals(),
    }
  }
  /** The ground look's counters (J10): requests by source, what the look holds, the repaint queue */
  const groundInfo = (): GroundInfo => ({ ...ground.stats(), look: look.stats(), stale: staleCells(), repainted: repaintedCells, farRepaints: far.stats().repaints })
  /** Mean vertex colour of the live R0 terrain meshes (r, g, b in 0..1) and how many vertices: the review's season check */
  const groundMean = (): { r: number; g: number; b: number; n: number } => {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (const e of liveGroups.values()) {
      if (e.ring !== 0) continue
      const mesh = groundQ.cells.get(e.cell)?.terrain
      const c = mesh?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined
      if (!c) continue
      for (let i = 0; i < c.count; i += 3) {
        r += c.getX(i)
        g += c.getY(i)
        b += c.getZ(i)
        n++
      }
    }
    return n ? { r: r / n, g: g / n, b: b / n, n } : { r: 0, g: 0, b: 0, n: 0 }
  }
  // J13: the road-above probe. The drawn terrain of a live R0 cell as a sampler (cached per cell), the profile lines of the
  // network against it. Dev only: it walks every road of the nine cells every 5 m
  const probeSamplers = new WeakMap<THREE.Object3D, TerrainSampler>()
  const probeMeshes = new WeakMap<THREE.Object3D, THREE.BufferAttribute>()
  const junctionProbe = (keep = 12): JunctionProbeResult => {
    const boxes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = []
    for (const g of liveGroups.values()) {
      if (g.ring !== 0) continue
      const mesh = groundQ.cells.get(g.cell)?.terrain
      if (!mesh) continue
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      const b = mesh.geometry.boundingBox
      if (b) boxes.push({ minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z })
    }
    if (!boxes.length) return probeJunctions([], () => false)
    const all = { minX: Math.min(...boxes.map((b) => b.minX)), maxX: Math.max(...boxes.map((b) => b.maxX)), minZ: Math.min(...boxes.map((b) => b.minZ)), maxZ: Math.max(...boxes.map((b) => b.maxZ)) }
    const lines = store.network.linesNear(all, 0).map((l) => ({ wayId: l.wayId, cls: l.cls, rb: l.way.roundabout === true, ow: (l.way.ow ?? 0) as 0 | 1 | -1, name: l.way.name, ref: l.way.ref, sx: l.sx, sz: l.sz, osm: l.way.osm, x: l.way.x, z: l.way.z, profile: l.profile }))
    return probeJunctions(lines, (x, z) => boxes.some((b) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ), keep, (id) => store.network.nodes.has(id))
  }
  const roadProbe = (near?: { x: number; z: number; r: number }, snapshot = false): RoadProbeResult => {
    const total = emptyProbe()
    for (const g of liveGroups.values()) {
      if (g.ring !== 0) continue
      const mesh = groundQ.cells.get(g.cell)?.terrain
      if (!mesh) continue
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
      const idx = mesh.geometry.getIndex()
      if (!idx) continue
      let sampler = probeSamplers.get(g.group)
      let box = mesh.geometry.boundingBox
      if (!box) {
        mesh.geometry.computeBoundingBox()
        box = mesh.geometry.boundingBox
      }
      if (!box) continue
      const bounds = { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z }
      if (!sampler) {
        const xz = new Float64Array(pos.count * 2)
        for (let i = 0; i < pos.count; i++) {
          xz[2 * i] = pos.getX(i)
          xz[2 * i + 1] = pos.getZ(i)
        }
        sampler = new TerrainSampler(xz, (i) => pos.getY(i), idx.array as ArrayLike<number>, bounds, () => Number.NaN)
        for (const _ of sampler.index()) void _
        probeSamplers.set(g.group, sampler)
        probeMeshes.set(g.group, pos)
      }
      const drawn = g.group.userData.drawnLines as ReturnType<typeof store.network.linesNear> | undefined
      const lines = (snapshot && drawn ? drawn : store.network.linesNear(bounds, 0)).map((l) => ({ wayId: l.wayId, cls: l.cls, sx: l.sx, sz: l.sz, half: l.widths?.half, y: l.profile.y, kind: l.profile.kind }))
      const sm = sampler
      mergeProbe(total, probeRoads(lines, bounds, (x, z) => sm.heightAt(x, z), undefined, near))
    }
    for (const h of [...total.worst.slice(0, 8), ...total.sample.slice(0, 40)]) {
      const n = groundQ.roadAt(h.x, h.z, 48)
      let tri: unknown = null
      for (const g of liveGroups.values()) {
        const sm = probeSamplers.get(g.group)
        const pos = probeMeshes.get(g.group)
        const t = sm && pos ? sm.triangleAt(h.x, h.z) : null
        if (t && pos) {
          tri = t.map((i) => [+(pos.getX(i) - h.x).toFixed(1), +(pos.getZ(i) - h.z).toFixed(1), +(pos.getY(i) - (h.roadY ?? 0)).toFixed(2)])
          break
        }
      }
      h.why = { near: n ? { way: n.wayId, y: +n.y.toFixed(2), kind: n.kind, cls: n.cls, d: +n.d.toFixed(1) } : null, tri }
    }
    return total
  }
  const bends = (): BendStats => {
    const seen = new Set<number>()
    const lines: Array<{ wayId: number; sx: ArrayLike<number>; sz: ArrayLike<number> }> = []
    for (const g of liveGroups.values()) {
      if (g.ring !== 0) continue
      const mesh = groundQ.cells.get(g.cell)?.terrain
      const box = mesh?.geometry.boundingBox
      if (!box) continue
      for (const l of store.network.linesNear({ minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z }, 0)) {
        if (seen.has(l.wayId)) continue
        seen.add(l.wayId)
        lines.push(l)
      }
    }
    return bendStats(lines)
  }
  // v1's __world3dDev does not carry v2's extras, so the far probe is also on its own dev object (dev gate only)
  const exposeDev = () => {
    if (!debug.hooks) return
    opts.devHooks?.world?.({
      farProbe: () => far.probe(camera.position),
      marks: () => marks?.stats() ?? null,
      // S5b: the review harness sets the light without a reload (a part name or a SunLightV2-shaped spec), dev gate only
      setLight: (l: Parameters<typeof sky.setLight>[0]) => { sky.setLight(l) },
      // P11: the soundscape bits at s (the rider's own when omitted) and the bake's counters
      scapeAt: (at?: number) => scape.at(at ?? pose.s),
      scapeStats: () => scape.stats(),
      riderS: () => pose.s,
      rideFrame: () => {
        const i = ot.matcher.indexAt(pose.s)
        const { samples, wayId, dir } = ot.matcher
        const eye = camera.position
        const forward = camera.getWorldDirection(new THREE.Vector3())
        return {
          station: pose.s, wayId: wayId[i], direction: dir[i], cells: [...liveGroups.keys()],
          gpx: [samples.x[i], samples.z[i]], centre: [ot.track.x[i], ot.track.z[i]],
          rider: actorGroup.position.toArray(), eye: eye.toArray(),
          pitch: Math.asin(THREE.MathUtils.clamp(forward.y, -1, 1)) * 180 / Math.PI,
          terrain: groundQ.drawnAt(eye.x, eye.z), dem: groundQ.demAt(eye.x, eye.z),
          inTube: ot.inTube(pose.s), rig: actor?.cameraProbe?.(),
        }
      },
      far: () => far.stats(),
      ground: () => groundInfo(),
      groundMean: () => groundMean(),
      setSeason: (se: Parameters<typeof look.setSeason>[0]) => { look.setSeason(se) },
      // J8: the seams above 5 cm per live pair and each cell's water (source, bodies, ms), for the review harness
      seams: () => [...seams.entries()].filter(([, v]) => v > 0.05),
      seamAt: () => [...seams.entries()].filter(([, v]) => v > 1).map(([k, v]) => {
        const [a, b] = k.split('|')
        const xz = (seamAt.get(k) ?? '').split(' ')[0].split(',').map(Number)
        const why = (c: string) => (liveGroups.get(c)?.group.userData.terrain as CellTerrainInfo | undefined)?.probe?.(xz[0], xz[1]) ?? '-'
        const drift = (c: string) => ((liveGroups.get(c)?.group.userData.roadDrift as (() => number) | undefined)?.() ?? -1).toFixed(2)
        return [k, v, seamAt.get(k), `A: ${why(a)} drift=${drift(a)} heals=${heals.get(a) ?? 0} | B: ${why(b)} drift=${drift(b)} heals=${heals.get(b) ?? 0}`]
      }),
      roadProbe,
      junctionProbe,
      // JM: the ways through a node as the junction probe sees them (profile samples and kinds), for the junction diagnosis
      nodeDump: (x: number, z: number, r = 3) => store.network.linesNear({ minX: x - r, maxX: x + r, minZ: z - r, maxZ: z + r }, 0).map((l) => ({
        id: l.wayId, cls: l.cls, osm: Array.from(l.way.osm as ArrayLike<number>), solved: Array.from(l.way.osm as ArrayLike<number>, (n) => store.network.nodes.get(n)), nodeAt: Array.from(l.profile.nodeAt),
        s: Array.from(l.profile.s, (v) => +v.toFixed(1)), y: Array.from(l.profile.y, (v) => +v.toFixed(2)), kind: l.profile.kind.map((k) => k[0]).join(''), straight: l.profile.straight, br: l.way.br, tu: l.way.tu,
        wx: Array.from(l.way.x as ArrayLike<number>, (v) => +v.toFixed(1)), wz: Array.from(l.way.z as ArrayLike<number>, (v) => +v.toFixed(1)),
      })),
      bends,
      trackY: (a: number, b: number, step = 1) => { const o: number[][] = []; for (let m = a; m <= b; m += step) { const p = trackAt(ot.track, m); o.push([m, +p.y.toFixed(2), +gradeAt(ot.track, m).toFixed(3)]) } return o },
      // J13d: the elevation audit, every track sample whose cell is live: s, the rider's road y, the planner's (GPX) elevation, the raw
      // DEM under the GPX sample, 1 = on a road height, the matched way's class and id
      elevTrack: () => {
        const t = ot.track
        const raw = resampleRoute(first.poly.px, first.poly.pz, first.poly.ps, opts.routeSampleM)
        const o: Array<[number, number, number, number, number, string, number]> = []
        for (let i = 0; i < t.n && i < raw.n; i++) {
          if (!groundQ.cellAt(raw.x[i], raw.z[i])?.dem) continue
          const w = ot.matcher.wayId[i]
          o.push([+t.s[i].toFixed(1), +t.y[i].toFixed(2), +first.poly.elevAt(raw.s[i]).toFixed(2), +groundQ.demAt(raw.x[i], raw.z[i]).toFixed(2), ot.onRoad[i], w ? store.network.classOf(w) ?? '' : '', w])
        }
        return o
      },
      // FC: the rider-way audit, every track sample whose cell is live: s, matched way id, its highway value, its class, its surface tag,
      // drawn, onRoad, the match distance, the surface id the ridden road is drawn with (the way's, else the route road's), x, z
      riderWays: () => {
        const t = ot.track
        const raw = resampleRoute(first.poly.px, first.poly.pz, first.poly.ps, opts.routeSampleM)
        const o: Array<[number, number, string, string, string, number, number, number, number, number, number, number, string, string]> = []
        for (let i = 0; i < t.n && i < raw.n; i++) {
          if (!groundQ.cellAt(raw.x[i], raw.z[i])?.dem) continue
          const w = ot.matcher.wayId[i]
          // The nearest carriageway (not a footway, path, cycleway or track) within 25 m, matched or not; and the nearest way of any
          // kind within 80 m ("kind:surface@d"), to see what lies beside a route with no match
          let near: { d: number; k: string } | null = null
          let any = ''
          let anyD = 1e9
          for (const c of store.network.candidates(t.x[i], t.z[i], 80)) {
            const wy = store.network.wayOf(c.wayId)
            const k = wy?.k ?? ''
            if (k && c.d < anyD) { anyD = c.d; any = `${k}:${wy?.surface ?? '-'}@${c.d.toFixed(0)}` }
            if (k && c.d <= 25 && isCarriageway(k) && (!near || c.d < near.d)) near = { d: c.d, k }
          }
          const way = w ? store.network.wayOf(w) : null
          const cls = w ? store.network.classOf(w) : null
          const sid = ot.drawn[i] && way && cls ? roadSurfaceId(way.surface, cls, way.k) : ot.matchedSurfaceId(i) >= 0 && !ot.onRoad[i] ? ot.matchedSurfaceId(i) : routeRoadSurface(surface.idAt(t.s[i]), !!ot.onRoad[i])
          o.push([+t.s[i].toFixed(1), w, way?.k ?? '', cls ?? '', way?.surface ?? '', ot.drawn[i], ot.onRoad[i], +ot.matcher.d[i].toFixed(1), sid, +t.x[i].toFixed(1), +t.z[i].toFixed(1), near ? +near.d.toFixed(1) : -1, near?.k ?? '', any])
        }
        return o
      },
      conformStats: () => [...liveGroups.values()].filter((g) => g.ring === 0).map((g) => g.group.userData.conform ?? null),
      drawnRoadProbe: (r = 150) => roadProbe({ x: actorGroup.position.x, z: actorGroup.position.z, r }, true),
      roadProbeRider: (r = 150) => roadProbe({ x: actorGroup.position.x, z: actorGroup.position.z, r }),
      water: () => [...liveGroups.entries()].map(([k, g]) => [k, g.ring, g.group.userData.water ?? null]),
      wayDebug: (id: number) => store.network.debugWay(id),
      // J13b: each live R0 cell's fixed cost (terrain, roads, water triangles) and its refinement vertices
      cellTris: () => [...liveGroups.entries()].filter(([, g]) => g.ring === 0).map(([k, g]) => {
        const u = g.group.userData
        return `${k} terrain ${(u.terrain as CellTerrainInfo | undefined)?.tris ?? 0} verts ${(u.terrain as CellTerrainInfo | undefined)?.verts ?? 0} roads ${u.roads ? meshTris(u.roads as THREE.Mesh) : 0} water ${(u.water as { tris?: number } | undefined)?.tris ?? 0} refine ${(u.conform as { added?: number } | undefined)?.added ?? 0}`
      }),
      // J13b: each live R0 cell's buildings (footprints owned, built, triangles against the allowance, the near band)
      /** P13b: per R0 cell, what the Epic ground laid (tufts, rocks, strips, priced and laid triangles, calls, ms) */
      epicCells: () => [...liveGroups.entries()].filter(([, g]) => g.ring === 0 && g.group.userData.epic).map(([k, g]) => ({ cell: k, ...(g.group.userData.epic as CellEpicInfo) })),
      treeCells: () => [...liveGroups.entries()].filter(([, g]) => g.ring === 0).map(([k, g]) => {
        const t = g.group.userData.trees as CellVegetationInfo | undefined
        return t ? `${k} full ${t.full} route ${t.route ?? 0} verge ${t.verge} cards ${t.cards} tries ${t.tries} rej ${Object.entries(t.rejected).map(([r, n]) => `${r}=${n}`).join(',')} clr ${t.clearance.dropped}` : `${k} -`
      }),
      // J13b pass 3: the trees within r of the rider (the harness's trees60 counts from 7 m ahead of the camera), nearest first
      treesNear: (r = 60) => {
        const out: string[] = []
        const px = actorGroup.position.x
        const pz = actorGroup.position.z
        const M = new THREE.Matrix4()
        for (const [k, g] of liveGroups) g.group.traverse((o) => {
          const im = o as THREE.InstancedMesh
          if (!im.isInstancedMesh || (o.userData.kind !== 'trees' && o.userData.kind !== 'treeCards')) return
          for (let i = 0; i < im.count; i++) {
            im.getMatrixAt(i, M)
            const d = Math.hypot(M.elements[12] - px, M.elements[14] - pz)
            if (d <= r) out.push(`${d.toFixed(0)}@${k}`)
          }
        })
        return { at: [+px.toFixed(0), +pz.toFixed(0)], n: out.length, d: out.sort((a, b) => parseFloat(a) - parseFloat(b)).slice(0, 12) }
      },
      bldCells: () => [...liveGroups.entries()].filter(([, g]) => g.ring === 0).map(([k, g]) => {
        const b = g.group.userData.buildings as CellBuildingsInfo | undefined
        return b ? `${k} own ${b.owned} built ${b.houses + b.churches + b.landmarks} tris ${b.tris}/${b.maxTris ?? '-'} near ${b.nearWindowed ?? 0}/${b.nearCut ?? 0} drop r${b.dropped.road} n${b.dropped.neighbour} b${b.dropped.budget}` : `${k} -`
      }),
      // J13b: each live R0 cell's road furniture (the verge kit) and its share of the allowance
      edgeCells: () => [...liveGroups.entries()].filter(([, g]) => g.ring === 0).map(([k, g]) => {
        const x = g.group.userData.extras as CellExtrasInfo | undefined
        return x ? `${k} allow ${x.allow} tris ${x.tris} edges ${JSON.stringify(x.edges)} features ${JSON.stringify(x.features)}` : `${k} -`
      }),
      /**
       * S2b pop probe: per R0 cell, its first build against the live one within POP_R_M of the rider (trees, full trees, building
       * count, the site signature), the grant at the first plan and now, the builds in this R0 life and the terrain triangles
       */
      popCells: (r = POP_R_M) => {
        const px = actorGroup.position.x
        const pz = actorGroup.position.z
        const rows: unknown[] = []
        for (const [k, g] of liveGroups) {
          if (g.ring !== 0) continue
          const f = popFirst.get(k)
          if (!f) continue
          const u = g.group.userData
          // The building count is the cell's (no positions kept): it counts only for a cell the rider is within r of
          const near = riderNear(k)
          const row = popRow(k, { sites: f.sites, bld: near ? f.bld : 0 }, { sites: (u.treeSites as PopSite[] | undefined) ?? [], bld: near ? bldCount(u) : 0 }, px, pz, f.builds, r)
          const granted = (u.budget as CellBudget | undefined)?.total ?? 0
          rows.push({ ...row, pop: { planned: f.granted, final: granted }, near, terrainTris: (u.terrain as CellTerrainInfo | undefined)?.tris ?? 0, kinds: (u.terrain as CellTerrainInfo | undefined)?.kinds ?? [], refine: (u.conform as { added?: number } | undefined)?.added ?? 0 })
        }
        const at = (() => { for (const [k, g] of liveGroups) { const b = cellBounds(g.cell, proj); if (px >= b.minX && px < b.maxX && pz >= b.minZ && pz < b.maxZ) return k } return '' })()
        const mine = liveGroups.get(at)?.group.userData.treeSites as PopSite[] | undefined
        return { at, riderCellTrees: mine?.length ?? 0, rows }
      },
      // J13b: each R0 cell's ledger plan (total, mix, near grant) and the ledger's last lines
      cellBudgets: () => ({
        cells: [...liveGroups.entries()].filter(([, g]) => g.ring === 0).map(([k, g]) => {
          const b = g.group.userData.budget as CellBudget | undefined
          return b ? `${k} total ${b.total} want ${b.want} dense ${b.dense} mix ${JSON.stringify(b.mix)} near ${JSON.stringify(b.near)}` : `${k} -`
        }),
        history: ledger.history.slice(-14),
      }),
      // J13b: the network's nearest road (the harness's ground-artefact count reads it per terrain vertex: no raycast)
      roadAt: (x: number, z: number, maxM: number) => groundQ.roadAt(x, z, maxM),
      // J13b: the rider's road every `step` m from `back` behind to `ahead` ahead, [s, x, z] (the frame metrics' stretch)
      riderTrack: (back = 20, ahead = 80, step = 2) => {
        const o: number[][] = []
        for (let m = Math.max(0, pose.s - back); m <= Math.min(ot.track.total, pose.s + ahead); m += step) { const p = trackAt(ot.track, m); o.push([m, p.x, p.z]) }
        return { s: pose.s, track: o }
      },
      // J13b: the carriageway under the rider (the drawn way's width, else the route road's) and the nearest primary, secondary or
      // tertiary within 25 m that runs the route's bearing: a narrow lane beside a big road is the cycle-lane snap (Paris km 2)
      riderRoad: () => {
        const m = ot.matcher
        const i = Math.max(0, Math.min(ot.track.n - 1, m.indexAt(pose.s)))
        const w = m.wayId[i]
        const cls = w ? store.network.classOf(w) : null
        const drawn = !!ot.drawn[i]
        const width = 2 * (drawn && cls ? STRIP_HALF_M[cls] : routeRoadHalf(ot.track.s, ot.drawn, ot.onRoad, i))
        const t = ot.track
        const ia = Math.max(0, i - 2)
        const ib = Math.min(t.n - 1, i + 2)
        const hx = t.x[ib] - t.x[ia]
        const hz = t.z[ib] - t.z[ia]
        const hl = Math.hypot(hx, hz) || 1
        let major: { wayId: number; cls: string; d: number } | null = null
        for (const c of store.network.candidates(t.x[i], t.z[i], 25)) {
          const cc = store.network.classOf(c.wayId)
          if (c.wayId === w || (cc !== 'primary' && cc !== 'secondary' && cc !== 'tertiary')) continue
          if (Math.abs((c.dx * hx + c.dz * hz) / hl) < Math.cos((15 * Math.PI) / 180)) continue
          if (!major || c.d < major.d) major = { wayId: c.wayId, cls: cc, d: +c.d.toFixed(1) }
        }
        return { s: pose.s, wayId: w, cls, drawn, onRoad: !!ot.onRoad[i], d: +m.d[i].toFixed(1), width: +width.toFixed(1), major, snapBad: width < 5 && !!major }
      },
      // J13b: the overlay samples from `back` behind the rider to `ahead` ahead: drawn/onRoad flags, the track height, the ground the
      // route road drapes on (groundQ.heightAt) and the drawn terrain under the sample (raycast)
      overlayAt: (back = 10, ahead = 30) => {
        const t = ot.track
        const out: Array<Record<string, number>> = []
        const terrainY = (x: number, z: number) => {
          const m = groundQ.cellAt(x, z)?.terrain
          return m ? groundRay.topY(m, x, z) : NaN
        }
        for (let i = 0; i < t.n; i++) {
          if (t.s[i] < pose.s - back || t.s[i] > pose.s + ahead) continue
          out.push({ s: +t.s[i].toFixed(1), drawn: ot.drawn[i], onRoad: ot.onRoad[i], y: +t.y[i].toFixed(2), dem: +groundQ.heightAt(t.x[i], t.z[i]).toFixed(2), terrain: +terrainY(t.x[i], t.z[i]).toFixed(2) })
        }
        return out
      },
      // J13b: what is under one point (the road probe's bad spot): the road hit, both mesh heights and the cell's conform probe
      probeAt: (x: number, z: number) => {
        const gc = groundQ.cellAt(x, z)
        const key = gc ? cellKey(cellOf(x, z, proj)) : null
        const hit = groundQ.roadAt(x, z)
        const ray = (o: THREE.Object3D | null | undefined) => (o ? groundRay.hits(o, x, z)[0]?.point.y ?? null : null)
        const info = key ? (liveGroups.get(key)?.group.userData.terrain as CellTerrainInfo | undefined) : undefined
        return { cell: key, ring: gc?.ring, hit, terrainY: ray(gc?.terrain), roadY: ray(gc?.roads), conform: info?.probe?.(x, z) ?? null }
      },
      /** Every visible mesh straight below (x, z), top first: its kind (nearest tagged ancestor), name and hit height */
      pickDown: (x: number, z: number, n = 4) => {
        groundRay.raycaster.camera = camera
        const kindOf = (o: THREE.Object3D | null): string => {
          const path: string[] = []
          for (let p = o; p; p = p.parent) path.push(String(p.userData.kind ?? '') || p.name || Object.keys(p.userData).join('+'))
          const m = (o as THREE.Mesh | null)?.material as THREE.MeshBasicMaterial | undefined
          return `${path.filter(Boolean).slice(0, 3).join('<')} #${m?.color?.getHexString?.() ?? ''}${m?.polygonOffset ? ` po${m.polygonOffsetFactor}/${m.polygonOffsetUnits}` : ''} r${o?.renderOrder ?? 0}`
        }
        return groundRay.hits(scene, x, z, true).filter((h) => { for (let p: THREE.Object3D | null = h.object; p; p = p.parent) if (!p.visible || p.userData.kind === 'far-terrain') return false; return true }).slice(0, n).map((h) => {
          const col = ((h.object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined)?.getAttribute?.('color')
          const vc = col && h.face ? [col.getX(h.face.a), col.getY(h.face.a), col.getZ(h.face.a)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('') : ''
          return [kindOf(h.object).slice(0, 24), +h.point.y.toFixed(2), vc, (h.object as THREE.Mesh).id]
        })
      },
    })
  }
  const probe: WorldV2DevProbe = {
    seek: seekM,
    seekKm: (km) => seekM(km * 1000),
    play: (kph) => {
      actor?.setCruise(kph > 0 ? kph / 3.6 : null)
      state.paused = kph <= 0
      hud.finished = false
    },
    stats: () => {
      const s = cells.stats()
      return { ...s, tickMs: { ...s.tickMs }, busyMs: { ...s.busyMs } }
    },
    dataStats: () => store.stats(),
    network: () => store.network.stats(),
    render: renderStats,
    lookahead: () => ({
      on: lookaheadOn,
      lookaheadM: Math.round(streamPolicy().lookaheadInfo().lookaheadM),
      aheadCells: streamPolicy().lookaheadInfo().aheadCells,
      holds: hold.trk.holds,
      holdMs: Math.round(hold.trk.holdMs),
      holding: hold.decision.reason,
      holdGiveUps: hold.giveUps,
      budgetMs: engineStream.budgetNow,
      budgetMaxMs: engineStream.budgetMax,
      streamMsMax: +engineStream.streamMsMax.toFixed(1),
      spentMs: engineStream.spentMs, bodyMs: engineStream.body.ms,
      roadsReasked: engineStream.roadsReasked,
      enteredCold: engineStream.enteredCold,
      entered: engineStream.entered.slice(),
    }),
    netDelay: (ms) => { netClock.delayMs = ms },
    aheadRings: (km = AHEAD_PROBE_KM) => {
      const fx = Math.sin(hud.heading)
      const fz = -Math.cos(hud.heading)
      return km.map((k) => cells.ringOf(cellOf(hud.x + fx * k * 1000, hud.z + fz * k * 1000, proj)))
    },
    groundPoint: (x, z) => {
      const y = groundQ.heightAt(x, z)
      // GP3: what is drawn at this frame (a morphing R0 cell is still on its way from the R1 surface; before its swap, on it)
      const u = liveGroups.get(cellKey(cellOf(x, z, proj)))?.group.userData
      const m = u?.morph as CellMorph | undefined
      const smp = u?.sampler as TerrainSampler | undefined
      const drawn = m && smp ? y + morphOffsetAt(m, smp, x, z) : y
      // The cell's own triangles under the point and the stored morph offset there (weight 1), for the geomorph probe
      const mesh = smp ? smp.heightAt(x, z) : null
      const dy = m && smp ? morphOffsetAt(m, smp, x, z, m.start) : null
      return { mesh, dy, ring: cells.ringOf(cellOf(x, z, proj)), y, dem: groundQ.demAt(x, z), ...((h) => ({ roadD: h?.d ?? null, roadY: h?.y ?? null }))(groundQ.roadAt(x, z, 40)), drawn }
    },
    morph: (pin) => {
      if (pin !== undefined) pinMorphClock(pin)
      const out: Array<{ key: string; start: number; maxDy: number; sampled: number; ms: number }> = []
      for (const [key, g] of liveGroups) {
        const m = g.group.userData.morph as CellMorph | undefined
        if (m) out.push({ key, start: m.start, maxDy: +m.maxDy.toFixed(2), sampled: m.sampled, ms: +m.ms.toFixed(1) })
      }
      return { now: morphNow(), cells: out }
    },
    riderCells: () => {
      const own = cellOf(hud.x, hud.z, proj)
      // E7a: the next cell as the stream's policy sees it (the route: along the track past pose.s; a free camera: its heading)
      const { cell: ahead, atM: aheadM } = streamPolicy().nextCell(hud.x, hud.z, controller?.pose ?? pose, { cell: null, atM: 0 })
      return { own: cellKey(own), ownRing: cells.ringOf(own), ahead: ahead ? cellKey(ahead) : null, aheadRing: ahead ? cells.ringOf(ahead) : null, aheadM, queued: cells.wanted().length }
    },
    far: () => far.stats(),
    farProbe: () => far.probe(camera.position),
    ground: () => groundInfo(),
    groundMean: () => groundMean(),
    overlay: overlayInfo,
    scapeAt: (s) => scape.at(s),
    scapeStats: () => scape.stats(),
    setLife: () => {},
    tvForce: (kind) => race?.force(kind) ?? false,
    at: () => pose.s,
    renderer,
    camera,
    rider: actorGroup,
    get track() { return ot.track },
    stretches: [],
    sideRoads: [],
    heightAt: (x, z) => { const h = groundQ.heightAt(x, z); return Number.isFinite(h) ? h : null },
    roadProbe,
    junctionProbe,
    bends,
    settled: () => cells.settled(),
    stream: () => ({
      stats: { builds: [], maxPieceMs: 0, overPieces: 0, maxTickMs: 0, maxRevealMs: 0, maxLiveMs: 0, maxFreeMs: 0, farBuilds: 0, farMaxPieceMs: 0, freed: 0, swaps: 0, swapRebuilt: 0, maxSwapMs: 0 },
      frames: { maxGapMs: 0, frames: 0, maxStreamMs: 0 },
      memory: { chunks: cells.stats().live, gpuBytes: cells.stats().gpuBytes, tiles: { bytes: 0, tiles: 0 }, geometries: 0, textures: 0 },
      tiles: {},
      live: [],
      doing: cells.liveKeys().length ? `cells ${cells.stats().live} live, ${cells.stats().building} pending` : 'no cells',
    }),
    boost: (on) => { state.boost = on },
    resetFrameStats: () => {},
  }

  exposeDev()
  const handle: WorldHandle = {
    setPower: (w) => { actor?.setPower(w) },
    setCadence: (rpm) => { actor?.setCadence(rpm) },
    setRider: (r) => { actor?.setRider(r) },
    setGhosts: (p) => race?.setGhosts(p),
    setRacers: (p) => {
      race?.setRacers(p)
      // A race is on while racers ride: no ambient cyclists then (as v1)
      cyclists?.setOn(!p)
    },
    setRaceProps: (p, w) => race?.setRaceProps(p, w),
    setClimbs: (m) => race?.setClimbs(m),
    setPodiumView: (on) => race?.setPodiumView(on),
    setSeason: (se) => {
      look.setSeason(se)
      sky.setSeason(se)
      cyclists?.setSeason(se)
    },
    setWind: (x, z, k) => sky.setWind(x, z, k),
    setWeather: (m) => sky.setWeather(m),
    setLight: (l) => sky.setLight(l),
    setTheme: (th) => {
      FX.facet.value = facetShareOf(th)
      setFxStyle(styleModeOf(th))
      PAPER_FACETS.pfFacet.value = facetShareOf(th)
      post.setTheme(th)
      canvas.dataset.theme = th
      if (th === themeNow) return
      themeNow = th
      airDirty = true
      pushAir()
    },
    setTimeScale: (k) => { state.k = k },
    setSurface: (st: readonly SurfaceStretch[] | null) => { surface = routeSurface(st, surfaceScale, reviewSurface()) },
    crrAt: (s) => crrAtS(s),
    setCamera: (m: CameraMode) => { actor?.setCamera(m) },
    setTv: (p) => race?.setTv(p),
    setTvBusy: (b) => race?.setTvBusy(b),
    tvInterrupt: () => race?.tvInterrupt() ?? false,
    tvNow: () => race?.tvNow() ?? false,
    look: (dx, dy) => { actor?.look(dx, dy) },
    lookZoom: (f) => { actor?.zoom(f) },
    setPaused: (p) => { state.paused = p },
    restart: () => {
      seekM(0)
      actor?.restart()
    },
    swapAhead: (pts, junctionIdx, sources) => {
      const run = () => applySwap(pts, junctionIdx, sources)
      const p = swapQueue.then(run, run)
      swapQueue = p.catch(() => null)
      return p
    },
    setQuality: (q) => {
      if (!gl) return
      governor.auto = q === 'auto'
      resize()
      quality = q === 'auto' ? topQuality : q
      post.quality = quality
      lookSweep(true)
    },
    // The light part of a tier (the cells keep the geometry they were built with until they are built again)
    setDetail: (d) => {
      if (d.tier === det.tier) return
      det = d
      ledger.setCaps(policy.caps(d.tier))
      renderer.shadowMap.type = d.tier === 'epic' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap
      shadowBox(sun, d, enhanced)
      sky.setFogDistances(d.fogNearM, d.fogFarM)
      post.setEpic(d.tier === 'epic')
      post.setReflections(d.tier === 'high' || d.tier === 'ultra' || d.tier === 'epic')
      if (gl) {
        topQuality = d.post
        governor.setTop(d.post)
        if (governor.auto) {
          quality = topQuality
          post.quality = quality
        }
      }
      resize()
      lookSweep(true)
    },
    captureFrame: () => captures.request(),
    setHidden,
    dispose: () => {
      if (disposed) return
      disposed = true
      FX.facet.value = 1
      setFxStyle(0)
      PAPER_FACETS.pfFacet.value = 1
      walls?.dispose()
      meadow.dispose()
      engine.dispose()
      controller?.dispose()
      unhide()
      captures.clear()
      if (debug.hooks) opts.devHooks?.world?.(null)
      cancelAnimationFrame(raf)
      observer?.disconnect()
      opening?.dispose()
      actor?.dispose()
      overlay.dispose()
      scene.remove(traffic.mesh)
      traffic.dispose()
      lampLayer?.dispose()
      scene.remove(crowdGroup)
      cyclists?.dispose()
      for (const o of trainOwned) o.dispose()
      sky.dispose()
      post.dispose()
      race?.dispose()
      race = null
      marks?.dispose()
      far.dispose()
      cells.dispose()
      bake?.stop()
      store.dispose()
      remote.dispose()
      matcher.dispose()
      worker.dispose()
      builder.dispose()
      scene.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
    dev: () => probe,
  }
  const loading = (): WorldLoading => {
    const c = cells.stats()
    const f = far.statsNow()
    const around = neighbours(cellOf(actorGroup.position.x, actorGroup.position.z, proj), 1)
    const core = { total: around.length, ready: 0, missing: 0, lakeMeshes: 0 }
    for (const cell of around) {
      const key = cellKey(cell)
      const g = liveGroups.get(key)
      if (!g || g.ring !== 0) continue
      const data = live.get(key)
      const [x, z] = cellCentre(cell, proj)
      if (!data?.mvtOk || !Number.isFinite(data.dem.tryDemAt(x, z))) {
        core.missing++
        continue
      }
      const u = g.group.userData
      const water = u.cellWater as CellWater | undefined
      if (u.waterMesh?.visible && water?.bodies.some(body => !body.sea)) core.lakeMeshes++
      core.ready++
    }
    return { core, cellsLive: c.live, cellsBuilding: c.building, tilesPending: store.pendingTiles() + (liveFallback && liveFallback !== store ? liveFallback.pendingTiles() : 0), farBuilding: f.building, horizon: f.horizon, shaders: shaderWarm?.pending ?? 0 }
  }
  const holdLoad = (ms: number) => {
    engineStream.holdLoadMs = ms
  }
  const nearLake = () => builder.water.registry.nearLake(actorGroup.position.x, actorGroup.position.z)
  return { handle, loading, holdLoad, nearLake }
}

import type * as THREE from 'three'
import type { Track } from '../shared/route-track'
import type { Vec3 } from '../shared/camera-look'
import type { Summit } from '../shared/life'
import type { Stretch } from '../shared/structures'
import type { RoutePoint } from './route-point'
import type { LocalProjection } from '../shared/projection'
import type { CellSignData } from '../v2/route-signs'
import type { LandcoverGrid, WorldCoverClass } from '../shared/landcover'
import type { TintGrid } from '../shared/world-tint'
import type { CropGrid } from '../shared/crops'
import type { LeafType } from '../shared/trees'
import type { BuiltGrid } from '../shared/city-far'
import type { DistanceField, RouteIndex } from '../shared/route-index'
import type { LegMerge } from '../shared/route-legs'
import type { ChunkOwners, ChunkRange, StreamPlan } from '../shared/chunk-plan'
import type { Roundabout } from '../shared/roundabouts'
import type { LoadProgress, MapLines } from '../shared-scene/world-data'
import type { SideRoad } from '../shared/side-roads'
import type { PostQuality } from '../shared-scene/post'
import type { Season, LightSpec } from '../shared-scene/gouache'
import type { WeatherMood } from '../shared/world-weather'
import type { WorldExtrasSource } from '../shared-scene/extras-source'
import type { DataEndpoints } from './endpoints'
import type { WorldTheme } from '../shared/world-theme'
import type { DetailLevel } from '../shared/detail'
import type { SurfaceStretch } from '../shared/surface'
import type { EngineDebug } from './debug'

export type CameraMode = 'chase' | 'drone'

/** What the speed model needs about the rider (lib/indoor/power-source RiderPhysics fits) */
export interface SpeedRider {
  weightKg: number
  /** Drag area, m² */
  cda: number
  crr: number
  /** Speed cap, m/s (the planner's 54 km/h descent cap by default; a race lets a sprint go faster) */
  vmax?: number
}

export interface ClimbMark {
  /** Metres along the route: foot and summit */
  startS: number
  endS: number
  gain: number
  /** Average gradient, % */
  avgGrad: number
  /** The col's name when the climb tops at a named col, else null (a summit sign without a name) */
  name: string | null
  /** Summit altitude, metres (the col's own when known) */
  ele: number | null
}

export type Jersey = 'yellow' | 'green' | 'polka' | 'white'

/** Which ghost rides (the indoor ride's lib/indoor/ghosts.ts re-exports it; the engine's own type since E8d) */
export type GhostKind = 'previous' | 'estimated'

/** A ghost at a distance along the route, metres */
export interface GhostPosition {
  kind: GhostKind
  distanceM: number
}

/** An off-screen ghost's marker, in CSS pixels of the view */
export interface GhostMarker {
  kind: GhostKind
  /** Metres ahead of us (negative = behind) */
  deltaM: number
  /** On screen: the world draws the rider itself and no marker shows */
  onScreen: boolean
  /** Marker centre, clamped inside the view's edge band */
  x: number
  y: number
}

/**
 * A race rider (race mode, lib/race): an AI rider of the peloton on our road at its race
 * distance and lane, in its team's jersey. Drawn instanced (ghost-scene.ts buildRacers)
 */
export interface RacerPosition {
  id: number
  /** Route distance, metres (the world's, like ours) */
  distanceM: number
  /** Lateral offset from the centre line, metres (positive = right of travel) */
  lane: number
  /** Jersey colour, #rrggbb */
  colour: string
  /** Metres above the road (a time trial's start ramp), 0 when absent */
  lift?: number
  /** Pitch override, radians (down the start ramp), the road's grade when absent */
  pitch?: number
  /** Standing still (waiting in the start house): the cranks level, no pedalling */
  still?: boolean
  /** Out of the saddle (attacking, sprinting or dancing up steep ramps) */
  standing?: boolean
  /** Full sprint out-of-saddle rock amplitude */
  sprinting?: boolean
  /** Simulation speed (m/s), for smooth corner lean and crank cadence */
  speedMs?: number
}

export type TvPick = 'off' | 'sometimes' | 'often'

export type ShotKind = 'heli-track' | 'heli-orbit' | 'drone-reveal' | 'roadside' | 'moto'

export interface Pose {
  pos: Vec3
  look: Vec3
  /** Vertical field of view, degrees */
  fov: number
  /** Near plane, metres (the helicopter's long lens takes a farther one: finer depth far out) */
  near: number
}

export type MotoPhase = 'away' | 'rideUp' | 'stopped' | 'timing' | 'showing'

/** Who a group is, for the slate and the radio */
export type GroupLabel = 'break' | 'chase' | 'peloton' | 'gruppetto'

export interface SlateGroup {
  id: number
  label: GroupLabel
  size: number
  /** Seconds behind the front of the race */
  gapS: number
  /** Riders, when the group is small enough to name (5 or fewer) */
  riders: number[]
}

export interface MotoProp {
  /** The group it is with: the one it shows the slate to, else the leaders */
  groupId: number
  distanceM: number
  lane: number
  /** m/s: 0 when pulled over for the time check (wheels still, a foot down, no lean) */
  speedMs: number
  /** rideUp: overtaking up the race; stopped/timing: on the verge, chrono; showing: alongside a
   * group; away: pulling ahead of the race (null once it is out of sight) */
  phase: MotoPhase
  /** What the pillion's slate says, front group first (the last time check; empty before the first) */
  slate: SlateGroup[]
}

export interface LineProp {
  id: string
  kind: 'sprint' | 'kom'
  /** World metres */
  atM: number
  /** KOM only: 'HC', '1'..'4' */
  category?: string
}

export interface PodiumStep {
  position: 1 | 2 | 3
  id: number
  name: string
  /** Team jersey, #rrggbb */
  colour: string
  isUser: boolean
}

export interface TeamCarProp {
  id: string
  role: 'peloton' | 'break'
  distanceM: number
  lane: number
  colour: string
}

export interface RaceProps {
  /** null while there is no slate to show */
  moto: MotoProp | null
  /** The finish arch, world metres */
  finishM: number
  /** The flamme rouge banner, 1 km before the finish, world metres */
  flammeRougeM: number
  /** Intermediate sprint and KOM banners */
  lines: LineProp[]
  /** The top three once the race is over (null before) */
  podium: PodiumStep[] | null
  /** The jersey the user wears on the road (stage races), for our own rider's kit */
  userJersey: Jersey | null
  /** A time trial (format 'itt'): the start ramp, the time checks and the user's following car; null on a road race */
  tt?: TTProp | null
  /** Road-race team cars behind the peloton and (when clear) behind the breakaway */
  cars?: TeamCarProp[]
}

/**
 * Time trial props (itt.ts), for the props module: the start ramp at the course start, a gantry
 * at each time check, the team car following the user, and every rider on a TT bike in the TT
 * position (all riders in an ITT). The countdown on the ramp ("5, 4, 3, 2, 1, go") is set by the
 * race hook (components/race-mode/use-race.ts props()): 5..1 while counting, 0 for the go, null after
 */
export interface TTProp {
  /** The start ramp, world metres (the course start) */
  rampM: number
  /** Seconds left on the ramp countdown: 5..1, 0 at the go, null when not counting */
  countdown: number | null
  /** Time-check gantries, world metres, 1-based */
  checkpoints: Array<{ n: number; atM: number }>
  /** The user's following car: 12 m behind the user, on the right of the road; null before the start and after the finish */
  car: { distanceM: number; lane: number } | null
  /** Riders still in the start house (not on the road yet), in start order, the user left out: drawn at the ramp, or not at all */
  waiting: number[]
  /** Their kit colours (#rrggbb), in the same order as `waiting`, for the riders drawn at the ramp */
  waitingKits?: string[]
}

export interface TvHud {
  kind: ShotKind
  /** The break's gap over the rider's group, "+0:45" (a helicopter showing the break) */
  gap: string | null
}

/** Group names on the slate, in the rider's language */
export type SlateWords = Record<GroupLabel, string>

export type RacePropsProvider = () => RaceProps | null

export interface RaceRigDeps {
  scene: THREE.Scene
  canvas: HTMLCanvasElement
  proj: LocalProjection
  points: readonly RoutePoint[]
  sunDir: THREE.Vector3
  pixelRatio: number
  hiPoly: boolean
  lean: boolean
  low: boolean
  reducedMotion: boolean
  tv: TvPick | undefined
  /** The ground for a prop: the live cell's drawn ground, else the DEM; -Infinity when nothing holds it */
  groundY(x: number, z: number): number
  /** The terrain anywhere the world has heights (live cells, then the DEM out to the far rings); null off every tile */
  terrainY(x: number, z: number): number | null
  /** Height of the live cells' own ground only, null off the built ground */
  liveHeight(x: number, z: number): number | null
  /** A lake or the sea at (x, z) (the J8 registry) */
  waterAt(x: number, z: number): boolean
  /** The far landmark a shot looks toward (far-rings.ts landmark): the highest R3 peak, else the nearest city block */
  landmark(x: number, z: number): { x: number; z: number } | null
  /** P6/P7: what every live cell tells about the route's signs (places, peaks, building points), read when a track is cut again */
  liveSignData(): Iterable<CellSignData>
}

export interface RaceFrame {
  dt: number
  s: number
  v: number
  track: Track
  riding: boolean
  /** Free look, review camera or saddle view holds the camera */
  held: boolean
  paused: boolean
  finished: boolean
  aspect: number
  powerW: number
  riderPos: THREE.Vector3
  camPos: THREE.Vector3
  camLook: THREE.Vector3
  fov: number
}

/** A pose for the camera this frame, or null: the rider's own camera */
export interface CameraTake {
  pose: Pose
  kind: 'podium' | 'tv'
}

export interface RaceRig {
  /** Everything the rig draws (the ledger counts it) */
  readonly holder: THREE.Group
  setGhosts(p: GhostProvider | null): void
  setRacers(p: RacerProvider | null): void
  setRaceProps(p: RacePropsProvider | null, words?: SlateWords): void
  setClimbs(marks: ClimbMark[]): void
  /** P6/P7: a cell came live: its places, peaks and buildings (the town and col signs follow the data as it streams in) */
  addCell(c: CellSignData): void
  /** P6: the town whose entry sign the rider passed in the last 4 s (v1's chip), else null */
  town(): string | null
  setPodiumView(on: boolean): void
  setTv(p: TvPick): void
  setTvBusy(b: boolean): void
  tvInterrupt(): boolean
  tvNow(): boolean
  /** Dev: a shot of this kind now */
  force(kind: ShotKind): boolean
  /** The rider's lift on a time-trial start ramp and its slope at metres s (0 without one) */
  rampAt(s: number): { lift: number; slope: number }
  /** Per frame, after the rider is placed: ghosts, racers, props. Returns the props now (the jersey, the ramp) */
  update(f: RaceFrame): RaceProps | null
  /** Podium orbit or a TV shot, or null */
  camera(f: RaceFrame): CameraTake | null
  /** The HUD's ghost markers and TV caption (a few times a second) */
  hud(camera: THREE.Camera, w: number, h: number, s: number): { ghosts: GhostMarker[]; tv: TvHud | null }
  /** The track changed (a swap): rebuild what hangs on it */
  retrack(track: Track, points?: readonly RoutePoint[]): void
  /** Built triangles of everything the rig draws now */
  tris(): number
  info(): { ghosts: string; racers: number; props: string; signs: string; tv: string | null; podium: string }
  dispose(): void
}

/** The race rig as a game plugin (E8d): the ride adapter hands createRaceRig to the world through WorldV2Options.raceRig */
export type RaceRigFactory = (d: RaceRigDeps, track0: Track) => RaceRig

export interface LandcoverSource {
  /** Resolves true once the grid is in, false on failure */
  ready: Promise<boolean>
  /** The WorldCover class at world metres (x east, z south of the route origin); 0 = unknown */
  landcoverAt(x: number, z: number): WorldCoverClass
  /** The grid, null until it lands */
  grid(): LandcoverGrid | null
}

export interface TintSource {
  ready: Promise<boolean>
  /** The real ground colour at world metres as [r, g, b] 0..1, null = unknown */
  tintAt(x: number, z: number): [number, number, number] | null
  grid(): TintGrid | null
}

export interface CropsSource {
  ready: Promise<boolean>
  /** The crop at world metres, '' = unknown */
  cropAt(x: number, z: number): string
  /** A field's majority crop, its ring in world metres */
  majorityCrop(ring: ReadonlyArray<readonly [number, number]>): string
  grid(): CropGrid | null
}

export interface ForestSource {
  ready: Promise<boolean>
  /** The leaf type of the wood at world metres, undefined = unknown */
  leafAt(x: number, z: number): LeafType | undefined
}

export interface BuiltUpSource {
  ready: Promise<boolean>
  grid(): BuiltGrid | null
}

/** The route made ready for streaming (cheap: no tiles) */
export interface RouteWorld {
  proj: LocalProjection
  track: Track
  legs: LegMerge
  index: RouteIndex
  field: DistanceField
  owners: ChunkOwners
  ranges: ChunkRange[]
  plan: StreamPlan
  summits: Summit[]
  /** The route's own full turns round an island */
  loops: Roundabout[]
  /** How long this took, ms */
  prepMs: number
}

export interface BuildRecord {
  k: number
  /** Wall time from the first slice to live, ms */
  wallMs: number
  /** Main-thread work, ms */
  workMs: number
  /** Longest piece of work between two yields, ms, and where */
  maxPieceMs: number
  maxPieceAt: string
  /** Wall time parked on the worker (triangulation, paint bake), ms */
  waitMs: number
  /** The five longest pieces */
  top: Array<[number, string]>
  phases: Record<string, number>
  gpuBytes: number
}

export interface StreamStats {
  builds: BuildRecord[]
  /** Longest piece of work between two yields in any build, ms (the hitch a frame can take) */
  maxPieceMs: number
  /** Pieces over 20 ms */
  overPieces: number
  /** Longest stream tick (all the work one frame did for streaming), ms */
  maxTickMs: number
  /** Longest reveal step, ms (adding meshes; the GPU upload happens in the render) */
  maxRevealMs: number
  /** Longest "chunk live" step (the scene hook: lists, shadows, traffic, minimap) and chunk free, ms */
  maxLiveMs: number
  maxFreeMs: number
  /** Far layer rebuilds and the longest piece of one */
  farBuilds: number
  farMaxPieceMs: number
  freed: number
  /** Route swaps (free ride turns): how many, chunks built again, and the longest wait from a swap to the last stale chunk replaced, ms */
  swaps: number
  swapRebuilt: number
  maxSwapMs: number
}

/** What the world hands the dev hook (WorldHandle.dev) */
export interface WorldDevProbe {
  /** Put the rider this far along (metres); the camera snaps on the next frame */
  seek(m: number): void
  /** The living extras (life, traffic) on or off */
  setLife(on: boolean): void
  /** A TV shot now (tv-camera.ts force): false with TV cameras off, in a tunnel, racing hard, or where it cannot be placed */
  tvForce(kind: ShotKind): boolean
  /** Where the rider is, metres */
  at(): number
  renderer: THREE.WebGLRenderer
  camera: THREE.Camera
  rider: THREE.Object3D
  track: Track
  stretches: readonly Stretch[]
  sideRoads: readonly SideRoad[]
  heightAt(x: number, z: number): number | null
  /** The world streamed in everything the window around the rider wants, and the corridor answers (tint, crops) landed and repainted (after a seek: wait for this) */
  settled(): boolean
  /** Streaming figures: builds, slices, frame gaps, memory, tiles */
  stream(): { stats: StreamStats; frames: { maxGapMs: number; frames: number; maxStreamMs: number }; memory: { chunks: number; gpuBytes: number; tiles: { bytes: number; tiles: number }; geometries: number; textures: number }; tiles: Record<string, number>; live: number[]; doing: string }
  /** Stream at the loading budget (the review tool, while it waits for the world) */
  boost(on: boolean): void
  /** Start the frame-gap figures over (the tool measures a ride from here) */
  resetFrameStats(): void
}

export interface HudState {
  distanceM: number
  totalM: number
  altitudeM: number
  /** Percent */
  grade: number
  speedKmh: number
  toGoM: number
  finished: boolean
  /** Free look on (the rider dragged the camera; back to the normal view after a quiet 3 s) */
  looking: boolean
  /** The look's elevation offset, radians (review and e2e: which way a drag turned the camera) */
  lookPitch: number
  /** Rolling resistance of the road surface under the rider (asphalt 0.004): the trainer's Crr follows it */
  crr: number
  /** Look id of that surface (lib/world3d/surface.ts) */
  surfaceId: number
  /** The town just entered, shown for a few seconds after its entry sign */
  town: string | null
  /** What is around the road here (lib/world3d/soundscape.ts SCAPE bits) and whether it runs through a tunnel: the ambient sound reads them */
  scape: number
  tunnel: boolean
  /** Rider position (local metres) and heading (radians, 0 = north, clockwise) for the minimap */
  x: number
  z: number
  heading: number
  /** The ghost riders: on screen, or their edge marker (empty without ghosts) */
  ghosts: GhostMarker[]
  /** A TV shot on (tv-camera.ts): its kind and the break's gap caption; null on the rider camera */
  tv: TvHud | null
}

/** The ghosts' route distances now, given ours (metres); null or [] = no ghost riders */
export type GhostProvider = (usS: number) => readonly GhostPosition[] | null

/** Race mode: the racers given our distance and the seconds simulated since the last frame (0 when held) */
export type RacerProvider = (usS: number, simDt: number) => readonly RacerPosition[] | null

export interface RenderStats {
  fps: number
  p95Ms?: number
  buffer?: string
  calls: number
  triangles: number
  trees: number
  houses: number
  /** Count of houses per regional style, e.g. "provence 210" */
  styles: string
  extras: string
  /** Post-processing tier in use, and whether it is chosen automatically */
  quality: PostQuality
  auto: boolean
  frameMs: number
}

export interface WorldHandle {
  setPower(w: number): void
  setCadence?(rpm: number | undefined): void
  /** The rider's weight, CdA and Crr for the speed model (the profile on every power reading) */
  setRider(r: SpeedRider): void
  /** Where the ghost riders are (IndoorSession.ghostPositions), read every frame; null = none */
  setGhosts(p: GhostProvider | null): void
  /** Race mode: the AI riders (lib/race), read every frame; null = none */
  setRacers(p: RacerProvider | null): void
  /** Race mode: the props (moto and slate, finish, banners, podium; lib/race/props.ts), read every frame; null = none */
  setRaceProps(p: RacePropsProvider | null, words?: SlateWords): void
  /** The route's climbs (the planner's climb table, col names from /cols): col signs, km bornes, painted cheers */
  setClimbs(marks: ClimbMark[]): void
  /** Race over: the camera goes round the podium (true) or back to the ride */
  setPodiumView(on: boolean): void
  /** Repaint the world for another season (colours only: nothing is rebuilt; the light re-grades smoothly) */
  setSeason(s: Season): void
  /** The wind: toward (x east, z south), and its strength (1 = the default breeze, 0 = calm) */
  setWind(toX: number, toZ: number, strength: number): void
  /** The weather over the route (lib/world3d/world-weather.ts weatherMood), null = fair as painted */
  setWeather(mood: WeatherMood | null): void
  /** Another time of day, or the real sun (Auto): the light re-grades smoothly, nothing is rebuilt */
  setLight(l: LightSpec): void
  /** Visual art-direction theme (Painted Facets, Realistic, Aquarelle, Riviera Poster, Ukiyo-e or Impressionist Oil), live */
  setTheme(theme: WorldTheme): void
  setTimeScale(k: number): void
  /** The route's surface stretches arrived or changed: rolling resistance now, the look on chunks built from now on */
  setSurface(stretches: readonly SurfaceStretch[] | null): void
  /** Rolling resistance at metres along the world's track (the surface there; asphalt's when unknown) */
  crrAt(s: number): number
  setCamera(mode: CameraMode): void
  /** TV cameras while riding (tv-camera.ts): Off, Sometimes or Often */
  setTv(pick: TvPick): void
  /** The race wants the rider's full attention (attack, sprint, finale, ramp countdown): no TV shot */
  setTvBusy(busy: boolean): void
  /** A tap or click: back to the rider camera at once (true when a TV shot was on) */
  tvInterrupt(): boolean
  /** "TV camera now" (a rider's button, e.g. a Zwift Click key): a shot that suits the road ahead; false when refused */
  tvNow(): boolean
  /** Free look: orbit by a drag (CSS px) and zoom by a factor (camera-look.ts) */
  look(dxPx: number, dyPx: number): void
  lookZoom(factor: number): void
  setPaused(p: boolean): void
  restart(): void
  /**
   * Free ride turns: the road changes from point `junctionIdx` of `points` on (the same route up to
   * there). Every track sample before the junction (less SPLICE_BACK_M) stays as ridden; chunks the
   * new road changes are built again while the old ones still draw. Resolves the swapped route (the
   * same RouteWorld object, changed in place) or null when the rider got there first or it failed.
   * `sources`: the new road's corridor data, read before the first answer's
   */
  setWorldPath?(points: readonly RoutePoint[]): RouteWorld | null
  swapAhead(points: readonly RoutePoint[], junctionIdx: number, sources?: SwapSources): Promise<SwapResult | null>
  /** Post-processing: a fixed tier, or 'auto' (stepped from the measured frame time) */
  setQuality(q: PostQuality | 'auto'): void
  /** Another detail level, live (the canvas MSAA stays as created) */
  setDetail(d: DetailLevel): void
  dispose(): void
  /** A low-res JPEG of the next drawn frame (ride telemetry's Mark button); null when it cannot be read */
  captureFrame(): Promise<Blob | null>
  /** World v2 only: the founder's hide switches (packages/terrae/src/v2/hide-switches.ts), live; the list of chip names */
  setHidden?(list: readonly string[]): void
  /** Review tool only (window.__world3dDev, world3d-dev.ts): seek, life switch, render and geometry probes */
  dev(): WorldDevProbe
}

/** What the first chunks' tiles said (the view's notes) */
export interface WorldHealth {
  /** Share of DEM tiles that loaded (0..1) */
  demShare: number
  /** The vector tiles loaded */
  osmOk: boolean
}

/** The new road's corridor data (asked for its points only), topped up onto the world's */
export interface SwapSources {
  landcover?: LandcoverSource | null
  extras?: WorldExtrasSource | null
  tint?: TintSource | null
  crops?: CropsSource | null
  forest?: ForestSource | null
}

export interface SwapResult {
  route: RouteWorld
  /** Track metres: samples before this are the ridden road's */
  keepS: number
  /** Chunks built again */
  stale: number[]
  /** Splice time (worker or main thread) and the main thread's share of applying it, ms */
  spliceMs: number
  applyMs: number
  /** The splice ran on the main thread (no worker) */
  onMain: boolean
}

export interface WorldOptions {
  gpuRenderer?: string
  /** Where the world reads its data (lib/world-engine/endpoints.ts): the ride app passes rideEndpoints() */
  endpoints: DataEndpoints
  /** E8e: the switches (lib/world-engine/debug.ts; the ride app's ?w3d…: ride-debug.ts readW3dQuery); absent = the shipped values */
  debug?: Partial<EngineDebug> | null
  /** ESA WorldCover along the corridor (landcover-source.ts): fills ground OSM left untagged */
  landcover?: LandcoverSource | null
  /** OSM extras along the corridor (extras-source.ts): walls, hedges, power lines, turbines, memorials... */
  extras?: WorldExtrasSource | null
  /** Sentinel-2 ground colour along the corridor (tint-source.ts): the real patchwork, subtly */
  tint?: TintSource | null
  /** EUCROPMAP crops along the corridor (crops-source.ts): each field's real crop by month */
  crops?: CropsSource | null
  /** Copernicus LC100 forest type along the corridor (forest-source.ts): woods by leaf type */
  forest?: ForestSource | null
  /** WSF 3D built-up land out to 15 km (built-up-source.ts): the distant cities */
  builtUp?: BuiltUpSource | null
  /** Called about 8 times a second */
  onHud(h: HudState): void
  onStats?(s: RenderStats): void
  /** Loading the ground around the rider (before the first ride and after a jump) */
  onLoad?(p: LoadProgress): void
  /** The ground around the rider is built: riding can start (called once) */
  onReady?(h: WorldHealth): void
  /** The opening's swoop is over: the ride camera is on (intro-scene.ts; at once without an opening) */
  onIntroDone?(): void
  /** The rider's ground is missing (after a seek or a restart, or the rider outran the stream): the view says so */
  onWaiting?(waiting: boolean, why?: string): void
  /** The minimap's lines (live chunks), when they change */
  onMap?(lines: MapLines[]): void
  season?: Season
  /** Start paused (reduced motion) */
  paused?: boolean
  /** Start this far along the route, metres (review links: ?w3dkm=, Resume ride) */
  startM?: number
  /** Time of day: a painted light or the real sun (the Light picker; review: ?w3dlight=) */
  light?: LightSpec
  /** Visual art-direction theme (default 'facets'; review: ?w3dtheme=) */
  theme?: WorldTheme
  /** Post-processing tier, 'auto' by default (review: ?w3dq=) */
  quality?: PostQuality | 'auto'
  /** Detail level (lib/world3d/detail.ts): pixel ratio, shadows, view distance, top post tier */
  detail?: DetailLevel
  /** The route's surface stretches (BRouter way tags or the tile lookup), metres along the planner's profile */
  surface?: readonly SurfaceStretch[] | null
  /** TV cameras while riding (Sometimes by default) */
  tv?: TvPick
}

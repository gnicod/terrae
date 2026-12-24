// E8e: the engine's switches as options. The engine never reads the page's URL, its storage or the build env to find out
// how to run: the ride adapter turns `?w3d…` into an EngineDebug (components/world-v2/ride-debug.ts readW3dQuery) and passes
// it as `opts.debug`; a game passes its own, or nothing (NO_DEBUG: every switch at its shipped value). The dev globals
// (the ride app's window.__worldV2Dev, __worldV2Fly) go out through `opts.devHooks`, the hide list through `opts.hide`.
//
// The world reads the switches where it builds (createWorldV2 / createWorld set them with setEngineDebug when they start). The
// deep builders (cell builder, materials, far rings) read engineDebug(), one value per page: two worlds alive at once with two
// different EngineDebug objects would share the last one set (the ride app never does it: E8h's engine handle owns it).
import type { HideChip } from '../v2/hide-switches'
import type { BiomeParam } from '../shared/biome-palette'
import type { Region, RenderBiome } from '../shared/biome'
import type { SurfaceOverride } from '../shared/surface'

/**
 * Every switch the engine honours. Three gates, resolved by whoever builds the object (the ride adapter: readW3dQuery):
 * - `hooks`: the dev hooks (a dev build, ?w3ddev, or the `rideplanner:w3ddev` storage flag): the dev API, the slow-network
 *   wrappers, the review probes, and every field under "dev hooks" (they keep their default when hooks is false);
 * - "dev look": the A/B look switches (a dev build or ?w3ddev, not the storage flag);
 * - "review": honoured in any session (the render tool's stand-ins).
 */
export interface EngineDebug {
  /** The dev hooks are on (see above) */
  readonly hooks: boolean

  // ---- dev hooks: the ride, the stream, the network ----
  /** ?w3dkm: start the rider here, km (0 = the route's start; NaN when the param is not a number, as Number() gives) */
  readonly km: number
  /** ?w3dview: the camera mode name (saddle, …), or null */
  readonly view: string | null
  /** ?w3dlookahead=off → false: no route lookahead, no budget ramp, no hold (SL1 before numbers) */
  readonly lookahead: boolean
  /** ?w3dcpu=<k>: the stream's CPU scale, ≥ 1 */
  readonly cpuScale: number
  /** ?w3dnetdelay=<ms>: every roads fetch (all fetches with netAll) that much late; 0 = none */
  readonly netDelayMs: number
  /** ?w3dnetall=1: the network delay on the DEM, hires and vector tiles too */
  readonly netAll: boolean
  /** ?w3dbody=<ms>: the stream budget's fixed frame body (the harness's determinism), raw */
  readonly bodyMs: string | null
  /** ?w3dstream=fixed: the old fixed stream budget path */
  readonly streamFixed: boolean
  /** ?w3dfall=1: fall back to the live build when a blob is missing */
  readonly blobsFallback: boolean
  /** ?w3dsmooth=off: the road network not smoothed */
  readonly smoothOff: boolean
  /** ?w3dregion=<region>: the centre tint's region */
  readonly region: Region | null
  /** ?w3dbudget=off, ?w3dextras=off, ?w3dconform=off, ?w3drefine=off, ?w3dwater=off, ?w3dbuildings=off, ?w3dtrees=off */
  readonly budgetOff: boolean
  readonly extrasOff: boolean
  readonly conformOff: boolean
  readonly refineOff: boolean
  readonly waterOff: boolean
  readonly buildingsOff: boolean
  readonly treesOff: boolean
  /** ?w3dintro=0: no opening */
  readonly introOff: boolean
  /** ?w3dnan=<mode>: the NaN guard's test mode, raw */
  readonly nan: string | null
  /** The auto probe (on with the hooks unless ?w3dautoprobe=off) */
  readonly autoProbe: boolean

  // ---- dev look: the A/B switches (true = that job's look off) ----
  readonly dietOff: boolean
  readonly dietCapsOff: boolean
  readonly popOff: boolean
  readonly banksOff: boolean
  readonly linesOff: boolean
  readonly smudgesOff: boolean
  readonly facadeOff: boolean
  readonly water2Off: boolean
  readonly grovesOff: boolean
  readonly vergeOff: boolean
  readonly farWinOff: boolean
  readonly airOff: boolean
  readonly gradeOff: boolean
  readonly nightOff: boolean
  readonly weather2Off: boolean
  readonly backdropOff: boolean
  readonly facetsOff: boolean
  /** ?w3dfields=off: S7b's field patchwork off (today's farmland paint) */
  readonly fieldsOff: boolean
  /** ?w3dmount=off: S8's readable mountains off (far contour strokes, snow hollows, wider scree, far strata) */
  readonly mountOff: boolean
  /** ?w3droad2=off: S10's painted road character & low-sun wheel-track sheen off */
  readonly road2Off: boolean
  /** ?w3dlife2=off: S12's roadside life director & promenade walkers off */
  readonly life2Off: boolean
  /** ?w3dsky2=off: S14's painted sky drama & biome high-cloud species off */
  readonly sky2Off: boolean
  /** ?w3dwind=off: S16's rolling gouache wind waves across meadows & fields off */
  readonly windWavesOff: boolean
  /** No far landmarks (S9): the default until the day renders pass, ?w3dmarks=on draws them */
  readonly marksOff: boolean
  /** ?w3dshade=off: the L2 look work off (crown light, pools, ground detail) */
  readonly shadeOff: boolean
  /** ?w3dcast=off */
  readonly castOff: boolean
  /** ?w3dlongview=on: LV1's long view on (layered far haze, crest ring); off by default (today's far haze and ring) */
  readonly longViewOn: boolean
  /**
   * GP1 ?w3dterrain=dense: the dense terrain (the R0/R1 lattice and the R2 far grid by tier, cell-terrain.ts latticeFor,
   * far-terrain.ts farGridStep); off by default in the ride (today's 40 m / 80 m / 220 m), on by default in the plane game
   */
  readonly denseTerrain: boolean
  /** GP1 ?w3dsoft=on: the terrain's light leans to the smooth vertex normal with distance (terrain-look.ts softShade); off by default everywhere */
  readonly softShade: boolean
  /** Smooth relief and the host’s virtual landscape brushwork. */
  readonly paintedRelief?: boolean
  /**
   * GP2 ?w3dcarve=on: an R1 cell profiles every road and lays the same rows across it as R0 (cell-builder.ts), so the road
   * benches and cuts stand from R1's reach and the near detail swapping in does not carve the hill; off by default in the ride
   * (R1 carves only the roads near its border), on by default in the games
   */
  readonly farCarve: boolean
  /**
   * LV3 ?w3dcities=on: cities read from far (urban ground from the WSF built-up share on the far grid, ring and peaks out to
   * ~55 km, a post-fog lift that keeps them pale through the haze, city lights at night, pale far blocks); off by default in the
   * ride (today's far look), on by default in the plane game
   */
  readonly urbanFar: boolean
  /**
   * LV6 ?w3dair=on: a clear day's aerial perspective on the long view (needs longViewOn): the far haze is laid by the optical depth of
   * the ray (haze thins with height, scale 1.2 km, so a plane looking down through thin air sees further), beyond 3.9 km the layers sit
   * ~1.9x further out (visibility ~100 km), and the in-scatter leans blue away from the sun, warm and brighter toward it. Off by default
   * in the ride (today's haze), on by default in the games
   */
  readonly clearAir: boolean
  /**
   * LV7 ?w3dgrain=on (needs urbanFar): far towns read as cities by day: a block per 300 m cell out to the whole reach (no 900 m slabs past
   * 26 km), each block in its own render colour (white, cream, ochre, salmon) with a hard sunlit / shaded face contrast that the haze
   * keeps, terracotta or pale flat roofs, and the town mat drawn from a fine share map (crisp town edge against the hills, shadowed
   * streets in the dense cores). Off by default in the ride, on by default in the games
   */
  readonly cityGrain: boolean
  /**
   * GP3 ?w3dmorph=on: an R0 cell that replaces an R1 cell starts on the R1 surface (its vertices, light and colours) and eases to
   * its own over GEOMORPH_S (v2-scene/geomorph.ts), so the near detail does not pop in; off by default in the ride, on in the games
   */
  readonly geomorph: boolean
  /** ?w3dground=off|noise */
  readonly ground: 'off' | 'noise' | null

  // ---- review: any session ----
  /** ?w3dblobs=<url|off>: the baked blobs' base, or off; null = the default */
  readonly blobs: string | null
  /** ?w3dweather=<mood>: a pinned sky, raw */
  readonly weather: string | null
  /** ?w3dwind=<deg>,<strength>: the wind, when both are numbers */
  readonly wind: readonly [number, number] | null
  /** ?w3dcrops=0, ?w3dpheno=0 → false */
  readonly crops: boolean
  readonly pheno: boolean
  /** ?w3dsat=<k>, raw */
  readonly sat: string | null
  /** ?w3dbiome=<id>[:winter] */
  readonly biome: BiomeParam | null
  /** ?w3dregion=<region>[:<biome>]: the fauna and ground look's place stand-in */
  readonly place: { region: Region; biome: RenderBiome } | null
  /** ?w3dsurface=<surface|test> */
  readonly surface: SurfaceOverride
  /** Prefetch along the controller's predicted path. */
  readonly streamPredict: boolean
  /** Repair individual mismatched baked profiles in the controller's local frame. */
  readonly misfitLocal: boolean
  /** Allow the controller to narrow high-detail coverage to nearby cells. */
  readonly r0Near: boolean

  // ---- perf: any session (true = the optimisation off, the old path) ----
  /** ?w3dwarm=off or ?w3dperf=off: no shader warm-up (P1) */
  readonly warmOff: boolean
  /** ?w3dstatic=off or ?w3dperf=off: cells and the scene root keep matrixAutoUpdate (P2) */
  readonly staticOff: boolean
  /** ?w3dgpu=off or ?w3dperf=off: geometry buffers keep their 32-bit indices and per-card up normals (P3) */
  readonly gpuOff: boolean
}

/** Every switch at its shipped value: what a world with no `debug` option runs */
export const NO_DEBUG: EngineDebug = Object.freeze({
  hooks: false,
  km: 0,
  view: null,
  lookahead: true,
  cpuScale: 1,
  netDelayMs: 0,
  netAll: false,
  bodyMs: null,
  streamFixed: false,
  blobsFallback: false,
  smoothOff: false,
  region: null,
  budgetOff: false,
  extrasOff: false,
  conformOff: false,
  refineOff: false,
  waterOff: false,
  buildingsOff: false,
  treesOff: false,
  introOff: false,
  nan: null,
  autoProbe: false,
  dietOff: false,
  dietCapsOff: false,
  popOff: false,
  banksOff: false,
  linesOff: false,
  smudgesOff: false,
  facadeOff: false,
  water2Off: false,
  grovesOff: false,
  vergeOff: false,
  farWinOff: false,
  airOff: false,
  gradeOff: false,
  nightOff: false,
  weather2Off: false,
  backdropOff: false,
  facetsOff: false,
  fieldsOff: false,
  mountOff: false,
  road2Off: false,
  life2Off: false,
  sky2Off: false,
  windWavesOff: false,
  marksOff: true,
  shadeOff: false,
  castOff: false,
  longViewOn: false,
  denseTerrain: false,
  softShade: false,
  paintedRelief: true,
  farCarve: false,
  urbanFar: false,
  clearAir: false,
  cityGrain: false,
  geomorph: false,
  ground: null,
  blobs: null,
  weather: null,
  wind: null,
  crops: true,
  pheno: true,
  sat: null,
  biome: null,
  place: null,
  surface: null,
  streamPredict: true,
  misfitLocal: true,
  r0Near: true,
  warmOff: false,
  staticOff: false,
  gpuOff: false,
})

let current: EngineDebug = NO_DEBUG

/** The switches the last world started with (NO_DEBUG before any) */
export function engineDebug(): EngineDebug {
  return current
}

/** A world sets its switches when it starts (createWorldV2, createWorld); absent = NO_DEBUG. Returns what it set */
export function setEngineDebug(d: Partial<EngineDebug> | null | undefined): EngineDebug {
  current = d ? { ...NO_DEBUG, ...d } : NO_DEBUG
  return current
}

/** What the engine hands its host for the dev tools: the ride app puts them on window (ride-debug.ts rideDevHooks) */
export interface EngineDevHooks<WorldApi = unknown> {
  /** The world's dev API (only with debug.hooks on); null when the world goes */
  world?(api: WorldApi | null): void
}

/** The hidden scene families (BB1): the list a world starts with, and its changes while it runs */
export interface HideSource {
  read(): readonly HideChip[]
  /** Calls back on every change; returns the unsubscribe */
  subscribe(onChange: () => void): () => void
}

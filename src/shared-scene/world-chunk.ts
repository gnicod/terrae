import { bareVentoux, canopyScale } from '../shared/trees'
import { roadHeight, type RoadHeight } from './road-contact'
import { rangeAir } from './range-air'
import { mountainLight } from './mountain-light'
import { volcanicGround } from './volcanic-ground'
import { onTenerife } from '../shared/atmosphere'
// One chunk of the streaming world (chunk-plan.ts): its terrain, our road on its stretch, the
// painted side roads and decks, water, houses and churches, fields, roundabouts, signs, the
// living world and the trees, all on its own ground. Built in small steps (a generator) so the
// frame loop can run it a few milliseconds at a time while the rider rides; the heavy pure
// parts (tile decoding, the triangulation) run in the worker.
//
// Seamless joins: everything is read from the whole route (the track, its index and distance
// field, the stretch and lake registries), the chunk's region is its own ground grown by a
// margin, and each thing is drawn by the one chunk owning its ground (or its stretch of road).

import * as THREE from 'three'
import { TriangleGrid, buildTerrainMeshSteps, gridSteps, GRID_NEAR_M, BENCH_CUT_DEG, BENCH_CUT_IN_M, BENCH_FILL_DEG, BENCH_FILL_IN_M, BENCH_FULL_M, ROAD_SINK_M } from '../shared/corridor'
import type { DistanceField, RouteIndex } from '../shared/route-index'
import { straightenStretches, tangentAt, trackAt, type Track } from '../shared/route-track'
import { BUILDING_CODE, GROUND_CODE } from '../shared/mvt-classes'
import type { CityEnv } from './city-far-scene'
import { addGarden } from '../shared/village-garden'
import { TriBuilder, addHouse, clearOfHouses, footprintRects, frontageRank, houseClearanceHeight, houseKind, type HouseOut, minAreaRect, nudgeOffRoad, rectProbes, resolveStyle, ROUTE_HALF_M, ROUTE_SHOULDER_M, type Rect, type ResolvedStyle } from '../shared/buildings'
import { CameraOccluders, crownClearR } from '../shared/occluders'
import { CONE_CROWNS, hasBocage, pickSpecies, riparianOnly, treeRows, scrubMix, SPECIES, treeRegionOf, type LeafType, type Species, type TreeRegion } from '../shared/trees'
import { rockAt } from '../shared/rock'
import { WC_SHRUB_CODE, WC_BARE_CODE } from '../shared/landcover'
import { biomeAt } from '../shared/biome'
import { waterColour, type WaterContext } from '../shared/water-colour'
import { WATER_COLOUR_IDS } from '../shared/water-palette'
import { HOUSE_STYLES, houseZone, type HouseZone } from '../shared/zones'
import { addChurch, type Dial, churchFits, churchSightlines, churchStyleFor, isChurchName, placeChurch, pushChurchClear, towerHeight } from '../shared/churches'
import { addSetPiece, farmsteadPieces, pieceSize } from '../shared/set-pieces'
import { buildGrass, buildRocks, GRASS_UNIFORMS, strataGround } from './epic-scene'
import { safeNormals } from './horizon-material'
import { extrasCover, type WorldExtrasSource } from './extras-source'
import type { HiresTerrain } from './hires-terrain-source'
import { bladeGeometry, bladeMaterial, buildExtrasSteps, EXTRAS_DRAWN } from './extras-scene'
import { buildSeaBoatsSteps, seaMotion } from './sea-boats'
import { barrierKit, buildRoadEdges, buildSnowWalls, edgePostPlan, postGeometry, postKit, SEASON_MONTH, snowWallHeight, type BarrierKit } from './road-edge-scene'
import { addLandmark, landmarkFor, type LandmarkKind } from '../shared/landmarks'
import type { DetailGeometry } from '../shared/detail'
import type { ChunkOwners, ChunkRange, OwnerRegion } from '../shared/chunk-plan'
import { pause, runSync, stepLabel, wait, type Steps } from '../shared/steps'
import { pickOf, treeLook, type SeasonLook, type TreeLook } from '../shared/season'
import type { Season } from './gouache'
import { FX, RESIDENTIAL, ROCK, SAND, SCREE, SNOW, WATER, seeded, smoothstep, vnoise } from './gouache'
import { buildFieldsSteps, buildRoundabouts, buildTownSigns, builtRunsAlongSteps, ringsNearSteps, roadOccupancy, type BuildCtx, type FieldStats } from './scene-extras'
import { buildLifeSteps, carRunOf, type HouseSite, type LifeStats } from './life-scene'
import { treeTransition } from './tree-transition'
import { chunkBiomeAt } from './fauna-place'
import { mappedWidths } from '../shared/road-section'
import { addRoadStrips, DASH, newBuf, roadRows, rowPositions, SHOULDER, stripMesh, VERGE, ZEBRA, type RoadLook, type StripBuf } from './road-mesh'
import { CENTRE_YELLOW, yellowCentreLine } from '../shared/road-markings'
import { buildSideRoadsSteps, runOutLines, type Junction, type SideRoad } from '../shared/side-roads'
import { roadGroundSteps } from '../shared/side-road-ground'
import { RoadPaint, PAGE_M, shoulderFns, type Mouth, type PaintAtlas } from '../shared/road-paint'
import { groundPadsSteps, type RingBase } from '../shared/junction-ground'
import { canonicalS, mergeAt, syncMergedPasses, type LegMerge } from '../shared/route-legs'
import { paintedGround, paintTextures, unpavedFactors, type PaintTextures } from './road-material'
import { groundCoverSteps, withGroundCover, type GroundCover } from './ground-cover'
import { withCloudShadow } from './cloud-shadow'
import { withStrataLite } from './rock-strata'
import { withAlpenglow } from './alpenglow'
import { addTerrainAO, discAOSteps, valleyAOSteps, withBakedAO, type TerrainAO } from './baked-ao'
import { routeStretches, stretchAt, type Stretch } from '../shared/structures'
import { reprofileTrack } from '../shared/fine-profile'
import { bakeSoundscape, type Soundscape } from '../shared/soundscape'
import { ICE_ALT_M, ICE_LAKE_M, inBody, inWater, riverFlow, ShoreIndex, stillWaterBodiesSteps, waterMeshSteps, type StillWater, type WaterRegistry } from '../shared/water'
import { smoothAlong } from '../engine/dem'
import { buildStructures, upgradeGalleries } from './structures-scene'
import { sweepClearance, sweepClearanceSteps, type SweepResult } from './clearance-sweep'
import { RoadClearance } from '../shared/road-clearance'
import { ASPHALT } from '../shared/roads'
import type { LocalProjection } from '../shared/projection'
import type { Summit } from '../shared/life'
import type { Roundabout } from '../shared/roundabouts'
import type { TownSign } from '../shared/towns'
import { tileKey } from '../shared/tiles'
import { hasDashes, SURFACE_ID } from '../shared/surface'
import { STRIPE_LEN, STRIPE_W, stripeOffsets, zebraSites, type CrossingNode, type ZebraSite } from '../shared/zebras'
import { levelCrossings, ourRoadRailRuns, railSpans, type LevelCrossing } from '../shared/rails'
import { buildRailsSteps, railOccupancy, type CrossingSignal } from './rail-scene'
import type { RouteSurface } from '../shared/surface'
import { chunkData, mapLinesOf, type MapLines, type WorldData } from './world-data'
import type { ChunkTiles, TileStore } from './tile-store'

/** A drawn piece of the world the culling and LOD passes walk (v1 chunks, v2 extras and life; E8g: was in world-scene.ts) */
export interface Chunk {
  obj: THREE.Object3D
  cx: number
  cz: number
  /** Hidden beyond this distance from the camera, metres */
  far: number
  /** Hidden whatever the distance (e.g. no flowers this season) */
  off?: boolean
  /** Level of detail by camera distance (to the chunk's centre) and position, called on visible chunks */
  lod?: (d: number, camX: number, camZ: number) => void
}

type Toon = (o: THREE.MeshLambertMaterialParameters, rim?: boolean) => THREE.MeshLambertMaterial

/** A chunk reads its own ground grown by this much (points, rows, pages, water): the triangulation and the paint near the join come out as in the neighbour */
export const REGION_MARGIN_M = 300
/** Whole-world caps were tuned for this much route: a chunk takes its share */
export const CAP_REF_M = 15000
/** The open sea is split into near and far by cells of this size, on a grid fixed to the route's start */
export const SEA_CELL_M = 400
/** Sea cells closer than this to the road come from the tile pieces (the rest from the far layer) */
export const SEA_NEAR_M = 1700

/** Our road's line layer is drawn this far (metres, times the detail level's draw distance) */
const LINES_FAR_M = 3000

/** A river's OSM area is its bed within this distance of a river or canal line (metres), lines this wide or more */
const RIVERBED_REACH_M = 90
const RIVERBED_MIN_W = 9

/** A chunk build waits this long for its crossings at most (they were asked with its tiles) */
const ZEBRA_WAIT_MS = 4000

/** A house front may stand this far into a side road's corridor (OSM footprints touch the street; the street's drawn width is a guess) */
const HOUSE_SIDE_SLACK_M = 0.8
/** Side-road classes without cars: their corridor is the path itself, no margin */
const PATH_CLASS = /path|foot|cycle|track|bridle|steps|pedestrian/
/** Ground code of a still-water bank above the surface (beside GROUND_CODE / BUILDING_CODE) */
export const SHORE_CODE = 250
/** Ground code of open land just above the sea (beach: sand or pebbles by the place's rock) */
export const BEACH_CODE = 249
/** Ground code of an urban seafront's paved promenade between our road and the sea */
export const PROMENADE_CODE = 248
/** Ground code of a cobbled farm sector's verge (Paris-Roubaix): trodden mud and black shale */
export const COBBLE_VERGE_CODE = 247
const MUD = new THREE.Color('#7a6650')
const SHALE = new THREE.Color('#57504a')
const PAVING = new THREE.Color('#ddd4c2')
/**
 * Ground code of a river's OSM area (colour only): the ribbon carries the water, the rest of the
 * area is its gravel bed. Painted water blue, it smeared over the big terrain triangles into a
 * blue haze on the valley floor
 */
export const RIVERBED_CODE = 251
/** ESA WorldCover shrubland and bare ground where OSM has nothing (world-scene fillGround) */
export { WC_SHRUB_CODE, WC_BARE_CODE } from '../shared/landcover'
/** A road bench's cut face or fill, or a real cut beside our road (bare rock, not the hillside's tint) */
export const BENCH_CODE = 254
const SHRUB_TINT = new THREE.Color('#99a659')

/**
 * A season look with three colours, for the terrain. Outside Europe's tuned zones the biome adds
 * its bare slopes, a ~300 m mottle (erg and reg, lichen carpets), the colour of a river's bed and
 * whether untagged water is a dry bed this month (lib/world3d/biome-look.ts); unset, today's look
 */
export interface GroundLook {
  teide?: boolean
  low: THREE.Color
  high: THREE.Color
  floor: THREE.Color
  fields: THREE.Color[]
  snow: number
  scree?: THREE.Color
  rock?: THREE.Color
  /** Slope bands as normal y: smoothstep(start, full, ny) */
  screeNy?: readonly [number, number]
  rockNy?: readonly [number, number]
  mottle?: THREE.Color
  mottleAmt?: number
  bed?: THREE.Color
  dryBeds?: boolean
  /** The satellite's pattern over the open ground (sat-tint.ts): shifts the colour in place; unset = none */
  sat?: (out: THREE.Color, x: number, z: number, ground: number) => void
  /** +1 where north-facing slopes are the shady ones (northern hemisphere), -1 down under */
  snowAspect?: number
  /** The beach above the sea here (pebbles on limestone coasts, sand elsewhere); unset = SAND */
  beach?: THREE.Color
  /** A farmland point's real crop colours for the month shown (EUCROPMAP, crop-palette.ts); null = the synthetic mix */
  crop?: (x: number, z: number) => readonly [THREE.Color, THREE.Color] | null
}

const TMP = new THREE.Color()
const TMP2 = new THREE.Color()
/** Today's slope bands for scree (21-30°) and rock (32-42°) */
const SCREE_NY = [0.93, 0.86] as const
const ROCK_NY = [0.85, 0.74] as const

/** Ground colour of a terrain vertex: altitude, OSM class, slope, snow line, a little noise */
export function terrainColor(out: THREE.Color, P: GroundLook, alt: number, ny: number, x: number, z: number, ground: number, nz = 0): THREE.Color {
  out.copy(P.low).lerp(P.high, Math.max(0, Math.min(1, (alt - 800) / 1200)))
  // The biome's second tone in broad patches (erg and reg, lichen carpets) on open ground
  if (P.mottle && P.mottleAmt && (ground === 0 || ground === GROUND_CODE.grass)) out.lerp(P.mottle, P.mottleAmt * smoothstep(-0.35, 0.35, vnoise(x / 300 + 17.3, z / 300 - 4.1)))
  if (ground === GROUND_CODE.farmland) {
    const a = 0.45
    const u = x * Math.cos(a) + z * Math.sin(a)
    const w = -x * Math.sin(a) + z * Math.cos(a)
    const cell = Math.floor(u / 46) * 7 + Math.floor(w / 150) * 13
    const cc = P.crop?.(x, z)
    out.copy(cc ? cc[((cell % 2) + 2) % 2] : P.fields[((cell % 4) + 4) % 4])
  } else if (ground === GROUND_CODE.wood) out.lerp(P.floor, 0.58 + .35 * canopyScale(x, z))
  else if (ground === BUILDING_CODE) out.lerp(RESIDENTIAL, P.low.g > P.low.r ? .31 : .55)
  else if (ground === GROUND_CODE.residential) {
    // Match the prebuilt meadows in green regions, retaining dry ground
    // and winter colours. Bake the variation into the existing vertices.
    const lawn = smoothstep(-.1, .25, vnoise(x / 25 + 3.7, z / 25 - 8.1))
    const green = smoothstep(.01, .06, P.low.g - P.low.r) * smoothstep(.02, .09, P.low.r - P.low.b)
    out.lerp(RESIDENTIAL, .28 - .22 * green)
    out.lerp(P.high, .35 * lawn)
    out.lerp(P.floor, (.22 + .26 * (1 - lawn)) * green)
  }
  else if (ground === GROUND_CODE.rock) out.lerp(P.rock ?? ROCK, 0.65)
  else if (ground === GROUND_CODE.sand) out.copy(SAND)
  else if (ground === GROUND_CODE.ice) out.copy(SNOW)
  const volcanic = P.teide && alt > 600 && (ground === 0 || ground === GROUND_CODE.grass ||
    ground === GROUND_CODE.wood || ground === GROUND_CODE.rock || ground === GROUND_CODE.sand ||
    ground === WC_SHRUB_CODE || ground === WC_BARE_CODE)
  if (volcanic) {
    const forest = ground === GROUND_CODE.rock || ground === WC_BARE_CODE ? 0 : 1 - smoothstep(1630, 2040, alt)
    volcanicGround(TMP2, x, z, Math.sqrt(Math.max(0, 1 - ny * ny)), forest)
    out.lerp(TMP2, smoothstep(600, 890, alt))
  }
  // The real ground's pattern (Sentinel-2) under the slope's rock and the snow below
  if (P.sat) P.sat(out, x, z, ground)
  if (ground === BENCH_CODE) {
    // Bare rock in the region's colour, a little of its scree, the light noise below
    out.copy(P.rock ?? ROCK).lerp(TMP2.copy(P.scree ?? SCREE), 0.18)
  } else if (ground === COBBLE_VERGE_CODE) {
    // Mud churned by tyres and boots, streaks of black shale (the old mining country's spoil)
    out.copy(MUD).lerp(SHALE, smoothstep(-0.1, 0.35, vnoise(x / 3.5, z / 3.5)) * 0.55)
  } else if (ground === PROMENADE_CODE) {
    // Pale stone paving, a faint pattern of slabs
    out.copy(PAVING).multiplyScalar(0.97 + 0.05 * (vnoise(x / 2.5, z / 2.5) + 0.5))
  } else if (ground === BEACH_CODE) {
    // The beach along the sea: the place's sand or pebbles, a little mottled
    out.copy(P.beach ?? SAND).multiplyScalar(0.96 + 0.08 * (vnoise(x / 9, z / 9) + 0.5))
  } else if (ground === SHORE_CODE) {
    // The bank of a lake or the sea above its surface (OSM's outline runs a little inland of the DEM's)
    out.copy(SAND).lerp(ROCK, 0.45).lerp(P.low, 0.2)
  } else if (ground === RIVERBED_CODE) {
    // Pebbles and gravel bars, half in the meadow's colour so the edge of the area stays soft
    out.lerp(P.bed ?? TMP2.copy(SAND).lerp(ROCK, 0.6), 0.79)
    out.multiplyScalar(.94 + .14 * vnoise(x / 4.3, z / 4.3))
  } else if (!volcanic && ground === WC_SHRUB_CODE) {
    // Shrubland: the biome's second tone (spinifex in the outback, reg in the Sahara), else olive scrub
    out.lerp(P.mottle && P.mottleAmt ? P.mottle : SHRUB_TINT, 0.55)
  } else if (!volcanic && ground === WC_BARE_CODE) {
    // Bare and sparse ground: toward the biome's gravel (reg against the erg sand)
    out.lerp(P.scree ?? SCREE, 0.45)
  } else if (ground === GROUND_CODE.water) {
    // A dry biome's dry month: water no lake covers is a dry bed (a blue Sahara river is a lie)
    out.copy(P.dryBeds && P.bed ? P.bed : WATER)
  } else {
    // Steep ground turns to scree and rock, much less where OSM says it is vegetated
    // (a 40 m mesh reads Alpine forest slopes as cliffs otherwise)
    const bare = ground === GROUND_CODE.rock || ground === 0 ? 1 : ground === GROUND_CODE.ice ? 0 : 0.3
    const sn = P.screeNy ?? SCREE_NY
    const rn = P.rockNy ?? ROCK_NY
    out.lerp(TMP2.copy(P.scree ?? SCREE), smoothstep(sn[0], sn[1], ny) * bare)
    out.lerp(P.rock ?? ROCK, smoothstep(rn[0], rn[1], ny) * bare)
    // Shady slopes (north-facing up here, south-facing down under: P.snowAspect) hold their snow
    // about 250 m lower than sunny ones
    const shade = Math.max(0, Math.min(1, (-nz * (P.snowAspect ?? 1)) / 0.45))
    const line = P.snow - 250 * shade
    out.lerp(SNOW, smoothstep(line - 90, line + 90, alt + vnoise(x / 300, z / 300) * 140) * smoothstep(0.5, 0.68, ny))
  }
  const n1 = vnoise(x / 65, z / 65)
  const n2 = vnoise(x / 22 + 13.7, z / 22 - 9.2)
  // The same two noise samples paint uneven grass and sun-dried meadow
  // edges in both renderers. Snow, ice and the dry biomes keep their hue.
  const herb = ground === GROUND_CODE.grass || ground === GROUND_CODE.farmland ||
    ground === GROUND_CODE.residential || ground === WC_SHRUB_CODE || ground === 0
  const olive = herb ? Math.min(1, Math.max(0, (out.g - Math.max(out.r, out.b)) * 6)) : 0
  const v = 1 + n1 * (.055 + .13 * olive) + n2 * (.025 + .11 * olive)
  const warm = (n1 - n2) * .5
  out.r += olive * (.16 + .14 * warm) * (out.g - out.r)
  out.g *= 1 - .075 * olive
  out.r *= v * (1 + warm * 0.04)
  out.g *= v
  out.b *= v * (1 - warm * 0.04)
  return out
}

/**
 * Vertex colours of a terrain mesh for the season looks at each vertex. Returns the repaint
 * (the OSM ground classes are sampled once: a season change only rewrites the colours)
 */
export function colorize(g: THREE.BufferGeometry, lookAt: (x: number, z: number) => GroundLook, baseAlt: number, groundAt: (x: number, z: number) => number): () => void {
  const pos = g.attributes.position
  const nor = g.attributes.normal
  const codes = new Uint8Array(pos.count)
  for (let i = 0; i < pos.count; i++) codes[i] = groundAt(pos.getX(i), pos.getZ(i))
  const col = new Float32Array(pos.count * 3)
  const attr = new THREE.BufferAttribute(col, 3)
  g.setAttribute('color', attr)
  return () => {
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i)
      const z = pos.getZ(i)
      terrainColor(TMP, lookAt(x, z), baseAlt + pos.getY(i), nor.getY(i), x, z, codes[i], nor.getZ(i))
      col[3 * i] = TMP.r
      col[3 * i + 1] = TMP.g
      col[3 * i + 2] = TMP.b
    }
    attr.needsUpdate = true
  }
}

/**
 * colorize in steps: the ground codes sampled a few thousand vertices at a time; `steps` is the
 * first paint in steps, `sync` the season repaint
 */
export function* colorizeSteps(g: THREE.BufferGeometry, lookAt: (x: number, z: number) => GroundLook, baseAlt: number, groundAt: (x: number, z: number) => number, nyAt?: (x: number, z: number) => number | null): Steps<{ sync: () => void; steps: () => Steps<void> }> {
  const pos = g.attributes.position
  const nor = g.attributes.normal
  const codes = new Uint8Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    if (pause(i, 1024)) yield
    codes[i] = groundAt(pos.getX(i), pos.getZ(i))
  }
  // Slopes for the colour (scree, rock bands) from a smoother measure where given: the fine DEM's
  // 4 m relief beside the road would speckle banks with scree
  const nys = nyAt ? new Float32Array(pos.count) : null
  if (nys && nyAt) {
    stepLabel.now = 'terrain slopes'
    for (let q = 0; q < pos.count; q++) {
      if (pause(q, 256)) yield
      nys[q] = nyAt(pos.getX(q), pos.getZ(q)) ?? nor.getY(q)
    }
  }
  const col = new Float32Array(pos.count * 3)
  const attr = new THREE.BufferAttribute(col, 3)
  g.setAttribute('color', attr)
  const one = (i: number) => {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    terrainColor(TMP, lookAt(x, z), baseAlt + pos.getY(i), nys ? nys[i] : nor.getY(i), x, z, codes[i], nor.getZ(i))
    col[3 * i] = TMP.r
    col[3 * i + 1] = TMP.g
    col[3 * i + 2] = TMP.b
  }
  return {
    sync: () => {
      for (let i = 0; i < pos.count; i++) one(i)
      attr.needsUpdate = true
    },
    steps: function* () {
      for (let i = 0; i < pos.count; i++) {
        if (pause(i, 1024)) yield
        one(i)
      }
      attr.needsUpdate = true
    },
  }
}

/**
 * Facets that read: a slight light/dark alternation per triangle (a hash of the flat face
 * normal), so rolling hills look cut like the reference, not airbrushed
 */
export function facetted<M extends THREE.MeshLambertMaterial>(m: M, themed = false): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  if (!themed) {
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r)
      // Painted roads (paintedGround) keep their own clean surface: RP_FACET is how much of the pixel is road
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <dithering_fragment>',
        '{\n#ifndef RP_FACET\n#define RP_FACET 0.0\n#endif\nvec3 fn = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition))); float fh = fract(sin(dot(floor(fn * 40.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453); gl_FragColor.rgb *= mix(0.92 + 0.15 * fh, 1.0, RP_FACET); }\n#include <dithering_fragment>',
      )
    }
    m.customProgramCacheKey = () => prevKey + '-facet'
    return m
  }
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uFacet = FX.facet
    const hasNorm = !sh.vertexShader.includes('vFxSmoothN') && sh.vertexShader.includes('#include <normal_vertex>') && sh.fragmentShader.includes('#include <normal_fragment_begin>')
    if (hasNorm) {
      sh.vertexShader = 'varying vec3 vFacetSmoothN;\n' + sh.vertexShader.replace('#include <normal_vertex>', '#include <normal_vertex>\nvFacetSmoothN = transformedNormal;')
      sh.fragmentShader = 'varying vec3 vFacetSmoothN;\n' + sh.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n{ if (uFacet < 0.999 && dot(vFacetSmoothN, vFacetSmoothN) > 1e-6) { vec3 fcSm = normalize(vFacetSmoothN) * faceDirection; if (dot(fcSm, normal) > 0.12) normal = normalize(mix(fcSm, normal, uFacet)); } }',
      )
    }
    sh.fragmentShader =
      '#ifndef RP_UFACET\n#define RP_UFACET\nuniform float uFacet;\n#endif\n' +
      sh.fragmentShader.replace(
        '#include <dithering_fragment>',
        '{\n#ifndef RP_FACET\n#define RP_FACET 0.0\n#endif\nvec3 fn = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition))); float fh = fract(sin(dot(floor(fn * 40.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453); gl_FragColor.rgb *= mix(1.0, 0.92 + 0.15 * fh, (1.0 - RP_FACET) * uFacet); }\n#include <dithering_fragment>',
      )
  }
  m.customProgramCacheKey = () => prevKey + '-facet-th'
  return m
}

/** Zebra stripes laid on the ground across side roads (over their paint) */
function sideZebraBuf(sites: ReadonlyArray<Extract<ZebraSite, { on: 'side' }>>, groundY: (x: number, z: number) => number): StripBuf {
  const zb = newBuf()
  for (const zs of sites) {
    for (const o of stripeOffsets(zs.half)) {
      const cx = zs.x - zs.uz * o
      const cz = zs.z + zs.ux * o
      const hw = STRIPE_W / 2
      const base = zb.p.length / 3
      for (const [a, w] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
        const x = cx + zs.ux * a * (STRIPE_LEN / 2) - zs.uz * w * hw
        const z = cz + zs.uz * a * (STRIPE_LEN / 2) + zs.ux * w * hw
        zb.p.push(x, groundY(x, z) + 0.035, z)
        zb.c.push(ZEBRA.r, ZEBRA.g, ZEBRA.b)
        zb.r.push(0, 0, -1)
        zb.sf.push(0)
      }
      zb.i.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
    }
  }
  return zb
}

/** Zebra stripes on our road, on their own (a chunk built before its crossings came back) */
function routeZebraBuf(track: Track, list: readonly number[]): StripBuf {
  const zb = newBuf()
  for (const zs of list) {
    for (const o of stripeOffsets(3.0)) {
      const base = zb.p.length / 3
      for (const ds of [-STRIPE_LEN / 2, STRIPE_LEN / 2]) {
        const p = trackAt(track, zs + ds)
        const [tx, tz] = tangentAt(track, zs + ds)
        for (const w of [-1, 1]) {
          const off = o + (w * STRIPE_W) / 2
          zb.p.push(p.x - tz * off, p.y + 0.095, p.z + tx * off)
          zb.c.push(ZEBRA.r, ZEBRA.g, ZEBRA.b)
          zb.r.push(off, zs + ds, -1)
          zb.sf.push(0)
        }
      }
      zb.i.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
    }
  }
  return zb
}

/** Regional house styles, resolved once */
const STYLES = Object.fromEntries(Object.entries(HOUSE_STYLES).map(([k, v]) => [k, resolveStyle(v)])) as Record<HouseZone, ResolvedStyle>

/** Materials every chunk shares (made once per world: no material, so no shader, is ever made mid-ride) */
export interface SharedMats {
  ourBase: THREE.Material
  ourOver: THREE.Material
  laterBase: THREE.Material
  laterOver: THREE.Material
  sideBase: THREE.Material
  sideOver: THREE.Material
  house: THREE.Material
  tree: THREE.Material
  treeDepth: THREE.Material
  water: THREE.Material
  /** One geometry per tree species (chunks share its vertex buffers) */
  integrated?: boolean
  silhouette?(sp: Species): THREE.BufferGeometry
  species(sp: Species): THREE.BufferGeometry
}

/** What a chunk build reads from the world */
export interface WorldEnv {
  track: Track
  legs: LegMerge
  index: RouteIndex
  field: DistanceField
  owners: ChunkOwners
  ranges: readonly ChunkRange[]
  proj: LocalProjection
  tiles: TileStore
  geo: DetailGeometry
  /** The lean base (Low and Medium): shorter side-road reach and paint distances */
  lean: boolean
  maxTextureSize: number
  toon: Toon
  mats: SharedMats
  /** The far layer's ground (the terrain's shading, no paint) */
  farMat: THREE.Material
  /** The horizon ring's ground (horizon-material.ts); no ring without it */
  horizonMat?: THREE.Material
  lookAt: (x: number, z: number) => SeasonLook
  /** A field's real crop and its colours for the month shown (scene-extras.ts BuildCtx) */
  fieldCrop?: (ring: ReadonlyArray<readonly [number, number]>) => string
  /** The leaf type of the wood at a point (Copernicus LC100 forest type), undefined = the region's mix */
  forestLeafAt?: (x: number, z: number) => LeafType | undefined
  cropColours?: (crop: string, x: number, z: number) => [string, string] | null
  /** A tree's look through its real year at its own height (tree-pheno.ts); unset = the season table */
  treeLookAt?: (x: number, z: number, altM: number, sp: Species) => TreeLook
  groundLookAt: (x: number, z: number) => GroundLook
  /** The ground for untagged pixels (ESA WorldCover; 0 = none), OSM always wins */
  fillGround?: (x: number, z: number) => number
  /** Fine terrain near the road (hires-terrain-source.ts), loaded with each chunk's tiles */
  hires?: HiresTerrain | null
  /** OSM extras along the corridor (extras-source.ts); empty until they come */
  extras?: WorldExtrasSource | null
  col: (hex: string) => THREE.Color
  season: () => Season
  zoneAt: (x: number, z: number, y: number) => HouseZone
  /** Our route's bridges and tunnels found so far (chunks add theirs) */
  stretches: Stretch[]
  water: WaterRegistry
  /** The ranges of chunks built or live (not this one): a new stretch never reshapes their road */
  builtRanges: () => ChunkRange[]
  /** Ground height anywhere already built (other chunks), the DEM, or the road's */
  groundY: (x: number, z: number) => number
  summits: Summit[]
  /** The route's own full turns round an island (worked out once per world) */
  routeLoops: Roundabout[]
  seed: number
  /** Gather the review data (?stats, ?w3dreview) */
  review: boolean
  /** The route's surface (the planner's stretches, or the review override) */
  surface: () => RouteSurface
  /** Marked pedestrian crossings along the route (OSM through Overpass, asked once when the world opens) */
  crossings?: Promise<CrossingNode[]>
  /** Some chunk met the sea (the far layer draws the open sea) */
  seaSeen: () => boolean
  sawSea: () => void
  /** The distant cities past the corridor (city-far-scene.ts); none without it */
  city?: CityEnv
}

export interface ChunkReview {
  signs: TownSign[]
  rings: Roundabout[]
  churches: string[]
  churchWhy: string[]
  /** Rural set pieces placed (windpump, barn, silo, yurt), with km and position */
  setPieces: string[]
  /** Metres of barrier along our road's drop side */
  barriers?: number
  /** Metres of snow wall (both sides) built for the spring look */
  snowWalls?: number
  /** Edge posts and snow poles placed */
  edgePosts?: number
  /** OSM extras drawn (extras-scene.ts), by kind */
  extras?: Record<string, number>
  /** Epic extras placed: rock outcrops and grass tufts */
  epic?: { rocks: number; tufts: number }
  mouths: Mouth[]
  junctions: Junction[]
  paint: PaintAtlas['pages'] & { mb: number; ms: number; atlas: string }
  life: LifeStats
  fields: FieldStats
  hedges: Map<number, number>
  floating: () => string[]
}

export interface ChunkContent {
  pavement?: RoadHeight
  k: number
  /** The OSM extras came after this build: adds their meshes (world-scene calls it once they do) */
  lateExtras?: () => Record<string, number>
  /** The road-clearance guard's findings over this chunk (clearance-sweep.ts): must stay at 0 */
  clearance: SweepResult
  /** What is around the road, per 50 m, for the ambient sound (lib/world3d/soundscape.ts) */
  soundscape: Soundscape
  /** Named OSM saddles and peaks our road passes (col and summit signs, climb-signs-scene.ts) */
  roadPeaks: Array<{ s: number; name: string; ele: number | null; kind: 'col' | 'summit' }>
  range: ChunkRange
  /** The tiles it was built from */
  tiles: ChunkTiles
  group: THREE.Group
  /** Distance-culled parts */
  cull: Chunk[]
  /** The living extras (switched off first on a slow device) */
  lifeCull: Chunk[]
  meadow?: LifeStats['meadow']
  repaints: Array<() => void>
  occluders: CameraOccluders
  /** The chunk's own terrain, for heights */
  grid: TriangleGrid | null
  owns(x: number, z: number): boolean
  sideRoads: SideRoad[]
  decks: SideRoad[]
  /** Town entries on its stretch (the HUD names a town as we pass its sign) */
  entries: Array<{ s: number; name: string }>
  /** The minimap's lines, per tile */
  mapTiles: Map<string, MapLines>
  houses: number
  /** Distance from our road out to which the houses are drawn complete (the house cap stops nearer in a city) */
  houseReachM: number
  churches: number
  trees: number
  zoneCount: Map<HouseZone, number>
  species: Map<Species, number>
  /** GPU bytes of its geometry and textures */
  gpuBytes: number
  /** Triangles of our road and of the side-road decks */
  roadTris: { route: number; decks: number }
  /** Stretches this chunk found (bridges and tunnels of its road) */
  stretches: Stretch[]
  water: number
  /** Pedestrian crossings drawn here: on our road (metres along it) and on side roads */
  zebras: { route: number[]; side: number }
  /** Built before the crossings came back: add them now (the stream calls this when they arrive) */
  lateZebras?: (nodes: CrossingNode[]) => void
  /** Rail pieces drawn here, with heights (the trains' lines), and its level crossings */
  railPieces: Array<{ key: string; pts: Array<[number, number, number]> }>
  crossings: LevelCrossing[]
  /** The level crossings' arms and lights drawn here (the trains drive them) */
  signals: CrossingSignal[]
  /** Where railways cross painted side roads (review) */
  railSideCrossings: Array<{ x: number; z: number; y: number; dx: number; dz: number }>
  /** Phase timings (ms of work, not wall time) */
  phases: Record<string, number>
  review: ChunkReview | null
  dispose(): void
}

/** GPU bytes of a group's geometries and textures (shared species buffers counted once by the caller's set) */
export function gpuBytesOf(group: THREE.Object3D, seen = new Set<unknown>()): number {
  let bytes = 0
  const count = (a: { array?: ArrayLike<number> & { byteLength?: number } } | null | undefined) => {
    if (!a || seen.has(a)) return
    seen.add(a)
    bytes += a.array?.byteLength ?? 0
  }
  group.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.geometry) return
    const g = m.geometry
    count(g.index as never)
    for (const a of Object.values(g.attributes)) count(a as never)
    const im = o as THREE.InstancedMesh
    if (im.isInstancedMesh) {
      count(im.instanceMatrix as never)
      count(im.instanceColor as never)
    }
    const mats = Array.isArray(m.material) ? m.material : [m.material]
    for (const mat of mats) {
      for (const v of Object.values(mat as unknown as Record<string, unknown>)) {
        if (v instanceof THREE.Texture && !seen.has(v)) {
          seen.add(v)
          const img = v.image as { data?: { byteLength: number }; width?: number; height?: number } | null
          bytes += img?.data?.byteLength ?? ((img?.width ?? 0) * (img?.height ?? 0) * 4)
        }
      }
    }
  })
  return bytes
}

/** Build chunk k (its tiles are loaded: TileStore.ensure) */
export function* buildChunk(env: WorldEnv, k: number, tilesList: ChunkTiles, crossingsP?: Promise<CrossingNode[]>): Steps<ChunkContent> {
  const { track, index, field, legs, owners, geo: gd, lean, toon, mats } = env
  const range = env.ranges[k]
  const { s0, s1 } = range
  const len = s1 - s0
  const region: OwnerRegion = owners.region(k, REGION_MARGIN_M)
  const owns = region.owns
  const has = region.has
  const group = new THREE.Group()
  group.name = `chunk ${k}`
  const cull: Chunk[] = []
  const repaints: Array<() => void> = []
  /** Stepped first paints (the terrain's): the build runs these instead of their repaint */
  const firstPaint: Array<() => Steps<void>> = []
  const disposables: Array<{ dispose(): void }> = []
  // Geometries and textures go with the chunk; materials stay (no shader is ever freed and rebuilt mid-ride)
  const own = <T extends { dispose(): void }>(x: T): T => {
    if (!(x instanceof THREE.Material)) disposables.push(x)
    return x
  }
  const phases: Record<string, number> = {}
  let tPhase = performance.now()
  const phase = (name: string) => {
    const t = performance.now()
    phases[name] = (phases[name] ?? 0) + (t - tPhase)
    tPhase = t
    stepLabel.now = `after ${name}`
  }
  stepLabel.now = 'start'
  /** Ms of work in the build so far (the slicer adds the waiting) */
  const merged = (sAt: number) => mergeAt(legs, track, sAt) >= 0.999
  const rand = seeded(env.seed + k * 7919)
  const demAt = env.tiles.demAt
  const fill = env.fillGround
  const groundAt = fill ? (x: number, z: number) => env.tiles.groundAt(x, z) || fill(x, z) : env.tiles.groundAt
  const vector = env.tiles.vectorTiles(tilesList)
  const data: WorldData = chunkData(vector, { proj: env.proj, demAt, groundAt, seaY: env.tiles.seaY }, owns)
  const mapTiles = new Map<string, MapLines>()
  for (const v of vector) mapTiles.set(tileKey(v.id), mapLinesOf(v.tile))
  phase('data')
  yield

  // ---------- still water: one level per lake for the whole ride (the registry) ----------
  // Water tagged intermittent is a dry bed in a dry biome's dry months (wadis, outback creeks, pans)
  const dryBed = (w: { intermittent?: boolean }, [x, z]: readonly [number, number]) => !!w.intermittent && !!env.groundLookAt(x, z).dryBeds
  const grouped = yield* stillWaterBodiesSteps(data.lakes, { demAt, seaY: data.seaY, use: (p) => !dryBed(p, p.rings[0][0]) && p.rings[0].some(([x, z]) => field.at(x, z) < 2500) })
  yield
  const waterBodies: StillWater[] = yield* env.water.resolveSteps(grouped, (w) => {
    // A road across or along a new lake (causeway, shore) stays above its surface
    if (w.sea) return
    for (let i = 0; i < track.n; i += 3) {
      if (track.x[i] < w.minX || track.x[i] > w.maxX || track.z[i] < w.minZ || track.z[i] > w.maxZ) continue
      if (track.y[i] < w.level + 0.9 && inBody(w, track.x[i], track.z[i])) w.level = track.y[i] - 0.9
    }
  })
  yield
  const shoreAll = new ShoreIndex(waterBodies.flatMap((w) => w.shore), 6, 24)
  // The sea's own shore (beaches: open low land within ~40 m of it)
  const seaBodies = waterBodies.filter((w) => w.sea)
  const seaShore = seaBodies.length ? new ShoreIndex(seaBodies.flatMap((w) => w.shore), 6, 24) : null
  const seaLevel = seaBodies.length ? seaBodies[0].level : 0
  if (waterBodies.some((w) => w.sea)) env.sawSea()
  // Built up: residential land at a point of our road, or three OSM buildings within 90 m of it
  // (worked out once per road sample); next to the sea: within 40 m of its shore. Neither has
  // meadow flowers on the verge or farm fences
  const bCells = new Map<number, number>()
  const BCELL = 45
  for (const b of data.buildings) {
    const [bx, bz] = b.ring[0]
    const key = (Math.floor(bx / BCELL) + 50000) * 100000 + Math.floor(bz / BCELL) + 50000
    bCells.set(key, (bCells.get(key) ?? 0) + 1)
  }
  const builtUpAt = (x: number, z: number) => {
    if (data.groundAt(x, z) === GROUND_CODE.residential) return true
    let n = 0
    const cx = Math.floor(x / BCELL)
    const cz = Math.floor(z / BCELL)
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) n += bCells.get((cx + i + 50000) * 100000 + cz + j + 50000) ?? 0
    return n >= 3
  }
  const builtUpSample = new Map<number, boolean>()
  /** The nearest sample of our road within 150 m is built up (town), false away from the road */
  const roadBuiltUp = (x: number, z: number) => {
    const n = index.distanceToLine(x, z, 150)
    if (n.i < 0) return false
    const key = n.i >> 1
    let b = builtUpSample.get(key)
    if (b === undefined) builtUpSample.set(key, (b = builtUpAt(track.x[n.i], track.z[n.i])))
    return b
  }
  /** Within 4 m of a cobbled stretch's edge, out in the country */
  const cobbleVerge = (x: number, z: number): boolean => {
    const d = field.at(x, z)
    if (d > 12) return false
    const n = index.distanceToLine(x, z, 8)
    if (n.i < 0 || n.d > ROUTE_HALF_M + ROUTE_SHOULDER_M + 4 || n.d < ROUTE_HALF_M) return false
    return env.surface().idAt(track.s[n.i]) === SURFACE_ID.cobbles && !roadBuiltUp(x, z)
  }
  const bySea = (x: number, z: number) => !!seaShore && seaShore.dist(x, z, 40) < 40
  const urbanOrSea = (x: number, z: number) => bySea(x, z) || roadBuiltUp(x, z)
  /**
   * An urban seafront's promenade: a 22 m paved band inland of the beach (the same wobbling edge
   * as the beach rule), on the sea side of our road, where the road is built up (the Promenade des
   * Anglais, the Croisette). `c`: the ground code there (open land only)
   */
  const promenade = (x: number, z: number, c: number): boolean => {
    if (!seaShore || (c !== 0 && c !== GROUND_CODE.grass && c !== GROUND_CODE.sand)) return false
    const dSea = seaShore.dist(x, z, 100)
    const edge = 45 + 30 * (vnoise(x / 60, z / 60) - 0.2)
    if (dSea < edge || dSea > edge + 22) return false
    const n = index.distanceToLine(x, z, 150)
    if (n.i < 0 || dSea >= seaShore.dist(track.x[n.i], track.z[n.i], 250)) return false
    return roadBuiltUp(x, z)
  }
  phase('water')
  yield

  // ---------- the ridden road's real heights where the fine terrain covers it (fine-profile.ts) ----------
  // Every sample of our road in this chunk's ground not set yet (a sample once set never moves:
  // a chunk built on it keeps its road); bridges and tunnels already graded keep theirs
  {
    const graded = env.stretches.length ? (i: number) => stretchAt(env.stretches, track.s[i], undefined, 2) !== null : undefined
    const built = env.builtRanges()
    const unlocked = (i: number) => !built.some((r) => track.s[i] >= r.s0 - 8 && track.s[i] <= r.s1 + 8)
    if (reprofileTrack(track, (i) => has(track.x[i], track.z[i]), (i) => env.tiles.fineDemAt(track.x[i], track.z[i]), graded) > 0) {
      syncMergedPasses(track, legs, unlocked, (i) => unlocked(i) && !graded?.(i))
    }
  }
  phase('profile')
  yield

  // ---------- our route's bridges and tunnels near this chunk (new ones join the registry) ----------
  // (Tunnels under 40 m are underpasses: the road stays open-air there)
  {
    const found = routeStretches(track, index, data.brunnels).filter((st) => st.kind === 'bridge' || st.s1 - st.s0 >= 40)
    const built = env.builtRanges()
    const fresh: Stretch[] = []
    for (const st of found) {
      if (env.stretches.some((q) => q.kind === st.kind && q.s0 < st.s1 + 2 && st.s0 < q.s1 + 2)) continue
      // A road already built never changes shape under it: a stretch reaching it waits (it was found there, or its tiles failed)
      if (built.some((r) => st.s0 < r.s1 + 150 && r.s0 - 150 < st.s1)) continue
      fresh.push(st)
    }
    if (fresh.length) {
      // One profile for the world, the HUD and the trainer: bridges and tunnels graded straight
      straightenStretches(track, fresh)
      const unlocked = (i: number) => !built.some((r) => track.s[i] >= r.s0 - 8 && track.s[i] <= r.s1 + 8)
      syncMergedPasses(track, legs, unlocked, (i) => unlocked(i) && !stretchAt(fresh, track.s[i]) && !stretchAt(env.stretches, track.s[i]))
      env.stretches.push(...fresh)
      env.stretches.sort((a, b) => a.s0 - b.s0)
    }
    // Re-check lake levels after reprofiling/straightening so water never rises onto a lowered shoreline road
    for (const w of waterBodies) {
      if (w.sea) continue
      for (let i = 0; i < track.n; i += 3) {
        if (track.x[i] < w.minX || track.x[i] > w.maxX || track.z[i] < w.minZ || track.z[i] > w.maxZ) continue
        if (track.y[i] < w.level + 0.9 && inBody(w, track.x[i], track.z[i])) w.level = track.y[i] - 0.9
      }
    }
  }
  const stretches = env.stretches
  const myStretches = stretches.filter((st) => st.s0 >= s0 && st.s0 < s1)
  phase('stretches')
  yield

  // ---------- side roads, painted into the ground; bridge decks stay geometry ----------
  // The first and last chunks: the road carries on past our start and finish (runOutLines)
  const atEnd = s0 <= 1 || s1 >= track.total - 1
  const lines = atEnd ? data.roads.concat(runOutLines(track, data.roads, index, undefined, demAt)) : data.roads
  const side = yield* buildSideRoadsSteps({ lines, route: track, index, field, demAt, stretches, reach: lean ? { major: 400, minor: 200, path: 160 } : { major: 700, minor: 400, path: 300 } })
  phase('sideRoads')
  yield
  // The one road-clearance rule (lib/world3d/road-clearance.ts): every placement below asks it,
  // and the sweep at the end drops (and counts) whatever still stands in a carriageway's way.
  // Indexed over this chunk's reach of the route (±3 km along it, 3 km around)
  const clearanceRule = (() => {
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 0; i < track.n; i++) {
      if (track.s[i] < s0 - 3000 || track.s[i] > s1 + 3000) continue
      minX = Math.min(minX, track.x[i])
      maxX = Math.max(maxX, track.x[i])
      minZ = Math.min(minZ, track.z[i])
      maxZ = Math.max(maxZ, track.z[i])
    }
    const box = Number.isFinite(minX) ? { minX: minX - 3000, maxX: maxX + 3000, minZ: minZ - 3000, maxZ: maxZ + 3000 } : null
    return new RoadClearance(track, [], box)
  })()
  stepLabel.now = 'side-road clearance'
  for (let i = 0; i < side.roads.length; i += 16) {
    clearanceRule.addSides(side.roads.slice(i, i + 16).map(r => ({
      track: r.track, half: r.spec.half, cars: !PATH_CLASS.test(r.cls),
    })))
    yield
  }
  /** A placement of radius r (metres) and height h at (x, z) on the ground would stand in a carriageway's way */
  const blocked = (x: number, z: number, r = 0, h = 2, edge = false) => {
    const y = groundY(x, z)
    return clearanceRule.hitR(x, y - 0.2, y + h, z, r, edge) !== null
  }
  /** A building's footprint (including up to 1.3 m alpine chalet roof eaves) reaches into a carriageway: exact against corridor segments */
  const footBlocked = (rect: Rect, height = 12) => {
    const hw = rect.w / 2 + 1.35
    const hd = rect.d / 2 + 1.35
    let lo = Infinity
    let hi = -Infinity
    for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) {
      const g = groundY(rect.cx + a * hw * rect.ux - b * hd * rect.uz, rect.cz + a * hw * rect.uz + b * hd * rect.ux)
      if (g < lo) lo = g
      if (g > hi) hi = g
    }
    return clearanceRule.hitRect(rect.cx, rect.cz, rect.ux, rect.uz, hw, hd, lo - 0.5, hi + height, HOUSE_SIDE_SLACK_M) !== null
  }
  const deckRoads = side.roads.filter((r) => r.bridge)
  const myDecks = deckRoads.filter((r) => { const m = trackAt(r.track, r.track.total / 2); return owns(m.x, m.z) })
  const paintedRoads = side.roads.filter((r) => !r.bridge)
  // Junctions on a merged later pass belong to the pass that is drawn
  const junctions = side.junctions.map((j) => {
    const c = canonicalS(legs, track, j.s, j.side)
    return { ...j, s: c.s, side: c.side }
  })
  const paint = new RoadPaint(paintedRoads, track, index, junctions, legs)
  phase('paintSetup')
  yield
  // Roundabouts: the ring and its island on one level (our corridor keeps its own)
  const ringsHere = yield* ringsNearSteps(data, track, field, env.routeLoops)
  const ringBases: RingBase[] = ringsHere.map((g) => {
    const near = index.nearest(g.x, g.z, g.r + 15)
    return { ...g, y: near.i >= 0 ? track.y[near.i] : demAt(g.x, g.z) ?? track.y[Math.max(0, index.nearest(g.x, g.z, 3000).i)] }
  })
  phase('rings')
  yield
  // Our shoulder's openings at the mouths (the pads and our road read it)
  const shoulderPlan = yield* paint.shoulderPlanSteps()
  phase('shoulders')
  const pads = yield* groundPadsSteps({ paint, route: track, index, rings: ringBases, bridges: deckRoads, step: 2, legs })
  phase('pads')
  yield
  const tPaint = performance.now()
  // The bake runs in the worker (the main thread only waits); in slices here without one
  const bakeOpts = { ...(lean ? { nearM: 50, midM: 180 } : { nearM: 110, midM: 320 }), maxTx: env.maxTextureSize }
  const inWorker = env.tiles.bakePaint(paintedRoads, junctions, bakeOpts, region.mask ?? null)
  const paintAtlas = inWorker
    ? yield* wait(inWorker.catch(() => runSync(paint.bakeSteps({ ...bakeOpts, field, keepPage: (cx, cz) => has((cx + 0.5) * PAGE_M, (cz + 0.5) * PAGE_M) }))))
    : yield* paint.bakeSteps({ ...bakeOpts, field, keepPage: (cx, cz) => has((cx + 0.5) * PAGE_M, (cz + 0.5) * PAGE_M) })
  const paintMs = performance.now() - tPaint
  const paintTex: PaintTextures = own(paintTextures(paintAtlas))
  phase('paint')
  yield

  // ---------- terrain: this chunk's part of the one corridor triangulation ----------
  // The ground under the painted roads follows their profiles (no road climbs what the DEM's facets do)
  const [nearStep, farStep] = gridSteps(gd.terrainDensity)
  const roadGroundHere = yield* roadGroundSteps({ roads: paintedRoads, index, demAt, keep: has, stride: lean ? 3 : 2, gridStep: (x, z) => (field.at(x, z) > GRID_NEAR_M ? farStep : nearStep) })
  phase('roadGround')
  const tm = yield* buildTerrainMeshSteps({ track, index, field, demAt, density: gd.terrainDensity, rowM: gd.grassDensity > 0 ? 5 : undefined, bridges: deckRoads, pads, roadGround: roadGroundHere, stretches, water: waterBodies, skipRow: legs.any ? merged : undefined, region, triangulate: env.tiles.triangulate })
  phase('terrain')
  yield
  // Heights for this build: the whole grown triangulation (near the join it is the neighbour's ground too)
  // (the same grid answers heights at runtime: near the join it agrees with the neighbour's)
  const buildGrid = tm.full ? yield* TriangleGrid.buildSteps(tm.full.positions, tm.full.indices) : null
  const groundY = (x: number, z: number): number => buildGrid?.heightAt(x, z) ?? env.groundY(x, z)
  let grid: TriangleGrid | null = null
  // OSM water above the surface is the bank (a still body's outline runs a little inland of the DEM's)
  // OSM water that is no lake or sea near a river's line is the river's area: its bed
  const riverSegs: Array<readonly [[number, number], [number, number]]> = []
  for (const ww of data.waterways) {
    if (ww.width < RIVERBED_MIN_W || dryBed(ww, ww.points[0])) continue
    for (let q = 1; q < ww.points.length; q++) riverSegs.push([[ww.points[q - 1][0], ww.points[q - 1][1]], [ww.points[q][0], ww.points[q][1]]])
  }
  const riverIdx = riverSegs.length ? new ShoreIndex(riverSegs, 10, 40) : null
  // The ground WorldCover fills goes in a crisp per-chunk texture (ground-cover.ts); the vertex
  // colours then keep OSM's ground only
  // Road benches (corridor.ts benchHeight): only the benched faces themselves read as rock: a
  // point is on a face when the hillside (the DEM at that very point) stands BENCH_FULL_M or more
  // off the road, so the bench is full there, and the point lies inside the face's run (cut back
  // from the ditch at 60 deg, or on the 72 deg fill), short of its top. A moderate bank (no bench)
  // stays grass with flowers. The ground-cover texture paints the same rule per texel: a crisp edge
  const CUT_TAN = Math.tan((BENCH_CUT_DEG * Math.PI) / 180)
  const FILL_TAN = Math.tan((BENCH_FILL_DEG * Math.PI) / 180)
  const benchFace = (x: number, z: number, rd = field.at(x, z)): boolean => {
    if (rd < BENCH_FILL_IN_M + 0.5 || rd > 40) return false
    const dem = demAt(x, z)
    if (dem === null) return false
    const n = index.distanceToLine(x, z, 45)
    if (n.i < 0) return false
    const rise = dem - (track.y[n.i] - ROAD_SINK_M)
    if (Math.abs(rise) < BENCH_FULL_M) return false
    const cut = rise > 0
    const inner = cut ? BENCH_CUT_IN_M : BENCH_FILL_IN_M
    const run = Math.abs(rise) / (cut ? CUT_TAN : FILL_TAN)
    return n.d >= inner + 0.5 && n.d <= inner + run * 0.85
  }
  // A real cut the fine DEM already holds (IGN, swissALTI3D, Tinitaly see the road's own cutting):
  // ground steeper than about 44 deg measured over 12 m beside our road is rock too; a moderate
  // bank (30-35 deg) never is (the 4 m slope of the fine DEM is not asked)
  const STEEP_NY = 0.72
  const steepFace = (x: number, z: number, rd = field.at(x, z)): boolean => {
    if (rd < BENCH_FILL_IN_M + 0.5 || rd > 40) return false
    const gx = (groundY(x + 6, z) - groundY(x - 6, z)) / 12
    const gz = (groundY(x, z + 6) - groundY(x, z - 6)) / 12
    return 1 / Math.hypot(gx, 1, gz) < STEEP_NY
  }
  let cover: GroundCover | null = null
  if (fill && tm.indices.length) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    for (let i = 0; i < tm.positions.length; i += 3) {
      minX = Math.min(minX, tm.positions[i]); maxX = Math.max(maxX, tm.positions[i])
      minZ = Math.min(minZ, tm.positions[i + 2]); maxZ = Math.max(maxZ, tm.positions[i + 2])
    }
    stepLabel.now = 'terrain cover'
    cover = yield* groundCoverSteps({ minX, minZ, maxX, maxZ }, (x, z) => (env.tiles.groundAt(x, z) ? 0 : benchFace(x, z) || steepFace(x, z) ? BENCH_CODE : fill(x, z)), (out, x, z, code) => {
      const y = groundY(x, z)
      const ny = 1 / Math.hypot((groundY(x + 6, z) - groundY(x - 6, z)) / 12, 1, (groundY(x, z + 6) - groundY(x, z - 6)) / 12)
      terrainColor(out, env.groundLookAt(x, z), track.baseAlt + y, ny, x, z, code)
    })
    yield
  }
  stepLabel.now = 'terrain banks'
  const benchRock = new Set<number>()
  for (let i = 0; i < tm.roadDist.length; i++) {
    if (pause(i, 512)) yield
    const x = tm.positions[3 * i]
    const z = tm.positions[3 * i + 2]
    if (benchFace(x, z, tm.roadDist[i]) || steepFace(x, z, tm.roadDist[i])) benchRock.add(Math.round(x * 4) * 1e7 + Math.round(z * 4))
  }
  const groundOrShore = (x: number, z: number) => {
    const c = cover ? env.tiles.groundAt(x, z) : groundAt(x, z)
    if (benchRock.size && c !== GROUND_CODE.water && c !== BUILDING_CODE && benchRock.has(Math.round(x * 4) * 1e7 + Math.round(z * 4))) return BENCH_CODE
    // A cobbled farm sector (not town setts): the verge is mud and shale, not a lawn
    if ((c === 0 || c === GROUND_CODE.grass || c === GROUND_CODE.farmland) && cobbleVerge(x, z)) return COBBLE_VERGE_CODE
    // An urban seafront: the paved promenade inland of the beach
    if (seaShore && promenade(x, z, c)) return PROMENADE_CODE
    // Open land (untagged, grass, meadow) just above the sea is beach, not a meadow down to the water
    if (seaShore && (c === 0 || c === GROUND_CODE.grass || c === GROUND_CODE.sand) && seaShore.dist(x, z, 45) < 45 + 30 * (vnoise(x / 60, z / 60) - 0.2) && groundY(x, z) < seaLevel + 4) return BEACH_CODE
    if (c !== GROUND_CODE.water) return c
    if (waterBodies.length && shoreAll.dist(x, z, 30) < 30) return SHORE_CODE
    if (riverIdx && riverIdx.dist(x, z, RIVERBED_REACH_M) < RIVERBED_REACH_M && !waterBodies.some((w) => inBody(w, x, z))) return RIVERBED_CODE
    return c
  }
  // Centre dashes yellow in the Americas (road-markings.ts), by the region at the chunk's middle
  const dashColour = (() => {
    const m = trackAt(track, (s0 + s1) / 2)
    return yellowCentreLine(chunkBiomeAt(env.proj, track.baseAlt)(m.x, m.z, m.y)?.region) ? new THREE.Color(CENTRE_YELLOW) : DASH
  })()
  let terrainAO: TerrainAO | null = null
  if (tm.indices.length) {
    const tg = own(new THREE.BufferGeometry())
    tg.setAttribute('position', new THREE.BufferAttribute(tm.positions, 3))
    tg.setAttribute('normal', new THREE.BufferAttribute(tm.normals!, 3))
    tg.setIndex(new THREE.BufferAttribute(tm.indices, 1))
    tg.computeBoundingSphere()
    const nyAt = env.hires ? (x: number, z: number) => {
      if (field.at(x, z) > 300) return null
      const gx = (groundY(x + 6, z) - groundY(x - 6, z)) / 12
      const gz = (groundY(x, z + 6) - groundY(x, z - 6)) / 12
      const ny = 1 / Math.hypot(gx, 1, gz)
      // The banks beside our road stay grass (no scree band) unless they are a bench face or a real cut
      const rd = field.at(x, z)
      return rd < 40 && !benchFace(x, z, rd) && !steepFace(x, z, rd) ? Math.max(ny, 0.94) : ny
    } : undefined
    stepLabel.now = 'terrain codes'
    const paintTerrain = yield* colorizeSteps(tg, env.groundLookAt, track.baseAlt, groundOrShore, nyAt)
    repaints.push(paintTerrain.sync)
    firstPaint.push(paintTerrain.steps)
    const painted = paintedGround(toon({ vertexColors: true }), paintTex, dashColour)
    if (cover) {
      own(cover)
      repaints.push(cover.repaint)
    }
    // Baked ambient shade (baked-ao.ts): valleys now, crowns and walls once the trees and houses stand
    terrainAO = addTerrainAO(tg, tm.positions)
    yield* valleyAOSteps(terrainAO, groundY)
    // Rock strata: Kenji's full beds on Epic, interpolated beds on every other tier (rock-strata.ts)
    const covered = cover ? withGroundCover(painted, cover) : painted
    rangeAir(mountainLight(covered, track.baseAlt))
    const terrainMat = withAlpenglow(withCloudShadow(withBakedAO(safeNormals(facetted(gd.strata ? strataGround(covered) : withStrataLite(covered), true)))))
    const terrain = new THREE.Mesh(tg, terrainMat)
    terrain.userData.kind = 'terrain'
    terrain.userData.roadOk = true
    group.add(terrain)
    grid = buildGrid
  }
  // Painted roads lie on the ground: their tracks (cars, review probes) take its height
  let sampled = 0
  for (const r of paintedRoads) for (let i = 0; i < r.track.n; i++) {
    if (pause(++sampled, 512)) yield
    r.track.y[i] = buildGrid?.heightAt(r.track.x[i], r.track.z[i]) ?? r.track.y[i]
  }
  phase('terrainMesh')
  yield

  // ---------- pedestrian crossings (OSM): on our road, on the painted side roads ----------
  // Asked with the tiles; a slow Overpass holds the build 4 s at most (the next chunks wait behind it)
  const LATE = Symbol('late')
  const answer = crossingsP ? yield* wait(Promise.race([crossingsP, new Promise<typeof LATE>((r) => setTimeout(() => r(LATE), ZEBRA_WAIT_MS))])) : []
  // Not back yet: the chunk is built without and takes its crossings when they come (lateZebras)
  const crossingNodes = answer === LATE ? [] : answer
  const zebras = zebraSites(crossingNodes.map((c) => { const [x, z] = env.proj.toLocal(c.lng, c.lat); return { x, z } }), track, index, paintedRoads.map((r) => ({ track: r.track, half: r.spec.half })))
  const routeZebras = zebras.filter((z): z is Extract<ZebraSite, { on: 'route' }> => z.on === 'route').map((z) => canonicalS(legs, track, z.s, 1).s).filter((zs) => zs >= s0 - 3 && zs < s1 + 3)
  const sideZebras = zebras.filter((z): z is Extract<ZebraSite, { on: 'side' }> => z.on === 'side' && owns(z.x, z.z))
  phase('crossings')

  // Railways: the tiles' pieces and the spans over the holes OpenMapTiles cuts at roads; where
  // they lie on our road, its lines stop for the level crossing's panel
  const railLines = data.rails.length ? data.rails.concat(railSpans(track, index, data.rails)) : data.rails
  const railRuns = railLines.length ? ourRoadRailRuns(track, index, railLines, stretches).filter(([a, b]) => b > s0 - 50 && a < s1 + 50) : []
  // ---------- roads: ours on this chunk's stretch (ivory edges) and its side-road decks ----------
  let sideRoadTris = 0
  let routeTris = 0
  const decks: RoadHeight[] = []
  {
    const addMesh = (buf: StripBuf, mat: THREE.Material, far: number) => {
      const mesh = stripMesh(buf, mat)
      if (!mesh) return 0
      own(mesh.geometry)
      if (mat === mats.ourBase || mat === mats.laterBase) decks.push(roadHeight(mesh.geometry))
      group.add(mesh)
      const c = mesh.geometry.boundingSphere!.center
      cull.push({ obj: mesh, cx: c.x, cz: c.z, far })
      return buf.i.length / 3
    }
    // Our shoulder opens exactly where the painted asphalt reaches our edge, and lies level where the lifted mouth meets it
    const sf = shoulderFns(shoulderPlan, track.total)
    const onBridge = (sAt: number) => stretchAt(stretches, sAt, 'bridge') !== null
    // The biome's verge on our shoulders (red laterite in the tropics), the grey kerb elsewhere
    const chunkMid = trackAt(track, (s0 + s1) / 2)
    const midLook = env.lookAt(chunkMid.x, chunkMid.z)
    const vergeHex = midLook.verge
    // Beside an unpaved stretch our verge takes the biome's grass (dry straw, laterite), not Europe's green
    const uk = unpavedFactors(midLook)
    const widths = yield* mappedWidths(track, data.roads, s0, s1, [
      ...stretches.filter(f => f.s1 >= s0 - 40 && f.s0 <= s1 + 40),
      ...shoulderPlan.flat, ...shoulderPlan.open,
      ...railRuns.map(([s0, s1]) => ({ s0, s1 })),
      ...routeZebras.map(s => ({ s0: s - 3, s1: s + 3 })),
    ])
    const ourLook: RoadLook = {
      half: 3.0, supportY: groundY, section: s => ({ half: widths(s), slope: 0 }),
      drainage: s => widths(s) < 2.5,
      asphalt: new THREE.Color(ASPHALT), edgeLines: true, dashes: true,
      shoulder: vergeHex ? SHOULDER.clone().lerp(new THREE.Color(vergeHex), 0.8) : undefined,
      verge: uk ? VERGE.clone().multiply(new THREE.Color(uk.edge.x, uk.edge.y, uk.edge.z)) : undefined,
      open: sf.open, flat: sf.flat, noSkirt: stretches.length ? onBridge : undefined,
      surface: env.surface().idAt, zebras: routeZebras, lineGaps: railRuns, dash: dashColour,
    }
    // Where two passes share the asphalt only the first paints it. Keep
    // both shoulders supporting the road until the merge is complete.
    const joiningLook: RoadLook = { ...ourLook, edgeLines: false, dashes: false, zebras: undefined, drainage: undefined }
    // Rows of this chunk's stretch (and a little either side: the rows on its ends are added below)
    const stepS = track.s[1] - track.s[0]
    const i0 = Math.max(0, Math.floor((s0 - 100) / stepS))
    const i1 = Math.min(track.n - 1, Math.ceil((s1 + 100) / stepS))
    const rows = roadRows(track, i0, i1)
    yield
    // Where a later pass rides an earlier one's road, it is drawn once (the earlier pass's);
    // easing on and off, the later pass sits a hair under it (depth bias) so the earlier one wins
    const legRows: number[] = []
    if (legs.any) for (let i = i0; i <= i1; i++) if (legs.w[i] > 0 || (i + 1 < track.n && legs.w[i + 1] > 0) || (i > 0 && legs.w[i - 1] > 0)) legRows.push(track.s[i])
    // The rows of this chunk's stretch, with a row exactly on each end: the neighbour shares it
    let ia = 0
    while (ia + 1 < rows.length && track.s[rows[ia + 1]] <= s0) ia++
    let ib = ia
    while (ib < rows.length - 1 && track.s[rows[ib]] < s1) ib++
    // Over a level crossing a row every 1.5 m: the panel follows the asphalt exactly
    const railRows = railRuns.flatMap(([a, b]) => Array.from({ length: Math.ceil((b - a) / 1.5) + 1 }, (_x, q) => Math.min(b, a + q * 1.5)))
    const extra = (legs.any ? sf.rows.concat(legRows) : sf.rows).concat(railRows).filter((x) => x > s0 - 50 && x < s1 + 50).concat([s0, Math.min(s1, track.total)])
    yield
    const allRows = rowPositions(track, rows.slice(ia, ib + 1), extra).filter((x) => x >= s0 - 1e-6 && x <= s1 + 1e-6)
    yield
    // Work in 300 m pieces (one per slice), meshes of about 1500 m (draw calls)
    const SUB_M = 300
    const MESH_M = 1500
    // Runs by pass: 0 our own, 1 easing onto an earlier pass, 2 merged (not drawn); neighbouring runs share their end row
    const kindOf = (sAt: number) => (!legs.any ? 0 : merged(sAt) ? 2 : mergeAt(legs, track, sAt) > 0 ? 1 : 0)
    const acc = [0, 1].map(() => ({ base: newBuf(), over: newBuf(), from: NaN, to: NaN }))
    const emit = (kind: number) => {
      const a = acc[kind]
      if (!(a.to > a.from)) return
      routeTris += addMesh(a.base, kind === 1 ? mats.laterBase : mats.ourBase, 9000)
      // The lines (course edges, dashes, zebras) are under a pixel wide past a few km
      routeTris += addMesh(a.over, kind === 1 ? mats.laterOver : mats.ourOver, LINES_FAR_M * gd.drawDistance)
      acc[kind] = { base: newBuf(), over: newBuf(), from: NaN, to: NaN }
    }
    let start = 0
    while (start < allRows.length - 1) {
      let end = start
      while (end < allRows.length - 1 && allRows[end] - allRows[start] < SUB_M) end++
      const all = allRows.slice(start, end + 1)
      let run: number[] = []
      let kind = -1
      const flush = () => {
        if (run.length >= 2 && kind !== 2) {
          const a = acc[kind]
          addRoadStrips(a.base, a.over, track, run, kind === 1 ? joiningLook : ourLook)
          if (Number.isNaN(a.from)) a.from = run[0]
          a.to = run[run.length - 1]
          if (a.to - a.from >= MESH_M) emit(kind)
        }
      }
      for (const sAt of all) {
        const kk = kindOf(sAt)
        if (kk !== kind && run.length) {
          const last = run[run.length - 1]
          flush()
          run = [last]
        }
        kind = kk
        run.push(sAt)
      }
      flush()
      start = end
      yield
    }
    emit(0)
    emit(1)
    // Zebras on the painted side roads: white stripes laid on the ground over the paint
    if (sideZebras.length) sideRoadTris += addMesh(sideZebraBuf(sideZebras, groundY), mats.sideOver, 1500)
    // Side-road bridges: decks in geometry, the same asphalt; the painted approaches run onto their ends
    for (const r of myDecks) {
      const look: RoadLook = { half: r.spec.half, asphalt: new THREE.Color(r.spec.colour), edgeLines: false, dashes: r.spec.dashes, dashFreeStart: 4, dashFreeEnd: 4, noSkirt: () => true, dash: dashColour }
      const base = newBuf()
      const over = newBuf()
      addRoadStrips(base, over, r.track, rowPositions(r.track, roadRows(r.track, 0, r.track.n - 1, 16, 0.12)), look)
      sideRoadTris += addMesh(base, mats.sideBase, 3500)
      sideRoadTris += addMesh(over, mats.sideOver, 1500)
    }
  }
  phase('roads')
  yield

  // ---------- water: this chunk's part of each lake and of the near sea, its rivers ----------
  const banks: { x: number[]; z: number[]; level: number[]; half: number[] }[] = []
  let waterVerts = 0
  {
    const P: number[] = []
    const D: number[] = []
    const S: number[] = []
    const W: number[] = []
    // A river's downstream velocity (m/s, x-z) and, for still water, whether it may freeze at its edges
    const F: number[] = []
    // The water's colour class (water-colour.ts, water-palette.ts): one per lake or river
    const C: number[] = []
    const I: number[] = []
    // Glacier ice near the water (OSM ice in the loaded tiles, rings out to 10 km): km, null if none
    const iceKm = (x: number, z: number): number | null => {
      for (let r = 0; r <= 10000; r += 300) {
        const n = Math.max(1, Math.round((2 * Math.PI * r) / 300))
        for (let q = 0; q < n; q++) {
          const a = (q / n) * 2 * Math.PI
          if (env.tiles.groundAt(x + Math.cos(a) * r, z + Math.sin(a) * r) === GROUND_CODE.ice) return r / 1000
        }
      }
      return null
    }
    const classOf = (x: number, z: number, levelY: number, kind: WaterContext['kind'], areaKm2?: number): number => {
      if (kind === 'sea') return 0
      const [lng, lat] = env.proj.toLngLat(x, z)
      const alt = track.baseAlt + levelY
      const b = biomeAt(lng, lat, alt)
      const c = waterColour({ kind, altitudeM: alt, glacierKm: iceKm(x, z), rockClass: b.rockClass ?? null, biome: b.biome, dryness: b.dryness, areaKm2 })
      return Math.max(0, WATER_COLOUR_IDS.indexOf(c))
    }
    const depthAt = (x: number, z: number, level: number) => Math.max(0, level - (buildGrid?.heightAt(x, z) ?? demAt(x, z) ?? level - 6))
    // The sea near the route comes from its tile pieces, the rest from the far layer's coarse grid.
    // They split the plane by fixed cells (a cell is near or far, and belongs to the chunk owning
    // its middle), so no two sea surfaces ever overlap at the same height
    const cellMid = (v: number) => (Math.floor(v / SEA_CELL_M) + 0.5) * SEA_CELL_M
    const seaCellMine = (x: number, z: number) => {
      const cx = cellMid(x)
      const cz = cellMid(z)
      return field.at(cx, cz) < SEA_NEAR_M && owners.ownerAt(cx, cz) === k
    }
    // Our road is never under water: no surface over its strip where it runs at the water's level
    const offRoad = (x: number, z: number, level: number) => {
      const nr = index.distanceToLine(x, z, 8)
      return nr.i < 0 || nr.d >= 6 || track.y[nr.i] > level + 0.4
    }
    for (const w of waterBodies) {
      const shoreIdx = new ShoreIndex(w.shore)
      const wClass = classOf((w.minX + w.maxX) / 2, (w.minZ + w.maxZ) / 2, w.level, w.sea ? 'sea' : 'lake', ((w.maxX - w.minX) * (w.maxZ - w.minZ) * 0.6) / 1e6)
      // Winter ice at the edges of small lakes up in the mountains
      const freezes = !w.sea && track.baseAlt + w.level > ICE_ALT_M && Math.max(w.maxX - w.minX, w.maxZ - w.minZ) < ICE_LAKE_M ? 1 : 0
      for (let pi = 0; pi < w.pieces.length; pi++) {
        const rings = w.pieces[pi]
        // A piece's part already drawn by an earlier piece of the same body (tile buffers overlap) is left out
        const earlier = w.pieces.slice(0, pi)
        const keep = (x: number, z: number) => has(x, z) && offRoad(x, z, w.level)
        const ownTri = (x: number, z: number) => (w.sea ? seaCellMine(x, z) : owns(x, z))
        const covered = earlier.length ? (x: number, z: number) => earlier.some((r) => inWater(r, x, z)) : undefined
        const mesh = yield* waterMeshSteps(rings, { maxPoints: w.sea ? 1500 : 2500, keep, covered, ownTri })
        if (!mesh) continue
        const base = P.length / 3
        for (let q = 0; q < mesh.xz.length / 2; q++) {
          if (pause(q, 400)) yield
          const x = mesh.xz[2 * q]
          const z = mesh.xz[2 * q + 1]
          P.push(x, w.level, z)
          D.push(depthAt(x, z, w.level))
          S.push(w.sea ? 1 : 0)
          W.push(Math.min(60, shoreIdx.dist(x, z, 60)))
          F.push(0, 0, freezes)
          C.push(wClass)
        }
        for (const v of mesh.indices) I.push(base + v)
        yield
      }
    }
    // Rivers: a profile along the course from the lowest ground across the width, smoothed;
    // level across (both edges at the same height), never climbing the banks. Read in the
    // grown region, drawn on the chunk's own ground (the neighbour's profile matches at the join)
    for (const ww of data.waterways) {
      yield
      if (dryBed(ww, ww.points[0])) continue
      let run: Array<[number, number]> = []
      const flush = () => {
        if (run.length >= 2) ribbon(run, ww.width)
        run = []
      }
      const pts = ww.points
      for (let q = 0; q < pts.length; q++) {
        const [x, z] = pts[q]
        if (q > 0) {
          const [px, pz] = pts[q - 1]
          const steps = Math.ceil(Math.hypot(x - px, z - pz) / 10)
          for (let u = 1; u <= steps; u++) {
            const sx = px + ((x - px) * u) / steps
            const sz = pz + ((z - pz) * u) / steps
            const nr = index.distanceToLine(sx, sz, 12)
            // Rivers keep off our road, except under our bridges, and stop at a lake or the sea
            const inStill = waterBodies.some((w) => inBody(w, sx, sz))
            if (!has(sx, sz) || inStill || field.at(sx, sz) > 900 || (nr.d < 9 && stretchAt(stretches, track.s[Math.max(0, nr.i)], 'bridge', 6) === null)) flush()
            else run.push([sx, sz])
          }
        } else if (has(x, z) && field.at(x, z) <= 900 && index.distanceToLine(x, z, 12).d >= 9) run.push([x, z])
      }
      flush()
    }
    function ribbon(run: Array<[number, number]>, width: number) {
      const n = run.length
      const dist: number[] = [0]
      for (let q = 1; q < n; q++) dist.push(dist[q - 1] + Math.hypot(run[q][0] - run[q - 1][0], run[q][1] - run[q - 1][1]))
      const tangents = run.map((_p, q) => {
        const a = run[Math.max(0, q - 1)]
        const b = run[Math.min(n - 1, q + 1)]
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
        return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
      })
      const normals = tangents.map(([tx, tz]) => [-tz * (width / 2), tx * (width / 2)])
      const low = run.map(([x, z], q) => Math.min(groundY(x, z), groundY(x + normals[q][0], z + normals[q][1]), groundY(x - normals[q][0], z - normals[q][1])))
      const prof = smoothAlong(dist, low, 30).map((h, q) => Math.min(h, low[q] + 0.3))
      // (the slope over 300 m of the smoothed level: DEM steps in a gorge do not make white water)
      if (width >= 4) banks.push({ x: run.map(p => p[0]), z: run.map(p => p[1]), level: prof.map(y => y + .25), half: new Array<number>(n).fill(width / 2) })
      const flow = riverFlow(dist, prof)
      // Deeper in the middle, shallow at both banks (the shader's depth bands and bank foam)
      const midDepth = Math.min(5, width * 0.4)
      const mid = run[Math.floor(n / 2)]
      const rClass = classOf(mid[0], mid[1], prof[Math.floor(n / 2)], width >= 8 ? 'river' : 'stream')
      let prev = -1
      for (let q = 0; q < n; q++) {
        const [x, z] = run[q]
        const y = prof[q] + 0.25
        // Only the quads on this chunk's own ground (a ribbon across the join is cut there)
        const mine = q > 0 && owns((x + run[q - 1][0]) / 2, (z + run[q - 1][1]) / 2)
        const base = P.length / 3
        const [nx, nz] = normals[q]
        P.push(x + nx, y, z + nz, x, y, z, x - nx, y, z - nz)
        D.push(0, midDepth, 0)
        S.push(0, 0, 0)
        W.push(0, width / 2, 0)
        const vx = tangents[q][0] * flow[q]
        const vz = tangents[q][1] * flow[q]
        F.push(vx, vz, 0, vx, vz, 0, vx, vz, 0)
        C.push(rClass, rClass, rClass)
        if (mine && prev >= 0) I.push(prev, base, prev + 1, prev + 1, base, base + 1, prev + 1, base + 1, prev + 2, prev + 2, base + 1, base + 2)
        prev = base
      }
    }
    if (I.length) {
      const g = own(new THREE.BufferGeometry())
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
      g.setAttribute('wDepth', new THREE.Float32BufferAttribute(D, 1))
      g.setAttribute('wSea', new THREE.Float32BufferAttribute(S, 1))
      g.setAttribute('wShore', new THREE.Float32BufferAttribute(W, 1))
      g.setAttribute('wFlow', new THREE.Float32BufferAttribute(F, 3))
      g.setAttribute('wClass', new THREE.Float32BufferAttribute(C, 1))
      g.setIndex(I)
      g.computeBoundingSphere()
      const m = new THREE.Mesh(g, mats.water)
      m.frustumCulled = false
      m.userData.water = true
      m.userData.roadOk = true
      group.add(m)
      waterVerts = P.length / 3
    }
  }
  phase('water')
  yield

  // ---------- houses: OSM footprints on this chunk's ground, in the style of their region ----------
  const zoneAt = env.zoneAt
  const zoneCount = new Map<HouseZone, number>()
  // Churches: each place of worship takes its footprint (that building is not drawn as a house)
  const ringHas = (ring: Array<[number, number]>, x: number, z: number) => {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i]
      const [xj, zj] = ring[j]
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
    }
    return inside
  }
  const churchSites: Array<{ x: number; z: number; foot: (typeof data.buildings)[number] | null; landmark: LandmarkKind | null }> = []
  const churchFeet = new Set<(typeof data.buildings)[number]>()
  const churchWhy: string[] = []
  // Named places first (a church is only ever placed by name, so their order is unchanged), so a
  // named mosque or temple wins over a nameless point next to it; landmarks by distance to the road
  const landmarkAt: Array<{ x: number; z: number }> = []
  const byRoad = (a: { x: number; z: number }, b: { x: number; z: number }) => field.at(a.x, a.z) - field.at(b.x, b.z)
  for (const ch of [...data.churches.filter((c) => c.name), ...data.churches.filter((c) => !c.name).sort(byRoad)]) {
    yield
    churchWhy.push(`${ch.name || '?'} ${Math.round(field.at(ch.x, ch.z))} m`)
    if (field.at(ch.x, ch.z) > 1100) continue
    // A church where it fits, else the region's landmark (landmarks.ts: by name, or the region's
    // overwhelming faith), else nothing (the building stays a plain house)
    const chZone = zoneAt(ch.x, ch.z, groundY(ch.x, ch.z))
    const decided = churchFits(chZone) ? (isChurchName(ch.name) ? 'church' : null) : landmarkFor(chZone, ch.name)
    if (!decided) continue
    // Landmarks spaced out: a medina has a mosque every block, the ride shows one now and then
    // (a church where churches are not the norm counts as one of them, so it never crowds out the temples)
    const asLandmark = decided !== 'church' || !churchFits(chZone)
    if (asLandmark) {
      const gap = ch.name ? 400 : 700
      if (landmarkAt.length >= 4 || field.at(ch.x, ch.z) > 700 || landmarkAt.some((p) => Math.hypot(p.x - ch.x, p.z - ch.z) < gap)) continue
    }
    let foot: (typeof data.buildings)[number] | null = null
    let best = 30
    for (const b of data.buildings) {
      const [bx, bz] = b.ring[0]
      if (Math.abs(bx - ch.x) > 80 || Math.abs(bz - ch.z) > 80) continue
      if (ringHas(b.ring, ch.x, ch.z)) {
        foot = b
        break
      }
      let cx = 0
      let cz = 0
      for (const [x, z] of b.ring) { cx += x; cz += z }
      const dd = Math.hypot(cx / b.ring.length - ch.x, cz / b.ring.length - ch.z)
      if (dd < best) {
        best = dd
        foot = b
      }
    }
    if (foot && churchFeet.has(foot)) continue
    if (foot) churchFeet.add(foot)
    if (asLandmark) landmarkAt.push({ x: ch.x, z: ch.z })
    churchSites.push({ x: ch.x, z: ch.z, foot, landmark: decided === 'church' ? null : decided })
  }
  const houseTops: Array<{ x: number; z: number; top: number }> = []
  // What the chase camera must never sit in: houses, tree crowns, overpass slabs and gallery roofs
  const occluders = new CameraOccluders()
  const footprints: Array<{ x: number; z: number; r: number }> = []
  const occupiedProps: Array<{ x: number; z: number; r: number }> = []
  // Houses, churches, landmarks and farm pieces already standing, on a 40 m grid
  const standing = new Map<string, Rect[]>()
  const SG = 40
  const nearRects = (r: Rect) => {
    const reach = Math.max(r.w, r.d)
    const out: Rect[] = []
    for (let gx = Math.floor((r.cx - reach - 30) / SG); gx <= Math.floor((r.cx + reach + 30) / SG); gx++) {
      for (let gz = Math.floor((r.cz - reach - 30) / SG); gz <= Math.floor((r.cz + reach + 30) / SG); gz++) {
        const l = standing.get(`${gx}:${gz}`)
        if (l) out.push(...l)
      }
    }
    return out
  }
  const putStanding = (r: Rect) => {
    const gk = `${Math.floor(r.cx / SG)}:${Math.floor(r.cz / SG)}`
    const gl = standing.get(gk)
    if (gl) gl.push(r)
    else standing.set(gk, [r])
  }
  const inStandingBuilding = (x: number, z: number, pad = 0.6): boolean => {
    for (let gx = Math.floor((x - 35 - pad) / SG); gx <= Math.floor((x + 35 + pad) / SG); gx++) {
      for (let gz = Math.floor((z - 35 - pad) / SG); gz <= Math.floor((z + 35 + pad) / SG); gz++) {
        const l = standing.get(`${gx}:${gz}`)
        if (!l) continue
        for (const h of l) {
          const dx = x - h.cx
          const dz = z - h.cz
          const lx = Math.abs(dx * h.ux + dz * h.uz) - h.w / 2
          const lz = Math.abs(-dx * h.uz + dz * h.ux) - h.d / 2
          if (Math.max(lx, lz) < pad) return true
        }
      }
    }
    return false
  }
  // Houses near the road and the churches, for the living world (smoke, birds, laundry, flags)
  const houseSites: HouseSite[] = []
  const churchRects: Array<{ dials: Dial[]; rect: (typeof houseSites)[number]['rect'] }> = []
  let houseCount = 0
  let houseReachM = 1000
  let churchCount = 0
  const churchKm: string[] = []
  const setPieceKm: string[] = []
  const share = len / CAP_REF_M
  {
    const maxHouses = Math.max(1, Math.round(900 * gd.houseDensity * share))
    // Doors, windows and balconies on the houses this near the road
    const detailM = 350 * Math.min(1.5, Math.sqrt(gd.houseDensity))
    // Footprints as rectangles, a few hundred per slice (a town chunk has thousands)
    const rects: Array<{ b: (typeof data.buildings)[number]; rect: NonNullable<ReturnType<typeof minAreaRect>>; d: number; rank: number }> = []
    for (let i = 0; i < data.buildings.length; i++) {
      if (pause(i, 300)) yield
      const b = data.buildings[i]
      const rect = minAreaRect(b.ring)
      if (!rect) continue
      const d = field.at(rect.cx, rect.cz)
      if (d >= 1000) continue
      // An L, T or U footprint as two to four rectangles (the phone tiers near the road only, three at most)
      const parts = d < (lean ? 350 : 1000) ? footprintRects(b.ring, lean ? 3 : 4, rect) : [rect]
      for (const part of parts) rects.push({ b, rect: part, d, rank: frontageRank(part, d) })
    }
    const cand = rects.sort((a, b) => a.rank - b.rank || a.d - b.d).slice(0, maxHouses * 2)
    const cells = new Map<string, TriBuilder>()
    // Cells per chunk: a chunk join already splits a cell, so they are wider than the old whole-world ones
    // Frames and projecting sills are smaller than a pixel down the street.
    // Keep glass and shutters on every house, even when the trim is culled.
    const trimCells = new Map<string, TriBuilder>()
    const CELL = mats.integrated ? 330 : 1000
    let n = 0
    // How far out the houses are complete (the distant cities stand only beyond, city-far-scene.ts):
    // where the cap stopped, else as far as footprints were taken
    houseReachM = rects.length > cand.length ? (cand[cand.length - 1]?.d ?? 1000) : 1000
    // Reserve surveyed sites before house fitting. A buffered duplicate or a
    // neighbouring house nudged off the road must yield to the landmark.
    // Unmatched points still have to fit around the existing houses.
    const reserved: Array<{ rect: Rect; towerEnd: -1 | 1; landmark: LandmarkKind | null }> = []
    const reserve = (site: (typeof churchSites)[number]) => {
      const placed = placeChurch(site.foot?.ring ?? null, site.x, site.z, track, index)
      churchWhy.push(placed ? 'placed' : `not placed (foot ${site.foot ? site.foot.ring.length : 'none'})`)
      if (!placed) return
      const { towerEnd } = placed
      // Still in a carriageway's way (a side road, a bend, the eaves): pushed off it, else dropped,
      // and the review says so (a church that vanishes without a word is the bug to find)
      const near = index.nearest(placed.rect.cx, placed.rect.cz, 200)
      const pushed = pushChurchClear(placed.rect, footBlocked, near.i >= 0 ? { x: track.x[near.i], z: track.z[near.i] } : { x: placed.rect.cx - 1, z: placed.rect.cz })
      if (!pushed) {
        churchWhy.push(`dropped by the road-clearance rule: ${placed.rect.w.toFixed(1)}x${placed.rect.d.toFixed(1)} @${Math.round(placed.rect.cx)},${Math.round(placed.rect.cz)}`)
        return
      }
      const rect = clearOfHouses(pushed, nearRects(pushed))
      if (!rect || (rect !== pushed && footBlocked(rect))) {
        churchWhy.push(`dropped: overlapped a standing building @${Math.round(pushed.cx)},${Math.round(pushed.cz)}`)
        return
      }
      putStanding(rect)
      reserved.push({ rect, towerEnd, landmark: site.landmark })
    }
    const fallback: typeof churchSites = []
    for (const site of churchSites) {
      if (site.foot && ringHas(site.foot.ring, site.x, site.z)) reserve(site)
      else fallback.push(site)
    }
    for (const c of cand) {
      if (houseCount >= maxHouses) {
        houseReachM = c.d
        break
      }
      if (churchFeet.has(c.b)) continue
      if (pause(++n, 15)) yield
      // Never on the road: a house in a street narrower than our drawn road is nudged off it
      // (up to 3 m), and dropped only when that is not enough
      const nudged = nudgeOffRoad(c.rect, rectProbes, (x, z) => index.project(x, z, 12))
      if (!nudged) continue
      const clear = clearOfHouses(nudged, nearRects(nudged))
      if (!clear) continue
      // The road-clearance rule: not in a side road's carriageway either (a front may touch its edge)
      if (footBlocked(clear, houseClearanceHeight(c.b, clear.d))) continue
      c.rect = clear
      const probes = rectProbes(c.rect)
      const ground = probes.slice(0, 5).map(([x, z]) => groundY(x, z))
      const kind = houseKind(c.rect, c.b.levels)
      const zone = zoneAt(c.rect.cx, c.rect.cz, ground[4])
      const key = `${Math.floor(c.rect.cx / CELL)}:${Math.floor(c.rect.cz / CELL)}`
      let G = cells.get(key)
      if (!G) cells.set(key, (G = new TriBuilder()))
      const r = seeded(Math.round(c.rect.cx * 31 + c.rect.cz * 17))
      const out: HouseOut = {}
      const frames = (gd.houseFrames || c.d < 180) && c.d < detailM
      let trim: TriBuilder | undefined
      if (frames && mats.integrated) {
        const bin = Math.floor(c.rect.cx / 96) + ':' + Math.floor(c.rect.cz / 96)
        trim = trimCells.get(bin)
        if (!trim) trimCells.set(bin, (trim = new TriBuilder()))
      }
      if (addHouse(G, STYLES[zone], { roads: clearanceRule, rect: c.rect, levels: c.b.levels, kind, ground, height: c.b.height, rnd: r, details: c.d < detailM, frames, trim, out, streetGround: groundY, streetDist: c.d < 55 ? (x, z) => field.at(x, z) : undefined })) {
        houseCount++
        if (c.d < 350) houseSites.push({ rect: c.rect, zone, d: c.d, chimney: out.chimney, ridge: out.ridge })
        zoneCount.set(zone, (zoneCount.get(zone) ?? 0) + 1)
        houseTops.push({ x: c.rect.cx, z: c.rect.cz, top: c.b.levels * 2.8 + 5 })
        occluders.addRect(c.rect, Math.max(...ground) + c.b.levels * 2.8 + 6)
        footprints.push({ x: c.rect.cx, z: c.rect.cz, r: Math.max(c.rect.w, c.rect.d) * 0.6 + 2 })
        putStanding(c.rect)
      }
    }
    // Churches, into the same cell meshes: a tower above the roofs around
    for (const site of fallback) reserve(site)
    for (const { rect, towerEnd, landmark } of reserved) {
      const ground = rectProbes(rect).slice(0, 5).map(([x, z]) => groundY(x, z))
      let around = 0
      for (const h of houseTops) if (Math.abs(h.x - rect.cx) < 150 && Math.abs(h.z - rect.cz) < 150) around = Math.max(around, h.top)
      const zone = zoneAt(rect.cx, rect.cz, ground[4])
      const [lng, lat] = env.proj.toLngLat(rect.cx, rect.cz)
      const key = `${Math.floor(rect.cx / CELL)}:${Math.floor(rect.cz / CELL)}`
      let G = cells.get(key)
      if (!G) cells.set(key, (G = new TriBuilder()))
      if (landmark) {
        addLandmark(G, landmark, { rect, ground, rnd: seeded(Math.round(rect.cx * 13 + rect.cz)) })
        churchCount++
        // No flag pole here: a national flag pinned on a mosque or a shrine is a statement, not scenery
        churchKm.push(`${landmark} at km ${(track.s[Math.max(0, index.nearest(rect.cx, rect.cz, 1500).i)] / 1000).toFixed(2)} @${Math.round(rect.cx)},${Math.round(ground[4])},${Math.round(rect.cz)}`)
        footprints.push({ x: rect.cx, z: rect.cz, r: Math.max(rect.w, rect.d) * 0.7 + 2 })
        occluders.addRect(rect, Math.max(...ground) + 6)
        continue
      }
      const dials: Dial[] = []
      addChurch(G, churchStyleFor(zone, lng, lat), { rect, ground, towerH: towerHeight(around, rect.w * rect.d), rnd: seeded(Math.round(rect.cx * 13 + rect.cz)), details: true, towerEnd, dials })
      churchCount++
      churchRects.push({ rect, dials })
      churchKm.push(`${zone} at km ${(track.s[Math.max(0, index.nearest(rect.cx, rect.cz, 1500).i)] / 1000).toFixed(2)} ${Math.round(field.at(rect.cx, rect.cz))} m off`)
      footprints.push({ x: rect.cx, z: rect.cz, r: Math.max(rect.w, rect.d) * 0.7 + 2 })
      occluders.addRect(rect, Math.max(...ground) + 40)
    }
    // Rural set pieces by lone farmhouses near the road (set-pieces.ts): windpumps, barns and silos, yurts
    {
      const bio = chunkBiomeAt(env.proj, track.baseAlt)
      const sideOcc = roadOccupancy(side.roads)
      const clearAt = (x: number, z: number, r: number) => {
        if (index.distanceToLine(x, z, r + 14).d < r + 7) return false
        for (const [ox, oz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
          if (sideOcc(x + ox, z + oz) || data.groundAt(x + ox, z + oz) === GROUND_CODE.water) return false
        }
        return true
      }
      let pieces = 0
      for (const h of houseSites) {
        // Phone budget: 10 pieces a chunk on Low/Medium (~1.2k triangles), 24 above
        if (pieces >= (lean ? 10 : 24)) break
        const fam = h.zone
        if (fam !== 'outback' && fam !== 'africa-farm' && fam !== 'cape-dutch' && fam !== 'na-clapboard' && fam !== 'central-asia') continue
        // A lone house: no other within 70 m (a farm, not a village)
        const near = nearRects({ ...h.rect, w: 140, d: 140 })
        if (near.some((o) => o !== h.rect && Math.hypot(o.cx - h.rect.cx, o.cz - h.rect.cz) < 70)) continue
        const rnd = seeded(Math.round(h.rect.cx * 7 + h.rect.cz * 13) + 4049)
        const kinds = farmsteadPieces(fam, bio(h.rect.cx, h.rect.cz, groundY(h.rect.cx, h.rect.cz)), rnd)
        if (!kinds.length) continue
        // Behind the house, away from our road, then along its axis for each next piece
        const n = index.nearest(h.rect.cx, h.rect.cz, 400)
        let ax = n.i >= 0 ? h.rect.cx - track.x[n.i] : h.rect.ux
        let az = n.i >= 0 ? h.rect.cz - track.z[n.i] : h.rect.uz
        const L = Math.hypot(ax, az) || 1
        ax /= L
        az /= L
        let along = -14
        for (const kind of kinds) {
          const [pw, pd] = pieceSize(kind)
          const back = Math.max(h.rect.w, h.rect.d) / 2 + pd / 2 + 6 + rnd() * 8
          const x = h.rect.cx + ax * back - az * along
          const z = h.rect.cz + az * back + ax * along
          along += pw + 4
          const rect = { cx: x, cz: z, w: pw, d: pd, ux: h.rect.ux, uz: h.rect.uz }
          if (!clearAt(x, z, Math.max(pw, pd) / 2) || clearOfHouses(rect, nearRects(rect)) !== rect || blocked(x, z, Math.max(pw, pd) * 0.6, 8)) continue
          const ys = rectProbes(rect).slice(0, 5).map(([px, pz]) => groundY(px, pz))
          const key = `${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`
          let G = cells.get(key)
          if (!G) cells.set(key, (G = new TriBuilder()))
          addSetPiece(G, kind, { x, z, ux: h.rect.ux, uz: h.rect.uz, y0: Math.min(...ys), y1: Math.max(...ys), rnd })
          pieces++
          setPieceKm.push(`${kind} at km ${(track.s[Math.max(0, index.nearest(x, z, 1500).i)] / 1000).toFixed(2)} @${Math.round(x)},${Math.round(Math.min(...ys))},${Math.round(z)}`)
          footprints.push({ x, z, r: Math.max(pw, pd) * 0.6 + 2 })
          occluders.addRect(rect, Math.max(...ys) + (kind === 'silo' ? 18 : kind === 'windpump' ? 3 : 8))
          putStanding(rect)
        }
      }
    }
    let gardens = 0
    for (const site of houseSites) {
      if (gardens >= (lean ? 10 : 18)) break
      if (site.d > 42) continue
      if (pause(++n, 7)) yield
      const { cx, cz } = site.rect
      const batch = cells.get(`${Math.floor(cx / CELL)}:${Math.floor(cz / CELL)}`)
      if (!batch) continue
      const plot = addGarden(batch, site, {
        ground: groundY, edge: (x, z) => field.at(x, z), roads: clearanceRule, near: nearRects,
        allowed: (x, z) => owns(x, z) && data.groundAt(x, z) !== GROUND_CODE.water && !waterBodies.some(w => inBody(w, x, z)),
      })
      if (plot) {
        putStanding(plot)
        footprints.push({ x: plot.cx, z: plot.cz, r: plot.w / 2 })
        gardens++
      }
    }
    for (const batch of [cells, trimCells]) for (const G of batch.values()) {
      if (G.triangles === 0) continue
      const g = own(new THREE.BufferGeometry())
      g.setAttribute('position', new THREE.Float32BufferAttribute(G.p, 3))
      g.setAttribute('normal', new THREE.Float32BufferAttribute(G.n, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(G.c, 3))
      g.computeBoundingSphere()
      const mesh = new THREE.Mesh(g, mats.house)
      mesh.userData.kind = 'buildings'
      mesh.userData.sideSlack = HOUSE_SIDE_SLACK_M
      group.add(mesh)
      const c = g.boundingSphere!.center
      const trim = batch === trimCells
      mesh.userData.caster = !trim
      cull.push({ obj: mesh, cx: c.x, cz: c.z, far: trim ? 96 + g.boundingSphere!.radius : 5000 * gd.drawDistance })
    }
  }
  let barrierM = 0
  let osmHedgeCount = 0
  let osmTreeRow = 0
  let extrasStats: Record<string, number> = {}
  let snowWallM = 0
  let edgePosts = 0
  phase('houses')
  yield
  // Barriers on the drop side of our road (road-edge-scene.ts): by country, none on bridges,
  // in tunnels or across a side road's mouth
  {
    const kitCache = new Map<number, BarrierKit>()
    const seaParapetAt = (sAt: number, side: 1 | -1): boolean => {
      if (!seaShore) return false
      const c = trackAt(track, sAt)
      const [tx, tz] = tangentAt(track, sAt)
      const rx = -tz * side
      const rz = tx * side
      const sx = c.x + rx * 10
      const sz = c.z + rz * 10
      if (seaShore.dist(sx, sz, 46) >= 44) return false
      return c.y - groundY(c.x + rx * 9, c.z + rz * 9) > 0.65
    }
    const edges = buildRoadEdges({
      track, s0, s1, groundY,
      skip: (sAt) => stretchAt(stretches, sAt, 'bridge') !== null || stretchAt(stretches, sAt, 'tunnel') !== null || junctions.some((j) => Math.abs(j.s - sAt) < 16),
      force: seaShore ? seaParapetAt : undefined,
      clearance: clearanceRule,
      kitAt: (sAt) => {
        if (seaParapetAt(sAt, 1) || seaParapetAt(sAt, -1)) return 'coastal-wall'
        const key = Math.floor(sAt / 500)
        let kit = kitCache.get(key)
        if (!kit) {
          const c = trackAt(track, sAt)
          const [lng, lat] = env.proj.toLngLat(c.x, c.z)
          kit = barrierKit(biomeAt(lng, lat, track.baseAlt + c.y).country, track.baseAlt + c.y)
          kitCache.set(key, kit)
        }
        return kit
      },
    })
    if (edges.geometry) {
      const g = own(edges.geometry)
      const mesh = new THREE.Mesh(g, mats.house)
      mesh.userData.kind = 'barriers'
      mesh.userData.edge = true
      mesh.userData.caster = true
      group.add(mesh)
      const c = g.boundingSphere!.center
      cull.push({ obj: mesh, cx: c.x, cz: c.z, far: 3000 * gd.drawDistance })
    }
    barrierM = Math.round(edges.metres)
  }
  // Edge posts by country (roadmap #2): delineators on open roads, snow poles above 1,500 m; not
  // in villages, on bridges or in tunnels, nor across a junction. One instanced draw per kit
  {
    const towns = data.places.filter((p) => p.cls !== 'hamlet')
    const kitCache = new Map<number, ReturnType<typeof postKit>>()
    const plan = edgePostPlan({
      track, s0, s1, clearance: clearanceRule,
      skip: (sAt) => {
        if (stretchAt(stretches, sAt, 'bridge') !== null || stretchAt(stretches, sAt, 'tunnel') !== null || junctions.some((j) => Math.abs(j.s - sAt) < 20)) return true
        const c = trackAt(track, sAt)
        return towns.some((p) => Math.abs(p.x - c.x) < 450 && Math.abs(p.z - c.z) < 450)
      },
      kitAt: (sAt) => {
        const key = Math.floor(sAt / 500)
        let kit = kitCache.get(key)
        if (!kit) {
          const c = trackAt(track, sAt)
          const [lng, lat] = env.proj.toLngLat(c.x, c.z)
          kit = postKit(biomeAt(lng, lat, track.baseAlt + c.y).country, track.baseAlt + c.y)
          kitCache.set(key, kit)
        }
        return kit
      },
    })
    for (const [kit, mats4] of plan) {
      if (!mats4.length) continue
      const geo = own(postGeometry(kit))
      const mesh = new THREE.InstancedMesh(geo, mats.house, mats4.length)
      mesh.userData.kind = 'edge posts'
      mesh.userData.edge = true
      mats4.forEach((m, i) => mesh.setMatrixAt(i, m))
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.userData.kind = 'edge posts'
      group.add(mesh)
      const c = mesh.boundingSphere!.center
      cull.push({ obj: mesh, cx: c.x, cz: c.z, far: 1500 * gd.drawDistance })
      edgePosts += mats4.length
    }
  }
  // Snow walls (roadmap K7) where the road runs near or above the snow line of the season's month
  // (spring = May, the passes' opening): built once from May's snow line, shown in spring and winter
  {
    const hCache = new Map<number, number>()
    const walls = buildSnowWalls({
      track, s0, s1, groundY, seed: k * 977 + 13,
      skip: (sAt) => stretchAt(stretches, sAt, 'bridge') !== null || stretchAt(stretches, sAt, 'tunnel') !== null || junctions.some((j) => Math.abs(j.s - sAt) < 14),
      clearance: clearanceRule,
      heightAt: (sAt) => {
        const key = Math.floor(sAt / 200)
        let h = hCache.get(key)
        if (h === undefined) {
          const c = trackAt(track, key * 200 + 100)
          const [lng, lat] = env.proj.toLngLat(c.x, c.z)
          const alt = track.baseAlt + c.y
          h = snowWallHeight(alt, biomeAt(lng, lat, alt).snowLineM[SEASON_MONTH.spring])
          hCache.set(key, h)
        }
        return h
      },
    })
    if (walls.geometry) {
      const g = own(walls.geometry)
      const mesh = new THREE.Mesh(g, mats.house)
      mesh.userData.kind = 'snow walls'
      mesh.userData.edge = true
      group.add(mesh)
      const c = g.boundingSphere!.center
      cull.push({ obj: mesh, cx: c.x, cz: c.z, far: 3000 * gd.drawDistance })
      const show = () => { const se = env.season(); mesh.visible = se === 'spring' || se === 'winter' }
      show()
      repaints.push(show)
    }
    snowWallM = Math.round(walls.metres)
  }
  // OSM extras (extras-scene.ts): walls and fences, power lines, turbines, memorials, crosses,
  // fountains, ski lifts, km stones; only what OSM draws. When they come after this build,
  // world-scene adds them to the live chunk (addExtrasMeshes)
  const offExtrasBuilding = (x: number, z: number, r = 0.6) => !inStandingBuilding(x, z, r) && data.groundAt(x, z) !== GROUND_CODE.water && !waterBodies.some((w) => inBody(w, x, z))
  const waterLevelAt = (x: number, z: number): number | null => {
    for (const w of waterBodies) if (inBody(w, x, z)) return w.level
    if (seaShore && seaShore.dist(x, z, 65) < 65 && groundY(x, z) <= seaLevel + 0.8) return seaLevel
    return null
  }
  stepLabel.now = 'roadside structures'
  yield
  const extrasLoaded = !!env.extras && extrasCover(env.extras, s1)
  if (extrasLoaded) {
    stepLabel.now = 'roadside props'
    extrasStats = yield* extrasMeshSteps({ extras: env.extras!, toLngLat: (x, z) => env.proj.toLngLat(x, z), group, own, cull, toon, mat: mats.house, drawDistance: gd.drawDistance, groundY, owns, roadDist: (x, z) => field.at(x, z), lean, seed: k * 131 + 7, urban: urbanOrSea, waterLevelAt, blockedAt: (x, y, z) => clearanceRule.hit(x, y, z) !== null, offBuilding: offExtrasBuilding, occupiedOut: occupiedProps, countryAt: (x, z) => { const [lng, lat] = env.proj.toLngLat(x, z); return biomeAt(lng, lat, track.baseAlt).country } })
  }
  if (seaBodies.length > 0 && seaShore !== null) {
    let sbMinX = Infinity
    let sbMaxX = -Infinity
    let sbMinZ = Infinity
    let sbMaxZ = -Infinity
    for (const w of seaBodies) {
      sbMinX = Math.min(sbMinX, w.minX)
      sbMaxX = Math.max(sbMaxX, w.maxX)
      sbMinZ = Math.min(sbMinZ, w.minZ)
      sbMaxZ = Math.max(sbMaxZ, w.maxZ)
    }
    stepLabel.now = 'coastal boats'
    const seaBoats = yield* buildSeaBoatsSteps({
      bounds: { minX: sbMinX, minZ: sbMinZ, maxX: sbMaxX, maxZ: sbMaxZ },
      owns: (x, z) => owners.ownerAt(x, z) === k,
      roadDist: (x, z) => field.at(x, z),
      coast: {
        bounds: region.bounds,
        features: env.extras?.ofKind('pier', 'marina', 'breakwater', 'slipway') ?? [],
        toLngLat: (x, z) => env.proj.toLngLat(x, z),
        waterAt: (x, z) => seaBodies.some(w => inBody(w, x, z)) && groundY(x, z) <= seaLevel - .18 &&
          !inStandingBuilding(x, z, 10) ? seaLevel : null,
      },
      openSeaLevelAt: (x, z) => (seaBodies.some((w) => inBody(w, x, z)) && seaShore.dist(x, z, 65) >= 55 && groundY(x, z) <= seaLevel - 0.3 && !inStandingBuilding(x, z, 12)) ? seaLevel : null,
      blockedAt: (x, y, z) => clearanceRule.hit(x, y, z) !== null,
      lean,
      seed: env.seed + 31337,
    })
    if (seaBoats.geometry) {
      const g = own(seaBoats.geometry)
      const mesh = new THREE.Mesh(g, mats.house)
      mesh.userData.kind = 'sea boats'
      seaMotion(mesh)
      mesh.userData.caster = true
      group.add(mesh)
      const c = g.boundingSphere!.center
      cull.push({ obj: mesh, cx: c.x, cz: c.z, far: 3800 * gd.drawDistance })
    }
  }

  // ---------- other roads, roundabouts, town signs, fields, the living world ----------
  // Trees, fields and herds keep off side roads and rail beds
  const nearSide = roadOccupancy(side.roads)
  const nearRail = railLines.length ? railOccupancy(railLines) : null
  const nearRoad = nearRail ? (x: number, z: number) => nearSide(x, z) || nearRail(x, z) : nearSide
  const ctx: BuildCtx = {
    scene: group, data, track, index, field, groundY, own, chunks: cull, toon, low: lean, geo: gd, lookAt: env.lookAt, col: env.col,
    onRepaint: (fn) => repaints.push(fn), zoneAt, footprints, nearRoad, range: { s0, s1 }, owns, seed: env.seed + k * 7919, share, summits: env.summits,
    // Where on Earth (the fauna by region; review: ?w3dregion=southern-africa:savanna stands in)
    bedrockAt: (x, z) => rockAt(...env.proj.toLngLat(x, z)),
    biomeAt: chunkBiomeAt(env.proj, track.baseAlt),
    fieldCrop: env.fieldCrop,
    cropColours: env.cropColours,
    noMeadow: urbanOrSea,
    cropClearance: clearanceRule,
    awayFromBuilding: offExtrasBuilding,
    blocked,
    pierBlocked: (x, y0, y1, z, r) => clearanceRule.hitR(x, y0, y1, z, r) !== null,
    occluders,
    occupied: occupiedProps,
    paved: (x, z) => promenade(x, z, data.groundAt(x, z)),
  }
  // Avalanche galleries (OSM tunnel=avalanche_protector, extras-source.ts): open on the valley side, not a tube
  const galleryLines = () => (env.extras?.ofKind('avalanche_gallery') ?? []).flatMap((e) => (e.line ? [e.line] : []))
  const structs = buildStructures(ctx, myStretches, myDecks, 3.0, galleryLines())
  // Rock outcrops on steep/rocky terrain (high+) plus warm coastal boulders along sea shorelines (all tiers)
  const epicStats = { rocks: 0, tufts: 0 }
  if (gd.rocks || seaShore) epicStats.rocks = buildRocks(ctx, tm, seaShore, seaLevel).rocks
  if (gd.grassDensity > 0) epicStats.tufts = buildGrass(ctx).tufts
  stepLabel.now = 'rails'
  yield
  // Railways on this chunk's ground, and the level crossings on its stretch of our road
  const crossings = levelCrossings(track, index, railLines, stretches).filter((c) => c.s >= s0 && c.s < s1)
  const rails = yield* buildRailsSteps({
    group, own, toon, cull, track, index, lines: railLines, crossings, owns, groundY, drawDistance: gd.drawDistance, sleepers: !lean,
    sideRoads: paintedRoads.map((sr) => ({ track: sr.track, half: sr.spec.half })),
    roadY: (x, z) => { const n = index.distanceToLine(x, z, 12); return n.i >= 0 ? track.y[n.i] : null },
  })
  for (const sig of rails.signals) for (const ap of sig.approaches) occupiedProps.push({ x: ap.lx, z: ap.lz, r: 2.2 })
  stepLabel.now = 'roundabouts'
  yield
  const rings = buildRoundabouts(ctx, ringsHere)
  stepLabel.now = 'runs'
  yield
  const runs = yield* builtRunsAlongSteps(ctx)
  stepLabel.now = 'signs'
  yield
  const signs = buildTownSigns(ctx, runs)
  phase('extras')
  yield
  const fieldStats = yield* buildFieldsSteps(ctx)
  phase('fields')
  yield
  const life = yield* buildLifeSteps(ctx, { houses: houseSites, churches: churchRects, runs, rivers: banks })
  const lifeCull = life.chunks
  phase('life')
  yield

  // ---------- trees: species by region and altitude, on this chunk's ground, instanced per species ----------
  let treeCount = 0
  const speciesCount = new Map<Species, number>()
  const hedgeBins = new Map<number, number>()
  {
    // A density, not a count: a short route must not pack a whole route's trees into one village
    // (the rainforest's dense canopy: biome-look.ts treeBoost)
    const regionCells = new Map<number, TreeRegion>()
    const regionAt = (x: number, z: number): TreeRegion => {
      const key = (Math.floor(x / 2000) + 5000) * 10000 + (Math.floor(z / 2000) + 5000)
      let tr = regionCells.get(key)
      if (tr === undefined) {
        const [lng, lat] = env.proj.toLngLat(Math.floor(x / 2000) * 2000 + 1000, Math.floor(z / 2000) * 2000 + 1000)
        regionCells.set(key, (tr = onTenerife(lng, lat) ? 'canaries' : treeRegionOf(houseZone(lng, lat, 700), biomeAt(lng, lat, track.baseAlt), lat, track.baseAlt)))
      }
      return tr
    }
    const boostAt = trackAt(track, (s0 + s1) / 2)
    const scrubMid = scrubMix(regionAt(boostAt.x, boostAt.z)) !== null
    const target = Math.round((len / 1000) * 150 * gd.treeDensity * (env.lookAt(boostAt.x, boostAt.z).treeBoost ?? 1) * (scrubMid ? 1.65 : 1))
    type Tree = { x: number; y: number; z: number; s: number; r: number; k: number; sp: Species }
    const trees: Tree[] = []
    const clear = (sp: Species, sc: number) => crownClearR(SPECIES[sp].crownR, sc)
    const keepOdds = (code: number, scrub: boolean): number => {
      if (code === GROUND_CODE.wood) return 0.95
      if (code === GROUND_CODE.grass) return scrub ? 0.28 : 0.05
      if (code === GROUND_CODE.farmland || code === GROUND_CODE.residential) return scrub ? 0.09 : 0.03
      if (code === 0) return data.osmOk ? (scrub ? 0.16 : 0.015) : 0.25
      return 0
    }
    const offHouse = (x: number, z: number) => !inStandingBuilding(x, z, 1.0) && !footprints.some((f) => Math.abs(f.x - x) < f.r && Math.abs(f.z - z) < f.r)
    // 3 m spatial hash seeded with signs, crossing signals, OSM extras, terraces and spectators so trees never spawn on props or each other
    const OCC_CELL = 3
    const occGrid = new Map<number, Array<{ x: number; z: number; r: number }>>()
    const occKey = (gx: number, gz: number) => (gx + 500000) * 1000000 + gz + 500000
    const putOcc = (x: number, z: number, r: number) => {
      const k2 = occKey(Math.floor(x / OCC_CELL), Math.floor(z / OCC_CELL))
      const l = occGrid.get(k2)
      if (l) l.push({ x, z, r })
      else occGrid.set(k2, [{ x, z, r }])
    }
    for (const o of occupiedProps) putOcc(o.x, o.z, o.r)
    const tryClaimTree = (x: number, z: number, r: number): boolean => {
      const gx = Math.floor(x / OCC_CELL)
      const gz = Math.floor(z / OCC_CELL)
      const reach = Math.max(1, Math.ceil((r + 2.5) / OCC_CELL))
      for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
        const l = occGrid.get(occKey(gx + a, gz + b))
        if (!l) continue
        for (const o of l) if ((o.x - x) * (o.x - x) + (o.z - z) * (o.z - z) < (o.r + r) * (o.r + r)) return false
      }
      putOcc(x, z, r)
      return true
    }
    // The biome's density on open ground (biome-look.ts treeShare: sparse desert shrubs and
    // acacias, none in the Atacama); OSM woods (oases) stay. A hash, not the seeded stream:
    // elsewhere every tree keeps its place
    // On the prairie trees stand only along the creeks and draws (any waterway within 40 m)
    let creeks: ShoreIndex | null | undefined
    const offCreek = (x: number, z: number) => {
      if (!riparianOnly(regionAt(x, z))) return false
      if (creeks === undefined) {
        const segs: Array<readonly [[number, number], [number, number]]> = []
        for (const ww of data.waterways) for (let q = 1; q < ww.points.length; q++) segs.push([[ww.points[q - 1][0], ww.points[q - 1][1]], [ww.points[q][0], ww.points[q][1]]])
        creeks = segs.length ? new ShoreIndex(segs, 10, 40) : null
      }
      return !creeks || creeks.dist(x, z, 40) >= 40
    }
    const thinned = (x: number, z: number) => {
      if (offCreek(x, z)) return true
      const share = env.lookAt(x, z).treeShare ?? 1
      return share < 1 && Math.abs(Math.sin(x * 0.1731 + z * 0.2917) * 43758.5453) % 1 > share
    }
    for (let tries = 0; tries < target * 14 && trees.length < target; tries++) {
      if (pause(tries, 1500)) yield
      const s = s0 + rand() * len
      const sd = rand() < 0.5 ? -1 : 1
      const off = 8 + Math.pow(rand(), 1.6) * 700
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const x = p.x - tz * off * sd
      const z = p.z + tx * off * sd
      if (!owns(x, z)) continue
      const region2 = regionAt(x, z)
      const scrubby = scrubMix(region2) !== null
      const code = groundAt(x, z)
      if (rand() > keepOdds(code, scrubby)) continue
      if (code !== GROUND_CODE.wood && thinned(x, z)) continue
      if (index.nearest(x, z, 10).i >= 0 || nearRoad(x, z)) continue
      const y = groundY(x, z)
      const alt = track.baseAlt + y
      if (alt > 2100 - rand() * 150) continue
      const e = 3
      const dx = (groundY(x + e, z) - groundY(x - e, z)) / (2 * e)
      const dz = (groundY(x, z + e) - groundY(x, z - e)) / (2 * e)
      if (1 / Math.hypot(dx, 1, dz) < 0.78) continue
      if (footprints.length && !offHouse(x, z)) continue
      // OpenMapTiles carries no leaf_type: the Copernicus forest type says needles or leaves where
      // it knows (forest-source.ts), else the region and the altitude band choose
      const setting = code !== GROUND_CODE.wood && scrubby ? 'scrub' : 'forest'
      const sp = pickSpecies(region2, alt, rand(), setting, setting === 'forest' ? env.forestLeafAt?.(x, z) : undefined)
      const sc = (0.75 + rand() * 0.6) * (code === GROUND_CODE.wood ? canopyScale(x, z) : 1)
      // No crown over our road or its shoulder, and no trunk inside a placed prop or another tree
      if (index.distanceToLine(x, z, 20).d < clear(sp, sc)) continue
      if (!tryClaimTree(x, z, 0.9)) continue
      trees.push({ x, y: y - 0.3, z, s: sc, r: rand() * 6.28, k: rand(), sp })
    }
    /** A verge spot at `off` metres beside the route at s, or null where nothing may stand */
    const vergeAt = (s: number, sd: number, off: number, sp: Species, sc: number): { x: number; y: number; z: number } | null => {
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const x = p.x - tz * off * sd
      const z = p.z + tx * off * sd
      if (!owns(x, z)) return null
      const code = groundAt(x, z)
      if (code === GROUND_CODE.water || code === BUILDING_CODE || code === GROUND_CODE.rock || code === GROUND_CODE.wood) return null
      if (index.distanceToLine(x, z, 20).d < clear(sp, sc) || nearRoad(x, z)) return null
      if (footprints.length && !offHouse(x, z)) return null
      const y = groundY(x, z)
      if (track.baseAlt + y > 1900) return null
      return { x, y: y - 0.3, z }
    }
    // Single trees along the verges, outside the woods, where the eye is
    const midP = trackAt(track, (s0 + s1) / 2)
    const roadside = Math.round(320 * gd.treeDensity * share * (env.lookAt(midP.x, midP.z).treeShare ?? 1))
    let placed = 0
    for (let tries = 0; tries < roadside * 6 && placed < roadside; tries++) {
      const s = s0 + rand() * len
      const sd = rand() < 0.5 ? -1 : 1
      const p = trackAt(track, s)
      const sp = pickSpecies(regionAt(p.x, p.z), track.baseAlt + p.y, rand(), 'roadside')
      // Bias the first candidates toward the near verge. Keep the existing
      // tree count and all footprint, crown, water and road checks.
      const sc = 0.77 + rand() * 0.56
      const extra = rand()
      const v = vergeAt(s, sd, clear(sp, sc) + extra * extra * 23, sp, sc)
      if (!v || offCreek(v.x, v.z) || !tryClaimTree(v.x, v.z, 1.05)) continue
      trees.push({ ...v, s: sc, r: rand() * 6.28, k: rand(), sp })
      placed++
    }
    yield
    // Single trees along the side roads we pass (not paths, not bridges): the same roadside mix, a
    // little sparser than our own verges. Its own hash stream so no other tree moves; the
    // road-clearance pass below still drops any that would block a carriageway
    const sideCap = Math.round(210 * gd.treeDensity * share)
    let sideN = 0
    for (const sr of paintedRoads) {
      if (sideN >= sideCap) break
      if (PATH_CLASS.test(sr.cls)) continue
      const tr = sr.track
      for (let u = 12 + (sr.id % 7) * 5; u < tr.total && sideN < sideCap; u += 38) {
        const h = Math.abs(Math.sin((sr.id * 131 + u) * 12.9898) * 43758.5453) % 1
        if (h > 0.55) continue
        const h2 = Math.abs(Math.sin((sr.id * 71 + u) * 78.233) * 43758.5453) % 1
        const sd = h2 < 0.5 ? -1 : 1
        const q = trackAt(tr, u)
        if (!owns(q.x, q.z) || field.at(q.x, q.z) > 700) continue
        const sp = pickSpecies(regionAt(q.x, q.z), track.baseAlt + q.y, h2, 'roadside')
        const sc = 0.9 + h * 0.6
        const [tx, tz] = tangentAt(tr, u)
        const off = sr.spec.half + clear(sp, sc) + 0.8 + h2 * 5
        const x = q.x - tz * off * sd
        const z = q.z + tx * off * sd
        if (!owns(x, z) || thinned(x, z)) continue
        const code = groundAt(x, z)
        if (code === GROUND_CODE.water || code === BUILDING_CODE || code === GROUND_CODE.rock || code === GROUND_CODE.wood) continue
        if (index.distanceToLine(x, z, 20).d < clear(sp, sc) || (nearRail && nearRail(x, z))) continue
        if (footprints.length && !offHouse(x, z)) continue
        const y = groundY(x, z)
        if (track.baseAlt + y > 1900) continue
        // Its whole crown, top to bottom, stays off every carriageway (a road on an embankment or
        // a ramp above the verge included)
        if (clearanceRule.hitR(x, y - 0.3, y + SPECIES[sp].height * sc, z, SPECIES[sp].crownR * sc * 1.1) !== null) continue
        if (!tryClaimTree(x, z, 1.05)) continue
        trees.push({ x, y: y - 0.3, z, s: sc, r: h * 6.28, k: h2, sp })
        sideN++
      }
    }
    yield
    // Rows along the road: Lombardy and Flanders poplars, Flemish pollarded willows
    const rowCap = Math.round(260 * gd.treeDensity * share)
    let rowN = 0
    for (let s = s0 + 150; s < s1 && rowN < rowCap;) {
      const p = trackAt(track, s)
      const rows = treeRows(regionAt(p.x, p.z))
      if (!rows.length || rand() > 0.4) {
        s += 250
        continue
      }
      const row = rows[Math.floor(rand() * rows.length)]
      const rowLen = 120 + rand() * 260
      const sd = rand() < 0.5 ? -1 : 1
      const sc = 0.9 + rand() * 0.2
      const off = clear(row.species, sc) + 1 + rand() * 3
      for (let u = s; u < Math.min(track.total, s + rowLen) && rowN < rowCap; u += row.spacingM) {
        const t = sc * (0.95 + rand() * 0.1)
        const v = vergeAt(u, sd, off, row.species, t)
        if (!v || thinned(v.x, v.z) || !tryClaimTree(v.x, v.z, 1.0)) continue
        trees.push({ ...v, s: t, r: rand() * 6.28, k: rand(), sp: row.species })
        rowN++
      }
      s += rowLen + 150 + rand() * 450
    }
    yield
    // Tree rows where OSM draws them (extras: natural=tree_row): plane-tree avenues, poplar rows
    for (const e of env.extras?.ofKind('tree_row') ?? []) {
      if (!e.line) continue
      const sp: Species = /populus/i.test(e.tags.genus ?? e.tags.species ?? '') ? 'poplar' : 'chestnut'
      for (let i = 0; i + 1 < e.line.length; i++) {
        const [ax, az] = e.line[i]
        const [bx, bz] = e.line[i + 1]
        const L = Math.hypot(bx - ax, bz - az)
        for (let u = 4; u < L; u += 9) {
          const x = ax + ((bx - ax) * u) / L
          const z = az + ((bz - az) * u) / L
          if (!owns(x, z) || field.at(x, z) > 900) continue
          const sc = 0.95 + rand() * 0.25
          if (index.distanceToLine(x, z, 20).d < clear(sp, sc) || nearRoad(x, z)) continue
          if (footprints.length && !offHouse(x, z)) continue
          if (!tryClaimTree(x, z, 1.0)) continue
          trees.push({ x, y: groundY(x, z) - 0.2, z, s: sc, r: rand() * 6.28, k: rand(), sp })
          osmTreeRow++
        }
      }
    }
    // Hedgerow bocage on the field and meadow edges (Brittany, Normandy): long clumps turned along the
    // edge, an oak standard every few dozen metres
    const hedgeCap = Math.round(1400 * gd.treeDensity * share)
    let hedges = 0
    const hedgeCells = new Set<number>()
    // Where OSM draws hedges (extras-source.ts) they stand there, and only there (roadmap audit
    // #4: no more a hedge on every farmland edge); otherwise the bocage regions' field edges
    const osmHedges = (env.extras?.ofKind('hedge') ?? []).filter((e) => e.line && e.line.some(([x, z]) => owns(x, z) && field.at(x, z) < 700))
    const OPEN = { minX: -Infinity, minZ: -Infinity, maxX: Infinity, maxZ: Infinity }
    const edgeSets: Array<{ ring: Array<[number, number]>; closed: boolean; clip: { minX: number; minZ: number; maxX: number; maxZ: number } }> = osmHedges.length
      ? osmHedges.map((e) => ({ ring: e.line!, closed: false, clip: OPEN }))
      : [...data.fields, ...data.meadows].filter((f) => f.kind === 'farmland' && f.ring.length >= 3 && field.at(f.ring[0][0], f.ring[0][1]) <= 2500 && hasBocage(regionAt(f.ring[0][0], f.ring[0][1]))).map((f) => ({ ring: f.ring, closed: true, clip: f.clip }))
    osmHedgeCount = osmHedges.length
    for (const f of edgeSets) {
      if (hedges >= hedgeCap) break
      const c = f.clip
      for (let i = 0; i < (f.closed ? f.ring.length : f.ring.length - 1) && hedges < hedgeCap; i++) {
        const [ax, az] = f.ring[i]
        const [bx, bz] = f.ring[(i + 1) % f.ring.length]
        const L = Math.hypot(bx - ax, bz - az)
        if (L < 6) continue
        const yaw = Math.atan2(-(bz - az), bx - ax)
        for (let u = 1.7; u < L && hedges < hedgeCap; u += 3.4) {
          const x = ax + ((bx - ax) * u) / L
          const z = az + ((bz - az) * u) / L
          if (x < c.minX || x >= c.maxX || z < c.minZ || z >= c.maxZ) continue
          // Two fields share an edge: one hedge
          const key = (Math.round(x / 3) + 50000) * 100000 + (Math.round(z / 3) + 50000)
          if (hedgeCells.has(key)) continue
          hedgeCells.add(key)
          if (field.at(x, z) > 600 || !owns(x, z)) continue
          const code = groundAt(x, z)
          if (code === GROUND_CODE.water || code === BUILDING_CODE) continue
          const standard = rand() < 0.16
          const sp: Species = standard ? (rand() < 0.75 ? 'oak' : 'chestnut') : 'hedge'
          const sc = standard ? 0.8 + rand() * 0.3 : 1.05 + rand() * 0.45
          if (index.distanceToLine(x, z, 20).d < clear(sp, sc) || nearRoad(x, z)) continue
          if (footprints.length && !offHouse(x, z)) continue
          if (!tryClaimTree(x, z, standard ? 0.9 : 0.45)) continue
          trees.push({ x, y: groundY(x, z) - 0.2, z, s: sc, r: standard ? rand() * 6.28 : yaw + (rand() - 0.5) * 0.2, k: rand(), sp })
          hedges++
        }
      }
    }
    yield
    // The road-clearance rule: no trunk, and no crown lower than head height, in a carriageway's way
    // (hedges and tree rows included; the crowns of tall trees may arch over a road)
    const keepLow = churchSightlines(data.churches)
    for (let i = trees.length - 1; i >= 0; i--) {
      const t = trees[i]
      const info = SPECIES[t.sp]
      const top = info.height * t.s
      // A crown whose lowest boughs sit over head height clears a level road with its trunk alone,
      // while its full crown envelope is checked above 4.25 m so a downslope tree never pokes through an upper hairpin road
      const r = !CONE_CROWNS.has(t.sp) && top * 0.33 > 4.4 ? 0.5 : info.crownR * t.s * 1.25
      if (
        (top > 2.5 && t.y + track.baseAlt > 1600 && bareVentoux(...env.proj.toLngLat(t.x, t.z), t.y + track.baseAlt)) ||
        (top > 2.5 && keepLow?.(t.x, t.z, field.at(t.x, t.z))) ||
        clearanceRule.hitR(t.x, t.y, t.y + Math.min(top, 4.25), t.z, r + 0.25) !== null ||
        (top > 4.25 && clearanceRule.hitR(t.x, t.y + 4.25, t.y + top * 1.1, t.z, info.crownR * t.s * 1.3 + 0.3) !== null)
      ) {
        trees.splice(i, 1)
      }
    }
    // Shade pools under the crowns and at the walls (baked-ao.ts)
    if (terrainAO) {
      const discs: Array<[number, number, number, number] | [number, number, number, number, number]> = []
      for (const t of trees) {
        const info = SPECIES[t.sp]
        if (info.height >= 2) discs.push([t.x, t.z, info.crownR * t.s * 1.45, info.height >= 6 ? 0.60 : 0.40])
      }
      for (const f of footprints) discs.push([f.x, f.z, f.r + 4.8, 0.56, Math.max(0, f.r - 0.6)])
      yield* discAOSteps(terrainAO, discs)
    }
    treeCount = trees.length
    for (const t of trees) {
      speciesCount.set(t.sp, (speciesCount.get(t.sp) ?? 0) + 1)
      const info = SPECIES[t.sp]
      if (info.height >= 3) occluders.add(t.x, t.z, info.crownR * t.s, t.y + info.height * t.s * 1.2)
      if (env.review && t.sp === 'hedge') {
        const nn = index.nearest(t.x, t.z, 700)
        if (nn.i >= 0) {
          const b = Math.round(track.s[nn.i] / 100) / 10
          hedgeBins.set(b, (hedgeBins.get(b) ?? 0) + 1)
        }
      }
    }
    const CELL = 520
    const M = new THREE.Matrix4()
    const Qr = new THREE.Quaternion()
    const UPV = new THREE.Vector3(0, 1, 0)
    // A second stable number per tree for the season's shares (blossom, bare)
    const shareOf = (t: Tree) => (t.k * 7.31 + t.r * 0.37) % 1
    // Colours and bare limbs come from the season table, per species, and are repainted live
    const paintTree = (t: Tree): { c: THREE.Color; bare: number } => {
      const season = env.season()
      const lk = env.treeLookAt ? env.treeLookAt(t.x, t.z, t.y + track.baseAlt, t.sp) : treeLook(env.lookAt(t.x, t.z), season, t.sp)
      const h = shareOf(t)
      if (h < lk.bareShare) return { c: env.col(pickOf(lk.bare, t.k)), bare: 1 }
      if (t.y + track.baseAlt < 1100 && 1 - h < lk.blossomShare) return { c: env.col(pickOf(lk.blossom, (t.k * 100) % 1)), bare: 0 }
      return { c: env.col(pickOf(lk.colours, (t.k * 3) % 1)), bare: 0 }
    }
    const cells = new Map<string, Tree[]>()
    for (const t of trees) {
      const key = `${t.sp}:${Math.floor(t.x / CELL)}:${Math.floor(t.z / CELL)}`
      let a = cells.get(key)
      if (!a) cells.set(key, (a = []))
      a.push(t)
    }
    // Keep sparse stands together. Split dense stands only where a nearby
    // tree would otherwise pull an entire hillside into the shadow pass.
    function* stands() {
      for (const items of cells.values()) {
        if (!mats.integrated || items.length < 72) {
          yield items
          continue
        }
        const groups = new Map<number, Tree[]>()
        for (const t of items) {
          const key = Math.floor(t.x / 174) * 65536 + Math.floor(t.z / 174)
          const block = groups.get(key)
          if (block) block.push(t)
          else groups.set(key, [t])
        }
        yield* groups.values()
      }
    }
    let builtTrees = 0
    for (const items of stands()) {
      if (builtTrees >= 100) {
        yield
        builtTrees = 0
      }
      builtTrees += items.length
      const sp = items[0].sp
      const geoS = mats.species(sp)
      // Its own geometry (shared vertex buffers) for the per-tree bare attribute
      const g = own(new THREE.BufferGeometry())
      for (const [name, a] of Object.entries(geoS.attributes)) g.setAttribute(name, a)
      const bare = new THREE.InstancedBufferAttribute(new Float32Array(items.length), 1)
      g.setAttribute('aBare', bare)
      const m = new THREE.InstancedMesh(g, mats.tree, items.length)
      m.userData.kind = 'trees'
      own(m)
      m.customDepthMaterial = mats.treeDepth
      items.forEach((t, i) => {
        M.compose(new THREE.Vector3(t.x, t.y, t.z), Qr.setFromAxisAngle(UPV, t.r), new THREE.Vector3(t.s, t.s * (0.9 + t.k * 0.3), t.s))
        m.setMatrixAt(i, M)
        m.setColorAt(i, env.col('#ffffff'))
      })
      // three r15x+: bounds from the instances, so frustum culling per chunk works
      m.computeBoundingSphere()
      m.userData.caster = SPECIES[sp].height >= 3
      group.add(m)
      const c = m.boundingSphere!.center
      // Low scrub and hedges vanish into the far ground sooner
      // A shared low mesh per species. Only the bare attribute belongs
      // to the batch. Keep the same instances, colour and culling bounds.
      const far = (SPECIES[sp].height < 3 ? 1800 : 2600) * gd.drawDistance
      const cell: Chunk = { obj: m, cx: c.x, cz: c.z, far }
      if (mats.silhouette && geoS.getAttribute('position').count > 180) {
        const low = own(new THREE.BufferGeometry())
        for (const [name, a] of Object.entries(mats.silhouette(sp).attributes)) low.setAttribute(name, a)
        low.setAttribute('aBare', bare)
        // Long, narrow stands often follow the road. A sphere around the
        // stand would keep every crown at full detail across the valley.
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
        for (const t of items) {
          x0 = Math.min(x0, t.x)
          z0 = Math.min(z0, t.z)
          x1 = Math.max(x1, t.x)
          z1 = Math.max(z1, t.z)
        }
        const reach = (mats.integrated ? 118 : 155) * gd.drawDistance
        const transition = treeTransition(m, low, Math.max(100, reach - 12), Math.max(150, reach + 38))
        cell.lod = (_, x, z) => {
          const dx = Math.max(0, x0 - x, x - x1)
          const dz = Math.max(0, z0 - z, z - z1)
          transition(Math.sqrt(dx * dx + dz * dz))
        }
      } else {
        g.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array([1]), 1, false, items.length))
      }
      cull.push(cell)
      repaints.push(() => {
        items.forEach((t, i) => {
          const p = paintTree(t)
          m.setColorAt(i, p.c)
          bare.setX(i, p.bare)
        })
        m.instanceColor!.needsUpdate = true
        bare.needsUpdate = true
      })
    }
  }
  phase('trees')
  yield
  // The cars' runs on its side roads (worked out here, in slices, not when the chunk goes live)
  for (let i = 0; i < side.roads.length; i++) {
    carRunOf(side.roads[i], index)
    if (pause(i + 1, 25)) yield
  }
  phase('carRuns')

  // ---------- paint it for the season shown now ----------
  for (const f of firstPaint) yield* f()
  const stepped = new Set(firstPaint.length ? [repaints[0]] : [])
  for (let i = 0; i < repaints.length; i++) {
    if (!stepped.has(repaints[i])) repaints[i]()
    if (pause(i + 1, 8)) yield
  }
  phase('repaint')

  // Sign geometry and the like are made by the builders with their own materials: those carry
  // the sign texture, which goes with the chunk
  group.traverse((o) => {
    const m = (o as THREE.Mesh).material
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
      for (const v of Object.values(mat as unknown as Record<string, unknown>)) if (v instanceof THREE.Texture && !disposables.includes(v)) disposables.push(v)
    }
  })
  const entries = signs.filter((x) => x.kind === 'entry').map((x) => ({ s: x.s, name: x.name }))
  const review: ChunkReview | null = env.review ? {
    signs,
    rings,
    churches: churchKm,
    setPieces: setPieceKm,
    barriers: barrierM,
    snowWalls: snowWallM,
    edgePosts,
    extras: { ...extrasStats, 'osm hedges': osmHedgeCount, 'tree-row trees': osmTreeRow },
    epic: epicStats,
    churchWhy,
    mouths: paint.mouths.filter((m) => m.s >= s0 && m.s < s1),
    junctions: junctions.filter((j) => j.s >= s0 && j.s < s1),
    paint: { ...paintAtlas.pages, atlas: `${paintAtlas.atlasW}x${paintAtlas.atlasH}`, mb: +(paintAtlas.bytes / 1048576).toFixed(2), ms: Math.round(paintMs) },
    life,
    fields: fieldStats,
    hedges: hedgeBins,
    floating: () => {
      const out: string[] = []
      let n = 0
      let total = 0
      for (const r of side.roads) {
        if (r.bridge) continue
        const t = r.track
        for (let i = 0; i < t.n; i += 2) {
          const [tx, tz] = tangentAt(t, t.s[i])
          for (const sg of [-1, 1]) {
            const o = r.spec.half + 2.1
            const x = t.x[i] + tz * o * sg
            const z = t.z[i] - tx * o * sg
            if (!owns(x, z)) continue
            const h = grid?.heightAt(x, z) ?? null
            if (h === null) continue
            total++
            if (t.y[i] - h > 0.8) {
              n++
              if (out.length < 12) {
                const nn = index.nearest(x, z, 3000)
                out.push(`${r.cls} drop ${(t.y[i] - h).toFixed(1)} m at km ${nn.i >= 0 ? (track.s[nn.i] / 1000).toFixed(2) : '?'} ${Math.round(nn.d)} m off`)
              }
            }
          }
        }
      }
      return [`${n} of ${total}`, ...out]
    },
  } : null
  // The net under the rule: whatever still stands in a carriageway's way is dropped and counted
  // (dev and e2e read the count: it must stay 0)
  const clearance = yield* sweepClearanceSteps(group, clearanceRule)
  const mergeClearance = (r: SweepResult) => {
    clearance.checked += r.checked
    clearance.count += r.count
    clearance.dropped += r.dropped
    clearance.violations.push(...r.violations)
  }
  const gpuBytes = gpuBytesOf(group)
  phase('finish')
  // The saddles our road crosses (within 80 m) and the peaks it tops (within 60 m) get a sign
  const roadPeaks: ChunkContent['roadPeaks'] = []
  for (const pk of data.peaks) {
    if (!pk.name) continue
    const n = index.nearest(pk.x, pk.z, 200)
    if (n.i < 0) continue
    const d = Math.hypot(track.x[n.i] - pk.x, track.z[n.i] - pk.z)
    if (d > (pk.cls === 'saddle' ? 80 : 60)) continue
    // Multilingual names ('Passo dello Stelvio - Stilfser Joch'): the first, as the sign on the road has it
    roadPeaks.push({ s: track.s[n.i], name: pk.name.split(' - ')[0].split(' / ')[0].trim(), ele: pk.ele, kind: pk.cls === 'saddle' ? 'col' : 'summit' })
  }
  // The place's sound along our stretch: houses, water, pasture, woods (the ambient sound reads it)
  const riverSegs2: Array<readonly [[number, number], [number, number]]> = []
  for (const ww of data.waterways) {
    if (dryBed(ww, ww.points[0])) continue
    for (let q = 1; q < ww.points.length; q++) riverSegs2.push([[ww.points[q - 1][0], ww.points[q - 1][1]], [ww.points[q][0], ww.points[q][1]]])
  }
  const riverSound = riverSegs2.length ? new ShoreIndex(riverSegs2, 10, 40) : null
  const soundscape = bakeSoundscape(s0, s1, {
    at: (s) => {
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      return { x: p.x, z: p.z, nx: tz, nz: -tx }
    },
    builtUp: builtUpAt,
    shoreDist: (x, z, r) => (waterBodies.length ? shoreAll.dist(x, z, r) : Infinity),
    seaDist: (x, z, r) => (seaShore ? seaShore.dist(x, z, r) : Infinity),
    riverDist: (x, z, r) => (riverSound ? riverSound.dist(x, z, r) : Infinity),
    ground: (x, z) => groundAt(x, z),
  })
  return {
    k,
    pavement: (x, z, y) => {
      let best: number | undefined
      for (const deck of decks) {
        const h = deck(x, z, y)
        if (h !== undefined && (best === undefined || Math.abs(h - y) < Math.abs(best - y))) best = h
      }
      return best
    },
    clearance,
    soundscape,
    roadPeaks,
    range,
    tiles: tilesList,
    group,
    cull,
    lifeCull,
    meadow: life.meadow,
    repaints,
    occluders,
    grid,
    owns,
    sideRoads: side.roads,
    decks: myDecks,
    entries,
    mapTiles,
    houses: houseCount,
    houseReachM,
    churches: churchCount,
    trees: treeCount,
    zoneCount,
    species: speciesCount,
    gpuBytes,
    roadTris: { route: routeTris, decks: sideRoadTris },
    stretches: myStretches,
    zebras: { route: routeZebras, side: sideZebras.length },
    lateZebras: answer === LATE ? (nodes) => {
      const late = zebraSites(nodes.map((c) => { const [x, z] = env.proj.toLocal(c.lng, c.lat); return { x, z } }), track, index, paintedRoads.map((r) => ({ track: r.track, half: r.spec.half })))
      const rz = late.filter((z): z is Extract<ZebraSite, { on: 'route' }> => z.on === 'route').map((z) => canonicalS(legs, track, z.s, 1).s).filter((zs) => zs >= s0 && zs < s1 && hasDashes(env.surface().idAt(zs)))
      const sz = late.filter((z): z is Extract<ZebraSite, { on: 'side' }> => z.on === 'side' && owns(z.x, z.z))
      const add = (buf: StripBuf, mat: THREE.Material) => {
        const mesh = stripMesh(buf, mat)
        if (!mesh) return
        disposables.push(mesh.geometry)
        group.add(mesh)
        const c = mesh.geometry.boundingSphere!.center
        cull.push({ obj: mesh, cx: c.x, cz: c.z, far: 1500 })
      }
      if (rz.length) add(routeZebraBuf(track, rz), mats.ourOver)
      if (sz.length) add(sideZebraBuf(sz, groundY), mats.sideOver)
      routeZebras.push(...rz)
    } : undefined,
    lateExtras: !extrasLoaded && env.extras ? () => {
      // ...and the galleries over our road the extras name (their tunnel tubes give way)
      upgradeGalleries(ctx, structs, galleryLines())
      const st = addExtrasMeshes({ extras: env.extras!, toLngLat: (x, z) => env.proj.toLngLat(x, z), group, own: (x) => { disposables.push(x); return x }, cull, toon, mat: mats.house, drawDistance: gd.drawDistance, groundY, owns, roadDist: (x, z) => field.at(x, z), lean, seed: k * 131 + 7, urban: urbanOrSea, waterLevelAt, blockedAt: (x, y, z) => clearanceRule.hit(x, y, z) !== null, offBuilding: offExtrasBuilding, occupiedOut: occupiedProps, countryAt: (x, z) => { const [lng, lat] = env.proj.toLngLat(x, z); return biomeAt(lng, lat, track.baseAlt).country } })
      mergeClearance(sweepClearance(group, clearanceRule))
      return st
    } : undefined,
    railPieces: rails.pieces,
    crossings,
    signals: rails.signals,
    railSideCrossings: rails.sideCrossings,
    water: waterVerts,
    phases,
    review,
    dispose: () => {
      for (const d of disposables) d.dispose()
      disposables.length = 0
      group.removeFromParent()
    },
  }
}

/** The OSM extras' meshes into a chunk's group (at its build, or later when the extras come) */
export function addExtrasMeshes(o: Parameters<typeof extrasMeshSteps>[0]) {
  return runSync(extrasMeshSteps(o))
}

function* extrasMeshSteps(o: {
  extras: WorldExtrasSource
  group: THREE.Group
  own: <T extends { dispose(): void }>(x: T) => T
  cull: Chunk[]
  toon: Toon
  mat: THREE.Material
  drawDistance: number
  groundY: (x: number, z: number) => number
  owns: (x: number, z: number) => boolean
  roadDist: (x: number, z: number) => number
  toLngLat?: (x: number, z: number) => [number, number]
  countryAt: (x: number, z: number) => string | null
  lean: boolean
  seed: number
  urban?: (x: number, z: number) => boolean
  waterLevelAt?: (x: number, z: number) => number | null
  blockedAt?: (x: number, y: number, z: number) => boolean
  offBuilding?: (x: number, z: number, r?: number) => boolean
  occupiedOut?: Array<{ x: number; z: number; r: number }>
}): Steps<Record<string, number>> {
  const list = o.extras.ofKind(...EXTRAS_DRAWN)
  if (!list.length) return {}
  const ex = yield* buildExtrasSteps({ extras: list, toLngLat: o.toLngLat, groundY: o.groundY, owns: o.owns, roadDist: o.roadDist, lean: o.lean, seed: o.seed, countryAt: o.countryAt, urban: o.urban, waterLevelAt: o.waterLevelAt, blockedAt: o.blockedAt, offBuilding: o.offBuilding, occupiedOut: o.occupiedOut })
  if (ex.props) {
    const g = o.own(ex.props)
    const mesh = new THREE.Mesh(g, o.mat)
    mesh.userData.kind = 'extras'
    mesh.userData.caster = true
    o.group.add(mesh)
    const c = g.boundingSphere!.center
    o.cull.push({ obj: mesh, cx: c.x, cz: c.z, far: 4000 * o.drawDistance })
  }
  if (ex.cables) {
    const g = o.own(ex.cables)
    const lines = new THREE.LineSegments(g, o.own(new THREE.LineBasicMaterial({ color: 0x3a3d40, depthWrite: false })))
    lines.userData.kind = 'cables'
    o.group.add(lines)
    const c = g.boundingSphere!.center
    o.cull.push({ obj: lines, cx: c.x, cz: c.z, far: 5000 * o.drawDistance })
  }
  if (ex.turbines.length) {
    const blades = new THREE.InstancedMesh(o.own(bladeGeometry()), o.own(bladeMaterial(o.toon({ color: 0xf2f3f4, side: THREE.DoubleSide }), GRASS_UNIFORMS.grassTime)), ex.turbines.length)
    ex.turbines.forEach((t, i) => blades.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2 - t.yaw), new THREE.Vector3(t.r, t.r, t.r))))
    blades.instanceMatrix.needsUpdate = true
    blades.computeBoundingSphere()
    blades.frustumCulled = false
    blades.userData.kind = 'turbine blades'
    o.group.add(blades)
  }
  return ex.stats
}

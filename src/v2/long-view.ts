// World v2 LV1: the long view. Pure maths, no three.js (the far rings and the fog chunk read it).
//
// What limited the far view before (measured, see the LV1 note in the agent memory):
//   - the far haze saturated: every far fragment past ~52 km (valley height) sat on the last PF3 step (fog 1.0, the plain haze colour),
//     so the R3 ring out to 110 km was mostly invisible, and 17.5-50 km was one flat 0.75 wash; the eye's own height was not in it
//   - the ring stopped at 110 km and the camera at 125 km, while from 1500 m the sea horizon is 148 km away
//   - the ring's heights were point samples 6 km apart around and 17 km apart outwards at 100 km: the crests between samples were lost
//
// The long view:
//   - layered haze: the same first two PF3 steps, then smaller value steps by distance band (8, 17, 30, 50 km at temperate air) and
//     a last step to the plain haze at 75 km. The bands are laid on the height-shortened depth (F5's hazeDepth), so the low ground still
//     melts by ~80 km while ranges 2000 m+ over the haze floor stand on 0.7-0.84 out to 100-160 km: each range one value lighter than
//     the one in front, and darker than the melted lowland behind it. The ring's outer edge melts into the haze (0.8 .. 0.97 of reach)
//   - the eye's height stretches the bands (thinner air below a plane): x1 on the ground, x1.22 at 1500 m, x1.5 at 3000 m and up
//   - the reach grows with the tier (Ultra 150 km, Epic 180 km) and with height (x1.35 over 600 m above the ground), with the ring's
//     spacing kept (more rings, not wider ones); the camera's far plane follows
//   - the ring's heights beyond the R2 square take the highest of seven samples about the vertex (the crest, not a point), so far
//     ridgelines keep their summits
import type { HorizonPlan } from '../shared/horizon'

/**
 * Whether the ring may reach past the base plan (tier and flying reach). Off: the render pair at 1500 m over Nice showed the ground
 * past 110 km, even on the plain haze, reads as a flat band under the horizon (the haze colour is not the dome's horizon colour), so
 * the far ridges lost their sky. Turn on once the far haze ends on the dome's own colour at the ring's edge
 */
export const LONG_VIEW_GROW = false
/** Above this height over the ground the eye counts as flying: the ring reaches further */
export const LONG_VIEW_FLY_AGL_M = 600
/** The ring's reach grows by this much when flying */
export const LONG_VIEW_FLY_K = 1.35
/** No ring reaches further than this (z8 tiles: 25 hold a 2 x 220 km square at 45 degrees) */
export const LONG_VIEW_MAX_REACH_M = 220000
/** Ring reach by tier (terrainDensity): Ultra and Epic see further; High and below keep their reach on the ground */
export const LONG_VIEW_TIER_REACH: ReadonlyArray<readonly [number, number]> = [[5, 180000], [2.5, 150000]]
/** The z8 tiles a long ring may hold (16 before) */
export const LONG_VIEW_MAX_TILES = 25
/** Today's far plane; a longer ring pushes it out to its reach times CAMERA_FAR_K */
export const BASE_CAMERA_FAR_M = 125000
export const CAMERA_FAR_K = 1.06

/** The haze bands' stretch from the eye's height over the haze floor */
export const ALT_STRETCH_K = 0.5
export const ALT_STRETCH_FROM_M = 200
export const ALT_STRETCH_TO_M = 3000

/**
 * The layers of the long haze: the share of fog each adds and where it rises, as a factor of the four F5 step distances (farHazeS:
 * x 1.8, y 3.9, z 17.5, w 50 km at temperate air). [weight, a, b, k]: the rise sits at S[a]^(1-k) * S[b]^k (k 0.5 = between two steps).
 * The first two are the PF3 steps the near cells use, so the join with the near fog shows no new value. Sum 1
 */
export const LONG_LAYERS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.25, 0, 0, 0],
  [0.25, 1, 1, 0],
  [0.1, 1, 2, 0.5],
  [0.08, 2, 2, 0],
  [0.08, 2, 3, 0.5],
  [0.08, 3, 3, 0],
  [0.16, 3, 3, -1],
]
/** The last layer's distance factor over S.w (the -1 entry above): 75 km at temperate air */
export const LONG_LAST_K = 1.5
/** Half width of a layer's rise, as a share of its distance (narrower than F5's 0.12: the layers read as steps) */
export const LONG_EDGE = 0.1
/** The ring's outer edge melts into the haze from MELT[0] to MELT[1] of its reach (raw view depth) */
export const LONG_MELT: readonly [number, number] = [0.8, 0.97]

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const sstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

/** The haze bands' stretch for an eye `h` metres over the haze floor: 1 on the ground, 1 + ALT_STRETCH_K high up */
export function altStretch(h: number): number {
  return 1 + ALT_STRETCH_K * sstep(ALT_STRETCH_FROM_M, ALT_STRETCH_TO_M, h)
}

/** A layer's rise distance from the four step distances */
export function layerAt(s: readonly number[], l: readonly [number, number, number, number]): number {
  const [, a, b, k] = l
  if (k < 0) return s[3] * LONG_LAST_K
  return Math.pow(s[a], 1 - k) * Math.pow(s[b], k)
}

/**
 * The long-view fog of a far fragment (JS mirror of the shader, before the blend with the near fog): `depth` the raw view depth,
 * `hazeD` the view depth with the height taken out (far-haze.ts hazeDepth), `steps` the four step distances, `stretch` altStretch,
 * `reachM` the ring's reach
 */
export function longFog(depth: number, hazeD: number, steps: readonly number[], stretch: number, reachM: number): number {
  const d = hazeD / stretch
  let f = 0
  for (const l of LONG_LAYERS) {
    const v = layerAt(steps, l)
    f += l[0] * sstep(v * (1 - LONG_EDGE), v * (1 + LONG_EDGE), d)
  }
  return clamp(Math.max(f, sstep(LONG_MELT[0] * reachM, LONG_MELT[1] * reachM, depth)), 0, 1)
}

/**
 * LV2: the ring's density with the long view, as factors on the tier's plan: High 104 x 15 -> 256 x 30 (about 2.4 km arcs and 9 km
 * between rows at 100 km, against 6 and 17 km), so far crests keep their shape. Built in row pieces (horizonGridSteps)
 */
export const LONG_DENSE_SEGS_K = 256 / 104
export const LONG_DENSE_RINGS_K = 2
/** The ring's vertices go up in pieces of this many (the crest taps read seven DEM samples a vertex) */
export const LONG_GRID_PIECE = 1024

/** LV2: the tier's ring made denser (segments a multiple of 8, as horizonPlan's) */
export function denseRing(base: HorizonPlan): HorizonPlan {
  return { ...base, segs: Math.round((base.segs * LONG_DENSE_SEGS_K) / 8) * 8, rings: Math.round(base.rings * LONG_DENSE_RINGS_K) }
}

/** The ring's plan with the long view: denser, then the tier reach and the flying reach with the same ring spacing (more rings), and the z8 tiles it may hold */
export function longViewPlan(base0: HorizonPlan, geo: { terrainDensity: number }, aglM: number, grow = LONG_VIEW_GROW): HorizonPlan & { maxTiles: number } {
  const base = denseRing(base0)
  if (!grow) return { ...base, maxTiles: 16 }
  let reach = base.reachM
  for (const [td, r] of LONG_VIEW_TIER_REACH) {
    if (geo.terrainDensity >= td) {
      reach = Math.max(reach, r)
      break
    }
  }
  if (aglM > LONG_VIEW_FLY_AGL_M) reach *= LONG_VIEW_FLY_K
  reach = Math.min(LONG_VIEW_MAX_REACH_M, reach)
  // The base plan's ratio between two rings, kept: the added reach takes added rings
  const q = Math.log(base.reachM / base.innerM) / base.rings
  const rings = Math.max(base.rings, Math.round(Math.log(reach / base.innerM) / q))
  return { ...base, reachM: reach, rings, maxTiles: reach > base.reachM ? LONG_VIEW_MAX_TILES : 16 }
}

/** The camera's far plane for a ring's reach (never nearer than today's) */
export function cameraFarFor(reachM: number): number {
  return Math.max(BASE_CAMERA_FAR_M, Math.round(reachM * CAMERA_FAR_K))
}

/**
 * The ring's height at a vertex: the highest of seven samples (the vertex, and taps out to half way to its neighbours outwards and
 * inwards (the inward gap is smaller, geometric radii), and around: CREST_TAPS), so a ridge between two vertices lifts the nearer one; blended in from the R2 square's edge (`clipM`, Chebyshev from the
 * centre) over `blendM`, so the ring under R2 keeps its point heights and its sink
 */
export function crestHeight(heightAt: (x: number, z: number) => number | null, plan: HorizonPlan, cx: number, cz: number, x: number, z: number, clipM: number, blendM = 10000): number | null {
  const h0 = heightAt(x, z)
  const w = sstep(clipM, clipM + blendM, Math.max(Math.abs(x - cx), Math.abs(z - cz)))
  if (h0 === null || w <= 0) return h0
  const dx = x - cx
  const dz = z - cz
  const r = Math.hypot(dx, dz)
  if (r < 1) return h0
  const ux = dx / r
  const uz = dz / r
  // Ring spacing at this radius (geometric radii) and the arc between two segments
  const q = Math.pow(plan.reachM / plan.innerM, 1 / plan.rings)
  const dr = r * (q - 1)
  const da = (r * 2 * Math.PI) / plan.segs
  let m = h0
  for (const [a, b] of CREST_TAPS) {
    const h = heightAt(x + ux * a * dr - uz * b * da, z + uz * a * dr + ux * b * da)
    if (h !== null && h > m) m = h
  }
  return h0 + (m - h0) * w
}

/** Where crestHeight looks about a vertex: [outwards, around] as shares of the gap to the next ring and the next segment (each vertex owns half of each gap) */
const CREST_TAPS: ReadonlyArray<readonly [number, number]> = [[0.25, 0], [0.5, 0], [-0.2, 0], [-0.4, 0], [0, 0.35], [0, -0.35]]

// World v2 F6 far smudges, pure: the S level of detail of the verge kit (F1), the groves and skirts (F3) and the landscape lines (F4).
// Past the kit's 150 m reach the eye still wants the density, so the ground carries flat 2-6 m oval strokes in loose clusters, in the
// shrub, hedge, lavender or meadow colour, the way a gouache painter carries a hillside. Planned per cell at build time, from the world
// grid (a cluster is decided by its lattice square, so two cells that share an edge agree), nothing per frame. The builder is
// components/world-v2/cell-smudges.ts; the host mesh is the one the lines use (cell-extras), so no draw call is added.
import { h32, u01 } from './field-lines'
import { type BiomeId } from '../shared/biome-palette'

/** Strokes live in this band of road distance: the kit owns 0-150 m (a 10 m margin under its reach), nothing past 300 m */
export const SMUDGE_NEAR_M = 140
export const SMUDGE_FAR_M = 300
/** ... and within this of the rider's route corridor */
export const SMUDGE_ROUTE_M = 300
/** Phones with the lean tier reach less (the lines' lean reach) */
export const SMUDGE_FAR_LEAN_M = 200
/** The tier that carries strokes: High and above (the mid-range tier has none, spec section 3 F6) */
export const SMUDGE_FROM_DENSITY = 1.8
/** A stroke is a hexagon fan: 6 triangles */
export const STROKE_TRIS = 6
/** Triangles a cell may spend on strokes (the brief: 3k per R0 cell) and the strokes that makes */
export const SMUDGE_CAP_TRIS = 3000
export const SMUDGE_CAP_STROKES = SMUDGE_CAP_TRIS / STROKE_TRIS
/** Lattice pitch of the clusters, metres (world grid) */
export const CLUSTER_PITCH_M = 36
/** Stroke size, metres */
export const STROKE_LEN_M: readonly [number, number] = [2, 6]
export const STROKE_WID_M: readonly [number, number] = [1, 3]
/** Strokes lie this far above the drawn ground */
export const STROKE_LIFT_M = 0.07
/** A stroke keeps this far from a laid line (centre: plus its half length) */
export const LINE_CLEAR_M = 2
/** Hedge green strokes stand within this of a laid hedge */
export const HEDGE_NEAR_M = 22
/** Steeper than this (tan) the ground is a bank, not a lawn */
export const SMUDGE_MAX_TAN = Math.tan((28 * Math.PI) / 180)
/** Below the snow line by this much the strokes stop (the snow line's paint starts before it) */
export const SNOW_MARGIN_M = 60
/** Share of the area left bare by the low-frequency mask (20-40 % wanted) */
export const BARE_BELOW = 0.36

export type SmudgeKind = 'shrub' | 'hedge' | 'lavender' | 'meadowLight' | 'meadowDark'
export type SmudgeGround = 'open' | 'scrub' | 'farm' | 'wood' | 'none'

/** Clusters per lattice square at full density, by biome: the kit's dome density (F1 section 2) scaled to the band's area */
export const SMUDGE_DENSITY: Record<BiomeId, number> = {
  'jura-pastures': 0.98,
  'rioja-vines': 0.94,
  'apulian-olive': 0.93,
  'dinaric-karst': 1.08,
  'carpathian-forest': 1.01,
  'nordic-fjord': 0.95,
  'red-centre': 0.92,
  'cape-fynbos': 1.12,
  'andean-puna': 0.96,
  'pacific-rainforest': 1.04,
  'honshu-cedar': 1.05,
  'sunda-terraces': 1.09,
  garrigue: 1.2,
  'med-coast': 1.05,
  'alpine-valley': 1.05,
  meseta: 0.95,
  'atlantic-green': 1.05,
  temperate: 0.9,
  'northern-farm': 0.75,
  'alpine-high': 0.6,
  'canary-volcanic': 0.45,
  lavender: 1.1,
  'tuscan-hills': 1.05,
  'volcanic-uplands': 0.9,
  'chalk-coast': 0.85,
  dolomites: 0.9,
  'uk-upland': 0.8,
  'english-lowland': 0.95,
}
/** Clusters per lattice square before the biome, ground and bare-mask factors */
export const CLUSTER_BASE_P = 0.34

export interface Stroke {
  x: number
  z: number
  /** Long and short axes, metres */
  len: number
  wid: number
  /** Long axis angle in the x,z plane */
  yaw: number
  kind: SmudgeKind
  /** 0..1: value jitter and the scrub pick */
  jit: number
  k: number
  /** The lattice square the cluster came from, and the 0..1 priority that decides what the cap drops */
  cluster: number
  prio: number
}

export interface SmudgeEnv {
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  /** Distance to the nearest road, metres (Infinity beyond the field) */
  roadDist: (x: number, z: number) => number
  /** Distance to the rider's route, metres (Infinity beyond maxR) */
  routeDist: ((x: number, z: number, maxR: number) => number) | undefined
  groundAt: (x: number, z: number) => SmudgeGround
  biomeAt: (x: number, z: number) => BiomeId
  heightAt: (x: number, z: number) => number
  /** Not water (shore included), not a house, not built up */
  clear: (x: number, z: number, pad: number) => boolean
  /** The snow line at a point, metres (Infinity: none) */
  snowLineAt: (x: number, z: number) => number
  /** Nearest laid line within r: its distance and whether it is a hedge, or null */
  lineNear: (x: number, z: number, r: number) => { d: number; hedge: boolean } | null
  /** Terrain density of the tier, lean phones */
  density: number
  lean: boolean
}

export interface SmudgePlan {
  strokes: Stroke[]
  /** Lattice squares that drew a cluster, strokes planned before the cap */
  sites: number
  planned: number
  capped: boolean
}

const smooth = (t: number) => t * t * (3 - 2 * t)

/** Low-frequency value noise in 0..1 on a world lattice of `scale` metres (the bare mask) */
export function maskNoise(x: number, z: number, scale = 120, salt = 0x51ed): number {
  const fx = x / scale
  const fz = z / scale
  const ix = Math.floor(fx)
  const iz = Math.floor(fz)
  const tx = smooth(fx - ix)
  const tz = smooth(fz - iz)
  const v = (a: number, b: number) => u01(h32(a, b), salt)
  const top = v(ix, iz) + (v(ix + 1, iz) - v(ix, iz)) * tx
  const bot = v(ix, iz + 1) + (v(ix + 1, iz + 1) - v(ix, iz + 1)) * tx
  return top + (bot - top) * tz
}

/** Terrain slope at a point as tan: central differences over 3 m */
export function slopeTan(heightAt: (x: number, z: number) => number, x: number, z: number): { tan: number; gx: number; gz: number } {
  const d = 3
  const gx = (heightAt(x + d, z) - heightAt(x - d, z)) / (2 * d)
  const gz = (heightAt(x, z + d) - heightAt(x, z - d)) / (2 * d)
  return { tan: Math.hypot(gx, gz), gx, gz }
}

/** Is the point inside the band, the route corridor and the cell (half open) */
function inBand(e: SmudgeEnv, x: number, z: number, far: number): boolean {
  const b = e.bounds
  if (x < b.minX || x >= b.maxX || z < b.minZ || z >= b.maxZ) return false
  const d = e.roadDist(x, z)
  if (!(d >= SMUDGE_NEAR_M && d <= far)) return false
  if (e.routeDist && !(e.routeDist(x, z, SMUDGE_ROUTE_M) < SMUDGE_ROUTE_M)) return false
  return true
}

/**
 * The cell's strokes. Clusters sit on a world-snapped lattice of CLUSTER_PITCH_M; a cluster is a pure function of its square (the
 * hash of its indices), so every cell that touches it plans the same strokes and keeps those whose centre it owns. Each stroke is
 * then tested on its own: the band, the corridor, the ground, the clearance, the slope, the snow line, the lines.
 */
export function planSmudges(e: SmudgeEnv): SmudgePlan {
  const out: Stroke[] = []
  let sites = 0
  let planned = 0
  if (e.density < SMUDGE_FROM_DENSITY) return { strokes: out, sites, planned, capped: false }
  const far = e.lean ? SMUDGE_FAR_LEAN_M : SMUDGE_FAR_M
  const b = e.bounds
  const R = 14
  const ix0 = Math.floor((b.minX - R) / CLUSTER_PITCH_M)
  const ix1 = Math.floor((b.maxX + R) / CLUSTER_PITCH_M)
  const iz0 = Math.floor((b.minZ - R) / CLUSTER_PITCH_M)
  const iz1 = Math.floor((b.maxZ + R) / CLUSTER_PITCH_M)
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const key = h32(ix * 7919 + 13, iz * 104729 + 7)
      // The cluster centre, jittered inside its square
      const cx = (ix + 0.1 + 0.8 * u01(key, 1)) * CLUSTER_PITCH_M
      const cz = (iz + 0.1 + 0.8 * u01(key, 2)) * CLUSTER_PITCH_M
      // A cheap reject first: the band (with the cluster's reach) and the corridor
      if (cx < b.minX - R || cx >= b.maxX + R || cz < b.minZ - R || cz >= b.maxZ + R) continue
      const dc = e.roadDist(cx, cz)
      if (!(dc >= SMUDGE_NEAR_M - R && dc <= far + R)) continue
      if (e.routeDist && !(e.routeDist(cx, cz, SMUDGE_ROUTE_M + R) < SMUDGE_ROUTE_M + R)) continue
      // The bare mask leaves 20-40 % of the land open to the eye, in patches, not as holes
      if (maskNoise(cx, cz) < BARE_BELOW) continue
      const biome = e.biomeAt(cx, cz)
      const g0 = e.groundAt(cx, cz)
      if (g0 === 'none' || g0 === 'wood') continue
      if (g0 === 'farm' && !LAV_FARM.has(biome)) continue
      // Lava is bare dark ground: only the tabaiba cushions on vegetated (shrub) ground take strokes
      if (biome === 'canary-volcanic' && g0 !== 'scrub') continue
      // Scrub ground draws more clusters; open pasture the base; a farm only its lavender
      const gm = g0 === 'scrub' ? 1.5 : g0 === 'farm' ? 0.8 : 1
      if (u01(key, 3) >= CLUSTER_BASE_P * SMUDGE_DENSITY[biome] * gm) continue
      sites++
      const n = 3 + Math.floor(u01(key, 4) * 6)
      const sl = slopeTan(e.heightAt, cx, cz)
      // The contour direction (perpendicular to the fall line), a seeded yaw on flat ground
      const flat = sl.tan < 0.05
      const axis = flat ? u01(key, 5) * Math.PI : Math.atan2(sl.gx, -sl.gz)
      const ca = Math.cos(axis)
      const sa = Math.sin(axis)
      const prio = u01(key, 6)
      const near = e.lineNear(cx, cz, HEDGE_NEAR_M)
      const lightSide = u01(key, 7) < 0.5
      for (let i = 0; i < n; i++) {
        const sk = h32(key, 100 + i)
        // Along the contour 8-12 m either way, across 4 m: a loose drift, not a ring
        const au = (u01(sk, 1) * 2 - 1) * 11
        const av = (u01(sk, 2) * 2 - 1) * 4.2
        const x = cx + ca * au - sa * av
        const z = cz + sa * au + ca * av
        planned++
        if (!inBand(e, x, z, far)) continue
        const g = e.groundAt(x, z)
        if (g === 'none' || g === 'wood') continue
        if (g === 'farm' && !LAV_FARM.has(biome)) continue
        if (biome === 'canary-volcanic' && g !== 'scrub') continue
        const len = STROKE_LEN_M[0] + (STROKE_LEN_M[1] - STROKE_LEN_M[0]) * u01(sk, 3)
        const wid = Math.min(STROKE_WID_M[1], Math.max(STROKE_WID_M[0], len * (0.34 + 0.2 * u01(sk, 4))))
        const yaw = axis + (u01(sk, 5) * 2 - 1) * 0.3
        if (!e.clear(x, z, 3)) continue
        const y = e.heightAt(x, z)
        if (y >= e.snowLineAt(x, z) - SNOW_MARGIN_M) continue
        if (slopeTan(e.heightAt, x, z).tan > SMUDGE_MAX_TAN) continue
        // The two ends must stand on ground that is also fit (a stroke across a bank edge or a ditch stays out)
        const hx = Math.cos(yaw) * len * 0.5
        const hz = Math.sin(yaw) * len * 0.5
        const okEnd = (px: number, pz: number) => {
          const gg = e.groundAt(px, pz)
          return gg !== 'none' && gg !== 'wood' && e.clear(px, pz, 2)
        }
        if (!okEnd(x + hx, z + hz) || !okEnd(x - hx, z - hz)) continue
        // Keep off every laid line: the centre by its half length plus the clearance
        if (e.lineNear(x, z, LINE_CLEAR_M + len * 0.5 + wid * 0.5)) continue
        let kind: SmudgeKind
        if (g === 'farm') kind = 'lavender'
        else if (near?.hedge && near.d <= HEDGE_NEAR_M) kind = 'hedge'
        else if (g === 'scrub' || (biome !== 'northern-farm' && biome !== 'atlantic-green' && isDry(biome) && u01(key, 8) < 0.55)) kind = 'shrub'
        else kind = lightSide ? 'meadowLight' : 'meadowDark'
        out.push({ x, z, len, wid, yaw, kind, jit: u01(sk, 6), k: u01(sk, 7), cluster: key, prio })
      }
    }
  }
  const capped = out.length > SMUDGE_CAP_STROKES
  if (capped) {
    // Drop whole clusters (the lowest priority first) so a thinned cell still reads as clusters
    out.sort((p, q) => p.prio - q.prio || p.cluster - q.cluster)
    out.length = SMUDGE_CAP_STROKES
  }
  return { strokes: out, sites, planned, capped }
}

const isDry = (b: BiomeId): boolean =>
  b === 'garrigue' || b === 'med-coast' || b === 'meseta' || b === 'canary-volcanic' || b === 'lavender' || b === 'tuscan-hills'
/** The biomes whose farmland takes lavender strokes */
const LAV_FARM: ReadonlySet<BiomeId> = new Set<BiomeId>(['garrigue', 'med-coast', 'lavender'])

/** The six-triangle hexagon fan of a stroke: vertices in order centre then ring (7), ring radii breathe a little so the edge is hand-cut */
export function strokeRing(s: Stroke): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const c = Math.cos(s.yaw)
  const sn = Math.sin(s.yaw)
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3
    const breathe = 0.9 + 0.2 * u01(s.cluster ^ Math.round(s.x * 8), Math.round(s.z * 8) + k)
    const lx = Math.cos(a) * s.len * 0.5 * breathe
    const lz = Math.sin(a) * s.wid * 0.5 * breathe
    out.push([s.x + c * lx - sn * lz, s.z + sn * lx + c * lz])
  }
  return out
}

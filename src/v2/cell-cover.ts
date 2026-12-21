// World v2 ground cover (job J13d phase 4, item 2), pure: verge flowers and meadow plants (tufts) along the rider's road.
//
// v1 scatters them over the route corridor; v2 lays them per R0 cell on the rider's runs (cell-extras `riderRuns`), in sectors of a
// fixed grid so the frustum and a distance rule drop what the rider cannot see. A sector's instances are sorted by a random rank:
// the season shows the first share of them (summer all, winter none) and the distance fade shows a shorter share of that, so the
// count of an InstancedMesh is the only thing that changes (no extra draw call).

import { KIT_TRIS_PER_M } from './verge-kit'

/** Flower sectors, metres: ~3 visible at once down a road (a call each). Plants are few and cheap: bigger sectors, fewer calls */
export const FLOWER_SECTOR_M = 120
export const TUFT_SECTOR_M = 240
/** Triangles of one flower (a stem blade and a two-triangle head) and of one tuft (five blades) */
export const FLOWER_TRIS = 3
export const TUFT_TRIS = 5
/**
 * Flowers per metre of rider's road, both verges, at the Low detail. v1's census near the rider (Alpe km 4: 2904 flowers and 195 plants
 * within 60 m) is about 24 a metre: its target is the whole route's km times 1600 spread over one chunk. v2 lays 17 (the fade thins them
 * past 40 m) so a 60 m census reads about v1's
 */
export const FLOWERS_PER_M_LEGACY = 17
/**
 * F1: the verge kit (boulders, scrub, stones) is the verge now and the flower confetti is its seasoning: 7 a metre (the fade thins them
 * past 40 m), in clusters, which pays the kit's triangles out of the cover grant (?w3dverge=off brings the 17 back)
 */
export const FLOWERS_PER_M = 7
/** Tufts per metre of rider's road at the Low detail (v1: 300 a km, spread to 50 m; v2 keeps them within 40 m) */
export const TUFTS_PER_M = 1.6
/**
 * Metres of rider's road the ledger prices a cell's cover for. Cover is built along every run of the cell (a cell is 1.7 km) but the
 * rider sees about 85 m ahead and aside at a time, so a window of this length is what is ever drawn; the ledger's built triangles
 * count that window, not the whole run (priced by the whole run, Alpe km 9's rider cell was granted 976 triangles of 16000 asked and
 * built 60 flowers)
 */
export const COVER_WINDOW_M = 260
/** Instances laid at most per cell (memory and build time on a cell with kilometres of road) */
export const CELL_MAX_FLOWERS = 24_000
export const CELL_MAX_TUFTS = 6_000
/** The most triangles an R0 cell asks the ledger for */
export const COVER_MAX = 16_000
/** Cluster of flowers: 5-9 within 1.5 m, like v1's */
export const CLUSTER_MEAN = 7

/** Share of a sector's flowers drawn by the distance from the camera to the sector's items' box: all within 40 m, none past 100 m */
export function flowerReach(d: number): number {
  return d <= 40 ? 1 : d >= 100 ? 0 : 1 - (d - 40) / 60
}

/** Share of a sector's tufts drawn: all within 40 m, 15 % at 130 m, none past 150 m */
export function tuftReach(d: number): number {
  return d <= 40 ? 1 : d >= 150 ? 0 : Math.max(0.15, 1 - ((d - 40) / 90) * 0.85)
}

/** Per metre of rider's road, full density, both verges: triangles of flowers and of tufts */
export const coverTrisPerM = (flowerDensity: number, treeDensity: number, kitDensity = 0, legacy = false): number =>
  (legacy ? FLOWERS_PER_M_LEGACY : FLOWERS_PER_M) * flowerDensity * FLOWER_TRIS + TUFTS_PER_M * treeDensity * TUFT_TRIS + KIT_TRIS_PER_M * kitDensity

/** Triangles a cell asks the ledger for with `runM` metres of rider's road: the window the rider sees, at full density */
export function coverWant(runM: number, flowerDensity: number, treeDensity: number, kitDensity = 0, legacy = false): number {
  if (!(runM > 0)) return 0
  return Math.min(COVER_MAX, Math.round(Math.min(runM, COVER_WINDOW_M) * coverTrisPerM(flowerDensity, treeDensity, kitDensity, legacy)))
}

/** The share of the full density a grant pays for: 1 when it covers the ask (or the ledger did not thin the cell) */
export const coverScale = (granted: number, want: number): number => (want > 0 ? Math.max(0, Math.min(1, granted / want)) : 1)

/** Instances of each kind to lay on `runM` metres at a density scale */
export function coverCaps(scale: number, runM: number, flowerDensity: number, treeDensity: number, legacy = false): { flowers: number; tufts: number } {
  const k = Math.max(0, Math.min(1, scale))
  return { flowers: Math.min(CELL_MAX_FLOWERS, Math.round(runM * (legacy ? FLOWERS_PER_M_LEGACY : FLOWERS_PER_M) * flowerDensity * k)), tufts: Math.min(CELL_MAX_TUFTS, Math.round(runM * TUFTS_PER_M * treeDensity * k)) }
}

/** What the ledger is charged for the cover laid: the instances in a window of the run (the rest is never drawn together) */
export function coverPriced(flowers: number, tufts: number, runM: number, kitTris = 0): number {
  return Math.round((flowers * FLOWER_TRIS + tufts * TUFT_TRIS + kitTris) * Math.min(1, COVER_WINDOW_M / Math.max(1, runM)))
}

/** The first n of ranks (sorted ascending) under `share` */
export function countFor(ranks: ArrayLike<number>, share: number): number {
  let lo = 0
  let hi = ranks.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranks[mid] < share) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Distance from a point to an axis box */
export function boxDist(x0: number, x1: number, z0: number, z1: number, x: number, z: number): number {
  return Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, z0 - z, z - z1))
}

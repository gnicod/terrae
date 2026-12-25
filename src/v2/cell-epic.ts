// World v2 Epic ground (job P13b), pure: grass tufts along the rider's road, rock outcrops on steep or rocky ground and
// crop strips on the cell's farmland polygons. v1 has them from epic-scene.ts (buildGrass / buildRocks) and scene-extras.ts
// (buildFields); v2 places them per R0 cell with the cell's own probes (callbacks), so the placers here know nothing of
// three.js or the cell: positions in, positions out. The builder (components/world-v2/cell-epic.ts) lays them.
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import { fieldCells, type FieldPolygon } from '../shared/fields'
import { rng } from './cell-flora'
import { posRng } from './verge-kit'

// ---------- grass tufts ----------

/** v1 (epic-scene.ts GRASS_REACH_M, GRASS_M2): a tuft per this many m² (over grassDensity) within this of the road's edge */
export const GRASS_REACH_M = 30
export const GRASS_M2 = 4
/** Instances laid at most per cell (memory and build time; a cell is 1.7 km of road) */
export const CELL_MAX_GRASS = 12_000
/** Sectors of the grass, metres: the frustum and the distance rule drop what the rider cannot see */
export const GRASS_SECTOR_M = 120
export const MEADOW_SECTOR_M = 48
/** Bent ribbons, each a tapered base quad and a pointed tip. */
export const GRASS_BLADES = 6
export const MEADOW_TRIS = 3 * GRASS_BLADES + 6
export const GRASS_TRIS = 6
/** Metres of road the ledger-side price counts (as the ground cover: the rider sees about this much at once) */
export const GRASS_WINDOW_M = 260

export interface GrassRun {
  track: Track
  /** Half the carriageway width, metres */
  half: number
}

export interface Tuft {
  x: number
  z: number
  yaw: number
  /** Width scale, height scale */
  sx: number
  sy: number
  /** 0..1, stable: the colour pick and the thinning rank */
  k: number
}

/** Tufts wanted for the metres of road at a density (v1: both verges, 2 x reach / (m2 / density) a metre), capped */
export function grassWant(roadM: number, density: number): number {
  if (!(roadM > 0) || !(density > 0)) return 0
  return Math.min(CELL_MAX_GRASS, Math.round((roadM * 2 * GRASS_REACH_M * density) / GRASS_M2))
}

/** The share of a sector's tufts drawn at a distance: the simpler meadow layer takes over at distance */
export function grassReach(d: number, enhanced = false): number {
  if (!enhanced) return d <= 60 ? 1 : d >= 230 ? 0 : 1 - (d - 60) / 170
  return d <= 32 ? 1 : d >= 110 ? 0 : 1 - (d - 32) / 78
}

/** What the ledger is charged: the window of the run in view (the rest is never drawn together) */
export function grassPriced(tufts: number, roadM: number, enhanced = false): number {
  if (enhanced) return Math.round(tufts * MEADOW_TRIS * Math.min(1, 180 / Math.max(1, roadM)))
  return Math.round(tufts * GRASS_TRIS * Math.min(1, GRASS_WINDOW_M / Math.max(1, roadM)))
}

/**
 * Tufts along the runs: weighted toward the verge in the strip 0.9 to 0.9 + reach m off the road's edge on both sides; `ok` is the cell's whole rule
 * (grass, meadow or farm ground, in the cell, clear of roads and houses, not water). Deterministic from `seed`
 */
export function* tuftSitesSteps(runs: ReadonlyArray<GrassRun>, o: { density: number; seed: number; ok: (x: number, z: number) => boolean; cap?: number; enhanced?: boolean }): Generator<void, Tuft[], unknown> {
  const runM = runs.reduce((s, r) => s + r.track.total, 0)
  const cap = Math.min(o.cap ?? CELL_MAX_GRASS, grassWant(runM, o.density))
  const out: Tuft[] = []
  if (cap < 1) return out
  const rnd = rng(o.seed)
  for (const run of runs) {
    const L = run.track.total
    if (!(L > 0)) continue
    const want = Math.min(cap - out.length, Math.round((cap * L) / runM))
    const start = out.length
    for (let n = 0; n < want * 3 && out.length - start < want; n++) {
      if (n % 64 === 63) yield
      const s = rnd() * L
      const p = trackAt(run.track, s)
      const [tx, tz] = tangentAt(run.track, s)
      // Keep the existing instance cap. Spend four out of five candidates
      // along the shoulder, leaving occasional clumps further into fields.
      const side = rnd() < .5 ? -1 : 1
      const u = rnd()
      const gap = !o.enhanced ? .9 + u * GRASS_REACH_M : 1.05 + (u < .8 ? (u / .8) ** 2 * 3.8 : (u - .8) * 5 * (GRASS_REACH_M - .15))
      const off = side * (run.half + gap)
      const x = p.x - tz * off
      const z = p.z + tx * off
      if (!o.ok(x, z)) continue
      if (!o.enhanced) {
        const sc = .7 + rnd() * .9
        out.push({ x, z, yaw: rnd() * Math.PI * 2, sx: sc, sy: sc * (.8 + rnd() * .5), k: rnd() })
        continue
      }
      // The road is mown. Height and lean vary together over several metres.
      const patch = .5 + .25 * Math.sin(.71 * x + .32 * z) + .25 * Math.sin(.54 * z - .39 * x)
      const cut = Math.min(1, .52 + (gap - 1) * .45)
      const sy = (.58 + rnd() * .54 + patch * .52) * cut
      out.push({ x, z, yaw: rnd() * Math.PI * 2, sx: .79 + rnd() * .55, sy, k: rnd() })
    }
  }
  return out
}

/** tuftSitesSteps run to the end (tests, tools) */
export function tuftSites(runs: ReadonlyArray<GrassRun>, o: { density: number; seed: number; ok: (x: number, z: number) => boolean; cap?: number; enhanced?: boolean }): Tuft[] {
  const g = tuftSitesSteps(runs, o)
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}

// ---------- rock outcrops ----------

/** Outcrops laid at most per cell (v1: 4200 a 5 km chunk; a cell is 1.7 km and each rock is 80 triangles) */
export const CELL_MAX_ROCKS = 320
export const ROCK_TRIS = 80
/** v1: outcrops from 14 m off the route to 700 m (here the distance to the cell's rider route) */
export const ROCK_MIN_M = 14
export const ROCK_MAX_M = 700

export interface RockSite {
  x: number
  y: number
  z: number
  /** Radius, metres (before the instance squash) */
  s: number
  /** Euler jitter: x, y (the yaw), z; the squash of y and z */
  ex: number
  ey: number
  ez: number
  sy: number
  sz: number
  /** 0..1 tone */
  tone: number
  /** Kept in rank order when over the cap */
  rank: number
}

export interface RockProbes {
  /** Distance to the rider's route, metres */
  routeDist: (x: number, z: number) => number
  owns: (x: number, z: number) => boolean
  /** True on bare rock ground (OSM rock or WorldCover bare) */
  rocky: (x: number, z: number) => boolean
  groundY: (x: number, z: number) => number
  /** A road, a house, water or a carriageway's clearance in the way of an outcrop of radius r and height h */
  blocked: (x: number, z: number, y: number, r: number, h: number) => boolean
}

/**
 * v1's rule on one run of terrain triangles [from, to) (buildRocks): steep faces (up under 0.7 on the face and on the 12 m slope)
 * take an outcrop at 0..55 %, rocky ground at 35 %; small near the route, bigger far out. Appends to `out` (rank-less thinning
 * is the caller's: sort by rank and keep CELL_MAX_ROCKS)
 */
export function rockSites(P: ArrayLike<number>, I: ArrayLike<number>, from: number, to: number, pr: RockProbes, seed: number, out: RockSite[]): void {
  for (let t = from; t < to; t += 3) {
    const ax = P[3 * I[t]], ay = P[3 * I[t] + 1], az = P[3 * I[t] + 2]
    const bx = P[3 * I[t + 1]], by = P[3 * I[t + 1] + 1], bz = P[3 * I[t + 1] + 2]
    const cx0 = P[3 * I[t + 2]], cy0 = P[3 * I[t + 2] + 1], cz0 = P[3 * I[t + 2] + 2]
    const cx = (ax + bx + cx0) / 3
    const cz = (az + bz + cz0) / 3
    const d = pr.routeDist(cx, cz)
    if (d < ROCK_MIN_M || d > ROCK_MAX_M || !pr.owns(cx, cz)) continue
    // The face normal's up component
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx0 - ax, vy = cy0 - ay, vz = cz0 - az
    const nx = uy * vz - uz * vy
    const ny0 = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const nny = Math.abs(ny0) / (Math.hypot(nx, ny0, nz) || 1)
    const rocky = pr.rocky(cx, cz)
    let ny = nny
    if (nny < 0.7) {
      // Steepness over 12 m as well (the fine terrain's 4 m relief makes every bank look steep)
      const g = pr.groundY
      ny = Math.max(nny, 1 / Math.hypot((g(cx + 6, cz) - g(cx - 6, cz)) / 12, 1, (g(cx, cz + 6) - g(cx, cz - 6)) / 12))
    }
    const p = rocky ? 0.35 : ny < 0.7 ? 0.55 * (1 - ny / 0.7) : 0
    // F3: the triangle's own draws come from its centre, not from the stream's place in the mesh (a denser terrain re-rolls no outcrop)
    const rnd = posRng(cx, cz, seed)
    if (p <= 0 || rnd() > p) continue
    const s = Math.min((rocky ? 1.2 : 1.8) + rnd() * (rocky ? 2.5 : 5), 1.2 + d * 0.08)
    const y = (ay + by + cy0) / 3
    if (pr.blocked(cx, cz, y, s, s * 1.3)) continue
    out.push({ x: cx, y: y - s * 0.25, z: cz, s, ex: (rnd() - 0.5) * 0.5, ey: rnd() * Math.PI * 2, ez: (rnd() - 0.5) * 0.5, sy: 0.7 + rnd() * 0.6, sz: 0.8 + rnd() * 0.5, tone: rnd(), rank: rnd() })
  }
}

/** The outcrops kept for a cell: the first `cap` by rank (a stable random subset, not the first triangles of the mesh) */
export function keepRocks(all: RockSite[], cap = CELL_MAX_ROCKS): RockSite[] {
  if (all.length <= cap) return all
  return all.sort((a, b) => a.rank - b.rank).slice(0, cap)
}

// ---------- crop strips ----------

/** Strip cells at most per cell, and fields farther than this from a road are left to the ground paint */
export const CELL_MAX_STRIPS = 2400
export const STRIP_REACH_M = 420
/** A strip cell keeps this far off every road (v1: clearOfRoad 5) */
export const STRIP_ROAD_M = 5
/** Triangles of one strip cell: a 2 x 2 patch following the ground */
export const STRIP_TRIS = 8

export interface StripCell {
  corners: [[number, number], [number, number], [number, number], [number, number]]
  /** Strip number across the field; the colour slot is strip % 2 (alternating crops) */
  strip: number
  slot: 0 | 1
  cx: number
  cz: number
}

/** v1's cells of a farmland polygon (14 m strips cut every 22 m), kept when all four corners and the centre pass `ok` */
export function stripCells(f: FieldPolygon, ok: (x: number, z: number) => boolean): StripCell[] {
  const out: StripCell[] = []
  for (const c of fieldCells(f)) {
    const cx = (c.corners[0][0] + c.corners[2][0]) / 2
    const cz = (c.corners[0][1] + c.corners[2][1]) / 2
    if (!c.corners.every(([x, z]) => ok(x, z)) || !ok(cx, cz)) continue
    out.push({ corners: c.corners, strip: c.strip, slot: (c.strip % 2) as 0 | 1, cx, cz })
  }
  return out
}

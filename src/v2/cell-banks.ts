// World v2 F2: big-facet banks and outcrops, the geometry half (pure, no three.js).
//
// A mountain road's cut slope used to be one or two planes between the rows across the road and the 40 m lattice.
// Within BANK_REACH_M of a road, where the DEM stands steeper than BANK_SLOPE_DEG, the terrain plan gets extra interior
// vertices on a BANK_PITCH_M pitch, jittered by a hash of the world-snapped grid cell (so two cells agree on every
// point and nothing swims between loads), each lifted or sunk by a few decimetres along the normal so neighbouring
// triangles lean differently and PF2's quantised normals split them into visible 3-6 m planes.
//
// The candidates are found on the main thread (they need the DEM and the distance field), handed to the worker with the
// plan input (cell-terrain.ts TerrainPlanInput.bank), filtered there against the border, the rows and the flat band.
// Colours (rock face, scree fan) are the component half: components/world-v2/cell-banks.ts.

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Terrain slope above which a point earns bank vertices */
export const BANK_SLOPE_DEG = 20
/** Bank vertices stand within this many metres of a road centre line */
export const BANK_REACH_M = 60
/** Bank points thin out with distance from the road: all of them to BANK_THIN_FROM_M, BANK_THIN_KEEP of them at BANK_REACH_M (seeded) */
export const BANK_THIN_FROM_M = 25
export const BANK_THIN_KEEP = 0.35
/** Most bank vertices one cell takes, at the High pitch (BANK_PITCH_REF_M); other pitches scale with the area one vertex covers */
export const BANK_CAP = 2800
export const BANK_PITCH_REF_M = 6
/** Jitter of a bank point, share of the pitch each way */
export const BANK_JITTER = 0.35
/** Largest normal-direction offset of a bank vertex, metres (at 40 degrees and over) */
export const BANK_OFFSET_M = 0.25
/** A bank vertex stands at least this far from every road centre line: outside the flat band of every class (motorway 10 m) */
export const BANK_MIN_ROAD_M = 12
/** The offset fades in between these distances from the centre line: the road and its shoulders do not change */
export const BANK_OFFSET_FROM_M = 12
export const BANK_OFFSET_FULL_M = 20
/** Rock face from this slope (full at BANK_ROCK_FULL_DEG), degrees: the middle is the brief's 35 */
export const BANK_ROCK_FROM_DEG = 31
export const BANK_ROCK_FULL_DEG = 39
/** A scree fan runs this far below a rock face (seeded between the two), and is this wide (seeded) */
export const FAN_LEN_M: readonly [number, number] = [15, 40]
export const FAN_WIDTH_M: readonly [number, number] = [10, 25]
/** Gentler than this the ground can carry a fan */
export const FAN_SLOPE_DEG = 20

const tanDeg = (d: number) => Math.tan((d * Math.PI) / 180)
export const BANK_SLOPE_TAN = tanDeg(BANK_SLOPE_DEG)
const ROCK_FROM_TAN = tanDeg(BANK_ROCK_FROM_DEG)
const ROCK_FULL_TAN = tanDeg(BANK_ROCK_FULL_DEG)
const OFFSET_FULL_TAN = tanDeg(40)

/**
 * Pitch of the bank lattice for a tier's terrainDensity (detail.ts GEOMETRY): 6 m from High, 4 m on Epic, 1.5 x on Medium,
 * none on Low (the phone floor keeps today's terrain)
 */
export function bankPitchFor(terrainDensity: number): number {
  if (terrainDensity >= 5) return 4
  if (terrainDensity >= 1.8) return BANK_PITCH_REF_M
  if (terrainDensity >= 1.3) return BANK_PITCH_REF_M * 1.5
  return 0
}

/** The most bank vertices one cell takes at a pitch: about 2 triangles each, 5.6 k at High */
export function bankCapFor(pitch: number): number {
  return Math.round(BANK_CAP * (BANK_PITCH_REF_M / pitch) ** 2)
}

/** ?w3dbanks=off with the dev hooks (w3ddev, or a dev build): today's lattice and colours */
export function banksOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dbanks') === 'off' && (dev || q.has('w3ddev'))
}

/** A hash of two integers and a salt, 0..1 */
export function hash2(i: number, j: number, salt = 0): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** The bank point of world grid cell (i, j): the grid node moved by the cell's own hash, +-BANK_JITTER x pitch each way */
export function bankPoint(i: number, j: number, pitch: number): [number, number] {
  return [(i + (hash2(i, j, 1) * 2 - 1) * BANK_JITTER) * pitch, (j + (hash2(i, j, 2) * 2 - 1) * BANK_JITTER) * pitch]
}

/** tan of the DEM slope at a point (central differences over +-e) */
export function demTan(dem: (x: number, z: number) => number, x: number, z: number, e = 2.5): number {
  return Math.hypot(dem(x + e, z) - dem(x - e, z), dem(x, z + e) - dem(x, z - e)) / (2 * e)
}

export interface BankSearch {
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  pitch: number
  dem(x: number, z: number): number
  /** Metres to the nearest road centre line (Infinity: no road near) */
  roadDist(x: number, z: number): number
  /** True where no vertex may stand (water) */
  skip?: (x: number, z: number) => boolean
}

/**
 * Bank candidates of a cell, x z pairs: world-grid cells whose jittered point stands inside the bounds (a pitch off the
 * border), within BANK_REACH_M of a road and BANK_MIN_ROAD_M clear of it, on DEM steeper than BANK_SLOPE_DEG. Yields now
 * and then; the worker still drops those that crowd a row, the border or the water
 */
export function* planBankPoints(s: BankSearch): Generator<void, Float64Array> {
  const { bounds: b, pitch } = s
  const out: number[] = []
  const i0 = Math.floor(b.minX / pitch)
  const i1 = Math.ceil(b.maxX / pitch)
  const j0 = Math.floor(b.minZ / pitch)
  const j1 = Math.ceil(b.maxZ / pitch)
  const found: number[] = []
  let n = 0
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      if (++n % 128 === 0) yield
      const [x, z] = bankPoint(i, j, pitch)
      if (Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z) < pitch) continue
      const d = s.roadDist(x, z)
      if (!(d <= BANK_REACH_M) || d < BANK_MIN_ROAD_M) continue
      // Thinning with distance, by the point's own hash
      const rank = hash2(i, j, 9)
      if (rank >= 1 - (1 - BANK_THIN_KEEP) * smoothstep(BANK_THIN_FROM_M, BANK_REACH_M, d)) continue
      if (s.skip && s.skip(x, z)) continue
      if (demTan(s.dem, x, z, pitch * 0.5) <= BANK_SLOPE_TAN) continue
      found.push(x, z, rank)
    }
  }
  // Over the cap: the lowest hashes stay (the same points whatever order they were found in)
  const cap = bankCapFor(pitch)
  const total = found.length / 3
  const cut = total > cap ? cap / total : 1
  for (let k = 0; k < total; k++) if (found[3 * k + 2] < cut) out.push(found[3 * k], found[3 * k + 1])
  return Float64Array.from(out)
}

/**
 * The offset of a bank vertex along the ground's normal, as a height change: +-BANK_OFFSET_M from a hash of the point, scaled
 * by how far the slope is over BANK_SLOPE_DEG, zero within BANK_OFFSET_FROM_M of the road
 */
export function bankOffsetM(x: number, z: number, tanSlope: number, roadD: number): number {
  const k = smoothstep(BANK_SLOPE_TAN, OFFSET_FULL_TAN, tanSlope) * smoothstep(BANK_OFFSET_FROM_M, BANK_OFFSET_FULL_M, roadD)
  if (k <= 0) return 0
  const r = hash2(Math.round(x * 8), Math.round(z * 8), 3) * 2 - 1
  // Normal direction as a height change: the vertical share of a normal offset is o / ny = o x sqrt(1 + tan^2)
  return r * BANK_OFFSET_M * k * Math.sqrt(1 + tanSlope * tanSlope)
}

/** How much of a rock face the slope makes: 0 under BANK_ROCK_FROM_DEG, 1 over BANK_ROCK_FULL_DEG */
export function rockSlopeShare(tanSlope: number): number {
  return smoothstep(ROCK_FROM_TAN, ROCK_FULL_TAN, tanSlope)
}

/** Smooth 1-D value noise from the hash of the integers around t, 0..1 */
function noise1(t: number, salt: number): number {
  const i = Math.floor(t)
  const f = t - i
  const u = f * f * (3 - 2 * f)
  const a = hash2(i, salt, 11)
  const b = hash2(i + 1, salt, 11)
  return a + (b - a) * u
}

/** What a scree fan seeds from a rock face: length and width, from the face's coarse cell (12 m) */
export function fanSeed(x: number, z: number): { len: number; width: number; salt: number } {
  const ci = Math.floor(x / 12)
  const cj = Math.floor(z / 12)
  const salt = Math.floor(hash2(ci, cj, 5) * 1e6)
  return {
    len: FAN_LEN_M[0] + (FAN_LEN_M[1] - FAN_LEN_M[0]) * hash2(ci, cj, 6),
    width: FAN_WIDTH_M[0] + (FAN_WIDTH_M[1] - FAN_WIDTH_M[0]) * hash2(ci, cj, 7),
    salt,
  }
}

/**
 * The scree fan weight of a gentle point that has a rock face `up` metres up-slope (from the face's foot, at (fx, fz)) with
 * the contour running along (cx, cz): strongest near the face, gone by the fan's seeded length, in tongues as wide as its
 * seeded width
 */
export function fanWeight(up: number, fx: number, fz: number, cx: number, cz: number): number {
  const seed = fanSeed(fx, fz)
  const along = 1 - smoothstep(seed.len * 0.45, seed.len, up)
  if (along <= 0) return 0
  const lateral = (fx * cx + fz * cz) / seed.width
  return along * smoothstep(0.3, 0.6, noise1(lateral, seed.salt))
}

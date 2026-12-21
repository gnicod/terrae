// World v2 S8: mountains you can read, the near half (colour only, R0 and R1 terrain vertices).
//
//   - Snow patches. Under the snow line the DEM's hollows keep a patch of snow (a cirque floor, a gully, the lee of a ridge): a vertex
//     whose neighbours 60 m round stand higher than it does, on ground the snow can rest on, within SNOW_BELOW_M under the effective
//     snow line (ground-look.ts snowLineAt: the cell's line, 250 m lower on the shady side). The weight is geometry only (once per
//     cell); the line, the ragged edge and the colour are applied on every paint, so a season moves the patches with the line.
//   - Scree further out. F2 (cell-banks.ts) lays fans only within 60 m of a road. Here the same rule runs on every other vertex of
//     the cell: a gentle point with a rock face up-slope gets a fan, FAN_SCALE times longer and wider than the roadside ones (the same
//     seeded tongues, on coordinates divided by FAN_SCALE), painted with F2's own fan colour (paintBank), so the cirque below a cliff
//     reads as scree and not as meadow.
// Pure DEM arithmetic: 0 calls, 0 triangles, 0 textures. The cost is the pass over the cell (one DEM read a node of a 60 m lattice for the
// hollows, only when some vertex is within reach of the snow line; a few per probe for the fans, only on cells with a rock face).
import * as THREE from 'three'
import { BANK_REACH_M, BANK_ROCK_FROM_DEG, FAN_SLOPE_DEG, fanWeight, hash2 } from '../v2/cell-banks'
import { SNOW } from '../shared-scene/gouache'
import { bareShareOf } from './cell-banks'

/** A cell with fewer vertices steeper than FACE_NY has no rock face to put a fan under */
const FACE_NY = Math.cos(((BANK_ROCK_FROM_DEG + 2) * Math.PI) / 180)
const FACE_MIN_VERTS = 3
/** The cell must have some vertex with a slope for either effect (cos of 12 degrees) */
const SLOPE_NY = 0.978
/** Hollows: the DEM is read this far round a vertex, and the mean of the four reads must stand this much over the vertex (metres) */
export const HOLLOW_D_M = 60
export const HOLLOW_LAP_M: readonly [number, number] = [1.2, 4.5]
/** Snow rests on ground flatter than this (normal y), fully below the second */
export const HOLLOW_NY: readonly [number, number] = [0.8, 0.88]
/** Patches reach this far under the snow line (full from the second, metres under) */
export const SNOW_BELOW_M = 300
export const SNOW_FULL_BELOW_M = 140
/** How white a full patch goes, and the ragged edge: value noise over this cell (m) cut between these two */
export const SNOW_PAINT = 0.85
export const SNOW_NOISE_CELL_M = 55
export const SNOW_NOISE_CUT: readonly [number, number] = [0.3, 0.5]
/** Far fans: lengths and widths of F2's seeds times this */
export const FAN_SCALE = 6
/** The up-slope probes of a far fan (m) and the DEM step the slope along them is read over */
const FAR_FAN_PROBES = [30, 60, 90, 120, 160, 200, 250]
const PROBE_E_M = 6
/** The steep-vertex map the far fans' probes test first (m a grid cell) */
const FACE_GRID_M = 40
const FAN_FLAT_TAN = Math.tan((FAN_SLOPE_DEG * Math.PI) / 180)
const FACE_TAN = Math.tan(((BANK_ROCK_FROM_DEG + 4) * Math.PI) / 180)

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The weights of a cell's vertices: snow hollows and far scree fans (0 .. 1, geometry only) */
export interface MountainPaint {
  snow: Float32Array
  fan: Float32Array
  hollows: number
  fans: number
}

export interface MountainInput {
  n: number
  xz: ArrayLike<number>
  /** Absolute heights of the vertices (the colour's altitude) and the mesh normals (x y z a vertex) */
  y(i: number): number
  normal: ArrayLike<number>
  dem(x: number, z: number): number
  /** Metres to the nearest road edge (Infinity: none near); vertices within BANK_REACH_M keep F2's fans */
  edgeDist(x: number, z: number): number
  /** The snow line a vertex stands under, metres (Infinity: the cell has none): lets the pass skip vertices far under it */
  snowLineAt(x: number, z: number, nz: number): number
}

/** Concavity of the DEM at a point: how far the mean of four reads HOLLOW_D_M round stands over it (metres, > 0 in a hollow) */
export function hollowLap(dem: (x: number, z: number) => number, x: number, z: number, d = HOLLOW_D_M): number {
  return (dem(x + d, z) + dem(x - d, z) + dem(x, z + d) + dem(x, z - d)) * 0.25 - dem(x, z)
}

/** Hollow weight from the concavity and the slope */
export function hollowWeight(lap: number, ny: number): number {
  return smooth(HOLLOW_LAP_M[0], HOLLOW_LAP_M[1], lap) * smooth(HOLLOW_NY[0], HOLLOW_NY[1], ny)
}

/** Snow patch and far fan weights of every vertex; null for a cell with no slope worth the pass */
export function* mountainPaintSteps(a: MountainInput): Generator<void, MountainPaint | null> {
  let sloped = 0
  let faces = 0
  for (let i = 0; i < a.n; i++) {
    const ny = a.normal[3 * i + 1]
    if (ny < SLOPE_NY) sloped++
    if (ny < FACE_NY) faces++
  }
  if (sloped < 8) return null
  const snow = new Float32Array(a.n)
  const fan = new Float32Array(a.n)
  let hollows = 0
  let fans = 0
  const fans0 = faces >= FACE_MIN_VERTS
  // A coarse map of where this cell's steep vertices are: a probe point with none of them within a grid cell skips its DEM reads
  // (probes outside the cell's box still read the DEM)
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < a.n; i++) {
    const x = a.xz[2 * i]
    const z = a.xz[2 * i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  // below this no vertex is within reach of the snow line, whatever its aspect (probed at the box corners and middle)
  let snowFloor = Infinity
  for (const [px, pz] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ], [(minX + maxX) / 2, (minZ + maxZ) / 2]]) {
    snowFloor = Math.min(snowFloor, a.snowLineAt(px, pz, -1), a.snowLineAt(px, pz, 1))
  }
  snowFloor -= SNOW_BELOW_M
  const gw = Math.max(1, Math.ceil((maxX - minX) / FACE_GRID_M) + 1)
  const gh = Math.max(1, Math.ceil((maxZ - minZ) / FACE_GRID_M) + 1)
  const faceGrid = new Uint8Array(gw * gh)
  if (fans0) {
    for (let i = 0; i < a.n; i++) {
      if (a.normal[3 * i + 1] >= FACE_NY) continue
      faceGrid[Math.floor((a.xz[2 * i + 1] - minZ) / FACE_GRID_M) * gw + Math.floor((a.xz[2 * i] - minX) / FACE_GRID_M)] = 1
    }
  }
  // The concavity field on a world-anchored lattice HOLLOW_D_M apart (so neighbouring cells agree), built on the first vertex that
  // needs it: one DEM read a node (plus the ring round the box) instead of five a vertex, and none for a cell with no snow in reach.
  // A vertex bilinearly reads the four nodes round it.
  let lapGrid: Float32Array | null = null
  let lapI0 = 0
  let lapJ0 = 0
  let lapW = 0
  const lapAt = (x: number, z: number): number => {
    if (!lapGrid) {
      lapI0 = Math.floor(minX / HOLLOW_D_M) - 1
      lapJ0 = Math.floor(minZ / HOLLOW_D_M) - 1
      lapW = Math.floor(maxX / HOLLOW_D_M) + 2 - lapI0 + 1
      const lapH = Math.floor(maxZ / HOLLOW_D_M) + 2 - lapJ0 + 1
      const hs = new Float32Array(lapW * lapH)
      for (let j = 0; j < lapH; j++) for (let i = 0; i < lapW; i++) hs[j * lapW + i] = a.dem((lapI0 + i) * HOLLOW_D_M, (lapJ0 + j) * HOLLOW_D_M)
      lapGrid = new Float32Array(lapW * lapH)
      for (let j = 1; j < lapH - 1; j++) {
        for (let i = 1; i < lapW - 1; i++) {
          const k = j * lapW + i
          lapGrid[k] = (hs[k + 1] + hs[k - 1] + hs[k + lapW] + hs[k - lapW]) * 0.25 - hs[k]
        }
      }
    }
    const u = x / HOLLOW_D_M - lapI0
    const v = z / HOLLOW_D_M - lapJ0
    const i = Math.floor(u)
    const j = Math.floor(v)
    const fx = u - i
    const fz = v - j
    const k = j * lapW + i
    return (lapGrid[k] * (1 - fx) + lapGrid[k + 1] * fx) * (1 - fz) + (lapGrid[k + lapW] * (1 - fx) + lapGrid[k + lapW + 1] * fx) * fz
  }
  const faceNear = (px: number, pz: number): boolean => {
    const cx = Math.floor((px - minX) / FACE_GRID_M)
    const cz = Math.floor((pz - minZ) / FACE_GRID_M)
    if (cx < 0 || cz < 0 || cx >= gw || cz >= gh) return true
    for (let dz = -1; dz <= 1; dz++) {
      const zz = cz + dz
      if (zz < 0 || zz >= gh) continue
      for (let dx = -1; dx <= 1; dx++) {
        const xx = cx + dx
        if (xx >= 0 && xx < gw && faceGrid[zz * gw + xx]) return true
      }
    }
    return false
  }
  for (let i = 0; i < a.n; i++) {
    if (i % 512 === 0) yield
    const x = a.xz[2 * i]
    const z = a.xz[2 * i + 1]
    const ny = a.normal[3 * i + 1]
    // Hollows: flat enough for snow, high enough to be near the line (cheap tests first), then concave
    if (ny >= HOLLOW_NY[0] && a.y(i) > snowFloor) {
      const line = a.snowLineAt(x, z, a.normal[3 * i + 2])
      if (a.y(i) > line - SNOW_BELOW_M) {
        const lap = lapAt(x, z)
        if (lap > HOLLOW_LAP_M[0]) {
          const w = hollowWeight(lap, ny)
          if (w > 0.02) {
            snow[i] = w
            hollows++
          }
        }
      }
    }
    // Far fans: a gentle point beyond F2's reach with a rock face up-slope
    if (!fans0 || ny < 0.9) continue
    // up-slope direction from the mesh normal (the height gradient is (-nx, -nz) / ny)
    const gx = -a.normal[3 * i] / ny
    const gz = -a.normal[3 * i + 2] / ny
    const g = Math.hypot(gx, gz)
    if (g < 0.06 || g > FAN_FLAT_TAN * 1.2) continue
    const ux = gx / g
    const uz = gz / g
    for (const d of FAR_FAN_PROBES) {
      const px = x + ux * d
      const pz = z + uz * d
      if (!faceNear(px, pz)) continue
      const slope = Math.abs(a.dem(px + ux * PROBE_E_M, pz + uz * PROBE_E_M) - a.dem(px - ux * PROBE_E_M, pz - uz * PROBE_E_M)) / (2 * PROBE_E_M)
      if (slope < FACE_TAN) continue
      const w = fanWeight(d / FAN_SCALE, px / FAN_SCALE, pz / FAN_SCALE, -uz, ux) * (1 - smooth(FAN_FLAT_TAN * 0.9, FAN_FLAT_TAN * 1.2, g))
      if (w > 0.02 && a.edgeDist(x, z) > BANK_REACH_M) {
        fan[i] = w
        fans++
      }
      break
    }
  }
  return { snow, fan, hollows, fans }
}

/** Smooth 2-D value noise from the hash of the integers round a point, 0 .. 1 */
export function patchNoise(x: number, z: number): number {
  const px = x / SNOW_NOISE_CELL_M
  const pz = z / SNOW_NOISE_CELL_M
  const i = Math.floor(px)
  const j = Math.floor(pz)
  const fx = px - i
  const fz = pz - j
  const u = fx * fx * (3 - 2 * fx)
  const v = fz * fz * (3 - 2 * fz)
  const a = hash2(i, j, 21)
  const b = hash2(i + 1, j, 21)
  const c = hash2(i, j + 1, 21)
  const d = hash2(i + 1, j + 1, 21)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** Ground the snow lies on as itself: bare and meadow ground, never a wood, a field, a village, water or a built-up code */
function snowOk(code: number): boolean {
  return bareShareOf(code) >= 0.7
}

/**
 * Lays a hollow's snow patch over a vertex colour in place; false when nothing changed. `line` is the effective snow line here,
 * `w` the vertex's hollow weight; snow-bright colours keep their colour
 */
export function paintHollowSnow(out: THREE.Color, w: number, alt: number, line: number, code: number, x: number, z: number): boolean {
  if (w <= 0.02 || !snowOk(code)) return false
  const k = w * smooth(line - SNOW_BELOW_M, line - SNOW_FULL_BELOW_M, alt) * smooth(SNOW_NOISE_CUT[0], SNOW_NOISE_CUT[1], patchNoise(x, z))
  if (k <= 0.01) return false
  if (0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b > 0.7) return false
  out.lerp(SNOW, Math.min(1, k) * SNOW_PAINT)
  return true
}

// World v2 ground detail (L1, L1c): the noise behind withGroundDetail (terrain-look.ts) and a TS twin of its maths, so the amplitudes
// and the luminance can be tested without a GPU.
//
// One 256x256 RGBA texture (256 KB, mip-mapped, tiling), four periodic noises that already have unit spread:
//   R  4 cells per tile   G 10 cells   B 16 cells   A 48 cells
// The shader reads it three times at tile sizes that are not multiples of each other and under 3-4-5 rotations, so no repeat shows
// over 200 m: read A 160 m (R 40 m, G 16 m, B 10 m), read B 96 m rotated (R 24 m, G 9.6 m, B 6 m, A 2 m), read C 40 m rotated
// (R 10 m, G 4 m, B 2.5 m, A 0.83 m). L1c moved the energy down the scales: a lawn beside the road is 3-6 m wide and a 10-40 m
// patch is one flat tone across it, so what the rider sees inside a lawn is the 2.5-6 m clumps (B) and the 4 m swathes (G), with the
// 10-40 m channels only carrying the slow hue and the big light and dark swathes. 256 texels keep A at 5 texels per cell.
// Mips take the fine channels to their mean (0.5 = no change) at distance on their own.
import * as THREE from 'three'

export const NOISE_SIZE = 256
/** Cells per tile of each channel */
export const NOISE_CELLS = [4, 10, 16, 48] as const
/** Tile sizes (m) of the three reads */
export const TILE_PATCH_A = 160
export const TILE_PATCH_B = 96
export const TILE_SPECKLE = 40
/** A stored byte is 0.5 + spread * 0.16 (spread has std 1): the shader decodes (t - 0.5) / 0.16 */
export const NOISE_STORE = 0.16
const unit = <T extends readonly number[]>(w: T): T => {
  const n = Math.sqrt(w.reduce((a, b) => a + b * b, 0))
  return w.map((x) => x / n) as unknown as T
}
/**
 * Patch weights: read A R 40 m, G 16 m, B 10 m; read B R 24 m, G 9.6 m, B 6 m; read C R 10 m, G 4 m, B 2.5 m. Normalised to a sum of
 * squares of 1, so the patch value has std 1. L1c: 2/3 of the energy sits at 10 m and below (L1b: half), the 2.5 m clumps lead
 */
export const PATCH_W = unit([0.2, 0.25, 0.2, 0.2, 0.3, 0.32, 0.36, 0.45, 0.55] as const)
/** Hue weights: the slow channels only (R of read A, B, C = 40, 24, 10 m), so the straw and moss swathes drift over 10-40 m; unit spread */
export const HUE_W = unit([0.7, 0.55, 0.45] as const)
/** Speckle weights: read B A (2 m tufts) and read C A (0.83 m grain); sum of squares 1 */
export const SPECKLE_W = [0.6, 0.8] as const
/**
 * Value amplitudes per 1 std, in LINEAR light before the frame's tone curve. Measured through the render tool (post full, ACES) a
 * linear change shows at about 0.3 of its size on screen (L1b: the L1 value of 3 % / 2 % showed as 1 % and measured 0.5-1.5 /255 of
 * the frame): patches 0.5 in LOG light (L1c: exp(0.5 n - 0.125), mean 1, 0.37x at -2 std, 2.4x at +2 std; L1c first try was a linear 0.36 and measured +1 /255 of texture in a lawn), speckle 22 % (half of it in the mown band). The weights lean on the 2.5-10 m clumps: a lawn beside the road is 3-6 m
 * wide and a 40 m patch is one flat tone across it. Patches over speckle: the target render has broad light and dark swathes, no grain
 */
export const PATCH_AMP = 0.5
export const SPECKLE_AMP = 0.22
/** The mown band keeps this share of the patches calm (1 = flat) and this share of the speckle, and lifts the value by MOWN_LIFT */
/** The value multiplier is clamped to this range (a 3.3 std patch at 26 % would otherwise go black) */
export const VALUE_MIN = 0.35
export const VALUE_MAX = 2.6
export const MOWN_CALM_PATCH = 0.1
export const MOWN_CALM_SPECKLE = 0.5
export const MOWN_LIFT = 0.08
/** Hue drift of a patch at 1 std towards straw or moss (share of the tint) */
export const DRIFT = 0.5
/** Dry swathes read a little lighter, wet ones a little darker: value per 1 std of the hue channel (linear) */
export const HUE_VALUE = 0.1
/** The forest floor (aWood = 1): darker, warmer, greyer; the patches clump up a little more (needle beds) */
export const WOOD_DARK = 0.12
export const WOOD_GREY = 0.45
export const WOOD_CLUMP = 0.3
/** The speckle fades out between these view distances (m) */
export const SPECKLE_FADE_M: readonly [number, number] = [25, 60]
/** The origin snaps to multiples of this: a common multiple of every tile and of the rotated tiles (3-4-5), so a snap never shifts the pattern */
export const ORIGIN_SNAP_M = 4800

/** The 3-4-5 rotations of the second and third read (rational, so an origin snap of 4800 m stays an exact number of tiles) */
export const ROT_B = [0.6, -0.8, 0.8, 0.6] as const
export const ROT_C = [0.8, -0.6, 0.6, 0.8] as const

function mulberry32(a: number): () => number {
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const sm = (t: number) => t * t * (3 - 2 * t)

/** Periodic value noise, N cells per tile, sampled at tile fraction (u, v); lattice values `lat` (N*N) */
function periodic(lat: Float32Array, n: number, u: number, v: number): number {
  const x = u * n
  const y = v * n
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = sm(x - ix)
  const fy = sm(y - iy)
  const x0 = ((ix % n) + n) % n
  const y0 = ((iy % n) + n) % n
  const x1 = (x0 + 1) % n
  const y1 = (y0 + 1) % n
  const a = lat[y0 * n + x0] + (lat[y0 * n + x1] - lat[y0 * n + x0]) * fx
  const b = lat[y1 * n + x0] + (lat[y1 * n + x1] - lat[y1 * n + x0]) * fx
  return a + (b - a) * fy
}

/** The texels: RGBA bytes, each channel centred on 128 with the std NOISE_STORE (clipped at about 3 std) */
export function groundNoiseBytes(): Uint8Array {
  const bytes = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4)
  for (let c = 0; c < 4; c++) {
    const n = NOISE_CELLS[c]
    const rnd = mulberry32(0x9e3779b1 + c * 7919)
    const lat = new Float32Array(n * n)
    for (let i = 0; i < lat.length; i++) lat[i] = rnd() * 2 - 1
    const v = new Float32Array(NOISE_SIZE * NOISE_SIZE)
    let sum = 0
    for (let j = 0; j < NOISE_SIZE; j++) {
      for (let i = 0; i < NOISE_SIZE; i++) {
        const s = periodic(lat, n, i / NOISE_SIZE, j / NOISE_SIZE)
        v[j * NOISE_SIZE + i] = s
        sum += s
      }
    }
    const mean = sum / v.length
    let ss = 0
    for (let i = 0; i < v.length; i++) ss += (v[i] - mean) * (v[i] - mean)
    const std = Math.sqrt(ss / v.length) || 1
    for (let i = 0; i < v.length; i++) {
      const t = 0.5 + ((v[i] - mean) / std) * NOISE_STORE
      bytes[4 * i + c] = Math.max(0, Math.min(255, Math.round(t * 255)))
    }
  }
  return bytes
}

let texture: THREE.DataTexture | null = null

/** The shared noise texture (made once; the terrain and the far ground read the same one) */
export function groundNoiseTexture(): THREE.DataTexture {
  if (texture) return texture
  const t = new THREE.DataTexture(groundNoiseBytes(), NOISE_SIZE, NOISE_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.wrapS = THREE.RepeatWrapping
  t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = 4
  t.needsUpdate = true
  texture = t
  return t
}

/** Uniforms shared by every ground detail material */
export const GROUND_DETAIL = {
  gdNoise: { value: null as THREE.Texture | null },
  /** World xz minus this is the shader's coordinate: a CPU-side origin snapped to ORIGIN_SNAP_M near the rider, so the numbers stay small */
  gdOrigin: { value: new THREE.Vector2(0, 0) },
  /** 0 spring moss .. 1 dry straw */
  gdDry: { value: 0.7 },
}

/** Straw weight by season (drifting patches lean to straw in a dry season, to moss in a wet one) */
export const DRY_BY_SEASON: Record<string, number> = { spring: 0.25, summer: 0.75, autumn: 0.9, winter: 0.45 }

/** Snap the origin to the rider (only moves when the rider crosses a snap cell) and set the season's dryness */
export function setGroundDetail(riderX: number, riderZ: number, season: string): void {
  GROUND_DETAIL.gdOrigin.value.set(Math.round(riderX / ORIGIN_SNAP_M) * ORIGIN_SNAP_M, Math.round(riderZ / ORIGIN_SNAP_M) * ORIGIN_SNAP_M)
  GROUND_DETAIL.gdDry.value = DRY_BY_SEASON[season] ?? 0.7
}

// ---- TS twin of the shader's noise reads (the tests sample the same texels the GPU would) ----

/** Bilinear read of the byte texture at tile fraction (u, v), wrapping: the four channels decoded to unit spread */
export function readNoise(bytes: Uint8Array, u: number, v: number): [number, number, number, number] {
  const x = (u - Math.floor(u)) * NOISE_SIZE - 0.5
  const y = (v - Math.floor(v)) * NOISE_SIZE - 0.5
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const at = (i: number, j: number, c: number) => bytes[4 * (((j + NOISE_SIZE) % NOISE_SIZE) * NOISE_SIZE + ((i + NOISE_SIZE) % NOISE_SIZE)) + c]
  const out: [number, number, number, number] = [0, 0, 0, 0]
  for (let c = 0; c < 4; c++) {
    const a = at(ix, iy, c) + (at(ix + 1, iy, c) - at(ix, iy, c)) * fx
    const b = at(ix, iy + 1, c) + (at(ix + 1, iy + 1, c) - at(ix, iy + 1, c)) * fx
    out[c] = ((a + (b - a) * fy) / 255 - 0.5) / NOISE_STORE
  }
  return out
}

function readA(bytes: Uint8Array, x: number, z: number): [number, number, number, number] {
  return readNoise(bytes, x / TILE_PATCH_A + 0.37, z / TILE_PATCH_A + 0.61)
}
function readB(bytes: Uint8Array, x: number, z: number): [number, number, number, number] {
  return readNoise(bytes, (ROT_B[0] * x + ROT_B[1] * z) / TILE_PATCH_B + 0.13, (ROT_B[2] * x + ROT_B[3] * z) / TILE_PATCH_B + 0.71)
}
function readC(bytes: Uint8Array, x: number, z: number): [number, number, number, number] {
  return readNoise(bytes, (ROT_C[0] * x + ROT_C[1] * z) / TILE_SPECKLE + 0.29, (ROT_C[2] * x + ROT_C[3] * z) / TILE_SPECKLE + 0.83)
}

/** Patch noise (std 1) at a shader-local metre coordinate */
export function patchAt(bytes: Uint8Array, x: number, z: number): number {
  const a = readA(bytes, x, z)
  const b = readB(bytes, x, z)
  const c = readC(bytes, x, z)
  return PATCH_W[0] * a[0] + PATCH_W[1] * a[1] + PATCH_W[2] * a[2] + PATCH_W[3] * b[0] + PATCH_W[4] * b[1] + PATCH_W[5] * b[2] + PATCH_W[6] * c[0] + PATCH_W[7] * c[1] + PATCH_W[8] * c[2]
}

/** Hue noise (std 1): the slow swathes, positive = towards straw */
export function hueAt(bytes: Uint8Array, x: number, z: number): number {
  return HUE_W[0] * readA(bytes, x, z)[0] + HUE_W[1] * readB(bytes, x, z)[0] + HUE_W[2] * readC(bytes, x, z)[0]
}

/** Speckle noise (std 1) at a shader-local metre coordinate */
export function speckleAt(bytes: Uint8Array, x: number, z: number): number {
  return SPECKLE_W[0] * readB(bytes, x, z)[3] + SPECKLE_W[1] * readC(bytes, x, z)[3]
}

/**
 * The value factor the shader multiplies the colour by (hue drift and slope tint keep the luma): 1 + amp * noise, calmed in the
 * mown band. `hue` (std 1) adds HUE_VALUE of itself, `wood` (0-1) darkens and clumps
 */
export function valueFactor(patch: number, speckle: number, viewDist: number, mown: number, withSpeckle: boolean, hue = 0, wood = 0): number {
  const t = Math.max(0, Math.min(1, (viewDist - SPECKLE_FADE_M[0]) / (SPECKLE_FADE_M[1] - SPECKLE_FADE_M[0])))
  const fade = 1 - t * t * (3 - 2 * t)
  const sp = withSpeckle ? SPECKLE_AMP * speckle * (0.8 + 0.2 * patch) * fade * (1 - MOWN_CALM_SPECKLE * mown) : 0
  const amp = PATCH_AMP * (1 + WOOD_CLUMP * wood)
  return Math.max(VALUE_MIN, Math.min(VALUE_MAX, Math.exp(amp * patch * (1 - MOWN_CALM_PATCH * mown) - 0.5 * amp * amp) + sp + HUE_VALUE * hue * (1 - mown) - WOOD_DARK * wood + MOWN_LIFT * mown))
}

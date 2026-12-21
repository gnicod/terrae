// Per-style seamless procedural texture packs (terrain brushstrokes/flock, barrel-tile roofs/stucco, foliage clusters).
// Pure THREE.DataTexture generation with zero DOM dependencies so it runs identically in WebGL and Node unit tests.
import * as THREE from 'three'

export interface StyleTexturePack {
  readonly mode: number
  readonly terrain: THREE.DataTexture
  readonly arch: THREE.DataTexture
  readonly foliage: THREE.DataTexture
}

const TEX_SIZE = 256
const cache = new Map<number, StyleTexturePack>()

const clampByte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)))

/** Periodic integer hash so noise wraps seamlessly across UV boundaries [0, period) */
function hash2(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period
  const y = ((iy % period) + period) % period
  let h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177)) >>> 0
  h = (h ^ (h >>> 13)) >>> 0
  h = Math.imul(h, 1274126177) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth seamless periodic 2D value noise in [0, 1] */
function pNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period
  const y = v * period
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const n00 = hash2(ix, iy, period, seed)
  const n10 = hash2(ix + 1, iy, period, seed)
  const n01 = hash2(ix, iy + 1, period, seed)
  const n11 = hash2(ix + 1, iy + 1, period, seed)
  const nx0 = n00 + (n10 - n00) * sx
  const nx1 = n01 + (n11 - n01) * sx
  return nx0 + (nx1 - nx0) * sy
}

/** Tileable multi-octave fBm in [0, 1] */
function pFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let freq = basePeriod
  for (let o = 0; o < octaves; o++) {
    sum += pNoise(u, v, freq, seed + o * 101) * amp
    norm += amp
    amp *= 0.5
    freq *= 2
  }
  return sum / norm
}

/** Anisotropic brushstroke fBm rotated by integer lattice slope for clean painterly sweeps */
function pBrush(u: number, v: number, seed: number): number {
  const s = (u + v) % 1
  const t = ((v - u) % 1 + 1) % 1
  const stroke = pNoise(s, t * 3 > 1 ? (t * 3) % 1 : t * 3, 6, seed)
  const fine = pNoise(s, ((t * 5) % 1 + 1) % 1, 14, seed + 17)
  const dab = pNoise(u, v, 8, seed + 53)
  return stroke * 0.52 + fine * 0.28 + dab * 0.20
}

function makeTexture(data: Uint8Array, size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = size > 1
  tex.anisotropy = size > 1 ? 4 : 1
  tex.needsUpdate = true
  return tex
}

function makeNeutralPack(mode: number): StyleTexturePack {
  const b = new Uint8Array([128, 128, 128, 128])
  return { mode, terrain: makeTexture(b, 1), arch: buildArchTex(1, 128), foliage: makeTexture(new Uint8Array(b), 1) }
}

function buildTerrainTex(mode: number): THREE.DataTexture {
  const s = TEX_SIZE
  const data = new Uint8Array(s * s * 4)
  for (let y = 0; y < s; y++) {
    const v = y / s
    for (let x = 0; x < s; x++) {
      const u = x / s
      let r = 0.5
      let g = 0.5
      let b = 0.5
      let a = 0.5
      if (mode === 1) {
        // Sunlit Painterly (Ghibli/BotW): lush sweeping directional gouache brushstrokes + painterly meadow dabs
        const macro = pBrush(u, v, 11)
        const dabs = pFbm(u, v, 6, 3, 29)
        const fineBristle = pNoise(((u + v * 0.5) % 1), ((v * 2) % 1), 24, 41)
        r = 0.5 + (macro - 0.5) * 0.68
        g = 0.5 + (fineBristle - 0.5) * 0.42
        b = 0.5 + (dabs - 0.5) * 0.64
        a = Math.max(0, Math.min(1, macro * 0.6 + dabs * 0.4))
      } else if (mode === 2) {
        // Tabletop Diorama: tactile model-railway wool flock / fine cork turf & miniature moss clumps
        const flockMacro = pFbm(u, v, 12, 3, 73)
        const corkGrain = pNoise(u, v, 64, 97) * 0.6 + pNoise(u, v, 32, 131) * 0.4
        const tuft = Math.max(0, pNoise(u, v, 16, 163) - 0.42) * 1.7
        r = 0.5 + (flockMacro - 0.5) * 0.52
        g = 0.5 + (corkGrain - 0.5) * 0.78
        b = 0.5 + (tuft - 0.35) * 0.48
        a = Math.max(0, Math.min(1, corkGrain * 0.65 + flockMacro * 0.35))
      } else if (mode === 3) {
        // Ligne Claire: clean subtle editorial paper grain & crisp graphic slope hatch ticks
        const flatTone = pNoise(u, v, 8, 211)
        const hatch = 0.5 + 0.5 * Math.sin((u * 18 + v * 18) * Math.PI * 2) * (0.3 + 0.7 * pNoise(u, v, 10, 223))
        r = 0.5 + (flatTone - 0.5) * 0.24
        g = 0.5 + (hatch - 0.5) * 0.28
        b = 0.5 + (flatTone - 0.5) * 0.16
        a = 0.5 + (flatTone - 0.5) * 0.22
      } else {
        // Crisp PBR Realism: sharp limestone strata, granular asphalt/soil micro-speckle & mineral variation
        const strata = pFbm(u, v, 10, 4, 307)
        const pebbles = pNoise(u, v, 64, 331) * 0.55 + pNoise(u, v, 28, 349) * 0.45
        const mineral = pNoise(u, v, 18, 373)
        r = 0.5 + (strata - 0.5) * 0.70
        g = 0.5 + (pebbles - 0.5) * 0.78
        b = 0.5 + (mineral - 0.5) * 0.52
        a = Math.max(0, Math.min(1, pebbles * 0.52 + strata * 0.48))
      }
      const idx = (y * s + x) * 4
      data[idx] = clampByte(r)
      data[idx + 1] = clampByte(g)
      data[idx + 2] = clampByte(b)
      data[idx + 3] = clampByte(a)
    }
  }
  return makeTexture(data, s)
}

function buildArchTex(mode: number, s = TEX_SIZE): THREE.DataTexture {
  const data = new Uint8Array(s * s * 4)
  for (let y = 0; y < s; y++) {
    const v = y / s
    for (let x = 0; x < s; x++) {
      const u = x / s
      // 1. Stone / Plaster wall masonry (`R` + `B`): staggered dressed stone courses + painterly/tactile stucco
      const coursesY = 8
      const blocksX = 4
      const row = Math.floor(v * coursesY)
      const uStag = (u * blocksX + (row % 2) * 0.5) % blocksX
      const fu = uStag - Math.floor(uStag)
      const fv = v * coursesY - row
      const mortar = (fu < 0.06 || fu > 0.94 || fv < 0.08 || fv > 0.92) ? 1 : 0
      const blkTone = hash2(Math.floor(uStag), row, blocksX * 2, 401 + mode * 17)
      const stucco = pFbm(u, v, 10, 3, 433 + mode * 19)

      // 2. Curved Roman barrel tiles (`G` + roof height contribution): 12 tiles across U, 10 stepped courses along V
      const tileU = (u * 12) % 1
      const tileV = (v * 10) % 1
      const tileIdx = Math.floor(u * 12)
      const courseIdx = Math.floor(v * 10)
      const barrel = Math.sin(tileU * Math.PI) // 0 in valley groove, 1 on barrel crest
      const courseStep = 1 - tileV * 0.45 // shadow overhang at bottom of each overlapping tile course
      const perTileVar = hash2(tileIdx, courseIdx, 12, 503 + mode * 23) - 0.5
      const ribDepth = mode === 2 ? 0.85 : mode === 4 ? 0.80 : mode === 1 ? 0.65 : 0.42
      const roofPattern = 0.5 + ((barrel * courseStep - 0.46) * 0.65 + perTileVar * 0.24) * ribDepth

      // Blend wall plaster vs dressed-block feel by mode
      const mortarStr = mode === 2 ? 0.26 : mode === 4 ? 0.22 : mode === 1 ? 0.14 : 0.10
      const wallR = 0.5 + (stucco - 0.5) * (mode === 1 ? 0.48 : 0.34) + (blkTone - 0.5) * 0.18 - mortar * mortarStr
      const wallB = 0.5 + (blkTone - 0.5) * 0.36 + (stucco - 0.5) * 0.24
      // Height field blends barrel-tile arches + masonry mortar grooves cleanly
      const height = Math.max(0, Math.min(1, barrel * 0.62 + courseStep * 0.22 + stucco * 0.16 - mortar * 0.18))

      const idx = (y * s + x) * 4
      data[idx] = clampByte(wallR)
      data[idx + 1] = clampByte(roofPattern)
      data[idx + 2] = clampByte(wallB)
      data[idx + 3] = clampByte(height)
    }
  }
  const tex = makeTexture(data, s)
  // Village material is viewed at grazing angles along a street. Let
  // mipmaps filter fine courses without requesting 4x anisotropy on HD.
  if (s < TEX_SIZE) tex.anisotropy = 1
  return tex
}

function buildFoliageTex(mode: number): THREE.DataTexture {
  const s = TEX_SIZE
  const data = new Uint8Array(s * s * 4)
  for (let y = 0; y < s; y++) {
    const v = y / s
    for (let x = 0; x < s; x++) {
      const u = x / s
      const scale = mode === 2 ? 20 : 12
      const clump = pFbm(u, v, scale, 3, 607 + mode * 31)
      const leaves = pNoise(u, v, scale * 2, 641 + mode * 13)
      const tipWarm = Math.max(0, clump * 0.65 + leaves * 0.35 - 0.42) * 1.4
      const contrast = mode === 2 ? 0.85 : mode === 1 ? 0.72 : 0.55
      const r = 0.5 + (clump - 0.5) * contrast
      const g = 0.5 + (leaves - 0.5) * (mode === 2 ? 0.82 : 0.58)
      const b = 0.5 + (tipWarm - 0.25) * 0.62
      const a = Math.max(0, Math.min(1, clump * 0.6 + leaves * 0.4))

      const idx = (y * s + x) * 4
      data[idx] = clampByte(r)
      data[idx + 1] = clampByte(g)
      data[idx + 2] = clampByte(b)
      data[idx + 3] = clampByte(a)
    }
  }
  return makeTexture(data, s)
}

/** Return (and lazily build/cache) the 3-texture procedural relief pack for a style mode (0..4) */
export function getStyleTexturePack(mode: number): StyleTexturePack {
  const key = Math.max(0, Math.min(4, Math.round(mode)))
  const existing = cache.get(key)
  if (existing) return existing
  const pack: StyleTexturePack = key === 0
    ? makeNeutralPack(0)
    : {
        mode: key,
        terrain: buildTerrainTex(key),
        arch: buildArchTex(key),
        foliage: buildFoliageTex(key),
      }
  cache.set(key, pack)
  return pack
}

/** Dispose all cached procedural style textures on teardown if desired */
export function disposeStyleTextures(): void {
  for (const pack of cache.values()) {
    pack.terrain.dispose()
    pack.arch.dispose()
    pack.foliage.dispose()
  }
  cache.clear()
}

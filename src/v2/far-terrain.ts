// World v2 far terrain (job J6): the R2 ground as one regular grid on the session frame, a vertex every
// `step` metres on a lattice fixed to the frame's origin (so a rebuild around another centre lands its
// vertices on the same spots and the ground does not shimmer). Pure; the heights come from a callback
// (the z10 DEM) and the build yields between rows (Steps), so a Slicer can run it in pieces.
import { pause, stepLabel, type Steps } from '../shared/steps'

/** GP1 dense terrain: the far grid's step by terrainDensity (Epic 5, Ultra 2.5, High 1.8, Medium 1.3, Low 1); z10 is ~108 m a pixel at 45 degrees N */
export const DENSE_FAR_STEP: ReadonlyArray<{ from: number; step: number }> = [
  { from: 5, step: 80 },
  { from: 3.5, step: 90 },
  { from: 2.5, step: 100 },
  { from: 1.8, step: 140 },
  { from: 1.3, step: 180 },
  { from: 0, step: 220 },
]

/** The far grid's step in metres by terrain density (v1's farStep: 360 m, finer on denser tiers); `dense` = GP1's DENSE_FAR_STEP */
export function farGridStep(density: number, dense = false): number {
  if (dense) return (DENSE_FAR_STEP.find((r) => density >= r.from) ?? DENSE_FAR_STEP[DENSE_FAR_STEP.length - 1]).step
  return Math.max(160, Math.round(360 / Math.sqrt(Math.max(1, density)) / 20) * 20)
}

/** A vertex this far under the DEM's sea level and wetter is sea floor (not a polder or a low plain) */
export const SEA_WET_M = 2
/** The sea needs this many vertices of floor deeper than SEA_DEEP_M to count (a puddle is not an ocean) */
export const SEA_MIN_DEEP = 20
export const SEA_DEEP_M = 15

export interface FarTerrainInput {
  clip: { minX: number; minZ: number; maxX: number; maxZ: number }
  step: number
  /** Ground height (metres above sea level) at a point of the session frame, null where the DEM tile is not held */
  heightAt(x: number, z: number): number | null
  /** Where the sea is (metres, 0 in the absolute frame) */
  seaY: number
}

export interface FarTerrain {
  x0: number
  z0: number
  nx: number
  nz: number
  step: number
  /** The DEM's height per vertex, NaN where the DEM has none */
  h: Float32Array
  /** The lowest height within one step of each vertex (the 3x3 minimum): a surface that never rises over the finer ground it shadows */
  low: Float32Array
  /** Triangles of the quads whose four corners have heights: a c b, b c d */
  idx: Uint32Array
  /** 1 on the vertices of the open sea (wet ground reached from the grid's edge or from where the DEM ends), or null when there is none */
  sea: Uint8Array | null
}

/** Vertices of the open sea: ground under sea level - SEA_WET_M reached from the grid's edge or the DEM's end; null when fewer than SEA_MIN_DEEP of them are really deep */
export function* openSeaSteps(h: Float32Array, nx: number, nz: number, seaY: number): Steps<Uint8Array | null> {
  const wet = (q: number) => h[q] < seaY - SEA_WET_M
  const out = new Uint8Array(nx * nz)
  const stack: number[] = []
  for (let j = 0; j < nz; j++) {
    if (pause(j, 24)) yield
    for (let i = 0; i < nx; i++) {
      const q = j * nx + i
      if (!wet(q)) continue
      const edge = i === 0 || j === 0 || i === nx - 1 || j === nz - 1
      const gap = !edge && (Number.isNaN(h[q - 1]) || Number.isNaN(h[q + 1]) || Number.isNaN(h[q - nx]) || Number.isNaN(h[q + nx]))
      if (edge || gap) {
        out[q] = 1
        stack.push(q)
      }
    }
  }
  let deep = 0
  let n = 0
  while (stack.length) {
    if ((++n & 4095) === 0) yield
    const q = stack.pop()!
    if (h[q] < seaY - SEA_DEEP_M) deep++
    const i = q % nx
    const j = (q - i) / nx
    if (i > 0 && !out[q - 1] && wet(q - 1)) { out[q - 1] = 1; stack.push(q - 1) }
    if (i < nx - 1 && !out[q + 1] && wet(q + 1)) { out[q + 1] = 1; stack.push(q + 1) }
    if (j > 0 && !out[q - nx] && wet(q - nx)) { out[q - nx] = 1; stack.push(q - nx) }
    if (j < nz - 1 && !out[q + nx] && wet(q + nx)) { out[q + nx] = 1; stack.push(q + nx) }
  }
  return deep >= SEA_MIN_DEEP ? out : null
}

/** The open sea in one go (what openSeaSteps answers when run to the end) */
export function openSeaFrom(h: Float32Array, nx: number, nz: number, seaY: number): Uint8Array | null {
  const it = openSeaSteps(h, nx, nz, seaY)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
  }
}

export function* buildFarTerrain(input: FarTerrainInput): Steps<FarTerrain> {
  const { clip, step, heightAt, seaY } = input
  const x0 = Math.floor(clip.minX / step) * step
  const z0 = Math.floor(clip.minZ / step) * step
  const nx = Math.ceil((clip.maxX - x0) / step) + 1
  const nz = Math.ceil((clip.maxZ - z0) / step) + 1
  const h = new Float32Array(nx * nz)
  stepLabel.now = 'far heights'
  for (let j = 0; j < nz; j++) {
    if (pause(j, 2)) yield
    for (let i = 0; i < nx; i++) h[j * nx + i] = heightAt(x0 + i * step, z0 + j * step) ?? NaN
  }
  yield
  stepLabel.now = 'far low'
  const low = new Float32Array(nx * nz)
  for (let j = 0; j < nz; j++) {
    if (pause(j, 24)) yield
    for (let i = 0; i < nx; i++) {
      const c = h[j * nx + i]
      if (Number.isNaN(c)) {
        low[j * nx + i] = NaN
        continue
      }
      let m = c
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj
        if (jj < 0 || jj >= nz) continue
        for (let di = -1; di <= 1; di++) {
          const ii = i + di
          if (ii < 0 || ii >= nx) continue
          const v = h[jj * nx + ii]
          if (v < m) m = v
        }
      }
      low[j * nx + i] = m
    }
  }
  yield
  stepLabel.now = 'far idx'
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6)
  let ni = 0
  for (let j = 0; j < nz - 1; j++) {
    if (pause(j, 24)) yield
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i
      const b = a + 1
      const c = a + nx
      const d = c + 1
      if (Number.isNaN(h[a]) || Number.isNaN(h[b]) || Number.isNaN(h[c]) || Number.isNaN(h[d])) continue
      idx[ni++] = a
      idx[ni++] = c
      idx[ni++] = b
      idx[ni++] = b
      idx[ni++] = c
      idx[ni++] = d
    }
  }
  yield
  stepLabel.now = 'far sea flood'
  const sea = yield* openSeaSteps(h, nx, nz, seaY)
  return { x0, z0, nx, nz, step, h, low, idx: idx.subarray(0, ni), sea }
}

/** Height of the drawn surface (the grid's triangles a c b, b c d) at a point; null off it or where a corner has no height */
export function farHeightAt(t: FarTerrain, x: number, z: number, y: Float32Array = t.h): number | null {
  const fx = (x - t.x0) / t.step
  const fz = (z - t.z0) / t.step
  if (fx < 0 || fz < 0 || fx >= t.nx - 1 || fz >= t.nz - 1) return null
  const i = Math.floor(fx)
  const j = Math.floor(fz)
  const a = j * t.nx + i
  const ya = y[a]
  const yb = y[a + 1]
  const yc = y[a + t.nx]
  const yd = y[a + t.nx + 1]
  if (Number.isNaN(ya) || Number.isNaN(yb) || Number.isNaN(yc) || Number.isNaN(yd)) return null
  const u = fx - i
  const v = fz - j
  return u + v <= 1 ? ya + u * (yb - ya) + v * (yc - ya) : yd + (1 - u) * (yc - yd) + (1 - v) * (yb - yd)
}

/** Sea quads of the grid: the open sea's vertices (or a quad of them), every corner under 3 m, as a list of the lower-left vertex index */
export function seaQuads(t: FarTerrain, seaY: number): number[] {
  if (!t.sea) return []
  const out: number[] = []
  const { sea, h, nx } = t
  const lim = seaY + 3
  for (let j = 0; j < t.nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i
      const c = a + nx
      if (sea[a] !== 1 && sea[a + 1] !== 1 && sea[c] !== 1 && sea[c + 1] !== 1) continue
      if (!(h[a] < lim && h[a + 1] < lim && h[c] < lim && h[c + 1] < lim)) continue
      out.push(a)
    }
  }
  return out
}

// The real horizon: the DEM's ground from the far layer's edge out to 90-110 km, as one coarse
// polar ring around the rider (Mont Blanc from Annecy, the Pyrenees from Pau). It lies under the
// far layer where that one is (sunk out of the depth fight), at its true height beyond, and the
// Earth's curve (with the usual refraction) is taken off in the vertex shader (horizon-material.ts).

import { pause, runSync, type Steps } from './steps'

/** DEM zoom for the ring (about 430 m a pixel at 45° N; a 100 km ring needs 9 to 16 tiles) */
export const DEM_HORIZON_ZOOM = 8
export const MAX_DEM_HORIZON_TILES = 16
/** Earth radius with standard refraction (k = 0.13): the drop at distance d is d² / (2 R) */
export const EARTH_R_REFRACTED_M = 6371000 / 0.87

export interface HorizonPlan {
  /** Segments around, rings out */
  segs: number
  rings: number
  /** Inner radius (well inside the far layer) and reach, metres */
  innerM: number
  reachM: number
}

/** The ring's size by detail: phones (Low) get fewer segments and a 90 km reach */
export function horizonPlan(geo: { terrainDensity: number; drawDistance: number }): HorizonPlan {
  const k = Math.sqrt(Math.max(1, geo.terrainDensity))
  const lowTier = geo.drawDistance <= 1
  return {
    segs: Math.round((lowTier ? 64 : 80) * k / 8) * 8,
    rings: lowTier ? 10 : Math.round(11 * k),
    innerM: 9000,
    reachM: lowTier ? 90000 : 110000,
  }
}

/** Triangles of a plan's ring */
export function horizonTris(p: HorizonPlan): number {
  return 2 * p.segs * p.rings
}

/** Ring radii: geometric from inner to reach (cells grow with distance, as their screen size shrinks) */
export function ringRadii(p: HorizonPlan): number[] {
  const out: number[] = []
  for (let i = 0; i <= p.rings; i++) out.push(p.innerM * Math.pow(p.reachM / p.innerM, i / p.rings))
  return out
}

/** The drop of the ground below the tangent plane at distance d (metres) */
export function curvatureDrop(d: number): number {
  return (d * d) / (2 * EARTH_R_REFRACTED_M)
}

export interface HorizonGridInput {
  plan: HorizonPlan
  cx: number
  cz: number
  /** Ground height (local metres) at a point, null off the tiles */
  heightAt: (x: number, z: number) => number | null
  /** How far to sink a vertex under the nearer layers there (0 beyond them) */
  sinkAt: (x: number, z: number) => number
  /** Lowest a vertex may sit (the sea, a little under its surface) */
  floorY: number
}

/**
 * Positions and indices of the ring, vertex (i ring, j segment) at i * segs + j. Triangles are
 * ordered outer ring first (if drawn without depth they still paint far to near). Holes in the
 * DEM take the last height seen on the same ring
 */
export function horizonGrid(input: HorizonGridInput): { pos: Float32Array; idx: Uint32Array; raw: Float32Array } {
  return runSync(horizonGridSteps(input, 0))
}

/** horizonGrid in pieces of `every` vertices (0: one piece; LV2's dense ring samples seven DEM points a vertex) */
export function* horizonGridSteps({ plan, cx, cz, heightAt, sinkAt, floorY }: HorizonGridInput, every: number): Steps<{ pos: Float32Array; idx: Uint32Array; raw: Float32Array }> {
  const radii = ringRadii(plan)
  const S = plan.segs
  const pos = new Float32Array(radii.length * S * 3)
  const raw = new Float32Array(radii.length * S)
  for (let i = 0; i < radii.length; i++) {
    let last: number | null = null
    for (let j = 0; j < S; j++) {
      if (every && pause(i * S + j, every)) yield
      const a = (j / S) * Math.PI * 2
      const x = cx + Math.cos(a) * radii[i]
      const z = cz + Math.sin(a) * radii[i]
      const h: number = heightAt(x, z) ?? last ?? floorY
      last = h
      const q = (i * S + j) * 3
      pos[q] = x
      raw[i * S + j] = Math.max(floorY, h)
      pos[q + 1] = raw[i * S + j] - sinkAt(x, z)
      pos[q + 2] = z
    }
  }
  const idx = new Uint32Array(plan.rings * S * 6)
  let n = 0
  for (let i = plan.rings - 1; i >= 0; i--) {
    for (let j = 0; j < S; j++) {
      const a = i * S + j
      const b = i * S + ((j + 1) % S)
      const c = a + S
      const d = b + S
      // Counter-clockwise seen from above (+y): a, b, c then b, d, c
      idx[n++] = a
      idx[n++] = b
      idx[n++] = c
      idx[n++] = b
      idx[n++] = d
      idx[n++] = c
    }
  }
  return { pos, idx, raw }
}

/** Peak patches by detail: how many, their side and grid step (metres) */
export function peakPlan(geo: { terrainDensity: number; drawDistance: number }): { count: number; sizeM: number; stepM: number } {
  if (geo.drawDistance <= 1) return { count: 1, sizeM: 14000, stepM: 280 }
  if (geo.terrainDensity < 1.5) return { count: 2, sizeM: 14000, stepM: 240 }
  return { count: 3, sizeM: 16000, stepM: geo.terrainDensity >= 2.5 ? 170 : 200 }
}

/** DEM zoom of the peak patches (about 110 m a pixel at 45° N) */
export const DEM_PEAK_ZOOM = 10

/**
 * The summits that dominate the horizon seen from the camera (rise over the camera, the Earth's
 * curve taken off, over the square root of the distance: a 4800 m massif at 48 km beats a 1900 m
 * ridge at 19 km, as the eye ranks them), from the ring's own samples: at least `minRiseM` over the camera,
 * past `minDistM`, `sepM` apart. Best first
 */
export function pickPeaks(pts: Array<{ x: number; z: number; h: number }>, cam: { x: number; y: number; z: number }, count: number, opts: { minRiseM: number; minDistM: number; sepM: number }): Array<{ x: number; z: number; h: number; angle: number }> {
  const cand = pts
    .map((p) => {
      const d = Math.hypot(p.x - cam.x, p.z - cam.z)
      return { ...p, d, angle: (p.h - curvatureDrop(d) - cam.y) / Math.sqrt(Math.max(1, d)) }
    })
    .filter((p) => p.d >= opts.minDistM && p.h - cam.y >= opts.minRiseM)
    .sort((a, b) => b.angle - a.angle)
  const out: Array<{ x: number; z: number; h: number; angle: number }> = []
  for (const c of cand) {
    if (out.length >= count) break
    if (out.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < opts.sepM)) continue
    out.push({ x: c.x, z: c.z, h: c.h, angle: c.angle })
  }
  return out
}

/**
 * A square grid patch of finer ground around (cx, cz), `n` = cells a side: its border row drops
 * `skirtM` (a skirt, so no sliver of sky shows where it meets the coarser ring). Heights null
 * take the patch's lowest seen
 */
export function patchGrid(cx: number, cz: number, sizeM: number, stepM: number, heightAt: (x: number, z: number) => number | null, sinkAt: (x: number, z: number) => number, skirtM: number): { pos: Float32Array; idx: Uint32Array } {
  const n = Math.max(2, Math.round(sizeM / stepM))
  const v = n + 1
  const pos = new Float32Array(v * v * 3)
  const x0 = cx - (n * stepM) / 2
  const z0 = cz - (n * stepM) / 2
  let low = Infinity
  const hs: Array<number | null> = []
  for (let j = 0; j < v; j++) for (let i = 0; i < v; i++) {
    const h = heightAt(x0 + i * stepM, z0 + j * stepM)
    hs.push(h)
    if (h !== null) low = Math.min(low, h)
  }
  if (!Number.isFinite(low)) low = 0
  for (let j = 0; j < v; j++) for (let i = 0; i < v; i++) {
    const q = j * v + i
    const x = x0 + i * stepM
    const z = z0 + j * stepM
    const edge = i === 0 || j === 0 || i === n || j === n
    pos[3 * q] = x
    pos[3 * q + 1] = (hs[q] ?? low) - sinkAt(x, z) - (edge ? skirtM : 0)
    pos[3 * q + 2] = z
  }
  const idx = new Uint32Array(n * n * 6)
  let k = 0
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * v + i
    const b = a + 1
    const c = a + v
    const d = c + 1
    // Counter-clockwise from above (x east, z south): a, c, b then b, c, d
    idx[k++] = a
    idx[k++] = c
    idx[k++] = b
    idx[k++] = b
    idx[k++] = c
    idx[k++] = d
  }
  return { pos, idx }
}

/** Height of the triangle (a, b, c) of `pos` (x, y, z triples) at (x, z), null when (x, z) lies outside it (by more than `eps` in barycentric terms) */
function triHeight(pos: ArrayLike<number>, a: number, b: number, c: number, x: number, z: number, eps = 1e-6): number | null {
  const ax = pos[3 * a]
  const az = pos[3 * a + 2]
  const bx = pos[3 * b]
  const bz = pos[3 * b + 2]
  const cx = pos[3 * c]
  const cz = pos[3 * c + 2]
  const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
  if (Math.abs(d) < 1e-9) return null
  const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d
  const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d
  const w = 1 - u - v
  if (u < -eps || v < -eps || w < -eps) return null
  return u * pos[3 * a + 1] + v * pos[3 * b + 1] + w * pos[3 * c + 1]
}

/**
 * The ring's drawn ground at (x, z): its own triangles (horizonGrid's pos, after any sinking), not the DEM there. Between two rings
 * 2-3 km apart a town's valley floor lies far under the triangle spanning it; what stands on the ring must stand on the triangle.
 * Null inside the inner ring and past the reach. The Earth's curve is the shader's (the same for what stands on it)
 */
export function ringHeightAt(pos: ArrayLike<number>, plan: HorizonPlan, cx: number, cz: number, x: number, z: number): number | null {
  const radii = ringRadii(plan)
  const S = plan.segs
  const r = Math.hypot(x - cx, z - cz)
  if (r < radii[0] * Math.cos(Math.PI / S) || r >= radii[radii.length - 1]) return null
  let a = Math.atan2(z - cz, x - cx)
  if (a < 0) a += Math.PI * 2
  const j = Math.floor((a / (Math.PI * 2)) * S) % S
  const j1 = (j + 1) % S
  let i = 0
  while (i < radii.length - 2 && r >= radii[i + 1]) i++
  // The rings' edges are chords: a point just inside a ring's circle can lie in the quad outside it, so look one quad either side
  for (const k of [i, i + 1, i - 1]) {
    if (k < 0 || k > plan.rings - 1) continue
    const qa = k * S + j
    const qb = k * S + j1
    const qc = qa + S
    const qd = qb + S
    const h = triHeight(pos, qa, qb, qc, x, z) ?? triHeight(pos, qb, qd, qc, x, z)
    if (h !== null) return h
  }
  return null
}

/** A peak patch's drawn ground at (x, z) (patchGrid's pos for a patch about (cx, cz) of sizeM and stepM), null off the patch */
export function patchHeightAt(pos: ArrayLike<number>, cx: number, cz: number, sizeM: number, stepM: number, x: number, z: number): number | null {
  const n = Math.max(2, Math.round(sizeM / stepM))
  const v = n + 1
  const fx = (x - (cx - (n * stepM) / 2)) / stepM
  const fz = (z - (cz - (n * stepM) / 2)) / stepM
  if (fx < 0 || fz < 0 || fx >= n || fz >= n) return null
  const i = Math.floor(fx)
  const j = Math.floor(fz)
  const a = j * v + i
  const u = fx - i
  const w = fz - j
  // patchGrid's triangles: (a, c, b) and (b, c, d), the diagonal from b to c
  const ya = pos[3 * a + 1]
  const yb = pos[3 * (a + 1) + 1]
  const yc = pos[3 * (a + v) + 1]
  const yd = pos[3 * (a + v + 1) + 1]
  return u + w <= 1 ? ya + u * (yb - ya) + w * (yc - ya) : yd + (1 - u) * (yc - yd) + (1 - w) * (yb - yd)
}

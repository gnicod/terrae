// World v2 F3 forest skirt, pure: a wood that faces the rider's road meets the open ground in a low band of shrub domes, 4-8 m deep, in
// clusters of 3-7 with 2-5 m gaps, not in a hard wall of trunks. The domes are F1 kit items (the same shapes, tones and fade), so they merge
// into the verge kit's sector meshes: no new material, no new call (spec: .claude/council/indoor/world-v2-fullness.md F3).
import { runSync, type Steps } from '../shared/steps'
import { tangentAt, trackAt } from '../shared/route-track'
import type { BiomeId } from '../shared/biome-palette'
import { rng } from './cell-flora'
import { itemTris, KIT, MOWN_M, type KitEntry, type KitItem, type VergeRun } from './verge-kit'

/** The wood edge is looked for this far off the road edge */
export const SKIRT_REACH_M = 200
/** Skirt depth of a cluster, metres off the wood edge on the open side */
export const SKIRT_DEPTH_M: readonly [number, number] = [4, 8]
/** Domes per cluster and the gap between them along the edge, metres */
export const SKIRT_CLUSTER: readonly [number, number] = [3, 7]
export const SKIRT_GAP_M: readonly [number, number] = [2, 5]
/** Triangles (full + low twin, as the ledger counts them) the skirts of one cell may add */
export const SKIRT_MAX_TRIS = 1500
/** Ledger ask: skirt triangles per metre of rider's road at density 1 (a quarter of the cap over a 3 km cell) */
export const SKIRT_TRIS_PER_M = 0.5
/** Scan step along the road and across to the wood, metres */
const SCAN_ALONG_M = 10
const SCAN_ACROSS_M = 4

export interface SkirtProbes {
  owns: (x: number, z: number) => boolean
  /** Wood: the OSM wood class, or WorldCover tree cover where the raster has no say */
  wood: (x: number, z: number) => boolean
  /** The kit's own eligibility (null on water, ice, buildings) */
  open: (x: number, z: number) => boolean
  /** Ground height if the spot is clear of the road, its shoulders and the mown strip, the J9 clearance, houses and water; null if not */
  clear: (x: number, z: number, minEdge: number, r: number) => number | null
  steep: (x: number, z: number) => boolean
  biomeAt: (x: number, z: number) => { a: BiomeId; b: BiomeId | null; t: number }
}

export interface SkirtArgs {
  runs: ReadonlyArray<VergeRun>
  probes: SkirtProbes
  seed: number
  /** 1 = High and up, 0.5 = the base phone tier, 0 = nothing */
  density: number
  maxTris?: number
}

/** The shrubs of a biome's kit row (domes only); a biome with none takes the broad-leaf shrub */
function shrubsOf(biome: BiomeId): readonly KitEntry[] {
  const d = KIT[biome].filter((e) => e.shape === 'dome')
  return d.length ? d : [{ shape: 'dome', tone: 'broad', per100: 1, h: [0.8, 1.5] }]
}

/** The wood edge facing the road at (x, z) found between an open sample and a wood sample, and its unit normal pointing into the wood; null if it is not an edge */
function edgeNormal(wood: SkirtProbes['wood'], ex: number, ez: number): [number, number] | null {
  let nx = 0
  let nz = 0
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    const dx = Math.cos(a)
    const dz = Math.sin(a)
    // Wood 5 m on this side counts towards the normal, open ground 5 m on it counts against: a straight edge gives its normal, a corner the diagonal
    const w = wood(ex + dx * 5, ez + dz * 5) ? 1 : -1
    nx += w * dx
    nz += w * dz
  }
  const l = Math.hypot(nx, nz)
  return l < 1.5 ? null : [nx / l, nz / l]
}

/**
 * Skirt clusters along every wood edge that faces the rider's road within SKIRT_REACH_M. Scans the road every 10 m, both sides, out in 4 m
 * steps to the first wood sample after open ground; the edge point is bisected, the cluster is laid along the edge (perpendicular to the
 * wood's normal) on the open side, every dome checked on its own (not wood, open ground, clear, a wood within its depth). When the
 * cell's cap is short the clusters are drawn evenly from the whole lot.
 */
export function planSkirt(a: SkirtArgs): KitItem[] {
  return runSync(planSkirtSteps(a))
}

/** Stream even empty stretches in bounded batches. Keep the RNG in this
 * generator so a pause never changes placement or the cell's budget. */
export function* planSkirtSteps(a: SkirtArgs): Steps<KitItem[]> {
  let work = 0
  if (!(a.density > 0)) return []
  const rnd = rng(a.seed)
  const P = a.probes
  const clusters: Array<{ items: KitItem[]; tris: number }> = []
  for (let ri = 0; ri < a.runs.length; ri++) {
    const run = a.runs[ri]
    const L = run.track.total
    for (let s = rnd() * SCAN_ALONG_M; s < L; s += SCAN_ALONG_M) {
      const p = trackAt(run.track, s)
      const [tx, tz] = tangentAt(run.track, s)
      for (const side of [-1, 1]) {
        // Each side can scan 50 samples before reaching a wood.
        if (++work % 4 === 0) yield
        const ux = -tz * side
        const uz = tx * side
        let prevO = -1
        let hit = -1
        for (let o = run.half + 1.5; o <= run.half + SKIRT_REACH_M; o += SCAN_ACROSS_M) {
          const x = p.x + ux * o
          const z = p.z + uz * o
          if (!P.owns(x, z)) break
          if (P.wood(x, z)) {
            if (prevO >= 0) hit = o
            break
          }
          if (!P.open(x, z)) break
          prevO = o
        }
        if (hit < 0) continue
        // Bisect the edge between the last open sample and the first wood one
        let lo = prevO
        let hi = hit
        for (let i = 0; i < 3; i++) {
          const mid = (lo + hi) / 2
          if (P.wood(p.x + ux * mid, p.z + uz * mid)) hi = mid
          else lo = mid
        }
        const ex = p.x + ux * lo
        const ez = p.z + uz * lo
        // The cluster is laid with the density's odds (the base tier lays half)
        if (rnd() > 0.75 * Math.min(1, a.density)) continue
        const nrm = edgeNormal(P.wood, ex, ez)
        if (!nrm) continue
        const [nx, nz] = nrm
        // Along the edge, and the road's side of it: the open side is away from the normal
        const alx = -nz
        const alz = nx
        const mix = P.biomeAt(ex, ez)
        const biome = mix.b && rnd() < mix.t ? mix.b : mix.a
        const shrubs = shrubsOf(biome)
        const depth = SKIRT_DEPTH_M[0] + rnd() * (SKIRT_DEPTH_M[1] - SKIRT_DEPTH_M[0])
        const n = SKIRT_CLUSTER[0] + Math.floor(rnd() * (SKIRT_CLUSTER[1] - SKIRT_CLUSTER[0] + 1))
        let u = -rnd() * 4
        const items: KitItem[] = []
        let tris = 0
        for (let i = 0; i < n; i++) {
          u += SKIRT_GAP_M[0] + rnd() * (SKIRT_GAP_M[1] - SKIRT_GAP_M[0])
          // The first dome stands at the wood's foot, the rest in the band (a dome at the foot, domes strewn out to the depth)
          const d = i === 0 ? 0.8 + rnd() * 0.8 : 0.8 + rnd() * (depth - 0.8)
          const x = ex + alx * (u - n * 1.75) - nx * d
          const z = ez + alz * (u - n * 1.75) - nz * d
          if (!P.owns(x, z) || P.wood(x, z) || !P.open(x, z) || P.steep(x, z)) continue
          // The wood must still be there, within the band (the edge curves away)
          if (!P.wood(x + nx * (d + 1.5), z + nz * (d + 1.5))) continue
          const e = shrubs[Math.floor(rnd() * shrubs.length)]
          const hMid = e.h[0] + (e.h[1] - e.h[0]) * rnd()
          const h = hMid * (0.75 + 0.5 * rnd())
          const wide = 0.9 + 0.4 * rnd()
          const r = h * 0.75 * wide
          const y = P.clear(x, z, MOWN_M + r * 0.7, Math.min(r, 1.5))
          if (y === null) continue
          const it: KitItem = {
            x, y: y - 0.04 * h, z, yaw: rnd() * Math.PI * 2,
            sx: h * wide, sy: h * (e.flat ?? 1), sz: h * (0.9 + 0.4 * rnd()),
            shape: 'dome', variant: Math.floor(rnd() * 3), tone: e.tone, jit: rnd(), k: rnd(),
            pick: mix.b && biome === mix.b ? 0 : 1, run: ri, s,
          }
          items.push(it)
          tris += itemTris(it)
        }
        if (items.length) clusters.push({ items, tris })
      }
    }
  }
  // Under the cell's cap: take the clusters in a shuffled order (the whole road thins evenly, not its far end), then lay them in road order
  const cap = (a.maxTris ?? SKIRT_MAX_TRIS) * Math.min(1, a.density)
  const total = clusters.reduce((t, c) => t + c.tris, 0)
  if (total <= cap) return clusters.flatMap((c) => c.items)
  const order = clusters.map((_c, i) => ({ i, k: rnd() })).sort((p, q) => p.k - q.k)
  const keep = new Set<number>()
  let used = 0
  for (const { i } of order) {
    if (used + clusters[i].tris > cap) continue
    keep.add(i)
    used += clusters[i].tris
  }
  return clusters.filter((_, i) => keep.has(i)).flatMap((c) => c.items)
}

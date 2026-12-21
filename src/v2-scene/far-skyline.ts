// LV4: a skyline for the cities past the R2 blocks (founder 2026-10-20: "can distinguish cities from long distance"). LV3 gave far
// cities a pale mat; from 25 km a mat is flat. Here the coarse built-up grids (WSF 3D share + mean height, already held by
// UrbanGrids: no new data) stand up as boxes: one per 300 m cell out to 26 km, one to four per 900 m beyond, taller where the
// town is dense (core), a little taller for bigger places (rank), the heights eased up with camera distance in the shader
// (far-urban.ts withCityRank). They join the R2 city blocks' instanced mesh: no extra draw call.
import { OUTSIDE, cellHash, type BuiltGrid } from '../shared/city-far'
import * as THREE from 'three'
import { pause, type Steps } from '../shared/steps'
import { cityBoxGeometry } from '../shared-scene/city-far-scene'

type Rgb = [number, number, number]

/** Cells 300 m a side up to this far from the build centre, 900 m (3 x 3) beyond */
export const SKY_FINE_M = 26000
/** Least built share (0..1) of a cell that gets a block */
export const SKY_MIN_F = 0.06
/** Blocks at most, per unit of the tier's drawDistance cap (CityTier.maxBlocks): High 12000 -> 4800 */
export const SKY_CAP_K = 0.4
/** The tallest real block (m); the shader exaggerates it with distance */
export const SKY_MAX_H = 90

/** Built share filter half sides (m) for the core (the dense centre) and the rank (the size of the place) */
export const SKY_CORE_R = 1200
export const SKY_RANK_R = 3500

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** 0..1: how much of a big place a built share (mean over the rank filter) is: a hamlet 0, a town about 0.5, a city 1 */
export const placeRank = (meanShare: number): number => smooth(0.02, 0.26, meanShare)
/** 0..1: how much of a dense centre a built share (mean over the core filter) is */
export const coreAmount = (meanShare: number): number => smooth(0.18, 0.62, meanShare)

/** How much of the distance exaggeration a block takes (the hill villages keep most of their real height, the dense centres rise) */
export const skyWeight = (core: number): number => 0.3 + 0.7 * core

/** A block's height (m) from its real or default one, the core and rank of its place and two 0..1 dice: the centre climbs, a tower in one block of seven */
export function skyHeight(base: number, core: number, rank: number, towerDie: number, climbDie: number): number {
  const tower = core > 0.55 && towerDie > 0.86 ? 1.9 : 1
  return Math.min(SKY_MAX_H, (base + 14 * core * core * (0.5 + climbDie)) * (0.85 + 0.5 * rank) * tower)
}

export interface SkyBlock {
  x: number
  z: number
  w: number
  d: number
  /** Real height above the ground (m) */
  h: number
  rot: number
  /** 0..1, the place's rank */
  rank: number
  /** 0..1, how dense a centre it stands in */
  core: number
  /** Sort key: dense, big, tall first */
  score: number
  pick: number
}

export interface SkyCtx {
  grids: readonly BuiltGrid[]
  toLocal(lng: number, lat: number): [number, number]
  /** Built share (0..1) of a square of half side r about a world point */
  density(x: number, z: number, r: number): number
  centre: { x: number; z: number }
  /** World rectangle the R2 blocks already cover: no sky block inside */
  skip: { x0: number; z0: number; x1: number; z1: number } | null
  /** Blocks at most */
  cap: number
  /**
   * LV7: the city grain: 300 m cells to the whole reach (no 900 m slabs past SKY_FINE_M), each block jittered in its cell and turned
   * any way (streets run every way, so the sun catches a different face on each), and a dense cell stands as two blocks, one taller
   */
  grain?: boolean
  /**
   * LV8 (with grain): past GRAIN_MERGE_FROM a block is wider than one pixel only if it fills its cell: a far cell stands as one block
   * that covers it by its built share (the next cell's block touches it, a run of lit facades as a real city shows at 40 km, not
   * sub-pixel dots), turned only a little, never split (fewer triangles where nobody could tell two blocks apart)
   */
  merge?: boolean
}

/** LV8: the far cells' blocks merge into a facade run from this far (m from the build centre), fully past the second */
export const GRAIN_MERGE_FROM = 28000
export const GRAIN_MERGE_FULL = 36000

/** LV7: a cell this built (0..1) in a centre this dense stands as two blocks with the grain on */
export const GRAIN_SPLIT_F = 0.3
export const GRAIN_SPLIT_CORE = 0.35

/** The blocks of the skyline, densest first, at most ctx.cap */
export function* skylineBlocks(ctx: SkyCtx): Steps<SkyBlock[]> {
  const out: SkyBlock[] = []
  let n = 0
  for (const g of ctx.grids) {
    // 3 x 3 super cells, aligned to the grid so a rebuild and a neighbour box agree
    for (let r0 = 0; r0 < g.h; r0 += 3) {
      if (pause(n++, 40)) yield
      for (let c0 = 0; c0 < g.w; c0 += 3) {
        const lng = g.west + (c0 + 1.5) * g.dLng
        const lat = g.north - (r0 + 1.5) * g.dLat
        const [sx, sz] = ctx.toLocal(lng, lat)
        const dist = Math.hypot(sx - ctx.centre.x, sz - ctx.centre.z)
        const fine = ctx.grain || dist < SKY_FINE_M
        // One quick look: nothing built in the 3 x 3 -> nothing to do
        let any = 0
        for (let dr = 0; dr < 3 && r0 + dr < g.h; dr++) for (let dc = 0; dc < 3 && c0 + dc < g.w; dc++) {
          const f = g.frac[(r0 + dr) * g.w + c0 + dc]
          if (f !== OUTSIDE && f > any) any = f
        }
        if (any < SKY_MIN_F * 100 * (fine ? 1 : 0.4)) continue
        if (fine) {
          for (let dr = 0; dr < 3 && r0 + dr < g.h; dr++) {
            for (let dc = 0; dc < 3 && c0 + dc < g.w; dc++) {
              const c = c0 + dc
              const r = r0 + dr
              const k = r * g.w + c
              const f = g.frac[k]
              if (f === OUTSIDE || f < SKY_MIN_F * 100) continue
              const [x, z] = ctx.toLocal(g.west + (c + 0.5) * g.dLng, g.north - (r + 0.5) * g.dLat)
              push(ctx, out, x, z, g.res, f / 100, g.hgt[k] * g.heightUnitM, c, r, 0)
            }
          }
        } else {
          let sf = 0
          let sh = 0
          let sw = 0
          let cnt = 0
          for (let dr = 0; dr < 3 && r0 + dr < g.h; dr++) {
            for (let dc = 0; dc < 3 && c0 + dc < g.w; dc++) {
              const k = (r0 + dr) * g.w + c0 + dc
              const f = g.frac[k]
              if (f === OUTSIDE) continue
              sf += f
              cnt++
              if (g.hgt[k] && f) {
                sh += f * g.hgt[k] * g.heightUnitM
                sw += f
              }
            }
          }
          if (!cnt) continue
          const f = sf / 900
          if (f < SKY_MIN_F * 0.8) continue
          // Dense super cells stand as four blocks with streets, the rest as one
          const four = f > 0.28
          const off = four ? g.res * 0.75 : 0
          for (let q = 0; q < (four ? 4 : 1); q++) {
            const ox = four ? (q & 1 ? 1 : -1) * off : 0
            const oz = four ? (q & 2 ? 1 : -1) * off : 0
            push(ctx, out, sx + ox, sz + oz, four ? g.res * 1.5 : g.res * 3, f, sw > 0 ? sh / sw : 0, c0 * 4 + q, r0, 1)
          }
        }
      }
    }
  }
  yield
  out.sort((a, b) => b.score - a.score)
  if (out.length > ctx.cap) out.length = ctx.cap
  return out
}

function push(ctx: SkyCtx, out: SkyBlock[], x: number, z: number, side: number, f: number, h0: number, ix: number, iy: number, salt: number): void {
  if (ctx.skip && x > ctx.skip.x0 - side * 0.5 && x < ctx.skip.x1 + side * 0.5 && z > ctx.skip.z0 - side * 0.5 && z < ctx.skip.z1 + side * 0.5) return
  const rnd = (s: number) => cellHash(ix, iy, s + salt * 100)
  if (ctx.grain) {
    x += (rnd(7) - 0.5) * side * 0.2
    z += (rnd(8) - 0.5) * side * 0.2
  }
  const core = coreAmount(ctx.density(x, z, SKY_CORE_R))
  const rank = placeRank(ctx.density(x, z, SKY_RANK_R))
  // Real mean height where WSF measured it, else two storeys; the centre climbs, a tower in one block of seven
  const base = (h0 > 0 ? h0 : 6.5) * (0.8 + 0.5 * rnd(3))
  const h = skyHeight(base, core, rank, rnd(4), rnd(5))
  const area = Math.max(1, f) * side * side
  const a = 0.8 + 0.4 * rnd(1)
  const e = Math.sqrt(area)
  const score = f * (1 + 3 * core) * (0.4 + rank) + h * 0.002
  // LV8: 0 near, 1 far: how much of a merged facade run this block is
  const mk = ctx.grain && ctx.merge ? smooth(GRAIN_MERGE_FROM, GRAIN_MERGE_FULL, Math.hypot(x - ctx.centre.x, z - ctx.centre.z)) : 0
  if (mk > 0) {
    const fill = mk * smooth(0.06, 0.3, f)
    const w0 = Math.min(side * 0.92, e * 1.05 * Math.sqrt(a))
    const d0 = Math.min(side * 0.92, e * 1.05 / Math.sqrt(a))
    const r0 = rnd(2) * Math.PI * 0.5
    out.push({
      x,
      z,
      w: w0 + (side * 0.97 - w0) * fill,
      d: d0 + (side * 0.97 - d0) * fill,
      // The split's taller second block lives on in a taller merged one (the centre still stands up)
      h: f > GRAIN_SPLIT_F && core > GRAIN_SPLIT_CORE ? Math.min(SKY_MAX_H, h * (1.15 + 0.25 * rnd(9))) : h,
      rot: r0 + ((rnd(10) - 0.5) * 0.3 - r0) * mk,
      rank,
      core,
      score,
      pick: rnd(6),
    })
    return
  }
  if (ctx.grain && f > GRAIN_SPLIT_F && core > GRAIN_SPLIT_CORE) {
    // Two blocks of half the floor each along a diagonal of the cell, the second taller (the centre's towers and its grain)
    const rot = rnd(2) * Math.PI * 0.5
    const e2 = Math.sqrt(area * 0.5)
    const o = side * 0.22
    const ox = Math.cos(rot) * o
    const oz = Math.sin(rot) * o
    const w = Math.min(side * 0.45, e2 * 1.05 * Math.sqrt(a))
    const d = Math.min(side * 0.45, e2 * 1.05 / Math.sqrt(a))
    out.push({ x: x - ox, z: z - oz, w, d, h, rot, rank, core, score, pick: rnd(6) })
    out.push({ x: x + ox, z: z + oz, w: d, d: w, h: Math.min(SKY_MAX_H, h * (1.3 + 0.5 * rnd(9))), rot: rot + 0.4 * (rnd(10) - 0.5), rank, core, score, pick: rnd(11) })
    return
  }
  out.push({
    x,
    z,
    w: Math.min(side * 0.92, e * 1.05 * Math.sqrt(a)),
    d: Math.min(side * 0.92, e * 1.05 / Math.sqrt(a)),
    h,
    rot: ctx.grain ? rnd(2) * Math.PI * 0.5 : (rnd(2) - 0.5) * 0.3,
    rank,
    core,
    score,
    pick: rnd(6),
  })
}

/** The colours of a sky block: the town's wall palette and a pale flat roof */
export function skyColours(b: SkyBlock, walls: readonly Rgb[]): { wall: Rgb; roof: Rgb } {
  const wall = walls[Math.floor(b.pick * walls.length) % walls.length]
  const k = 0.95 + 0.14 * ((b.pick * 13) % 1)
  const w: Rgb = [wall[0] * k, wall[1] * k, wall[2] * k]
  return { wall: w, roof: [w[0] * 0.45 + 0.24, w[1] * 0.45 + 0.235, w[2] * 0.45 + 0.225] }
}

/**
 * The ground under a far block is the ring's crest height at its vertices but the mesh between them is lower (a valley floor under
 * the crest filter): the block's base goes this far under the lowest of five taps, more with distance (the ring's vertex spacing)
 */
const SKY_SKIRT_M = 25
const SKY_SKIRT_PER_M = 0.006
const SKY_TAP_PER_M = 0.008

/** The skyline as one instanced mesh on the R2 blocks' material (aRoof, aFade, aRank like the R2 blocks'); null when none stands */
export function skylineMesh(blocks: readonly SkyBlock[], groundAt: (x: number, z: number) => number | null, walls: readonly Rgb[], mat: THREE.Material, centre: { x: number; z: number }): THREE.InstancedMesh | null {
  const keep: Array<{ b: SkyBlock; base: number; top: number }> = []
  for (const b of blocks) {
    const y = groundAt(b.x, b.z)
    if (y === null) continue
    const dist = Math.hypot(b.x - centre.x, b.z - centre.z)
    const tap = 0.5 * Math.max(b.w, b.d) + SKY_TAP_PER_M * dist
    let lo = y
    let ok = true
    for (const [ax, az] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const g = groundAt(b.x + ax * tap, b.z + az * tap)
      if (g === null) {
        ok = false
        break
      }
      lo = Math.min(lo, g)
    }
    if (!ok) continue
    keep.push({ b, base: lo - SKY_SKIRT_M - SKY_SKIRT_PER_M * dist, top: y + b.h })
  }
  const n = keep.length
  if (!n) return null
  const geo = cityBoxGeometry()
  const roofs = new Float32Array(n * 3)
  const fades = new Float32Array(n * 3)
  const ranks = new Float32Array(n * 3)
  const mesh = new THREE.InstancedMesh(geo, mat, n)
  const M = new THREE.Matrix4()
  const P = new THREE.Vector3()
  const S = new THREE.Vector3()
  const Q = new THREE.Quaternion()
  const Y = new THREE.Vector3(0, 1, 0)
  const C = new THREE.Color()
  keep.forEach(({ b, base, top }, i) => {
    M.compose(P.set(b.x, base, b.z), Q.setFromAxisAngle(Y, b.rot), S.set(b.w, top - base, b.d))
    mesh.setMatrixAt(i, M)
    const c = skyColours(b, walls)
    mesh.setColorAt(i, C.setRGB(c.wall[0], c.wall[1], c.wall[2]))
    roofs.set(c.roof, i * 3)
    // Grown by 0.9 .. 1.8 km from the camera like the R2 blocks (they are all farther than that), the Earth's curve on
    fades[i * 3] = 900
    fades[i * 3 + 1] = 1800
    fades[i * 3 + 2] = 1
    ranks[i * 3] = b.rank
    ranks[i * 3 + 1] = skyWeight(b.core)
    // The share of the instance's height that is skirt under the ground: the shader's exaggeration leaves it alone
    ranks[i * 3 + 2] = (b.h > 0 ? (top - b.h - base) / (top - base) : 0)
  })
  geo.setAttribute('aRoof', new THREE.InstancedBufferAttribute(roofs, 3))
  geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(fades, 3))
  geo.setAttribute('aRank', new THREE.InstancedBufferAttribute(ranks, 3))
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.computeBoundingSphere()
  mesh.name = 'distant skyline'
  mesh.userData.kind = 'city-far'
  mesh.castShadow = false
  mesh.receiveShadow = false
  return mesh
}

// World v2 F4 landscape lines of a cell: hedgerows, dry-stone walls, post fences and low stone lines on the edges of the landuse
// polygons (lib/world-v2/field-lines.ts plans them), and lavender rows on garrigue / coast farmland on High and above. They are
// written into the accumulator of the cell's props mesh (cell-extras `lp`, merged with the OSM hedges): 0 new draw calls.
// Colours come from the biome palette rows only (rock for stone, broad for hedges, earth for posts, meadow2 for lavender).
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { fieldFrame, inField, type FieldPolygon } from '../shared/fields'
import { mixHex } from '../shared/biome-look'
import { PALETTES, type BiomeId } from '../shared/biome-palette'
import type { RoadClearance } from '../shared/road-clearance'
import type { Season } from '../shared/season'
import { stripCells } from '../v2/cell-epic'
import {
  FAR_KINDS, LAVENDER_CAP_TRIS, LAVENDER_FROM_DENSITY, LAVENDER_REACH_M, LINE_REACH_LEAN_M, LINE_REACH_M, LineIndex, planLineSteps, u01, h32,
  type LineKind, type LineRun,
} from '../v2/field-lines'
import { dietOff } from '../v2/diet'
import { hedgeStrip } from './hedge-strip'
import { engineDebug } from '../engine/debug'

type Pt = [number, number]
type V3 = [number, number, number]
export interface LineAcc {
  p: number[]
  c: number[]
}

/** Dev switch (needs w3ddev or a dev build): ?w3dlines=off gives today's props mesh */
export function linesOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dlines') === 'off' && (dev || q.has('w3ddev'))
}
export function linesOff(): boolean {
  return engineDebug().linesOff
}

export interface LinePalette {
  hedge: THREE.Color
  hedgeTop: THREE.Color
  stone: THREE.Color
  stoneTop: THREE.Color
  wood: THREE.Color
  lavender: THREE.Color
}

/** A temperate cell has no row of its own: it borrows the northern farm's */
const rowOf = (b: BiomeId) => PALETTES[b === 'temperate' ? 'northern-farm' : b]

/** The colours of a biome's lines in a season; every hex is a palette row or a mix of two of them */
export function linePalette(biome: BiomeId, season: Season): LinePalette {
  const r = rowOf(biome)
  // The lavender plateaus carry their own deeper violet; every other row the garrigue's
  const lav = (biome === 'lavender' ? PALETTES.lavender.meadow2 : PALETTES.garrigue.meadow2) ?? '#9A88C8'
  let hedge = mixHex(r.broad, '#000000', 0.24)
  if (season === 'winter') hedge = mixHex(hedge, r.earth, 0.4)
  else if (season === 'autumn') hedge = mixHex(hedge, r.earth, 0.2)
  const stone = r.rock
  // Lavender is in flower in summer; spring and autumn it is grey-green, winter bare stems
  const lavender = season === 'summer' ? lav : mixHex(lav, r.meadow, season === 'winter' ? 0.8 : 0.55)
  return {
    hedge: new THREE.Color(hedge),
    hedgeTop: new THREE.Color(mixHex(hedge, '#ffffff', 0.1)),
    stone: new THREE.Color(stone),
    stoneTop: new THREE.Color(mixHex(stone, '#ffffff', 0.06)),
    wood: new THREE.Color(r.earth),
    lavender: new THREE.Color(lavender),
  }
}

const shaded = (c: THREE.Color, f: number, out = new THREE.Color()): THREE.Color => out.setRGB(c.r * f, c.g * f, c.b * f)

/** A quad a b c d wound so that its normal points along (nx, ny, nz) */
function quad(acc: LineAcc, a: V3, b: V3, c: V3, d: V3, nx: number, ny: number, nz: number, col: THREE.Color, foot = 1): void {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
  const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz
  const order = dot >= 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]
  for (const v of order) {
    acc.p.push(v[0], v[1], v[2])
    const light = v === a || v === b ? foot : 1
    acc.c.push(col.r * light, col.g * light, col.b * light)
  }
}

/** Stations along a polyline `step` apart (the ends kept) */
export function stations(pts: ReadonlyArray<readonly [number, number]>, step: number): Pt[] {
  const out: Pt[] = [[pts[0][0], pts[0][1]]]
  let carry = 0
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1]
    const [bx, bz] = pts[i]
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 1e-6) continue
    let t = step - carry
    while (t <= len) {
      out.push([ax + ((bx - ax) * t) / len, az + ((bz - az) * t) / len])
      t += step
    }
    carry = len - (t - step)
  }
  const last = pts[pts.length - 1]
  const tail = out[out.length - 1]
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > step * 0.3) out.push([last[0], last[1]])
  return out
}

export interface LayEnv {
  groundY: (x: number, z: number) => number
  /** Clear of roads, houses and water at a vertex of the strip */
  ok: (x: number, y: number, z: number) => boolean
  roads?: RoadClearance
  owns: (x: number, z: number) => boolean
  pal: LinePalette
}

export interface Laid {
  tris: number
  metres: number
}

/** A dry-stone wall or low stone line: two faces and a top (S size: ridge, no top), end caps, hash-tumbled stretches */
function layWall(acc: LineAcc, run: LineRun, env: LayEnv, low: boolean): Laid {
  const step = run.far ? 4 : 2
  const st = stations(run.pts, step)
  if (st.length < 2) return { tris: 0, metres: 0 }
  const half = low ? 0.3 : 0.38
  const topHalf = run.far ? 0 : low ? 0.18 : 0.26
  const before = acc.p.length
  let metres = 0
  // Stretches that have fallen in (a hand-built wall is not whole), every 20-60 m
  let nextBreak = 20 + 40 * u01(run.key, 11)
  let breakEnd = -1
  let bi = 0
  type S = { x: number; z: number; y: number; nx: number; nz: number; h: number }
  const ss: Array<S | null> = []
  let along = 0
  for (let i = 0; i < st.length; i++) {
    if (i) along += Math.hypot(st[i][0] - st[i - 1][0], st[i][1] - st[i - 1][1])
    const a = st[Math.max(0, i - 1)]
    const c = st[Math.min(st.length - 1, i + 1)]
    const tl = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1
    const tx = (c[0] - a[0]) / tl
    const tz = (c[1] - a[1]) / tl
    const [x, z] = st[i]
    const y = env.groundY(x, z)
    if (along >= nextBreak) {
      breakEnd = along + 2 + 3 * u01(run.key, 20 + bi)
      bi++
      nextBreak = along + 20 + 40 * u01(run.key, 40 + bi)
    }
    const tumbled = along < breakEnd
    const h = run.h * (0.9 + 0.2 * u01(run.key, 100 + i)) * (tumbled ? 0.35 : 1)
    ss.push(Number.isFinite(y) && env.ok(x, y, z) ? { x, z, y, nx: -tz, nz: tx, h } : null)
  }
  const stone = env.pal.stone
  const col = new THREE.Color()
  const colTop = new THREE.Color()
  for (let i = 1; i < ss.length; i++) {
    const A = ss[i - 1]
    const B = ss[i]
    if (!A || !B) continue
    const mx = (A.x + B.x) / 2
    const mz = (A.z + B.z) / 2
    if (!env.owns(mx, mz)) continue
    const f = 0.94 + 0.12 * u01(run.key, 300 + i)
    shaded(stone, f, col)
    shaded(env.pal.stoneTop, f * 1.04, colTop)
    const foot = (s: S, side: 1 | -1): V3 => [s.x + s.nx * half * side, s.y - 0.12, s.z + s.nz * half * side]
    const top = (s: S, side: 1 | -1): V3 => [s.x + s.nx * topHalf * side, s.y + s.h, s.z + s.nz * topHalf * side]
    const nx = (A.nx + B.nx) / 2
    const nz = (A.nz + B.nz) / 2
    quad(acc, foot(A, 1), foot(B, 1), top(B, 1), top(A, 1), nx, 0.3, nz, col)
    quad(acc, foot(A, -1), foot(B, -1), top(B, -1), top(A, -1), -nx, 0.3, -nz, shaded(col, 0.92))
    if (!run.far) quad(acc, top(A, 1), top(B, 1), top(B, -1), top(A, -1), 0, 1, 0, colTop)
    metres += Math.hypot(B.x - A.x, B.z - A.z)
    // End caps where the next station is missing (or this is the first): the run ends cleanly
    const prevGone = i === 1 || !ss[i - 2]
    const nextGone = i === ss.length - 1 || !ss[i + 1]
    const tx = B.x - A.x
    const tz = B.z - A.z
    if (prevGone) quad(acc, foot(A, 1), foot(A, -1), top(A, -1), top(A, 1), -tx, 0, -tz, shaded(col, 0.88))
    if (nextGone) quad(acc, foot(B, 1), foot(B, -1), top(B, -1), top(B, 1), tx, 0, tz, shaded(col, 0.88))
  }
  return { tris: (acc.p.length - before) / 9, metres }
}

/** A post fence: posts 1.1 m every 3-4 m (a cross-faced quad: 4 triangles) and one rail between them; S size: posts every 7 m and the rail */
function layFence(acc: LineAcc, run: LineRun, env: LayEnv): Laid {
  const step = run.far ? 7 : 3.5
  const st = stations(run.pts, step)
  const before = acc.p.length
  let metres = 0
  const wood = env.pal.wood
  const col = new THREE.Color()
  const pw = 0.07
  type P = { x: number; z: number; y: number; nx: number; nz: number; tx: number; tz: number } | null
  const posts: P[] = st.map(([x, z], i) => {
    const a = st[Math.max(0, i - 1)]
    const c = st[Math.min(st.length - 1, i + 1)]
    const tl = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1
    const tx = (c[0] - a[0]) / tl
    const tz = (c[1] - a[1]) / tl
    // Posts are not on a rule: +-0.3 m along the line
    const j = (u01(run.key, 500 + i) - 0.5) * 0.6
    const px = x + tx * j
    const pz = z + tz * j
    const y = env.groundY(px, pz)
    return Number.isFinite(y) && env.ok(px, y, pz) ? { x: px, z: pz, y, nx: -tz, nz: tx, tx, tz } : null
  })
  const H = run.h
  for (let i = 0; i < posts.length; i++) {
    const P = posts[i]
    if (!P || !env.owns(P.x, P.z)) continue
    shaded(wood, 0.9 + 0.15 * u01(run.key, 700 + i), col)
    const a: V3 = [P.x - P.tx * pw, P.y - 0.12, P.z - P.tz * pw]
    const b: V3 = [P.x + P.tx * pw, P.y - 0.12, P.z + P.tz * pw]
    const c: V3 = [P.x + P.tx * pw, P.y + H, P.z + P.tz * pw]
    const d: V3 = [P.x - P.tx * pw, P.y + H, P.z - P.tz * pw]
    quad(acc, a, b, c, d, P.nx, 0, P.nz, col)
    quad(acc, a, b, c, d, -P.nx, 0, -P.nz, shaded(col, 0.9))
    const N = posts[i + 1]
    if (N) {
      // The posts can both pass on opposite sides of a narrow lane. Test
      // the full jittered span before emitting either face of the rail.
      const dx = N.x - P.x
      const dz = N.z - P.z
      const length = Math.hypot(dx, dz)
      if (!length) continue
      const x = P.x + dx / 2
      const z = P.z + dz / 2
      if (env.roads?.near(x, z, length / 2 + .02) && env.roads.hitRect(
        x, z, dx / length, dz / length, length / 2 + .01, .01, Math.min(P.y, N.y) + H * .62, Math.max(P.y, N.y) + H * .78,
      )) continue
      // One rail at 0.8 of the post, both faces
      const r0 = 0.62 * H
      const r1 = 0.78 * H
      const p0: V3 = [P.x, P.y + r0, P.z]
      const p1: V3 = [N.x, N.y + r0, N.z]
      const p2: V3 = [N.x, N.y + r1, N.z]
      const p3: V3 = [P.x, P.y + r1, P.z]
      quad(acc, p0, p1, p2, p3, P.nx, 0, P.nz, shaded(col, 1.05))
      quad(acc, p0, p1, p2, p3, -P.nx, 0, -P.nz, shaded(col, 0.95))
      metres += length
    }
  }
  return { tris: (acc.p.length - before) / 9, metres }
}

/** A run on the ground: the kind's builder */
export function layRun(acc: LineAcc, run: LineRun, env: LayEnv): Laid & { kind: LineKind } {
  let r: Laid
  if (run.kind === 'hedge') {
    let metres = 0
    const t = hedgeStrip(acc, run.pts, env.groundY, env.ok, env.owns, run.key, { h0: run.h, h1: run.h + 0.4, col: env.pal.hedge, top: env.pal.hedgeTop, far: run.far, onLength: m => { metres = m } })
    r = { tris: t, metres }
  } else if (run.kind === 'fence') r = layFence(acc, run, env)
  else r = layWall(acc, run, env, run.kind === 'stoneline')
  return { ...r, kind: run.kind }
}

// ---------- lavender rows ----------

/** Rows 1.5 m apart, a hump 0.5 m high and 0.9 m wide in segments of 4.4 m every 5 m */
const ROW_PITCH = 1.5
const ROW_SEG = 5
const ROW_HALF = 0.45
const ROW_H = 0.5
const LAV_BIOMES = new Set<BiomeId>(['garrigue', 'med-coast', 'lavender'])
/** Share of the farmland polygons that are lavender (the rest keep the ground paint's crop: the plateaus' golden wheat) */
const LAV_SHARE: Partial<Record<BiomeId, number>> = { garrigue: 0.4, 'med-coast': 0.2, lavender: 0.7 }

export interface LavenderInput {
  fields: ReadonlyArray<FieldPolygon>
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  roadDist: (x: number, z: number) => number
  biomeAt: (x: number, z: number) => BiomeId
  /** The cell's other rules at a point (built up, water, house, the rider's J13b stretch) */
  ok: (x: number, z: number) => boolean
  capTris: number
}

/** Lavender rows on the farmland polygons of lavender, garrigue and coast cells within LAVENDER_REACH_M of a road, nearest rows first, cut by the P13b strip cells */
export function* layLavender(acc: LineAcc, inp: LavenderInput, env: LayEnv): Steps<Laid & { fields: number }> {
  const before = acc.p.length
  let metres = 0
  let fields = 0
  const cands: Array<{ f: FieldPolygon; d: number }> = []
  for (const f of inp.fields) {
    if (f.kind !== 'farmland') continue
    const c0 = f.ring[0]
    const biome = inp.biomeAt(c0[0], c0[1])
    const share = LAV_BIOMES.has(biome) ? LAV_SHARE[biome] ?? 0 : 0
    if (!share || u01(Math.round(c0[0] * 4), Math.round(c0[1] * 4)) >= share) continue
    let d = Infinity
    for (let k = 0; k < f.ring.length; k += Math.max(1, Math.floor(f.ring.length / 12))) d = Math.min(d, inp.roadDist(f.ring[k][0], f.ring[k][1]))
    if (d < LAVENDER_REACH_M + 60) cands.push({ f, d })
  }
  cands.sort((p, q) => p.d - q.d)
  const col = new THREE.Color()
  const b = inp.bounds
  let mark = performance.now()
  type Seg = { x0: number; z0: number; x1: number; z1: number; d: number; k: number }
  for (const { f } of cands) {
    if ((acc.p.length - before) / 9 >= inp.capTris) break
    const fr = fieldFrame(f.ring)
    if (!fr) continue
    // Cells of the P13b cut, kept when they and their corners pass the road and cell rules
    const cells = stripCells(f, (x, z) => inp.ok(x, z) && inp.roadDist(x, z) <= LAVENDER_REACH_M && x >= b.minX && x < b.maxX && z >= b.minZ && z < b.maxZ)
    const segs: Seg[] = []
    for (const c of cells) {
      const [p0, p1, , p3] = c.corners
      const ux = p1[0] - p0[0]
      const uz = p1[1] - p0[1]
      const ul = Math.hypot(ux, uz)
      const wx = p3[0] - p0[0]
      const wz = p3[1] - p0[1]
      const wl = Math.hypot(wx, wz)
      if (ul < 8 || wl < 4) continue
      for (let v = ROW_PITCH / 2; v < wl; v += ROW_PITCH) {
        for (let u = 0; u + ROW_SEG <= ul + 0.01; u += ROW_SEG) {
          const x0 = p0[0] + (ux * u) / ul + (wx * v) / wl
          const z0 = p0[1] + (uz * u) / ul + (wz * v) / wl
          const x1 = x0 + (ux * ROW_SEG) / ul
          const z1 = z0 + (uz * ROW_SEG) / ul
          if (!inField(f, x0, z0) || !inField(f, x1, z1)) continue
          segs.push({ x0, z0, x1, z1, d: inp.roadDist((x0 + x1) / 2, (z0 + z1) / 2), k: h32(Math.round(x0 * 8), Math.round(z0 * 8)) })
        }
      }
    }
    segs.sort((p, q) => p.d - q.d)
    let any = false
    for (const s of segs) {
      if ((acc.p.length - before) / 9 + 4 > inp.capTris) break
      if (!env.owns((s.x0 + s.x1) / 2, (s.z0 + s.z1) / 2)) continue
      const y0 = env.groundY(s.x0, s.z0)
      const y1 = env.groundY(s.x1, s.z1)
      if (!Number.isFinite(y0) || !Number.isFinite(y1) || !env.ok(s.x0, y0, s.z0) || !env.ok(s.x1, y1, s.z1)) continue
      const mx = (s.x0 + s.x1) / 2, mz = (s.z0 + s.z1) / 2
      if (!inField(f, mx, mz) || !env.ok(mx, (y0 + y1) / 2, mz)) continue
      const ux = s.x1 - s.x0
      const uz = s.z1 - s.z0
      const ul = Math.hypot(ux, uz)
      const nx = -uz / ul
      const nz = ux / ul
      const h = ROW_H * (0.85 + 0.3 * (s.k % 97) / 97)
      shaded(env.pal.lavender, 1.04 + 0.18 * ((s.k >>> 8) % 61) / 61, col)
      const A = (y: number, side: number, up: number): V3 => [s.x0 + nx * ROW_HALF * side, y - 0.05 + up, s.z0 + nz * ROW_HALF * side]
      const B = (y: number, side: number, up: number): V3 => [s.x1 + nx * ROW_HALF * side, y - 0.05 + up, s.z1 + nz * ROW_HALF * side]
      // A tent hump: the ridge on the row's line, two sloped faces
      quad(acc, A(y0, 1, 0), B(y1, 1, 0), B(y1, 0, h), A(y0, 0, h), nx, 1, nz, col, .46)
      quad(acc, A(y0, -1, 0), B(y1, -1, 0), B(y1, 0, h), A(y0, 0, h), -nx, 1, -nz, shaded(col, 0.93), .46)
      metres += ul
      any = true
    }
    if (any) fields++
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
  }
  return { tris: (acc.p.length - before) / 9, metres, fields }
}

// ---------- the cell's pass ----------

export interface LinesStats {
  runs: number
  runM: number
  hedgeM: number
  wallM: number
  fenceM: number
  stoneM: number
  lavenderM: number
  lavenderFields: number
  tris: number
  planned: number
  ms: number
  /** Which mesh took the triangles: the cell's props mesh, its buildings mesh (no props mesh of its own), or none (no host: nothing planned) */
  into: 'props' | 'buildings' | 'none'
}

export const emptyLinesStats = (): LinesStats => ({ runs: 0, runM: 0, hedgeM: 0, wallM: 0, fenceM: 0, stoneM: 0, lavenderM: 0, lavenderFields: 0, tris: 0, planned: 0, ms: 0, into: 'none' })

export interface LinesArgs {
  /** Landuse polygons of the cell's tiles (fields, meadows) */
  polys: ReadonlyArray<FieldPolygon>
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  roadDist: (x: number, z: number) => number
  biomeAt: (x: number, z: number) => BiomeId
  season: Season
  /** The cell's rules for a point: not built up, not water, not a house, off the rider's J13b stretch */
  pointOk: (x: number, z: number) => boolean
  groundY: (x: number, z: number) => number
  /** Clearance at a vertex of a strip (the same test as the OSM hedges) */
  ok: (x: number, y: number, z: number) => boolean
  roads?: RoadClearance
  owns: (x: number, z: number) => boolean
  /** Lines the feed already draws (OSM hedges, walls, fences), local metres */
  existing: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
  capTris: number
  /** Terrain density of the tier: lavender from LAVENDER_FROM_DENSITY */
  density: number
  lean: boolean
  acc: LineAcc
  /** The farmland / vineyard / orchard polygons (the lavender is cut on the farmland ones) */
  fields: ReadonlyArray<FieldPolygon>
  /** F6: every run laid is reported here (its points and whether it is a hedge), so the far smudges keep off it */
  laidRuns?: Array<{ pts: ReadonlyArray<readonly [number, number]>; hedge: boolean }>
}

/** Plan and lay the cell's lines into `acc`. Everything is decided here, at plan time; nothing moves afterwards */
export function* layFieldLines(a: LinesArgs): Steps<LinesStats> {
  const t0 = performance.now()
  const st = emptyLinesStats()
  if (a.capTris <= 0) return st
  stepLabel.now = 'lines index'
  const index = new LineIndex()
  for (let i = 0; i < a.existing.length; i++) {
    if (i && i % 16 === 0) yield
    yield* index.addLineSteps(a.existing[i])
  }
  yield
  stepLabel.now = 'lines plan'
  const runs = yield* planLineSteps({ polys: a.polys, bounds: a.bounds, roadDist: a.roadDist, biomeAt: a.biomeAt, ok: a.pointOk, index, reachM: a.lean ? LINE_REACH_LEAN_M : LINE_REACH_M, minRoadM: 2, farKinds: dietOff() ? undefined : FAR_KINDS })
  st.planned = runs.length
  yield
  // Lavender first: it has its own cap inside this one
  const pals = new Map<BiomeId, LinePalette>()
  const palOf = (b: BiomeId) => {
    let p = pals.get(b)
    if (!p) pals.set(b, (p = linePalette(b, a.season)))
    return p
  }
  let budget = a.capTris
  // The mapped Provence plateaus keep a small foreground bed at Medium.
  // Leave the rest of the line budget for walls, fences and hedges.
  const centre = a.biomeAt((a.bounds.minX + a.bounds.maxX) / 2, (a.bounds.minZ + a.bounds.maxZ) / 2)
  const rowCap = a.density >= LAVENDER_FROM_DENSITY ? LAVENDER_CAP_TRIS
    : centre === 'lavender' && a.density >= 1.3 ? Math.min(640, Math.floor(budget / 4)) : 0
  if (rowCap > 0) {
    stepLabel.now = 'lines lavender'
    const lav = yield* layLavender(a.acc, { fields: a.fields, bounds: a.bounds, roadDist: a.roadDist, biomeAt: a.biomeAt, ok: a.pointOk, capTris: Math.min(rowCap, budget) }, { groundY: a.groundY, ok: a.ok, owns: a.owns, pal: palOf(centre) })
    st.lavenderM = Math.round(lav.metres)
    st.lavenderFields = lav.fields
    st.tris += lav.tris
    budget -= lav.tris
  }
  stepLabel.now = 'lines lay'
  // Nearest the road first: the budget runs out far away
  runs.sort((p, q) => p.d - q.d || p.key - q.key)
  let attempts = 0
  for (const r of runs) {
    if (r.tris > budget) continue
    // Include failed placement attempts. A busy roadside can reject
    // every wall, which used to bypass the pause after a successful run.
    if (++attempts % 4 === 0) yield
    const markP = a.acc.p.length
    const markC = a.acc.c.length
    const laid = layRun(a.acc, r, { groundY: a.groundY, ok: a.ok, roads: a.roads, owns: a.owns, pal: palOf(r.biome) })
    if (!laid.tris) continue
    if (laid.tris > budget) {
      // The plan estimate was low (end caps, tumbles): take the run back, the cap is hard
      a.acc.p.length = markP
      a.acc.c.length = markC
      continue
    }
    budget -= laid.tris
    st.tris += laid.tris
    st.runs++
    a.laidRuns?.push({ pts: r.pts, hedge: r.kind === 'hedge' })
    st.runM += Math.round(laid.metres)
    if (laid.kind === 'hedge') st.hedgeM += Math.round(laid.metres)
    else if (laid.kind === 'fence') st.fenceM += Math.round(laid.metres)
    else if (laid.kind === 'stoneline') st.stoneM += Math.round(laid.metres)
    else st.wallM += Math.round(laid.metres)
  }
  st.tris = Math.round(st.tris)
  st.ms = Math.round(performance.now() - t0)
  return st
}

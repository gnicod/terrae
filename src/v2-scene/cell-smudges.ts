// World v2 F6 far smudges of a cell: flat oval strokes on the ground 140-300 m from a road (lib/world-v2/smudges.ts plans them), in
// the shrub, hedge, lavender or meadow colour of the biome. They are written into the accumulator of the host mesh the landscape lines
// use (the cell's props mesh, else its buildings mesh, else none): 0 new draw calls, and, like the lines, not charged to the ledger.
// Colours come from the biome palette rows (the kit's dome tone, the lines' hedge and lavender, the ground paint for the meadow
// strokes), +-6 % value per stroke; nothing is hard-coded here.
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { mixHex } from '../shared/biome-look'
import type { BiomeId } from '../shared/biome-palette'
import type { Season } from '../shared/season'
import { jitterK, KIT, rowOf, toneHex } from '../v2/verge-kit'
import {
  planSmudges, STROKE_LIFT_M, strokeRing, type SmudgeEnv, type SmudgeKind, type Stroke,
} from '../v2/smudges'
import { linePalette, type LineAcc } from './cell-lines'
import { engineDebug } from '../engine/debug'

/** Dev switch (needs w3ddev or a dev build): ?w3dsmudges=off gives today's host mesh */
export function smudgesOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dsmudges') === 'off' && (dev || q.has('w3ddev'))
}
export function smudgesOff(): boolean {
  return engineDebug().smudgesOff
}

export interface SmudgeStats {
  /** Lattice squares that drew a cluster, strokes planned and strokes laid */
  sites: number
  planned: number
  drawn: number
  clusters: number
  tris: number
  capped: boolean
  ms: number
  by: Record<SmudgeKind, number>
  /** Which mesh took the triangles: the same host as the lines */
  into: 'props' | 'buildings' | 'none'
}

const emptyBy = (): Record<SmudgeKind, number> => ({ shrub: 0, hedge: 0, lavender: 0, meadowLight: 0, meadowDark: 0 })
export const emptySmudgeStats = (): SmudgeStats => ({ sites: 0, planned: 0, drawn: 0, clusters: 0, tris: 0, capped: false, ms: 0, by: emptyBy(), into: 'none' })

/** The lines laid in a cell, queried by distance: points along each run, 8 m bins */
export class LineProbe {
  private readonly bins = new Map<number, number[]>()
  private readonly size = 8
  private key(ix: number, iz: number): number {
    return (ix + 20000) * 40000 + (iz + 20000)
  }
  private add(x: number, z: number, hedge: boolean): void {
    const k = this.key(Math.floor(x / this.size), Math.floor(z / this.size))
    const l = this.bins.get(k)
    const h = hedge ? 1 : 0
    if (l) l.push(x, z, h)
    else this.bins.set(k, [x, z, h])
  }
  addLine(pts: ReadonlyArray<readonly [number, number]>, hedge: boolean, step = 2): void {
    for (let i = 0; i < pts.length; i++) {
      this.add(pts[i][0], pts[i][1], hedge)
      if (i === 0) continue
      const [ax, az] = pts[i - 1]
      const [bx, bz] = pts[i]
      const n = Math.floor(Math.hypot(bx - ax, bz - az) / step)
      for (let q = 1; q < n; q++) this.add(ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n, hedge)
    }
  }
  /** The nearest line point within r (distance, and whether it is a hedge), or null */
  near(x: number, z: number, r: number): { d: number; hedge: boolean } | null {
    const span = Math.ceil(r / this.size)
    const ix = Math.floor(x / this.size)
    const iz = Math.floor(z / this.size)
    let best = r * r
    let hedge = false
    let found = false
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const l = this.bins.get(this.key(ix + dx, iz + dz))
        if (!l) continue
        for (let i = 0; i < l.length; i += 3) {
          const ex = l[i] - x
          const ez = l[i + 1] - z
          const d2 = ex * ex + ez * ez
          if (d2 < best) {
            best = d2
            hedge = l[i + 2] === 1
            found = true
          }
        }
      }
    }
    return found ? { d: Math.sqrt(best), hedge } : null
  }
}

/** The colour of a stroke before its value jitter: a palette row tone, per kind */
export function smudgeHex(kind: SmudgeKind, biome: BiomeId, season: Season, k: number, ground: THREE.Color | null): string {
  const row = rowOf(biome)
  const lp = linePalette(biome, season)
  switch (kind) {
    case 'hedge':
      return '#' + lp.hedge.getHexString()
    case 'lavender':
      return '#' + lp.lavender.getHexString()
    case 'shrub': {
      // The tone F1 gives its domes in this biome (garrigue: its two scrubs), toned for the season like the hedge
      const dome = (KIT[biome] ?? KIT.temperate).find((e) => e.shape === 'dome')
      let hex = dome ? toneHex(dome.tone, row, k) : row.conifer
      if (season === 'winter') hex = mixHex(hex, row.earth, 0.4)
      else if (season === 'autumn') hex = mixHex(hex, row.earth, 0.2)
      return hex
    }
    case 'meadowLight':
    case 'meadowDark': {
      // The ground paint of the place, lighter or darker (a quarter of the way to white, or to black, kept small: it is the same meadow)
      const g = ground ?? new THREE.Color(row.meadow)
      const hex = '#' + g.getHexString()
      return kind === 'meadowLight' ? mixHex(hex, '#ffffff', 0.12) : mixHex(hex, '#000000', 0.12)
    }
  }
}

const TMP = new THREE.Color()

export interface LayEnv {
  groundY: (x: number, z: number) => number
  biomeAt: (x: number, z: number) => BiomeId
  season: Season
  /** The ground paint at a point (meadow strokes) */
  paintAt: (x: number, z: number, out: THREE.Color) => THREE.Color
}

/** Lay one stroke as a hexagon fan lying on the ground: 6 triangles wound upward, each vertex on the drawn ground + STROKE_LIFT_M */
export function layStroke(acc: LineAcc, s: Stroke, env: LayEnv, hexCache: Map<string, THREE.Color>): void {
  const ring = strokeRing(s)
  const cy = env.groundY(s.x, s.z) + STROKE_LIFT_M
  const ys = ring.map(([x, z]) => env.groundY(x, z) + STROKE_LIFT_M)
  const biome = env.biomeAt(s.x, s.z)
  let ground: THREE.Color | null = null
  if (s.kind === 'meadowLight' || s.kind === 'meadowDark') ground = env.paintAt(s.x, s.z, new THREE.Color())
  const hex = smudgeHex(s.kind, biome, env.season, s.k, ground)
  let base = hexCache.get(hex)
  if (!base) hexCache.set(hex, (base = new THREE.Color(hex)))
  TMP.copy(base).multiplyScalar(jitterK(s.jit))
  for (let k = 0; k < 6; k++) {
    const a = ring[k]
    const b = ring[(k + 1) % 6]
    // Counter-clockwise seen from above: centre, b, a
    acc.p.push(s.x, cy, s.z, b[0], ys[(k + 1) % 6], b[1], a[0], ys[k], a[1])
    for (let v = 0; v < 3; v++) acc.c.push(TMP.r, TMP.g, TMP.b)
  }
}

export interface SmudgeArgs extends SmudgeEnv {
  groundY: (x: number, z: number) => number
  season: Season
  paintAt: (x: number, z: number, out: THREE.Color) => THREE.Color
  acc: LineAcc
  /** The host's bounding sphere (strokes outside it would grow it: they are skipped so the host's culling is today's) */
  sphere: THREE.Sphere | null
}

/** Plan and lay the cell's strokes into `acc`. Everything is decided here, at plan time; nothing moves afterwards */
export function* laySmudges(a: SmudgeArgs): Steps<SmudgeStats> {
  const t0 = performance.now()
  const st = emptySmudgeStats()
  stepLabel.now = 'smudges plan'
  const plan = planSmudges(a)
  st.sites = plan.sites
  st.planned = plan.planned
  st.capped = plan.capped
  yield
  stepLabel.now = 'smudges lay'
  const cache = new Map<string, THREE.Color>()
  const env: LayEnv = { groundY: a.groundY, biomeAt: a.biomeAt, season: a.season, paintAt: a.paintAt }
  const clusters = new Set<number>()
  let mark = performance.now()
  for (const s of plan.strokes) {
    // Inside the host's bounds only: a stroke that would grow the bounding sphere is dropped
    if (a.sphere) {
      const ext = s.len * 0.5 + 0.5
      const y = a.groundY(s.x, s.z)
      const dx = s.x - a.sphere.center.x
      const dy = y - a.sphere.center.y
      const dz = s.z - a.sphere.center.z
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) + ext > a.sphere.radius) continue
    }
    layStroke(a.acc, s, env, cache)
    st.drawn++
    st.by[s.kind]++
    clusters.add(s.cluster)
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
  }
  st.clusters = clusters.size
  st.tris = st.drawn * 6
  st.ms = Math.round(performance.now() - t0)
  return st
}

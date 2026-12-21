// World v2 F2: big-facet banks and outcrops, the colour half. The geometry half (the denser lattice, the heights) is
// lib/world-v2/cell-banks.ts + cell-terrain.ts; this decides which vertices near a road are a rock face (steeper than
// 35 degrees) and which lie in a scree fan below one, once per cell (geometry only), and paints them over the ground
// look's colour (also on a repaint: the season changes the grass, not the stone). Colours come from the biome's palette
// rows through the ground look (rock; the fan is the rock lightened and desaturated toward the ground, on lava the dark
// rock itself), never from new hex values.
import * as THREE from 'three'
import { GROUND_CODE } from '../shared/mvt-classes'
import { BANK_REACH_M, demTan, fanWeight, rockSlopeShare, BANK_ROCK_FROM_DEG, FAN_SLOPE_DEG } from '../v2/cell-banks'
import { BENCH_CODE, WC_BARE_CODE, WC_SHRUB_CODE } from '../shared-scene/world-chunk'
import { engineDebug } from '../engine/debug'

/** ?w3dbanks=off with the dev hooks (w3ddev, or a dev build): today's lattice and colours */
export function banksOff(): boolean {
  return engineDebug().banksOff
}

/** Rock face paint at full slope share, share of the rock row */
export const ROCK_PAINT = 0.9
/** Fan paint at full weight */
export const FAN_PAINT = 0.8
/** The fan's colour: the rock row this much toward the ground it lies on, then this much toward white */
export const FAN_GROUND_MIX = 0.3
export const FAN_LIGHTEN = 0.12
/** Snow-bright vertex colours (the snow line's paint) keep their colour (PF2 uses the same luma cut) */
export const SNOW_LUMA = 0.7
/** The uphill probes of a fan, metres: from a point's gradient up to the longest fan */
const FAN_PROBES = [6, 10, 14, 18, 22, 26, 30, 34, 38, 42]
const FAN_FLAT_TAN = Math.tan((FAN_SLOPE_DEG * Math.PI) / 180)
const FACE_TAN = Math.tan(((BANK_ROCK_FROM_DEG + 4) * Math.PI) / 180)
/** The paint ramps in from the road's edge: the verge and shoulders beside the carriageway stay as they are */
const EDGE_FROM_M = 2
const EDGE_FULL_M = 6

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** How much of the ground under a vertex can be bare stone, by its ground code */
export function bareShareOf(code: number): number {
  if (code === 0 || code === GROUND_CODE.rock || code === WC_BARE_CODE || code === BENCH_CODE) return 1
  if (code === GROUND_CODE.grass || code === WC_SHRUB_CODE) return 0.7
  if (code === GROUND_CODE.wood) return 0.2
  return 0
}

/** The per-vertex weights of a cell: rock face share and scree fan weight (0 .. 1, geometry only) */
export interface BankPaint {
  rock: Float32Array
  fan: Float32Array
  rocks: number
  fans: number
}

export interface BankPaintInput {
  n: number
  xz: ArrayLike<number>
  /** Mesh normals (x y z per vertex) */
  normal: ArrayLike<number>
  dem(x: number, z: number): number
  /** Metres to the nearest road edge (Infinity: none near) */
  edgeDist(x: number, z: number): number
  /** The cell has banks to paint (candidates were found): the fan probes only run then */
  steep: boolean
  /** Which vertices are bank vertices (their mesh normal carries the seeded offsets: the DEM slope speaks for them) */
  isBank(i: number): boolean
}

/** Rock face and fan weights of every vertex within BANK_REACH_M of a road */
export function* bankPaintSteps(a: BankPaintInput): Generator<void, BankPaint> {
  const rock = new Float32Array(a.n)
  const fan = new Float32Array(a.n)
  let rocks = 0
  let fans = 0
  for (let i = 0; i < a.n; i++) {
    if (i % 512 === 0) yield
    const x = a.xz[2 * i]
    const z = a.xz[2 * i + 1]
    const ed = a.edgeDist(x, z)
    if (!(ed <= BANK_REACH_M)) continue
    const fade = smooth(EDGE_FROM_M, EDGE_FULL_M, ed)
    if (fade <= 0) continue
    let t = demTan(a.dem, x, z, 3)
    if (!a.isBank(i)) {
      const ny = a.normal[3 * i + 1]
      if (ny > 1e-3) t = Math.max(t, Math.hypot(a.normal[3 * i], a.normal[3 * i + 2]) / ny)
    }
    const r = rockSlopeShare(t) * fade
    if (r > 0.02) {
      rock[i] = r
      rocks++
      continue
    }
    if (!a.steep || t > FAN_FLAT_TAN * 1.2) continue
    // A gentle point: is there a rock face up-slope, close enough for a fan to reach?
    const gx = (a.dem(x + 3, z) - a.dem(x - 3, z)) / 6
    const gz = (a.dem(x, z + 3) - a.dem(x, z - 3)) / 6
    const g = Math.hypot(gx, gz)
    if (g < 0.06) continue
    const ux = gx / g
    const uz = gz / g
    for (const d of FAN_PROBES) {
      const px = x + ux * d
      const pz = z + uz * d
      if (demTan(a.dem, px, pz, 3) < FACE_TAN) continue
      const w = fanWeight(d, px, pz, -uz, ux) * fade * (1 - smooth(FAN_FLAT_TAN * 0.9, FAN_FLAT_TAN * 1.2, t))
      if (w > 0.02) {
        fan[i] = w
        fans++
      }
      break
    }
  }
  return { rock, fan, rocks, fans }
}

const WHITE = new THREE.Color(1, 1, 1)
const FAN_TMP = new THREE.Color()

/** The scree fan colour: the rock row toward the ground it lies on, a little lighter; on lava the dark rock itself */
export function fanColour(out: THREE.Color, rock: THREE.Color, ground: THREE.Color, lava: boolean): THREE.Color {
  out.copy(rock)
  if (lava) return out
  return out.lerp(ground, FAN_GROUND_MIX).lerp(WHITE, FAN_LIGHTEN)
}

/** Paints a vertex colour in place with the rock row and the fan; false when nothing changed */
export function paintBank(out: THREE.Color, rockRow: THREE.Color | undefined, lava: boolean, code: number, rock: number, fan: number): boolean {
  if (!rockRow) return false
  const bare = bareShareOf(code)
  if (bare <= 0) return false
  const rw = rock * bare
  const fw = fan * bare
  if (rw <= 0.01 && fw <= 0.01) return false
  // Snow-bright ground keeps its colour
  if (0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b > SNOW_LUMA) return false
  if (rw > 0.01) out.lerp(rockRow, Math.min(1, rw) * ROCK_PAINT)
  else out.lerp(fanColour(FAN_TMP, rockRow, out, lava), Math.min(1, fw) * FAN_PAINT)
  return true
}

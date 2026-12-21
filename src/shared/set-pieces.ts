// Rural set pieces by a farmstead (the real-world plan, props #31-35): a windpump on the outback,
// Karoo and Plains farms, a red barn and a silo on North American farms, yurts in Central Asia.
// Only by a lone house near the road (a farm, as far as the tiles tell), never in a village.
// Low-poly: each piece is well under 200 triangles (the house material is double-sided: thin parts are one face).
import { hexToLinear, type Rgb, type TriBuilder } from './buildings'
import type { HouseZone } from './zones'

export type SetPieceKind = 'windpump' | 'barn' | 'silo' | 'yurt'

/** Where on Earth, as far as set pieces care (biomeAt) */
export interface SetPiecePlace {
  region?: string
  biome: string
  dryness?: number
}

/**
 * The pieces by one farmstead (empty for most): `rnd` decides, so a farm keeps its pieces from
 * one build to the next. The Plains are North America's steppe; the Karoo is the dry Cape farmland.
 */
export function farmsteadPieces(zone: HouseZone, place: SetPiecePlace | null, rnd: () => number): SetPieceKind[] {
  const dry = !!place && (place.biome === 'steppe' || place.biome === 'hot-desert' || place.biome === 'cold-desert' || (place.dryness ?? 0) > 0.55)
  switch (zone) {
    case 'outback':
      return rnd() < 0.6 ? ['windpump'] : []
    case 'africa-farm':
    case 'cape-dutch':
      return dry && rnd() < 0.6 ? ['windpump'] : []
    case 'na-clapboard': {
      const out: SetPieceKind[] = []
      if (rnd() < 0.55) out.push('barn', 'silo')
      if ((dry || place?.region === 'na-plains') && rnd() < 0.45) out.push('windpump')
      return out
    }
    case 'central-asia':
      return rnd() < 0.5 ? (rnd() < 0.5 ? ['yurt', 'yurt'] : ['yurt']) : []
    default:
      return []
  }
}

/** Footprint of a piece (width along the farm's axis, depth), metres, for placing it clear of the rest */
export function pieceSize(kind: SetPieceKind): [number, number] {
  return kind === 'barn' ? [16, 10] : kind === 'silo' ? [5, 5] : kind === 'yurt' ? [6.5, 6.5] : [4, 4]
}

const C = hexToLinear

export interface PieceInput {
  /** Centre and axis (unit vector) on the ground */
  x: number
  z: number
  ux: number
  uz: number
  /** The ground's lowest and highest point under the piece */
  y0: number
  y1: number
  rnd: () => number
}

export function addSetPiece(G: TriBuilder, kind: SetPieceKind, { x, z, ux, uz, y0, y1, rnd }: PieceInput): void {
  const P = (lx: number, ly: number, lz: number) => [x + lx * ux - lz * uz, y0 + ly, z + lx * uz + lz * ux]
  const box = (x0: number, x1: number, ya: number, yb: number, z0: number, z1: number, col: Rgb, top: Rgb | null = col) => {
    G.quad(P(x0, ya, z1), P(x1, ya, z1), P(x1, yb, z1), P(x0, yb, z1), col)
    G.quad(P(x1, ya, z0), P(x0, ya, z0), P(x0, yb, z0), P(x1, yb, z0), col)
    G.quad(P(x1, ya, z1), P(x1, ya, z0), P(x1, yb, z0), P(x1, yb, z1), col)
    G.quad(P(x0, ya, z0), P(x0, ya, z1), P(x0, yb, z1), P(x0, yb, z0), col)
    if (top) G.quad(P(x0, yb, z1), P(x1, yb, z1), P(x1, yb, z0), P(x0, yb, z0), top)
  }
  const ring = (r0: number, r1: number, ya: number, yb: number, col: Rgb, n: number) => {
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2
      const a1 = ((k + 1) / n) * Math.PI * 2
      G.quad(P(Math.cos(a1) * r0, ya, Math.sin(a1) * r0), P(Math.cos(a0) * r0, ya, Math.sin(a0) * r0), P(Math.cos(a0) * r1, yb, Math.sin(a0) * r1), P(Math.cos(a1) * r1, yb, Math.sin(a1) * r1), col)
    }
  }
  // Every piece stands from below the lowest ground to its own height above the highest
  const lift = y1 - y0
  switch (kind) {
    case 'windpump': {
      // A lattice tower of four splayed legs and two braces, the bladed wheel and its tail vane on top, a round tank at the foot
      const steel = C('#8d9298')
      const H = lift + 9
      const b = 1.5
      const t = 0.35
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        // A leg: two crossed thin strips (the house material is double-sided) from the splayed foot to the narrow top
        const fx = sx * b
        const fz = sz * b
        const tx = sx * t
        const tz = sz * t
        const e = 0.07
        G.quad(P(fx - e, -0.5, fz), P(fx + e, -0.5, fz), P(tx + e, H, tz), P(tx - e, H, tz), steel)
        G.quad(P(fx, -0.5, fz - e), P(fx, -0.5, fz + e), P(tx, H, tz + e), P(tx, H, tz - e), steel)
      }
      for (const f of [0.35, 0.7]) {
        const y = lift + (H - lift) * f
        const r = b + (t - b) * ((y + 0.5) / (H + 0.5))
        box(-r, r, y, y + 0.08, -r, -r + 0.06, steel, null)
        box(-r, r, y, y + 0.08, r - 0.06, r, steel, null)
        box(-r, -r + 0.06, y, y + 0.08, -r, r, steel, null)
        box(r - 0.06, r, y, y + 0.08, -r, r, steel, null)
      }
      // The head: a hub, the wheel facing the wind (along the piece's axis), 12 blades, the tail vane behind
      box(-0.3, 0.3, H, H + 0.5, -0.25, 0.25, steel)
      const hubX = 0.45
      const hy = H + 0.25
      const R = 1.6
      const blade = C('#c9ccd0')
      for (let k = 0; k < 12; k++) {
        const a0 = (k / 12) * Math.PI * 2
        const a1 = a0 + 0.36
        const i0 = 0.35
        const pa = P(hubX, hy + Math.sin(a0) * i0, Math.cos(a0) * i0)
        const pb = P(hubX, hy + Math.sin(a0) * R, Math.cos(a0) * R)
        const pc = P(hubX, hy + Math.sin(a1) * R, Math.cos(a1) * R)
        G.tri(pa, pb, pc, blade)
      }
      const vane = C('#b9bcc0')
      G.quad(P(-0.3, hy - 0.1, 0), P(-2.6, hy - 0.5, 0), P(-2.6, hy + 0.7, 0), P(-0.3, hy + 0.2, 0), vane)
      // The tank beside the foot (galvanised, low and wide)
      const tank = C('#a4a9ad')
      const tx = 2.6
      const tankP = (lx: number, ly: number, lz: number) => P(tx + lx, ly, lz)
      for (let k = 0; k < 10; k++) {
        const a0 = (k / 10) * Math.PI * 2
        const a1 = ((k + 1) / 10) * Math.PI * 2
        const r = 1.5
        G.quad(tankP(Math.cos(a1) * r, -0.5, Math.sin(a1) * r), tankP(Math.cos(a0) * r, -0.5, Math.sin(a0) * r), tankP(Math.cos(a0) * r, lift + 1.1, Math.sin(a0) * r), tankP(Math.cos(a1) * r, lift + 1.1, Math.sin(a1) * r), tank)
      }
      break
    }
    case 'barn': {
      // A red gambrel barn, white trim and a white X on the big doors
      const red = C(rnd() < 0.8 ? '#8e2b22' : '#a0412e')
      const roof = C('#4a4d52')
      const white = C('#eeeae2')
      const hw = 8
      const hd = 5
      const W = lift + 4.2
      box(-hw, hw, -0.8, W, -hd, hd, red, null)
      // Gambrel: steep lower slope to the knee, shallow upper slope to the ridge
      const kY = W + 2.4
      const kz = hd * 0.62
      const rY = kY + 1.7
      const o = 0.3
      // +z slopes wound like the box's +z face, the -z ones mirrored
      G.quad(P(-hw - o, W - 0.2, hd + o), P(hw + o, W - 0.2, hd + o), P(hw + o, kY, kz), P(-hw - o, kY, kz), roof)
      G.quad(P(-hw - o, kY, kz), P(hw + o, kY, kz), P(hw + o, rY, 0), P(-hw - o, rY, 0), roof)
      G.quad(P(hw + o, W - 0.2, -hd - o), P(-hw - o, W - 0.2, -hd - o), P(-hw - o, kY, -kz), P(hw + o, kY, -kz), roof)
      G.quad(P(hw + o, kY, -kz), P(-hw - o, kY, -kz), P(-hw - o, rY, 0), P(hw + o, rY, 0), roof)
      // The gable ends (a pentagon each side) and the doors on the end facing +x
      for (const sx of [-1, 1]) {
        const xx = sx * hw
        const pts: Array<[number, number]> = [[-hd, W], [-kz, kY], [0, rY], [kz, kY], [hd, W]]
        for (let k = 1; k < pts.length; k++) {
          if (sx > 0) G.tri(P(xx, W, 0), P(xx, pts[k - 1][1], pts[k - 1][0]), P(xx, pts[k][1], pts[k][0]), red)
          else G.tri(P(xx, W, 0), P(xx, pts[k][1], pts[k][0]), P(xx, pts[k - 1][1], pts[k - 1][0]), red)
        }
      }
      const dx = hw + 0.04
      G.quad(P(dx, lift, 1.8), P(dx, lift, -1.8), P(dx, lift + 3.4, -1.8), P(dx, lift + 3.4, 1.8), white)
      G.quad(P(dx + 0.02, lift + 0.15, 1.6), P(dx + 0.02, lift + 0.15, -1.6), P(dx + 0.02, lift + 3.25, -1.6), P(dx + 0.02, lift + 3.25, 1.6), red)
      G.quad(P(dx + 0.04, lift + 0.15, 1.6), P(dx + 0.04, lift + 0.15, 1.25), P(dx + 0.04, lift + 3.25, -1.6), P(dx + 0.04, lift + 3.25, -1.25), white)
      G.quad(P(dx + 0.04, lift + 0.15, -1.25), P(dx + 0.04, lift + 0.15, -1.6), P(dx + 0.04, lift + 3.25, 1.25), P(dx + 0.04, lift + 3.25, 1.6), white)
      break
    }
    case 'silo': {
      // A tall round silo with a domed cap (concrete or blue steel)
      const col = C(rnd() < 0.6 ? '#c9c4b8' : '#6f86a0')
      const H = lift + 13 + rnd() * 4
      const r = 2.3
      ring(r, r, -0.8, H, col, 10)
      ring(r, r * 0.6, H, H + 1.1, C('#b8bcc0'), 10)
      ring(r * 0.6, 0, H + 1.1, H + 1.6, C('#b8bcc0'), 10)
      break
    }
    case 'yurt': {
      // A white felt yurt: a low round wall, a shallow cone roof with a dark crown ring, an orange door
      const felt = C('#ece5d4')
      const r = 3.1
      const W = lift + 1.6
      ring(r, r, -0.5, W, felt, 12)
      ring(r + 0.15, 0.55, W, W + 1.5, C('#e2dac6'), 12)
      ring(0.55, 0, W + 1.5, W + 1.7, C('#4a3a2c'), 12)
      // Bands round the wall and the door facing +x
      ring(r + 0.02, r + 0.02, lift + 0.9, lift + 1.05, C('#8a3a2a'), 12)
      G.quad(P(r + 0.05, lift, 0.45), P(r + 0.05, lift, -0.45), P(r + 0.05, lift + 1.45, -0.45), P(r + 0.05, lift + 1.45, 0.45), C('#c0562e'))
      break
    }
  }
}

// World v2 mown verge (L1): how far a ground vertex stands from a drawn road's edge, as the 0..1 weight of the lighter, flatter
// "mown" strip that runs along the tarmac. Written once per terrain vertex at build time (attribute aMown, 8 bit), read by the
// ground detail shader. The 10 m distance field is too coarse for a 2 m band, so this measures to the road polylines themselves.
import { HALF_WIDTH_M } from './distance-field'
import { pause, type Steps } from '../shared/steps'

/** Fully mown up to this far past the road's edge (m), gone by MOWN_END_M */
export const MOWN_FULL_M = 0.6
export const MOWN_END_M = 2.0

const BUCKET_M = 16

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The mown weight at an edge distance (m, negative on the road) */
export function mownWeight(edgeM: number): number {
  return 1 - smooth(MOWN_FULL_M, MOWN_END_M, edgeM)
}

export interface MownLine {
  cls: string
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  /** Per sample: segments leaving a bridge or tunnel sample are skipped (no verge under a deck) */
  kind?: ArrayLike<string>
}

/** Road segments bucketed by 16 m cells, each reaching MOWN_END_M past its edge */
export class MownIndex {
  private readonly buckets = new Map<number, number[]>()
  private readonly seg: number[] = []
  private readonly half: number[] = []

  constructor(lines: ReadonlyArray<MownLine>) {
    const reach = MOWN_END_M + 4
    for (const l of lines) {
      const h = HALF_WIDTH_M[l.cls] ?? 3
      for (let i = 0; i + 1 < l.sx.length; i++) {
        if (l.kind && (l.kind[i] === 'bridge' || l.kind[i] === 'tunnel')) continue
        const k = this.half.length
        this.half.push(h)
        this.seg.push(l.sx[i], l.sz[i], l.sx[i + 1], l.sz[i + 1])
        const r = reach + h
        const x0 = Math.floor((Math.min(l.sx[i], l.sx[i + 1]) - r) / BUCKET_M)
        const x1 = Math.floor((Math.max(l.sx[i], l.sx[i + 1]) + r) / BUCKET_M)
        const z0 = Math.floor((Math.min(l.sz[i], l.sz[i + 1]) - r) / BUCKET_M)
        const z1 = Math.floor((Math.max(l.sz[i], l.sz[i + 1]) + r) / BUCKET_M)
        for (let bx = x0; bx <= x1; bx++) {
          for (let bz = z0; bz <= z1; bz++) {
            const key = bx * 65536 + bz
            const b = this.buckets.get(key)
            if (b) b.push(k)
            else this.buckets.set(key, [k])
          }
        }
      }
    }
  }

  get size(): number {
    return this.half.length
  }

  /** Metres from (x, z) to the nearest drawn road edge, Infinity when none is within reach */
  edgeDistance(x: number, z: number): number {
    const b = this.buckets.get(Math.floor(x / BUCKET_M) * 65536 + Math.floor(z / BUCKET_M))
    if (!b) return Infinity
    let best = Infinity
    for (const k of b) {
      const ax = this.seg[4 * k]
      const az = this.seg[4 * k + 1]
      const dx = this.seg[4 * k + 2] - ax
      const dz = this.seg[4 * k + 3] - az
      const len2 = dx * dx + dz * dz
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0
      const px = ax + dx * t - x
      const pz = az + dz * t - z
      const e = Math.sqrt(px * px + pz * pz) - this.half[k]
      if (e < best) best = e
    }
    return best
  }
}

/** The 8 bit weight of every vertex of an xz array (pairs), in slices */
export function* mownSteps(xz: ArrayLike<number>, lines: ReadonlyArray<MownLine>, stride = 1024): Steps<Uint8Array> {
  const n = xz.length / 2
  const out = new Uint8Array(n)
  const index = new MownIndex(lines)
  if (!index.size) return out
  for (let i = 0; i < n; i++) {
    if (pause(i, stride)) yield
    const e = index.edgeDistance(xz[2 * i], xz[2 * i + 1])
    if (e < MOWN_END_M) out[i] = Math.round(255 * mownWeight(e))
  }
  return out
}

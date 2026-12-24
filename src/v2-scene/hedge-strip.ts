// World v2 hedge strip: a low strip along a line, two faces and a top, 1.5 m a step; segments in a road's way, a house or water are left out.
// Own file so the F4 lines (cell-lines.ts) and the cell's extras (cell-extras.ts) share it without importing each other.
import * as THREE from 'three'

const HEDGE_COL = new THREE.Color('#4d6b3a')
const HEDGE_TOP = new THREE.Color('#5d7d45')

/** Half the width of a hedge strip at its foot */
export const HEDGE_HALF_W = 0.45

export interface HedgeOpts {
  /** F4: height range per step (default 1.1 + 0.4) */
  h0?: number
  h1?: number
  col?: THREE.Color
  top?: THREE.Color
  /** F4 S size: 3 m steps, the two faces meet in a ridge (no top face) */
  far?: boolean
  /** Report accepted length independently of end-cap geometry. */
  onLength?: (metres: number) => void
}

export function hedgeStrip(acc: { p: number[]; c: number[] }, line: ReadonlyArray<readonly [number, number]>, groundY: (x: number, z: number) => number, ok: (x: number, y: number, z: number) => boolean, owns: (x: number, z: number) => boolean, seed: number, opts: HedgeOpts = {}): number {
  let tris = 0
  let metres = 0
  const far = !!opts.far
  const STEP = far ? 3 : 1.5
  const W = HEDGE_HALF_W
  const h0 = opts.h0 ?? 1.1
  const hSpan = (opts.h1 ?? 1.5) - h0
  const colA = opts.col ?? HEDGE_COL
  const colTop = opts.top ?? HEDGE_TOP
  let k = (seed % 2147483646) + 1
  const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1]
    const [bx, bz] = line[i]
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 0.5) continue
    const ux = (bx - ax) / len
    const uz = (bz - az) / len
    const wx = -uz
    const wz = ux
    const n = Math.max(1, Math.round(len / STEP))
    type Station = { x: number; z: number; y: number; h: number; fullness: number }
    type Point = [number, number, number]
    const v = (p: Station, o: number, up: number): Point =>
      [p.x + wx * o, p.y - .1 + up * p.h, p.z + wz * o]
    const quad = (a: Point, b: Point, c: Point, d: Point, col: THREE.Color, light = 1, footA = false, footB = false) => {
      for (const point of [a, b, c, a, c, d]) {
        acc.p.push(...point)
        const foot = (footA && (point === a || point === b)) || (footB && (point === c || point === d))
        const tint = foot ? colA : col
        const scale = foot ? .38 : light
        acc.c.push(tint.r * scale, tint.g * scale, tint.b * scale)
      }
      tris += 2
    }
    // Reuse the crown across adjacent spans. Shade the roots on all faces,
    // including the ends exposed by clearance gaps.
    const profile = (p: Station) => {
      const w = W * (.49 + .34 * p.fullness)
      return [v(p, -W, 0), v(p, -w, .79 + .18 * p.fullness),
              v(p, w, 1 - .18 * p.fullness), v(p, W, 0)]
    }
    let prev: Station | undefined
    let end: Point[] | undefined
    const cap = () => {
      if (end) quad(end[0], end[3], end[2], end[1], colTop, .76, true)
      end = undefined
    }
    for (let q = 0; q <= n; q++) {
      const x = ax + (ux * len * q) / n
      const z = az + (uz * len * q) / n
      const y = groundY(x, z)
      const h = h0 + rnd() * hSpan
      // Keep the same seeded sequence through clipped and unowned spans.
      const fullness = far ? 0 : .5 + .5 * Math.sin(x * 2.71 + z * 1.91 + seed % 113)
      const cur = { x, z, y, h, fullness }
      if (prev && owns((prev.x + x) / 2, (prev.z + z) / 2) && ok(x, y, z) && ok(prev.x, prev.y, prev.z)) {
        metres += len / n
        const A = prev
        const B = cur
        if (far) {
          // Ridge: the faces meet on the line (a hedge past 150 m is a dark band with a lit side)
          quad(v(A, -W, 0), v(B, -W, 0), v(B, 0, 1), v(A, 0, 1), colA)
          quad(v(A, 0, 1), v(B, 0, 1), v(B, W, 0), v(A, W, 0), colTop)
        } else {
          const left = end ?? profile(A), right = profile(B)
          const light = .81 + .47 * cur.fullness
          if (!end) quad(left[3], left[0], left[1], left[2], colTop, .76, true)
          quad(left[0], right[0], right[1], left[1], colTop, light * .86, true)
          quad(left[1], right[1], right[2], left[2], colTop, light)
          quad(left[2], right[2], right[3], left[3], colTop, light * .86, false, true)
          end = right
        }
      } else cap()
      prev = cur
    }
    cap()
  }
  opts.onLength?.(metres)
  return tris
}

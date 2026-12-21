// Barriers on the drop side of our road (realism roadmap K1/#2): where the ground falls more than
// RAIL_DROP_M within 9 m of the road, a barrier stands on the shoulder's outer edge, by country:
// a galvanised W-beam on posts (default, Italy's bends), a stone muret on French mountain roads,
// a white-capped stone parapet on Spanish ones. One merged mesh per chunk, vertex colours.
import * as THREE from 'three'
import { trackAt, tangentAt, type Track } from '../shared/route-track'
import type { RoadClearance } from '../shared/road-clearance'
import { roadProfileY } from './road-mesh'

export type BarrierKit = 'wbeam' | 'muret' | 'parapet' | 'coastal-wall'

/** The barrier a country builds on a mountain road at this altitude */
export function barrierKit(country: string | null, altM: number): BarrierKit {
  if (country === 'FR' && altM > 800) return 'muret'
  if ((country === 'ES' || country === 'AD') && altM > 600) return 'parapet'
  return 'wbeam'
}

/** Drop under the road within 9 m that calls for a barrier */
export const RAIL_DROP_M = 3
const STEP_M = 4

export interface RoadEdgeInput {
  track: Track
  s0: number
  s1: number
  groundY: (x: number, z: number) => number
  /** No barrier here (a bridge, a tunnel, a side road's mouth on that side) */
  skip: (s: number, side: 1 | -1) => boolean
  kitAt: (s: number) => BarrierKit
  /** Test the full chord between posts, including the cap and buried foot. */
  clearance?: RoadClearance
  /** The strip's half width (default 3): the barrier stands 0.75 m past it */
  half?: number
  /** A barrier here whatever the drop (world v2: the outside of a tight bend); default none */
  force?: (s: number, side: 1 | -1) => boolean
}

export function buildRoadEdges(input: RoadEdgeInput): { geometry: THREE.BufferGeometry | null; metres: number } {
  const { track, groundY } = input
  const half = input.half ?? 3
  const RAIL_OFF_M = half + 0.75
  const P: number[] = []
  const C: number[] = []
  const col = new THREE.Color()
  const quad = (a: number[], b: number[], c: number[], d: number[], hex: string) => {
    col.set(hex)
    P.push(...a, ...b, ...c, ...a, ...c, ...d)
    for (let k = 0; k < 6; k++) C.push(col.r, col.g, col.b)
  }
  let metres = 0
  for (const side of [1, -1] as const) {
    let prev: { at: (dl: number, y: number) => number[]; kit: BarrierKit; s: number } | null = null
    for (let s = Math.ceil(input.s0 / STEP_M) * STEP_M; s < input.s1; s += STEP_M) {
      const c = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const rx = -tz * side
      const rz = tx * side
      const drop = c.y - groundY(c.x + rx * 9, c.z + rz * 9)
      const on = (drop > RAIL_DROP_M || !!input.force?.(s, side)) && !input.skip(s, side)
      if (!on) {
        prev = null
        continue
      }
      const base = c.y + roadProfileY(RAIL_OFF_M, half)
      // A point dl metres out from the barrier line, at height y over its foot
      const at = (dl: number, y: number) => [c.x + rx * (RAIL_OFF_M + dl), base + y, c.z + rz * (RAIL_OFF_M + dl)]
      const kit = input.kitAt(s)
      const clearance = input.clearance
      if (clearance) {
        const [x, , z] = at(0.24, 0)
        const depth = kit === 'coastal-wall' ? 1.8 : 0.6
        if (clearance.hitR(x, base - depth, base + 0.93, z, 0.29, true)) {
          prev = null
          continue
        }
        if (prev && prev.kit === kit) {
          const [px, py, pz] = prev.at(0.24, 0)
          const length = Math.hypot(x - px, z - pz)
          // The two endpoint discs are inside this rectangle, as is their
          // entire convex hull. A return leg can cut the middle of a beam
          // even when both posts stand clear on their own.
          if (length < 0.01 || clearance.hitRect((x + px) / 2, (z + pz) / 2,
            (x - px) / length, (z - pz) / length, length / 2 + 0.29, 0.29,
            Math.min(base, py) - depth, Math.max(base, py) + 0.93, 0, true)) prev = null
        }
      }
      // Faces wound toward the road (inner) and the drop (outer): side flips the frame's handedness
      const face = (a: number[], b: number[], cc: number[], d: number[], hex: string) => (side > 0 ? quad(a, b, cc, d, hex) : quad(b, a, d, cc, hex))
      if (kit === 'wbeam') {
        // A post at every step: two crossed strips
        const ax = c.x + rx * (RAIL_OFF_M + 0.12)
        const az = c.z + rz * (RAIL_OFF_M + 0.12)
        const w = 0.06
        quad([ax - tx * w, base - 0.5, az - tz * w], [ax + tx * w, base - 0.5, az + tz * w], [ax + tx * w, base + 0.8, az + tz * w], [ax - tx * w, base + 0.8, az - tz * w], '#7d8287')
        quad([ax + tx * w, base - 0.5, az + tz * w], [ax - tx * w, base - 0.5, az - tz * w], [ax - tx * w, base + 0.8, az - tz * w], [ax + tx * w, base + 0.8, az + tz * w], '#7d8287')
      }
      if (prev && prev.kit === kit) {
        const p = prev.at
        if (kit === 'wbeam') {
          // The beam: a 0.33 m strip at 0.45-0.78 m, both faces, and its top edge
          face(p(0, 0.45), at(0, 0.45), at(0, 0.78), p(0, 0.78), '#b4b9bd')
          face(p(0, .78), at(0, .78), at(.04, .78), p(.04, .78), '#c9cdd0')
          face(at(0.04, 0.45), p(0.04, 0.45), p(0.04, 0.78), at(0.04, 0.78), '#9aa0a5')
        } else if (kit === 'coastal-wall') {
          const h = 0.84
          const w = 0.48
          const course = Math.floor(s / STEP_M) % 3
          const stone = course === 0 ? '#d4c4a8' : course === 1 ? '#c5b396' : '#ddd0b8'
          const top = '#f0e9da'
          face(p(0, -0.45), at(0, -0.45), at(0, h), p(0, h), stone)
          face(at(w, -1.8), p(w, -1.8), p(w, h), at(w, h), stone)
          face(p(-0.03, h), at(-0.03, h), at(w + 0.03, h), p(w + 0.03, h), top)
          face(p(-0.03, h + 0.08), at(-0.03, h + 0.08), at(w + 0.03, h + 0.08), p(w + 0.03, h + 0.08), top)
          face(p(-0.03, h), at(-0.03, h), at(-0.03, h + 0.08), p(-0.03, h + 0.08), top)
          face(at(w + 0.03, h), p(w + 0.03, h), p(w + 0.03, h + 0.08), at(w + 0.03, h + 0.08), top)
        } else {
          const h = kit === 'muret' ? 0.55 : 0.7
          const w = kit === 'muret' ? 0.45 : 0.4
          const block = Math.floor(s / STEP_M) % 5
          const stone = kit === 'muret' ? (block === 0 ? '#aaa092' : block === 2 ? '#938b80' : '#9b948a')
            : (block === 1 ? '#c1ab90' : block === 3 ? '#ccbba4' : '#c9bca8')
          const top = kit === 'muret' ? '#8d867c' : '#f2f0ea'
          face(p(0, -.3), at(0, -.3), at(0, .13), p(0, .13), kit === 'muret' ? '#746f60' : '#997d60')
          face(p(0, .13), at(0, .13), at(0, h - .075), p(0, h - .075), stone)
          face(p(0, h - .075), at(0, h - .075), at(0, h), p(0, h), top)
          face(at(w, -0.6), p(w, -0.6), p(w, h), at(w, h), stone)
          face(p(0, h), at(0, h), at(w, h), p(w, h), top)
        }
        metres += s - prev.s
      }
      prev = { at, kit, s }
    }
  }
  if (!P.length) return { geometry: null, metres: 0 }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3))
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return { geometry: g, metres }
}

/** The month a season shows (snow walls read the snow line of that month): spring is May, the passes' opening */
export const SEASON_MONTH: Record<'spring' | 'summer' | 'autumn' | 'winter', number> = { spring: 4, summer: 6, autumn: 9, winter: 0 }

/**
 * Snow wall height (metres) beside a road at `altM` with that month's snow line: walls start
 * 150 m under the snow line (the snowpack lies there, ploughed back), grow 1 m per 100 m of
 * height, up to 4.5 m (the Galibier and the Stelvio in early June)
 */
export function snowWallHeight(altM: number, snowLineM: number): number {
  const over = altM - (snowLineM - 150)
  return over <= 0 ? 0 : Math.min(4.5, 0.6 + over / 100)
}

export interface SnowWallInput {
  track: Track
  s0: number
  s1: number
  groundY: (x: number, z: number) => number
  skip: (s: number, side: 1 | -1) => boolean
  /** Wall height at s (0 = none) */
  heightAt: (s: number) => number
  seed: number
  /** The strip's half width (default 3): the wall moves out by the difference */
  half?: number
  /** A high bank can reach the next switchback even with a clear foot. */
  clearance?: RoadClearance
}

/**
 * Snow walls along both sides of our road: a ploughed bank from the shoulder's edge, its face
 * toward the road slightly leaning back, an uneven top. Vertex colours (white, blue-grey in the
 * cut), one merged mesh a chunk
 */
export function buildSnowWalls(input: SnowWallInput): { geometry: THREE.BufferGeometry | null; metres: number } {
  const { track, groundY } = input
  const half = input.half ?? 3
  const D = half - 3
  const P: number[] = []
  const C: number[] = []
  const white = new THREE.Color('#f4f6f8')
  const face = new THREE.Color('#dfe6ee')
  const deep = new THREE.Color('#c9d4e0')
  const push = (pts: number[][], cols: THREE.Color[]) => {
    for (const p of pts) P.push(p[0], p[1], p[2])
    for (const c of cols) C.push(c.r, c.g, c.b)
  }
  let metres = 0
  const STEP = 3
  let k = input.seed
  const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647
  for (const side of [1, -1] as const) {
    let prev: { a: number[]; b: number[]; c: number[]; d: number[] } | null = null
    for (let s = Math.ceil(input.s0 / STEP) * STEP; s < input.s1; s += STEP) {
      const h = input.heightAt(s)
      if (h <= 0.2 || input.skip(s, side)) {
        prev = null
        continue
      }
      const c = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const rx = -tz * side
      const rz = tx * side
      const base = c.y + roadProfileY(4.4 + D, half) - 0.1
      const hh = h * (0.85 + rnd() * 0.3)
      // The face: from the foot at 4.5 m to the top lip at 5.0 m; the top runs back to 6.5 m, then down to the ground
      const P0 = [c.x + rx * (4.5 + D), base, c.z + rz * (4.5 + D)]
      const P1 = [c.x + rx * (5.0 + D), base + hh, c.z + rz * (5.0 + D)]
      const P2 = [c.x + rx * (6.6 + D), base + hh * 0.9, c.z + rz * (6.6 + D)]
      const g3 = groundY(c.x + rx * (8 + D), c.z + rz * (8 + D))
      const P3 = [c.x + rx * (8.5 + D), Math.min(base + hh * 0.5, Math.max(g3, base - 2)), c.z + rz * (8.5 + D)]
      const rc = input.clearance
      if (rc) {
        const lo = Math.min(base, P3[1])
        const hi = P1[1]
        if (rc.hitR(P0[0], lo, hi, P0[2], 0.3, true) || rc.hitR(P1[0], lo, hi, P1[2], 0.3, true)) {
          prev = null
          continue
        }
        if (rc.hitR(P2[0], lo, hi, P2[2], 0.4) || rc.hitR(P3[0], lo, hi, P3[2], 0.4)) {
          P2[0] = c.x + rx * (5.35 + D)
          P2[2] = c.z + rz * (5.35 + D)
          P3[0] = c.x + rx * (5.8 + D)
          P3[2] = c.z + rz * (5.8 + D)
          P3[1] = Math.min(base + hh * 0.45, Math.max(groundY(P3[0], P3[2]), base - 2))
        }
      }
      const cur = { a: P0, b: P1, c: P2, d: P3 }
      if (prev && rc) {
        // Enclose the whole sloped panel, including the space between the
        // samples. The four horizontal extremes are the two feet on each row.
        let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
        for (const p of [prev.a, prev.d, cur.a, cur.d]) {
          const u = tx * p[0] + tz * p[2]
          const v = -tz * p[0] + tx * p[2]
          u0 = Math.min(u0, u)
          u1 = Math.max(u1, u)
          v0 = Math.min(v0, v)
          v1 = Math.max(v1, v)
        }
        const u = (u0 + u1) / 2, v = (v0 + v1) / 2
        if (rc.hitRect(tx * u - tz * v, tz * u + tx * v, tx, tz, (u1 - u0) / 2, (v1 - v0) / 2,
          Math.min(prev.a[1], prev.d[1], base, P3[1]), Math.max(prev.b[1], P1[1]), 0, true)) prev = null
      }
      if (prev) {
        const q = (u: number[], v: number[], w: number[], x: number[], cu: THREE.Color, cv: THREE.Color) => {
          if (side > 0) push([u, v, w, u, w, x], [cu, cu, cv, cu, cv, cv])
          else push([v, u, x, v, x, w], [cu, cu, cv, cu, cv, cv])
        }
        // face, top, back
        q(prev.a, cur.a, cur.b, prev.b, deep, face)
        q(prev.b, cur.b, cur.c, prev.c, white, white)
        q(prev.c, cur.c, cur.d, prev.d, white, face)
        metres += STEP
      }
      prev = cur
    }
  }
  if (!P.length) return { geometry: null, metres: 0 }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3))
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return { geometry: g, metres }
}

/** Edge posts by country (roadmap #2): delineators on open roads, snow poles on high mountain roads */
export type PostKit = 'delineator-fr' | 'delineator-it' | 'delineator-es' | 'post-gb' | 'post-plain' | 'snowpole-fr' | 'snowpole-ch' | 'snowpole-at'

export function postKit(country: string | null, altM: number): { edge: PostKit; snow: PostKit | null } {
  const snow = altM < 1500 ? null : country === 'FR' || country === 'IT' || country === 'ES' || country === 'AD' ? 'snowpole-fr' : country === 'CH' || country === 'LI' ? 'snowpole-ch' : country === 'AT' || country === 'DE' ? 'snowpole-at' : 'snowpole-fr'
  const edge: PostKit = country === 'FR' || country === 'BE' || country === 'LU' ? 'delineator-fr' : country === 'IT' ? 'delineator-it' : country === 'ES' || country === 'PT' ? 'delineator-es' : country === 'GB' || country === 'IE' ? 'post-gb' : 'post-plain'
  return { edge, snow }
}

/** One post kit's geometry (vertex colours): a slim white post with its bands, or a banded snow pole */
export function postGeometry(kit: PostKit): THREE.BufferGeometry {
  const P: number[] = []
  const C: number[] = []
  const col = new THREE.Color()
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: string) => {
    col.set(hex)
    const v = (x: number, y: number, z: number) => [x, y, z]
    const f = [
      [v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1)],
      [v(x1, y0, z0), v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0)],
      [v(x1, y0, z1), v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1)],
      [v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0)],
      [v(x0, y1, z1), v(x1, y1, z1), v(x1, y1, z0), v(x0, y1, z0)],
    ]
    for (const [a, b, c, d] of f) {
      P.push(...a, ...b, ...c, ...a, ...c, ...d)
      for (let k = 0; k < 6; k++) C.push(col.r, col.g, col.b)
    }
  }
  if (kit.startsWith('snowpole')) {
    const [a, b] = kit === 'snowpole-ch' ? ['#f08a1c', '#1d1d1b'] : kit === 'snowpole-at' ? ['#f2c230', '#1d1d1b'] : ['#d23a2e', '#f4f2ec']
    const H = 2.6
    const n = 6
    for (let k = 0; k < n; k++) box(-0.03, 0.03, (H * k) / n, (H * (k + 1)) / n, -0.03, 0.03, k % 2 ? b : a)
  } else {
    const H = 1.0
    box(-0.05, 0.05, 0, H, -0.06, 0.06, '#f4f2ec')
    if (kit === 'delineator-fr' || kit === 'delineator-it') box(-0.052, 0.052, H - 0.3, H - 0.18, -0.062, 0.062, '#1d1d1b')
    if (kit === 'delineator-it') {
      box(-.032, .032, H - .27, H - .20, -.066, -.063, '#df573d')
      box(-.032, .032, H - .27, H - .20, .063, .066, '#f1ede2')
    }
    if (kit === 'delineator-es') {
      box(-.052, .052, H - .31, H - .045, -.062, .062, '#343636')
      box(-.03, .03, H - .24, H - .105, -.066, -.063, '#eab758')
      box(-.03, .03, H - .24, H - .105, .063, .066, '#eee9d9')
    }
    if (kit === 'post-gb') box(-0.052, 0.052, H - 0.25, H, -0.062, 0.062, '#1d1d1b')
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3))
  g.computeVertexNormals()
  return g
}

export interface EdgePostsInput {
  track: Track
  s0: number
  s1: number
  skip: (s: number) => boolean
  kitAt: (s: number) => { edge: PostKit; snow: PostKit | null }
  clearance?: RoadClearance
  /** The strip's half width (default 3): the posts move out by the difference */
  half?: number
}

/** Where the posts stand: delineators every 50 m both sides (staggered), snow poles every 25 m on the drop side and the other alternately */
export function edgePostPlan(input: EdgePostsInput): Map<PostKit, THREE.Matrix4[]> {
  const half = input.half ?? 3
  const D = half - 3
  const out = new Map<PostKit, THREE.Matrix4[]>()
  const add = (kit: PostKit, s: number, side: 1 | -1, off: number) => {
    const c = trackAt(input.track, s)
    const [tx, tz] = tangentAt(input.track, s)
    const x = c.x - tz * side * (off + D)
    const z = c.z + tx * side * (off + D)
    const y = c.y + roadProfileY(off + D, half) - 0.05
    // The top bands of a snow pole can reach an upper hairpin a short
    // delineator clears. Test its full height before creating an instance.
    const height = kit.startsWith('snowpole') ? 2.6 : 1.2
    if (input.clearance?.hitR(x, y - 0.6, y + height, z, 0.15, true)) return
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(tz, tx)), new THREE.Vector3(1, 1, 1))
    let l = out.get(kit)
    if (!l) out.set(kit, (l = []))
    l.push(m)
  }
  for (let s = Math.ceil(input.s0 / 25) * 25; s < input.s1; s += 25) {
    if (input.skip(s)) continue
    const kit = input.kitAt(s)
    const k = Math.round(s / 25)
    if (kit.snow) add(kit.snow, s, k % 2 ? 1 : -1, 4.15)
    else if (k % 2 === 0) add(kit.edge, s, (k / 2) % 2 ? 1 : -1, 4.1)
  }
  return out
}

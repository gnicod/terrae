// Bridges and tunnels in the scene: a deck slab under the road surface, parapets (stone in
// the Alps and the south, metal on bigger roads), supports by span and height (stone arches
// or pillars), tunnel tubes with lamps and a portal at each end. The road surface itself is
// the shared road builder's; this draws what holds it up or around it.

import * as THREE from 'three'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import { supportPlan, type Stretch } from '../shared/structures'
import { GROUND_CODE } from '../shared/mvt-classes'
import type { HouseZone } from '../shared/zones'
import type { SideRoad } from '../shared/side-roads'
import type { BuildCtx } from './scene-extras'

type V = [number, number, number]

/** Triangles with colours, faced either way (drawn double-sided) */
export class Tris {
  p: number[] = []
  c: number[] = []
  quad(a: V, b: V, c: V, d: V, col: THREE.Color) {
    for (const v of [a, b, c, a, c, d]) {
      this.p.push(v[0], v[1], v[2])
      this.c.push(col.r, col.g, col.b)
    }
  }
  tri(a: V, b: V, c: V, col: THREE.Color) {
    for (const v of [a, b, c]) {
      this.p.push(v[0], v[1], v[2])
      this.c.push(col.r, col.g, col.b)
    }
  }
}

export const STONE_ZONES = new Set<HouseZone>(['alpine-chalet', 'alpine-valley', 'provence', 'pyrenees', 'basque', 'spain-med', 'castile', 'lombardy'])
const STONE = new THREE.Color('#b8ad99')
const STONE_DARK = new THREE.Color('#9d927f')
const COPING = ['#d3c7ac', '#c4b8a1', '#cbbda3'].map(hex => new THREE.Color(hex))
const ARCH_STONE = ['#958878', '#a39986', '#b0a38e'].map(hex => new THREE.Color(hex))
const CONCRETE = new THREE.Color('#aaa9a3')
const METAL = new THREE.Color('#9aa1aa')
const TUBE = new THREE.Color('#5a5c62')
const LAMP = new THREE.Color('#ffe7a3')
/** A gallery roof's underside: lit only from below (the ground's green bounce), so a light stone */
const SOFFIT = new THREE.Color('#f2eee6')

export interface Deck {
  track: Track
  s0: number
  s1: number
  half: number
  /** Stone parapet and stone supports (old bridges in stone country), else metal and concrete */
  stone: boolean
  metal: boolean
}

/** A point at distance s, `o` metres right of the centre line, `dy` over the road surface */
function at(t: Track, s: number, o: number, dy: number): V {
  const p = trackAt(t, s)
  const [tx, tz] = tangentAt(t, s)
  return [p.x - tz * o, p.y + dy, p.z + tx * o]
}

export function addDeck(T: Tris, d: Deck, groundY: (x: number, z: number) => number, overWater: (x: number, z: number) => boolean, pierBlocked?: (x: number, yLow: number, yHigh: number, z: number, r: number) => boolean) {
  const { track: t, s0, s1, half } = d
  const w = half + 0.9
  const side = d.stone ? STONE : CONCRETE
  const step = 4
  const ss: number[] = []
  for (let s = s0; s < s1; s += step) ss.push(s)
  ss.push(s1)
  // Slab: both faces and the underside, 1.2 m deep
  for (let k = 1; k < ss.length; k++) {
    const a = ss[k - 1]
    const b = ss[k]
    for (const sg of [-1, 1]) T.quad(at(t, a, sg * w, -0.02), at(t, b, sg * w, -0.02), at(t, b, sg * w, -1.2), at(t, a, sg * w, -1.2), side)
    T.quad(at(t, a, -w, -1.2), at(t, b, -w, -1.2), at(t, b, w, -1.2), at(t, a, w, -1.2), side)
  }
  // Parapets
  for (const sg of [-1, 1]) {
    if (d.stone && !d.metal) {
      for (let k = 1; k < ss.length; k++) {
        const a = ss[k - 1]
        const b = ss[k]
        T.quad(at(t, a, sg * (w - 0.45), 0.05), at(t, b, sg * (w - 0.45), 0.05), at(t, b, sg * (w - 0.45), 0.8), at(t, a, sg * (w - 0.45), 0.8), STONE_DARK)
        T.quad(at(t, a, sg * w, -0.02), at(t, b, sg * w, -0.02), at(t, b, sg * w, 0.8), at(t, a, sg * w, 0.8), STONE_DARK)
        T.quad(at(t, a, sg * (w - 0.45), 0.8), at(t, b, sg * (w - 0.45), 0.8), at(t, b, sg * w, 0.8), at(t, a, sg * w, 0.8), COPING[k % COPING.length])
      }
    } else {
      const o = sg * (w - 0.2)
      for (let s = s0; s <= s1; s += 2.5) {
        const p0 = at(t, s, o - 0.04, 0.05)
        const p1 = at(t, s, o + 0.04, 0.05)
        T.quad(p0, p1, [p1[0], p1[1] + 1.0, p1[2]], [p0[0], p0[1] + 1.0, p0[2]], METAL)
      }
      for (const hgt of [0.6, 1.0]) {
        for (let k = 1; k < ss.length; k++) T.quad(at(t, ss[k - 1], o, hgt - 0.07), at(t, ss[k], o, hgt - 0.07), at(t, ss[k], o, hgt + 0.07), at(t, ss[k - 1], o, hgt + 0.07), METAL)
      }
    }
  }
  // Supports
  const length = s1 - s0
  let height = 0
  let water = false
  for (const s of ss) {
    const p = trackAt(t, s)
    height = Math.max(height, p.y - groundY(p.x, p.z))
    if (overWater(p.x, p.z)) water = true
  }
  const plan = supportPlan(length, height, water)
  const pier = (sc: number, top: number, alongHalf: number, col: THREE.Color) => {
    for (const sg of [-1, 1]) {
      const a = at(t, sc - alongHalf, sg * (w - 0.3), 0)
      const b = at(t, sc + alongHalf, sg * (w - 0.3), 0)
      const g0 = Math.min(groundY(a[0], a[2]), groundY(b[0], b[2])) - 1
      T.quad([a[0], g0, a[2]], [b[0], g0, b[2]], [b[0], top, b[2]], [a[0], top, a[2]], col)
    }
    for (const e of [-1, 1]) {
      const a = at(t, sc + e * alongHalf, -(w - 0.3), 0)
      const b = at(t, sc + e * alongHalf, w - 0.3, 0)
      const g0 = Math.min(groundY(a[0], a[2]), groundY(b[0], b[2])) - 1
      T.quad([a[0], g0, a[2]], [b[0], g0, b[2]], [b[0], top, b[2]], [a[0], top, a[2]], col)
    }
  }
  const pierClear = (sc: number, top: number, alongHalf: number): boolean => {
    if (!pierBlocked) return true
    for (const sg of [-1, 0, 1]) {
      const q = at(t, sc, sg * (w - 0.3), 0)
      const g = groundY(q[0], q[2])
      if (pierBlocked(q[0], g, Math.max(g + 1.5, top - 0.4), q[2], alongHalf + 0.35)) return false
    }
    return true
  }
  if (plan.kind === 'pillars') {
    for (const ps of plan.pillars) {
      let sc = s0 + ps
      if (!pierClear(sc, trackAt(t, sc).y - 1.2, 0.9)) {
        let moved: number | null = null
        for (const off of [-3.5, 3.5, -6.5, 6.5]) {
          const cand = sc + off
          if (cand < s0 + 2.5 || cand > s1 - 2.5) continue
          if (pierClear(cand, trackAt(t, cand).y - 1.2, 0.9)) {
            moved = cand
            break
          }
        }
        if (moved === null) continue
        sc = moved
      }
      const top = trackAt(t, sc).y - 1.2
      pier(sc, top, 0.9, CONCRETE)
    }
  } else if (plan.kind === 'arches') {
    const col = STONE
    for (const [a, b] of plan.spans) {
      const sa = s0 + a
      const sb = s0 + b
      const r = (sb - sa) / 2
      const sm = (sa + sb) / 2
      const deckMid = trackAt(t, sm).y - 1.2
      const pa = trackAt(t, sa)
      const pb = trackAt(t, sb)
      const gLow = Math.min(groundY(pa.x, pa.z), groundY(pb.x, pb.z), groundY(trackAt(t, sm).x, trackAt(t, sm).z))
      const rise = Math.max(0.8, Math.min(r, deckMid - gLow - 0.3))
      const ys = deckMid - rise - 0.2
      const K = 10
      const arch: Array<[number, number]> = []
      for (let k = 0; k <= K; k++) {
        const th = Math.PI - (k / K) * Math.PI
        arch.push([sm + r * Math.cos(th), ys + rise * Math.sin(th)])
      }
      for (let k = 1; k <= K; k++) {
        const [s0k, y0k] = arch[k - 1]
        const [s1k, y1k] = arch[k]
        const roadY0 = trackAt(t, s0k).y
        const roadY1 = trackAt(t, s1k).y
        // Spandrel walls each side, from the arch up to the slab
        for (const sg of [-1, 1]) {
          const q0 = at(t, s0k, sg * w, 0)
          const q1 = at(t, s1k, sg * w, 0)
          T.quad([q0[0], y0k, q0[2]], [q1[0], y1k, q1[2]], [q1[0], roadY1 - 1.2, q1[2]], [q0[0], roadY0 - 1.2, q0[2]], d.stone ? ARCH_STONE[k % ARCH_STONE.length] : col)
        }
        // The vault's underside
        const l0 = at(t, s0k, -w, 0)
        const r0 = at(t, s0k, w, 0)
        const l1 = at(t, s1k, -w, 0)
        const r1 = at(t, s1k, w, 0)
        T.quad([l0[0], y0k, l0[2]], [l1[0], y1k, l1[2]], [r1[0], y1k, r1[2]], [r0[0], y0k, r0[2]], STONE_DARK)
      }
      // Piers at both springings (skipped if an underlying road runs through the springing)
      if (pierClear(sa, ys + 0.01, 1.0)) pier(sa, ys + 0.01, 1.0, col)
      if (pierClear(sb, ys + 0.01, 1.0)) pier(sb, ys + 0.01, 1.0, col)
    }
  }
}

/** A tunnel tube along our route with lamps, and its two portals */
function addTunnel(T: Tris, L: Tris, t: Track, s0: number, s1: number, half: number, wingBlocked?: (x: number, y: number, z: number) => boolean) {
  const w = half + 1.4
  const prof: Array<[number, number]> = [[-w, 0], [-w, 4.2], [-w * 0.75, 5.4], [-w * 0.35, 6.0], [w * 0.35, 6.0], [w * 0.75, 5.4], [w, 4.2], [w, 0]]
  const ss: number[] = []
  for (let s = s0; s < s1; s += 4) ss.push(s)
  ss.push(s1)
  for (let k = 1; k < ss.length; k++) {
    for (let j = 1; j < prof.length; j++) {
      T.quad(at(t, ss[k - 1], prof[j - 1][0], prof[j - 1][1]), at(t, ss[k], prof[j - 1][0], prof[j - 1][1]), at(t, ss[k], prof[j][0], prof[j][1]), at(t, ss[k - 1], prof[j][0], prof[j][1]), TUBE)
    }
  }
  // A floor under the road from wall to wall: nothing shows through beside the asphalt
  for (let k = 1; k < ss.length; k++) T.quad(at(t, ss[k - 1], w, -0.06), at(t, ss[k], w, -0.06), at(t, ss[k], -w, -0.06), at(t, ss[k - 1], -w, -0.06), TUBE)
  for (let s = s0 + 10; s < s1 - 5; s += 22) L.quad(at(t, s, -0.4, 5.95), at(t, s + 3, -0.4, 5.95), at(t, s + 3, 0.4, 5.95), at(t, s, 0.4, 5.95), LAMP)
  for (const [s, out] of [[s0, -1], [s1, 1]] as const) addPortal(T, t, s, out, w, 6.0, wingBlocked)
}

/** A stone portal face around an opening `w` half wide and `h` high, at distance s */
export function addPortal(T: Tris, t: Track, s: number, out: -1 | 1, w: number, h: number, wingBlocked?: (x: number, y: number, z: number) => boolean) {
  const W = w + 3.5
  const H = h + 2.5
  const sFace = s + out * 0.2
  const wing = (side: -1 | 1): number => {
    if (!wingBlocked) return W
    for (const o of [w + 2.0, W]) {
      const q = at(t, sFace, side * o, 1.5)
      if (wingBlocked(q[0], q[1], q[2])) return w + 0.75
    }
    return W
  }
  const Wneg = wing(-1)
  const Wpos = wing(1)
  const K = 8
  const open: Array<[number, number]> = [[-w, 0], [-w, h * 0.7]]
  for (let k = 1; k < K; k++) {
    const th = Math.PI - (k / K) * Math.PI
    open.push([w * Math.cos(th), h * 0.7 + h * 0.3 * Math.sin(th)])
  }
  open.push([w, h * 0.7], [w, 0])
  // Fan from the face's outer rim to the opening's outline
  const rim: Array<[number, number]> = open.map(([o, y]) => [o === 0 ? 0 : o < 0 ? -Wneg : Wpos, y <= 0 ? -1 : Math.max(y, H)])
  for (let k = 1; k < open.length; k++) {
    T.quad(at(t, sFace, open[k - 1][0], open[k - 1][1]), at(t, sFace, open[k][0], open[k][1]), at(t, sFace, rim[k][0], rim[k][1]), at(t, sFace, rim[k - 1][0], rim[k - 1][1]), STONE)
  }
  T.quad(at(t, sFace, -Wneg, H), at(t, sFace, Wpos, H), at(t, sFace, Wpos, H + 0.6), at(t, sFace, -Wneg, H + 0.6), STONE_DARK)
  // The cap: the coping runs back over the mouth into the hill (the ground leaves the mouth open)
  const sBack = s - out * 4.2
  // (just under the hill's level there, so the ground covers it wherever it is not left open)
  const capY = H + 0.45
  T.quad(at(t, sFace, -Wneg, capY), at(t, sFace, Wpos, capY), at(t, sBack, Wpos, capY), at(t, sBack, -Wneg, capY), STONE_DARK)
  // ...and its sides down to the ground behind the face
  T.quad(at(t, sFace, -Wneg, -1), at(t, sBack, -Wneg, -1), at(t, sBack, -Wneg, capY), at(t, sFace, -Wneg, capY), STONE_DARK)
  T.quad(at(t, sFace, Wpos, -1), at(t, sBack, Wpos, -1), at(t, sBack, Wpos, capY), at(t, sFace, Wpos, capY), STONE_DARK)
}

/**
 * An avalanche gallery over our road (OSM tunnel=avalanche_protector): a solid concrete wall on
 * the uphill side, the roof slab sloping a little to the valley, and on the valley side pillars
 * every 4 m over a low wall, open to the daylight (no lamps). The valley side: the lower ground
 * beside the stretch's middle
 */
function addGallery(T: Tris, t: Track, s0: number, s1: number, half: number, groundY: (x: number, z: number) => number) {
  const w = half + 1.4
  const mid = (s0 + s1) / 2
  const right = at(t, mid, w + 8, 0)
  const left = at(t, mid, -(w + 8), 0)
  // The valley's side: +1 right of travel, -1 left
  const v = groundY(right[0], right[2]) < groundY(left[0], left[2]) ? 1 : -1
  const up = -v
  const ss: number[] = []
  for (let s = s0; s < s1; s += 4) ss.push(s)
  ss.push(s1)
  const roofUp = 5.0
  const roofDown = 4.7
  for (let k = 1; k < ss.length; k++) {
    const a = ss[k - 1]
    const b = ss[k]
    // The uphill wall, a little thick, down below the road
    T.quad(at(t, a, up * w, -0.5), at(t, b, up * w, -0.5), at(t, b, up * w, roofUp), at(t, a, up * w, roofUp), CONCRETE)
    // The roof: underside, top, and its valley edge
    T.quad(at(t, a, up * (w + 0.4), roofUp), at(t, b, up * (w + 0.4), roofUp), at(t, b, v * (w + 0.6), roofDown), at(t, a, v * (w + 0.6), roofDown), SOFFIT)
    T.quad(at(t, a, up * (w + 0.4), roofUp + 0.6), at(t, b, up * (w + 0.4), roofUp + 0.6), at(t, b, v * (w + 0.6), roofDown + 0.6), at(t, a, v * (w + 0.6), roofDown + 0.6), STONE_DARK)
    T.quad(at(t, a, v * (w + 0.6), roofDown), at(t, b, v * (w + 0.6), roofDown), at(t, b, v * (w + 0.6), roofDown + 0.6), at(t, a, v * (w + 0.6), roofDown + 0.6), CONCRETE)
    // The valley side's low wall
    T.quad(at(t, a, v * w, -0.5), at(t, b, v * w, -0.5), at(t, b, v * w, 0.9), at(t, a, v * w, 0.9), CONCRETE)
    T.quad(at(t, a, v * (w + 0.3), 0.9), at(t, b, v * (w + 0.3), 0.9), at(t, b, v * w, 0.9), at(t, a, v * w, 0.9), CONCRETE)
    // The floor under the road from wall to wall
    T.quad(at(t, a, w, -0.06), at(t, b, w, -0.06), at(t, b, -w, -0.06), at(t, a, -w, -0.06), TUBE)
  }
  // Pillars on the valley side, every 4 m (a 0.5 m square, up to the roof)
  for (const s of ss) {
    const o0 = v * w
    const o1 = v * (w + 0.5)
    const top = roofDown + 0.02
    const a = s - 0.25
    const b = s + 0.25
    T.quad(at(t, a, o0, 0), at(t, b, o0, 0), at(t, b, o0, top), at(t, a, o0, top), CONCRETE)
    T.quad(at(t, a, o1, 0), at(t, b, o1, 0), at(t, b, o1, top), at(t, a, o1, top), CONCRETE)
    T.quad(at(t, a, o0, 0), at(t, a, o1, 0), at(t, a, o1, top), at(t, a, o0, top), CONCRETE)
    T.quad(at(t, b, o0, 0), at(t, b, o1, 0), at(t, b, o1, top), at(t, b, o0, top), CONCRETE)
  }
  // The two ends: the roof's fascia across the opening
  for (const s of [s0, s1]) T.quad(at(t, s, up * (w + 0.4), roofUp - 0.5), at(t, s, v * (w + 0.6), roofDown - 0.5), at(t, s, v * (w + 0.6), roofDown + 0.6), at(t, s, up * (w + 0.4), roofUp + 0.6), STONE_DARK)
}

/**
 * The parts of a tunnel stretch [s0, s1] under a gallery line (its points within 8 m of our
 * road), merged, at least 15 m long, snapped to the stretch's ends when within 10 m of them (OSM
 * often maps a tunnel and the gallery after it as one stretch for us)
 */
export function galleryIntervals(s0: number, s1: number, lines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, near: (x: number, z: number) => { s: number; d: number } | null): Array<[number, number]> {
  const raw: Array<[number, number]> = []
  for (const L of lines) {
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i + 1 < L.length; i++) {
      const n = Math.max(1, Math.ceil(Math.hypot(L[i + 1][0] - L[i][0], L[i + 1][1] - L[i][1]) / 4))
      for (let k = 0; k <= n; k++) {
        const x = L[i][0] + ((L[i + 1][0] - L[i][0]) * k) / n
        const z = L[i][1] + ((L[i + 1][1] - L[i][1]) * k) / n
        const q = near(x, z)
        if (!q || q.d > 8 || q.s < s0 - 10 || q.s > s1 + 10) continue
        lo = Math.min(lo, q.s)
        hi = Math.max(hi, q.s)
      }
    }
    if (hi > lo) raw.push([Math.max(s0, lo), Math.min(s1, hi)])
  }
  raw.sort((a, b) => a[0] - b[0])
  const out: Array<[number, number]> = []
  for (const r of raw) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + 5) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  for (const r of out) {
    if (r[0] - s0 < 10) r[0] = s0
    if (s1 - r[1] < 10) r[1] = s1
  }
  return out.filter((r) => r[1] - r[0] >= 15)
}

/** A gallery line runs along most of a tunnel stretch */
export function galleryCovers(s0: number, s1: number, lines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, near: (x: number, z: number) => { s: number; d: number } | null): boolean {
  return galleryIntervals(s0, s1, lines, near).reduce((a, r) => a + r[1] - r[0], 0) >= (s1 - s0) * 0.5
}

/** A tunnel stretch split into its tunnel pieces and its gallery pieces */
function tunnelPieces(s0: number, s1: number, gal: Array<[number, number]>): Array<{ a: number; b: number; gallery: boolean }> {
  const out: Array<{ a: number; b: number; gallery: boolean }> = []
  let at = s0
  for (const [a, b] of gal) {
    if (a - at >= 1) out.push({ a: at, b: a, gallery: false })
    out.push({ a, b, gallery: true })
    at = b
  }
  if (s1 - at >= 1) out.push({ a: at, b: s1, gallery: false })
  return out
}

export interface StructureStats {
  bridges: number
  tunnels: number
  portals: number
  galleries?: number
  /** Each tunnel tube's own meshes (tube and lamps), so a gallery known later can take its place */
  tunnelMeshes?: Array<{ s0: number; s1: number; meshes: THREE.Mesh[] }>
}

/**
 * The OSM extras came after the chunk was built: the tunnel stretches a gallery line covers lose
 * their tube and get the gallery instead. Returns how many were turned
 */
export function upgradeGalleries(ctx: BuildCtx, st: StructureStats, galleryLines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, ourHalf = 3.0): number {
  if (!galleryLines.length || !st.tunnelMeshes?.length) return 0
  const { track, groundY } = ctx
  const nearRoute = (x: number, z: number) => {
    const n = ctx.index.distanceToLine(x, z, 12)
    return n.i < 0 ? null : { s: track.s[n.i], d: n.d }
  }
  const T = new Tris()
  const Tt = new Tris()
  const Lt = new Tris()
  let n = 0
  const wingBlocked = ctx.pierBlocked
    ? (x: number, y: number, z: number) => ctx.pierBlocked!(x, y - 0.5, y + 1.5, z, 0.3)
    : ctx.blocked
      ? (x: number, y: number, z: number) => ctx.blocked!(x, z, 0.3, Math.max(2, y - groundY(x, z) + 1.5))
      : undefined
  st.tunnelMeshes = st.tunnelMeshes.filter((tm) => {
    const gal = galleryIntervals(tm.s0, tm.s1, galleryLines, nearRoute)
    if (!gal.length) return true
    for (const m of tm.meshes) m.removeFromParent()
    for (const pc of tunnelPieces(tm.s0, tm.s1, gal)) {
      if (pc.gallery) {
        addGallery(T, track, pc.a, pc.b, ourHalf, groundY)
        addSlabOccluders(ctx, track, pc.a, pc.b, (ourHalf + 2.0) * 2, 4.4, 5.7)
        n++
      } else addTunnel(Tt, Lt, track, pc.a, pc.b, ourHalf, wingBlocked)
    }
    return false
  })
  const mk = (tris: Tris, mat: THREE.Material) => {
    if (!tris.p.length) return
    const g = ctx.own(new THREE.BufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(tris.p, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(tris.c, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, mat)
    mesh.userData.roadOk = true
    ctx.scene.add(mesh)
  }
  const solid = ctx.own(ctx.toon({ vertexColors: true, side: THREE.DoubleSide }))
  mk(T, solid)
  mk(Tt, solid)
  mk(Lt, ctx.own(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })))
  st.galleries = (st.galleries ?? 0) + n
  return n
}

/**
 * Our route's bridge and tunnel stretches, the side roads' bridges, and portals where side
 * roads go into tunnels
 */
export function buildStructures(ctx: BuildCtx, stretches: Stretch[], sideRoads: SideRoad[], ourHalf = 3.0, galleryLines: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = []): StructureStats {
  const { track, groundY, data, field } = ctx
  const T = new Tris()
  const L = new Tris()
  const overWater = (x: number, z: number) => data.groundAt(x, z) === GROUND_CODE.water || data.waterways.some((ww) => ww.points.some(([wx, wz]) => Math.abs(wx - x) < 25 && Math.abs(wz - z) < 25))
  let bridges = 0
  let tunnels = 0
  let portals = 0
  let galleries = 0
  const solidMat = ctx.own(ctx.toon({ vertexColors: true, side: THREE.DoubleSide }))
  const lampMat = ctx.own(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
  const tunnelMeshes: NonNullable<StructureStats['tunnelMeshes']> = []
  const mk = (tris: Tris, mat: THREE.Material): THREE.Mesh | null => {
    if (!tris.p.length) return null
    const g = ctx.own(new THREE.BufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(tris.p, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(tris.c, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, mat)
    // Bridges, tunnels and galleries hold the road up or around it: by design
    mesh.userData.roadOk = true
    ctx.scene.add(mesh)
    return mesh
  }
  const nearRoute = (x: number, z: number) => {
    const n = ctx.index.distanceToLine(x, z, 12)
    return n.i < 0 ? null : { s: track.s[n.i], d: n.d }
  }
  const wingBlocked = ctx.pierBlocked
    ? (x: number, y: number, z: number) => ctx.pierBlocked!(x, y - 0.5, y + 1.5, z, 0.3)
    : ctx.blocked
      ? (x: number, y: number, z: number) => ctx.blocked!(x, z, 0.3, Math.max(2, y - groundY(x, z) + 1.5))
      : undefined
  for (const st of stretches) {
    const mid = trackAt(track, (st.s0 + st.s1) / 2)
    if (st.kind === 'bridge') {
      const zone = ctx.zoneAt(mid.x, mid.z, mid.y)
      addDeck(T, { track, s0: st.s0, s1: st.s1, half: ourHalf, stone: STONE_ZONES.has(zone) && st.s1 - st.s0 < 120, metal: !STONE_ZONES.has(zone) || st.s1 - st.s0 >= 120 }, groundY, overWater, ctx.pierBlocked)
      bridges++
    } else if (galleryLines.length && galleryIntervals(st.s0, st.s1, galleryLines, nearRoute).length) {
      // A tunnel and its gallery (or a gallery alone): each piece as what it is
      for (const pc of tunnelPieces(st.s0, st.s1, galleryIntervals(st.s0, st.s1, galleryLines, nearRoute))) {
        if (pc.gallery) {
          addGallery(T, track, pc.a, pc.b, ourHalf, groundY)
          addSlabOccluders(ctx, track, pc.a, pc.b, (ourHalf + 2.0) * 2, 4.4, 5.7)
          galleries++
        } else {
          addTunnel(T, L, track, pc.a, pc.b, ourHalf, wingBlocked)
          tunnels++
          portals += 2
        }
      }
    } else {
      // Its own meshes: a gallery known later (the extras come after the build) can replace it
      const Tt = new Tris()
      const Lt = new Tris()
      addTunnel(Tt, Lt, track, st.s0, st.s1, ourHalf, wingBlocked)
      tunnelMeshes.push({ s0: st.s0, s1: st.s1, meshes: [mk(Tt, solidMat), mk(Lt, lampMat)].filter((m): m is THREE.Mesh => m !== null) })
      tunnels++
      portals += 2
    }
  }
  for (const r of sideRoads) {
    if (!r.bridge) continue
    const t = r.track
    const mid = trackAt(t, t.total / 2)
    const zone = ctx.zoneAt(mid.x, mid.z, mid.y)
    const big = r.spec.rank >= 6
    addDeck(T, { track: t, s0: 0, s1: t.total, half: r.spec.half, stone: STONE_ZONES.has(zone) && !big && t.total < 120, metal: big || !STONE_ZONES.has(zone) || t.total >= 120 }, groundY, overWater, ctx.pierBlocked)
    addSlabOccluders(ctx, t, 0, t.total, (r.spec.half + 0.9) * 2, -1.3, 1.0, 28)
    bridges++
  }
  // Side tunnels: a portal where each tunnel way leaves the hill (within the corridor). Not our
  // own tunnels' ways (their portals are drawn at the road; one at the hill's height floated
  // over ours) nor any ending on our road
  for (const b of data.brunnels) {
    if (b.kind !== 'tunnel' || b.points.length < 2) continue
    if (b.points.some(([x, z]) => ctx.index.distanceToLine(x, z, 15).i >= 0)) continue
    // Short ones are underpasses under a street or a railway, not portals in a hillside
    let len = 0
    for (let k = 1; k < b.points.length; k++) len += Math.hypot(b.points[k][0] - b.points[k - 1][0], b.points[k][1] - b.points[k - 1][1])
    if (len < 40) continue
    for (const end of [0, b.points.length - 1]) {
      const [x, z] = b.points[end]
      if (field.at(x, z) > 500 || !ctx.owns(x, z)) continue
      const [qx, qz] = b.points[end === 0 ? 1 : b.points.length - 2]
      // A two-point track pointing out of the tunnel, for the portal frame
      const dx = x - qx
      const dz = z - qz
      const len = Math.hypot(dx, dz) || 1
      const y = groundY(x, z)
      const tt: Track = { n: 2, s: Float64Array.from([0, 1]), x: Float64Array.from([x - dx / len, x]), z: Float64Array.from([z - dz / len, z]), y: Float64Array.from([y, y]), baseAlt: 0, total: 1, truncated: false, routeTotal: 1 }
      addPortal(T, tt, 1, 1, 4.5, 5.5, wingBlocked)
      portals++
    }
  }
  mk(T, solidMat)
  mk(L, lampMat)
  return { bridges, tunnels, portals, galleries, tunnelMeshes }
}

function addSlabOccluders(ctx: BuildCtx, t: Track, s0: number, s1: number, width: number, dyLow: number, dyHigh: number, maxRouteDist = 0) {
  if (!ctx.occluders || s1 <= s0) return
  const step = 8
  for (let s = s0; s < s1; s += step) {
    const b = Math.min(s1, s + step)
    const sm = (s + b) / 2
    const p = trackAt(t, sm)
    if (maxRouteDist > 0 && ctx.index.distanceToLine(p.x, p.z, maxRouteDist).i < 0) continue
    const [tx, tz] = tangentAt(t, sm)
    ctx.occluders.addSlab({ cx: p.x, cz: p.z, ux: tx, uz: tz, w: b - s + 0.6, d: width }, p.y + dyLow, p.y + dyHigh, 0.3)
  }
}

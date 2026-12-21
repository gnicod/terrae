// Side roads painted into the ground. Our route stays geometry (and so do bridge decks);
// every other road is a signed distance field sampled by the terrain shader, so it lies on
// the ground exactly and can never float, stack or sit over our road.
//
// The field (per texel, RGBA8):
//   R  signed distance to the asphalt edge (negative on the road), ±EDGE_RANGE_M
//   G  signed lateral offset from the owning road's centre line (the dashes), ±LAT_RANGE_M
//   B  signed distance along the road to the nearest dash (negative inside one), ±ALONG_RANGE_M
//   A  surface: < 0.5 unpaved (0 gravel .. 0.5 dirt), ≥ 0.5 paved with a shoulder of (A - 0.5) * 2.4 m
// A distance field stays crisp under bilinear filtering far below the texel size that a
// coverage mask would need (straight edges are exact, corners round off at a texel).
//
// Junction mouths: where a side road joins ours, the field is the smooth union of the side
// road and our asphalt (corner fillets), and the terrain there is lifted level with our road
// edge (mouthLift). Our shoulder opens exactly where the painted asphalt reaches our edge
// (shoulderPlan).
//
// The texture is virtual: an indirection grid of 32 m pages, each pointing at a page in one
// atlas, at 0.25 m per texel near the route, 0.5 m in sight of it and 1 m beyond. Pure (no three.js).

import { pause, runSync, type Steps } from './steps'
import type { DistanceField, RouteIndex } from './route-index'
import { tangentAt, trackAt, type Track } from './route-track'
import type { Junction, SideRoad } from './side-roads'
import { ASPHALT, DIRT } from './roads'
import { canonicalS, type LegMerge } from './route-legs'

/** Our asphalt half-width and shoulder (road-mesh.ts draws them) */
export const OUR_HALF_M = 3.0
export const OUR_SHOULDER_M = 0.9
/** Smooth-union radius of the corner fillets where a side road meets ours */
export const MOUTH_FILLET_M = 6
/** Smooth-union radius where two side roads meet */
export const SIDE_FILLET_M = 1
/** World size of one page of the virtual texture */
export const PAGE_M = 32
/** Texels of the smallest page (one atlas slot); pages are 1, 2, 4 or 8 slots wide (2.3, 1.07, 0.52, 0.25 m a texel) */
export const SLOT_TX = 16
export const EDGE_RANGE_M = 4
export const LAT_RANGE_M = 2
export const ALONG_RANGE_M = 2
/** Centre dashes: 4 m on, 8 m off (as on our road), 0.12 m wide */
export const DASH_M = 4
export const DASH_PERIOD_M = 12
export const DASH_HALF_W_M = 0.06
/** Dashes stop this far from our centre line (they end cleanly before our edge) */
export const DASH_CLEAR_M = 11
/** The terrain under a mouth sits this far above our road's centre-line height: 2 mm under our edge (+0.05) and our level shoulder */
export const MOUTH_LIFT_Y = 0.048
/** Kerb width painted along each carriageway of a median (instead of the shoulder) */
export const MEDIAN_KERB_M = 0.22
/** A median is at most this far from either carriageway's asphalt (wider ones are just two roads) */
const MEDIAN_MAX_M = 7
/** A median narrower than this is a solid kerb strip (no grass) */
const MEDIAN_SOLID_M = 1.6
/** Largest atlas side, texels (safe on every WebGL2 phone) */
export const MAX_ATLAS_TX = 4096

/** One evaluated texel of the field */
export interface PaintSample {
  /** Signed distance to the painted asphalt edge, metres (negative on the road; +Infinity off every road) */
  edge: number
  /** Signed offset from the owning road's centre line */
  lat: number
  /** Signed distance along the owning road to its nearest dash (negative inside a dash) */
  along: number
  /** Surface code (see the header) */
  surf: number
  /** Index of the owning road, -1 off every road */
  road: number
}

/** Where a side road meets our road */
export interface Mouth {
  /** The point on our asphalt edge where the side road's centre line meets it */
  x: number
  z: number
  /** Metres along our route */
  s: number
  /** 1 = right of travel, -1 = left */
  side: 1 | -1
  /** Radius of the window where the fillet and the lift act */
  r: number
  /** Along-our-road half-width of the side road's asphalt at our edge */
  halfAlong: number
}

interface Seg {
  road: number
  ax: number
  az: number
  ux: number
  uz: number
  len: number
  s0: number
}

interface PaintRoad {
  half: number
  surf: number
  shoulder: number
  /** Dash start positions along the road (sorted), each DASH_M long */
  dashes: number[]
}

/** Polynomial smooth minimum (k = 0: min) */
export function smin(a: number, b: number, k: number): number {
  if (!(k > 1e-6)) return Math.min(a, b)
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k))
  return b + (a - b) * h - k * h * (1 - h)
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Painted shoulder width by class: the big roads as wide as ours, lanes narrower */
function shoulderOf(rank: number): number {
  return rank >= 4 ? 0.9 : rank >= 3 ? 0.6 : 0.45
}

/** Paint surface codes of the unpaved looks (below 0.47: unpaved; the shader keys on these bands) */
export const SURF_TRACK_GRAVEL = 0.12
export const SURF_TRACK_DIRT = 0.3
export const SURF_SINGLE = 0.21

/** Surface code of a side road (header): paved with its shoulder, or the unpaved tone */
export function surfCode(road: SideRoad): number {
  // Unpaved looks the paint shader draws apart (road-material.ts): ruts with a grass middle, singletrack
  if (road.spec.look === 'track') return road.spec.colour === DIRT ? SURF_TRACK_DIRT : SURF_TRACK_GRAVEL
  if (road.spec.look === 'single') return SURF_SINGLE
  if (road.spec.colour === DIRT) return 0.45
  if (road.spec.colour !== ASPHALT) return 0.05
  return 0.5 + shoulderOf(road.spec.rank) / 2.4
}

export interface PaintAtlas {
  /** Indirection grid: RGBA8 per 32 m cell (slot x, slot y, page size in slots, 255) */
  ind: Uint8Array
  cellsX: number
  cellsZ: number
  originX: number
  originZ: number
  /** The atlas, RGBA8 */
  atlas: Uint8Array
  atlasW: number
  atlasH: number
  pages: { near: number; mid: number; far: number }
  /** GPU bytes of both textures */
  bytes: number
}

export interface BakeOptions {
  /** Pages (their near side, roughly) within this of our road get 0.52 m texels */
  nearM: number
  /** ... within this 1.07 m texels; 2.3 m beyond */
  midM: number
  field: DistanceField
  /** Largest atlas side the GPU takes (MAX_ATLAS_TX at most) */
  maxTx?: number
  /** A chunk's build: only the pages this says (its own ground, chunk-plan.ts) */
  keepPage?: (cx: number, cz: number) => boolean
}

/**
 * The painted side roads: the field, the junction mouths, the terrain lift at the mouths,
 * our shoulder's openings, and the baked virtual texture
 */
export class RoadPaint {
  readonly mouths: Mouth[] = []
  private readonly roads: PaintRoad[] = []
  private readonly segs: Seg[] = []
  private readonly grid = new Map<number, number[]>()
  private readonly cell = 16
  private readonly reach: number
  private readonly route: Track
  private readonly index: RouteIndex
  // Per-road scratch for one sample (stamped, so nothing is cleared per sample)
  private stamp: Int32Array
  private bestEdge: Float64Array
  private bestLat: Float64Array
  private bestAlong: Float64Array
  /** The nearest point's offset (unit) and the segment's direction, per road: medians between carriageways */
  private bestDir: Float64Array
  private touched: number[] = []
  private tick = 0
  private readonly mouthGrid = new Map<number, Mouth[]>()

  private readonly legs?: LegMerge
  /** The default shoulder plan, once worked out */
  private plan: { open: Interval[]; flat: Interval[] } | null = null

  /**
   * `roads`: the painted side roads (no bridges); `junctions`: where they meet ours (side-roads.ts),
   * on the road as drawn; `legs`: passes merged onto earlier ones (route-legs.ts)
   */
  constructor(roads: readonly SideRoad[], route: Track, index: RouteIndex, junctions: readonly Junction[], legs?: LegMerge) {
    this.route = route
    this.index = index
    this.legs = legs
    let maxHalf = 0
    roads.forEach((r, ri) => {
      const t = r.track
      maxHalf = Math.max(maxHalf, r.spec.half)
      // Dashes: whole dashes only, 4 m from the ends and DASH_CLEAR_M from our centre line
      const dashes: number[] = []
      if (r.spec.dashes) {
        for (let a = 4; a + DASH_M <= t.total - 4; a += DASH_PERIOD_M) {
          const p0 = trackAt(t, a)
          const p1 = trackAt(t, a + DASH_M)
          const pm = trackAt(t, a + DASH_M / 2)
          const clear = (p: { x: number; z: number }) => index.distanceToLine(p.x, p.z, DASH_CLEAR_M + 1).d >= DASH_CLEAR_M
          if (clear(p0) && clear(p1) && clear(pm)) dashes.push(a)
        }
      }
      this.roads.push({ half: r.spec.half, surf: surfCode(r), shoulder: shoulderOf(r.spec.rank), dashes })
      for (let i = 0; i + 1 < t.n; i++) {
        const dx = t.x[i + 1] - t.x[i]
        const dz = t.z[i + 1] - t.z[i]
        const len = Math.hypot(dx, dz)
        if (len < 1e-6) continue
        const sg: Seg = { road: ri, ax: t.x[i], az: t.z[i], ux: dx / len, uz: dz / len, len, s0: t.s[i] }
        const k = this.segs.push(sg) - 1
        const pad = r.spec.half + EDGE_RANGE_M
        const x0 = Math.floor((Math.min(t.x[i], t.x[i + 1]) - pad) / this.cell)
        const x1 = Math.floor((Math.max(t.x[i], t.x[i + 1]) + pad) / this.cell)
        const z0 = Math.floor((Math.min(t.z[i], t.z[i + 1]) - pad) / this.cell)
        const z1 = Math.floor((Math.max(t.z[i], t.z[i + 1]) + pad) / this.cell)
        for (let gx = x0; gx <= x1; gx++) {
          for (let gz = z0; gz <= z1; gz++) {
            const key = this.key(gx, gz)
            let a = this.grid.get(key)
            if (!a) this.grid.set(key, (a = []))
            a.push(k)
          }
        }
      }
    })
    this.reach = maxHalf + EDGE_RANGE_M
    const n = roads.length
    this.stamp = new Int32Array(n).fill(-1)
    this.bestEdge = new Float64Array(n)
    this.bestLat = new Float64Array(n)
    this.bestAlong = new Float64Array(n)
    this.bestDir = new Float64Array(n * 4)
    for (const j of junctions) {
      const p = trackAt(route, j.s)
      const [tx, tz] = tangentAt(route, j.s)
      const x = p.x - tz * OUR_HALF_M * j.side
      const z = p.z + tx * OUR_HALF_M * j.side
      // Merge mouths of the same join (a road drawn as two pieces, both carriageways)
      const dup = this.mouths.find((m) => m.side === j.side && Math.abs(m.s - j.s) < 2)
      if (dup) {
        dup.halfAlong = Math.max(dup.halfAlong, j.halfAlong)
        dup.r = Math.max(dup.r, dup.halfAlong + MOUTH_FILLET_M + 6)
        continue
      }
      this.mouths.push({ x, z, s: j.s, side: j.side, halfAlong: j.halfAlong, r: j.halfAlong + MOUTH_FILLET_M + 6 })
    }
    for (const m of this.mouths) {
      for (let cx = Math.floor((m.x - m.r) / PAGE_M); cx <= Math.floor((m.x + m.r) / PAGE_M); cx++) {
        for (let cz = Math.floor((m.z - m.r) / PAGE_M); cz <= Math.floor((m.z + m.r) / PAGE_M); cz++) {
          const k = this.key(cx, cz)
          let a = this.mouthGrid.get(k)
          if (!a) this.mouthGrid.set(k, (a = []))
          a.push(m)
        }
      }
    }
  }

  private key(cx: number, cz: number) {
    return (cx + 32768) * 65536 + (cz + 32768)
  }

  /** Segment indices near (x, z) */
  private near(x: number, z: number): number[] | undefined {
    return this.grid.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell)))
  }

  /** Side roads only: the smooth union of their asphalt, the owner's lateral and dash fields */
  private sideField(x: number, z: number, cands: readonly number[] | undefined, out: PaintSample): number {
    out.edge = Infinity
    out.lat = LAT_RANGE_M
    out.along = ALONG_RANGE_M
    out.surf = 0.5
    out.road = -1
    if (!cands || cands.length === 0) return Infinity
    const tick = ++this.tick
    this.touched.length = 0
    for (let q = 0; q < cands.length; q++) {
      const sg = this.segs[cands[q]]
      const px = x - sg.ax
      const pz = z - sg.az
      const t = Math.max(0, Math.min(sg.len, px * sg.ux + pz * sg.uz))
      const ex = px - sg.ux * t
      const ez = pz - sg.uz * t
      const d = Math.hypot(ex, ez)
      const r = sg.road
      const edge = d - this.roads[r].half
      if (edge > this.reach) continue
      if (this.stamp[r] !== tick) {
        this.stamp[r] = tick
        this.touched.push(r)
      } else if (edge >= this.bestEdge[r]) continue
      this.bestEdge[r] = edge
      // Left of the road's direction positive
      this.bestLat[r] = sg.ux * pz - sg.uz * px
      this.bestAlong[r] = sg.s0 + t
      const di = d > 1e-6 ? 1 / d : 0
      this.bestDir[4 * r] = ex * di
      this.bestDir[4 * r + 1] = ez * di
      this.bestDir[4 * r + 2] = sg.ux
      this.bestDir[4 * r + 3] = sg.uz
    }
    if (this.touched.length === 0) return Infinity
    let union = Infinity
    let owner = -1
    let second = Infinity
    for (const r of this.touched) {
      const e = this.bestEdge[r]
      union = union === Infinity ? e : smin(union, e, SIDE_FILLET_M)
      if (owner < 0 || e < this.bestEdge[owner]) {
        if (owner >= 0) second = Math.min(second, this.bestEdge[owner])
        owner = r
      } else second = Math.min(second, e)
    }
    const pr = this.roads[owner]
    out.road = owner
    out.edge = union
    out.lat = Math.max(-LAT_RANGE_M, Math.min(LAT_RANGE_M, this.bestLat[owner]))
    out.surf = pr.surf
    if (pr.surf >= 0.5 && union > 0 && this.touched.length > 1) {
      // Between two parallel paved roads (a dual carriageway's median, a fork's gore): no wide
      // shoulders meeting in an irregular band, just a kerb along each and grass between
      const med = this.medianWeight(owner, union)
      if (med > 0) out.surf = 0.5 + (pr.shoulder + (this.medKerb - pr.shoulder) * med) / 2.4
    }
    // Along-distance to the nearest whole dash; none where another road's asphalt is near (crossings)
    let along = ALONG_RANGE_M
    if (pr.dashes.length && second > 0.8) {
      const s = this.bestAlong[owner]
      // Binary search for the last dash starting at or before s
      let lo = 0
      let hi = pr.dashes.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (pr.dashes[mid] <= s) lo = mid
        else hi = mid - 1
      }
      for (const k of [lo - 1, lo, lo + 1]) {
        if (k < 0 || k >= pr.dashes.length) continue
        const a = pr.dashes[k]
        const b = a + DASH_M
        const d = s < a ? a - s : s > b ? s - b : -Math.min(s - a, b - s)
        if (d < along) along = d
      }
    }
    out.along = Math.max(-ALONG_RANGE_M, Math.min(ALONG_RANGE_M, along))
    return union
  }

  /**
   * How much the current sample lies between the owner and another paved road running
   * alongside (0..1): their nearest points lie on opposite sides of it and the roads run parallel
   */
  private medianWeight(owner: number, union: number): number {
    const D = this.bestDir
    let w = 0
    let gap = Infinity
    for (const r of this.touched) {
      if (r === owner || this.roads[r].surf < 0.5 || this.bestEdge[r] <= 0 || this.bestEdge[r] > MEDIAN_MAX_M) continue
      const opp = -(D[4 * owner] * D[4 * r] + D[4 * owner + 1] * D[4 * r + 1])
      const par = Math.abs(D[4 * owner + 2] * D[4 * r + 2] + D[4 * owner + 3] * D[4 * r + 3])
      const wr = smoothstep(0.5, 0.8, opp) * smoothstep(0.8, 0.95, par)
      if (wr > w) {
        w = wr
        gap = this.bestEdge[owner] + this.bestEdge[r]
      }
    }
    // A narrow median (where the carriageways converge) is all kerb: a sliver of grass between
    // two kerbs breaks up at the texel size. The kerb covers the whole gap below MEDIAN_SOLID_M
    const solid = 1 - smoothstep(MEDIAN_SOLID_M, MEDIAN_SOLID_M + 0.8, gap)
    this.medKerb = MEDIAN_KERB_M + (Math.max(MEDIAN_KERB_M, union + 0.6) - MEDIAN_KERB_M) * solid
    return w
  }
  private medKerb = MEDIAN_KERB_M

  /** Our road's signed offset at (x, z): distance to its centre line, signed by side (1 = right of travel) */
  ourOffset(x: number, z: number, maxR = 40): { d: number; side: 1 | -1; s: number } {
    const n = this.index.distanceToLine(x, z, maxR)
    if (n.i < 0) return { d: Infinity, side: 1, s: 0 }
    const s = this.route.s[n.i]
    const [tx, tz] = tangentAt(this.route, s)
    const dot = (x - this.route.x[n.i]) * -tz + (z - this.route.z[n.i]) * tx
    const side: 1 | -1 = dot >= 0 ? 1 : -1
    // On a merged later pass: the side as seen from the pass that is drawn
    if (this.legs && this.legs.any) {
      const c = canonicalS(this.legs, this.route, s, side)
      return { d: n.d, side: c.side, s: c.s }
    }
    return { d: n.d, side, s }
  }

  /** The mouth window weight at (x, z) for mouths on `side` of our road: 1 well inside a window, 0 outside every one */
  mouthWeight(x: number, z: number, side: 1 | -1): number {
    let w = 0
    const list = this.mouthGrid.get(this.key(Math.floor(x / PAGE_M), Math.floor(z / PAGE_M)))
    if (!list) return 0
    for (const m of list) {
      if (m.side !== side) continue
      const dx = x - m.x
      const dz = z - m.z
      if (Math.abs(dx) > m.r || Math.abs(dz) > m.r) continue
      const d = Math.hypot(dx, dz)
      if (d < m.r) w = Math.max(w, 1 - smoothstep(m.r - 6, m.r, d))
    }
    return w
  }

  /**
   * The painted field at (x, z). Inside a mouth window (on the mouth's side of our road) our
   * asphalt joins the union with a fillet; our road itself is never painted. Anywhere else
   * the paint keeps off our road and its shoulder
   */
  sample(x: number, z: number, out: PaintSample = { edge: Infinity, lat: 0, along: 0, surf: 0.5, road: -1 }, cands?: readonly number[], routeNear = true): PaintSample {
    const side = this.sideField(x, z, cands ?? this.near(x, z), out)
    if (side === Infinity || !routeNear) return out
    const o = this.ourOffset(x, z, EDGE_RANGE_M + MOUTH_FILLET_M + OUR_HALF_M + 2)
    if (!Number.isFinite(o.d)) return out
    const b = o.d - OUR_HALF_M
    const wm = this.mouths.length ? this.mouthWeight(x, z, o.side) : 0
    if (wm <= 0) {
      // Not a mouth: nothing painted on our road or its shoulder (a joining road's end under our road stays hidden)
      const keep = OUR_SHOULDER_M + 0.3
      if (b < keep) out.edge = Math.max(out.edge, (keep - b) * 4)
      return out
    }
    // Under our road at a mouth: the side road's own end, tucked under our edge
    if (b < -0.5) return out
    const k = MOUTH_FILLET_M * wm
    const f = smin(side, b, k)
    // Away from the side road the union would paint our own road's outline: fall back to the side road alone
    const away = smoothstep(k, k + 2 * wm + 1e-3, side - b)
    out.edge = f + (side - f) * away
    if (out.surf >= 0.5) {
      // Our shoulder's width carries round the mouth, whatever the side road's own (or its median kerb)
      const sh = (out.surf - 0.5) * 2.4
      out.surf = 0.5 + (sh + (OUR_SHOULDER_M - sh) * wm * (1 - away)) / 2.4
    }
    return out
  }

  /**
   * Terrain lift at a mouth (0..1): 1 on the painted mouth and its shoulder beyond our
   * edge, fading out past the paint. The terrain there sits level with our edge
   */
  mouthLift(x: number, z: number, tmp: PaintSample = { edge: Infinity, lat: 0, along: 0, surf: 0.5, road: -1 }): number {
    if (!this.mouths.length) return 0
    const o = this.ourOffset(x, z, 30)
    if (!Number.isFinite(o.d)) return 0
    const wm = this.mouthWeight(x, z, o.side)
    if (wm <= 0) return 0
    const p = this.sample(x, z, tmp)
    if (!Number.isFinite(p.edge)) return 0
    return wm * (1 - smoothstep(OUR_SHOULDER_M + 0.2, OUR_SHOULDER_M + 2.6, p.edge))
  }

  /**
   * Our shoulder at each mouth: `open` where the painted asphalt reaches our edge (the
   * shoulder geometry stops there, the paint carries on), `flat` where the lifted ground
   * comes under it (its outer edge rises level with our edge). Intervals along our road,
   * sampled every `step` metres
   */
  shoulderPlan(step = 0.25): { open: Interval[]; flat: Interval[] } {
    if (step === 0.25 && this.plan) return this.plan
    return runSync(this.shoulderPlanSteps(step))
  }

  /** shoulderPlan in steps (a yield every two mouths); the default plan is kept for the next ask */
  *shoulderPlanSteps(step = 0.25): Steps<{ open: Interval[]; flat: Interval[] }> {
    if (step === 0.25 && this.plan) return this.plan
    const open: Interval[] = []
    const flat: Interval[] = []
    const tmp: PaintSample = { edge: Infinity, lat: 0, along: 0, surf: 0.5, road: -1 }
    const at = (s: number, o: number, side: 1 | -1) => {
      const p = trackAt(this.route, s)
      const [tx, tz] = tangentAt(this.route, s)
      return [p.x - tz * o * side, p.z + tx * o * side] as const
    }
    let mi = 0
    for (const m of this.mouths) {
      if (pause(++mi, 1)) yield
      let o0 = -1
      let f0 = -1
      const s0 = Math.max(0, m.s - m.r)
      const s1 = Math.min(this.route.total, m.s + m.r)
      for (let s = s0; s <= s1 + 1e-9; s += step) {
        // Open wherever the painted asphalt reaches into the shoulder's band at all (an oblique
        // road's fillet can reach its outer line before our edge)
        let isOpen = false
        for (const o of [OUR_HALF_M + 0.05, OUR_HALF_M + OUR_SHOULDER_M / 2, OUR_HALF_M + OUR_SHOULDER_M]) {
          const [ex, ez] = at(s, o, m.side)
          if (this.sample(ex, ez, tmp).edge < 0) {
            isOpen = true
            break
          }
        }
        const [fx, fz] = at(s, OUR_HALF_M + OUR_SHOULDER_M + 0.1, m.side)
        const isFlat = isOpen || this.mouthLift(fx, fz, tmp) > 1e-3
        if (isOpen && o0 < 0) o0 = s
        if (!isOpen && o0 >= 0) {
          open.push({ side: m.side, s0: o0, s1: s - step / 2 })
          o0 = -1
        }
        if (isFlat && f0 < 0) f0 = s
        if (!isFlat && f0 >= 0) {
          flat.push({ side: m.side, s0: f0, s1: s })
          f0 = -1
        }
      }
      if (o0 >= 0) open.push({ side: m.side, s0: o0, s1: s1 })
      if (f0 >= 0) flat.push({ side: m.side, s0: f0, s1: s1 })
    }
    // The open stretch starts and ends half a step inside: move the start back too
    for (const iv of open) iv.s0 = Math.max(0, iv.s0 - step / 2)
    const out = { open: mergeIntervals(open), flat: mergeIntervals(flat) }
    if (step === 0.25) this.plan = out
    return out
  }

  /** Bake the virtual texture: pages where the paint is, finer near our road */
  bake(o: BakeOptions): PaintAtlas {
    return runSync(this.bakeSteps(o))
  }

  /** bake in steps (it yields after every page), for the streaming world */
  *bakeSteps({ nearM, midM, field, maxTx = MAX_ATLAS_TX, keepPage }: BakeOptions): Steps<PaintAtlas> {
    // Pages touched by a road's painted footprint (asphalt + shoulder + the AA margin) or a mouth's fillets
    const pages = new Map<number, { cx: number; cz: number; size: number }>()
    const mark = (x0: number, z0: number, x1: number, z1: number) => {
      for (let cx = Math.floor(x0 / PAGE_M); cx <= Math.floor(x1 / PAGE_M); cx++) {
        for (let cz = Math.floor(z0 / PAGE_M); cz <= Math.floor(z1 / PAGE_M); cz++) {
          const k = this.key(cx, cz)
          if (!pages.has(k) && (!keepPage || keepPage(cx, cz))) pages.set(k, { cx, cz, size: 1 })
        }
      }
    }
    let si = 0
    for (const sg of this.segs) {
      if (++si % 3000 === 0) yield
      const pad = this.roads[sg.road].half + 1.6
      const bx = sg.ax + sg.ux * sg.len
      const bz = sg.az + sg.uz * sg.len
      // Walk long segments in page steps so a diagonal does not mark its whole bounding box
      const n = Math.max(1, Math.ceil(sg.len / (PAGE_M / 2)))
      for (let q = 0; q < n; q++) {
        const xa = sg.ax + ((bx - sg.ax) * q) / n
        const za = sg.az + ((bz - sg.az) * q) / n
        const xb = sg.ax + ((bx - sg.ax) * (q + 1)) / n
        const zb = sg.az + ((bz - sg.az) * (q + 1)) / n
        mark(Math.min(xa, xb) - pad, Math.min(za, zb) - pad, Math.max(xa, xb) + pad, Math.max(za, zb) + pad)
      }
    }
    for (const m of this.mouths) mark(m.x - MOUTH_FILLET_M - 4, m.z - MOUTH_FILLET_M - 4, m.x + MOUTH_FILLET_M + 4, m.z + MOUTH_FILLET_M + 4)
    yield
    const list = [...pages.values()]
    for (const p of list) {
      const d = field.at((p.cx + 0.5) * PAGE_M, (p.cz + 0.5) * PAGE_M) - PAGE_M * 0.7
      p.size = d < nearM ? 4 : d < midM ? 2 : 1
    }
    // Pack: big pages first, shelf rows in slot units; demote the farthest pages if it overflows
    const maxSlots = Math.floor(Math.min(MAX_ATLAS_TX, maxTx) / SLOT_TX)
    const pack = () => {
      const area = list.reduce((a, p) => a + p.size * p.size, 0)
      let w = 4
      while (w * w < area && w < maxSlots) w += 4
      const placed = new Map<{ cx: number; cz: number; size: number }, [number, number]>()
      let y = 0
      for (const size of [8, 4, 2, 1]) {
        let x = 0
        let any = false
        for (const p of list) {
          if (p.size !== size) continue
          if (x + size > w) {
            x = 0
            y += size
          }
          placed.set(p, [x, y])
          x += size
          any = true
        }
        if (any) y += size
      }
      return { w, h: y, placed }
    }
    let packed = pack()
    while (packed.h > maxSlots) {
      // Demote: the finest class first, then drop the farthest coarse pages
      const big = [8, 4, 2].find((sz) => list.some((p) => p.size === sz)) ?? 0
      if (big) {
        for (const p of list) if (p.size === big) p.size = big / 2
      } else {
        list.sort((a, b) => field.at(a.cx * PAGE_M, a.cz * PAGE_M) - field.at(b.cx * PAGE_M, b.cz * PAGE_M))
        list.length = Math.floor(list.length * 0.9)
      }
      packed = pack()
    }
    let minCx = Infinity
    let minCz = Infinity
    let maxCx = -Infinity
    let maxCz = -Infinity
    for (const p of list) {
      minCx = Math.min(minCx, p.cx)
      minCz = Math.min(minCz, p.cz)
      maxCx = Math.max(maxCx, p.cx)
      maxCz = Math.max(maxCz, p.cz)
    }
    if (!list.length) {
      minCx = minCz = 0
      maxCx = maxCz = 0
    }
    const cellsX = maxCx - minCx + 1
    const cellsZ = maxCz - minCz + 1
    const ind = new Uint8Array(cellsX * cellsZ * 4)
    const atlasW = Math.max(1, packed.w) * SLOT_TX
    const atlasH = Math.max(1, packed.h) * SLOT_TX
    const atlas = new Uint8Array(atlasW * atlasH * 4)
    const tmp: PaintSample = { edge: Infinity, lat: 0, along: 0, surf: 0.5, road: -1 }
    const cands = new Set<number>()
    let near = 0
    let mid = 0
    let far = 0
    for (const p of list) {
      yield
      const [sx, sy] = packed.placed.get(p)!
      const k = ((p.cz - minCz) * cellsX + (p.cx - minCx)) * 4
      ind[k] = sx
      ind[k + 1] = sy
      ind[k + 2] = p.size
      ind[k + 3] = 255
      if (p.size >= 4) near++
      else if (p.size === 2) mid++
      else far++
      // Candidate segments for the whole page
      cands.clear()
      const ox = p.cx * PAGE_M
      const oz = p.cz * PAGE_M
      for (let gx = Math.floor((ox - 2) / this.cell); gx <= Math.floor((ox + PAGE_M + 2) / this.cell); gx++) {
        for (let gz = Math.floor((oz - 2) / this.cell); gz <= Math.floor((oz + PAGE_M + 2) / this.cell); gz++) {
          const a = this.grid.get(this.key(gx, gz))
          if (!a) continue
          for (const k of a) {
            if (cands.has(k)) continue
            // Only segments whose painted reach overlaps this page
            const sg = this.segs[k]
            const pad = this.roads[sg.road].half + EDGE_RANGE_M + 1
            const bx = sg.ax + sg.ux * sg.len
            const bz = sg.az + sg.uz * sg.len
            if (Math.max(sg.ax, bx) < ox - pad || Math.min(sg.ax, bx) > ox + PAGE_M + pad || Math.max(sg.az, bz) < oz - pad || Math.min(sg.az, bz) > oz + PAGE_M + pad) continue
            cands.add(k)
          }
        }
      }
      const arr = [...cands]
      // Pages clear of our road skip the mouth and keep-off tests
      const routeNear = field.at(ox + PAGE_M / 2, oz + PAGE_M / 2) < PAGE_M * 0.75 + EDGE_RANGE_M + MOUTH_FILLET_M + OUR_HALF_M + field.cell + 4
      const N = SLOT_TX * p.size
      const texel = PAGE_M / (N - 2)
      // 4x4 texel blocks: only the segments that can reach a block are tried for its texels,
      // and a block nothing reaches is written empty at once
      const reachB = EDGE_RANGE_M + 2 * Math.SQRT2 * texel + 0.1
      const blockCands: number[] = []
      for (let bj = 0; bj < N; bj += 4) {
        for (let bi = 0; bi < N; bi += 4) {
          const bx = ox + (bi + 1.5 - 0.5) * texel
          const bz = oz + (bj + 1.5 - 0.5) * texel
          blockCands.length = 0
          for (const k of arr) {
            const sg = this.segs[k]
            const px = bx - sg.ax
            const pz = bz - sg.az
            const t = Math.max(0, Math.min(sg.len, px * sg.ux + pz * sg.uz))
            if (Math.hypot(px - sg.ux * t, pz - sg.uz * t) - this.roads[sg.road].half <= reachB) blockCands.push(k)
          }
          for (let j = bj; j < bj + 4; j++) {
            const z = oz + (j - 0.5) * texel
            let row = ((sy * SLOT_TX + j) * atlasW + sx * SLOT_TX + bi) * 4
            for (let i = bi; i < bi + 4; i++, row += 4) {
              if (!blockCands.length) {
                atlas[row] = 255
                atlas[row + 1] = 255
                atlas[row + 2] = 255
                atlas[row + 3] = 128
                continue
              }
              const x = ox + (i - 0.5) * texel
              encodeTexel(atlas, row, this.sample(x, z, tmp, blockCands, routeNear))
            }
          }
        }
      }
    }
    return { ind, cellsX, cellsZ, originX: minCx * PAGE_M, originZ: minCz * PAGE_M, atlas, atlasW, atlasH, pages: { near, mid, far }, bytes: ind.length + atlas.length }
  }
}

export interface Interval {
  side: 1 | -1
  s0: number
  s1: number
}

function mergeIntervals(list: Interval[]): Interval[] {
  const out: Interval[] = []
  for (const side of [1, -1] as const) {
    const l = list.filter((iv) => iv.side === side).sort((a, b) => a.s0 - b.s0)
    for (const iv of l) {
      const last = out[out.length - 1]
      if (last && last.side === side && iv.s0 <= last.s1 + 0.3) last.s1 = Math.max(last.s1, iv.s1)
      else out.push({ ...iv })
    }
  }
  return out
}

const enc = (v: number, range: number) => Math.max(0, Math.min(255, Math.round((v / (2 * range) + 0.5) * 255)))

/** One texel, RGBA8 (see the header) */
export function encodeTexel(out: Uint8Array, at: number, s: PaintSample): void {
  out[at] = enc(Number.isFinite(s.edge) ? s.edge : EDGE_RANGE_M, EDGE_RANGE_M)
  out[at + 1] = enc(s.lat, LAT_RANGE_M)
  out[at + 2] = enc(s.along, ALONG_RANGE_M)
  out[at + 3] = Math.max(0, Math.min(255, Math.round(s.surf * 255)))
}

/** Look a world point up in a baked atlas, bilinear like the GPU (tests, review): the decoded field, or null off every page */
export function atlasAt(a: PaintAtlas, x: number, z: number): { edge: number; lat: number; along: number; surf: number } | null {
  const cx = Math.floor((x - a.originX) / PAGE_M)
  const cz = Math.floor((z - a.originZ) / PAGE_M)
  if (cx < 0 || cz < 0 || cx >= a.cellsX || cz >= a.cellsZ) return null
  const k = (cz * a.cellsX + cx) * 4
  const size = a.ind[k + 2]
  if (!size) return null
  const N = SLOT_TX * size
  const fx = 0.5 + ((x - a.originX - cx * PAGE_M) / PAGE_M) * (N - 2)
  const fz = 0.5 + ((z - a.originZ - cz * PAGE_M) / PAGE_M) * (N - 2)
  const i0 = Math.min(N - 2, Math.max(0, Math.floor(fx)))
  const j0 = Math.min(N - 2, Math.max(0, Math.floor(fz)))
  const tx = Math.min(1, Math.max(0, fx - i0))
  const tz = Math.min(1, Math.max(0, fz - j0))
  const ch = (c: number) => {
    const at = (i: number, j: number) => a.atlas[((a.ind[k + 1] * SLOT_TX + j) * a.atlasW + a.ind[k] * SLOT_TX + i) * 4 + c] / 255
    return (at(i0, j0) * (1 - tx) + at(i0 + 1, j0) * tx) * (1 - tz) + (at(i0, j0 + 1) * (1 - tx) + at(i0 + 1, j0 + 1) * tx) * tz
  }
  const dec = (v: number, range: number) => (v - 0.5) * 2 * range
  return { edge: dec(ch(0), EDGE_RANGE_M), lat: dec(ch(1), LAT_RANGE_M), along: dec(ch(2), ALONG_RANGE_M), surf: ch(3) }
}

/** Every baked texel's world position and decoded edge distance (tests) */
export function* atlasTexels(a: PaintAtlas): Generator<{ x: number; z: number; edge: number }> {
  for (let cz = 0; cz < a.cellsZ; cz++) {
    for (let cx = 0; cx < a.cellsX; cx++) {
      const k = (cz * a.cellsX + cx) * 4
      const size = a.ind[k + 2]
      if (!size) continue
      const N = SLOT_TX * size
      const texel = PAGE_M / (N - 2)
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const at = ((a.ind[k + 1] * SLOT_TX + j) * a.atlasW + a.ind[k] * SLOT_TX + i) * 4
          yield { x: a.originX + cx * PAGE_M + (i - 0.5) * texel, z: a.originZ + cz * PAGE_M + (j - 0.5) * texel, edge: (a.atlas[at] / 255 - 0.5) * 2 * EDGE_RANGE_M }
        }
      }
    }
  }
}

/** Shoulder ramps back from level to its normal slope over this length past a flat stretch */
export const SHOULDER_RAMP_M = 4

/**
 * Our road builder's view of a shoulder plan: open(s, side) where the shoulder and skirt
 * stop (strictly inside an opening, so the shoulder runs exactly to its ends), flat(s, side)
 * 0..1 how level the shoulder lies (linear ramps), and the extra rows the builder needs
 * (the exact ends of each opening, level stretch and ramp)
 */
export function shoulderFns(plan: { open: Interval[]; flat: Interval[] }, total: number): { open: (s: number, side: 1 | -1) => boolean; flat: (s: number, side: 1 | -1) => number; rows: number[] } {
  const rows: number[] = []
  for (const f of plan.flat) {
    // The shoulder's outer edge is level between the flat ends and ramps linearly to the ramp ends
    rows.push(Math.max(0, f.s0 - SHOULDER_RAMP_M), f.s0, f.s1, Math.min(total, f.s1 + SHOULDER_RAMP_M))
    // Rows every 2 m along the level stretch: our edge follows the profile to the millimetre where the lifted ground meets it
    for (let s = f.s0 + 2; s < f.s1; s += 2) rows.push(s)
  }
  for (const o of plan.open) rows.push(o.s0, o.s1)
  return {
    open: (s, side) => plan.open.some((o) => o.side === side && s > o.s0 + 1e-6 && s < o.s1 - 1e-6),
    flat: (s, side) => {
      let w = 0
      for (const f of plan.flat) {
        if (f.side !== side) continue
        const out = s < f.s0 ? f.s0 - s : s > f.s1 ? s - f.s1 : 0
        if (out < SHOULDER_RAMP_M) w = Math.max(w, 1 - out / SHOULDER_RAMP_M)
      }
      return w
    },
    rows,
  }
}

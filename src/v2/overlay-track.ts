// World v2 overlay track (job J7): the route as a v1-shaped Track riding the road network.
//
// The Track (lib/world3d/route-track.ts) keeps its shape so every v1 reader works on it (trackAt,
// tangentAt, gradeAt, the minimap, the race profile): s is metres along the route polyline (what v1's
// Track counts, so the HUD distance and the turn source read what they read in v1), x z are the route
// snapped onto the matched way's centre line (within SNAP_M; the raw polyline otherwise) and y is the road
// height in absolute metres (baseAlt 0): RoadNetwork.heightAt on matched ways, and across a gap the DEM
// (or the planner's own elevation) shifted so it meets the road at both ends of the gap.
//
// Heights arrive with the cells: `refresh(fromS, toS)` matches what is untried in the window, re-tries the
// gaps when asked (more cells came in) and recomputes the window; the arrays change in place so every holder
// of the Track reads the new road.
import { MAX_GRADE, type Track } from '../shared/route-track'
import { limitProfileCurvature, ROAD_GRADE_CHANGE_PER_10M } from '../shared/road-grade'
import { CRR_BY_ID, SURFACE_ID, surfaceFromTag } from '../shared/surface'
import { ROUTE_ROAD_MIN_M, routeRoadHalf } from './route-road'
import { roadSurfaceId } from './road-surface'
import { RouteMatcher, type MatchNetwork, type RouteSamples } from './map-match'
import { STRIP_HALF_M } from './cell-terrain'
import { limitGrades, profileAt, smoothAlong, STEP_M, type Profile, type ProfileClass } from './road-profile'

/** A route sample this close to its matched way rides the way's centre line; further, the raw polyline */
export const SNAP_M = 5
/**
 * J13b: a sample up to this far from a way that runs the route's own bearing (within ALIGNED_DEG) rides the way too. A hand-drawn or
 * resampled route runs beside its road by a few metres (Tibidabo km 4.35-4.5: 4-6 m off a tertiary), and SNAP_M alone flickered it
 * between the road and a dirt shelf beside it
 */
export const SNAP_ALIGNED_M = 16
export const ALIGNED_DEG = 15
/** Max length (m) of a tight-turn bearing dropout healed onto the road when both neighbours ride the same or a connected way */
const HAIRPIN_HEAL_M = 48
/** Grade-change trigger (per 10 m) above which junction mouth-flat / way-join kinks are smoothed along the ridden profile */
const KINK_TRIGGER_PER_10M = 0.032
/** Half-span (m) around a detected grade kink over which curvature limiting blends smoothly back into the road */
const KINK_PAD_M = 56
/** Off-road samples this close (metres along) to a snapped one carry its sideways offset, fading out: no step into or out of a road */
export const SNAP_BLEND_M = 24
/** A gap rides the ground; the raise to meet a road end above the ground fades out over this many metres from that end */
export const GAP_EASE_M = 40
/** A gap's ground is closed by this radius: a ravine narrower than twice it is crossed on a deck (J13d) */
export const GAP_CLOSE_M = 50
export const GAP_CLOSE_SLACK_M = 0.5
/** Rolling resistance of a way without a surface tag, by highway value (null: the planner's stretches decide) */
export function wayCrr(k: string, surface: string | undefined, cls: ProfileClass | null): number | null {
  const fromTag = surfaceFromTag(surface)
  if (fromTag) return CRR_BY_ID[SURFACE_ID[fromTag]]
  if (k === 'track') return 0.01
  if (cls === 'path') return CRR_BY_ID[SURFACE_ID.path]
  return null
}

/** A way the ground does not show: tagged tunnel, or layer below 0 */
export function isUnderground(way: { tu?: 1; layer?: number } | null): boolean {
  return !!way && (way.tu === 1 || (way.layer ?? 0) < 0)
}

/** What the overlay track reads of the road network (RoadNetwork fits) */
export interface OverlayNetwork extends MatchNetwork {
  heightAt(wayId: number, t: number): number
  pointAt(wayId: number, t: number): [number, number] | null
  ridingProfileOf?(wayId: number): Profile | undefined
  halfWidthAt?(wayId: number, t: number): number | undefined
  classOf(wayId: number): ProfileClass | null
  /** P4: the point is in a tunnel run that has a drawn tube (the rider rides it inside) */
  tubeAt?(wayId: number, t: number): boolean
}

export interface OverlayStats {
  samples: number
  matched: number
  /** Samples with a road height (matched and profiled) */
  onRoad: number
  gaps: number
}

export class OverlayTrack {
  // The near window is refreshed every frame. Distances are fixed for the
  // lifetime of this track, but cell arrivals can change any road height.
  private readonly gradeWindows = new Map<number, { raw: Float64Array; smooth: number[] }>()

  readonly track: Track
  readonly matcher: RouteMatcher
  /** Rolling resistance per sample from the matched way, 0 = no say (the planner's stretches decide) */
  readonly crr: Float32Array
  /** 1 = the sample's y is a road height, 0 = a gap bridge */
  readonly onRoad: Uint8Array
  /**
   * 1 = the sample rides a surface road the cell roads draw. A sample matched to a tunnel-tagged or underground
   * way (tunnel=*, layer < 0) has a road height but no road on the ground: it counts as off-road for drawing
   * (the route road and the course line appear beside it) and its y is lifted to the ground.
   */
  readonly drawn: Uint8Array
  /** P4: 1 = the sample rides inside a drawn tunnel tube, at the tunnel's own height (the HUD's tunnel flag; the camera keeps below the hill) */
  readonly tube: Uint8Array
  /** Metres the off-road samples ride over the ground they are given (the world passes the drawn terrain: a triangle edge never pokes through the route) */
  gapLift = 0
  private readonly raw: RouteSamples
  private readonly net: OverlayNetwork
  private readonly elevAt: (s: number) => number
  private readonly demAt: ((x: number, z: number) => number) | null

  /**
   * @param elevAt planner elevation at metres along the route (the fallback across a gap with no DEM)
   * @param demAt DEM at a point, NaN when not held (a gap's profile)
   */
  constructor(net: OverlayNetwork, samples: RouteSamples, elevAt: (s: number) => number, demAt: ((x: number, z: number) => number) | null = null) {
    this.net = net
    this.elevAt = elevAt
    this.demAt = demAt
    this.raw = samples
    this.matcher = new RouteMatcher(net, samples)
    const n = samples.n
    this.crr = new Float32Array(n)
    this.onRoad = new Uint8Array(n)
    this.drawn = new Uint8Array(n)
    this.tube = new Uint8Array(n)
    const total = n ? samples.s[n - 1] : 0
    const y = new Float64Array(n)
    const gradeY = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const e = elevAt(samples.s[i])
      y[i] = e
      gradeY[i] = e
    }
    this.track = { n, s: samples.s, x: Float64Array.from(samples.x), z: Float64Array.from(samples.z), y, gradeY, baseAlt: 0, total, truncated: false, routeTotal: total }
  }

  /** Half-width of the surface beneath the rider, including the gap strip and tunnel ramps. */
  halfAt(s: number): number {
    if (this.track.n < 2) return 3
    const i = this.matcher.indexAt(s)
    const stations = this.track.s
    // A one-sample matching dropout has no path mesh. Follow the same
    // minimum as offRoadRuns so a rider never swerves for that dropout.
    if (!this.drawn[i]) {
      let a = i, b = i
      while (a > 0 && !this.drawn[a - 1] && stations[b] - stations[a] < ROUTE_ROAD_MIN_M) a--
      while (b + 1 < this.track.n && !this.drawn[b + 1] && stations[b] - stations[a] < ROUTE_ROAD_MIN_M) b++
      if (stations[b] - stations[a] >= ROUTE_ROAD_MIN_M) return routeRoadHalf(stations, this.drawn, this.onRoad, i)
    }
    const wid = this.matcher.wayId[i]
    const width = wid !== 0 ? this.net.halfWidthAt?.(wid, this.matcher.t[i]) : undefined
    if (width !== undefined) return width
    const cls = wid !== 0 ? this.net.classOf(wid) : null
    return cls ? STRIP_HALF_M[cls] : 3
  }

  /** Take the first `keep` samples (matches, heights, crr) from another overlay of the same route start */
  inherit(from: OverlayTrack, keep: number): void {
    const k = Math.max(0, Math.min(keep, from.track.n, this.track.n))
    for (let i = 0; i < k; i++) {
      this.matcher.wayId[i] = from.matcher.wayId[i]
      this.matcher.t[i] = from.matcher.t[i]
      this.matcher.dir[i] = from.matcher.dir[i]
      this.matcher.d[i] = from.matcher.d[i]
      this.matcher.turn[i] = from.matcher.turn[i]
      this.matcher.markTried(i)
      this.track.x[i] = from.track.x[i]
      this.track.z[i] = from.track.z[i]
      this.track.y[i] = from.track.y[i]
      if (this.track.gradeY) this.track.gradeY[i] = from.track.gradeY ? from.track.gradeY[i] : from.track.y[i]
      this.crr[i] = from.crr[i]
      this.onRoad[i] = from.onRoad[i]
      this.drawn[i] = from.drawn[i]
      this.tube[i] = from.tube[i]
    }
  }

  /**
   * Match what is untried in [fromS, toS] (and, with `retry`, the gaps) and recompute x z y crr there.
   * Returns the number of samples whose height changed by more than a centimetre.
   */
  refresh(fromS: number, toS: number, retry = false): number {
    const m = this.matcher
    const tr = this.track
    const n = tr.n
    if (n < 2) return 0
    m.match(fromS, toS, retry)
    // The blend reaches SNAP_BLEND_M either side: the samples it touches are recomputed with the window
    const step = tr.total / Math.max(1, n - 1)
    const pad = Math.ceil(SNAP_BLEND_M / Math.max(0.5, step)) + 1
    const i0 = Math.max(0, m.indexAt(fromS) - 1 - pad)
    const i1 = Math.min(n - 1, m.indexAt(toS) + 1 + pad)
    let changed = 0
    const oldX = tr.x.slice(i0, i1 + 1)
    const oldZ = tr.z.slice(i0, i1 + 1)
    for (let i = i0; i <= i1; i++) {
      const w = m.wayId[i]
      // A way matched from further than SNAP_M is not under the rider unless it runs the route's bearing (SNAP_ALIGNED_M): its height
      // is not the ground's here (J13: Tibidabo km 4, a track 10 m up the slope across the route put the rider a metre into the hill).
      // Such a sample rides the ground like a gap, with the route road under it
      const snap = w && this.snaps(i) ? this.applyRoadSnap(i) : null
      if (snap) changed++
      if (snap === null) {
        this.onRoad[i] = 0
        this.drawn[i] = 0
        this.tube[i] = 0
        this.crr[i] = 0
        tr.x[i] = this.raw.x[i]
        tr.z[i] = this.raw.z[i]
      }
    }
    changed += this.healTurnDropouts(i0, i1)
    this.blendOffsets(i0, i1)
    for (let i = i0; i <= i1; i++) if (!this.onRoad[i] && Math.hypot(tr.x[i] - oldX[i - i0], tr.z[i] - oldZ[i - i0]) > 0.01) changed++
    changed += this.bridgeGaps(i0, i1)
    // Only the drawn road can invalidate the overlay. Reapplying trainer
    // smoothing to an unchanged road must not rebuild its mesh every frame.
    this.smoothRiddenKinks(i0, i1)
    return changed
  }

  /** Snap sample i onto its matched way `m.wayId[i]`; null for no height, otherwise whether height or drawn flag changed */
  private applyRoadSnap(i: number): boolean | null {
    const m = this.matcher
    const tr = this.track
    const w = m.wayId[i]
    const h = this.net.heightAt(w, m.t[i])
    if (!Number.isFinite(h)) return null
    const way = this.net.wayOf(w)
    const under = isUnderground(way)
    const p = this.net.pointAt(w, m.t[i])
    if (p) {
      tr.x[i] = p[0]
      tr.z[i] = p[1]
    }
    // Underground: the tunnel's own height is below the terrain; the rider and the course line ride the ground above it
    // P4: inside a drawn tube the rider rides the tunnel's own height and the tube's floor is the road (nothing else is drawn there)
    const tube = under && this.net.tubeAt?.(w, m.t[i]) === true
    const y = under && !tube ? Math.max(h, this.groundY(i)) : h
    const drawn = under && !tube ? 0 : 1
    const didChange = Math.abs(y - tr.y[i]) > 0.01 || this.drawn[i] !== drawn
    tr.y[i] = y
    if (tr.gradeY) tr.gradeY[i] = y
    this.onRoad[i] = 1
    this.drawn[i] = drawn
    this.tube[i] = tube ? 1 : 0
    this.crr[i] = way ? (wayCrr(way.k, way.surface, this.net.classOf(w)) ?? 0) : 0
    return didChange
  }

  /**
   * Tight hairpins can briefly exceed ALIGNED_DEG while the route polyline sits 5..16 m off the OSM centreline.
   * When a short dropout (<= HAIRPIN_HEAL_M) is bracketed on both sides by snapped road samples on the same or a
   * node-connected way, keep riding the road instead of dropping onto a raw cliff DEM step mid-hairpin
   */
  private healTurnDropouts(i0: number, i1: number): number {
    const tr = this.track
    const m = this.matcher
    const n = tr.n
    let changed = 0
    let i = i0
    while (i <= i1) {
      if (this.onRoad[i]) {
        i++
        continue
      }
      let a = i - 1
      while (a >= 0 && !this.onRoad[a]) a--
      let j = i
      while (j < n && !this.onRoad[j]) j++
      if (a >= 0 && j < n && tr.s[j] - tr.s[a] <= HAIRPIN_HEAL_M) {
        const wa = m.wayId[a]
        const wb = m.wayId[j]
        let connected = true
        for (let k = a + 1; k < j; k++) {
          const wk = m.wayId[k]
          if (!wk || m.d[k] > SNAP_ALIGNED_M || (!this.waysConnect(wa, wk) && !this.waysConnect(wb, wk))) {
            connected = false
            break
          }
        }
        if (connected) {
          for (let k = a + 1; k < j; k++) if (this.applyRoadSnap(k)) changed++
        }
      }
      i = j
    }
    return changed
  }

  private waysConnect(w1: number, w2: number): boolean {
    if (!w1 || !w2) return false
    if (w1 === w2) return true
    const a = this.net.wayOf(w1)
    const b = this.net.wayOf(w2)
    if (!a || !b) return false
    for (let i = 0; i < a.osm.length; i++) {
      const id = a.osm[i]
      for (let j = 0; j < b.osm.length; j++) if (b.osm[j] === id) return true
    }
    return false
  }

  /**
   * De-kink abrupt grade jumps along ridden surface road runs (such as 28 m 0% junction mouth flats followed by
   * 15 m 30+% recovery walls, or sharp way-join grade steps) into `track.gradeY` for physics, HUD and FTMS trainer
   * while keeping `track.y` exact on the drawn 3D road mesh (`net.heightAt`) so riders and course lines never sink below it
   */
  private smoothRiddenKinks(i0: number, i1: number): void {
    const tr = this.track
    const gy = tr.gradeY
    const m = this.matcher
    const n = tr.n
    if (!gy || n < 4) return
    const step = Math.max(0.5, tr.total / Math.max(1, n - 1))
    const pad = Math.ceil(KINK_PAD_M / step)
    const isSurfaceRoad = (k: number) => this.onRoad[k] === 1 && this.drawn[k] === 1 && this.tube[k] === 0
    let i = i0
    while (i <= i1) {
      if (!isSurfaceRoad(i)) {
        gy[i] = tr.y[i]
        i++
        continue
      }
      let r0 = i
      while (r0 > 0 && isSurfaceRoad(r0 - 1)) r0--
      let r1 = i
      while (r1 + 1 < n && isSurfaceRoad(r1 + 1)) r1++
      // Synthetic tile profiles are already grade-limited on the
      // pavement. Smooth their residual junction kinks over distance,
      // without introducing a height step at either end of a fit.
      if (m.wayId[r0] < 0 && m.wayId[r1] < 0) {
        const a = Math.max(r0, i0 - pad), b = Math.min(r1, i1 + pad)
        const smooth = smoothAlong(tr.s.subarray(a, b + 1), tr.y.subarray(a, b + 1), 2 * KINK_PAD_M)
        for (let k = Math.max(r0, i0); k <= Math.min(r1, i1); k++) gy[k] = smooth[k - a]
        i = r1 + 1
        continue
      }
      const len = r1 - r0 + 1
      for (let k = Math.max(r0, i0); k <= Math.min(r1, i1); k++) gy[k] = tr.y[k]
      if (len >= 4) {
        const raw = new Float64Array(len)
        let ridden: Profile | undefined
        for (let k = r0; k <= r1; k++) {
          // Inside the refresh window applyRoadSnap just read this exact
          // surface height. Outside it a neighbouring cell can have changed.
          if (k === r0 || m.wayId[k] !== m.wayId[k - 1]) ridden = this.net.ridingProfileOf?.(m.wayId[k])
          const h = ridden ? profileAt(ridden, m.t[k]) : k >= i0 && k <= i1 ? tr.y[k] : this.net.heightAt(m.wayId[k], m.t[k])
          if (ridden && k >= i0 && k <= i1 && Number.isFinite(h)) gy[k] = h
          raw[k - r0] = Number.isFinite(h) ? h : tr.y[k]
        }
        const gLen = len - 1
        const ds = new Float64Array(gLen)
        const g = new Float64Array(gLen)
        for (let k = 0; k < gLen; k++) {
          ds[k] = Math.max(1e-6, tr.s[r0 + k + 1] - tr.s[r0 + k])
          g[k] = (raw[k + 1] - raw[k]) / ds[k]
        }
        const kinks: number[] = []
        for (let k = 0; k < gLen; k++) {
          const overCap = Math.abs(g[k]) > MAX_GRADE + 1e-6
          const overTurn = k > 0 && Math.abs(g[k] - g[k - 1]) > (KINK_TRIGGER_PER_10M * (ds[k - 1] + ds[k])) / 20
          if (overCap || overTurn) kinks.push(r0 + k)
        }
        if (kinks.length > 0) {
          let idx = 0
          while (idx < kinks.length) {
            const c0 = kinks[idx]
            let c1 = c0
            while (idx + 1 < kinks.length && kinks[idx + 1] - c1 <= 2 * pad) {
              idx++
              c1 = kinks[idx]
            }
            idx++
            const w0 = Math.max(r0, c0 - pad)
            const w1 = Math.min(r1, c1 + 1 + pad)
            if (w1 >= i0 && w0 <= i1 && w1 - w0 >= 3) {
              const subS = tr.s.subarray(w0, w1 + 1)
              const subY = raw.subarray(w0 - r0, w1 - r0 + 1)
              let cached = this.gradeWindows.get(w0)
              if (!cached || cached.raw.length !== subY.length || !cached.raw.every((h, j) => h === subY[j])) {
                // Join the untouched profile at both ends. Extrapolating the
                // road through a level mouth used to invent extra climbing
                // and leave a height step just outside the fitted window.
                const filtered = smoothAlong(subS, subY, 2 * KINK_PAD_M)
                const change = Math.min(0.022, ROAD_GRADE_CHANGE_PER_10M)
                const run = tr.s[w1] - tr.s[w0]
                const rise = filtered[filtered.length - 1] - filtered[0]
                // If the anchors themselves demand an impossible slope,
                // prioritise the trainer cap over closing the height error.
                const smooth = Math.abs(rise) <= MAX_GRADE * run
                  ? Array.from(limitGrades(subS, filtered, MAX_GRADE, change * STEP_M / 10))
                  : limitProfileCurvature(subS, filtered, { cap: MAX_GRADE, maxChangePer10m: change })
                if (this.gradeWindows.size >= 64) this.gradeWindows.delete(this.gradeWindows.keys().next().value!)
                cached = { raw: subY.slice(), smooth }
                this.gradeWindows.set(w0, cached)
              }
              gy.set(cached.smooth, w0)
            }
          }
        }
      }
      i = r1 + 1
    }

    // One unmatched station at either end has no separate route strip.
    // Keep the rider above the terrain, but continue the adjoining grade
    // so the offset between terrain and road doesn't reach the trainer.
    if (i0 > 0 && i1 < n - 1) return
    const extendEnd = (end: number, dir: 1 | -1) => {
      const near = end + dir, far = near + dir
      if (this.onRoad[end] || !isSurfaceRoad(near) || !isSurfaceRoad(far)) return
      const ds = tr.s[far] - tr.s[near]
      if (Math.abs(ds) < 1e-6) return
      const grade = Math.max(-MAX_GRADE, Math.min(MAX_GRADE, (gy[far] - gy[near]) / ds))
      gy[end] = gy[near] + grade * (tr.s[end] - tr.s[near])
    }
    if (i0 === 0) extendEnd(0, 1)
    if (i1 === n - 1) extendEnd(n - 1, -1)
  }

  /** P4: is the rider inside a drawn tunnel tube at metres `s` along the route */
  inTube(s: number): boolean {
    const n = this.track.n
    if (n < 2) return false
    return this.tube[this.matcher.indexAt(Math.max(0, Math.min(this.track.total, s)))] === 1
  }

  /**
   * FC: the surface id of the way sample i is matched to while it rides beside that way (matched, not snapped onto it: the route road
   * runs over there, a few metres off the carriageway) so the route road takes the material of the road it follows, not the gravel of
   * a path in a field. -1 where it follows no way (or rides it: the cell roads draw that)
   */
  matchedSurfaceId(i: number): number {
    const w = this.matcher.wayId[i]
    if (!w || this.onRoad[i]) return -1
    const way = this.net.wayOf(w)
    const cls = this.net.classOf(w)
    return way && cls ? roadSurfaceId(way.surface, cls, way.k) : -1
  }

  /** Does sample i ride its matched way: close (SNAP_M), or close enough and running the route's bearing (SNAP_ALIGNED_M, ALIGNED_DEG) */
  private snaps(i: number): boolean {
    const m = this.matcher
    const d = m.d[i]
    if (d <= SNAP_M) return true
    if (d > SNAP_ALIGNED_M || m.turn[i] > ALIGNED_DEG) return false
    // Beside the way, not past its end: the offset to the nearest point stands across the way (a route running on from a dead end
    // is not pulled back onto its last node)
    const w = m.wayId[i]
    const p = this.net.pointAt(w, m.t[i])
    let q = this.net.pointAt(w, m.t[i] + 1)
    let sgn = 1
    if (!p || !q) return false
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.5) {
      q = this.net.pointAt(w, m.t[i] - 1)
      sgn = -1
      if (!q) return false
    }
    const dx = (q[0] - p[0]) * sgn
    const dz = (q[1] - p[1]) * sgn
    const len = Math.hypot(dx, dz) || 1
    const along = Math.abs(((this.raw.x[i] - p[0]) * dx + (this.raw.z[i] - p[1]) * dz) / len)
    return along < 0.25 * d
  }

  /**
   * The off-road samples of [i0, i1] near a snapped one take its sideways offset (snapped point minus raw point), fading to nothing over
   * SNAP_BLEND_M: the rider and the route road leave a road and join one without a step sideways (J13: the course line jagged off at
   * every snap edge). Between two snapped samples the two offsets are mixed by their weights.
   */
  private blendOffsets(i0: number, i1: number): void {
    const tr = this.track
    const raw = this.raw
    let i = i0
    while (i <= i1) {
      if (this.onRoad[i]) {
        i++
        continue
      }
      let j = i
      while (j <= i1 && !this.onRoad[j]) j++
      const a = i - 1 >= 0 && this.onRoad[i - 1] ? i - 1 : -1
      const b = j < tr.n && this.onRoad[j] ? j : -1
      const ax = a >= 0 ? tr.x[a] - raw.x[a] : 0
      const az = a >= 0 ? tr.z[a] - raw.z[a] : 0
      const bx = b >= 0 ? tr.x[b] - raw.x[b] : 0
      const bz = b >= 0 ? tr.z[b] - raw.z[b] : 0
      for (let k = i; k < j; k++) {
        const wa = a >= 0 ? Math.max(0, 1 - (tr.s[k] - tr.s[a]) / SNAP_BLEND_M) : 0
        const wb = b >= 0 ? Math.max(0, 1 - (tr.s[b] - tr.s[k]) / SNAP_BLEND_M) : 0
        const norm = Math.max(1, wa + wb)
        tr.x[k] = raw.x[k] + (ax * wa + bx * wb) / norm
        tr.z[k] = raw.z[k] + (az * wa + bz * wb) / norm
      }
      i = j
    }
  }

  /** The ground under the track's sample i (the drawn terrain the world passes, else the DEM), else the planner's elevation */
  private groundY(i: number): number {
    if (this.demAt) {
      const h = this.demAt(this.track.x[i], this.track.z[i])
      if (Number.isFinite(h)) return h
    }
    return this.elevAt(this.raw.s[i])
  }

  /**
   * y across the gaps of [i0, i1]: the ground under the track plus the gap lift, raised near each end to meet the road there (a road
   * end on an embankment), the raise fading out over GAP_EASE_M (a ramp across a gap of up to twice that). J13b: the raise used to ramp linearly
   * across the whole gap, so an 800 m crossing (Tibidabo km 3.6-4.3) rode a metre-high shelf from one embankment end. A gap is read
   * whole, past the window, so every window computes the same heights.
   */
  private bridgeGaps(i0: number, i1: number): number {
    const tr = this.track
    const n = tr.n
    let changed = 0
    let i = i0
    while (i <= i1) {
      if (this.onRoad[i]) {
        i++
        continue
      }
      let j = i
      while (j < n && !this.onRoad[j]) j++
      let a = i - 1
      while (a >= 0 && !this.onRoad[a]) a--
      const b = j < n ? j : -1
      // A road below the DEM at the end (a tunnel, a deep cutting) does not pull the open ground of the gap under the terrain
      const oa = a >= 0 ? Math.max(0, tr.y[a] - this.groundY(a)) : 0
      const ob = b >= 0 ? Math.max(0, tr.y[b] - this.groundY(b)) : 0
      const sa = a >= 0 ? tr.s[a] : -Infinity
      const sb = b >= 0 ? tr.s[b] : Infinity
      // A short gap between two raised ends (an unmapped bridge span) keeps the straight ramp between them
      const ease = sb - sa <= 2 * GAP_EASE_M ? sb - sa : GAP_EASE_M
      const end = Math.min(j - 1, i1)
      // A closing is two local passes. Only samples within twice the
      // radius of the output window can affect it. Keep the true gap ends
      // for embankment ramps, even on a long, still-unmatched route.
      let g0 = i
      let g1 = end + 1
      while (g0 > 0 && tr.s[i] - tr.s[g0 - 1] <= 2 * GAP_CLOSE_M) g0--
      while (g1 < n && tr.s[g1] - tr.s[end] <= 2 * GAP_CLOSE_M) g1++
      const base = new Float64Array(g1 - g0)
      for (let k = g0; k < g1; k++) {
        const inside = k > a && k < j
        const wa = inside && a >= 0 ? Math.max(0, 1 - (tr.s[k] - sa) / ease) : 0
        const wb = inside && b >= 0 ? Math.max(0, 1 - (sb - tr.s[k]) / ease) : 0
        base[k - g0] = this.groundY(k) + oa * wa + ob * wb + this.gapLift
      }
      const dil = new Float64Array(g1 - g0)
      for (let k = g0; k < g1; k++) {
        let hi = -Infinity
        for (let q = k; q >= g0 && tr.s[k] - tr.s[q] <= GAP_CLOSE_M; q--) hi = Math.max(hi, base[q - g0])
        for (let q = k + 1; q < g1 && tr.s[q] - tr.s[k] <= GAP_CLOSE_M; q++) hi = Math.max(hi, base[q - g0])
        dil[k - g0] = hi
      }
      for (let k = i; k <= end; k++) {
        let lo = Infinity
        for (let q = k; q >= g0 && tr.s[k] - tr.s[q] <= GAP_CLOSE_M; q--) lo = Math.min(lo, dil[q - g0])
        for (let q = k + 1; q < g1 && tr.s[q] - tr.s[k] <= GAP_CLOSE_M; q++) lo = Math.min(lo, dil[q - g0])
        // A valley needs two banks. At a route boundary the truncated
        // closing window sees only the uphill bank and can flatten up to
        // GAP_CLOSE_M of a perfectly steady climb or descent. Include the
        // one-sided maximum from the missing half of the window as well.
        if (tr.s[k] - tr.s[0] <= GAP_CLOSE_M) {
          let left = -Infinity
          for (let q = 0; q <= k; q++) left = Math.max(left, base[q - g0])
          lo = Math.min(lo, left)
        }
        if (tr.s[n - 1] - tr.s[k] <= GAP_CLOSE_M) {
          let right = -Infinity
          for (let q = k; q < n; q++) right = Math.max(right, base[q - g0])
          lo = Math.min(lo, right)
        }
        // Only what is deeper than the slack is filled: the noise of an open DEM is left to the ground, a ravine is bridged to within a metre
        const y = base[k - g0] + Math.max(0, lo - base[k - g0] - GAP_CLOSE_SLACK_M)
        if (Math.abs(y - tr.y[k]) > 0.01) changed++
        tr.y[k] = y
        if (tr.gradeY) tr.gradeY[k] = y
      }
      i = j
    }
    return changed
  }

  stats(): OverlayStats {
    const n = this.track.n
    let matched = 0
    let onRoad = 0
    for (let i = 0; i < n; i++) {
      if (this.matcher.wayId[i]) matched++
      if (this.onRoad[i]) onRoad++
    }
    return { samples: n, matched, onRoad, gaps: n - onRoad }
  }
}

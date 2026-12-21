// The other roads (OpenMapTiles `transportation`): one spec per class (realistic widths,
// centre dashes, surface colour), cut where they meet our road so their asphalt reaches our
// asphalt edge exactly, and dropped where they run along it (the route's own way, drawn
// again a metre off). Painted into the terrain (road-paint.ts); decks are built like our route, minus the magenta.

import type { RouteIndex } from './route-index'
import type { Track } from './route-track'

export interface RoadLine {
  points: Array<[number, number]>
  cls: string
  surface: string
  /** OpenMapTiles subclass (path: path, footway, cycleway, bridleway, steps...) */
  subclass?: string
  bridge: boolean
  oneway: boolean
}

export interface RoadSpec {
  /** Half of one carriageway's asphalt, metres */
  half: number
  /** Asphalt colour (the surface colour for tracks and gravel) */
  colour: string
  /** Centre dashes (primary, secondary, tertiary; lane line on motorway and trunk carriageways) */
  dashes: boolean
  /** Two carriageways with a median (a two-way motorway drawn as one line) */
  carriageways: 1 | 2
  /** Half-width of the median between them */
  median: number
  /** Smoothing of the height profile along the road (motorways are smoother: embankments) */
  smoothM: number
  /**
   * No stretch of this road is steeper than this (rise over run, over every 4 m step, so over
   * every 30 m too): a motorway's design limit, a public road's 25%, a farm track's 30%, a
   * footpath's 45%. The DEM along a hillside road reads the slope across it wherever the line is
   * a few metres off (side-road gradients, 2026-10-11: up to 70% drawn on the Alpe's tertiaries)
   */
  gradeCap: number
  /** Ground pulled to the road out to this far past the asphalt edge */
  flatOut: number
  /** Drawing and terrain rank: wider roads win where two overlap */
  rank: number
  /** Never joins our road at grade (motorways cross over or under) */
  separated: boolean
  /** Reach class for the corridor */
  reach: 'major' | 'minor' | 'path'
  /**
   * How an unpaved way is painted: 'track' (two wheel ruts, grass down the middle), 'single'
   * (a narrow worn line with frayed edges); none = a road (paved, or a gravel road)
   */
  look?: 'track' | 'single'
}

/** Light warm-grey asphalt (sunlit Mediterranean stone feel): every paved road uses it, with the same variation */
export const ASPHALT = '#756e75'
export const GRAVEL = '#a08560'
export const DIRT = '#9a7f5c'

const UNPAVED = new Set(['unpaved', 'gravel', 'fine_gravel', 'dirt', 'ground', 'grass', 'compacted', 'sand', 'earth', 'mud', 'pebblestone'])

/** Grade caps (rise over run): public roads, unpaved farm and forest tracks, footpaths and singletrack */
export const ROAD_CAP = 0.25
export const TRACK_CAP = 0.3
export const TRAIL_CAP = 0.45

/** Path subclasses drawn as singletrack when unpaved (footways, steps and pedestrian streets are not drawn) */
const TRAIL = new Set(['path', 'bridleway', 'cycleway', 'mtb', ''])

/**
 * Spec of an OpenMapTiles class; null = not drawn (rail, ferry, aerialway, pier, footways...).
 * OpenMapTiles carries `surface` as paved / unpaved only (no tracktype): a track or a path with
 * no surface is taken as unpaved, the way most of them are
 */
export function roadSpec(cls: string, surface: string, oneway = false, subclass = ''): RoadSpec | null {
  const unpaved = UNPAVED.has(surface)
  const paved = !unpaved && surface !== ''
  const base = { carriageways: 1 as const, median: 0, smoothM: 40, flatOut: 14, separated: false, gradeCap: ROAD_CAP }
  switch (cls) {
    case 'motorway': return { ...base, half: 3.75, colour: ASPHALT, dashes: true, carriageways: oneway ? 1 : 2, median: 1.6, smoothM: 150, flatOut: 30, gradeCap: 0.08, rank: 8, separated: true, reach: 'major' }
    case 'trunk': return { ...base, half: 3.5, colour: ASPHALT, dashes: true, smoothM: 90, flatOut: 22, gradeCap: 0.12, rank: 7, reach: 'major' }
    case 'primary': return { ...base, half: 3.5, colour: ASPHALT, dashes: true, smoothM: 60, flatOut: 18, rank: 6, reach: 'major' }
    case 'secondary': return { ...base, half: 3.0, colour: ASPHALT, dashes: true, smoothM: 50, flatOut: 16, rank: 5, reach: 'major' }
    case 'tertiary': return { ...base, half: 2.75, colour: unpaved ? GRAVEL : ASPHALT, dashes: !unpaved, rank: 4, reach: 'major' }
    case 'minor': return { ...base, half: 2.25, colour: unpaved ? GRAVEL : ASPHALT, dashes: false, rank: 3, reach: 'minor' }
    case 'service': return { ...base, half: 1.5, colour: unpaved ? GRAVEL : ASPHALT, dashes: false, flatOut: 10, rank: 2, reach: 'minor' }
    // A farm or forest track: about 3 m of dirt (gravel when tagged so), ruts with grass between
    case 'track': return paved
      ? { ...base, half: 1.5, colour: ASPHALT, dashes: false, flatOut: 9, rank: 1, reach: 'minor' }
      : { ...base, half: 1.4, colour: surface === 'gravel' || surface === 'fine_gravel' || surface === 'compacted' ? GRAVEL : DIRT, dashes: false, flatOut: 6, gradeCap: TRACK_CAP, rank: 1, reach: 'minor', look: 'track' }
    case 'path': {
      if (!TRAIL.has(subclass)) return null
      // A paved cycleway is a narrow lane of asphalt (no line); everything else unpaved is singletrack
      if (paved) return subclass === 'cycleway' ? { ...base, half: 1.1, colour: ASPHALT, dashes: false, flatOut: 5, rank: 0, reach: 'path' } : null
      return { ...base, half: subclass === 'cycleway' ? 0.9 : 0.55, colour: DIRT, dashes: false, flatOut: 3, gradeCap: TRAIL_CAP, rank: 0, reach: 'path', look: 'single' }
    }
    case 'raceway':
    case 'busway': return { ...base, half: 3.0, colour: ASPHALT, dashes: true, rank: 5, reach: 'major' }
    default: return null
  }
}

/** A side road's asphalt reaches this far from our centre line: our asphalt edge (3 m) */
export const JUNCTION_CUT_M = 3.0
/** Grade-separated roads (motorways) stop this far from our road: they pass over or under */
export const SEPARATED_CUT_M = 9
/** A side road's centre this close to ours puts its asphalt on our road or shoulder (2.25 m half-width) */
const CLOSE_DEFAULT_M = 3.0 + 0.9 + 2.25
/** How far a junction's approach may run that close before it reaches our road (a 15° fork runs close for 24 m) */
const APPROACH_M = 40
/** A piece running within this distance of our road and parallel to it is the route's own way */
const PARALLEL_M = 16
const PARALLEL_COS = Math.cos((25 * Math.PI) / 180)

type Pt = [number, number]

export interface Piece {
  pts: Pt[]
  /** The piece starts / ends at our road (a junction), not at the tile or the way's end */
  startJ: boolean
  endJ: boolean
}

/**
 * Split a road polyline (resampled every `step` m) into drawn pieces. Where the road comes
 * within `cut` of our centre line, the piece ends exactly at `cut` (found by bisection) and
 * that end is a junction. Where it runs parallel to our road within PARALLEL_M, it is our
 * road again and is dropped (no junction there)
 */
export function roadPieces(line: Pt[], track: Track, index: RouteIndex, step = 8, cut = JUNCTION_CUT_M, close = CLOSE_DEFAULT_M): Piece[] {
  const dist = (p: Pt) => index.distanceToLine(p[0], p[1], PARALLEL_M + cut).d
  const pts: Pt[] = []
  for (let k = 0; k < line.length; k++) {
    const [x, z] = line[k]
    if (k > 0) {
      const [px, pz] = line[k - 1]
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, z - pz) / step))
      for (let q = 1; q <= n; q++) {
        const a: Pt = [px + ((x - px) * (q - 1)) / n, pz + ((z - pz) * (q - 1)) / n]
        const b: Pt = [px + ((x - px) * q) / n, pz + ((z - pz) * q) / n]
        // Near our road, 1 m steps: a road crossing ours must never step over its narrow junction band
        const len = Math.hypot(b[0] - a[0], b[1] - a[1])
        const fine = close >= 1 && len > 1.5 && Math.min(dist(a), dist(b)) < close + len ? Math.ceil(len) : 1
        for (let f = 1; f <= fine; f++) pts.push([a[0] + ((b[0] - a[0]) * f) / fine, a[1] + ((b[1] - a[1]) * f) / fine])
      }
    } else pts.push([x, z])
  }
  type State = 'keep' | 'near' | 'parallel' | 'close'
  const state0 = (k: number): State => {
    const [x, z] = pts[k]
    const near = index.distanceToLine(x, z, PARALLEL_M)
    if (near.d < cut) return 'near'
    // Its asphalt would lie on our road or shoulder: kept only on the way into a junction
    if (near.d < close) return 'close'
    if (near.i >= 0) {
      const a = pts[Math.max(0, k - 1)]
      const b = pts[Math.min(pts.length - 1, k + 1)]
      const dx = b[0] - a[0]
      const dz = b[1] - a[1]
      const len = Math.hypot(dx, dz)
      const j = Math.min(track.n - 2, near.i)
      const rx = track.x[j + 1] - track.x[j]
      const rz = track.z[j + 1] - track.z[j]
      const rl = Math.hypot(rx, rz)
      if (len > 0 && rl > 0 && Math.abs((dx * rx + dz * rz) / (len * rl)) > PARALLEL_COS) return 'parallel'
    }
    return 'keep'
  }
  const states = pts.map((_p, k) => state0(k))
  // A close or parallel point is a junction approach when a run of such points within
  // APPROACH_M leads to a near one, ever closer; otherwise it is the same street drawn again
  // (a doubled way, a narrow-street wiggle) and is dropped
  // Walking toward the junction the distance to our road must keep falling (a shallow fork
  // runs close for a while; a copy of our street weaves in and out)
  const dists = pts.map((p) => dist(p))
  const approach = (k: number, dir: 1 | -1) => {
    let walked = 0
    for (let q = k + dir; q >= 0 && q < pts.length; q += dir) {
      walked += Math.hypot(pts[q][0] - pts[q - dir][0], pts[q][1] - pts[q - dir][1])
      if (walked > APPROACH_M + 1e-6) return false
      if (dists[q] > dists[q - dir] + 0.3) return false
      const st = states[q]
      if (st === 'near') return true
      if (st !== 'close' && st !== 'parallel') return false
    }
    return false
  }
  const state = (k: number): State => (states[k] !== 'close' && states[k] !== 'parallel' ? states[k] : approach(k, 1) || approach(k, -1) ? 'keep' : 'parallel')
  /** The point on segment a-b where the distance to our road crosses `cut` */
  const crossing = (a: Pt, b: Pt): Pt => {
    let lo = 0
    let hi = 1
    const at = (t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    const outsideA = dist(a) >= cut
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2
      if ((dist(at(mid)) >= cut) === outsideA) lo = mid
      else hi = mid
    }
    return at(outsideA ? lo : hi)
  }
  const out: Piece[] = []
  let run: Pt[] = []
  let runStartJ = false
  let prev: State | null = null
  for (let k = 0; k < pts.length; k++) {
    const st = state(k)
    if (st === 'keep') {
      if (prev === 'near' && run.length === 0) {
        run.push(crossing(pts[k - 1], pts[k]))
        runStartJ = true
      }
      run.push(pts[k])
    } else {
      if (run.length) {
        let endJ = false
        if (st === 'near') {
          run.push(crossing(pts[k - 1], pts[k]))
          endJ = true
        }
        if (run.length >= 2) out.push({ pts: run, startJ: runStartJ, endJ })
      }
      run = []
      runStartJ = false
    }
    prev = st
  }
  if (run.length >= 2) out.push({ pts: run, startJ: runStartJ, endJ: false })
  // A piece that mostly runs along our road close by is our own road drawn again (a copy a few
  // metres off weaving in and out, the way round a hairpin our line cuts), not a road joining it
  return out.filter((p) => !(p.startJ || p.endJ) || !alongOurRoad(p.pts, track, index))
}

/** Share of a piece's length running along our road (parallel, within PARALLEL_M + 4 m) above which it is our road again */
export const ALONG_SHARE = 0.6

/** True when most of the piece runs along our road, close by (see roadPieces) */
export function alongOurRoad(pts: Pt[], track: Track, index: RouteIndex): boolean {
  let along = 0
  let total = 0
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]
    const b = pts[k]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len <= 0) continue
    total += len
    const mx = (a[0] + b[0]) / 2
    const mz = (a[1] + b[1]) / 2
    const near = index.distanceToLine(mx, mz, PARALLEL_M + 4)
    if (near.i < 0) continue
    const j = Math.min(track.n - 2, near.i)
    const rx = track.x[j + 1] - track.x[j]
    const rz = track.z[j + 1] - track.z[j]
    const rl = Math.hypot(rx, rz)
    if (rl > 0 && Math.abs(((b[0] - a[0]) * rx + (b[1] - a[1]) * rz) / (len * rl)) > 0.85) along += len
  }
  return total > 0 && along / total >= ALONG_SHARE
}

/** Distance from a junction end over which a side road's height eases to ours */
export const JUNCTION_BLEND_M = 40

/**
 * Height of a side road `along` metres from its junction: our road's height at the junction
 * (less a hair, so it tucks under our surface) for the first `hold` m, its own profile from
 * JUNCTION_BLEND_M, a smoothstep between
 */
export function blendToJunction(own: number, junctionY: number, along: number, blend = JUNCTION_BLEND_M, hold = 4): number {
  const t = Math.max(0, Math.min(1, (along - hold) / (blend - hold)))
  const k = t * t * (3 - 2 * t)
  return junctionY + (own - junctionY) * k
}

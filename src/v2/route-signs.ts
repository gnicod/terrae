// World v2 route signs (jobs P6 + P7): what along the rider's route earns a town entry sign, a town-name chip, a col or a summit sign.
//
// v1 reads this off the chunk it builds (world-chunk.ts roadPeaks, scene-extras.ts builtRunsAlong); v2 has no route chunks, its data arrives
// as cells while the rider goes. RouteSigns takes each live cell's places, peaks and building footprints as they come, keeps what they say
// about the route (a built-up flag per 10 m probe, the places, the saddles and peaks on the road) and hands back v1's own pure results:
// builtRuns -> townSigns (lib/world3d/towns.ts) and the SignPoint list climb-signs.ts signPoints takes. Pure: no THREE, no DOM.
import type { Track } from '../shared/route-track'
import { trackAt } from '../shared/route-track'
import { BUILT_STEP_M, builtRuns, townSigns, type BuiltRun, type Place, type TownSign } from '../shared/towns'
export interface SignPoint {
  s: number
  name: string | null
  ele: number | null
  kind: 'col' | 'summit'
}
import type { CellBounds } from './cells'

/** A saddle counts for the road when it lies this close to it, a peak when this close (v1 world-chunk.ts) */
export const SADDLE_REACH_M = 80
export const PEAK_REACH_M = 60
/** A building within this of a probe makes the probe built-up (v1 samples the ground at 0, 18 and 36 m to either side) */
export const BUILT_REACH_M = 30
/** A cell's buildings may make probes this far outside its bounds built-up (the tile edge cuts a street) */
const BOUNDS_GROW_M = 40
const GRID_M = 100
const BUILDING_GRID_M = 30

// One index per immutable tile. Linked offsets replace a JS array per
// occupied square. Neighbouring tiles need no index until a route reaches them.
const signGrids = new WeakMap<ArrayLike<number>, { heads: Map<number, number>; next: Int32Array }>()
const gridKey = (x: number, z: number) => x * 73856093 + z * 19349663
function signGrid(pts: ArrayLike<number>) {
  const cached = signGrids.get(pts)
  if (cached) return cached
  const heads = new Map<number, number>()
  const next = new Int32Array(pts.length >> 1)
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const key = gridKey(Math.floor(pts[i] / BUILDING_GRID_M), Math.floor(pts[i + 1] / BUILDING_GRID_M))
    next[i >> 1] = heads.get(key) ?? -1
    heads.set(key, i)
  }
  const grid = { heads, next }
  signGrids.set(pts, grid)
  return grid
}

export interface PeakIn {
  x: number
  z: number
  name: string
  ele: number | null
  cls: 'peak' | 'saddle' | 'volcano'
}

/** What a cell tells about signs: places, peaks and the footprint vertices (flat x, z pairs) of its buildings */
export interface CellSignData {
  bounds: CellBounds
  places: readonly Place[]
  peaks: readonly PeakIn[]
  /** Building outline points and centres, flat [x0, z0, x1, z1, ...] */
  buildingPts: ArrayLike<number>
}

/** The nearest track vertex to a point inside `reach`: a grid over the track's samples */
export class TrackGrid {
  private readonly cells = new Map<number, number[]>()
  private readonly track: Track
  constructor(track: Track) {
    this.track = track
    for (let i = 0; i < track.n; i++) {
      const k = this.key(Math.floor(track.x[i] / GRID_M), Math.floor(track.z[i] / GRID_M))
      const a = this.cells.get(k)
      if (a) a.push(i)
      else this.cells.set(k, [i])
    }
  }
  private key(gx: number, gz: number): number {
    return gx * 73856093 + gz * 19349663
  }
  nearest(x: number, z: number, reach: number): { i: number; d: number } {
    const g = Math.ceil(reach / GRID_M)
    const cx = Math.floor(x / GRID_M)
    const cz = Math.floor(z / GRID_M)
    let best = -1
    let bd = reach
    for (let gx = cx - g; gx <= cx + g; gx++) {
      for (let gz = cz - g; gz <= cz + g; gz++) {
        const a = this.cells.get(this.key(gx, gz))
        if (!a) continue
        for (const i of a) {
          const d = Math.hypot(this.track.x[i] - x, this.track.z[i] - z)
          if (d < bd) {
            bd = d
            best = i
          }
        }
      }
    }
    return { i: best, d: bd }
  }
}

/** Multilingual names ('Passo dello Stelvio - Stilfser Joch'): the first, as the sign on the road has it */
export function signName(name: string): string {
  return name.split(' - ')[0].split(' / ')[0].trim()
}

/** The col and summit signs a track earns from named peaks: saddles within 80 m of the road, peaks within 60 m (v1 world-chunk.ts) */
export function roadPeaksOf(track: Track, peaks: readonly PeakIn[], grid: TrackGrid = new TrackGrid(track)): SignPoint[] {
  const out: SignPoint[] = []
  for (const pk of peaks) {
    if (!pk.name) continue
    const n = grid.nearest(pk.x, pk.z, 200)
    if (n.i < 0) continue
    if (n.d > (pk.cls === 'saddle' ? SADDLE_REACH_M : PEAK_REACH_M)) continue
    out.push({ s: track.s[n.i], name: signName(pk.name), ele: pk.ele, kind: pk.cls === 'saddle' ? 'col' : 'summit' })
  }
  return out
}

const UNKNOWN = 0
const OFF = 1
const ON = 2

export class RouteSigns {
  private readonly grid: TrackGrid
  /** Probe k is at s = k * BUILT_STEP_M */
  private readonly state: Uint8Array
  private readonly px: Float64Array
  private readonly pz: Float64Array
  private readonly places = new Map<string, Place>()
  private readonly peaks = new Map<string, SignPoint>()
  private rev = 0
  private fed = { cells: 0, places: 0, peaks: 0, buildings: 0, nearestPeakM: Infinity, closest: '' }

  readonly track: Track
  constructor(track: Track) {
    this.track = track
    this.grid = new TrackGrid(track)
    const n = Math.floor(track.total / BUILT_STEP_M) + 1
    this.state = new Uint8Array(n)
    this.px = new Float64Array(n)
    this.pz = new Float64Array(n)
    for (let k = 0; k < n; k++) {
      const p = trackAt(track, k * BUILT_STEP_M)
      this.px[k] = p.x
      this.pz[k] = p.z
    }
  }

  /** Changes whenever something the signs depend on changed */
  get version(): number {
    return this.rev
  }

  /** Probes whose built-up state is known (tests) */
  known(): number {
    let n = 0
    for (const v of this.state) if (v !== UNKNOWN) n++
    return n
  }

  /** What the cells fed so far (review): the closest a named peak or saddle came to the road, metres */
  stats() {
    return { ...this.fed, known: this.known(), places: this.places.size }
  }

  addCell(c: CellSignData): void {
    this.fed.cells++
    this.fed.peaks += c.peaks.length
    this.fed.buildings += c.buildingPts.length / 2
    for (const pk of c.peaks) {
      const n = this.grid.nearest(pk.x, pk.z, 3000)
      if (n.d < this.fed.nearestPeakM) {
        this.fed.nearestPeakM = n.d
        this.fed.closest = `${pk.cls} ${pk.name} ${pk.ele ?? '-'}m ${Math.round(n.d)}m off @${n.i >= 0 ? Math.round(this.track.s[n.i]) : '-'}`
      }
    }
    for (const p of c.places) {
      const key = `${p.name}:${Math.round(p.x / 50)}:${Math.round(p.z / 50)}`
      if (!this.places.has(key)) {
        this.places.set(key, p)
        this.rev++
      }
    }
    for (const sp of roadPeaksOf(this.track, c.peaks, this.grid)) {
      const key = `${sp.name}:${Math.round(sp.s / 100)}`
      if (!this.peaks.has(key)) {
        this.peaks.set(key, sp)
        this.rev++
      }
    }
    // Built-up: a hash of the cell's building points, then each probe inside the (grown) bounds looks around itself
    const b = c.bounds
    const pts = c.buildingPts
    let grid: ReturnType<typeof signGrid> | undefined
    let changed = false
    for (let k = 0; k < this.state.length; k++) {
      const x = this.px[k]
      const z = this.pz[k]
      if (x < b.minX - BOUNDS_GROW_M || x > b.maxX + BOUNDS_GROW_M || z < b.minZ - BOUNDS_GROW_M || z > b.maxZ + BOUNDS_GROW_M) continue
      const inside = x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ
      grid ??= signGrid(pts)
      let on = false
      const gx = Math.floor(x / BUILDING_GRID_M)
      const gz = Math.floor(z / BUILDING_GRID_M)
      // The grid is as wide as the reach, so the 3 x 3 neighbourhood holds every point within it
      for (let ax = gx - 1; ax <= gx + 1 && !on; ax++) {
        for (let az = gz - 1; az <= gz + 1 && !on; az++) {
          for (let i = grid.heads.get(gridKey(ax, az)) ?? -1; i >= 0; i = grid.next[i >> 1]) {
            if (Math.hypot(pts[i] - x, pts[i + 1] - z) < BUILT_REACH_M) {
              on = true
              break
            }
          }
        }
      }
      if (on) {
        if (this.state[k] !== ON) {
          this.state[k] = ON
          changed = true
        }
      } else if (inside && this.state[k] === UNKNOWN) {
        this.state[k] = OFF
        changed = true
      }
    }
    if (changed) this.rev++
  }

  /** Built-up stretches of the probes known so far */
  runs(): BuiltRun[] {
    const flags: boolean[] = []
    for (let k = 0; k < this.state.length; k++) flags.push(this.state[k] === ON)
    return builtRuns(flags)
  }

  /**
   * Entry and exit signs for the named built-up stretches, on the verge of `side` (1 right, -1 left). A run that starts or ends
   * at a probe nobody has read yet (the next cell is not loaded) gets no sign there: a sign is only ever placed where the road
   * really changes, never where the data stops
   */
  signs(side: 1 | -1): TownSign[] {
    const out: TownSign[] = []
    const probe = (s: number) => this.state[Math.max(0, Math.min(this.state.length - 1, Math.round(s / BUILT_STEP_M)))]
    for (const sg of townSigns(this.track, this.runs(), [...this.places.values()], side)) {
      const next = sg.kind === 'entry' ? sg.s - BUILT_STEP_M : sg.s + BUILT_STEP_M
      if (probe(next) === UNKNOWN) continue
      // The gap-closing joins may have swallowed unread probes inside the run: the run's own edge is what matters
      out.push(sg)
    }
    return out
  }

  /** Town entries (the HUD names a town as the rider passes the sign) */
  entries(): Array<{ s: number; name: string }> {
    return this.signs(1).filter((x) => x.kind === 'entry').map((x) => ({ s: x.s, name: x.name })).sort((a, b) => a.s - b.s)
  }

  roadPeaks(): SignPoint[] {
    return [...this.peaks.values()]
  }
}

/** Flat building points for CellSignData: every ring vertex of every footprint */
export function buildingPoints(buildings: ReadonlyArray<{ ring: ReadonlyArray<readonly [number, number]> }>): Float64Array {
  let n = 0
  for (const b of buildings) n += b.ring.length
  const out = new Float64Array(n * 2)
  let i = 0
  for (const b of buildings) {
    for (const p of b.ring) {
      out[i++] = p[0]
      out[i++] = p[1]
    }
  }
  return out
}

/** v1's town chip: the name of a town for CHIP_S after the rider passes its entry sign; a jump over a long stretch (a seek) shows none */
export const CHIP_S = 4
export const CHIP_MAX_STEP_M = 100

export class TownChip {
  private last = -1
  private clock = 0
  private name: string | null = null
  private until = 0

  update(s: number, dt: number, entries: ReadonlyArray<{ s: number; name: string }>): string | null {
    this.clock += dt
    if (this.last >= 0 && s > this.last && s - this.last < CHIP_MAX_STEP_M) {
      for (const e of entries) {
        if (this.last < e.s && s >= e.s) {
          this.name = e.name
          this.until = this.clock + CHIP_S
        }
      }
    }
    this.last = s
    if (this.name && this.clock > this.until) this.name = null
    return this.name
  }
}

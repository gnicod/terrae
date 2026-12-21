// The corridor terrain: ONE triangulated mesh, so the ground can never fold over the road.
//
// Lesson from the style study (founder, on a phone): a regular grid plus a separate road-side
// strip folded at hairpins and covered the road. Here instead:
// - a coarse grid (40 m near the road, 90 m out to 1.5 km) with every point near the road removed
// - rows of corridor points across the road at fixed offsets (the centre line, the edge at
//   3.6 m, then 5, 7, 10, 14, 20, 28, 40 m on each side)
// - a corridor point closer to another part of the route than to its own row is dropped:
//   that is exactly the inside of a hairpin, where the rows of the two legs would cross
// - one Delaunay triangulation of all of it (delaunator)
// - heights from the DEM, pulled toward the smoothed road height within 6..20 m
// - a last check walks the road and lowers any vertex that would still put ground above it

import Delaunator from 'delaunator'
import { tangentAt, trackAt, type Track } from './route-track'
import type { DistanceField, RouteIndex } from './route-index'
import type { SideRoad } from './side-roads'
import type { RoadGround } from './side-road-ground'
import { stretchAt, type Stretch } from './structures'
import { carveDepth, inBody, segPoints, ShoreIndex, type StillWater } from './water'
import { pause, runSync, wait, type Steps } from './steps'

/** The ground stays at least this far under a bridge deck */
export const BRIDGE_GAP_M = 3.5

/** Offsets of the corridor rows from the centre line, metres, on each side */
export const CORRIDOR_OFFSETS = [3.6, 5, 7, 10, 14, 20, 28, 40] as const
/** Offsets from this one on are laid every second row (they need less detail) */
const SPARSE_FROM_M = 14
/** Spacing of the corridor rows along the road, metres */
export const CORRIDOR_ROW_M = 10
/** Grid points closer than this to the road are removed (the corridor rows own that band) */
export const GRID_CLEAR_M = 46
/** Fine grid spacing and its reach; coarse spacing and the corridor's outer edge */
export const GRID_NEAR_STEP_M = 40
export const GRID_NEAR_M = 600
export const GRID_FAR_STEP_M = 90
export const CORRIDOR_HALF_WIDTH_M = 1500
/** Ground is at road height inside FLAT_IN, back to the DEM at FLAT_OUT */
export const FLAT_IN_M = 8
export const FLAT_OUT_M = 20
/**
 * The blend to the DEM reaches farther where the DEM is far above or below the road, so the
 * bank beside the road stays under about 37° (founder, 2026-10-07: "terrain around the road is
 * sometimes elevated": a 15 m rise over the old 14 m blend stood as a wall at the verge); up to
 * the corridor's last row, short of the grid
 */
export const FLAT_MAX_M = 44
export const FLAT_RUN_PER_M = 1.3
/** The flattened ground sits this far under the road surface */
export const ROAD_SINK_M = 0.2
/** Past this far from our centre line (our asphalt and shoulder) a held side road's ground wins over our bench */
export const SIDE_OVER_BENCH_M = 4.5
/** Over a tunnel the hill covers the vault (6 m over the road) by this much */
export const TUNNEL_COVER_M = 2
export const TUNNEL_VAULT_M = 6
/** The cover stands full over the tube out to this far from the centre line, then meets the DEM by TUNNEL_BLEND_M */
export const TUNNEL_FULL_M = 7
export const TUNNEL_BLEND_M = 22
/**
 * A portal's face (structures-scene addPortal: a 6 m opening, 2.5 m of stone above it and a 0.6 m
 * coping) tops out this high over the road, PORTAL_HALF_M either side of the centre line
 */
export const PORTAL_TOP_M = 9.1
export const PORTAL_HALF_M = 7.9
/** The hill meets the portal face: raised to its top over the tube this far in from the face... */
export const PORTAL_REACH_M = 12
/** ...and beside the face's edges this far out in front of it */
export const PORTAL_FRONT_M = 4
/** Lateral offsets of the denser grid around a portal (outside the road's cut) */
export const PORTAL_GRID_OFFSETS = [4.8, 5.8, 7, 8.5, 10.5, 13, 16, 20, 25]
/** Terrain triangles this far in from a portal face and this far out in front of it can be left out (the mouth) */
export const MOUTH_IN_M = 4
export const MOUTH_OUT_M = 3

/**
 * The ground around a tunnel portal (founder, 2026-10-08: an exit portal stood proud of the
 * slope): within PORTAL_REACH_M of a portal along our road, the ground rises to the portal's top
 * over the tube and beside the road's cut (not in it), fading out past the face's edges. `h` is
 * the ground height there, `sAt` and `d` the point's place along and distance from our road
 */
export function portalGround(h: number, sAt: number, d: number, roadY: number, stretches: readonly Stretch[]): number {
  for (const st of stretches) {
    if (st.kind !== 'tunnel') continue
    for (const [end, out] of [[st.s0, -1], [st.s1, 1]] as const) {
      const along = (sAt - end) * out
      if (along <= -PORTAL_REACH_M || along >= PORTAL_REACH_M) continue
      const top = roadY + PORTAL_TOP_M
      if (h >= top) continue
      // Inside: over the tube, full; outside: beside the cut, fading away from the face
      // Out in front only flanking the face (a long raised cut in front made thin spikes of ground
      // over the road): the hill meets the face's edges, the road's cut stays a cut
      const wAlong = along <= 0 ? 1 : 1 - smoothstep(0.5, PORTAL_FRONT_M, along)
      const wLat = along <= 0 ? 1 - smoothstep(PORTAL_HALF_M + 4, PORTAL_HALF_M + 12, d) : smoothstep(PORTAL_HALF_M - 1.5, PORTAL_HALF_M + 0.5, d) * (1 - smoothstep(PORTAL_HALF_M + 4, PORTAL_HALF_M + 12, d))
      h += (top - h) * wAlong * wLat
    }
  }
  return h
}

export interface CorridorPoint {
  x: number
  z: number
  /** Track sample index of the row */
  row: number
  /** Signed offset from the centre line (left negative), metres */
  offset: number
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * Ground height at `d` metres from the road: the road height (less the sink) inside
 * FLAT_IN, the DEM from FLAT_OUT, or farther for a big height difference (FLAT_RUN_PER_M of
 * blend per metre of rise, up to FLAT_MAX_M), a smoothstep between
 */
export function flattenHeight(demH: number, roadH: number, d: number, inner = FLAT_IN_M, outer = FLAT_OUT_M, sink = ROAD_SINK_M): number {
  const reach = Math.min(FLAT_MAX_M, Math.max(outer, inner + Math.abs(demH - (roadH - sink)) * FLAT_RUN_PER_M))
  if (!(d < reach)) return demH
  const t = smoothstep(inner, reach, d)
  return roadH - sink + (demH - (roadH - sink)) * t
}

/**
 * Mountain road benches (realism roadmap K1): where the DEM stands well above the road the
 * hillside is cut back as a steep face (BENCH_CUT_DEG) from a ditch beyond the shoulder, and
 * where it falls well below, the road sits on a steep fill or retaining wall (BENCH_FILL_DEG);
 * the terrain shading turns such slopes to rock. Small differences keep flattenHeight's soft
 * bank (founder, 2026-10-07: no green walls at the verge); the bench fades in between
 * BENCH_FROM_M and BENCH_FULL_M of height difference
 */
export const BENCH_CUT_DEG = 60
export const BENCH_FILL_DEG = 72
export const BENCH_CUT_IN_M = 5.6
export const BENCH_FILL_IN_M = 5.0
export const BENCH_FROM_M = 3
export const BENCH_FULL_M = 6
export function benchHeight(demH: number, roadH: number, d: number, sink = ROAD_SINK_M): number {
  const soft = flattenHeight(demH, roadH, d, FLAT_IN_M, FLAT_OUT_M, sink)
  const base = roadH - sink
  const rise = demH - base
  const a = Math.abs(rise)
  if (a < BENCH_FROM_M) return soft
  const k = smoothstep(BENCH_FROM_M, BENCH_FULL_M, a)
  const cut = rise > 0
  const inner = cut ? BENCH_CUT_IN_M : BENCH_FILL_IN_M
  const run = a / Math.tan(((cut ? BENCH_CUT_DEG : BENCH_FILL_DEG) * Math.PI) / 180)
  let hard: number
  if (d <= inner) hard = base
  else if (d >= inner + run) hard = demH
  else hard = base + rise * ((d - inner) / run)
  return soft + (hard - soft) * k
}

/**
 * Rows of points across the road every `rowM` metres: the centre line, then CORRIDOR_OFFSETS
 * on both sides. A point is kept only if its own row is (about) the nearest part of the route:
 * otherwise another part of the road is closer, which is the inside of a hairpin or of a bend
 * tighter than the offset, and the point would fold the ground over that other leg
 */
export function corridorPoints(track: Track, index: RouteIndex, rowM = CORRIDOR_ROW_M, skipRow?: (s: number) => boolean, keep?: (x: number, z: number) => boolean): CorridorPoint[] {
  return runSync(corridorPointsSteps(track, index, rowM, skipRow, keep))
}

/** corridorPoints in steps (a yield every few hundred rows) */
export function* corridorPointsSteps(track: Track, index: RouteIndex, rowM = CORRIDOR_ROW_M, skipRow?: (s: number) => boolean, keep?: (x: number, z: number) => boolean): Steps<CorridorPoint[]> {
  const out: CorridorPoint[] = []
  const step = track.s[1] - track.s[0]
  const every = Math.max(1, Math.round(rowM / step))
  let r = 0
  for (let i = 0; i < track.n; i += every, r++) {
    if (pause(r, 400)) yield
    if (skipRow && skipRow(track.s[i])) continue
    // A chunk's build: only rows in its region (the parity above stays the route's own)
    if (keep && !keep(track.x[i], track.z[i])) continue
    const [tx, tz] = tangentAt(track, track.s[i])
    // Left normal (x right = east, z = south): rotate the tangent by +90° in the x-z plane
    const nx = tz
    const nz = -tx
    out.push({ x: track.x[i], z: track.z[i], row: i, offset: 0 })
    for (const side of [-1, 1]) {
      for (const o of CORRIDOR_OFFSETS) {
        if (o >= SPARSE_FROM_M && r % 2 === 1) continue
        const x = track.x[i] + nx * o * side
        const z = track.z[i] + nz * o * side
        if (keep && !keep(x, z)) continue
        if (!ownRowIsNearest(index, x, z, o)) continue
        out.push({ x, z, row: i, offset: o * side })
      }
    }
  }
  return out
}

/** True when nothing on the route is clearly closer to (x, z) than `offset` (its own row's distance) */
export function ownRowIsNearest(index: RouteIndex, x: number, z: number, offset: number): boolean {
  const tol = 0.25 + offset * 0.04
  const near = index.distanceToLine(x, z, offset + 1)
  return !(near.d < offset - tol)
}

/** Grid steps for a terrain density (detail levels: 1 on Low, more points per area above): near, far, metres */
export function gridSteps(density = 1): [number, number] {
  const k = Math.sqrt(Math.max(1, density))
  return [Math.round(GRID_NEAR_STEP_M / k), Math.max(60, Math.round(GRID_FAR_STEP_M / k))]
}

/**
 * The coarse grid: every GRID_NEAR_STEP_M within GRID_NEAR_M of the road, every
 * GRID_FAR_STEP_M out to `halfWidth`, none within GRID_CLEAR_M (exact, from the index);
 * a terrain `density` above 1 tightens both steps (gridSteps)
 */
export function gridPoints(field: DistanceField, index: RouteIndex, halfWidth = CORRIDOR_HALF_WIDTH_M, density = 1, region?: GridRegion): Array<[number, number]> {
  return runSync(gridPointsSteps(field, index, halfWidth, density, region))
}

/** gridPoints in steps (a yield every few grid lines) */
export function* gridPointsSteps(field: DistanceField, index: RouteIndex, halfWidth = CORRIDOR_HALF_WIDTH_M, density = 1, region?: GridRegion): Steps<Array<[number, number]>> {
  const out: Array<[number, number]> = []
  const fb = field.bounds
  const b = region ? { minX: Math.max(fb.minX, region.bounds.minX), minZ: Math.max(fb.minZ, region.bounds.minZ), maxX: Math.min(fb.maxX, region.bounds.maxX), maxZ: Math.min(fb.maxZ, region.bounds.maxZ) } : fb
  function* add(step: number, from: number, to: number): Steps<void> {
    const x0 = Math.ceil(b.minX / step) * step
    const z0 = Math.ceil(b.minZ / step) * step
    let line = 0
    for (let z = z0; z <= b.maxZ; z += step) {
      if (pause(++line, 6)) yield
      for (let x = x0; x <= b.maxX; x += step) {
        if (region && !region.has(x, z)) continue
        const d = field.at(x, z)
        if (!(d >= from && d < to)) continue
        if (d < GRID_CLEAR_M + 2 * field.cell && index.nearest(x, z, GRID_CLEAR_M).i >= 0) continue
        // Chunked builds: a fixed sub-metre nudge per grid point breaks the grid's co-circular
        // squares, so the triangulation is the same in two chunks that share these points
        if (region) out.push([x + gridJitter(x, z, 0), z + gridJitter(x, z, 1)])
        else out.push([x, z])
      }
    }
  }
  const [nearStep, farStep] = gridSteps(density)
  yield* add(nearStep, 0, GRID_NEAR_M)
  yield* add(farStep, GRID_NEAR_M, halfWidth)
  return out
}

/** A chunk's region for the grid: its grown ground and that ground's box */
export interface GridRegion {
  has(x: number, z: number): boolean
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
}

/** A stable nudge in [-0.6, 0.6] m for a grid point (the same in every build) */
export function gridJitter(x: number, z: number, axis: 0 | 1): number {
  const h = Math.sin(x * 12.9898 + z * 78.233 + axis * 37.719) * 43758.5453
  return (h - Math.floor(h) - 0.5) * 1.2
}

/**
 * A chunk's part of the corridor (chunk-plan.ts): the points of its grown region are
 * triangulated, the triangles it owns are kept, and normals come from every triangle around a
 * vertex, so two chunks meeting along a join share their vertices, heights and normals there
 */
export interface TerrainRegion extends GridRegion {
  /** The chunk's own ground (the triangle's centroid decides) */
  owns(x: number, z: number): boolean
}

export interface TerrainMesh {
  /** x, y, z per vertex (y = metres above the origin altitude) */
  positions: Float32Array
  indices: Uint32Array
  /** Distance of each vertex to the road (exact under 60 m, approximate beyond) */
  roadDist: Float32Array
  /** Vertex normals (chunked builds: over every triangle around the vertex, kept or not) */
  normals?: Float32Array
  /** Chunked builds: the whole triangulation of the grown region (heights for the chunk's own build, near its edge) */
  full?: { positions: Float32Array; indices: Uint32Array }
}

export interface TerrainInput {
  track: Track
  index: RouteIndex
  field: DistanceField
  /** DEM height at a local point (metres above the origin altitude), null when unknown */
  demAt: (x: number, z: number) => number | null
  halfWidth?: number
  rowM?: number
  /** Terrain density (detail levels): more grid points per area, 1 = the Low mesh */
  density?: number
  /** Side-road bridge decks: the ground stays under them (side roads themselves are painted, road-paint.ts) */
  bridges?: SideRoad[]
  /** Junction mouths, roundabouts and deck ends: extra points and their heights (junction-ground.ts) */
  pads?: GroundPads
  /** Painted side roads' ground: points on them at their profile's height, and the bank beside them (side-road-ground.ts) */
  roadGround?: Pick<RoadGround, 'points' | 'heights' | 'adjust' | 'weight'>
  /** Our route's bridges and tunnels: no flattening there (the valley stays under a deck, the hill over a tunnel) */
  stretches?: Stretch[]
  /** Still water (lakes, the sea): the ground is carved under its level, the shore meets it cleanly */
  water?: Array<Pick<StillWater, 'pieces' | 'shore' | 'level' | 'minX' | 'minZ' | 'maxX' | 'maxZ'>>
  /** No corridor row here: a later pass merged onto an earlier one (route-legs.ts), whose rows serve both */
  skipRow?: (s: number) => boolean
  /** A chunk's build: its region (chunk-plan.ts) */
  region?: TerrainRegion
  /** The triangulation (a worker in the browser; delaunator here by default) */
  triangulate?: (coords: Float64Array) => Uint32Array | Promise<Uint32Array>
  /** Skip the final covered-points count (it costs a second walk of the road) */
  noCount?: boolean
}

/** Extra terrain points with their own heights, where the ground must meet something exactly */
export interface GroundPads {
  points: Array<[number, number]>
  /** Our corridor point (offset: left of travel positive) is replaced by pad points here */
  dropCorridor: (x: number, z: number, offset: number, s: number) => boolean
  /**
   * Final height of a vertex (after the road flattening and the water); `pad`: its index in
   * `points`, -1 for any other vertex; `onSide`: how much a held side road's profile owns the
   * ground there (side-road-ground.ts), 0 when none
   */
  adjust: (x: number, z: number, h: number, pad: number, onSide?: number) => number
  /** Our road's clearance check leaves this point out (offset: left of travel positive) */
  skipClearance: (s: number, offset: number) => boolean
}

/**
 * The corridor terrain mesh: corridor rows + coarse grid, triangulated once, heights from
 * the DEM flattened toward the road, long or outside triangles dropped, then the road
 * clearance pass. Pure (no three.js)
 */
export function buildTerrainMesh(input: TerrainInput): TerrainMesh {
  return runSync(buildTerrainMeshSteps(input))
}

/** buildTerrainMesh in small steps (it yields every few hundred points), for the streaming world */
export function* buildTerrainMeshSteps({ track, index, field, demAt, halfWidth = CORRIDOR_HALF_WIDTH_M, rowM = CORRIDOR_ROW_M, density = 1, bridges = [], pads, roadGround, stretches = [], water = [], skipRow, region, triangulate, noCount }: TerrainInput): Steps<TerrainMesh> {
  const has = region ? (x: number, z: number) => region.has(x, z) : undefined
  const corridor = (yield* corridorPointsSteps(track, index, rowM, skipRow, has)).filter((p) => !pads || p.offset === 0 || !pads.dropCorridor(p.x, p.z, p.offset, track.s[p.row]))
  yield
  const grid = yield* gridPointsSteps(field, index, halfWidth, density, region)
  yield
  // Shorelines go into the triangulation, so the water's edge is a clean line
  // (the real shore only: a lake's tile cuts are open water)
  const bodies = water.map((w) => ({ ...w, idx: new ShoreIndex(w.shore) }))
  const shore: Array<[number, number]> = []
  for (const w of bodies) for (const p of segPoints(w.shore, 12)) if ((!has || has(p[0], p[1])) && field.at(p[0], p[1]) < halfWidth && index.distanceToLine(p[0], p[1], 8).d >= 6) shore.push(p)
  const padPts = pads ? (has ? pads.points.map((p, i) => [p, i] as const).filter(([p]) => has(p[0], p[1])) : pads.points.map((p, i) => [p, i] as const)) : []
  // Around our tunnels' portals a denser grid: on a cliff the sparse one made thin spikes of
  // ground in the cut in front of the opening (malaval km 14.69)
  const portalPts: Array<[number, number]> = []
  for (const st of stretches) {
    if (st.kind !== 'tunnel') continue
    for (const [end, out] of [[st.s0, -1], [st.s1, 1]] as const) {
      for (let a = -PORTAL_REACH_M; a <= PORTAL_REACH_M + 6; a += 2) {
        // Off the corridor rows by a little: no point twice in the triangulation
        const sAt = end + a * out + 0.37
        if (sAt < 0 || sAt > track.total) continue
        const c = trackAt(track, sAt)
        const [tx, tz] = tangentAt(track, sAt)
        for (const l of PORTAL_GRID_OFFSETS) {
          for (const side of [-1, 1]) {
            const x = c.x - tz * l * side
            const z = c.z + tx * l * side
            if (!has || has(x, z)) portalPts.push([x, z])
          }
        }
      }
    }
  }
  const roadPts = roadGround ? roadGround.points.map((p, i) => [p, i] as const).filter(([p]) => (!has || has(p[0], p[1])) && field.at(p[0], p[1]) < halfWidth) : []
  const pts: Array<[number, number]> = [...corridor.map((p) => [p.x, p.z] as [number, number]), ...padPts.map(([p]) => p), ...roadPts.map(([p]) => p), ...grid, ...shore, ...portalPts]
  const pad0 = corridor.length
  const pad1 = pad0 + padPts.length
  const road1 = pad1 + roadPts.length
  const count = pts.length
  const coords = new Float64Array(count * 2)
  for (let k = 0; k < count; k++) {
    coords[2 * k] = pts[k][0]
    coords[2 * k + 1] = pts[k][1]
  }
  // The triangulation can run while the heights are worked out (a worker in the browser)
  const triP = triangulate ? triangulate(coords.slice()) : null
  const positions = new Float32Array(count * 3)
  const roadDist = new Float32Array(count)
  for (let k = 0; k < count; k++) {
    if (pause(k, 96)) yield
    const x = coords[2 * k]
    const z = coords[2 * k + 1]
    const near = index.distanceToLine(x, z, FLAT_MAX_M + 4)
    const rawH = demAt(x, z)
    // Painted side roads: the ground on them is their profile, and beside them it eases to it
    const dem = k >= pad1 && k < road1 ? roadGround!.heights[roadPts[k - pad1][1]] : rawH !== null && roadGround ? roadGround.adjust(x, z, rawH) : rawH
    const nearH = near.i >= 0 ? track.y[near.i] : null
    // No DEM (a tile that failed): the nearest road height, or the field's flat fallback
    const base = dem ?? nearH ?? fallbackHeight(track, index, x, z)
    positions[3 * k] = x
    positions[3 * k + 2] = z
    const structure = near.i >= 0 && stretches.length > 0 ? stretchAt(stretches, track.s[near.i], undefined, 1) : null
    let h = near.i >= 0 && !structure ? benchHeight(base, track.y[near.i], near.d) : base
    // Under a held side road (and its bank) its profile wins over our road's bank and bench: the
    // profile is level with our road out to the mouth already, and climbs no steeper than its cap
    // from there (our bench under it made a 30-40% ramp up to the road's own ground)
    if (roadGround && near.i >= 0 && !structure && near.d > SIDE_OVER_BENCH_M && dem !== null) {
      const w = k >= pad1 && k < road1 ? 1 : roadGround.weight(x, z)
      if (w > 0) h += (base - h) * w
    }
    if (structure && structure.kind === 'tunnel') {
      // The hill always covers the tube (founder, 2026-10-07: tunnels showed as a tube on the
      // hillside where the DEM sits below the vault); it meets the DEM again a little way out
      const top = track.y[near.i] + TUNNEL_VAULT_M + TUNNEL_COVER_M
      if (h < top) h = top + (h - top) * smoothstep(TUNNEL_FULL_M, TUNNEL_BLEND_M, near.d)
    }
    // Around a portal (inside the tube or out in front of it) the hill meets the face
    if (near.i >= 0 && stretches.length > 0 && (!structure || structure.kind === 'tunnel')) h = portalGround(h, track.s[near.i], near.d, track.y[near.i], stretches)
    if (structure && structure.kind === 'bridge') {
      // Something passes under a bridge: the ground stays at least BRIDGE_GAP_M under the deck
      // (a 13 m DEM often flattens a river channel to the deck), tapering at the abutments
      const sAt = track.s[near.i]
      const ends = Math.min(sAt - structure.s0, structure.s1 - sAt)
      const w = smoothstep(0, 6, ends) * (1 - smoothstep(10, 22, near.d))
      h = Math.min(h, h + (track.y[near.i] - BRIDGE_GAP_M - h) * w)
    }
    // Inside still water the ground is carved under its one level (the shore points sit just
    // under the surface, so a triangle spanning a bay stays under water and the waterline falls
    // cleanly between the shore and the first point inland); just outside, it stays above.
    // Our road's own strip is never carved (a quay inside the outline)
    const wet = bodies.find((w) => inBody(w, x, z))
    if (wet) {
      const ds = wet.idx.dist(x, z, 40)
      if (!(near.i >= 0 && near.d < 6)) h = ds < 0.5 ? Math.min(h, wet.level - 0.12) : Math.min(h, wet.level - carveDepth(ds))
    } else {
      for (const w of bodies) {
        if (x < w.idx.minX - 12 || x > w.idx.maxX + 12 || z < w.idx.minZ - 12 || z > w.idx.maxZ + 12) continue
        const ds = w.idx.dist(x, z, 12)
        if (ds < 0.5) h = w.level - 0.12
        else if (ds < 8) h = Math.max(h, w.level + 0.12 + ds * 0.02)
      }
    }
    if (pads) h = pads.adjust(x, z, h, k >= pad0 && k < pad1 ? padPts[k - pad0][1] : -1, roadGround ? (k >= pad1 && k < road1 ? 1 : roadGround.weight(x, z)) : 0)
    positions[3 * k + 1] = h
    roadDist[k] = near.i >= 0 ? near.d : field.at(x, z)
  }
  const tri = triP ? yield* wait(triP) : new Delaunator(coords).triangles
  yield
  const keep: number[] = []
  const maxEdge = GRID_FAR_STEP_M * 2.4
  const mouthEnds = stretches.filter((st) => st.kind === 'tunnel').flatMap((st) => [[st.s0, -1], [st.s1, 1]] as Array<[number, number]>)
  const mouth = mouthEnds.length ? (x: number, z: number, ha: number, hb: number, hc: number) => {
    if (Math.max(ha, hb, hc) - Math.min(ha, hb, hc) < 2.5) return false
    const near = index.distanceToLine(x, z, PORTAL_HALF_M + 1)
    if (near.i < 0 || near.d > PORTAL_HALF_M) return false
    return mouthEnds.some(([end, out]) => {
      const along = (track.s[near.i] - end) * out
      return along > -MOUTH_IN_M && along < MOUTH_OUT_M
    })
  } : null
  for (let t = 0; t < tri.length; t += 3) {
    if (pause(t, 6000)) yield
    const a = tri[t]
    const b = tri[t + 1]
    const c = tri[t + 2]
    const ax = coords[2 * a], az = coords[2 * a + 1]
    const bx = coords[2 * b], bz = coords[2 * b + 1]
    const cx = coords[2 * c], cz = coords[2 * c + 1]
    const e = Math.max(Math.hypot(ax - bx, az - bz), Math.hypot(bx - cx, bz - cz), Math.hypot(cx - ax, cz - az))
    if (e > maxEdge) continue
    if (field.at((ax + bx + cx) / 3, (az + bz + cz) / 3) > halfWidth + 40) continue
    // A tunnel's mouth: the ground cannot fold over the opening (a heightfield), so the steep
    // triangles from the road in front up to the hill over the tube are left out; the portal's
    // stone face and its cap hide the gap
    if (mouth && mouth((ax + bx + cx) / 3, (az + bz + cz) / 3, positions[3 * a + 1], positions[3 * b + 1], positions[3 * c + 1])) continue
    // Front faces up: the face normal (b-a)x(c-a) must point to +y
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
    if (ny >= 0) keep.push(a, b, c)
    else keep.push(a, c, b)
  }
  const indices = Uint32Array.from(keep)
  yield
  // In a tunnel the hill stays over the road: no clearance digging there
  const tunnels = stretches.filter((st) => st.kind === 'tunnel')
  const inTunnel = tunnels.length ? (sAt: number) => stretchAt(tunnels, sAt, 'tunnel', 2) !== null : undefined
  // A chunk walks only the road in its region (the same walk its neighbour does near the join)
  const step = track.s[1] - track.s[0]
  const outside = has ? (sAt: number) => { const i = Math.min(track.n - 1, Math.round(sAt / step)); return !has(track.x[i], track.z[i]) } : undefined
  const skipS = inTunnel && outside ? (sAt: number) => outside(sAt) || inTunnel(sAt) : inTunnel ?? outside
  yield* enforceRoadClearanceSteps(positions, indices, track, { skip: skipS, skipAt: pads?.skipClearance, noCount: noCount || !!region }, bridges.filter((r) => !has || has(r.track.x[0], r.track.z[0]) || has(r.track.x[r.track.n - 1], r.track.z[r.track.n - 1])))
  if (!region) return { positions, indices, roadDist }
  yield
  // Normals from every triangle around each vertex (area-weighted, as three.js computes them),
  // then only the owned triangles, on only the vertices they use
  const nrm = new Float32Array(count * 3)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    // (c - b) x (a - b), the order three.js uses
    const ux = positions[3 * c] - positions[3 * b], uy = positions[3 * c + 1] - positions[3 * b + 1], uz = positions[3 * c + 2] - positions[3 * b + 2]
    const vx = positions[3 * a] - positions[3 * b], vy = positions[3 * a + 1] - positions[3 * b + 1], vz = positions[3 * a + 2] - positions[3 * b + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const v of [a, b, c]) {
      nrm[3 * v] += nx
      nrm[3 * v + 1] += ny
      nrm[3 * v + 2] += nz
    }
  }
  yield
  const remap = new Int32Array(count).fill(-1)
  const own: number[] = []
  let used = 0
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    if (!region.owns((coords[2 * a] + coords[2 * b] + coords[2 * c]) / 3, (coords[2 * a + 1] + coords[2 * b + 1] + coords[2 * c + 1]) / 3)) continue
    for (const v of [a, b, c]) {
      if (remap[v] < 0) remap[v] = used++
      own.push(remap[v])
    }
  }
  const P = new Float32Array(used * 3)
  const N = new Float32Array(used * 3)
  const D = new Float32Array(used)
  for (let v = 0; v < count; v++) {
    const q = remap[v]
    if (q < 0) continue
    P[3 * q] = positions[3 * v]
    P[3 * q + 1] = positions[3 * v + 1]
    P[3 * q + 2] = positions[3 * v + 2]
    const l = Math.hypot(nrm[3 * v], nrm[3 * v + 1], nrm[3 * v + 2]) || 1
    N[3 * q] = nrm[3 * v] / l
    N[3 * q + 1] = nrm[3 * v + 1] / l
    N[3 * q + 2] = nrm[3 * v + 2] / l
    D[q] = roadDist[v]
  }
  return { positions: P, indices: Uint32Array.from(own), roadDist: D, normals: N, full: { positions, indices } }
}

/** Nearest road height for a point far from any DEM: the closest sample over the whole track */
function fallbackHeight(track: Track, index: RouteIndex, x: number, z: number): number {
  const near = index.nearest(x, z, 2000)
  if (near.i >= 0) return track.y[near.i]
  let best = Infinity
  let h = 0
  for (let i = 0; i < track.n; i += 25) {
    const d = Math.hypot(track.x[i] - x, track.z[i] - z)
    if (d < best) {
      best = d
      h = track.y[i]
    }
  }
  return h
}

/** A grid of triangles by bounding box, for "which triangle is under this point" */
export class TriangleGrid {
  private readonly cells = new Map<number, number[]>()
  private readonly cell: number
  private readonly positions: Float32Array
  private readonly indices: Uint32Array

  constructor(positions: Float32Array, indices: Uint32Array, cell = 24, deferred = false) {
    this.positions = positions
    this.indices = indices
    this.cell = cell
    if (!deferred) runSync(this.fillSteps())
  }

  /** A grid filled in steps (a yield every few thousand triangles), for the streaming world */
  static *buildSteps(positions: Float32Array, indices: Uint32Array, cell = 24): Steps<TriangleGrid> {
    const g = new TriangleGrid(positions, indices, cell, true)
    yield* g.fillSteps()
    return g
  }

  private *fillSteps(): Steps<void> {
    const { positions, indices, cell } = this
    for (let t = 0; t < indices.length; t += 3) {
      if (pause(t, 3072)) yield
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
      for (let q = 0; q < 3; q++) {
        const v = indices[t + q]
        const x = positions[3 * v]
        const z = positions[3 * v + 2]
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (z < minZ) minZ = z
        if (z > maxZ) maxZ = z
      }
      const x0 = Math.floor(minX / cell), x1 = Math.floor(maxX / cell)
      const z0 = Math.floor(minZ / cell), z1 = Math.floor(maxZ / cell)
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = this.key(gx, gz)
          let a = this.cells.get(k)
          if (!a) this.cells.set(k, (a = []))
          a.push(t)
        }
      }
    }
  }

  private key(cx: number, cz: number) {
    return (cx + 32768) * 65536 + (cz + 32768)
  }

  /** The triangle (index offset into `indices`) under (x, z) and its barycentric weights */
  locate(x: number, z: number): { t: number; w: [number, number, number] } | null {
    const arr = this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell)))
    if (!arr) return null
    const p = this.positions
    const I = this.indices
    for (let q = 0; q < arr.length; q++) {
      const t = arr[q]
      const a = I[t], b = I[t + 1], c = I[t + 2]
      const ax = p[3 * a], az = p[3 * a + 2]
      const bx = p[3 * b], bz = p[3 * b + 2]
      const cx = p[3 * c], cz = p[3 * c + 2]
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
      if (Math.abs(det) < 1e-9) continue
      const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det
      const w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det
      const w2 = 1 - w0 - w1
      if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6) return { t, w: [w0, w1, w2] }
    }
    return null
  }

  /** Mesh height at (x, z), null off the mesh */
  heightAt(x: number, z: number): number | null {
    const hit = this.locate(x, z)
    if (!hit) return null
    const I = this.indices
    const p = this.positions
    return hit.w[0] * p[3 * I[hit.t] + 1] + hit.w[1] * p[3 * I[hit.t + 1] + 1] + hit.w[2] * p[3 * I[hit.t + 2] + 1]
  }
}

/** Points across the road the clearance pass checks: centre, wheel tracks, edges, shoulders */
export const CLEARANCE_OFFSETS = [-3.9, -3, -2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25, 3, 3.9]

/**
 * Walk the road every `step` metres at CLEARANCE_OFFSETS; wherever the ground would be less
 * than `margin` under the road surface, lower that triangle's vertices by the excess.
 * Repeats until clean (at most `passes`). Returns how many road points are still covered
 * (0 is the contract; the unit tests hold it to that)
 */
export function enforceRoadClearance(positions: Float32Array, indices: Uint32Array, track: Track, opts: { step?: number; margin?: number; passes?: number; skip?: (s: number) => boolean; skipAt?: (s: number, offset: number) => boolean } = {}, bridges: SideRoad[] = []): number {
  return runSync(enforceRoadClearanceSteps(positions, indices, track, opts, bridges))
}

/** enforceRoadClearance in steps (yields every few hundred road points); `noCount` skips the final count (returns -1) */
export function* enforceRoadClearanceSteps(positions: Float32Array, indices: Uint32Array, track: Track, { step = 2, margin = 0.1, passes = 4, skip, skipAt, noCount }: { step?: number; margin?: number; passes?: number; skip?: (s: number) => boolean; skipAt?: (s: number, offset: number) => boolean; noCount?: boolean } = {}, bridges: SideRoad[] = []): Steps<number> {
  const grid = new TriangleGrid(positions, indices)
  yield
  let left = 0
  for (let pass = 0; pass < passes; pass++) {
    left = 0
    let n = 0
    for (const v of allRoadPoints(track, bridges, step, skip, skipAt)) {
      if (pause(++n, 1500)) yield
      const hit = grid.locate(v.x, v.z)
      if (!hit) continue
      const I = indices
      const h = hit.w[0] * positions[3 * I[hit.t] + 1] + hit.w[1] * positions[3 * I[hit.t + 1] + 1] + hit.w[2] * positions[3 * I[hit.t + 2] + 1]
      const excess = h - (v.y - margin)
      if (excess <= 1e-4) continue
      left++
      for (let q = 0; q < 3; q++) positions[3 * I[hit.t + q] + 1] -= excess + 0.02
    }
    if (left === 0) break
  }
  // Where the pass leaves the ground alone (junction mouths, lifted MOUTH_LIFT_Y onto our edge),
  // it may still never stand well above our road: a hillside behind a mouth would otherwise
  // tilt a triangle over the asphalt (azur km 10.06, 3 m over our road)
  if (skipAt) {
    const only = (d: number, o: number) => !skipAt(d, o)
    // On the asphalt itself (inside the edge) the ground stays under the crown: the slack is for
    // the edge and shoulder only (founder, 2026-10-08: green teeth on our road at a tunnel exit)
    for (let pass = 0; pass < 3; pass++) {
      let n = 0
      let k = 0
      for (const o of CLEARANCE_OFFSETS) {
        const slack = mouthSlack(o)
        for (const v of eachRoadPoint(track, step, [o], skip, only)) {
          if (pause(++k, 1500)) yield
          const hit = grid.locate(v.x, v.z)
          if (!hit) continue
          const I = indices
          const h = hit.w[0] * positions[3 * I[hit.t] + 1] + hit.w[1] * positions[3 * I[hit.t + 1] + 1] + hit.w[2] * positions[3 * I[hit.t + 2] + 1]
          const excess = h - (v.y + slack)
          if (excess <= 1e-4) continue
          n++
          for (let q = 0; q < 3; q++) positions[3 * I[hit.t + q] + 1] -= excess
        }
      }
      if (n === 0) break
    }
  }
  if (noCount) return -1
  return countCovered(positions, indices, track, step, margin, bridges, skip, skipAt)
}

/** Inside a junction mouth the ground may stand this far above our road surface, at most (the mouth lift is 5 cm) */
export const MOUTH_SLACK_M = 0.25
/** ...at our asphalt's edge and on the shoulder; on the asphalt it stays under the crown */
export const ASPHALT_SLACK_M = 0.03
export function mouthSlack(offset: number): number {
  return Math.abs(offset) < 2.9 ? ASPHALT_SLACK_M : MOUTH_SLACK_M
}

/** Points across a side road the clearance pass checks: the asphalt and the shoulders */
export function sideClearanceOffsets(half: number): number[] {
  return [-(half + 0.9), -half, -half / 2, 0, half / 2, half, half + 0.9]
}

/** Ends of a side-road deck left out of the clearance: the ground meets the deck there (junction-ground.ts) */
export const DECK_END_FREE_M = 3

/** Our road's check points, then every side-road deck's (bar its ends) */
export function* allRoadPoints(track: Track, bridges: SideRoad[], step = 2, skip?: (s: number) => boolean, skipAt?: (s: number, offset: number) => boolean): Generator<{ x: number; y: number; z: number }> {
  yield* eachRoadPoint(track, step, CLEARANCE_OFFSETS, skip, skipAt)
  for (const r of bridges) {
    const total = r.track.total
    yield* eachRoadPoint(r.track, step, sideClearanceOffsets(r.spec.half), (d) => d < DECK_END_FREE_M || d > total - DECK_END_FREE_M)
  }
}

/** Road points (every `step` m, at CLEARANCE_OFFSETS) with the road surface height */
export function* eachRoadPoint(track: Track, step = 2, offsets: readonly number[] = CLEARANCE_OFFSETS, skip?: (s: number) => boolean, skipAt?: (s: number, offset: number) => boolean): Generator<{ x: number; y: number; z: number }> {
  for (let d = 0; d <= track.total; d += step) {
    if (skip && skip(d)) continue
    const i = Math.min(track.n - 2, Math.floor(d / (track.s[1] - track.s[0])))
    const span = track.s[i + 1] - track.s[i]
    const t = span > 0 ? Math.min(1, Math.max(0, (d - track.s[i]) / span)) : 0
    const x = track.x[i] + (track.x[i + 1] - track.x[i]) * t
    const z = track.z[i] + (track.z[i + 1] - track.z[i]) * t
    const y = track.y[i] + (track.y[i + 1] - track.y[i]) * t
    const [tx, tz] = tangentAt(track, d)
    for (const o of offsets) if (!skipAt || !skipAt(d, o)) yield { x: x + tz * o, y, z: z - tx * o }
  }
}

/** Road points with ground less than `margin` under the road surface */
export function countCovered(positions: Float32Array, indices: Uint32Array, track: Track, step = 2, margin = 0.1, bridges: SideRoad[] = [], skip?: (s: number) => boolean, skipAt?: (s: number, offset: number) => boolean): number {
  const grid = new TriangleGrid(positions, indices)
  let n = 0
  for (const v of allRoadPoints(track, bridges, step, skip, skipAt)) {
    const h = grid.heightAt(v.x, v.z)
    if (h !== null && h > v.y - margin + 1e-3) n++
  }
  // Inside junction mouths the pass leaves the ground alone off the asphalt only: on it the
  // ground must still be under the crown (these went uncounted, and showed as green teeth)
  if (skipAt) {
    const inner = CLEARANCE_OFFSETS.filter((o) => Math.abs(o) < 2.9)
    for (const v of eachRoadPoint(track, step, inner, skip, (d, o) => !skipAt(d, o))) {
      const h = grid.heightAt(v.x, v.z)
      if (h !== null && h > v.y + ASPHALT_SLACK_M + 1e-3) n++
    }
  }
  return n
}

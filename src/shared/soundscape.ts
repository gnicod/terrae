// The sound of the place along the road, baked per chunk while the chunk is built: one byte per
// 50 m of our route saying what is around it (houses, a lake, the sea, a river, open pasture,
// woods). The ambient sound (lib/audio) reads the byte under the rider. Pure: the chunk gives it
// the lookups it already has.

export const SCAPE = { built: 1, lake: 2, sea: 4, river: 8, open: 16, wood: 32 } as const

export const SCAPE_STEP_M = 50

/** Reach of each water sound, metres from the shore or the river's line */
export const LAKE_REACH_M = 120
export const SEA_REACH_M = 250
export const RIVER_REACH_M = 60

export interface Soundscape {
  s0: number
  flags: Uint8Array
}

export interface ScapeLookups {
  /** Position of our road at a distance along it */
  at(s: number): { x: number; z: number; nx: number; nz: number }
  builtUp(x: number, z: number): boolean
  /** Distance to the nearest shore of any lake or the sea (Infinity beyond `maxR`) */
  shoreDist(x: number, z: number, maxR: number): number
  seaDist(x: number, z: number, maxR: number): number
  riverDist(x: number, z: number, maxR: number): number
  /** The ground code at a point (mvt-classes GROUND_CODE): 0 none, 1 grass, 2 farmland, 3 wood */
  ground(x: number, z: number): number
}

/** The flags of a chunk's stretch [s0, s1) */
export function bakeSoundscape(s0: number, s1: number, f: ScapeLookups): Soundscape {
  const n = Math.max(1, Math.ceil((s1 - s0) / SCAPE_STEP_M))
  const flags = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const p = f.at(s0 + (i + 0.5) * SCAPE_STEP_M)
    let b = 0
    if (f.builtUp(p.x, p.z)) b |= SCAPE.built
    const sea = f.seaDist(p.x, p.z, SEA_REACH_M) < SEA_REACH_M
    if (sea) b |= SCAPE.sea
    else if (f.shoreDist(p.x, p.z, LAKE_REACH_M) < LAKE_REACH_M) b |= SCAPE.lake
    if (f.riverDist(p.x, p.z, RIVER_REACH_M) < RIVER_REACH_M) b |= SCAPE.river
    // The ground 25 m to either side of the road
    let wood = 0
    let open = 0
    for (const side of [-1, 1]) {
      const g = f.ground(p.x + p.nx * 25 * side, p.z + p.nz * 25 * side)
      if (g === 3) wood++
      else if (g === 0 || g === 1 || g === 2) open++
    }
    if (wood >= 1) b |= SCAPE.wood
    if (open >= 1 && !(b & SCAPE.built)) b |= SCAPE.open
    flags[i] = b
  }
  return { s0, flags }
}

/** The flags at a distance along the route (0 outside the baked stretch) */
export function scapeAtS(sc: Soundscape | null | undefined, s: number): number {
  if (!sc) return 0
  const i = Math.floor((s - sc.s0) / SCAPE_STEP_M)
  return i >= 0 && i < sc.flags.length ? sc.flags[i] : 0
}

// World v2 S3 painted water, the pure part (no three.js, no worker): what the water vertices and the terrain beside the sea carry.
//
//   shore reflection   one sample per shore point (every SHORE_STEP_M): the land that rises across the shore (terrain, houses, trees)
//                      at three distances along the shore normal, as the largest elevation angle. refl = 0 where nothing rises
//                      (open sea, a flat marsh, a lake in a plain), up to 1 under a mountain wall. A water vertex takes the nearest
//                      sample within REFL_REACH_M, faded by its distance from the shore (the band is 40 m wide for a low rise,
//                      120 m under a wall). The tone says what stands there: wood, meadow, rock or facade
//   beach              a sea shore where the ground rises less than 6 % within 25 m: the terrain beside it takes the beach colour
//                      (weights below), and a thin strip of the water mesh carries the wet edge that breathes with the foam

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The shore normal is sampled this far out (m): a house row, a hill foot, a wall */
export const REFL_SAMPLES_M = [40, 90, 140] as const
/** Water this far from a shore takes its reflection (m) */
export const REFL_REACH_M = 150
/** A tree stands this tall over a wood's ground (m) */
export const TREE_H_M = 9
/** Tone ids in the shader's ramp: wood, meadow, rock, facade */
export const TONE = { wood: 0, meadow: 1, rock: 2, facade: 3 } as const

/** The reflection strength of land that rises at this elevation angle (tan) from the shore: 0 under 0.04 (a dune, a marsh), 1 over 0.3 */
export const reflOfAngle = (tan: number): number => smoothstep(0.04, 0.3, tan)

/** How far from the shore the band reaches (m): 40 for a low rise, 120 under a wall */
export const bandWidthM = (refl: number): number => 40 + 80 * Math.max(0, Math.min(1, refl))

/** The share of a sample's reflection a vertex `dist` metres from its shore takes: 1 at the shore, 0 at the band's width, 0 for no rise */
export function reflFade(refl: number, dist: number): number {
  if (refl <= 0) return 0
  const w = bandWidthM(refl)
  return refl * (1 - smoothstep(w * 0.25, w, dist))
}

export interface ReflSample {
  x: number
  z: number
  /** 0..1 */
  refl: number
  /** TONE id */
  tone: number
}

export interface ReflCtx {
  /** The water level (m) */
  level: number
  /** Terrain height at a point (m) */
  ground(x: number, z: number): number
  /** Height of a house over its ground at the point, 0 when none (m) */
  building(x: number, z: number): number
  /** Raster ground code at the point (GROUND_CODE: wood, rock...), or -1 when unknown */
  code(x: number, z: number): number
  woodCode: number
  rockCode: number
  iceCode: number
}

/** The land across a shore point (x, z), `lx, lz` the unit normal pointing at the land: the strongest rise and what it is */
export function reflAt(x: number, z: number, lx: number, lz: number, c: ReflCtx): ReflSample {
  let best = 0
  let tone: number = TONE.meadow
  for (const d of REFL_SAMPLES_M) {
    const px = x + lx * d
    const pz = z + lz * d
    const g = c.ground(px, pz) - c.level
    const b = c.building(px, pz)
    const code = c.code(px, pz)
    const wood = b === 0 && code === c.woodCode ? TREE_H_M : 0
    const rise = Math.max(0, g) + b + wood
    const tan = rise / d
    if (tan > best) {
      best = tan
      tone = b > 0 ? TONE.facade : wood > 0 ? TONE.wood : code === c.rockCode || code === c.iceCode ? TONE.rock : TONE.meadow
    }
  }
  return { x, z, refl: reflOfAngle(best), tone }
}

/** Shore samples on a coarse hash, nearest-within-reach lookups for the water vertices */
export class ReflGrid {
  private cells = new Map<number, ReflSample[]>()
  private cell: number
  constructor(samples: ReadonlyArray<ReflSample>, cell = 64) {
    this.cell = cell
    for (const s of samples) {
      const k = this.key(Math.floor(s.x / cell), Math.floor(s.z / cell))
      const l = this.cells.get(k)
      if (l) l.push(s)
      else this.cells.set(k, [s])
    }
  }
  private key(i: number, j: number): number {
    return (i + 100000) * 200003 + (j + 100000)
  }
  /** The nearest sample within `reach` and its distance, or null */
  nearest(x: number, z: number, reach = REFL_REACH_M): { s: ReflSample; d: number } | null {
    const ci = Math.floor(x / this.cell)
    const cj = Math.floor(z / this.cell)
    const span = Math.ceil(reach / this.cell)
    let best: ReflSample | null = null
    let bd = reach
    for (let i = ci - span; i <= ci + span; i++) {
      for (let j = cj - span; j <= cj + span; j++) {
        const l = this.cells.get(this.key(i, j))
        if (!l) continue
        for (const s of l) {
          const d = Math.hypot(s.x - x, s.z - z)
          if (d <= bd) {
            bd = d
            best = s
          }
        }
      }
    }
    return best ? { s: best, d: bd } : null
  }
  get size(): number {
    let n = 0
    for (const l of this.cells.values()) n += l.length
    return n
  }
}

/** The water vertex's wRefl pair: [strength, tone] (strength is 0 and tone 1 where no land rises within reach) */
export function reflVertex(grid: ReflGrid | null, x: number, z: number): [number, number] {
  if (!grid) return [0, 1]
  const n = grid.nearest(x, z)
  if (!n) return [0, 1]
  const v = reflFade(n.s.refl, n.d)
  return v > 0.002 ? [v, n.s.tone] : [0, 1]
}

/** A beach: ground that rises less than this share within BEACH_REACH_M of a sea shore */
export const BEACH_SLOPE = 0.06
export const BEACH_REACH_M = 25
/** The wet strip's width inland of the waterline (m) */
export const BEACH_STRIP_M = 8

/** The beach rule at a shore point: the rise (m, over the level) 8 m and 25 m inland, both under 6 % */
export function isBeachShore(rise8: number, rise25: number): boolean {
  return rise8 / 8 < BEACH_SLOPE && rise25 / BEACH_REACH_M < BEACH_SLOPE
}

/**
 * How much of a beach this terrain vertex is: within BEACH_REACH_M of a sea shore (the last third fades), on ground that rises less than
 * 6 % from the water (rise over its distance, fading from 4.5 %), not a building. `dist` is the distance to the shore (Infinity: none)
 */
export function beachWeight(dist: number, rise: number): number {
  if (!Number.isFinite(dist) || dist > BEACH_REACH_M) return 0
  const slope = Math.max(0, rise) / Math.max(dist, 2)
  return (1 - smoothstep(BEACH_REACH_M * 0.55, BEACH_REACH_M, dist)) * (1 - smoothstep(BEACH_SLOPE * 0.75, BEACH_SLOPE, slope))
}

/** The shingle or sand colour mottled by +-6 % value on a coarse patch (the facets carry the rest) */
export function mottle(x: number, z: number): number {
  const s = Math.sin(Math.floor(x / 9) * 127.1 + Math.floor(z / 9) * 311.7) * 43758.5453
  return 0.94 + 0.12 * (s - Math.floor(s))
}

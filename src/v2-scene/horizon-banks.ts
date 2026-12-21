// World v2 F5 backdrop, part three: the horizon cloud banks. Pure rules (slots, weather, sun gap, pose); sky-clouds.ts draws them as
// extra instances of the J13 cumulus mesh (0 new draw calls) and sky-rig.ts feeds it the rider, the sun, the weather and the wind.
//
//   - a pool of BANK_POOL low, wide faceted banks on a 25-60 km ring about the rider, their base 0.9-3 degrees above the horizon, 4-8 km
//     wide and 450-830 m tall (the concept frames need far wider banks than the near cumulus: they are the far shelf, not a puff)
//   - still relative to the rider (the ring moves with them) with a slow drift of the ring angle, so the sky never slides with the road
//   - a 25 degree gap round the sun azimuth at dawn and dusk: a bank inside it is shrunk to nothing, feathered out over the next 10 degrees
//   - hidden in fog, rain, snow and storm (the near fog would swallow them anyway); 6 banks under a clear sky, 7 under partly and overcast
//     skies, wider and taller as the sky closes. The budget is ~600 triangles: 7 banks x the cumulus mesh's 80 faces = 560
//   - nothing pops: each bank's size eases in and out (BANK_EASE_S), and every rule above is continuous in the sun, the weather and the rider
import { seeded } from '../shared-scene/gouache'

/** Banks in the pool (the most any sky shows) */
export const BANK_POOL = 7
/** The ring, metres from the rider */
export const BANK_RING_M: readonly [number, number] = [25000, 60000]
/** Elevation of a bank's base over the horizon, degrees */
export const BANK_ELEV_DEG: readonly [number, number] = [0.9, 3]
/** Half width (x) and half height (y) of the ellipsoid, metres; the flat base sits 0.18 of a half height under the centre */
export const BANK_HALF_X_M: readonly [number, number] = [2000, 4200]
export const BANK_HALF_Y_M: readonly [number, number] = [380, 700]
/** The gap round the sun's azimuth at dawn and dusk, and the feather past it (degrees) */
export const BANK_GAP_DEG = 25
export const BANK_GAP_FEATHER_DEG = 10
/** Size ease, seconds */
export const BANK_EASE_S = 2.5
/** The cumulus mesh's flat base (sky-clouds.ts presses everything under -0.18 onto one plane) */
export const BANK_BASE_K = 0.18

export interface BankSlot {
  /** Ring angle from +z toward +x, radians (the sunDir convention) */
  az: number
  /** Distance from the rider, metres */
  dist: number
  /** Elevation of the base over the horizon, radians */
  elev: number
  halfX: number
  halfY: number
  halfZ: number
  turn: number
  /** Share of the fog colour mixed in, 0..1 (further banks sit deeper in the haze) */
  haze: number
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const sstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** The pool's slots, seeded by the route (so a reload paints the same sky): evenly spread round the ring with a jitter, never two alike */
export function bankSlots(seed: number): BankSlot[] {
  const rand = seeded(Math.round(Math.abs(seed)) + 4001)
  const out: BankSlot[] = []
  const step = (Math.PI * 2) / BANK_POOL
  const start = rand() * Math.PI * 2
  for (let k = 0; k < BANK_POOL; k++) {
    const dist = BANK_RING_M[0] + rand() * (BANK_RING_M[1] - BANK_RING_M[0])
    const halfX = BANK_HALF_X_M[0] + rand() * (BANK_HALF_X_M[1] - BANK_HALF_X_M[0])
    out.push({
      az: start + (k + (rand() - 0.5) * 0.5) * step,
      dist,
      elev: ((BANK_ELEV_DEG[0] + rand() * (BANK_ELEV_DEG[1] - BANK_ELEV_DEG[0])) * Math.PI) / 180,
      halfX,
      halfY: BANK_HALF_Y_M[0] + rand() * (BANK_HALF_Y_M[1] - BANK_HALF_Y_M[0]),
      halfZ: halfX * (0.35 + rand() * 0.2),
      turn: (rand() - 0.5) * 0.5,
      haze: 0.3 + 0.3 * clamp01((dist - BANK_RING_M[0]) / (BANK_RING_M[1] - BANK_RING_M[0])),
    })
  }
  return out
}

/** How many of the pool a sky shows (the first `n`), and how much bigger they stand as the sky closes. Fog, rain, snow and storm hide them */
export function bankSky(sky: string | null): { want: number; size: number } {
  switch (sky) {
    case null:
    case 'clear':
      return { want: 6, size: 1 }
    case 'partly':
      return { want: BANK_POOL, size: 1.1 }
    case 'overcast':
      return { want: BANK_POOL, size: 1.3 }
    default:
      return { want: 0, size: 1 }
  }
}

/** Smallest angle between two azimuths, degrees */
export function azGapDeg(a: number, b: number): number {
  let d = Math.abs(a - b) % (Math.PI * 2)
  if (d > Math.PI) d = Math.PI * 2 - d
  return (d * 180) / Math.PI
}

/** The share of dawn and dusk the sun gap applies in: full from the low sun up to 12 degrees, gone by 24 */
export function lowSunShare(sunElDeg: number): number {
  return 1 - sstep(12, 24, sunElDeg)
}

/** The size factor the sun gap leaves a bank at: 0 inside the gap at dawn and dusk, 1 past the feather */
export function sunGapFactor(bankAz: number, sunAz: number, sunElDeg: number): number {
  const edge = sstep(BANK_GAP_DEG, BANK_GAP_DEG + BANK_GAP_FEATHER_DEG, azGapDeg(bankAz, sunAz))
  return 1 + (edge - 1) * lowSunShare(sunElDeg)
}

export interface BankPose {
  /** Centre, world metres (the cloud mesh's own offset not yet taken off) */
  x: number
  y: number
  z: number
  halfX: number
  halfY: number
  halfZ: number
  /** Turn about y, radians (the ring's bearing, so the long side lies along the horizon) */
  ry: number
  /** The size factor that went in: ease x sun gap x weather size (0 = not drawn) */
  size: number
}

/**
 * One bank's pose about the rider. `ease` is its own 0..1 fade-in (BANK_EASE_S), `drift` the ring angle's slow drift (radians),
 * `skySize` the weather's size factor. A bank with no size is not drawn (the caller leaves it out of the instance count)
 */
export function bankPose(
  s: BankSlot,
  rider: { x: number; y: number; z: number },
  ease: number,
  drift: number,
  skySize: number,
  sunAz: number,
  sunElDeg: number,
): BankPose {
  const az = s.az + drift
  const size = ease * sunGapFactor(az, sunAz, sunElDeg)
  const k = size * skySize
  const halfY = s.halfY * k
  // The base stands `elev` over the horizon seen from the rider's eye: the flat base is BANK_BASE_K of a half height under the centre
  const base = rider.y + s.dist * Math.tan(s.elev)
  return {
    x: rider.x + Math.sin(az) * s.dist,
    y: base + BANK_BASE_K * halfY,
    z: rider.z + Math.cos(az) * s.dist,
    halfX: s.halfX * k,
    halfY,
    halfZ: s.halfZ * k,
    // The cumulus's long axis is x: turn it to lie across the line of sight (the ring's tangent) with the slot's own slant
    ry: az + Math.PI / 2 + s.turn,
    size,
  }
}

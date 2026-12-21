// P4: the numbers of a drawn tunnel tube, shared by the cell geometry (components/world-v2/cell-structures.ts) and the road network
// (which tells the rider's track where a tube is, so the rider rides inside it).

/** A tunnel run shorter than this gets no tube (an underpass under a street: the portals frame it, the rider rides over it) */
export const TUBE_MIN_M = 8
/** Cross-section height at the walls' top and at the crown, metres (v1's tube: 4.2 and 6.0) */
export const TUBE_WALL_M = 4.2
export const TUBE_ROOF_M = 6
/** The tube never goes lower than this under the ground (a rider's head and the lamps) */
export const TUBE_ROOF_MIN_M = 3.6
/** Within this of a run's end the roof is the portal's height (the portal opening is TUBE_ROOF_M high) */
export const TUBE_MOUTH_M = 10
/** ... and it eases to what the cover allows over this many metres after it */
export const TUBE_EASE_M = 10

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * The crown height of the tube at `dEnd` metres from the nearer end of its run, where `cover` is the metres of ground over the road
 * there: the portal's height at the mouths, easing to what the hill leaves (the roof stays 0.3 m under the ground, never lower than
 * TUBE_ROOF_MIN_M)
 */
export function roofHeight(cover: number, dEnd: number): number {
  const hill = Math.max(TUBE_ROOF_MIN_M, Math.min(TUBE_ROOF_M, cover - 0.3))
  return TUBE_ROOF_M + (hill - TUBE_ROOF_M) * smooth(TUBE_MOUTH_M, TUBE_MOUTH_M + TUBE_EASE_M, dEnd)
}

/** The tube's cross-section as [offset from the centre line, height over the road] from the left wall's foot to the right's, for a crown at `roof` and walls `w` out */
export function tubeSection(w: number, roof: number): Array<[number, number]> {
  const k = roof / TUBE_ROOF_M
  return [[-w, 0], [-w, TUBE_WALL_M * k], [-w * 0.75, 5.4 * k], [-w * 0.35, roof], [w * 0.35, roof], [w * 0.75, 5.4 * k], [w, TUBE_WALL_M * k], [w, 0]]
}

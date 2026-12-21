// P15: rows between two route samples where the route bends. The overlay track is sampled every 4 m (MATCH_STEP_M); a bright edge line
// drawn through the samples on a hairpin of radius 8 m is a polygon with 29 degrees at each corner. The samples lie on the road's
// centre line, so a cubic Hermite through two neighbours with their tangents stays on it to a few centimetres.

/** Rows are added until a chord turns at most this much (4 degrees) */
export const EDGE_CHORD_RAD = 0.07
/** At most this many pieces per gap between two samples */
export const EDGE_MAX_PIECES = 8

/**
 * A change between a mapped road and a gap is also a junction for paint.
 * The two widths can differ by several metres. Never sweep a line across
 * the lane to connect them, or wrap it around a zero-radius reversal.
 */
export function breakAtJoin(x: ArrayLike<number>, z: ArrayLike<number>, drawn: ArrayLike<number>, i: number): boolean {
  if (i <= 0 || i >= x.length) return false
  if (drawn[i] !== drawn[i - 1]) return true
  if (i + 1 >= x.length) return false
  const dx = x[i] - x[i - 1]
  const dz = z[i] - z[i - 1]
  return dx * (x[i + 1] - x[i]) + dz * (z[i + 1] - z[i]) <= 0
}

/** How many pieces a gap between two samples with unit tangents d0 and d1 is cut into (1: none) */
export function edgePieces(d0x: number, d0z: number, d1x: number, d1z: number): number {
  const turn = Math.abs(Math.atan2(d0x * d1z - d0z * d1x, d0x * d1x + d0z * d1z))
  return Math.max(1, Math.min(EDGE_MAX_PIECES, Math.ceil(turn / EDGE_CHORD_RAD)))
}

/** The point at u (0..1) of the Hermite through (x0, z0) leaving along d0 and (x1, z1) arriving along d1, and its unit tangent */
export function edgeAt(x0: number, z0: number, d0x: number, d0z: number, x1: number, z1: number, d1x: number, d1z: number, u: number, out: { x: number; z: number; tx: number; tz: number }): void {
  const L = Math.hypot(x1 - x0, z1 - z0)
  const u2 = u * u
  const u3 = u2 * u
  const h00 = 2 * u3 - 3 * u2 + 1
  const h10 = u3 - 2 * u2 + u
  const h01 = -2 * u3 + 3 * u2
  const h11 = u3 - u2
  out.x = h00 * x0 + h10 * L * d0x + h01 * x1 + h11 * L * d1x
  out.z = h00 * z0 + h10 * L * d0z + h01 * z1 + h11 * L * d1z
  let tx = d0x * (1 - u) + d1x * u
  let tz = d0z * (1 - u) + d1z * u
  const tl = Math.hypot(tx, tz) || 1
  tx /= tl
  tz /= tl
  out.tx = tx
  out.tz = tz
}

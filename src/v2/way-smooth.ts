// World v2 way smoothing (job J13): OSM ways are polylines whose nodes are far apart on a bend (the tile slicer drops the
// collinear ones), so a road drawn through them reads as a polygon. `smoothWay` rounds the bends: each segment between two
// nodes becomes a cubic Hermite curve whose end tangents bisect the turns at the nodes, cut into pieces by how much it turns
// (about CHORD_TURN_RAD each, never shorter than MIN_PIECE_M). The original nodes stay exactly where they are, so junctions
// meet and every other consumer (profile, field, rows, matching) reads the same curve. A sharp corner (a turn over
// CORNER_RAD, a street corner) stays a corner. Inserted points carry the OSM id 0 (no node).
import type { NetWay } from './road-network'

/** Largest heading change between two neighbouring points of a bend, radians (4 degrees; P15: was 7, a polygon at 1.2 m eye height) */
export const CHORD_TURN_RAD = 0.07
/** A turn at a node over this stays a corner (60 degrees) in a street */
export const CORNER_RAD = 1.05
/** The same on an open road (secondary, tertiary, unclassified, track): a hairpin digitised with a node or two (85 degrees) */
export const OPEN_CORNER_RAD = 1.48
/** A turn this sharp is a hairpin on any class when both neighbouring segments are HAIRPIN_SEG_M long (143 degrees), up to a spur (162 degrees) */
export const HAIRPIN_RAD = 2.5
const SPUR_RAD = 2.83
export const HAIRPIN_SEG_M = 5
/** P15: a tight hairpin digitised every 2-3 m needs pieces under a metre to hold CHORD_TURN_RAD (was 2) */
export const MIN_PIECE_M = 0.6
const MAX_PIECES = 24
const OPEN_ROAD = new Set(['secondary', 'tertiary', 'unclassified', 'track'])
/** Segments turning less than this stay straight (1 degree) */
const STRAIGHT_RAD = 0.017

const angleBetween = (ax: number, az: number, bx: number, bz: number): number => Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz))
const signedTurn = (ax: number, az: number, bx: number, bz: number): number => Math.atan2(ax * bz - az * bx, ax * bx + az * bz)

/** Does this turn at an interior node stay a corner? (street corner: yes; a bend or hairpin of an open road: no) */
function isCorner(k: string, turn: number, l0: number, l1: number): boolean {
  if (turn <= CORNER_RAD) return false
  if (turn <= OPEN_CORNER_RAD && OPEN_ROAD.has(k)) return false
  return !(turn >= HAIRPIN_RAD && turn <= SPUR_RAD && l0 >= HAIRPIN_SEG_M && l1 >= HAIRPIN_SEG_M)
}

export function smoothWay(way: NetWay): NetWay {
  const n = way.x.length
  if (n < 3) return way
  const dx = new Float64Array(n - 1)
  const dz = new Float64Array(n - 1)
  const len = new Float64Array(n - 1)
  for (let i = 0; i + 1 < n; i++) {
    const ex = way.x[i + 1] - way.x[i]
    const ez = way.z[i + 1] - way.z[i]
    const l = Math.hypot(ex, ez)
    len[i] = l
    // A repeated point has no direction of its own: it takes the previous one
    dx[i] = l > 1e-6 ? ex / l : i > 0 ? dx[i - 1] : 1
    dz[i] = l > 1e-6 ? ez / l : i > 0 ? dz[i - 1] : 0
  }
  // Tangent leaving (out) and arriving at (in) each node
  const outX = new Float64Array(n)
  const outZ = new Float64Array(n)
  const inX = new Float64Array(n)
  const inZ = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1) {
      // P15: a way end continues the bend of its first (last) two segments (the circle through three points), so the way that
      // carries on from this node (a split at a tag change or a tile seam) meets it without a kink. A straight way keeps its direction
      const a = i === 0 ? 0 : n - 2
      const b = i === 0 ? 1 : n - 3
      let tx = dx[a]
      let tz = dz[a]
      if (n >= 3 && len[a] > 0.5 && len[b] > 0.5) {
        const phi = i === 0 ? signedTurn(dx[0], dz[0], dx[1], dz[1]) : signedTurn(dx[n - 3], dz[n - 3], dx[n - 2], dz[n - 2])
        if (Math.abs(phi) <= CORNER_RAD && !isCorner(way.k, Math.abs(phi), len[a], len[b])) {
          // Start: the chord leaves the circle by phi * l0 / (l0 + l1) to the outside of the turn; end: toward the turn
          const rot = i === 0 ? (-phi * len[0]) / (len[0] + len[1]) : (phi * len[n - 2]) / (len[n - 3] + len[n - 2])
          const c = Math.cos(rot)
          const sn = Math.sin(rot)
          tx = dx[a] * c - dz[a] * sn
          tz = dx[a] * sn + dz[a] * c
        }
      }
      outX[i] = inX[i] = tx
      outZ[i] = inZ[i] = tz
    } else if (isCorner(way.k, angleBetween(dx[i - 1], dz[i - 1], dx[i], dz[i]), len[i - 1], len[i])) {
      inX[i] = dx[i - 1]
      inZ[i] = dz[i - 1]
      outX[i] = dx[i]
      outZ[i] = dz[i]
    } else {
      let bx = dx[i - 1] + dx[i]
      let bz = dz[i - 1] + dz[i]
      const bl = Math.hypot(bx, bz) || 1
      bx /= bl
      bz /= bl
      outX[i] = inX[i] = bx
      outZ[i] = inZ[i] = bz
    }
  }
  const xs: number[] = []
  const zs: number[] = []
  const ids: number[] = []
  let extra = 0
  for (let i = 0; i + 1 < n; i++) {
    xs.push(way.x[i])
    zs.push(way.z[i])
    ids.push(way.osm[i])
    const L = len[i]
    // The curve turns from its start tangent to the chord and from the chord to its end tangent (an S bend turns both ways: the sum, not the net angle)
    const cx = dx[i]
    const cz = dz[i]
    // A tangent carried over a long rural segment can bow the road
    // tens of metres away from the mapped line. Ease each end back to
    // the chord independently when the Hermite envelope exceeds 3 m.
    const lateral = Math.max(Math.abs(cx * outZ[i] - cz * outX[i]), Math.abs(cx * inZ[i + 1] - cz * inX[i + 1]))
    if (L * lateral > 12) {
      const reach = Math.min(L * .45, 16 / lateral)
      const easeEnd = (end: boolean) => {
        const j = end ? i + 1 : i
        const tx = end ? inX[j] : outX[j], tz = end ? inZ[j] : outZ[j]
        const sign = end ? -1 : 1
        const count = Math.max(1, Math.min(MAX_PIECES, Math.ceil(angleBetween(tx, tz, cx, cz) * 2 / CHORD_TURN_RAD)))
        for (let k = 1; k <= count; k++) {
          const u = (end ? count + 1 - k : k) / count
          const h = u * (1 - u) ** 2
          xs.push(way.x[j] + sign * reach * (u * cx + h * (tx - cx)))
          zs.push(way.z[j] + sign * reach * (u * cz + h * (tz - cz)))
          ids.push(0)
          extra++
        }
      }
      easeEnd(false)
      easeEnd(true)
      continue
    }
    const turn = angleBetween(outX[i], outZ[i], cx, cz) + angleBetween(cx, cz, inX[i + 1], inZ[i + 1])
    const pieces = turn < STRAIGHT_RAD ? 1 : Math.max(1, Math.min(MAX_PIECES, Math.ceil(turn / CHORD_TURN_RAD), Math.floor(L / MIN_PIECE_M)))
    for (let k = 1; k < pieces; k++) {
      const u = k / pieces
      const u2 = u * u
      const u3 = u2 * u
      const h00 = 2 * u3 - 3 * u2 + 1
      const h10 = u3 - 2 * u2 + u
      const h01 = -2 * u3 + 3 * u2
      const h11 = u3 - u2
      xs.push(h00 * way.x[i] + h10 * L * outX[i] + h01 * way.x[i + 1] + h11 * L * inX[i + 1])
      zs.push(h00 * way.z[i] + h10 * L * outZ[i] + h01 * way.z[i + 1] + h11 * L * inZ[i + 1])
      ids.push(0)
      extra++
    }
  }
  if (extra === 0) return way
  xs.push(way.x[n - 1])
  zs.push(way.z[n - 1])
  ids.push(way.osm[n - 1])
  return { ...way, x: Float64Array.from(xs), z: Float64Array.from(zs), osm: Float64Array.from(ids) }
}

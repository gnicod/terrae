// Tight hairpins can be narrower than the pavement. Consecutive road
// normals then intersect on the inside of the bend. Stop short of that
// intersection and taper back to full width along the survey stations.
// This is a visual constraint only. No sample or elevation is moved.
import { indexAt, type Track } from './route-track'

export type BendTrack = { n: number; s: ArrayLike<number>; x: ArrayLike<number>; z: ArrayLike<number> }

/** Clearance to the crossing of the two transverse rows of segment i.
 * Positive offset points along (-tz, tx). A reversal with one normal
 * pointing backwards cannot take a full-width lane on either side. */
function clearance(t: BendTrack, i: number, side: number): number {
  const a = i > 0 ? i - 1 : i
  const b = i + 2 < t.n ? i + 2 : i + 1
  const ax = t.x[i + 1] - t.x[a], az = t.z[i + 1] - t.z[a]
  const bx = t.x[b] - t.x[i], bz = t.z[b] - t.z[i]
  const dx = t.x[i + 1] - t.x[i], dz = t.z[i + 1] - t.z[i]
  const u = dx * ax + dz * az
  const v = dx * bx + dz * bz
  const cross = (ax * bz - az * bx) * side
  // At a snapped road end several consecutive samples can sit on the
  // same point. Parallel rows never cross, even on a retraced road.
  if (Math.abs(cross) < 1e-8) return Infinity
  if (u <= 0 || v <= 0) return .24
  if (cross <= 0) return Infinity
  // The two directions need not have the same length at an unevenly
  // sampled apex. Both rows must stop before they cross.
  return Math.min(u * Math.sqrt(bx * bx + bz * bz), v * Math.sqrt(ax * ax + az * az)) / cross
}

/** Available width in metres at s. Use a fixed survey neighbourhood so
 * both chunks agree at a seam, irrespective of extra rail or junction rows. */
export function bendReach(t: BendTrack, s: number, i: number, side: number): number {
  let cap = Infinity
  const end = Math.min(t.n - 2, i + 4)
  for (let k = Math.max(0, i - 4); k <= end; k++) {
    const distance = Math.max(0, t.s[k] - s, s - t.s[k + 1])
    const fade = distance * .34
    if (fade >= cap || fade >= 5) continue
    cap = Math.min(cap, .9 * clearance(t, k, side) + fade)
  }
  // A second arm can run alongside the first even where both are
  // locally straight. Reserve half the gap for each approach. Ignore
  // coincident out-and-back traces and ways travelling together.
  const a = Math.max(0, i - 1), b = Math.min(t.n - 1, i + 1)
  const tx = t.x[b] - t.x[a], tz = t.z[b] - t.z[a]
  const len2 = tx * tx + tz * tz
  if (len2 < 1e-6) return cap
  const next = Math.min(t.n - 1, i + 1)
  const f = Math.max(0, Math.min(1, (s - t.s[i]) / (t.s[next] - t.s[i] || 1)))
  const x = t.x[i] + (t.x[next] - t.x[i]) * f
  const z = t.z[i] + (t.z[next] - t.z[i]) * f
  const last = Math.min(t.n - 2, i + 9)
  for (let j = Math.max(0, i - 9); j <= last; j++) {
    if (Math.abs(t.s[j] - s) < 10) continue
    const dx = t.x[j] - x, dz = t.z[j] - z
    if (dx * dx + dz * dz > 196) continue
    const ux = t.x[j + 1] - t.x[j], uz = t.z[j + 1] - t.z[j]
    const dot = ux * tx + uz * tz
    if (dot >= 0) continue
    const u2 = ux * ux + uz * uz
    if (dot * dot < .16 * u2 * len2) continue
    const k = Math.min(1, Math.max(0, -(dx * ux + dz * uz) / u2))
    const px = dx + k * ux, pz = dz + k * uz
    const lateral = (tx * pz - tz * px) * side
    if (lateral <= 0 || lateral * lateral < .09 * len2) continue
    cap = Math.min(cap, .48 * (px * px + pz * pz) * Math.sqrt(len2) / lateral)
  }
  return cap
}

/** Pull a bicycle towards the crown before an acute inside turn. Away
 * from the bend the exact original right/left traffic offset is retained. */
export function bendLane(t: Track, s: number, lane: number): number {
  if (!lane || t.n < 3) return lane
  const side = Math.sign(lane)
  const reach = bendReach(t, s, indexAt(t, s), side)
  return side * Math.min(Math.abs(lane), reach * .30)
}

/** The shoulder and retaining face still need distinct vertices even on
 * a very tight radius. Compress those first, then the inside lane. */
export function bendOffset(offset: number, reach: number, half: number, margin: number): number {
  if (reach >= half + margin || !offset) return offset
  const road = Math.min(half, reach * .8)
  const o = Math.abs(offset)
  const d = o <= half ? o * road / half : road + (o - half) * Math.min(1, (reach - road) / margin)
  return Math.sign(offset) * d
}

interface BendRow {
  x: number
  z: number
  lx: number
  lz: number
  left: number
  right: number
}

/** Extra cross sections at railings, drains and crossings can be closer
 * than the survey samples. Bound the final geometry at these rows too. */
export function fitBendRows(rows: BendRow[]) {
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i]
    const dx = b.x - a.x, dz = b.z - a.z
    const cross = a.lx * b.lz - a.lz * b.lx
    if (Math.abs(cross) < 1e-6) continue
    const forward = dx * a.lz - dz * a.lx
    const back = dx * b.lz - dz * b.lx
    const reach = .94 * Math.min(forward, back) / Math.abs(cross)
    if (reach <= 0 || reach >= 4.4) continue
    if (cross > 0) {
      a.right = Math.min(a.right, reach)
      b.right = Math.min(b.right, reach)
    } else {
      a.left = Math.min(a.left, reach)
      b.left = Math.min(b.left, reach)
    }
  }
}

interface Row {
  s: number
  x: number
  y: number
  z: number
}

/** Tangent of a row in plan view. Unequal row spacing must not pull the
 * heading disproportionately toward the longer of the adjoining chords. */
export function rowDirection(rows: readonly Row[], i: number) {
  const a = rows[Math.max(0, i - 1)]
  const b = rows[i]
  const c = rows[Math.min(rows.length - 1, i + 1)]
  const ab = Math.hypot(b.x - a.x, b.z - a.z) || 1
  const bc = Math.hypot(c.x - b.x, c.z - b.z) || 1
  const dx = (b.x - a.x) / ab + (c.x - b.x) / bc
  const dz = (b.z - a.z) / ab + (c.z - b.z) / bc
  const len = Math.hypot(dx, dz) || 1
  return { tx: dx / len, tz: dz / len }
}

/** Cubic Hermite interpolation in the lateral axis only. Every input row is
 * retained. Forward station and elevation remain linear, so a rounded bend
 * cannot introduce a new grade or move a timed point. The basis functions
 * have combined absolute weight t(1-t) <= 1/4, bounding sideways movement. */
export function roundRoadRows<T extends Row>(
  rows: readonly T[],
  insert: (a: T, point: Row, tx: number, tz: number) => T,
  canRound: (a: T, b: T) => boolean = () => true,
  direction: (row: T, i: number) => { tx: number; tz: number } = (_, i) => rowDirection(rows, i),
): T[] {
  const out: T[] = []
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i]
    out.push(a)
    const b = rows[i + 1]
    if (!b || b.s <= a.s || !canRound(a, b)) continue
    const dx = b.x - a.x
    const dz = b.z - a.z
    const len = Math.hypot(dx, dz)
    if (len < 1.15 || len > 12.1) continue
    const u = dx / len
    const v = dz / len
    const slope = ({ tx, tz }: { tx: number; tz: number }) => {
      const forward = u * tx + v * tz
      return forward > 0.9 ? (u * tz - v * tx) / forward : NaN
    }
    const p = slope(direction(a, i))
    const q = slope(direction(b, i + 1))
    if (!Number.isFinite(p + q)) continue
    const turn = Math.max(Math.abs(p), Math.abs(q))
    if (turn * len < 0.026) continue
    // Limit deviation to 8 cm and avoid folding the inner verge at a hairpin.
    const gain = Math.min(1, 0.32 / (len * turn), len / (14 * turn))
    // Tighter chord tolerance on hairpins only. The original profile
    // and the bounded displacement at a junction stay unchanged.
    const tolerance = turn > .085 ? .016 : .03
    const parts = Math.min(5, Math.max(2, Math.ceil(Math.sqrt(turn * len * gain / tolerance))))
    for (let j = 1; j < parts; j++) {
      const t = j / parts
      const w = 1 - t
      const shift = gain * len * t * w * (w * p - t * q)
      // When the displacement limit kicks in, ease the cross-section
      // between the anchor headings to avoid a sudden twist at either end.
      const derivative = w * (1 - 3 * t) * p + t * (3 * t - 2) * q
      const rate = gain * derivative + (1 - gain) * (w * p + t * q)
      const scale = 1 / Math.hypot(1, rate)
      out.push(insert(a, {
        s: a.s + (b.s - a.s) * t,
        x: a.x + dx * t - v * shift,
        y: a.y + (b.y - a.y) * t,
        z: a.z + dz * t + u * shift,
      }, (u - v * rate) * scale, (v + u * rate) * scale))
    }
  }
  return out
}

import { fieldFrame, inField, type FieldPolygon, type RowItem } from '../shared/fields'

/** Divide the existing instance budget between plots along the ride. A
 * single large field can otherwise exhaust it at the far end of a tile. */
export function vineAllowance(plots: { f: FieldPolygon; d: number }[], cap: number) {
  const close = plots.filter(({ f, d }) => f.kind === 'vineyard' && d < 65).length
  return Math.max(12, Math.ceil(cap / Math.max(1, close)))
}

/** Score small groups of neighbouring bays, then expand only the nearest.
 * Retain the field's own axis and spacing so the trellises join end to end. */
export function* roadsideVines(f: FieldPolygon, distance: (x: number, z: number) => number, limit: number): Generator<RowItem> {
  const frame = fieldFrame(f.ring)
  if (!frame || limit <= 0) return
  const { rect, ux, uz, vx, vz } = frame
  const yaw = Math.atan2(-uz, ux)
  const blocks: { u: number; v: number; d: number }[] = []
  const right = rect.w / 2, top = rect.d / 2
  for (let v = -top + 1.25; v < top; v += 10) {
    for (let u = -right + 3; u < right; u += 30) {
      const a = u + Math.min(12, (right - u) / 2)
      const b = v + Math.min(3.75, (top - v) / 2)
      const d = distance(rect.cx + a * ux + b * vx, rect.cz + a * uz + b * vz)
      if (d < 150) blocks.push({ u, v, d })
    }
  }
  blocks.sort((a, b) => a.d - b.d)
  let offered = 0
  for (const block of blocks) {
    for (let v = block.v; v < top && v < block.v + 9; v += 2.5) {
      for (let u = block.u; u < right && u < block.u + 29; u += 6) {
        const x = rect.cx + u * ux + v * vx
        const z = rect.cz + u * uz + v * vz
        if (distance(x, z) < 7.5 || !inField(f, x, z)) continue
        if (!inField(f, x - 3 * ux, z - 3 * uz) || !inField(f, x + 3 * ux, z + 3 * uz)) continue
        yield { x, z, yaw }
        if (++offered >= limit * 2) return
      }
    }
  }
}

/** Stretch the six metre Blender trellis between its two ground samples.
 * Reject terraces over cliffs or deep ruts where a rigid bay cannot sit. */
export function vinePose(x: number, z: number, yaw: number, ground: (x: number, z: number) => number, span = 6) {
  const dx = Math.cos(yaw) * span * .5, dz = -Math.sin(yaw) * span * .5
  const a = ground(x - dx, z - dz), b = ground(x + dx, z + dz)
  const middle = ground(x, z)
  if (![a, b, middle].every(Number.isFinite) || span < 3 || span > 9 || Math.abs(b - a) > .35 * span ||
      Math.abs((a + b) * .5 - middle) > .27) return null
  return { y: (a + b) * .5 - .04, scale: Math.hypot(span, b - a) / 6, tilt: Math.atan2(b - a, span) }
}

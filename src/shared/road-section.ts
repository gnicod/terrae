import { indexAt, tangentAt, type Track } from './route-track'
import { roadSpec, type RoadLine } from './roads'
import { pause, type Steps } from './steps'

/** Geometry only. Neither dimension enters the elevation or trainer profile. */
export interface RoadSection {
  half: number
  /** Crossfall in metres per metre towards the right of travel. */
  slope: number
}

export function ease(distance: number, length: number) {
  const x = Math.max(0, Math.min(1, distance / length))
  return x * x * (3 - 2 * x)
}

/** The outside rises into a turn. Sample both approaches so an isolated
 * change of heading cannot snap the road from one bank to the other. */
export function bendSlope(track: Track, s: number) {
  const [ax, az] = tangentAt(track, s - 12, 12)
  const [bx, bz] = tangentAt(track, s + 12, 12)
  const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz)
  return -0.024 * Math.tanh(turn * 2.2)
}

/** Keep all widths inside the road bed reserved by the terrain and
 * placement code. Leave the full original section at junctions. */
export function countrySection(track: Track, s: number, half: number, setback: number, village: number, narrow = false): RoadSection {
  const free = ease(setback, 38)
  const town = 1 - ease(village - 35, 95)
  const roll = bendSlope(track, s)
  const relief = Math.abs(roll) / 0.024
  const shrink = (narrow ? 0.46 : 0.22) * (1 - 0.84 * relief) + 0.12 * town
  return { half: half - Math.min(half * 0.16, shrink) * free, slope: roll * free * (1 - town) }
}

const CELL = 16
const KEY = 65536
const ALIGN = Math.cos(16 * Math.PI / 180)
const DEFAULT_HALF = 3

/** Match width only, never move the GPX. Index the short stretch being
 * built, then project its samples onto aligned mapped segments. Grade
 * separations and ambiguous parallel roads retain the original width. */
export function* mappedWidths(
  track: Track, lines: readonly RoadLine[], s0: number, s1: number,
  fixed: ReadonlyArray<{ s0: number; s1: number }>,
): Steps<(s: number) => number> {
  const first = indexAt(track, Math.max(0, s0 - 32))
  const last = Math.min(track.n - 1, indexAt(track, Math.min(track.total, s1 + 32)) + 1)
  const cells = new Map<number, number[]>()
  const n = last - first + 1
  const widths = new Float32Array(n)
  const tx = new Float32Array(n)
  const tz = new Float32Array(n)
  for (let j = 0; j < n; j++) {
    const i = first + j
    const key = Math.floor(track.x[i] / CELL) * KEY + Math.floor(track.z[i] / CELL)
    let list = cells.get(key)
    if (!list) cells.set(key, (list = []))
    list.push(j)
    const dir = tangentAt(track, track.s[i])
    tx[j] = dir[0]
    tz[j] = dir[1]
  }

  let count = 0
  for (const line of lines) {
    const spec = roadSpec(line.cls, line.surface, line.oneway, line.subclass)
    if (!spec || spec.separated || spec.reach === 'path') continue
    // Keep room for the rider and oncoming cyclists on a narrow street.
    const half = line.bridge ? DEFAULT_HALF : Math.min(DEFAULT_HALF, Math.max(2.375, spec.half))
    for (let k = 1; k < line.points.length; k++) {
      if (pause(++count, 128)) yield
      const [x, z] = line.points[k - 1]
      const dx = line.points[k][0] - x
      const dz = line.points[k][1] - z
      const len = Math.hypot(dx, dz)
      if (len < 0.1) continue
      // Visit small boxes even on a long diagonal across a tile.
      const pieces = Math.ceil(len / CELL)
      for (let r = 0; r < pieces; r++) {
        const a = r / pieces
        const b = (r + 1) / pieces
        const x0 = Math.floor((x + Math.min(dx * a, dx * b) - 2) / CELL)
        const x1 = Math.floor((x + Math.max(dx * a, dx * b) + 2) / CELL)
        const z0 = Math.floor((z + Math.min(dz * a, dz * b) - 2) / CELL)
        const z1 = Math.floor((z + Math.max(dz * a, dz * b) + 2) / CELL)
        for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
          const bucket = cells.get(ix * KEY + iz)
          if (!bucket) continue
          for (const j of bucket) {
            if (Math.abs(tx[j] * dx + tz[j] * dz) < ALIGN * len) continue
            const u = track.x[first + j] - x
            const v = track.z[first + j] - z
            const t = (u * dx + v * dz) / (len * len)
            if (t < 0 || t > 1 || Math.abs(u * dz - v * dx) > 2 * len) continue
            widths[j] = widths[j] && widths[j] !== half ? DEFAULT_HALF : half
          }
        }
      }
    }
  }

  // Reject short incidental matches, then feather the remaining runs
  // over 24 metres. Preserve the existing cuts and continuous chunk joins.
  const profile = new Float32Array(n).fill(DEFAULT_HALF)
  for (let j = 0; j < n;) {
    const start = j
    const h = widths[j++]
    while (j < n && widths[j] === h) j++
    if (!h || h === DEFAULT_HALF || j - start < 6) continue
    const left = Math.max(s0 + 4, track.s[first + start])
    const right = Math.min(s1 - 4, track.s[first + j - 1])
    for (let k = start; k < j; k++) {
      const s = track.s[first + k]
      let gap = Math.min(s - left, right - s)
      for (const f of fixed) gap = Math.min(gap, Math.max(f.s0 - s, s - f.s1) - 5)
      profile[k] = DEFAULT_HALF + (h - DEFAULT_HALF) * ease(gap, 24)
    }
  }
  return (s: number) => {
    if (s <= s0 || s >= s1) return DEFAULT_HALF
    const i = indexAt(track, s)
    const t = (s - track.s[i]) / Math.max(0.001, track.s[i + 1] - track.s[i])
    return profile[i - first] * (1 - t) + profile[i - first + 1] * t
  }
}

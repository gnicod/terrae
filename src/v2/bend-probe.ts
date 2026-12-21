// World v2 bend probe (job J13), pure: how polygonal are the drawn roads?
//
// The heading change between two neighbouring segments of a smoothed way is at most about CHORD_TURN_RAD (7 degrees) on a
// bend; only a street corner (over CORNER_RAD) is allowed to turn more, and a corner is counted apart. A point whose turn sits
// between the two is a kink: a bend the smoothing left as a polygon.
import { CORNER_RAD } from './way-smooth'

/** A turn over this (17 degrees) that is not a corner reads as a polygon vertex */
export const KINK_RAD = 0.3

export interface BendLine {
  wayId: number
  sx: ArrayLike<number>
  sz: ArrayLike<number>
}

export interface BendStats {
  lines: number
  points: number
  /** Turns over CORNER_RAD (street corners, kept on purpose) */
  corners: number
  /** Turns between KINK_RAD and CORNER_RAD */
  kinks: number
  /** Largest turn under CORNER_RAD, radians */
  maxTurn: number
  /** The first few kinks: way id, x, z, turn */
  worst: Array<{ wayId: number; x: number; z: number; turn: number }>
}

export function bendStats(lines: readonly BendLine[], minSegM = 1.5): BendStats {
  const out: BendStats = { lines: 0, points: 0, corners: 0, kinks: 0, maxTurn: 0, worst: [] }
  for (const l of lines) {
    const n = l.sx.length
    if (n < 3) continue
    out.lines++
    let px = 0
    let pz = 0
    let have = false
    for (let i = 0; i + 1 < n; i++) {
      const dx = l.sx[i + 1] - l.sx[i]
      const dz = l.sz[i + 1] - l.sz[i]
      const len = Math.hypot(dx, dz)
      // A repeated point has no heading
      if (len < minSegM * 0.01) continue
      if (have) {
        const turn = Math.abs(Math.atan2(px * dz - pz * dx, px * dx + pz * dz))
        out.points++
        if (turn > CORNER_RAD) out.corners++
        else {
          if (turn > out.maxTurn) out.maxTurn = turn
          if (turn > KINK_RAD) {
            out.kinks++
            if (out.worst.length < 8) out.worst.push({ wayId: l.wayId, x: l.sx[i], z: l.sz[i], turn })
          }
        }
      }
      px = dx / len
      pz = dz / len
      have = true
    }
  }
  return out
}

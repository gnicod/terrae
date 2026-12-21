// Track follower (E1): metres along a map-matched route track -> where the vehicle stands, which way it faces, the grade
// under it. It is the bike's half of the old frame loop's place(): the same interpolation, clamps and floating-point
// order as lib/world3d/route-track's trackAt / tangentAt / gradeAt (the unit test checks every field to the bit), but
// written into the caller's objects, so following the track allocates nothing per frame. The follower does not own s:
// the vehicle does (Pose.s); the follower only holds the track, which a route swap replaces (setTrack).
import { GRADE_WINDOW_M, indexAt, type Track } from '../shared/route-track'
import type { Pose, Vec3 } from './vehicle'

/** Span either side of the rider for the direction of travel (the heading the stream and the HUD read) */
export const HEADING_HALF_M = 6
/** Span either side of the rider for the body's forward (the rider figure's yaw and lane) */
export const BODY_HALF_M = 4
/** Below this the averaged tangent says nothing and the heading is kept */
const HEADING_MIN = 0.1

/** A unit direction on the ground */
export interface Dir2 {
  x: number
  z: number
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** route-track trackAt into `out` (clamped to the track) */
export function pointInto(track: Track, d: number, out: Vec3): Vec3 {
  const dd = Math.max(0, Math.min(track.total, d))
  const i = indexAt(track, dd)
  const span = track.s[i + 1] - track.s[i]
  const t = span > 0 ? Math.min(1, Math.max(0, (dd - track.s[i]) / span)) : 0
  out.x = lerp(track.x[i], track.x[i + 1], t)
  out.y = lerp(track.y[i], track.y[i + 1], t)
  out.z = lerp(track.z[i], track.z[i + 1], t)
  return out
}

/** route-track trackAt(track, d).y */
export function heightAlong(track: Track, d: number): number {
  const dd = Math.max(0, Math.min(track.total, d))
  const i = indexAt(track, dd)
  const span = track.s[i + 1] - track.s[i]
  const t = span > 0 ? Math.min(1, Math.max(0, (dd - track.s[i]) / span)) : 0
  return lerp(track.y[i], track.y[i + 1], t)
}

const tA: Vec3 = { x: 0, y: 0, z: 0 }
const tB: Vec3 = { x: 0, y: 0, z: 0 }

/** route-track tangentAt into `out`: the unit direction of travel averaged over +-half metres */
export function tangentInto(track: Track, d: number, half: number, out: Dir2): Dir2 {
  pointInto(track, d - half, tA)
  pointInto(track, d + half, tB)
  let tx = tB.x - tA.x
  let tz = tB.z - tA.z
  let len = Math.hypot(tx, tz)
  if (len < 1e-6) {
    const i = indexAt(track, d)
    tx = track.x[i + 1] - track.x[i]
    tz = track.z[i + 1] - track.z[i]
    len = Math.hypot(tx, tz) || 1
  }
  out.x = tx / len
  out.z = tz / len
  return out
}

function gradeHeightAlong(track: Track, d: number): number {
  const ys = track.gradeY ?? track.y
  const dd = Math.max(0, Math.min(track.total, d))
  const i = indexAt(track, dd)
  const span = track.s[i + 1] - track.s[i]
  const t = span > 0 ? Math.min(1, Math.max(0, (dd - track.s[i]) / span)) : 0
  return lerp(ys[i], ys[i + 1], t)
}

/** route-track gradeAt: rise over run over `window` metres centred on d (0 on a track shorter than a metre) */
export function gradeAlong(track: Track, d: number, window = GRADE_WINDOW_M): number {
  const a = Math.max(0, d - window / 2)
  const b = Math.min(track.total, d + window / 2)
  if (b - a < 1) return 0
  return (gradeHeightAlong(track, b) - gradeHeightAlong(track, a)) / (b - a)
}

const travel: Dir2 = { x: 0, z: 0 }

export class TrackFollower {
  track: Track

  constructor(track: Track) {
    this.track = track
  }

  /** Route length, metres */
  get total(): number {
    return this.track.total
  }

  /** A route swap: the new track from the junction on (s is kept by the vehicle) */
  setTrack(track: Track): void {
    this.track = track
  }

  /** m clamped onto the track */
  clamp(m: number): number {
    return Math.max(0, Math.min(this.track.total, m))
  }

  gradeAt(s: number): number {
    return gradeAlong(this.track, s)
  }

  /**
   * The pose's spatial fields at pose.s: position, heading (kept when the track gives no direction there), the body's
   * forward and pitch, the grade. False (pose untouched) on a track with fewer than two samples.
   */
  place(pose: Pose): boolean {
    const track = this.track
    if (track.n < 2) return false
    const s = pose.s
    pointInto(track, s, pose.pos)
    tangentInto(track, s, HEADING_HALF_M, travel)
    if (Math.hypot(travel.x, travel.z) > HEADING_MIN) pose.heading = Math.atan2(travel.x, -travel.z)
    tangentInto(track, s, BODY_HALF_M, pose.fwd)
    pose.grade = gradeAlong(track, s)
    pose.pitch = Math.atan(pose.grade)
    return true
  }
}

// E1: the follower is the old place() and RiderRig.place, allocation-free. route-track's trackAt / tangentAt / gradeAt are the
// oracle: every field must match to the bit (toBe, not toBeCloseTo), at sample seams, on a degenerate stretch and at both ends.
import { describe, expect, it } from 'vitest'
import { gradeAt, tangentAt, trackAt, type Track } from '../shared/route-track'
import { BODY_HALF_M, HEADING_HALF_M, TrackFollower, gradeAlong, pointInto, tangentInto } from './track-follower'
import { restPose } from './vehicle'

/** A uniform 5 m track over a bend and a climb, the last step short (as resampleRoute leaves it), two samples on one spot */
function testTrack(): Track {
  const step = 5
  const n = 241
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    s[i] = i === n - 1 ? (n - 2) * step + 2.3 : i * step
    const a = s[i] / 300
    x[i] = Math.sin(a) * 300 + s[i] * 0.1
    z[i] = -Math.cos(a) * 300
    y[i] = 0.06 * s[i] + 3 * Math.sin(s[i] / 40)
  }
  // A stopped stretch: samples 100 and 101 on one spot (the tangent falls back to the segment, then to 0 / 1)
  x[101] = x[100]
  z[101] = z[100]
  return { n, s, x, z, y, baseAlt: 0, total: s[n - 1], truncated: false, routeTotal: s[n - 1] }
}

const probes = (t: Track): number[] => {
  const out = [-50, -1e-9, 0, 1e-12, 2.5, 4.999999999, 5, 5.000000001, 499, 500, 500.5, 502.5, 505, 777.77, t.total - 2.3, t.total - 1e-9, t.total, t.total + 1e-9, t.total + 40]
  for (let m = 0; m <= t.total; m += 13.37) out.push(m)
  return out
}

describe('track follower', () => {
  const t = testTrack()

  it('pointInto is trackAt to the bit, clamped at both ends', () => {
    const o = { x: 0, y: 0, z: 0 }
    for (const d of probes(t)) {
      const r = trackAt(t, d)
      pointInto(t, d, o)
      expect([o.x, o.y, o.z]).toEqual([r.x, r.y, r.z])
    }
  })

  it('tangentInto is tangentAt to the bit, the stopped stretch included', () => {
    const o = { x: 0, z: 0 }
    for (const half of [BODY_HALF_M, HEADING_HALF_M, 10, 60, 0]) {
      for (const d of probes(t)) {
        const [tx, tz] = tangentAt(t, d, half)
        tangentInto(t, d, half, o)
        expect(o.x).toBe(tx)
        expect(o.z).toBe(tz)
      }
    }
    // half 0 on the stopped spot: the fallback segment has no length, the direction is 0, 0 (no NaN)
    tangentInto(t, 500.5, 0, o)
    expect(Number.isNaN(o.x) || Number.isNaN(o.z)).toBe(false)
  })

  it('gradeAlong is gradeAt to the bit', () => {
    for (const d of probes(t)) expect(gradeAlong(t, d)).toBe(gradeAt(t, d))
    expect(gradeAlong(t, 100, 0.5)).toBe(0)
  })

  it('place fills the pose as the old place() and RiderRig.place did', () => {
    const f = new TrackFollower(t)
    const pose = restPose()
    let heading = 0
    for (const d of probes(t)) {
      pose.s = d
      expect(f.place(pose)).toBe(true)
      const p = trackAt(t, d)
      const [hx, hz] = tangentAt(t, d, 6)
      if (Math.hypot(hx, hz) > 0.1) heading = Math.atan2(hx, -hz)
      const [bx, bz] = tangentAt(t, d, 4)
      expect([pose.pos.x, pose.pos.y, pose.pos.z]).toEqual([p.x, p.y, p.z])
      expect(pose.heading).toBe(heading)
      expect([pose.fwd.x, pose.fwd.z]).toEqual([bx, bz])
      expect(pose.pitch).toBe(Math.atan(gradeAt(t, d)))
      expect(pose.grade).toBe(gradeAt(t, d))
      expect(Number.isFinite(pose.pos.x + pose.pos.y + pose.pos.z + pose.heading + pose.pitch)).toBe(true)
    }
  })

  it('a seam between samples moves the rider continuously', () => {
    const f = new TrackFollower(t)
    const a = restPose(500 - 1e-7)
    const b = restPose(500 + 1e-7)
    f.place(a)
    f.place(b)
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z)).toBeLessThan(1e-5)
    expect(Math.abs(a.heading - b.heading)).toBeLessThan(1e-6)
  })

  it('the route end clamps: no NaN past it, the heading of the last stretch', () => {
    const f = new TrackFollower(t)
    const end = restPose(t.total)
    const past = restPose(t.total + 100)
    f.place(end)
    f.place(past)
    expect([past.pos.x, past.pos.y, past.pos.z]).toEqual([end.pos.x, end.pos.y, end.pos.z])
    expect(past.pos.x).toBe(t.x[t.n - 1])
    expect(past.pos.z).toBe(t.z[t.n - 1])
    expect(Number.isFinite(past.heading) && Number.isFinite(past.pitch)).toBe(true)
    expect(f.clamp(t.total + 5)).toBe(t.total)
    expect(f.clamp(-5)).toBe(0)
  })

  it('a track under two samples leaves the pose alone; a swap reads the new track', () => {
    const f = new TrackFollower({ n: 1, s: new Float64Array(1), x: new Float64Array(1), z: new Float64Array(1), y: new Float64Array(1), baseAlt: 0, total: 0, truncated: false, routeTotal: 0 })
    const pose = restPose(10)
    pose.pos.x = 7
    expect(f.place(pose)).toBe(false)
    expect(pose.pos.x).toBe(7)
    f.setTrack(t)
    expect(f.place(pose)).toBe(true)
    expect(pose.pos.x).toBe(trackAt(t, 10).x)
    expect(f.total).toBe(t.total)
  })
})

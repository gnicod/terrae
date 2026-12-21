import { describe, expect, it } from 'vitest'
import { ELEV_MAX, ELEV_MIN, LOOK_AIM_MS, LOOK_COOLDOWN_MS, LOOK_RAD_PER_PX, LOOK_RETURN_MS, ZOOM_MAX, ZOOM_MIN, idleLook, isLooking, lookDrag, lookTick, lookZoom, orbit } from './camera-look'

const pivot = { x: 0, y: 1, z: 0 }
// The normal chase camera: 7 m behind (-x), 2 m up; looking 15 m ahead
const cam = { x: -7, y: 3, z: 0 }
const ahead = { x: 15, y: 1, z: 0 }
const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

describe('free look: orbit', () => {
  it('idle is exactly the normal view', () => {
    expect(orbit(pivot, cam, ahead, idleLook())).toEqual({ pos: cam, look: ahead })
    expect(isLooking(idleLook())).toBe(false)
  })

  it('a drag orbits around the rider at the same distance and looks at the rider; yaw is a full circle', () => {
    const half = lookTick(lookDrag(idleLook(), -Math.PI / LOOK_RAD_PER_PX, 0, 0), LOOK_AIM_MS) // half a turn, aim settled
    const o = orbit(pivot, cam, ahead, half)
    expect(o.pos.x).toBeCloseTo(7, 6)
    expect(o.pos.z).toBeCloseTo(0, 6)
    expect(dist(o.pos, pivot)).toBeCloseTo(dist(cam, pivot), 6)
    expect(o.look).toEqual(pivot)
    const full = lookDrag(half, -Math.PI / LOOK_RAD_PER_PX, 0, 0)
    expect(orbit(pivot, cam, ahead, full).pos.x).toBeCloseTo(cam.x, 6)
  })

  it('pitch is clamped: never under the ground, never over the top', () => {
    const up = orbit(pivot, cam, ahead, lookDrag(idleLook(), 0, 100_000, 0))
    expect(Math.asin((up.pos.y - pivot.y) / dist(up.pos, pivot))).toBeCloseTo(ELEV_MAX, 6)
    expect(up.pos.x).toBeLessThan(0) // still behind: no flip over the top
    const down = orbit(pivot, cam, ahead, lookDrag(idleLook(), 0, -100_000, 0))
    expect(Math.asin((down.pos.y - pivot.y) / dist(down.pos, pivot))).toBeCloseTo(ELEV_MIN, 6)
  })

  it('zoom scales the boom within limits', () => {
    let s = lookZoom(idleLook(), 100, 0)
    expect(s.zoom).toBe(ZOOM_MAX)
    s = lookZoom(s, 0.0001, 0)
    expect(s.zoom).toBe(ZOOM_MIN)
    expect(dist(orbit(pivot, cam, ahead, s).pos, pivot)).toBeCloseTo(dist(cam, pivot) * ZOOM_MIN, 6)
  })
})

describe('free look: the aim', () => {
  it('a look starts with the aim the camera has (the normal target), then turns onto the rider', () => {
    const s = lookDrag(idleLook(), 50, 0, 0)
    expect(orbit(pivot, cam, ahead, s).look).toEqual(ahead)
    const half = orbit(pivot, cam, ahead, lookTick(s, LOOK_AIM_MS / 2)).look
    expect(half.x).toBeCloseTo((ahead.x + pivot.x) / 2, 6)
    expect(orbit(pivot, cam, ahead, lookTick(s, LOOK_AIM_MS)).look).toEqual(pivot)
  })

  it('reduced motion: the aim is on the rider at once', () => {
    expect(orbit(pivot, cam, ahead, lookTick(lookDrag(idleLook(), 50, 0, 0), 1, true)).look).toEqual(pivot)
  })
})

describe('free look: the way back', () => {
  const looked = lookDrag(idleLook(), 200, 50, 1000)

  it('holds for the cooldown, then eases back over about a second, then resets', () => {
    expect(lookTick(looked, 1000 + LOOK_COOLDOWN_MS).blend).toBe(1)
    const mid = lookTick(looked, 1000 + LOOK_COOLDOWN_MS + LOOK_RETURN_MS / 2)
    expect(mid.blend).toBeCloseTo(0.5, 6)
    const late = lookTick(looked, 1000 + LOOK_COOLDOWN_MS + LOOK_RETURN_MS * 0.9)
    expect(late.blend).toBeGreaterThan(0)
    expect(late.blend).toBeLessThan(0.1)
    expect(lookTick(looked, 1000 + LOOK_COOLDOWN_MS + LOOK_RETURN_MS)).toEqual(idleLook())
  })

  it('eases: no snap at either end', () => {
    const t0 = 1000 + LOOK_COOLDOWN_MS
    const b1 = lookTick(looked, t0 + 16).blend
    expect(1 - b1).toBeLessThan(0.01)
    const b2 = lookTick(looked, t0 + LOOK_RETURN_MS - 16).blend
    expect(b2).toBeLessThan(0.01)
  })

  it('reduced motion: back at once after the cooldown', () => {
    expect(lookTick(looked, 1000 + LOOK_COOLDOWN_MS + 1, true)).toEqual(idleLook())
  })

  it('a new drag during the way back carries on from where the camera is, position and aim', () => {
    const settled = lookTick(looked, 1000 + LOOK_AIM_MS)
    const mid = lookTick(settled, 1000 + LOOK_COOLDOWN_MS + LOOK_RETURN_MS / 2)
    const seen = orbit(pivot, cam, ahead, mid)
    const again = lookDrag(mid, 0, 0, 5000)
    expect(again.blend).toBe(1)
    const now = orbit(pivot, cam, ahead, again)
    for (const k of ['x', 'y', 'z'] as const) {
      expect(now.pos[k]).toBeCloseTo(seen.pos[k], 6)
      expect(now.look[k]).toBeCloseTo(seen.look[k], 6)
    }
    // then the aim turns back onto the rider, smoothly
    const later = orbit(pivot, cam, ahead, lookTick(again, 5000 + LOOK_AIM_MS / 2))
    expect(dist(later.look, pivot)).toBeLessThan(dist(now.look, pivot))
    expect(orbit(pivot, cam, ahead, lookTick(again, 5000 + LOOK_AIM_MS)).look).toEqual(pivot)
    // and the cooldown restarts from the new input
    expect(lookTick(again, 5000 + LOOK_COOLDOWN_MS - 1).blend).toBe(1)
  })
})

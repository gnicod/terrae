import { describe, expect, it } from 'vitest'

describe('the ground at a tunnel portal', () => {
  const tunnel = [{ s0: 1000, s1: 1500, kind: 'tunnel' as const }]
  it('meets the portal face beside the cut and over the tube, leaves the road cut open, fades away', async () => {
    const { portalGround, PORTAL_TOP_M } = await import('./corridor')
    const road = 300
    // Over the tube just inside the exit: up to the face's top
    expect(portalGround(road + 2, 1495, 3, road, tunnel)).toBeCloseTo(road + PORTAL_TOP_M, 3)
    // At the face, beside its edges: raised to the top
    expect(portalGround(road, 1500.3, 9, road, tunnel)).toBeCloseTo(road + PORTAL_TOP_M, 1)
    // The road's cut stays open, at the face and in front of it
    expect(portalGround(road, 1500.3, 4, road, tunnel)).toBe(road)
    expect(portalGround(road, 1503, 2, road, tunnel)).toBe(road)
    // Further out in front, or far to the side: untouched
    expect(portalGround(road, 1506, 9, road, tunnel)).toBe(road)
    expect(portalGround(road, 1501, 40, road, tunnel)).toBe(road)
    // Fading between
    const mid = portalGround(road, 1502.2, 9, road, tunnel)
    expect(mid).toBeGreaterThan(road + 1)
    expect(mid).toBeLessThan(road + PORTAL_TOP_M - 1)
    // The entry too, and a hill already higher stays as it is
    expect(portalGround(road, 999.7, 9, road, tunnel)).toBeCloseTo(road + PORTAL_TOP_M, 1)
    expect(portalGround(road + 30, 1501, 9, road, tunnel)).toBe(road + 30)
  })
})

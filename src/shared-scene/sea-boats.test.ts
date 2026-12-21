import { describe, expect, it } from 'vitest'
import { buildSeaBoats, buildSeaBoatsSteps, type SeaBoatsInput } from './sea-boats'

describe('open sea boats', () => {
  it('places sailboats with elevated sails and motor boats offshore, skipping nearshore or land', () => {
    const out = buildSeaBoats({
      bounds: { minX: 0, minZ: 0, maxX: 1600, maxZ: 1600 },
      owns: () => true,
      roadDist: (x) => x,
      openSeaLevelAt: (x) => (x >= 100 ? 0 : null),
      lean: false,
      seed: 12345,
    })
    expect(out.sailing).toBeGreaterThan(0)
    expect(out.sailing + out.motor).toBeGreaterThanOrEqual(2)
    expect(out.geometry).not.toBeNull()
    const pos = out.geometry!.attributes.position
    let maxY = -Infinity
    let minX = Infinity
    for (let i = 0; i < pos.count; i++) {
      maxY = Math.max(maxY, pos.getY(i))
      minX = Math.min(minX, pos.getX(i))
    }
    // Sailboat mast / billowing sail tops exceed 8 m above sea level; boats stay outside the 85 m coastal buffer
    expect(maxY).toBeGreaterThan(8)
    expect(minX).toBeGreaterThan(70)
  })

  it('returns null geometry when openSeaLevelAt is null or roads are too close', () => {
    expect(
      buildSeaBoats({
        bounds: { minX: 0, minZ: 0, maxX: 1200, maxZ: 1200 },
        owns: () => true,
        roadDist: () => 40,
        openSeaLevelAt: () => 0,
        lean: false,
        seed: 7,
      }).geometry,
    ).toBeNull()

    expect(
      buildSeaBoats({
        bounds: { minX: 0, minZ: 0, maxX: 1200, maxZ: 1200 },
        owns: () => true,
        roadDist: () => 300,
        openSeaLevelAt: () => null,
        lean: false,
        seed: 7,
      }).geometry,
    ).toBeNull()
  })

  it('partitions deterministically across chunk boundaries without duplicates', () => {
    const common = {
      roadDist: () => 400,
      openSeaLevelAt: () => 0,
      lean: false,
      seed: 99,
    }
    const whole = buildSeaBoats({ ...common, bounds: { minX: 0, minZ: 0, maxX: 800, maxZ: 800 }, owns: () => true })
    const left = buildSeaBoats({ ...common, bounds: { minX: 0, minZ: 0, maxX: 800, maxZ: 800 }, owns: (x) => x < 400 })
    const right = buildSeaBoats({ ...common, bounds: { minX: 0, minZ: 0, maxX: 800, maxZ: 800 }, owns: (x) => x >= 400 })
    expect(left.sailing + right.sailing).toBe(whole.sailing)
    expect(left.motor + right.motor).toBe(whole.motor)
  })
})

describe('coastal moorings', () => {
  const bounds = { minX: 0, minZ: 0, maxX: 600, maxZ: 600 }
  const sea = (x: number) => x >= 64 && x < 320 ? 0 : null
  const coast = { bounds, features: [], waterAt: sea, toLngLat: () => [3.2, 42.3] }
  const input: SeaBoatsInput = { bounds, coast, lean: true, seed: 1, owns: () => true,
    roadDist: x => x, openSeaLevelAt: () => null }

  it('keeps fishing boats, buoys and the sway envelope in the bay, batched and repeatable', () => {
    const out = buildSeaBoats(input)
    expect(out.moored).toBe(5)
    expect(out.sailing + out.motor).toBe(0)
    const p = out.geometry!.getAttribute('position')
    expect(p.count / 3).toBeLessThan(1600)
    for (let i = 0; i < p.count; i++) expect(p.getX(i)).toBeGreaterThan(65.65)
    const steps = buildSeaBoatsSteps(input)
    let n = 0
    for (;;) {
      const r = steps.next()
      if (r.done) {
        expect(r.value.geometry!.getAttribute('position').array).toEqual(p.array)
        break
      }
      n++
    }
    expect(n).toBeGreaterThanOrEqual(5)
  })

  it('keeps the existing marina, breakwater, slipway and pier clear', () => {
    for (const kind of ['marina', 'breakwater', 'slipway', 'pier'] as const) {
      const feature = { kind, id: 'w1', tags: {}, line: [[60, 0], [130, 600]] as Array<[number, number]> }
      expect(buildSeaBoats({ ...input, coast: { ...coast, features: [feature] } }).geometry).toBeNull()
    }
    expect(buildSeaBoats({ ...input, blockedAt: () => true }).geometry).toBeNull()
    expect(buildSeaBoats({ ...input, owns: () => false }).geometry).toBeNull()
    expect(buildSeaBoats({ ...input, coast: { ...coast, waterAt: x => x > 70 && x < 90 ? 0 : null } }).geometry).toBeNull()
    expect(buildSeaBoats({ ...input, roadDist: () => 10 }).geometry).toBeNull()
  })
})

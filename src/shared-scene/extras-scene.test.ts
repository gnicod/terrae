import { describe, expect, it } from 'vitest'
import { buildExtras, clearSpot, EXTRAS_DRAWN } from './extras-scene'
import type { WorldExtra } from './extras-source'

const base = { groundY: () => 0, owns: () => true, roadDist: () => 50, countryAt: () => 'FR', lean: false, seed: 1 }

describe('OSM extras in a chunk', () => {
  it('draws only what OSM gives, by kind', () => {
    const extras: WorldExtra[] = [
      { kind: 'wall', id: 'w1', line: [[0, 0], [20, 0]], tags: { wall: 'dry_stone' } },
      { kind: 'power_line', id: 'w2', line: [[0, 50], [300, 50], [600, 60]], tags: {} },
      { kind: 'wind_turbine', id: 'n1', point: [100, 400], tags: { height: '150' } },
      { kind: 'memorial', id: 'n2', point: [10, 10], tags: {} },
      { kind: 'aerialway', id: 'w3', line: [[0, 0], [500, 0]], tags: { aerialway: 'goods' } },
    ]
    const out = buildExtras({ ...base, extras })
    expect(out.stats.wall).toBe(20)
    expect(out.stats.pylons).toBe(3)
    expect(out.stats['cable spans']).toBe(2)
    expect(out.turbines.length).toBe(1)
    expect(out.stats.memorials).toBe(1)
    // A goods ropeway is not a ski lift
    expect(out.stats['lift towers']).toBeUndefined()
    expect(out.props).not.toBeNull()
    expect(out.cables).not.toBeNull()
  })
  it('keeps to its reach from the road and its own ground', () => {
    const extras: WorldExtra[] = [{ kind: 'fountain', id: 'n3', point: [0, 0], tags: {} }]
    expect(buildExtras({ ...base, roadDist: () => 2000, extras }).stats.fountains).toBeUndefined()
    expect(buildExtras({ ...base, owns: () => false, extras }).stats.fountains).toBeUndefined()
  })
  it('draws the landmarks seen from afar, by their tags, and nothing for an untyped tower', () => {
    const extras: WorldExtra[] = [
      { kind: 'tower', id: 'n10', point: [0, 0], tags: { 'tower:type': 'communication', height: '50' } },
      { kind: 'tower', id: 'n11', point: [50, 0], tags: { 'tower:type': 'communication', 'tower:construction': 'lattice' } },
      { kind: 'tower', id: 'n12', point: [90, 0], tags: {} },
      { kind: 'tower', id: 'n13', point: [120, 0], tags: { 'tower:type': 'observation' } },
      { kind: 'mast', id: 'n14', point: [200, 0], tags: { height: '9000' } },
      { kind: 'mast', id: 'n20', point: [250, 0], tags: { height: '13', location: 'roof' } },
      { kind: 'mast', id: 'n21', point: [260, 0], tags: { height: '3.5', 'tower:type': 'communication' } },
      { kind: 'mast', id: 'n22', point: [270, 0], tags: { 'tower:type': 'lighting' } },
      { kind: 'tower', id: 'n23', point: [280, 0], tags: { 'tower:type': 'diving', height: '1.5' } },
      { kind: 'observatory', id: 'n15', point: [300, 0], tags: {} },
      { kind: 'lighthouse', id: 'n16', point: [400, 0], tags: {} },
      { kind: 'headframe', id: 'n17', point: [500, 0], tags: {} },
      { kind: 'water_tower', id: 'n18', point: [600, 0], tags: {} },
      { kind: 'monument', id: 'n19', point: [700, 0], tags: {} },
    ]
    const out = buildExtras({ ...base, roadDist: () => 500, extras })
    expect(out.stats['telecom towers']).toBe(2)
    expect(out.stats.lookouts).toBe(1)
    expect(out.stats.masts).toBe(1)
    expect(out.stats['floodlight masts']).toBe(1)
    expect(out.stats.observatories).toBe(1)
    expect(out.stats.lighthouses).toBe(1)
    expect(out.stats.headframes).toBe(1)
    expect(out.stats['water towers']).toBe(1)
    expect(out.stats.monuments).toBe(1)
    expect(out.stats['stone towers']).toBeUndefined()
    // The silly height is ignored: the mast stands at its 25 m default, guyed to the ground; the roof mast is left to its building
    const pos = out.props!.attributes.position
    let top = 0
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - 200) < 2 && Math.abs(pos.getZ(i)) < 2) top = Math.max(top, pos.getY(i))
    expect(top).toBeCloseTo(25, 0)
    expect(out.cables!.attributes.position.count).toBe(12)
    for (let i = 0; i < pos.count; i++) expect(Number.isFinite(pos.getY(i))).toBe(true)
  })
  it('builds harbours: piers and pontoons, breakwaters, slipways, boats moored only in a marina', () => {
    const marina: WorldExtra = { kind: 'marina', id: 'w30', line: [[0, 0], [200, 0], [200, 200], [0, 200], [0, 0]], tags: {} }
    const extras: WorldExtra[] = [
      marina,
      { kind: 'pier', id: 'w31', line: [[100, 10], [100, 90]], tags: {} },
      { kind: 'pier', id: 'w32', line: [[400, 10], [400, 90]], tags: {} },
      { kind: 'pier', id: 'w33', line: [[500, 0], [520, 0], [520, 10], [500, 10], [500, 0]], tags: {} },
      { kind: 'breakwater', id: 'w34', line: [[0, 300], [150, 300]], tags: {} },
      { kind: 'slipway', id: 'w35', line: [[600, 0], [600, 20]], tags: {} },
    ]
    const out = buildExtras({ ...base, extras })
    expect(out.stats['pier m']).toBe(160)
    expect(out.stats.piers).toBe(3)
    expect(out.stats['breakwater m']).toBe(150)
    expect(out.stats.slipways).toBe(1)
    const boats = (out.stats['sailing boats'] ?? 0) + (out.stats['motor boats'] ?? 0)
    // 80 m of pier in the marina: 19 berths a side, about four in five taken; none at the pier outside it
    expect(boats).toBeGreaterThan(20)
    expect(boats).toBeLessThanOrEqual(38)
    const pos = out.props!.attributes.position
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getY(i))).toBe(true)
      // Nothing moored by the pier outside the marina (x = 400)
      if (Math.abs(pos.getX(i) - 400) < 30) expect(Math.abs(pos.getX(i) - 400)).toBeLessThan(2)
    }
  })
  it('the chunk hands buildExtras every kind it draws', () => {
    for (const k of ['mast', 'tower', 'observatory', 'lighthouse', 'headframe', 'water_tower', 'monument', 'pier', 'breakwater', 'slipway', 'marina', 'wall', 'wind_turbine'] as const) expect(EXTRAS_DRAWN).toContain(k)
  })
  it('closes a valley with a dam wall from the abutments down, a weir across a river, snow fences and nets on their lines', () => {
    // A V valley: the ground at 0 at x = 0, rising 1 m per metre either side
    const groundY = (x: number) => Math.abs(x)
    const extras: WorldExtra[] = [
      { kind: 'dam', id: 'w40', line: [[-60, 0], [60, 0]], tags: {} },
      { kind: 'weir', id: 'w41', line: [[-5, 300], [5, 300]], tags: {} },
      { kind: 'snow_fence', id: 'w42', line: [[0, 500], [30, 500]], tags: {} },
      { kind: 'snow_net', id: 'w43', line: [[0, 600], [40, 600]], tags: {} },
    ]
    const out = buildExtras({ ...base, groundY, extras })
    // The wall where the valley is more than 1.5 m below the 60 m crest
    expect(out.stats['dam m']).toBeGreaterThan(100)
    expect(out.stats['weir m']).toBe(10)
    expect(out.stats['snow fence m']).toBe(30)
    expect(out.stats['snow net m']).toBe(40)
    const pos = out.props!.attributes.position
    let top = -Infinity
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i)) < 10) top = Math.max(top, pos.getY(i))
    expect(top).toBeCloseTo(61.1, 1)
  })
  it('draws a fence in town or by the sea as a metal railing, a farm fence elsewhere', () => {
    const extras: WorldExtra[] = [{ kind: 'fence', id: 'w50', line: [[0, 0], [20, 0]], tags: {} }, { kind: 'fence', id: 'w51', line: [[0, 500], [20, 500]], tags: {} }]
    const out = buildExtras({ ...base, urban: (_x, z) => z < 100, extras })
    expect(out.stats.fence).toBe(40)
    expect(out.stats['railing m']).toBeCloseTo(20, 0)
  })
  it('draws village wells, lavoirs and fountains drawn as areas, the basin at its drawn size', () => {
    const small: WorldExtra[] = [{ kind: 'fountain', id: 'w1', point: [0, 0], tags: { size: '3' } }]
    const big: WorldExtra[] = [{ kind: 'fountain', id: 'w2', point: [0, 0], tags: { size: '7' } }]
    const wide = (o: ReturnType<typeof buildExtras>) => {
      const pos = o.props!.attributes.position
      let w = 0
      for (let i = 0; i < pos.count; i++) w = Math.max(w, Math.abs(pos.getX(i)))
      return w
    }
    const a = buildExtras({ ...base, extras: small })
    const b = buildExtras({ ...base, extras: big })
    expect(a.stats.fountains).toBe(1)
    expect(wide(b)).toBeGreaterThan(wide(a) + 1.5)
    const out = buildExtras({ ...base, extras: [
      { kind: 'water_well', id: 'n3', point: [0, 30], tags: {} },
      { kind: 'lavoir', id: 'w4', point: [0, 60], tags: { size: '9' } },
    ] })
    expect(out.stats.wells).toBe(1)
    expect(out.stats.lavoirs).toBe(1)
    expect(EXTRAS_DRAWN).toContain('lavoir')
    expect(EXTRAS_DRAWN).toContain('water_well')
  })
  it('says which kind the road-clearance rule kept off a road', () => {
    const extras: WorldExtra[] = [{ kind: 'fountain', id: 'n5', point: [0, 0], tags: {} }]
    const out = buildExtras({ ...base, blockedAt: () => true, extras })
    expect(out.stats['kept off a road: fountain']).toBe(1)
  })
  it('moves a fountain a few metres off a street corridor instead of losing it', () => {
    // A corridor along z = 0, 3 m each side of it, 3.2 m for the pillar: the fountain stands at z = 1
    const blocked = (_x: number, z: number) => Math.abs(z) < 3
    const spot = clearSpot(0, 1, 1.8, blocked)!
    expect(Math.abs(spot[1])).toBeGreaterThanOrEqual(3)
    expect(Math.hypot(spot[0], spot[1] - 1)).toBeLessThan(5.01)
    expect(clearSpot(0, 20, 1.8, blocked)).toEqual([0, 20])
    expect(clearSpot(0, 1, 1.8, () => true)).toBeNull()
    const extras: WorldExtra[] = [{ kind: 'fountain', id: 'n6', point: [0, 1], tags: {} }]
    const out = buildExtras({ ...base, blockedAt: (_x, _y, z) => Math.abs(z) < 3, extras })
    expect(out.stats['moved off a road']).toBe(1)
    expect(out.stats['kept off a road']).toBeUndefined()
    expect(out.stats.fountains).toBe(1)
  })
  it('checks the actual GPU positions when a stone wall rounds into a road', () => {
    // At 6.4 km the near edge of a dry stone wall can move by 0.2 mm
    // when the renderer stores it. The opposite face should survive.
    const z = -6444.6798
    const extras: WorldExtra[] = [{ kind: 'wall', id: 'w74', line: [[0, z], [12, z]], tags: { wall: 'dry_stone' } }]
    const blockedAt = (_x: number, _y: number, pz: number) => pz <= -6445
    expect(blockedAt(0, 0, z - .32)).toBe(false)
    expect(blockedAt(0, 0, Math.fround(z - .32))).toBe(true)
    const out = buildExtras({ ...base, extras, blockedAt })
    const pos = out.props!.getAttribute('position')
    expect(pos.count).toBeGreaterThan(0)
    for (let i = 0; i < pos.count; i++) expect(pos.getZ(i)).toBeGreaterThan(-6445)
    out.props!.dispose()
  })
  it('checks a pier deck spanning a lane between its supports, including vertical clearance', () => {
    const extras: WorldExtra[] = [{ kind: 'pier', id: 'w73', line: [[0, 0], [12, 0]], tags: {} }]
    const deck = (water: number) => buildExtras({
      ...base, extras, waterLevelAt: () => water,
      blockedAt: (x, y) => Math.abs(x - 6) < 1.2 && y >= 0 && y <= 3,
    })
    expect(deck(0).stats['triangles gapped at roads']).toBeGreaterThan(0)
    expect(deck(8).stats['triangles gapped at roads']).toBeUndefined()
  })
  it('gaps walls across narrow side roads and keeps pylons and turbines out of standing buildings while keeping overhead cables', () => {
    const occupied: Array<{ x: number; z: number; r: number }> = []
    const extras: WorldExtra[] = [
      // A 12 m wall crossing a narrow 2.4 m side lane centred at x = 6
      { kind: 'wall', id: 'w70', line: [[0, 40], [12, 40]], tags: { wall: 'dry_stone' } },
      // A power line whose middle tower (150, 80) lands inside a house footprint, while end towers are clear
      { kind: 'power_line', id: 'w71', line: [[0, 80], [150, 80], [300, 80]], tags: {} },
      // A wind turbine mapped inside a building block vs one in an open field
      { kind: 'wind_turbine', id: 'n72', point: [150, 80], tags: { height: '100' } },
      { kind: 'wind_turbine', id: 'n73', point: [260, 200], tags: { height: '100' } },
    ]
    const out = buildExtras({
      ...base,
      extras,
      blockedAt: (x, _y, z) => Math.abs(z - 40) < 5 && Math.abs(x - 6) < 1.3,
      offBuilding: (x, z, r = 0.6) => Math.hypot(x - 150, z - 80) > 12 + r,
      occupiedOut: occupied,
    })
    // Only the 2 clear pylons are built, yet both cable spans still string overhead
    expect(out.stats.pylons).toBe(2)
    expect(out.stats['cable spans']).toBe(2)
    // Only the open-field turbine is built; the building-trapped turbine is skipped
    expect(out.turbines.length).toBe(1)
    expect(out.stats['kept off a building']).toBe(1)
    expect(occupied.length).toBe(3)
    // No wall triangle spans across the narrow side lane at x = 6, z = 40
    const pos = out.props!.attributes.position
    for (let i = 0; i + 2 < pos.count; i += 3) {
      if (Math.abs(pos.getZ(i) - 40) > 2) continue
      const mx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3
      expect(Math.abs(mx - 6)).toBeGreaterThan(1.2)
    }
  })
  it('floats piers and moored boats on waterLevelAt over carved seabeds, moors along closed-area piers and empty marinas, and supports point marinas', () => {
    // Carved seabed at -5 m with rendered sea surface at 0 m
    const carvedGround = (x: number) => (x < 0 ? 2 : -5)
    const waterLevelAt = (x: number, z: number) => (x >= 10 && x <= 300 && z >= 0 && z <= 300 ? 0 : null)
    // 1) Closed-area pier inside a polygon marina over carved seabed
    const closedPier = buildExtras({
      ...base,
      groundY: carvedGround,
      waterLevelAt,
      extras: [
        { kind: 'marina', id: 'm1', line: [[10, 10], [220, 10], [220, 220], [10, 220], [10, 10]], tags: {} },
        { kind: 'pier', id: 'p1', line: [[40, 60], [120, 60], [120, 72], [40, 72], [40, 60]], tags: {} },
      ],
    })
    const closedBoats = (closedPier.stats['sailing boats'] ?? 0) + (closedPier.stats['motor boats'] ?? 0)
    expect(closedBoats).toBeGreaterThan(8)
    // Boat mast tops and deck sit at sea surface height (~0 m + cabin/mast), NOT submerged around -5 m
    const cp = closedPier.props!.attributes.position
    let minDeckY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < cp.count; i++) {
      minDeckY = Math.min(minDeckY, cp.getY(i))
      maxY = Math.max(maxY, cp.getY(i))
    }
    expect(maxY).toBeGreaterThan(5)
    expect(minDeckY).toBeCloseTo(-2, 0)

    // 2) Polygon marina with NO inner pontoon piers (fills basin water cleanly, skips dry land x < 40)
    const basin = buildExtras({
      ...base,
      groundY: (x: number) => (x < 40 ? 2.5 : -4),
      waterLevelAt: (x: number) => (x >= 40 ? 0 : null),
      extras: [{ kind: 'marina', id: 'm2', line: [[0, 0], [180, 0], [180, 140], [0, 140], [0, 0]], tags: {} }],
    })
    const basinBoats = (basin.stats['sailing boats'] ?? 0) + (basin.stats['motor boats'] ?? 0)
    expect(basinBoats).toBeGreaterThan(10)
    const bp = basin.props!.attributes.position
    for (let i = 0; i < bp.count; i++) expect(bp.getX(i)).toBeGreaterThanOrEqual(30)

    // 3) Point marina node
    const pointMarina = buildExtras({
      ...base,
      groundY: () => -3,
      waterLevelAt: () => 0,
      extras: [{ kind: 'marina', id: 'n90', point: [120, 120], tags: {} }],
    })
    expect((pointMarina.stats['sailing boats'] ?? 0) + (pointMarina.stats['motor boats'] ?? 0)).toBeGreaterThan(4)
  })
  it('moors boats on multi-pier marina clusters without an OSM marina tag while keeping isolated piers empty', () => {
    const out = buildExtras({
      ...base,
      groundY: () => -4,
      waterLevelAt: () => 0,
      extras: [
        { kind: 'pier', id: 'p10', line: [[0, 0], [100, 0]], tags: {} },
        { kind: 'pier', id: 'p11', line: [[0, 30], [100, 30]], tags: {} },
        { kind: 'pier', id: 'p12', line: [[0, 60], [100, 60]], tags: {} },
        { kind: 'pier', id: 'p13', line: [[0, 220], [100, 220]], tags: {} },
      ],
    })
    const boats = (out.stats['sailing boats'] ?? 0) + (out.stats['motor boats'] ?? 0)
    expect(boats).toBeGreaterThan(30)
    // Isolated pier at z = 220 (> 65 m away) has no moored boats beside it
    const pos = out.props!.attributes.position
    for (let i = 0; i < pos.count; i++) {
      if (Math.abs(pos.getZ(i) - 220) < 25) expect(Math.abs(pos.getZ(i) - 220)).toBeLessThan(2)
    }
  })
})

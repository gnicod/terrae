import { describe, expect, it } from 'vitest'
import { runSync } from '../shared/steps'
import type { RoadLine } from '../v2/cell-placement'
import { roofHeight, tubeSection, TUBE_ROOF_M } from '../v2/tube'
import { buildCellStructures, NETWORK_CAP, planStructures, STRUCTURES_CAP } from './cell-structures'

const B = { minX: 0, minZ: 0, maxX: 2000, maxZ: 2000 }
const DECK_Y = 40
const FLOOR_Y = 25

/** A straight road along x at z=500, one sample every 5 m, with the kinds and heights given per sample */
function road(len: number, kindAt: (i: number) => string, yAt: (i: number) => number = () => DECK_Y, cls = 'secondary', z = 500, x0 = 100, dive = false): RoadLine {
  const n = Math.floor(len / 5) + 1
  return {
    cls,
    sx: Float64Array.from({ length: n }, (_, i) => x0 + i * 5),
    sz: Float64Array.from({ length: n }, () => z),
    profile: { y: Float64Array.from({ length: n }, (_, i) => yAt(i)), kind: Array.from({ length: n }, (_, i) => kindAt(i)), dive },
  } as unknown as RoadLine
}
const plan = (lines: RoadLine[], routeDist?: (x: number, z: number, r: number) => number) => runSync(planStructures(lines, B, routeDist))
const onRoute = (_x: number, z: number) => Math.abs(z - 500)
const positions = (g: { getAttribute: (n: string) => { array: ArrayLike<number> } }) => g.getAttribute('position').array
const ys = (g: Parameters<typeof positions>[0]) => Array.from({ length: positions(g).length / 3 }, (_, i) => positions(g)[3 * i + 1])
const never = () => false

describe('tube numbers (P4)', () => {
  it('the roof is the portal height at the mouths and stays under the hill inside', () => {
    expect(roofHeight(30, 0)).toBe(TUBE_ROOF_M)
    expect(roofHeight(30, 100)).toBe(TUBE_ROOF_M)
    expect(roofHeight(5, 100)).toBeCloseTo(4.7, 5)
    expect(roofHeight(1, 100)).toBeGreaterThanOrEqual(3.6)
    const sec = tubeSection(4.4, 5)
    expect(Math.max(...sec.map((p) => p[1]))).toBeCloseTo(5, 5)
    expect(sec[0][1]).toBe(0)
  })
})

describe('bridges (P4)', () => {
  // 120 m of deck at 40 m over a valley whose floor is at 25 m
  const valley = road(240, (i) => (i >= 12 && i <= 36 ? 'bridge' : 'ground'))
  const ground = (x: number) => (x < 150 || x > 330 ? DECK_Y - 3.5 : FLOOR_Y)

  it('builds a deck, parapets both sides and piers that reach the valley floor', () => {
    const p = plan([valley])
    expect(p.items).toHaveLength(1)
    expect(p.items[0].kind).toBe('bridge')
    const built = runSync(buildCellStructures({ plan: p, groundY: (x) => ground(x), overWater: never, zoneAt: () => 'generic' }))
    expect(built.geometry).not.toBeNull()
    const y = ys(built.geometry!)
    // The slab under the road, the parapets over it
    expect(Math.max(...y)).toBeGreaterThan(DECK_Y + 0.9)
    expect(y.some((v) => Math.abs(v - (DECK_Y - 1.2)) < 0.01)).toBe(true)
    // Piers: geometry down to (a metre under) the valley floor
    expect(Math.min(...y)).toBeLessThanOrEqual(FLOOR_Y)
    expect(Math.min(...y)).toBeGreaterThanOrEqual(FLOOR_Y - 1.01)
    expect(built.info.bridges).toBe(1)
    expect(built.info.tubes).toBe(0)
    expect(built.info.tris).toBeGreaterThan(100)
    expect(built.info.tris).toBeLessThanOrEqual(p.want)
  })

  it('a short bridge gets the deck and no piers', () => {
    const short = road(60, (i) => (i >= 4 && i <= 5 ? 'bridge' : 'ground'))
    const p = plan([short])
    expect(p.items).toHaveLength(1)
    expect(p.items[0].track.total).toBeLessThan(8)
    // Even over a deep ravine: a 5 m deck stays a slab
    const built = runSync(buildCellStructures({ plan: p, groundY: () => 0, overWater: never, zoneAt: () => 'generic' }))
    const y = ys(built.geometry!)
    expect(Math.min(...y)).toBeGreaterThanOrEqual(DECK_Y - 1.21)
    expect(built.info.bridges).toBe(1)
  })

  it('a culvert under 4 m and a bridge whose middle another cell owns are not drawn', () => {
    const culvert = road(40, (i) => (i === 4 ? 'bridge' : 'ground'))
    expect(plan([culvert]).items).toHaveLength(0)
    const other = road(300, (i) => (i >= 10 && i <= 40 ? 'bridge' : 'ground'), () => DECK_Y, 'secondary', 500, 1900)
    expect(plan([other]).items).toHaveLength(0)
  })

  it('network bridges far from the route are left out, the rider\'s come first, the network keeps to its cap', () => {
    const far = road(240, (i) => (i >= 12 && i <= 36 ? 'bridge' : 'ground'), () => DECK_Y, 'secondary', 1500)
    const near = road(240, (i) => (i >= 12 && i <= 36 ? 'bridge' : 'ground'), () => DECK_Y, 'secondary', 700)
    expect(plan([far], onRoute).items).toHaveLength(0)
    const p = plan([near, valley], onRoute)
    expect(p.items).toHaveLength(2)
    expect(p.items[0].rider).toBe(true)
    expect(p.items[1].rider).toBe(false)
    // Many network bridges: at most NETWORK_CAP of them
    const lots = Array.from({ length: 40 }, (_, i) => road(240, (k) => (k >= 12 && k <= 36 ? 'bridge' : 'ground'), () => DECK_Y, 'secondary', 600 + i))
    const q = plan(lots, onRoute)
    expect(q.items.reduce((a, it) => a + it.est, 0)).toBeLessThanOrEqual(NETWORK_CAP)
    expect(q.skipped).toBeGreaterThan(0)
  })
})

describe('tunnel tubes (P4)', () => {
  const GROUND = DECK_Y + 12
  const tunnel = (dive = false, z = 500) => road(300, (i) => (i >= 10 && i <= 50 ? 'tunnel' : 'ground'), () => DECK_Y, 'secondary', z, 100, dive)

  it('a tube over the rider\'s tunnel, inside the terrain, with a floor, dashes and lamps', () => {
    const p = plan([tunnel()], onRoute)
    expect(p.items).toHaveLength(1)
    expect(p.items[0].kind).toBe('tube')
    const built = runSync(buildCellStructures({ plan: p, groundY: () => GROUND, overWater: never, zoneAt: () => 'generic' }))
    const y = ys(built.geometry!)
    expect(Math.min(...y)).toBeGreaterThanOrEqual(DECK_Y - 0.06)
    // Never through the hill, and the crown reaches the portal height
    expect(Math.max(...y)).toBeLessThan(GROUND)
    expect(Math.max(...y)).toBeCloseTo(DECK_Y + TUBE_ROOF_M, 1)
    expect(built.info.tubes).toBe(1)
    expect(built.info.tubeM).toBeGreaterThan(190)
    expect(built.info.tris).toBeGreaterThan(500)
  })

  it('under a thin hill the crown drops below the ground', () => {
    const p = plan([tunnel()], onRoute)
    const thin = DECK_Y + 4.5
    const built = runSync(buildCellStructures({ plan: p, groundY: () => thin, overWater: never, zoneAt: () => 'generic' }))
    const pos = positions(built.geometry!)
    const mid: number[] = []
    for (let k = 0; k < pos.length / 3; k++) if (pos[3 * k] > 200 && pos[3 * k] < 300) mid.push(pos[3 * k + 1])
    expect(mid.length).toBeGreaterThan(50)
    expect(Math.max(...mid)).toBeLessThanOrEqual(thin)
  })

  it('draws nothing for a dive, a network road in tunnel, a run under the minimum or a tunnel the route does not use', () => {
    expect(plan([tunnel(true)], onRoute).items).toHaveLength(0)
    expect(plan([tunnel(false, 900)], onRoute).items).toHaveLength(0)
    expect(plan([tunnel()]).items).toHaveLength(0)
    const tiny = road(60, (i) => (i >= 4 && i <= 5 ? 'tunnel' : 'ground'))
    expect(plan([tiny], onRoute).items).toHaveLength(0)
  })

  it('a long tunnel takes a coarser spacing to keep to the cap', () => {
    const long = road(8000, (i) => (i >= 10 && i <= 1500 ? 'tunnel' : 'ground'), () => DECK_Y, 'secondary', 500, 100)
    const wide = { ...B, maxX: 9000 }
    const p = runSync(planStructures([long], wide, onRoute))
    expect(p.items).toHaveLength(1)
    expect(p.items[0].step).toBeGreaterThan(4)
    expect(p.want).toBeLessThanOrEqual(STRUCTURES_CAP)
    const built = runSync(buildCellStructures({ plan: p, groundY: () => GROUND, overWater: never, zoneAt: () => 'generic' }))
    expect(built.info.tris).toBeLessThanOrEqual(STRUCTURES_CAP * 1.05)
  })

  it('the cell\'s triangles stay within the cap with a tube and bridges together', () => {
    const lines = [tunnel(), road(240, (i) => (i >= 12 && i <= 36 ? 'bridge' : 'ground'), () => DECK_Y, 'secondary', 520)]
    const p = plan(lines, onRoute)
    const built = runSync(buildCellStructures({ plan: p, groundY: () => GROUND, overWater: never, zoneAt: () => 'generic' }))
    expect(built.info.tris).toBeLessThanOrEqual(STRUCTURES_CAP)
    expect(built.info.tris).toBeLessThanOrEqual(p.want * 1.2)
  })
})

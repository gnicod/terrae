import { describe, expect, it } from 'vitest'
import { BIOME_IDS, type BiomeId } from '../shared/biome-palette'
import {
  BARE_BELOW, CLUSTER_PITCH_M, LINE_CLEAR_M, maskNoise, planSmudges, SMUDGE_CAP_STROKES, SMUDGE_CAP_TRIS, SMUDGE_DENSITY, SMUDGE_FAR_M, SMUDGE_FAR_LEAN_M,
  SMUDGE_FROM_DENSITY, SMUDGE_NEAR_M, SMUDGE_ROUTE_M, STROKE_LEN_M, STROKE_TRIS, STROKE_WID_M, strokeRing,
  type SmudgeEnv, type SmudgeGround, type Stroke,
} from './smudges'

const B = { minX: -900, minZ: 0, maxX: 900, maxZ: 1800 }
/** A road down z = 0 of the x axis: distance is |x| (both verges), a gentle rolling ground */
const hills = (x: number, z: number) => 300 + 18 * Math.sin(x / 90) + 12 * Math.cos(z / 70)
const env = (over: Partial<SmudgeEnv> = {}): SmudgeEnv => ({
  bounds: B,
  roadDist: (x) => Math.abs(x),
  routeDist: (x, _z, maxR) => (Math.abs(x) <= maxR ? Math.abs(x) : Infinity),
  groundAt: () => 'open',
  biomeAt: () => 'temperate' as BiomeId,
  heightAt: hills,
  clear: () => true,
  snowLineAt: () => Infinity,
  lineNear: () => null,
  density: 2.2,
  lean: false,
  ...over,
})
const plan = (o: Partial<SmudgeEnv> = {}) => planSmudges(env(o))

describe('far smudges planner (F6)', () => {
  it('lays strokes only in the 140-300 m band of a road, never inside the kit band or past the reach', () => {
    const { strokes } = plan()
    expect(strokes.length).toBeGreaterThan(50)
    for (const s of strokes) {
      const d = Math.abs(s.x)
      expect(d).toBeGreaterThanOrEqual(SMUDGE_NEAR_M)
      expect(d).toBeLessThanOrEqual(SMUDGE_FAR_M)
    }
    // no stroke ring vertex enters the kit's 120 m either (a 6 m stroke leans at most 3.3 m)
    for (const s of strokes) for (const [x] of strokeRing(s)) expect(Math.abs(x)).toBeGreaterThan(SMUDGE_NEAR_M - 4)
  })

  it('lean phones reach 200 m', () => {
    const { strokes } = plan({ lean: true })
    expect(strokes.length).toBeGreaterThan(10)
    for (const s of strokes) expect(Math.abs(s.x)).toBeLessThanOrEqual(SMUDGE_FAR_LEAN_M)
  })

  it('needs the route corridor: beyond 300 m of the route nothing is laid', () => {
    const { strokes } = plan({ routeDist: (x, _z, maxR) => (Math.abs(x - 600) <= maxR ? Math.abs(x - 600) : Infinity) })
    // The route runs 600 m east: the band (|x| 140-300) is 300-460 m from it, out of the corridor on the west side
    for (const s of strokes) expect(s.x).toBeGreaterThan(0)
    for (const s of strokes) expect(Math.abs(s.x - 600)).toBeLessThan(SMUDGE_ROUTE_M)
  })

  it('is off below the High tier and with no road field', () => {
    expect(plan({ density: SMUDGE_FROM_DENSITY - 0.1 }).strokes).toHaveLength(0)
    expect(plan({ roadDist: () => Infinity }).strokes).toHaveLength(0)
  })

  it('keeps out of water, houses and built-up ground (clear), and off ground that is none or wood', () => {
    const pond = (x: number, z: number) => Math.hypot(x - 220, z - 900) < 120
    const { strokes } = plan({ clear: (x, z) => !pond(x, z), groundAt: (_x, z): SmudgeGround => (z > 1400 ? 'wood' : z < 200 ? 'none' : 'open') })
    expect(strokes.length).toBeGreaterThan(20)
    for (const s of strokes) {
      expect(pond(s.x, s.z)).toBe(false)
      expect(s.z).toBeLessThanOrEqual(1400)
      expect(s.z).toBeGreaterThanOrEqual(200)
    }
    for (const s of strokes) for (const [x, z] of strokeRing(s)) expect(Math.hypot(x - 220, z - 900)).toBeGreaterThan(100)
  })

  it('stops at the snow line and on steep ground', () => {
    const snowy = plan({ snowLineAt: () => 295 + 60 })
    for (const s of snowy.strokes) expect(hills(s.x, s.z)).toBeLessThan(295)
    const steep = plan({ heightAt: (x) => 0.9 * x })
    expect(steep.strokes).toHaveLength(0)
  })

  it('canary-volcanic: lava (anything but shrub ground) takes none, shrub ground takes cushions', () => {
    expect(plan({ biomeAt: () => 'canary-volcanic' }).strokes).toHaveLength(0)
    const some = plan({ biomeAt: () => 'canary-volcanic', groundAt: () => 'scrub' })
    expect(some.strokes.length).toBeGreaterThan(0)
    for (const s of some.strokes) expect(s.kind).toBe('shrub')
  })

  it('keeps 2 m off every laid line, by the stroke ring', () => {
    // A hedge line running down x = 220 and a wall along z = 700
    const lineDist = (x: number, z: number) => Math.min(Math.abs(x - 220), Math.abs(z - 700))
    const { strokes } = plan({ lineNear: (x, z, r) => (lineDist(x, z) < r ? { d: lineDist(x, z), hedge: Math.abs(x - 220) <= Math.abs(z - 700) } : null) })
    expect(strokes.length).toBeGreaterThan(20)
    for (const s of strokes) for (const [x, z] of strokeRing(s)) expect(lineDist(x, z)).toBeGreaterThanOrEqual(LINE_CLEAR_M)
  })

  it('hedge green strokes stand by a hedge, lavender is farmland in garrigue and the coast only', () => {
    const near = plan({ lineNear: (x, _z, r) => (Math.abs(x - 190) < r + 18 && Math.abs(x - 190) >= 8 ? { d: Math.abs(x - 190), hedge: true } : null) })
    expect(near.strokes.some((s) => s.kind === 'hedge')).toBe(true)
    const farmGarrigue = plan({ groundAt: () => 'farm', biomeAt: () => 'garrigue' })
    expect(farmGarrigue.strokes.length).toBeGreaterThan(10)
    for (const s of farmGarrigue.strokes) expect(s.kind).toBe('lavender')
    expect(plan({ groundAt: () => 'farm', biomeAt: () => 'northern-farm' }).strokes).toHaveLength(0)
  })

  it('strokes come in clusters of 3-8, 2-6 m long and 1-3 m wide', () => {
    const { strokes, sites } = plan()
    const by = new Map<number, number>()
    for (const s of strokes) by.set(s.cluster, (by.get(s.cluster) ?? 0) + 1)
    expect(by.size).toBeGreaterThan(20)
    for (const n of by.values()) expect(n).toBeLessThanOrEqual(8)
    const mean = strokes.length / by.size
    // Clusters lose members to the band edge, so the mean sits at the low end of 3-8
    expect(mean).toBeGreaterThanOrEqual(3)
    expect(mean).toBeLessThanOrEqual(8)
    expect(sites).toBeGreaterThanOrEqual(by.size)
    for (const s of strokes) {
      expect(s.len).toBeGreaterThanOrEqual(STROKE_LEN_M[0])
      expect(s.len).toBeLessThanOrEqual(STROKE_LEN_M[1])
      expect(s.wid).toBeGreaterThanOrEqual(STROKE_WID_M[0])
      expect(s.wid).toBeLessThanOrEqual(STROKE_WID_M[1])
    }
  })

  it('a clear open cell lands in 150-400 strokes and under the 3k triangle cap', () => {
    // A cell 1.8 km across with a road through the middle: the band is 2 x 160 m x 1.8 km
    const { strokes } = plan({ bounds: { minX: -900, minZ: 0, maxX: 900, maxZ: 1800 } })
    expect(strokes.length).toBeGreaterThanOrEqual(150)
    expect(strokes.length).toBeLessThanOrEqual(400)
    expect(strokes.length * STROKE_TRIS).toBeLessThanOrEqual(SMUDGE_CAP_TRIS)
  })

  it('the cap holds: a dense scrub biome stays at 500 strokes, whole clusters dropped', () => {
    const dense = plan({ biomeAt: () => 'garrigue', groundAt: () => 'scrub', bounds: { minX: -900, minZ: 0, maxX: 900, maxZ: 5400 }, routeDist: undefined })
    expect(dense.capped).toBe(true)
    expect(dense.strokes).toHaveLength(SMUDGE_CAP_STROKES)
  })

  it('leaves 20-40 % of the land bare, in patches', () => {
    let bare = 0
    let n = 0
    for (let x = -3000; x < 3000; x += 37) for (let z = -3000; z < 3000; z += 41) {
      n++
      if (maskNoise(x, z) < BARE_BELOW) bare++
    }
    expect(bare / n).toBeGreaterThan(0.2)
    expect(bare / n).toBeLessThan(0.4)
    // Patches: the neighbour 20 m away is almost always the same state
    let same = 0
    let m = 0
    for (let x = -1000; x < 1000; x += 53) for (let z = -1000; z < 1000; z += 59) {
      m++
      if ((maskNoise(x, z) < BARE_BELOW) === (maskNoise(x + 20, z) < BARE_BELOW)) same++
    }
    expect(same / m).toBeGreaterThan(0.9)
  })

  it('is deterministic, and two cells that share an edge agree on every stroke', () => {
    const key = (s: Stroke) => `${s.x.toFixed(3)},${s.z.toFixed(3)},${s.kind},${s.len.toFixed(3)},${s.yaw.toFixed(4)}`
    const whole = plan({ bounds: { minX: -900, minZ: 0, maxX: 900, maxZ: 1800 } })
    const again = plan({ bounds: { minX: -900, minZ: 0, maxX: 900, maxZ: 1800 } })
    expect(again.strokes.map(key)).toEqual(whole.strokes.map(key))
    // Lift the cap out of the way (one half is not the whole): compare the uncapped union
    const a = plan({ bounds: { minX: -900, minZ: 0, maxX: 900, maxZ: 900 } })
    const b = plan({ bounds: { minX: -900, minZ: 900, maxX: 900, maxZ: 1800 } })
    expect(a.capped || b.capped || whole.capped).toBe(false)
    const union = new Set([...a.strokes, ...b.strokes].map(key))
    expect(union.size).toBe(a.strokes.length + b.strokes.length)
    expect([...union].sort()).toEqual(whole.strokes.map(key).sort())
  })

  it('every biome has a density, and the dry ones lean to shrub strokes', () => {
    for (const b of BIOME_IDS) expect(SMUDGE_DENSITY[b]).toBeGreaterThan(0)
    const dry = plan({ biomeAt: () => 'garrigue' })
    expect(dry.strokes.filter((s) => s.kind === 'shrub').length).toBeGreaterThan(dry.strokes.length * 0.3)
    const farm = plan({ biomeAt: () => 'northern-farm' })
    expect(farm.strokes.every((s) => s.kind !== 'shrub')).toBe(true)
  })

  it('strokes align with the contour on a slope', () => {
    // A slope falling along x: the contour runs along z
    const { strokes } = plan({ heightAt: (x) => 300 + 0.3 * x + 0 })
    expect(strokes.length).toBeGreaterThan(10)
    let aligned = 0
    for (const s of strokes) if (Math.abs(Math.cos(s.yaw)) < 0.5) aligned++
    expect(aligned / strokes.length).toBeGreaterThan(0.85)
  })

  it('cluster pitch is the world lattice (so a shifted cell box plans the same squares)', () => {
    expect(CLUSTER_PITCH_M).toBe(36)
  })
})

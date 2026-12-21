import { describe, expect, it } from 'vitest'
import { bakeSoundscape, SCAPE, SCAPE_STEP_M, scapeAtS, type ScapeLookups } from './soundscape'

// A straight road along x from 0: the lookups say what is around it
const look = (over: Partial<ScapeLookups> = {}): ScapeLookups => ({
  at: (s) => ({ x: s, z: 0, nx: 0, nz: 1 }),
  builtUp: () => false,
  shoreDist: () => Infinity,
  seaDist: () => Infinity,
  riverDist: () => Infinity,
  ground: () => 0,
  ...over,
})

describe('soundscape bake', () => {
  it('one byte per 50 m of the chunk', () => {
    expect(bakeSoundscape(10000, 15000, look()).flags).toHaveLength(5000 / SCAPE_STEP_M)
    expect(bakeSoundscape(0, 120, look()).flags).toHaveLength(3)
  })

  it('open land by default; woods and towns replace it', () => {
    const open = bakeSoundscape(0, 100, look()).flags[0]
    expect(open & SCAPE.open).toBeTruthy()
    const wood = bakeSoundscape(0, 100, look({ ground: () => 3 })).flags[0]
    expect(wood & SCAPE.wood).toBeTruthy()
    expect(wood & SCAPE.open).toBeFalsy()
    const town = bakeSoundscape(0, 100, look({ builtUp: () => true })).flags[0]
    expect(town & SCAPE.built).toBeTruthy()
    expect(town & SCAPE.open).toBeFalsy()
  })

  it('water: the sea beats a lake, a river is on its own', () => {
    const lake = bakeSoundscape(0, 100, look({ shoreDist: (_x, _z, r) => (r >= 120 ? 80 : Infinity) })).flags[0]
    expect(lake & SCAPE.lake).toBeTruthy()
    expect(lake & SCAPE.sea).toBeFalsy()
    const sea = bakeSoundscape(0, 100, look({ shoreDist: () => 60, seaDist: () => 100 })).flags[0]
    expect(sea & SCAPE.sea).toBeTruthy()
    expect(sea & SCAPE.lake).toBeFalsy()
    const river = bakeSoundscape(0, 100, look({ riverDist: () => 20 })).flags[0]
    expect(river & SCAPE.river).toBeTruthy()
    // Beyond the reach: nothing
    const far = bakeSoundscape(0, 100, look({ shoreDist: (_x, _z, r) => r, riverDist: (_x, _z, r) => r })).flags[0]
    expect(far & (SCAPE.lake | SCAPE.river | SCAPE.sea)).toBe(0)
  })

  it('reads the ground on both sides of the road', () => {
    // Wood only on the left (z < 0)
    const f = bakeSoundscape(0, 100, look({ ground: (_x, z) => (z < 0 ? 3 : 1) })).flags[0]
    expect(f & SCAPE.wood).toBeTruthy()
    expect(f & SCAPE.open).toBeTruthy()
  })

  it('lookup by distance along the route, 0 outside the baked stretch', () => {
    const sc = bakeSoundscape(1000, 1200, look({ builtUp: (x) => x > 1100 }))
    expect(scapeAtS(sc, 1010) & SCAPE.built).toBeFalsy()
    expect(scapeAtS(sc, 1190) & SCAPE.built).toBeTruthy()
    expect(scapeAtS(sc, 900)).toBe(0)
    expect(scapeAtS(sc, 1300)).toBe(0)
    expect(scapeAtS(null, 5)).toBe(0)
  })
})

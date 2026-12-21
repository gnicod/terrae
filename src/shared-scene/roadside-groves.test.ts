import { expect, it } from 'vitest'
import { runSync } from '../shared/steps'
import { GROUND_CODE as G, BUILDING_CODE } from '../shared/mvt-classes'
import { sideRoadSites } from '../v2-scene/cell-life'
import { LIFE_KIT } from './life-scene'
import { bankSites, roadsideGroves, type Grove } from './roadside-groves'

const line = { sx: [0, 400], sz: [0, 0], cls: 'secondary' as const,
  profile: { y: [950, 950], kind: ['ground', 'ground'] } }

it('samples connected side streets without needing a route, skipping elevated and underground spans', () => {
  const sites = [...sideRoadSites([line], 12, 24)]
  expect(sites).toHaveLength(24)
  expect(sites).toEqual([...sideRoadSites([line], 12, 24)])
  for (const kind of ['bridge', 'tunnel']) {
    const blocked = { ...line, profile: { ...line.profile, kind: [kind, 'ground'] } }
    expect([...sideRoadSites([blocked], 12, 24)]).toEqual([])
  }
})

it('bounds the mesh and keeps buildings, traffic, steep banks, water and ice clear', () => {
  function grow(code: number, alt = 950) {
    const out: Grove[] = []
    const count = runSync(roadsideGroves(sideRoadSites([line], 23, 80), {
      baseAlt: 0, ground: () => code, height: () => alt, owns: x => x >= 50,
      clear: x => x < 310, zone: () => 'alpine-valley', place: g => out.push(g),
    }, 40))
    expect(count).toBe(out.length)
    return out
  }
  for (const c of [G.water, G.ice, G.none, G.farmland, BUILDING_CODE]) expect(grow(c)).toEqual([])
  expect(grow(G.wood, 960)).toEqual([])
  const cells = new LIFE_KIT.LifeCells(200)
  const plants = grow(G.residential)
  expect(plants).toHaveLength(40)
  expect(plants.some(g => g.shape === 'fir')).toBe(true)
  for (const plant of plants) {
    expect(plant.x >= 50 && plant.x < 310).toBe(true)
    LIFE_KIT.addGrove(cells, plant)
  }
  expect(cells.tris).toBeLessThanOrEqual(plants.length * 32)
  for (const b of cells.cells.values()) {
    for (let i = 2; i < b.p.length; i += 3) expect(Math.abs(b.p[i])).toBeGreaterThan(3.6)
  }
})

it('follows river width and elevation without changing the pattern at extra waypoints', () => {
  const banks = (x: number[]) => [...bankSites([{ x, z: x.map(() => 0), half: x.map(() => 6), level: x.map(n => 900 - n / 10) }])]
  const sites = banks([0, 170])
  expect(sites).toHaveLength(10)
  const split = banks([0, 17, 17, 85, 170])
  expect(split).toHaveLength(sites.length)
  for (const [i, site] of sites.entries()) {
    for (const key of ['x', 'y', 'z', 'half', 'tx', 'tz'] as const) {
      expect(split[i][key]).toBeCloseTo(site[key], 8)
    }
  }
  const out: Grove[] = []
  const place = (offset: number) => runSync(roadsideGroves(sites, {
    baseAlt: 0, ground: () => G.rock, height: x => 900 - x / 10 + offset,
    owns: x => x >= 18, clear: x => x < 150, zone: () => 'alpine-valley', place: g => out.push(g),
  }, 12))
  expect(place(-1)).toBe(0)
  expect(place(5)).toBe(0)
  expect(place(1)).toBe(12)
  for (const g of out) {
    expect(g.x >= 18 && g.x < 150).toBe(true)
    expect(g.shape).toBe('shingle')
    expect(Math.abs(g.z)).toBeGreaterThan(8)
  }
})

it('fits paired garden walls to the slope and keeps blossoms within the grove allowance', () => {
  const sites = Array.from({ length: 60 }, (_, i) => ({
    x: i * 21, z: 0, y: i * 21 * .08, tx: 1, tz: 0, half: 3.6,
  }))
  const grow = (code: number, clear: (x: number) => boolean = () => true, limit = 160) => {
    const out: Grove[] = []
    const count = runSync(roadsideGroves(sites, {
      baseAlt: 400, ground: () => code, height: x => x * .08, owns: () => true,
      clear, zone: () => 'franche-comte', place: g => out.push(g),
    }, limit))
    expect(count).toBe(out.length)
    expect(count).toBeLessThanOrEqual(limit)
    return out
  }
  const plants = grow(G.residential)
  expect(plants).toEqual(grow(G.residential))
  const walls = plants.filter(p => p.wallSlope !== undefined)
  expect(walls.length).toBeGreaterThan(8)
  expect(walls.length % 2).toBe(0)
  expect(plants.some(p => p.blossom)).toBe(true)
  for (let i = 0; i < walls.length; i += 2) {
    const a = walls[i], b = walls[i + 1]
    expect(a.wallSlope).toBeCloseTo(.08)
    expect(a.y + 1.82 * a.wallSlope!).toBeCloseTo(b.y - 1.82 * b.wallSlope!)
    expect(a.z).toBe(b.z)
  }
  const cells = new LIFE_KIT.LifeCells(200)
  for (const plant of plants) LIFE_KIT.addGrove(cells, plant)
  expect(cells.tris).toBeLessThanOrEqual(plants.length * 32)
  for (const b of cells.cells.values()) {
    for (let i = 2; i < b.p.length; i += 3) expect(Math.abs(b.p[i])).toBeGreaterThan(3.6)
  }
  expect(grow(G.grass).some(p => p.wallSlope !== undefined)).toBe(false)
  expect(grow(G.residential, x => x <= Math.round(x / 21) * 21).some(p => p.wallSlope !== undefined)).toBe(false)
  expect(grow(G.residential, () => true, 1).some(p => p.wallSlope !== undefined)).toBe(false)
})

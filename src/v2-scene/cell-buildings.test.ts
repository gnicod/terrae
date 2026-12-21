import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { runSync } from '../shared/steps'
import { localProjection } from '../shared/projection'
import { cellBounds, cellOf } from '../v2/cells'
import { TerrainSampler } from '../v2/terrain-sampler'
import type { RoadLine, WaterProbe } from '../v2/cell-placement'
import type { Footprint } from '../shared/buildings'
import type { DistanceField } from '../v2/distance-field'
import type { CellData } from './cell-data'
import { seeded } from '../shared-scene/gouache'
import { buildCellBuildings, createHouseMaterial, houseSeed, nearBuildingsWant, NEAR_BLD_MAX, NEAR_BLD_TRIS, RECT_MAX, windowedTris, WINDOWS_ROUTE_M } from './cell-buildings'

it('uses the entire wall palette along a short street and tolerates projection roundoff', () => {
  const tones = new Set<number>()
  for (let i = 0; i < 36; i++) {
    const lng = 5.6881 + i * .00018
    const seed = houseSeed(lng, 47.12984)
    expect(houseSeed(lng + 1e-10, 47.12984 - 1e-10)).toBe(seed)
    tones.add(Math.floor(seeded(seed)() * 6))
  }
  expect(tones.size).toBe(6)
})

const proj = localProjection(6.13, 45.9)
const cell = cellOf(0, 0, proj)
const bounds = cellBounds(cell, proj)
const cx0 = (bounds.minX + bounds.maxX) / 2
const cz0 = (bounds.minZ + bounds.maxZ) / 2

/** A road along x through the cell centre, a bridge in the middle */
const ROAD: RoadLine = {
  cls: 'secondary',
  sx: Array.from({ length: 21 }, (_v, i) => cx0 - 100 + i * 10),
  sz: Array.from({ length: 21 }, () => cz0),
  profile: { y: Array.from({ length: 21 }, () => 400), kind: Array.from({ length: 21 }, (_v, i) => (i >= 8 && i <= 12 ? 'bridge' : 'ground')) },
}
const foot = (x: number, z: number, w = 10, d = 8, levels = 2): Footprint => ({
  ring: [[x - w / 2, z - d / 2], [x + w / 2, z - d / 2], [x + w / 2, z + d / 2], [x - w / 2, z + d / 2]],
  levels,
})

function run(buildings: Footprint[], water: WaterProbe | null = null, gaps: { sx: number[]; sz: number[] }[] = [], churches: { x: number; z: number; name: string }[] = [], gardenCap = 0) {
  // a flat terrain at 400 m under the road, and the distance to the road edge
  const xz = [bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ, bounds.minX, bounds.maxZ]
  const sampler = new TerrainSampler(xz, () => 400, [0, 1, 2, 0, 2, 3], bounds, () => 400)
  runSync(sampler.index())
  const data = { mvtOk: true, mvt: { buildings, churches } } as unknown as CellData
  const field = { at: (_x: number, z: number) => Math.abs(z - cz0) - 3.3 } as unknown as DistanceField
  return runSync(buildCellBuildings({ data, cell, ctx: { proj, bounds }, lines: [ROAD], gaps, field, sampler, water, gardenCap, env: gardenCap ? { zoneAt: () => 'franche-comte' } : undefined, material: createHouseMaterial() }))
}

describe('buildCellBuildings', () => {
  it('charges only accepted gardens to the separate wall allowance and keeps all the houses', () => {
    const row = [-60, -26, 26, 60].map(x => foot(cx0 + x, cz0 + 18, 12, 9))
    const { info } = run(row, null, [], [], 120)
    expect(info.gardenTris).toBeGreaterThanOrEqual(90)
    expect(info.gardenTris).toBeLessThanOrEqual(120)
    expect(info.houses).toBe(row.length)
    expect(info.clearance.count).toBe(0)
    expect(run(row, null, [], [], 119).info.gardenTris).toBe(0)
  })

  it('reserves the mapped nave before fitting neighbouring and duplicate houses', () => {
    const church = { x: cx0, z: cz0 + 24, name: 'Église Saint-Étienne' }
    const nave = foot(church.x, church.z, 28, 12)
    const duplicate = foot(church.x, church.z, 28, 12)
    const neighbour = foot(cx0 + 42, church.z)
    const { info, reuse } = run([nave, duplicate, neighbour], null, [], [church])
    expect(info.churches).toBe(1)
    expect(info.houses).toBe(1)
    expect(reuse.churches[0].rect.w).toBeCloseTo(28)
    expect(info.clearance.count).toBe(0)
  })

  it('respects a buffered church across a cell boundary without clearing unrelated houses', () => {
    const church = { x: bounds.maxX + 2, z: cz0 + 26, name: 'Église' }
    const nave = foot(bounds.maxX - 4, church.z, 25, 12)
    const house = foot(bounds.maxX - 18, church.z)
    const { info } = run([nave, house], null, [], [church])
    expect(info.churches).toBe(0)
    expect(info.houses).toBe(1)
    expect(run([house], null, [], [church]).info.houses).toBe(1)
  })

  it('protects the surface road where a route crosses a gap in the map', () => {
    const houses = [foot(cx0, cz0 + 34), foot(cx0 + 32, cz0 + 34)]
    expect(run(houses).info.houses).toBe(2)
    const gap = { sx: [cx0, cx0], sz: [cz0 + 22, cz0 + 50] }
    expect(run(houses, null, [gap]).info.houses).toBe(1)
  })

  it('draws houses beside the road, none on it, none on the bridge deck, and the sweep finds nothing', () => {
    const beside = [foot(cx0 - 60, cz0 + 12), foot(cx0 - 60, cz0 - 12), foot(cx0 + 60, cz0 + 12)]
    const onRoad = [foot(cx0 - 60, cz0 + 1, 12, 6), foot(cx0 - 60, cz0, 10, 8)]
    const onDeck = [foot(cx0, cz0 + 1, 8, 6)]
    const { mesh, info } = run([...beside, ...onRoad, ...onDeck])
    expect(info.houses).toBeGreaterThanOrEqual(3)
    expect(info.houses).toBeLessThanOrEqual(beside.length + 2)
    expect(info.clearance.count).toBe(0)
    expect(mesh).not.toBeNull()
    expect(mesh!.userData.kind).toBe('buildings')
    const pos = mesh!.geometry.getAttribute('position') as THREE.BufferAttribute
    // no wall vertex within the deck's corridor at deck height
    for (let i = 0; i < pos.count; i++) {
      const inDeck = Math.abs(pos.getX(i) - cx0) < 40 && Math.abs(pos.getZ(i) - cz0) < 3.3
      if (inDeck) expect(pos.getY(i)).toBeLessThan(399.7)
    }
  })

  it('draws nothing in the water or on its shore', () => {
    const lake: WaterProbe = { anyWaterIn: () => true, waterAt: (x) => (x > cx0 + 40 ? { level: 400, still: true } : null), riverNear: () => null }
    const { info } = run([foot(cx0 + 60, cz0 + 20), foot(cx0 + 36, cz0 + 20), foot(cx0 - 60, cz0 + 20)], lake)
    expect(info.houses).toBe(1)
    expect(info.dropped.water).toBe(2)
  })

  it('leaves a neighbour tile\'s footprints to the neighbour', () => {
    const outside = foot(bounds.maxX + 30, cz0 + 20)
    const { info } = run([outside, foot(cx0 - 60, cz0 + 20)])
    expect(info.houses).toBe(1)
  })

  it('keeps multi-storey streets populated with the same base budget and clearance', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      foot(cx0 - 360 + (i % 30) * 24, cz0 + (i < 30 ? 18 : 84), 16, 11, 6))
    const sampler = new TerrainSampler([bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ, bounds.minX, bounds.maxZ],
      () => 400, [0, 1, 2, 0, 2, 3], bounds, () => 400)
    runSync(sampler.index())
    const data = { mvtOk: true, mvt: { buildings: many, churches: [] } } as unknown as CellData
    const routeDist = (_x: number, z: number) => Math.abs(z - cz0)
    const field = { at: (x: number, z: number) => routeDist(x, z) - 3.3 } as unknown as DistanceField
    const { info, mesh } = runSync(buildCellBuildings({ data, cell, ctx: { proj, bounds }, lines: [ROAD], field,
      sampler, water: null, material: createHouseMaterial(), maxTris: 2100, routeDist }))
    expect(info.clearance.count).toBe(0)
    expect(info.houses).toBeGreaterThan(45)
    expect(info.tris).toBeLessThan(2200)
    expect(info.lodHouses).toBe(30)
    const win = mesh!.geometry.getAttribute('aWin')
    const pos = mesh!.geometry.getAttribute('position')
    let upper = 0
    for (let i = 0; i < info.tris * 3; i++) {
      if (pos.getZ(i) > cz0 + 65 && pos.getY(i) > 410 && win.getZ(i) > 0) upper++
    }
    expect(upper).toBeGreaterThan(0)
  })

  it('stops at the triangle budget', () => {
    const many = Array.from({ length: 200 }, (_v, i) => foot(cx0 - 400 + (i % 20) * 30, cz0 + 20 + Math.floor(i / 20) * 30))
    const sampler = (() => {
      const xz = [bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ, bounds.minX, bounds.maxZ]
      const s = new TerrainSampler(xz, () => 400, [0, 1, 2, 0, 2, 3], bounds, () => 400)
      runSync(s.index())
      return s
    })()
    const data = { mvtOk: true, mvt: { buildings: many, churches: [] } } as unknown as CellData
    const field = { at: (_x: number, z: number) => Math.abs(z - cz0) - 3.3 } as unknown as DistanceField
    const { info } = runSync(buildCellBuildings({ data, cell, ctx: { proj, bounds }, lines: [ROAD], field, sampler, water: null, material: createHouseMaterial(), env: { maxTris: 2000 } }))
    expect(info.houses).toBeGreaterThan(0)
    expect(info.houses).toBeLessThan(200)
    expect(info.dropped.budget).toBeGreaterThan(0)
  })

  it.each([3000, 4000])('keeps the nearest houses first under a dense-cell budget of %i triangles', maxTris => {
    const many = Array.from({ length: 200 }, (_v, i) => foot(cx0 - 400 + (i % 10) * 30, cz0 + 20 + Math.floor(i / 10) * 30, 12, 9, 4))
    const xz = [bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ, bounds.minX, bounds.maxZ]
    const sampler = new TerrainSampler(xz, () => 400, [0, 1, 2, 0, 2, 3], bounds, () => 400)
    runSync(sampler.index())
    const data = { mvtOk: true, mvt: { buildings: many, churches: [] } } as unknown as CellData
    // Every house is within DETAIL_M of the road; the route runs north-south along the west column
    const field = { at: (_x: number, z: number) => Math.abs(z - cz0) - 3.3 } as unknown as DistanceField
    const routeX = cx0 - 400
    const routeDist = (x: number) => Math.abs(x - routeX)
    const tight = runSync(buildCellBuildings({ data, cell, ctx: { proj, bounds }, lines: [ROAD], field, sampler, water: null, material: createHouseMaterial(), maxTris, routeDist }))
    expect(tight.info.tris).toBeLessThanOrEqual(maxTris + 1500)
    expect(tight.info.dropped.budget).toBeGreaterThan(0)
    const pos = tight.mesh!.geometry.getAttribute('position') as THREE.BufferAttribute
    // Roof shapes have different costs. The last occupied column can
    // be partial, but no nearer column should have an empty plot.
    const plots = new Set<number>()
    for (let i = 0; i < pos.count; i++) {
      const col = Math.round((pos.getX(i) - routeX) / 30)
      const row = Math.round((pos.getZ(i) - cz0 - 20) / 30)
      plots.add(col * 20 + row)
    }
    expect(plots.size).toBe(tight.info.houses)
    expect(plots.size).toBeGreaterThanOrEqual(20)
    expect(plots.size + tight.info.dropped.budget).toBe(many.length)
    if (maxTris === 3000) expect(Math.max(...plots)).toBeLessThan(9 * 20)
    const full = Math.floor(plots.size / 20) * 20
    for (let i = 0; i < full; i++) expect(plots.has(i)).toBe(true)
    expect(Math.max(...plots)).toBeLessThan(Math.ceil(plots.size / 20) * 20)
  })

  it('the RECT_MAX cut in a dense town keeps the houses the rider passes (J13 chore c)', () => {
    // 4500 houses all the same distance from a road (a town where every house is a few metres from some street): "nearest a road"
    // alone cuts at random, the last rows of the array would go. The route runs along the last row
    const rows = 45
    const many = Array.from({ length: 100 * rows }, (_v, i) => foot(cx0 - 500 + (i % 100) * 10, cz0 + 40 + Math.floor(i / 100) * 10, 12, 9, 3))
    expect(many.length).toBeGreaterThan(RECT_MAX)
    const zr = cz0 + 40 + (rows - 1) * 10
    const xz = [bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ, bounds.minX, bounds.maxZ]
    const sampler = new TerrainSampler(xz, () => 400, [0, 1, 2, 0, 2, 3], bounds, () => 400)
    runSync(sampler.index())
    const data = { mvtOk: true, mvt: { buildings: many, churches: [] } } as unknown as CellData
    const field = { at: () => 5 } as unknown as DistanceField
    const routeDist = (_x: number, z: number) => Math.abs(z - zr)
    const { mesh, info } = runSync(buildCellBuildings({ data, cell, ctx: { proj, bounds }, lines: [ROAD], field, sampler, water: null, material: createHouseMaterial(), maxTris: 6000, routeDist }))
    expect(info.dropped.budget).toBeGreaterThan(0)
    const pos = mesh!.geometry.getAttribute('position') as THREE.BufferAttribute
    let nearRoute = 0
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i) - zr) < 30) nearRoute++
    expect(nearRoute).toBeGreaterThan(0)
  })

  it('J13b: at the full cell cap the houses the rider passes still go first and all have their windows', () => {
    // Paris km 0.7: the cell was not under a dense budget (maxTris = CELL_TRIS), so the route order was off and the road-first
    // order spent the cap on side streets. The route runs along the last row, every house the same distance from some road
    const rows = 30
    const many = Array.from({ length: 50 * rows }, (_v, i) => foot(cx0 - 500 + (i % 50) * 20, cz0 + 40 + Math.floor(i / 50) * 20, 12, 9, 3))
    const zr = cz0 + 40 + (rows - 1) * 20
    const xz = [bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ, bounds.minX, bounds.maxZ]
    const sampler = new TerrainSampler(xz, () => 400, [0, 1, 2, 0, 2, 3], bounds, () => 400)
    runSync(sampler.index())
    const data = { mvtOk: true, mvt: { buildings: many, churches: [] } } as unknown as CellData
    const field = { at: () => 5 } as unknown as DistanceField
    const routeDist = (_x: number, z: number) => Math.abs(z - zr)
    const { mesh, info } = runSync(buildCellBuildings({ data, cell, ctx: { proj, bounds }, lines: [ROAD], field, sampler, water: null, material: createHouseMaterial(), routeDist }))
    expect(info.dropped.budget).toBeGreaterThan(0)
    expect(info.nearWindowed ?? 0).toBeGreaterThan(0)
    const pos = mesh!.geometry.getAttribute('position') as THREE.BufferAttribute
    let nearRoute = 0
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i) - zr) < 30) nearRoute++
    expect(nearRoute).toBeGreaterThan(0)
  })

  it('J13b pass 3: the near want prices the whole band plain (the windowed twins come from the world reserve), capped', () => {
    const routeDist = (_x: number, z: number) => Math.abs(z - cz0)
    const feet = [foot(cx0, cz0 + 20), foot(cx0 + 40, cz0 - 60), foot(cx0, cz0 + WINDOWS_ROUTE_M + 40), foot(bounds.maxX + 30, cz0)]
    // A facade the rider passes and one standing back in the band, both at the plain price; beyond the band and outside the cell nothing
    expect(runSync(nearBuildingsWant(feet, bounds, routeDist))).toBe(2 * NEAR_BLD_TRIS)
    expect(windowedTris(foot(0, 0, 10, 8, 2).ring, 2)).toBeGreaterThan(100)
    expect(windowedTris(foot(0, 0, 30, 20, 7).ring, 7)).toBeGreaterThan(900)
    const town = Array.from({ length: 800 }, (_v, i) => foot(cx0 - 400 + (i % 40) * 20, cz0 - 50 + Math.floor(i / 40) * 5))
    expect(runSync(nearBuildingsWant(town, bounds, routeDist))).toBe(NEAR_BLD_MAX)
  })
})

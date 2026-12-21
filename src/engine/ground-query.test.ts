// E4 ground query: the point answers over the live cells, checked against the closures create-world-v2 had before E4
// (demAt / rawDemAt / groundY / the race rig's liveHeight), the warm-cell cache and the 2 µs heightAt budget.
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { localProjection } from '../shared/projection'
import { cellBounds, cellCentre, cellKey, cellOf, neighbours, type CellId } from '../v2/cells'
import type { RoadHit } from '../v2/road-network'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import { createGroundQuery, groundCellOf, ROAD_NEAR_M, type GroundDem, type GroundRoads, type GroundWater, type HeightSampler } from './ground-query'
import { GroundRay } from './ground-ray'

const proj = localProjection(7.26, 43.7)
const NO_ROADS: GroundRoads = { roadAt: () => null, wayOf: () => null }
const DRY: GroundWater = { waterAt: () => null }

/** A DEM with no Terrarium tile south of z = 0 (groundAt 0, tryDemAt NaN there) */
const demOf = (base: number): GroundDem => ({
  groundAt: (x, z) => (z > 0 ? 0 : base + x * 0.01),
  tryDemAt: (x, z) => (z > 0 ? NaN : base + x * 0.01),
})
/** A drawn terrain whose triangles stop west of x = 0 (NaN there, as TerrainSampler off its grid) */
const samplerOf = (base: number): HeightSampler => ({ heightAt: (x, z) => (x < 0 ? NaN : base + 0.5 + z * 0.002) })

function groupOf(sampler: HeightSampler | null, data: { dem: GroundDem } | null): THREE.Group {
  const g = new THREE.Group()
  if (sampler) g.userData.sampler = sampler
  if (data) g.userData.cellData = data
  return g
}

/** The pre-E4 closures of create-world-v2.ts, over its two maps, as the oracle */
function oldClosures() {
  const live = new Map<string, { dem: GroundDem }>()
  const liveGroups = new Map<string, { cell: CellId; group: THREE.Group }>()
  const rawDemAt = (x: number, z: number): number => live.get(cellKey(cellOf(x, z, proj)))?.dem.tryDemAt(x, z) ?? NaN
  const demAt = (x: number, z: number): number => {
    const sm = liveGroups.get(cellKey(cellOf(x, z, proj)))?.group.userData.sampler as HeightSampler | undefined
    if (sm) {
      const h = sm.heightAt(x, z)
      if (Number.isFinite(h)) return h
    }
    return rawDemAt(x, z)
  }
  const groundY = (x: number, z: number): number => live.get(cellKey(cellOf(x, z, proj)))?.dem.groundAt(x, z) ?? -Infinity
  const liveHeight = (x: number, z: number): number | null => {
    const sm = liveGroups.get(cellKey(cellOf(x, z, proj)))?.group.userData.sampler as HeightSampler | undefined
    const h = sm?.heightAt(x, z)
    return h !== undefined && Number.isFinite(h) ? h : null
  }
  const onLive = (cell: CellId, group: THREE.Group) => {
    const d = group.userData.cellData as { dem: GroundDem } | undefined
    if (d) live.set(cellKey(cell), d)
    liveGroups.set(cellKey(cell), { cell, group })
  }
  const onFree = (cell: CellId) => {
    liveGroups.delete(cellKey(cell))
    live.delete(cellKey(cell))
  }
  return { rawDemAt, demAt, groundY, liveHeight, onLive, onFree }
}

/** The new query fed by the same hooks (create-world-v2's onLive / onFree after E4) */
function newQuery(deps: Partial<Parameters<typeof createGroundQuery>[0]> = {}) {
  const q = createGroundQuery({ proj, roads: NO_ROADS, water: DRY, ...deps })
  const onLive = (cell: CellId, group: THREE.Group) => {
    const d = group.userData.cellData as { dem: GroundDem } | undefined
    q.cells.set(cell, groundCellOf(group, 0, d?.dem ?? q.cells.get(cell)?.dem ?? null))
  }
  const onFree = (cell: CellId) => q.cells.delete(cell)
  return { q, onLive, onFree }
}

const same = (a: number, b: number) => (Number.isNaN(a) ? Number.isNaN(b) : a === b)

describe('ground query', () => {
  const home = cellOf(0, 0, proj)
  const [hx, hz] = cellCentre(home, proj)

  it('heightAt is the drawn terrain, the DEM where the sampler gives NaN, NaN where no cell is live', () => {
    const { q, onLive } = newQuery()
    onLive(home, groupOf(samplerOf(100), { dem: demOf(100) }))
    expect(q.heightAt(hx + 10, hz - 20)).toBe(100.5 + (hz - 20) * 0.002)
    // Off the sampler's grid (x < 0 there): the DEM
    const b = cellBounds(home, proj)
    const wx = b.minX + 1
    expect(q.heightAt(wx, -5)).toBe(100 + wx * 0.01)
    // Off the sampler and with no tile held: NaN (never 0)
    expect(q.heightAt(wx, b.maxZ - 1)).toBeNaN()
    // No live cell at all
    const far = cellCentre({ ...home, x: home.x + 5 }, proj)
    expect(q.heightAt(far[0], far[1])).toBeNaN()
  })

  it('a cell with no sampler answers from its DEM; a rebuild without data keeps the old DEM (the cell data map did)', () => {
    const { q, onLive } = newQuery()
    onLive(home, groupOf(null, { dem: demOf(50) }))
    expect(q.heightAt(hx, -1)).toBe(50 + hx * 0.01)
    onLive(home, groupOf(null, null))
    expect(q.heightAt(hx, -1)).toBe(50 + hx * 0.01)
    expect(q.floorAt(hx, 3)).toBe(0)
  })

  it('floorAt keeps the -Infinity contract the camera clamp and the ride wait rely on', () => {
    const { q, onLive, onFree } = newQuery()
    expect(q.floorAt(hx, hz)).toBe(-Infinity)
    onLive(home, groupOf(samplerOf(10), null))
    // Live but no data: no DEM, still -Infinity (as groundY over the data map)
    expect(q.floorAt(hx, hz)).toBe(-Infinity)
    onLive(home, groupOf(samplerOf(10), { dem: demOf(10) }))
    expect(q.floorAt(hx, Math.min(hz, -1))).toBe(10 + hx * 0.01)
    onFree(home)
    expect(q.floorAt(hx, hz)).toBe(-Infinity)
    expect(q.heightAt(hx, hz)).toBeNaN()
  })

  it('matches the pre-E4 closures on 20 000 points over live, dataless, freed and missing cells', () => {
    const old = oldClosures()
    const { q, onLive, onFree } = newQuery()
    const ring = neighbours(home, 2)
    ring.forEach((c, i) => {
      const g = groupOf(i % 3 === 0 ? null : samplerOf(i * 7), i % 4 === 1 ? null : { dem: demOf(i * 3) })
      old.onLive(c, g)
      onLive(c, g)
    })
    for (const c of ring.filter((_, i) => i % 5 === 2)) {
      old.onFree(c)
      onFree(c)
    }
    const b0 = cellBounds(ring[0], proj)
    const b1 = cellBounds(ring[ring.length - 1], proj)
    let seed = 11
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let i = 0; i < 20000; i++) {
      // Some points outside the 5x5 too
      const x = b0.minX - 300 + rnd() * (b1.maxX - b0.minX + 600)
      const z = b0.minZ - 300 + rnd() * (b1.maxZ - b0.minZ + 600)
      expect(same(q.heightAt(x, z), old.demAt(x, z))).toBe(true)
      expect(same(q.demAt(x, z), old.rawDemAt(x, z))).toBe(true)
      expect(q.floorAt(x, z)).toBe(old.groundY(x, z))
      const d = q.drawnAt(x, z)
      expect(Number.isFinite(d) ? d : null).toBe(old.liveHeight(x, z))
    }
  })

  it('roadAt passes maxM through, the road probes’ 6 m by default', () => {
    const asked: number[] = []
    const hit: RoadHit = { wayId: 4, y: 12, kind: 'ground', cls: 'residential', d: 1, t: 0.5 }
    const roads: GroundRoads = { roadAt: (_x, _z, m) => { asked.push(m); return hit }, wayOf: () => null }
    const { q } = newQuery({ roads })
    expect(q.roadAt(1, 2)).toBe(hit)
    expect(q.roadAt(1, 2, 48)).toBe(hit)
    expect(asked).toEqual([ROAD_NEAR_M, 48])
  })

  it('surfaceAt is the road’s own surface on its strip, the ground cover off it', () => {
    let d = 1
    const roads: GroundRoads = {
      roadAt: () => ({ wayId: 9, y: 0, kind: 'ground', cls: 'tertiary', d, t: 0 }),
      wayOf: (id) => (id === 9 ? { k: 'tertiary', surface: 'sett' } : null),
    }
    const { q } = newQuery({ roads, coverAt: () => 10 })
    expect(q.surfaceAt(0, 0)).toBe('cobbles')
    d = STRIP_HALF_M.tertiary + 0.01
    expect(q.surfaceAt(0, 0)).toBe('trees')
    // No tag: by class (a path is gravel, a road asphalt)
    const untagged = newQuery({ roads: { roadAt: () => ({ wayId: 1, y: 0, kind: 'ground', cls: 'path', d: 0.2, t: 0 }), wayOf: () => ({ k: 'track' }) } })
    expect(untagged.q.surfaceAt(0, 0)).toBe('gravel')
    // No road and no cover known
    expect(newQuery().q.surfaceAt(0, 0)).toBe('unknown')
    expect(newQuery({ coverAt: () => 30 }).q.surfaceAt(0, 0)).toBe('grass')
  })

  it('waterAt is the level on water, null when dry', () => {
    const water: GroundWater = { waterAt: (x) => (x > 0 ? { level: 3.25 } : null) }
    const { q } = newQuery({ water })
    expect(q.waterAt(5, 0)).toBe(3.25)
    expect(q.waterAt(-5, 0)).toBeNull()
    expect(newQuery().q.waterAt(5, 0)).toBeNull()
  })

  it('warm cache: one table lookup for two points in one cell, two for two cells, again after the table changes', () => {
    const { q, onLive } = newQuery()
    onLive(home, groupOf(samplerOf(1), { dem: demOf(1) }))
    const b = cellBounds(home, proj)
    const l0 = q.lookups
    q.heightAt(hx, hz)
    q.heightAt(hx + 5, hz + 5)
    expect(q.lookups - l0).toBe(1)
    q.heightAt(b.maxX + 50, hz)
    expect(q.lookups - l0).toBe(2)
    // A change to the table (a cell freed or built) moves the epoch: the warm cell is asked again
    onLive({ ...home, x: home.x + 3 }, groupOf(null, null))
    q.heightAt(b.maxX + 50, hz)
    expect(q.lookups - l0).toBe(3)
  })

  it('groundCellOf reads the builder’s fields once', () => {
    const g = new THREE.Group()
    const terrain = new THREE.Mesh()
    const roads = new THREE.Mesh()
    const sampler = samplerOf(0)
    Object.assign(g.userData, { sampler, terrainMesh: terrain, roads })
    const c = groundCellOf(g, 1, null)
    expect(c).toEqual({ ring: 1, sampler, dem: null, terrain, roads })
    expect(groundCellOf(new THREE.Group(), 0, null)).toEqual({ ring: 0, sampler: null, dem: null, terrain: null, roads: null })
  })

  it('GroundRay reads the top of a mesh straight down, NaN on a miss', () => {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2).translate(0, 7, 0), new THREE.MeshBasicMaterial())
    plane.updateMatrixWorld()
    const ray = new GroundRay(new THREE.Raycaster())
    expect(ray.topY(plane, 1, 1)).toBeCloseTo(7, 6)
    expect(ray.topY(plane, 20, 1)).toBeNaN()
  })

  // The budget (plan E4): 1e5 heightAt on a warm cell average ≤ 2 µs. Timing under a loaded CI runner is not this test's question
  it.skipIf(!!process.env.CI)('bench: 1e5 heightAt on a warm cell average at most 2 µs', () => {
    const { q, onLive } = newQuery()
    onLive(home, groupOf(samplerOf(100), { dem: demOf(100) }))
    const N = 100_000
    let acc = 0
    for (let i = 0; i < 2000; i++) acc += q.heightAt(hx + (i % 50), hz - (i % 37))
    let best = Infinity
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now()
      for (let i = 0; i < N; i++) acc += q.heightAt(hx + (i % 50), hz - (i % 37))
      best = Math.min(best, ((performance.now() - t0) * 1000) / N)
    }
    expect(Number.isFinite(acc)).toBe(true)
    process.stderr.write(`[E4 bench] heightAt warm cell: ${best.toFixed(3)} µs/call (best of 3 × 1e5)\n`)
    expect(best).toBeLessThanOrEqual(2)
  })
})

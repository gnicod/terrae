import { afterEach, describe, expect, it, vi } from 'vitest'
import { lifeMesh, riverMesh } from '../shared/scenery-mesh'
import { runSync } from '../shared/steps'
import { planTerrain, terrainNormals, terrainPositions } from '../v2/cell-terrain'
import { fitTerrain, type TerrainFitInput } from '../v2/terrain-fit'
import { createWorldV2Client } from './world-v2-client'
import type { WorldV2Job, WorldV2Result } from './world-v2.worker'

const bounds = { minX: -60, minZ: -60, maxX: 60, maxZ: 60 }
function terrain(): TerrainFitInput {
  const plan = planTerrain({ bounds, border: [-60, -60, 60, -60, 60, 60, -60, 60], grid: 20, rowsNearBorderOnly: false, lines: [] })
  const position = runSync(terrainPositions(plan, { dem: () => 13, nearest: () => null, road: () => null, cls: () => 'primary' }))
  const route = { n: 2, x: Float64Array.of(-45, 45), z: Float64Array.of(0, 0), s: Float64Array.of(0, 90) }
  return { plan, position, bounds, route, refine: true,
    lines: [{ sx: route.x, sz: route.z, y: [10, 10], kind: ['ground', 'ground'], cls: 'residential' }] }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('world mesh worker', () => {
  it('returns the same road cuts and normals as the sliced fallback and keeps live inputs attached', async () => {
    let reply: (e: { data: WorldV2Result }) => void
    const scope = {
      onmessage: (e: { data: WorldV2Job }) => { void e },
      postMessage(data: WorldV2Result, transfer: Transferable[]) {
        reply({ data: structuredClone(data, { transfer }) })
      },
    }
    vi.stubGlobal('self', scope)
    await import('./world-v2.worker')
    vi.stubGlobal('Worker', class {
      set onmessage(cb: typeof reply) { reply = cb }
      postMessage(data: WorldV2Job) { scope.onmessage({ data: structuredClone(data) }) }
      terminate() {}
    })
    const client = createWorldV2Client()
    const input = terrain()
    const parts = [{ template: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1],
      attrs: [1, 1, 1, 4, 0, -1.84, 1, 4, 5, 6, 0, 0, 1, 15] }]
    const mesh = await client.lifeMesh!(parts)
    expect(mesh).toEqual(lifeMesh(parts))
    expect(mesh!.normal[2]).toBe(1)
    expect(mesh!.position[3]).toBe(5)
    expect(mesh!.mask[2]).toBe(15)
    const water = { runs: [{ x: Float64Array.of(0, 10, 20), z: Float64Array.of(2, 2, 2),
      level: Float32Array.of(4, 3, 2), half: Float32Array.of(2, 2, 2) }], bounds, paint: true }
    const river = await client.riverMesh!(water)
    expect(river).toEqual(riverMesh(water))
    expect(river!.I).toHaveLength(24)
    expect(river!.P[4]).toBeCloseTo(4.05)
    expect(parts[0].template.length).toBe(9)
    const plants = [1, 2, -1].map((x, i) => ({ x, y: 1, z: 0, s: 2, yaw: Math.PI / 2, rank: 2 - i, k: 0 }))
    const packed = await client.cover!(plants, 10)
    expect([...packed!.order]).toEqual([1, 0, 2])
    expect([...packed!.offsets]).toEqual([0, 2, 3])
    expect(packed!.matrices[2]).toBe(-2)
    expect(packed!.matrices[12]).toBe(2)
    const points = Float64Array.of(0, 0, 0, 55)
    expect(await client.mown!(points, input.lines)).toEqual(Uint8Array.of(255, 0))
    expect(points.byteLength).toBe(32)
    const expected = runSync(fitTerrain(terrain()))
    const result = await client.fit(input)
    expect(result).toEqual(expected)
    expect(result!.info.points).toBeGreaterThan(0)
    expect(input.position[1]).toBe(13)
    expect(input.route!.x[0]).toBe(-45)
    const { position, plan } = result!
    expect(await client.normals(position, plan.tris)).toEqual(runSync(terrainNormals(position, plan.tris)))
    expect(client.stats).toMatchObject({ fits: 1, normals: 1, fallbacks: 0 })
    client.dispose()
  })

  it('releases pending callers when the worker fails', async () => {
    let fail!: () => void
    vi.stubGlobal('Worker', class {
      set onerror(cb: () => void) { fail = cb }
      postMessage() {}
      terminate() {}
    })
    const client = createWorldV2Client()
    const input = terrain()
    const pending = client.fit(input)
    fail()
    expect(await pending).toBeNull()
    expect(client.normals(input.position, input.plan.tris)).toBeNull()
    expect(runSync(fitTerrain(input)).info.points).toBeGreaterThan(0)
    client.dispose()
  })
})

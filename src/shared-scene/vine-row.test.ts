import { Color, Group, InstancedMesh, Matrix4, MeshLambertMaterial, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { roadsideVines, vineAllowance } from './vine-row'
import { runSync } from '../shared/steps'
import { inField, type FieldPolygon } from '../shared/fields'
import { buildCellFields, createFieldMats, type FieldsArgs } from '../v2-scene/cell-fields'
import { buildFields, type BuildCtx } from './scene-extras'

it('lays the same sloping vineyard around a house and road in both live renderers', () => {
  const bounds = { minX: 0, minZ: 0, maxX: 80, maxZ: 40 }
  const plot: FieldPolygon = {
    clip: bounds, kind: 'vineyard', holes: [],
    ring: [[0, 0], [80, 0], [80, 40], [0, 40]],
  }
  const house = { cx: 43, cz: 25, w: 12, d: 10, ux: 1, uz: 0 }
  const field = { at: (_x: number, z: number) => z }
  const fields = [plot]
  const heightAt = (x: number) => x * .15
  const scene = new Group()
  const a = buildFields({
    data: { fields, meadows: [] }, range: { s0: 0, s1: 1000 }, share: 1, seed: 1,
    geo: { treeDensity: 1, flowerDensity: 0, drawDistance: 1 }, field, groundY: heightAt,
    index: { distanceToLine: (_x: number, z: number) => ({ d: z }) }, nearRoad: () => false,
    awayFromBuilding: (x: number, z: number, pad: number) =>
      Math.abs(x - house.cx) >= 6 + pad || Math.abs(z - house.cz) >= 5 + pad,
    scene, chunks: [], col: (hex: string) => new Color(hex), own: (x: unknown) => x,
    toon: () => new MeshLambertMaterial(), onRepaint: () => {},
  } as unknown as BuildCtx)
  const mats = createFieldMats()
  const b = runSync(buildCellFields({
    data: { mvt: { fields } }, ctx: { bounds }, field, sampler: { heightAt }, mats,
    reuse: { cc: { rc: null }, standing: { near: () => [house] } },
  } as unknown as FieldsArgs))
  expect(a.vines).toBeGreaterThan(80)
  expect(b.info.vines).toBe(a.vines)
  const positions = (group: Group) => {
    const mesh = group.children[0] as InstancedMesh
    const m = new Matrix4()
    const result = []
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m)
      for (const end of [-3, 3]) {
        const { x, y, z } = new Vector3(end, 0, 0).applyMatrix4(m)
        expect(inField(plot, x, z)).toBe(true)
        expect(z).toBeGreaterThanOrEqual(7.5)
        expect(Math.abs(x - house.cx) < 6 && Math.abs(z - house.cz) < 5).toBe(false)
        expect(y).toBeCloseTo(heightAt(x) - .04)
        result.push(x, z)
      }
    }
    mesh.dispose()
    mesh.geometry.dispose()
    return result
  }
  expect(positions(scene)).toEqual(positions(b.group))
  mats.dispose()
})

it('shares a limited budget and finds the road at either end of a large vineyard', () => {
  const plot: FieldPolygon = {
    kind: 'vineyard', holes: [], clip: { minX: 0, minZ: 0, maxX: 900, maxZ: 300 },
    ring: [[0, 0], [900, 0], [900, 300], [0, 300]],
  }
  const cap = vineAllowance([8, 24, 35, 185].map(d => ({ f: plot, d })), 150)
  expect(cap).toBe(50)
  for (const end of [0, 900]) {
    const distance = (x: number) => Math.abs(x - end)
    const bays = [...roadsideVines(plot, distance, cap)]
    expect(bays).toHaveLength(2 * cap)
    expect(new Set(bays.map(b => [b.x, b.z].join())).size).toBe(bays.length)
    for (const b of bays) {
      expect(distance(b.x)).toBeGreaterThanOrEqual(7.5)
      expect(distance(b.x)).toBeLessThan(35)
    }
  }
})

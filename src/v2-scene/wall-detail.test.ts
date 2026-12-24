import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createWallDetail } from './wall-detail'
import { RoadClearance } from '../shared/road-clearance'
import { fieldEdges, retainingWalls, slopeWalls, wallStone, type EdgeAcc, type WallBay } from './road-walls'
import type { Track } from '../shared/route-track'
import { roadsideWall } from './wall-model'

const track: Track = {
  n: 2, x: new Float64Array([0, 100]), y: new Float64Array([100, 110]), z: new Float64Array(2),
  s: new Float64Array([0, 100]), total: 100, baseAlt: 0, truncated: false, routeTotal: 100,
}
const base = {
  track, s0: 0, s1: 20, half: 3, stone: wallStone('FR'),
  skip: () => false, blocked: () => false, house: () => false,
}
const rise = (x: number) => 100 + x * .1
const cut = { ...base, groundY: (x: number, z: number) => rise(x) + z * .6 }
const fields = { ...base, groundY: rise, field: () => true, taken: new Set<number>(), stoneShare: 1, seed: 7 }
const panels = (): EdgeAcc & { bays: WallBay[] } => ({ p: [], c: [], bays: [] })

describe('Virtual Worlds masonry on the streamed road', () => {
  it('only adds detail to the solid panels, preserving road gaps, fences and the far mesh', () => {
    const acc = panels()
    const plain = { p: [] as number[], c: [] as number[] }
    const result = retainingWalls(acc, cut)
    expect(retainingWalls(plain, cut)).toEqual(result)
    expect(acc.p).toEqual(plain.p)
    expect(acc.c).toEqual(plain.c)
    expect(acc.bays).toHaveLength(4)
    expect(acc.bays.every(b => !b.field && b.z > base.half)).toBe(true)
    const hill = panels()
    slopeWalls(hill, { ...base, groundY: (x, z) => rise(x) + Math.max(0, z - 8) * .42 })
    expect(hill.bays).toHaveLength(4)
    const gap = panels()
    retainingWalls(gap, { ...cut, skip: s => s === 8 })
    expect(gap.bays.map(b => b.x)).toEqual([2, 14])
    fieldEdges(gap, { ...fields, stoneShare: 0 })
    expect(gap.bays).toHaveLength(2)
  })

  it('leaves room for a side road even if only the projecting stones would cross it', () => {
    const side = { ...track, z: new Float64Array([5.2, 5.2]) }
    const clearance = new RoadClearance(track, [{ track: side, half: .6, cars: false }])
    const acc = panels()
    const result = retainingWalls(acc, { ...cut, clearance })
    expect(result.cutM).toBe(16)
    expect(acc.bays).toHaveLength(0)
  })

  it('keeps blocks to scale across irregularly sampled mountain roads', () => {
    const s = new Float64Array([0, 1, 2, 3, 23, 43])
    const sparse = {
      ...track, n: s.length, s, x: s, z: new Float64Array(s.length),
      y: s.map(rise), total: 43, routeTotal: 43,
    }
    const acc = panels()
    retainingWalls(acc, { ...cut, track: sparse })
    expect(acc.bays.length).toBeGreaterThan(1)
    for (const b of acc.bays) {
      expect(b.dx).toBeLessThanOrEqual(6)
      expect(b.dy / b.dx).toBeCloseTo(.1)
    }
  })

  it('shears the four-metre stone models along the crest and releases them on cell replacement', () => {
    const acc = panels()
    retainingWalls(acc, cut)
    fieldEdges(acc, fields)
    const scene = new THREE.Scene()
    const detail = createWallDetail(scene, roadsideWall)
    detail.set('a', acc.bays)
    detail.update(10, 0, false)
    const [bank, field] = scene.children as THREE.InstancedMesh[]
    expect(bank.count).toBe(4)
    expect(field.count).toBe(8)
    expect(bank.geometry.attributes.position.count).toBeGreaterThan(300)
    expect(field.geometry.attributes.position.count).not.toBe(bank.geometry.attributes.position.count)
    const m = new THREE.Matrix4()
    bank.getMatrixAt(0, m)
    const a = new THREE.Vector3(-2, 1, 0).applyMatrix4(m)
    const b = new THREE.Vector3(2, 1, 0).applyMatrix4(m)
    expect(a.x).toBeCloseTo(0)
    expect(b.x).toBeCloseTo(4)
    expect(b.y - a.y).toBeCloseTo(.4)
    expect((a.y + b.y) / 2).toBeCloseTo(acc.bays[0].y)
    detail.set('a')
    detail.update(10, 0, false)
    expect(bank.visible || field.visible).toBe(false)
    detail.dispose()
    expect(scene.children).toHaveLength(0)
  })

  it('bounds the number of near panels, follows a seek and honours tier changes', () => {
    const acc = panels()
    fieldEdges(acc, { ...fields, s1: 100 })
    const scene = new THREE.Scene()
    const detail = createWallDetail(scene, roadsideWall)
    detail.set('a', acc.bays)
    const field = scene.children[1] as THREE.InstancedMesh
    detail.update(50, 0, true)
    expect(field.count).toBeGreaterThan(24)
    expect(field.count).toBeLessThanOrEqual(32)
    detail.update(50, 0, false)
    expect(field.count).toBeLessThanOrEqual(24)
    detail.update(500, 0, false)
    expect(field.count).toBe(0)
    detail.update(50, 0, false)
    expect(field.visible).toBe(true)
    detail.dispose()
  })
})

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { addTerrainAO } from '../shared-scene/baked-ao'
import { contactAOSteps, POOL_CROWN_DEPTH, POOL_CROWN_K, POOL_WALL_DEPTH, POOL_WALL_M, poolFactor, rectDistance, type PoolRect } from './contact-ao'
import type { Steps } from '../shared/steps'

const run = (g: Steps<void>) => {
  for (;;) if (g.next().done) return
}

/** A flat 120 x 120 m terrain, a vertex every 2 m */
function grid() {
  const pos: number[] = []
  for (let x = -60; x <= 60; x += 2) for (let z = -60; z <= 60; z += 2) pos.push(x, 0, z)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  return { ao: addTerrainAO(g, pos), pos }
}

describe('L2 contact pools', () => {
  it('a tree site darkens the ring under it within 1.3 crown radii, most at the trunk, and nothing beyond', () => {
    const { ao, pos } = grid()
    const crownR = 3
    const r = crownR * POOL_CROWN_K
    run(contactAOSteps(ao, [[0, 0, r, POOL_CROWN_DEPTH.tall]], []))
    let inside = 0
    for (let i = 0; i < ao.ao.length; i++) {
      const d = Math.hypot(pos[3 * i], pos[3 * i + 2])
      if (d >= r) expect(ao.ao[i]).toBe(1)
      else if (d < r * 0.8) {
        expect(ao.ao[i]).toBeLessThan(1)
        inside++
      }
    }
    expect(inside).toBeGreaterThan(5)
    const centre = pos.findIndex((_, i) => i % 3 === 0 && pos[i] === 0 && pos[i + 2] === 0) / 3
    expect(ao.ao[centre]).toBeCloseTo(1 - POOL_CROWN_DEPTH.tall, 5)
  })
  it('a house footprint gets a dark skirt that is darkest at the wall and fades out over the skirt reach', () => {
    const { ao, pos } = grid()
    const house: PoolRect = { cx: 0, cz: 0, ux: 1, uz: 0, w: 10, d: 6, reach: POOL_WALL_M, depth: POOL_WALL_DEPTH }
    expect(rectDistance(house, 0, 0)).toBe(0)
    expect(rectDistance(house, 6, 0)).toBeCloseTo(1, 6)
    expect(rectDistance(house, 6, 4)).toBeCloseTo(Math.hypot(1, 1), 6)
    run(contactAOSteps(ao, [], [house]))
    const at = (x: number, z: number) => ao.ao[pos.findIndex((_, i) => i % 3 === 0 && pos[i] === x && pos[i + 2] === z) / 3]
    expect(at(0, 0)).toBeCloseTo(1 - POOL_WALL_DEPTH, 5)
    expect(at(6, 0)).toBeLessThan(at(8, 0))
    expect(at(6, 0)).toBeLessThan(1)
    expect(at(12, 0)).toBe(1)
    expect(poolFactor(POOL_WALL_M, POOL_WALL_M, 0.4)).toBe(1)
  })
  it('a wooded and built-up cell keeps its mean luminance within 5 % (pools are local, not a veil)', () => {
    const { ao } = grid()
    const discs: Array<[number, number, number, number]> = []
    // One tree of crown radius 3 every 24 m, a house every 48 m
    for (let x = -48; x <= 48; x += 24) for (let z = -48; z <= 48; z += 24) discs.push([x + 3, z - 2, 3 * POOL_CROWN_K, POOL_CROWN_DEPTH.tall])
    const rects: PoolRect[] = []
    for (let x = -48; x <= 48; x += 48) for (let z = -48; z <= 48; z += 48) rects.push({ cx: x, cz: z + 9, ux: 1, uz: 0, w: 8, d: 6, reach: POOL_WALL_M, depth: POOL_WALL_DEPTH })
    run(contactAOSteps(ao, discs, rects))
    const mean = ao.ao.reduce((a, b) => a + b, 0) / ao.ao.length
    expect(mean).toBeGreaterThan(0.95)
    expect(Math.min(...ao.ao)).toBeGreaterThan(0.4)
  })
  it('does nothing and leaves the attribute alone with no sites', () => {
    const { ao } = grid()
    run(contactAOSteps(ao, [], []))
    expect(ao.ao.every((v) => v === 1)).toBe(true)
  })
})

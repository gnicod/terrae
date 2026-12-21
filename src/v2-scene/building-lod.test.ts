import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { BLD_LOD_FADE_M, BLD_LOD_M, BLD_LOD_SLEW, buildingLod, detailFade, type TwinFade } from './cell-buildings'
import { TriBuilder, resolveStyle } from '../shared/buildings'
import { HOUSE_STYLES } from '../shared/zones'

// Main mesh: 10 triangles, houses A (tris 2-4, at x=0) and B (tris 6-7, at x=500); their twins after: A 10-19, B 20-25
const geometry = () => {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(26 * 9), 3))
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(26 * 9).fill(0.2), 3))
  return g
}
const twins = [
  [0, 0, 2, 5, 0, 10],
  [500, 0, 6, 8, 10, 16],
]
const drawn = (g: THREE.BufferGeometry) => {
  const a = g.getIndex()!.array
  const t = new Set<number>()
  for (let i = 0; i < g.drawRange.count; i += 3) t.add(a[i] / 3)
  return [...t].sort((p, q) => p - q)
}

describe('building LOD (J13b pass 3, P16 fade)', () => {
  it('keeps a stationary view stable and updates the index after a distant seek', () => {
    const g = geometry()
    const lod = buildingLod(g, 10, twins)
    expect(lod(0, 0, 1e6)).toBe(7)
    const version = g.getIndex()!.version
    expect(lod(0, 0, 1e6)).toBe(7)
    expect(g.getIndex()!.version).toBe(version)
    expect(lod(2500, 0, 1e6)).toBe(0)
    expect(drawn(g)).toHaveLength(10)
    expect(lod(500, 0, 1e6)).toBe(4)
    g.dispose()
  })

  it('draws the plain boxes far and the windowed twin near the camera, one index', () => {
    const g = geometry()
    const lod = buildingLod(g, 10, twins)
    expect(drawn(g)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(lod(0, 0, 1e6)).toBe(10 - 3)
    expect(drawn(g)).toEqual([0, 1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
    // Past the radius A goes plain (the rider jumped: the radius snaps), B (now near) windowed
    expect(lod(500, 0, 1e6)).toBe(6 - 2)
    expect(drawn(g)).toEqual([0, 1, 2, 3, 4, 5, 8, 9, 20, 21, 22, 23, 24, 25])
  })

  it('keeps within the budget it is given, nearest first', () => {
    const g = geometry()
    const near = [
      [0, 0, 2, 5, 0, 10],
      [50, 0, 6, 8, 10, 16],
    ]
    const lod = buildingLod(g, 10, near)
    expect(lod(60, 0, 5)).toBe(4)
    expect(drawn(g)).toEqual([0, 1, 2, 3, 4, 5, 8, 9, 20, 21, 22, 23, 24, 25])
    // A budget of nothing takes the radius in at BLD_LOD_SLEW m per metre ridden, then both are plain
    let left = 1
    for (let x = 60; x <= 100; x++) left = lod(x, 0, 0)
    expect(left).toBe(0)
    expect(g.drawRange.count).toBe(30)
  })

  it('rides a straight line past a street of houses: a twin never flips on inside the radius, its detail fades over the band', () => {
    // 40 houses along x, 12 m apart, each: plain 2 tris, windowed 6 tris of which 3 are glass
    const N = 40
    const main = N * 2
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((main + N * 6) * 9), 3))
    const colours = new Float32Array((main + N * 6) * 9)
    for (let i = 0; i < colours.length; i++) colours[i] = 0.7
    g.setAttribute('color', new THREE.BufferAttribute(colours, 3))
    const tw: number[][] = []
    const fades: TwinFade[] = []
    for (let h = 0; h < N; h++) {
      tw.push([h * 12, 20, h * 2, h * 2 + 2, h * 6, h * 6 + 6])
      const from: number[] = []
      for (let k = 0; k < 3; k++) {
        from.push(0.1, 0.1, 0.1)
        for (let v = 0; v < 9; v++) colours[(main + h * 6 + k) * 9 + v] = 0.1
      }
      fades.push({ at: [0, 1, 2], from, wall: [0.7, 0.7, 0.7], start: Array(9).fill(0.7) })
    }
    const lod = buildingLod(g, main, tw, fades)
    const glass = (h: number) => colours[(main + h * 6) * 9]
    let prev: number[] | null = null
    let maxJump = 0
    let flips = 0
    for (let x = -200; x <= 700; x++) {
      lod(x, 0, 1e6)
      const f = tw.map((_, h) => (drawn(g).includes(main + h * 6) ? glass(h) : -1))
      if (prev) {
        for (let h = 0; h < N; h++) {
          if (prev[h] < 0 !== f[h] < 0) {
            flips++
            // Enters in the wall colour (no visible change from the plain box) and leaves in it
            expect(Math.abs(f[h] >= 0 ? f[h] : prev[h]) - 0.7).toBeLessThan(0.04 + 1e-6)
          } else if (prev[h] >= 0) maxJump = Math.max(maxJump, Math.abs(f[h] - prev[h]))
        }
      }
      prev = f
    }
    expect(flips).toBeGreaterThan(0)
    // The colour moves by (wall - glass) per band at most: 0.6 over 30 m, plus the radius slew and the 1/16 quantum
    expect(maxJump).toBeLessThanOrEqual(0.6 * ((1 + BLD_LOD_SLEW) / BLD_LOD_FADE_M + 1 / 16) + 1e-6)
    expect(BLD_LOD_M).toBeGreaterThan(BLD_LOD_FADE_M)
  })

  it('a budget that cuts the reserve shrinks the radius gradually, not by a whole house at once', () => {
    const N = 20
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((N * 2 + N * 6) * 9), 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array((N * 2 + N * 6) * 9).fill(0.5), 3))
    const tw = Array.from({ length: N }, (_, h) => [h * 6, 10, h * 2, h * 2 + 2, h * 6, h * 6 + 6])
    const lod = buildingLod(g, N * 2, tw)
    lod(0, 0, 1e6)
    let last = drawn(g).filter((t) => t >= N * 2).length / 6
    expect(last).toBe(N)
    // 4 extra tris per house: a budget of 40 allows 10 houses; the others leave one at a time while the rider rocks 1 m
    for (let i = 1; i <= 100; i++) {
      lod(i % 2, 0, 40)
      const now = drawn(g).filter((t) => t >= N * 2).length / 6
      expect(last - now).toBeLessThanOrEqual(1)
      last = now
    }
    expect(last).toBeLessThanOrEqual(11)
    expect(last).toBeGreaterThanOrEqual(9)
  })

  it('detailFade finds the glass, door and shutter triangles of the twin and the wall colour of the plain box', () => {
    const style = resolveStyle(Object.values(HOUSE_STYLES)[0])
    const plain = new TriBuilder()
    plain.quad([0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0], style.walls[0])
    const win = new TriBuilder()
    win.quad([0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0], style.walls[0])
    win.quad([1, 1, 0.05], [2, 1, 0.05], [2, 2, 0.05], [1, 2, 0.05], style.glass)
    const f = detailFade(plain, 0, win, 0, style)!
    expect(f.at).toEqual([2, 3])
    expect(f.wall).toEqual(style.walls[0])
  })
})

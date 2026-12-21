import { describe, expect, it } from 'vitest'
import { nudgeOffRoad, rectProbes, type Rect } from '../shared/buildings'
import { CellClearance, EAVES_M, edgeNearest, ownsPoint, runsOf, Standing, waterBlocked, type RoadLine, type WaterProbe } from './cell-placement'
import { TerrainSampler } from './terrain-sampler'
import { runSync } from '../shared/steps'

/** A straight road along x at z = 0: samples every 10 m from -100 to 100, flat at y */
function road(kinds: (x: number) => string = () => 'ground', y = 100, cls: RoadLine['cls'] = 'tertiary'): RoadLine {
  const xs: number[] = []
  for (let x = -100; x <= 100; x += 10) xs.push(x)
  return { cls, sx: xs, sz: xs.map(() => 0), profile: { y: xs.map(() => y), kind: xs.map(kinds) } }
}
const house = (cx: number, cz: number, w = 10, d = 8): Rect => ({ cx, cz, w, d, ux: 1, uz: 0 })
const flat = (y: number) => () => y
const BOX = { minX: -200, maxX: 200, minZ: -200, maxZ: 200 }

describe('runsOf', () => {
  it('splits a way at the samples that do not pass', () => {
    const l = road((x) => (x > -20 && x < 20 ? 'tunnel' : 'ground'))
    const runs = runsOf(l, (k) => k !== 'tunnel')
    expect(runs).toHaveLength(2)
    expect(runs[0].x[runs[0].n - 1]).toBe(-20)
    expect(runs[1].x[0]).toBe(20)
  })
})

describe('CellClearance', () => {
  it('blocks a footprint in the carriageway and passes one beside it', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road())
    expect(cc.footBlocked(house(0, 2), flat(100))).toBe(true)
    expect(cc.footBlocked(house(0, 12), flat(100))).toBe(false)
  })

  it('lets a front touch the street edge by the slack only', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road())
    // tertiary strip 3 m + 0.3 for cars; a wall (and its eaves) 3.0 m from the centre line is clear with the slack
    expect(cc.footBlocked(house(0, 3.0 + 4 + EAVES_M), flat(100))).toBe(false)
    expect(cc.footBlocked(house(0, 2.0 + 4 + EAVES_M), flat(100))).toBe(true)
  })

  it('does not care about a tunnel under the hill', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road((x) => (Math.abs(x) < 50 ? 'tunnel' : 'ground')))
    expect(cc.footBlocked(house(0, 0), flat(130))).toBe(false)
    expect(cc.footBlocked(house(80, 0), flat(100))).toBe(true)
  })

  it('drops a footprint over a bridge deck whatever the ground below', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road((x) => (Math.abs(x) < 50 ? 'bridge' : 'ground')))
    // the terrain under a bridge is 25 m down, far under the deck's rule height
    expect(cc.footBlocked(house(0, 0), flat(75))).toBe(true)
    expect(cc.footBlocked(house(0, 20), flat(75))).toBe(false)
  })

  it('reserves both ramps even when there is only one bridge sample', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road(x => x === 0 ? 'bridge' : 'ground'))
    for (const x of [-7, 7]) expect(cc.footBlocked(house(x, 0, 3, 3), flat(60))).toBe(true)
  })

  it('checks the top storeys against a street high on a slope', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road())
    expect(cc.footBlocked(house(0, 0), flat(80), undefined, 12)).toBe(false)
    expect(cc.footBlocked(house(0, 0), flat(80), undefined, 24)).toBe(true)
  })

  it('knows every road of the cell, paths with their half width only', () => {
    const cc = new CellClearance(BOX)
    cc.addLine(road())
    cc.addLine({ cls: 'path', sx: [0, 0, 0], sz: [20, 40, 60], profile: { y: [100, 100, 100], kind: ['ground', 'ground', 'ground'] } })
    expect(cc.footBlocked(house(0, 40), flat(100))).toBe(true)
    expect(cc.footBlocked(house(8, 40), flat(100))).toBe(false)
  })
})

describe('CellClearance on thin and slanting roads', () => {
  it('finds a 0.8 m wide path under a big roof, whatever the sampling', () => {
    const cc = new CellClearance(BOX)
    // a path along z at x = 0.35: 2.4 m wide minus the slack, between where a 2 m sampling grid would look
    cc.addLine({ cls: 'path', sx: [0.35, 0.35], sz: [0, 100], profile: { y: [100, 100], kind: ['ground', 'ground'] } })
    for (const w of [10, 14, 22, 38]) expect(cc.footBlocked(house(0.35, 50, w, 12), flat(100))).toBe(true)
  })

  it('sees a slanting road clip a corner of a turned footprint, and not one that passes outside', () => {
    const cc = new CellClearance(BOX)
    cc.addLine({ cls: 'tertiary', sx: [-40, 40], sz: [-40, 40], profile: { y: [100, 100], kind: ['ground', 'ground'] } })
    const turned = (cx: number, cz: number): Rect => ({ cx, cz, w: 10, d: 8, ux: Math.SQRT1_2, uz: Math.SQRT1_2 })
    expect(cc.footBlocked(turned(8, 0), flat(100))).toBe(true)
    expect(cc.footBlocked(turned(40, 0), flat(100))).toBe(false)
  })
})

describe('waterBlocked', () => {
  const lake: WaterProbe = {
    anyWaterIn: (minX) => minX < 100,
    waterAt: (x) => (x >= 50 ? { level: 10, still: true } : null),
    riverNear: () => null,
  }
  it('keeps off the lake and its 6 m shore easing', () => {
    expect(waterBlocked(lake, house(60, 0))).toBe(true)
    expect(waterBlocked(lake, house(42, 0))).toBe(true)
    expect(waterBlocked(lake, house(30, 0))).toBe(false)
  })
  it('keeps off a river but may stand on its bank easing', () => {
    // a river along z = 0, 4 m half width
    const river: WaterProbe = {
      anyWaterIn: () => true,
      waterAt: (_x, z) => (Math.abs(z) < 5 ? { level: 5, still: false } : null),
      riverNear: (_x, z) => ({ d: Math.abs(z), level: 5, half: 4 }),
    }
    expect(waterBlocked(river, house(0, 3))).toBe(true)
    expect(waterBlocked(river, house(0, 4 + 2 + 4 + 0.5))).toBe(false)
  })
  it('does no per-sample work without water near', () => {
    let calls = 0
    const dry: WaterProbe = { anyWaterIn: () => false, waterAt: () => (calls++, null), riverNear: () => (calls++, null) }
    expect(waterBlocked(dry, house(0, 0))).toBe(false)
    expect(calls).toBe(0)
  })
})

describe('ownership', () => {
  it('one tile owns a point, its neighbour does not', () => {
    // z14 tile around (6.0, 45.9)
    const n = 2 ** 14
    const tx = Math.floor(((6.0 + 180) / 360) * n)
    const latRad = (45.9 * Math.PI) / 180
    const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)
    expect(ownsPoint(6.0, 45.9, { z: 14, x: tx, y: ty })).toBe(true)
    expect(ownsPoint(6.0, 45.9, { z: 14, x: tx + 1, y: ty })).toBe(false)
    expect(ownsPoint(6.0, 45.9, { z: 14, x: tx, y: ty - 1 })).toBe(false)
  })
})

describe('Standing', () => {
  it('matches the original nearby lists for angled plots, cell borders and settlement counts', () => {
    const s = new Standing()
    for (let i = 0; i < 80; i++) {
      s.add({ ...house((i * 43) % 320 - 160, (i * 59) % 300 - 150, 6 + i % 17, 7 + i % 9),
        ux: Math.cos(i), uz: Math.sin(i) })
    }
    let different = 0
    for (let x = -160; x <= 160; x += 5) for (let z = -160; z <= 160; z += 5) {
      const probe = house(x, z, 1, 1)
      for (const pad of [.5, 2.5]) {
        const blocked = s.near(probe, pad).some(h => {
          const dx = x - h.cx, dz = z - h.cz
          return Math.max(Math.abs(dx * h.ux + dz * h.uz) - h.w / 2, Math.abs(-dx * h.uz + dz * h.ux) - h.d / 2) < pad
        })
        if (s.blocksPoint(x, z, pad, 'footprint') !== blocked) different++
      }
      const close = s.near(probe, 22).filter(h => Math.hypot(x - h.cx, z - h.cz) - Math.max(h.w, h.d) / 2 < 22)
      if (s.blocksPoint(x, z, 22, 'settlement') !== (close.length >= 2)) different++
    }
    expect(different).toBe(0)
  })

  it('shrinks a house that cuts into a neighbour and drops one that cannot clear', () => {
    const s = new Standing()
    s.add(house(0, 0))
    expect(s.clear(house(12, 0))).not.toBeNull()
    const cut = s.clear(house(6, 0))
    expect(cut === null || cut.w < 10).toBe(true)
    expect(s.clear(house(0, 0, 4, 4))).toBeNull()
  })
})

describe('nudging off a road by the distance to its edge', () => {
  const edge = (_x: number, z: number) => Math.abs(z) - 3
  it('moves a house standing in a narrow street away from the road', () => {
    const r = nudgeOffRoad(house(0, 4.5, 10, 6), rectProbes, edgeNearest(edge), 0.6, 3)
    expect(r).not.toBeNull()
    expect(Math.abs(r!.cz) - 3 - 3).toBeGreaterThanOrEqual(0.55)
  })
  it('drops a house that would need more than the maximum push', () => {
    expect(nudgeOffRoad(house(0, 0, 10, 6), rectProbes, edgeNearest(edge), 0.6, 3)).toBeNull()
  })
})

describe('TerrainSampler', () => {
  // two triangles over 0..64 m with y = 0.1 x + 0.05 z
  const xz = [0, 0, 64, 0, 64, 64, 0, 64]
  const ys = xz.map((_v, i) => (i % 2 === 0 ? 0.1 * xz[i] + 0.05 * xz[i + 1] : 0))
  const y = (i: number) => 0.1 * xz[2 * i] + 0.05 * xz[2 * i + 1]
  void ys
  const s = new TerrainSampler(xz, y, [0, 1, 2, 0, 2, 3], { minX: 0, maxX: 64, minZ: 0, maxZ: 64 }, () => -1)
  runSync(s.index())
  it('interpolates the drawn triangles', () => {
    expect(s.heightAt(10, 20)).toBeCloseTo(2, 5)
    expect(s.heightAt(50, 10)).toBeCloseTo(5.5, 5)
    expect(s.heightAt(1, 63)).toBeCloseTo(3.25, 5)
  })
  it('falls back outside the triangles', () => {
    expect(s.heightAt(-5, 10)).toBe(-1)
    expect(s.heightAt(500, 500)).toBe(-1)
  })
})

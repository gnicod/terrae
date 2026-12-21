import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { localProjection } from '../shared/projection'
import { PALETTES } from '../shared/biome-palette'
import { cellBounds, cellOf } from './cells'
import { sampleWay } from './road-profile'
import { cellBorder, planTerrain, VERTEX_BANK, VERTEX_BORDER, VERTEX_LATTICE, VERTEX_ROW, VERTEX_SHORE, type TerrainLine } from './cell-terrain'
import {
  BANK_MIN_ROAD_M, BANK_OFFSET_M, BANK_SLOPE_TAN, banksOffIn, bankOffsetM, bankCapFor, bankPitchFor, bankPoint, demTan, fanWeight, hash2, planBankPoints, rockSlopeShare,
} from './cell-banks'
import { bareShareOf, fanColour, paintBank, SNOW_LUMA } from '../v2-scene/cell-banks'

const proj = localProjection(6.13, 45.9)
const cell = cellOf(0, 0, proj)
const bounds = cellBounds(cell, proj)
const midZ = (bounds.minZ + bounds.maxZ) / 2
const x0 = bounds.minX + 300

function lineOf(xs: number[], zs: number[], cls: TerrainLine['cls'] = 'secondary'): TerrainLine {
  const s = sampleWay(xs, zs)
  return { cls, x: xs, z: zs, sx: s.x, sz: s.z, bench: new Uint8Array(s.x.length) }
}

/** A hillside climbing 36 degrees to the south of the road (z grows), flat to the north */
const hill = (_x: number, z: number): number => Math.max(0, z - (midZ + 14)) * 0.72
const road = lineOf([x0, x0 + 600, x0 + 1200], [midZ, midZ + 6, midZ])
const roadDist = (x: number, z: number): number => {
  let best = Infinity
  for (let i = 0; i + 1 < road.x.length; i++) {
    const ax = road.x[i]
    const az = road.z[i]
    const dx = road.x[i + 1] - ax
    const dz = road.z[i + 1] - az
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)))
    best = Math.min(best, Math.hypot(x - ax - dx * u, z - az - dz * u))
  }
  return best
}

function bankPoints(pitch: number): Float64Array {
  const g = planBankPoints({ bounds, pitch, dem: hill, roadDist })
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}

const base = { bounds, border: cellBorder(cell, proj), grid: 40, rowsNearBorderOnly: false, lines: [road] }

describe('F2 bank points', () => {
  const pitch = 6
  const xz = bankPoints(pitch)
  it('are found only on steep ground near the road, clear of the flat band', () => {
    expect(xz.length / 2).toBeGreaterThan(500)
    expect(xz.length / 2).toBeLessThanOrEqual(bankCapFor(pitch))
    for (let i = 0; i < xz.length; i += 2) {
      const d = roadDist(xz[i], xz[i + 1])
      expect(d).toBeGreaterThanOrEqual(BANK_MIN_ROAD_M)
      expect(d).toBeLessThanOrEqual(60)
      expect(demTan(hill, xz[i], xz[i + 1], pitch * 0.5)).toBeGreaterThan(BANK_SLOPE_TAN)
    }
  })

  it('come from a hash of the world grid cell: the same twice, every point inside its own jitter box', () => {
    expect(Array.from(bankPoints(pitch))).toEqual(Array.from(xz))
    const [px, pz] = bankPoint(37, -12, pitch)
    expect(bankPoint(37, -12, pitch)).toEqual([px, pz])
    expect(Math.abs(px / pitch - 37)).toBeLessThanOrEqual(0.35 + 1e-9)
    expect(Math.abs(pz / pitch + 12)).toBeLessThanOrEqual(0.35 + 1e-9)
  })

  it('leave the border vertices of the plan bit for bit as they are, and add none of their own', () => {
    const a = planTerrain(base)
    const b = planTerrain({ ...base, bank: { xz, pitch } })
    expect(b.nBorder).toBe(a.nBorder)
    expect(Array.from(b.xz.slice(0, a.nBorder * 2))).toEqual(Array.from(a.xz.slice(0, a.nBorder * 2)))
    expect(Array.from(b.kind.slice(0, a.nBorder)).every((k) => k === VERTEX_BORDER)).toBe(true)
    // the other kinds keep their order and places: bank vertices come last
    const n0 = a.kind.length
    expect(Array.from(b.xz.slice(0, n0 * 2))).toEqual(Array.from(a.xz))
    expect(Array.from(b.kind.slice(0, n0))).toEqual(Array.from(a.kind))
  })

  it('stand a pitch from every row, the border and the shore, outside the flat band, and the plan is stable', () => {
    const plan = planTerrain({ ...base, bank: { xz, pitch } })
    const again = planTerrain({ ...base, bank: { xz, pitch } })
    expect(Array.from(again.xz)).toEqual(Array.from(plan.xz))
    expect(Array.from(again.tris)).toEqual(Array.from(plan.tris))
    let banks = 0
    for (let i = 0; i < plan.kind.length; i++) {
      if (plan.kind[i] !== VERTEX_BANK) continue
      banks++
      const x = plan.xz[2 * i]
      const z = plan.xz[2 * i + 1]
      expect(Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z)).toBeGreaterThanOrEqual(pitch)
      expect(roadDist(x, z)).toBeGreaterThanOrEqual(BANK_MIN_ROAD_M - 0.2)
      for (let v = 0; v < plan.kind.length; v++) {
        const k = plan.kind[v]
        if (k !== VERTEX_ROW && k !== VERTEX_BORDER && k !== VERTEX_SHORE) continue
        if (Math.abs(plan.xz[2 * v] - x) > pitch || Math.abs(plan.xz[2 * v + 1] - z) > pitch) continue
        expect(Math.hypot(plan.xz[2 * v] - x, plan.xz[2 * v + 1] - z)).toBeGreaterThanOrEqual(pitch - 1e-9)
      }
    }
    expect(banks).toBeGreaterThan(300)
  })

  it('add triangles in the brief band on a kilometre of hillside road, none with no bank input (the switch)', () => {
    const a = planTerrain(base)
    const b = planTerrain({ ...base, bank: { xz, pitch } })
    const off = planTerrain({ ...base, bank: undefined })
    expect(off.kind.length).toBe(a.kind.length)
    expect(off.tris.length).toBe(a.tris.length)
    const delta = (b.tris.length - a.tris.length) / 3
    expect(delta).toBeGreaterThan(800)
    expect(delta).toBeLessThan(9000)
    expect(Array.from(b.kind).filter((k) => k === VERTEX_LATTICE).length).toBe(Array.from(a.kind).filter((k) => k === VERTEX_LATTICE).length)
  })

  it('a flat hillside gets no bank points, and the pitch follows the tier', () => {
    const g = planBankPoints({ bounds, pitch, dem: () => 100, roadDist })
    let r = g.next()
    while (!r.done) r = g.next()
    expect(r.value.length).toBe(0)
    expect(bankPitchFor(1)).toBe(0)
    expect(bankPitchFor(1.3)).toBeCloseTo(9)
    expect(bankPitchFor(1.8)).toBe(6)
    expect(bankPitchFor(2.5)).toBe(6)
    expect(bankPitchFor(5)).toBe(4)
  })

  it('banks off needs the dev hooks', () => {
    expect(banksOffIn('?w3dbanks=off&w3ddev=1', false)).toBe(true)
    expect(banksOffIn('?w3dbanks=off', true)).toBe(true)
    expect(banksOffIn('?w3dbanks=off', false)).toBe(false)
    expect(banksOffIn('?w3ddev=1', false)).toBe(false)
  })
})

describe('F2 heights and colours', () => {
  it('the normal offset is zero on gentle ground and in the flat band, seeded, and at most a quarter metre along the normal', () => {
    expect(bankOffsetM(100, 200, 0.2, 40)).toBe(0)
    expect(bankOffsetM(100, 200, 0.9, 11.9)).toBe(0)
    expect(bankOffsetM(100.3, 200.1, 0.9, 40)).toBe(bankOffsetM(100.3, 200.1, 0.9, 40))
    let max = 0
    let neg = 0
    let pos = 0
    for (let i = 0; i < 400; i++) {
      const o = bankOffsetM(i * 3.7, i * 1.3, 0.84, 30)
      max = Math.max(max, Math.abs(o) * Math.cos(Math.atan(0.84)))
      if (o < 0) neg++
      else pos++
    }
    expect(max).toBeLessThanOrEqual(BANK_OFFSET_M + 1e-9)
    expect(neg).toBeGreaterThan(100)
    expect(pos).toBeGreaterThan(100)
    expect(hash2(1, 2, 3)).toBeGreaterThanOrEqual(0)
    expect(hash2(1, 2, 3)).toBeLessThan(1)
  })

  it('the rock face starts around 31 degrees, is whole by 39, and a fan lasts its seeded length', () => {
    expect(rockSlopeShare(Math.tan(25 * (Math.PI / 180)))).toBe(0)
    expect(rockSlopeShare(Math.tan(35 * (Math.PI / 180)))).toBeGreaterThan(0.3)
    expect(rockSlopeShare(Math.tan(35 * (Math.PI / 180)))).toBeLessThan(0.7)
    expect(rockSlopeShare(Math.tan(40 * (Math.PI / 180)))).toBe(1)
    let near = 0
    for (let k = 0; k < 200; k++) {
      expect(fanWeight(60, k * 13, k * 7, 1, 0)).toBe(0)
      near += fanWeight(5, k * 13, k * 7, 1, 0)
    }
    expect(near).toBeGreaterThan(10)
  })

  const rows = Object.entries(PALETTES) as Array<[string, (typeof PALETTES)['alpine-valley']]>
  it.each(rows)('rock and scree colours of %s are mixes of the palette rock row, the ground under them and white', (_id, row) => {
    const rock = new THREE.Color(row.rock)
    const ground = new THREE.Color(row.meadow)
    const out = new THREE.Color()
    for (const lava of [false, true]) {
      fanColour(out, rock, ground, lava)
      for (const ch of ['r', 'g', 'b'] as const) {
        const lo = Math.min(rock[ch], ground[ch])
        const hi = Math.max(rock[ch], ground[ch], 1)
        expect(out[ch]).toBeGreaterThanOrEqual(lo - 1e-6)
        expect(out[ch]).toBeLessThanOrEqual(hi + 1e-6)
      }
      if (lava) expect(out.getHex()).toBe(rock.getHex())
    }
    const face = ground.clone()
    expect(paintBank(face, rock, false, 0, 1, 0)).toBe(true)
    // 90 % of the way to the rock row, from the ground
    expect(face.r).toBeCloseTo(ground.r + (rock.r - ground.r) * 0.9, 5)
    expect(face.b).toBeCloseTo(ground.b + (rock.b - ground.b) * 0.9, 5)
  })

  it('snow-bright ground, water, buildings and farmland keep their colour; woods take little', () => {
    const rock = new THREE.Color(PALETTES['alpine-high'].rock)
    const snow = new THREE.Color('#F4F2F4')
    expect(0.2126 * snow.r + 0.7152 * snow.g + 0.0722 * snow.b).toBeGreaterThan(SNOW_LUMA)
    expect(paintBank(snow, rock, false, 0, 1, 0)).toBe(false)
    for (const code of [2, 5, 6, 7, 8, 9]) expect(bareShareOf(code)).toBe(0)
    expect(bareShareOf(3)).toBeLessThan(0.3)
    expect(bareShareOf(0)).toBe(1)
  })
})

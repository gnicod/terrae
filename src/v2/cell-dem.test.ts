import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import type { TilePixels } from '../engine/dem'
import { cellBounds, cellOf, type CellId } from './cells'
import { HIRES_FADE, hiresTilesOf, hiresWeight, makeCellDem } from './cell-dem'

/** A 256 px Terrarium tile of one height */
function flat(h: number): TilePixels {
  const px = new Uint8ClampedArray(256 * 256 * 4)
  const v = h + 32768
  for (let i = 0; i < 256 * 256; i++) {
    px[i * 4] = Math.floor(v / 256)
    px[i * 4 + 1] = Math.floor(v) % 256
    px[i * 4 + 2] = Math.floor((v - Math.floor(v)) * 256)
    px[i * 4 + 3] = 255
  }
  return px
}

const proj = localProjection(6.13, 45.9)
const A = cellOf(0, 0, proj)
const B: CellId = { z: 14, x: A.x + 1, y: A.y }
const COARSE = flat(100)
const HIRES = flat(110)
const all = [true, true, true, true]

describe('hiresWeight', () => {
  it('is 1 over the inner 60 % and 0 at the margin', () => {
    expect(hiresWeight(0.5, 0.5, all)).toBe(1)
    expect(hiresWeight(HIRES_FADE, 0.5, all)).toBe(1)
    expect(hiresWeight(0, 0.5, all)).toBe(0)
    expect(hiresWeight(0.5, 1, all)).toBe(0)
    expect(hiresWeight(0.1, 0.5, all)).toBeGreaterThan(0)
    expect(hiresWeight(0.1, 0.5, all)).toBeLessThan(1)
  })
  it('fades around a missing child tile and is 0 on it', () => {
    const held = [true, true, true, false]
    expect(hiresWeight(0.75, 0.75, held)).toBe(0)
    expect(hiresWeight(0.25, 0.25, held)).toBe(1)
    expect(hiresWeight(0.45, 0.45, held)).toBeLessThan(1)
  })
})

describe('makeCellDem', () => {
  const cellDem = (cell: CellId, hires: boolean, held = all) =>
    makeCellDem({ cell, proj, coarse: () => COARSE, hires: hires ? () => HIRES : undefined, held: hires ? held : [false, false, false, false] })

  it('is the Terrarium height without hires, the hires height at the centre, never NaN', () => {
    const a = cellDem(A, true)
    const b = cellDem(B, false)
    const bb = cellBounds(A, proj)
    expect(a.hiresShare).toBe(1)
    expect(b.hiresShare).toBe(0)
    expect(a.demAt((bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2)).toBeCloseTo(110, 1)
    expect(b.demAt(0, 0)).toBeCloseTo(100, 1)
    const none = makeCellDem({ cell: A, proj, coarse: () => undefined, held: [false, false, false, false] })
    expect(none.demAt(5, 5)).toBe(0)
    expect(none.coarseOk).toBe(false)
    expect(none.tryDemAt(5, 5)).toBeNaN()
    expect(b.tryDemAt(0, 0)).toBeCloseTo(100, 1)
    expect(a.groundAt(10, 10)).toBe(a.demAt(10, 10))
  })

  it('has no step across a hires / no-hires edge (a 10 m offset, <= 2 m per metre)', () => {
    const a = cellDem(A, true)
    const b = cellDem(B, false)
    const ba = cellBounds(A, proj)
    const bb = cellBounds(B, proj)
    const z = (ba.minZ + ba.maxZ) / 2
    const edge = (ba.maxX + bb.minX) / 2
    let prev: number | null = null
    let maxSlope = 0
    for (let x = (ba.minX + ba.maxX) / 2; x <= (bb.minX + bb.maxX) / 2; x += 1) {
      const h = x < edge ? a.demAt(x, z) : b.demAt(x, z)
      if (prev !== null) maxSlope = Math.max(maxSlope, Math.abs(h - prev))
      prev = h
    }
    expect(maxSlope).toBeLessThan(2)
    expect(maxSlope).toBeGreaterThan(0)
    // The edge itself: both sides read the Terrarium height
    expect(a.demAt(edge - 0.01, z)).toBeCloseTo(b.demAt(edge + 0.01, z), 1)
  })

  it('has no step around a missing child tile inside the cell', () => {
    const a = cellDem(A, true, [true, true, true, false])
    const ba = cellBounds(A, proj)
    const z = (ba.minZ + ba.maxZ) / 2 + 300
    let prev: number | null = null
    let maxSlope = 0
    for (let x = ba.minX; x <= ba.maxX; x += 1) {
      const h = a.demAt(x, z)
      if (prev !== null) maxSlope = Math.max(maxSlope, Math.abs(h - prev))
      prev = h
    }
    expect(maxSlope).toBeLessThan(2)
  })
})

describe('hiresTilesOf', () => {
  it('is the 4 z15 children, row-major', () => {
    expect(hiresTilesOf({ z: 14, x: 3, y: 5 })).toEqual([{ z: 15, x: 6, y: 10 }, { z: 15, x: 7, y: 10 }, { z: 15, x: 6, y: 11 }, { z: 15, x: 7, y: 11 }])
  })
})

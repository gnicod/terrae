import { describe, expect, it } from 'vitest'
import { ROUTE_CELL_REACH_M, routeCellKeys } from './route-cells'

const keyOf = (x: number, z: number) => `${Math.floor(x / 1000)}/${Math.floor(z / 1000)}`

describe('S2b route cells', () => {
  it('a straight route down the middle of a row of cells: that row only (and the cells its ends reach into)', () => {
    const k = routeCellKeys((s) => ({ x: 500 + s, z: 500 }), 2_000, keyOf)
    expect([...k].sort()).toEqual(['0/0', '1/0', '2/0'])
  })
  it('within the near-building reach of a border: the cell across it too', () => {
    const k = routeCellKeys((s) => ({ x: s, z: 1_000 - ROUTE_CELL_REACH_M / 2 }), 999, keyOf)
    expect(k.has('0/1')).toBe(true)
    expect(k.has('0/0')).toBe(true)
  })
})

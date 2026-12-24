import { expect, it } from 'vitest'
import { hedgeStrip, HEDGE_HALF_W } from './hedge-strip'
import { tuftGeometry } from './cell-cover'

it('closes both ends of each visible hedge run and excludes gaps from length', () => {
  const mesh = { p: [] as number[], c: [] as number[] }
  let metres = 0
  const tris = hedgeStrip(mesh, [[0, 0], [9, 0]], () => 0, x => x !== 4.5, () => true, 77,
    { onLength: m => { metres = m } })
  expect(metres).toBe(6)
  expect(tris).toBe(4 * 6 + 4 * 2)
  expect(mesh.p.length).toBe(tris * 9)
  expect(mesh.c.length).toBe(mesh.p.length)
  const ends = []
  for (let i = 0; i < mesh.p.length; i += 9) {
    const x = mesh.p[i]
    if (x === mesh.p[i + 3] && x === mesh.p[i + 6]) ends.push(x)
    for (const j of [2, 5, 8]) expect(Math.abs(mesh.p[i + j])).toBeLessThanOrEqual(HEDGE_HALF_W)
  }
  expect(ends).toEqual([0, 0, 3, 3, 6, 6, 9, 9])
})

it('keeps the tuft budget with darker roots and five different tip heights', () => {
  const g = tuftGeometry()
  const p = g.getAttribute('position'), c = g.getAttribute('color')
  expect(p.count).toBe(15)
  const tips = new Set<number>()
  for (let i = 0; i < p.count; i += 3) {
    expect(p.getY(i)).toBe(0)
    expect(c.getY(i)).toBeLessThan(c.getY(i + 2))
    tips.add(p.getY(i + 2))
  }
  expect(tips.size).toBe(5)
  g.dispose()
})

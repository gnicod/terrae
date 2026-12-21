import { expect, it } from 'vitest'
import { switchbackWidths, widthAt } from './road-width'
import type { Profile } from './road-profile'

function hairpin() {
  const x = Array.from({ length: 42 }, (_, i) => 5 * Math.min(i, 41 - i))
  const z = x.map((_, i) => i <= 20 ? 0 : 7.2)
  const s = Float32Array.from(x, (_, i) => i * 5 + (i > 20 ? 2.2 : 0))
  const p: Profile = { cls: 'secondary', s, y: s.map(d => 400 + d * .065), kind: x.map(() => 'ground'),
    straight: false, nodeAt: Int32Array.of(0, 10, 41) }
  return { x, z, p }
}

it('leaves room for an embankment between stacked bends without altering the gradient', () => {
  const { x, z, p } = hairpin()
  const before = p.y.slice()
  const widths = switchbackWidths(x, z, p)!
  expect(widthAt(widths, 0)).toBeCloseTo(3.6)
  expect(widthAt(widths, 52)).toBeCloseTo(2.4)
  expect(widthAt(widths, 157)).toBeCloseTo(2.4)
  expect(p.y).toEqual(before)
  for (let i = 1; i < p.s.length; i++) {
    expect(Math.abs(widths.half[i] - widths.half[i - 1])).toBeLessThanOrEqual(.061 * (p.s[i] - p.s[i - 1]))
  }
})

it('preserves junction mouths and excludes level turns and structures', () => {
  const { x, z, p } = hairpin()
  expect(widthAt(switchbackWidths(x, z, p, i => i === 1)!, 50)).toBeCloseTo(3.6)
  p.kind.fill('bridge', 21)
  expect(switchbackWidths(x, z, p)).toBeUndefined()
  p.kind.fill('ground')
  p.y.fill(400)
  expect(switchbackWidths(x, z, p)).toBeUndefined()
})

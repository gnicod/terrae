import { describe, expect, it } from 'vitest'
import { createAttrSink } from './attr-sink'

function sink() {
  const dom: [string, string][] = []
  const s = createAttrSink({ setAttribute: (k, v) => dom.push([k, v]) })
  return { s, dom }
}

describe('attr sink', () => {
  it('writes a string once per change, like the old setAttr', () => {
    const { s, dom } = sink()
    s.str('load', 'build 1/9')
    s.str('load', 'build 1/9')
    s.str('load', 'build 2/9')
    expect(dom).toEqual([['data-load', 'build 1/9'], ['data-load', 'build 2/9']])
  })

  it('formats a number only when it changed, and writes what String / toFixed write', () => {
    const { s, dom } = sink()
    s.num('cells-live', 4)
    s.num('cells-live', 4)
    s.num('cells-live', 5)
    s.fixed('rider-km', 1.23456, 2)
    s.fixed('rider-km', 1.23456, 2)
    s.fixed('rider-km', 1.23457, 2)
    s.num('nan', NaN)
    s.num('nan', NaN)
    expect(dom).toEqual([['data-cells-live', '4'], ['data-cells-live', '5'], ['data-rider-km', '1.23'], ['data-nan', 'NaN']])
  })

  it('a frame where nothing moved builds no string', () => {
    const { s } = sink()
    const real = Number.prototype.toFixed
    const realString = globalThis.String
    let built = 0
    const frame = (a: number, b: number) => {
      s.num('a', a)
      s.fixed('b', b, 1)
      if (s.changed('t', a, b)) s.str('t', `${a}/${b}`)
    }
    frame(1, 2.5)
    Number.prototype.toFixed = function (this: number, d?: number) {
      built++
      return real.call(this, d)
    }
    try {
      frame(1, 2.5)
      frame(1, 2.5)
    } finally {
      Number.prototype.toFixed = real
    }
    expect(built).toBe(0)
    expect(globalThis.String).toBe(realString)
    expect(s.changed('t', 1, 2.5)).toBe(false)
    expect(s.changed('t', 1, 2.6)).toBe(true)
    expect(s.changed('t', 1, 2.6, 0, 0)).toBe(false)
  })
})

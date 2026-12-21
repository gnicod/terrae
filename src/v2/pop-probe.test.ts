import { describe, expect, it } from 'vitest'
import { POP_R_M, popCount, popRow, type PopSite } from './pop-probe'

const sites: PopSite[] = [
  { x: 10, z: 0, sp: 'pine', full: true },
  { x: 0, z: 120, sp: 'beech', full: false },
  { x: 250, z: 0, sp: 'larch', full: true },
  { x: 400, z: 0, sp: 'pine', full: true },
]

describe('S2b pop probe', () => {
  it('counts the sites within 300 m, full ones apart, order-free signature', () => {
    expect(POP_R_M).toBe(300)
    const a = popCount(sites, 0, 0)
    expect(a.trees).toBe(3)
    expect(a.full).toBe(2)
    expect(popCount([...sites].reverse(), 0, 0).sig).toBe(a.sig)
    expect(popCount(undefined, 0, 0)).toEqual({ trees: 0, full: 0, sig: 0 })
  })

  it('a re-roll at the same count is a change; a cut is a fall; the same build is neither', () => {
    const same = popRow('k', { sites, bld: 5 }, { sites: [...sites], bld: 5 }, 0, 0, 2)
    expect(same.fell).toBe(false)
    expect(same.changed).toBe(false)
    const reroll = sites.map((s, i) => (i === 0 ? { ...s, sp: 'beech' } : s))
    const r = popRow('k', { sites, bld: 5 }, { sites: reroll, bld: 5 }, 0, 0, 2)
    expect(r.fell).toBe(false)
    expect(r.changed).toBe(true)
    const cut = popRow('k', { sites, bld: 5 }, { sites: sites.slice(1), bld: 5 }, 0, 0, 2)
    expect(cut.fell).toBe(true)
    const fewerBld = popRow('k', { sites, bld: 5 }, { sites, bld: 3 }, 0, 0, 2)
    expect(fewerBld.fell).toBe(true)
    // Beyond the radius nothing counts
    expect(popRow('k', { sites, bld: 0 }, { sites: sites.slice(0, 3), bld: 0 }, 0, 0, 2).changed).toBe(false)
  })
})

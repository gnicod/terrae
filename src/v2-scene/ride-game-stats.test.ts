import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { createRideStats, type RideStatsDeps } from './ride-game-stats'
import { liveAccount } from './engine-live'
import type { EngineFrame } from '../engine/engine'
import { createAttrSink } from '../engine/attr-sink'

/** A stand-in for every dep this test does not look at: any field, any call, iterates empty, prints 0 */
function anything(): unknown {
  const f = () => p
  const p: unknown = new Proxy(f, {
    get: (_t, k) => {
      if (k === Symbol.toPrimitive) return () => 0
      if (k === Symbol.iterator) return function* () {}
      return p
    },
    apply: () => p,
  })
  return p
}

function setup() {
  const writes: string[] = []
  const acct = liveAccount()
  acct.builtTotal = 1234.4
  const d = new Proxy(
    {
      setAttr: (k: string) => writes.push(k),
      attr: { ...createAttrSink({ setAttribute: (k) => writes.push(k.slice(5)) }), str: (k: string) => writes.push(k) },
      acct,
      proj: localProjection(6.13, 45.9),
      hud: { x: 0, z: 0, tunnel: false },
      live: new Map(),
      liveGroups: new Map(),
      cells: { origin: 'blob' },
      look: { season: 'summer' },
      cyclists: { isOn: () => true, count: () => 3 },
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : anything()) },
  ) as unknown as RideStatsDeps
  return { stats: createRideStats(d), writes }
}

describe('ride game stats', () => {
  it('writes the per-frame stats every frame and the live-set burst only when the live set changed', () => {
    const r = setup()
    const f = { liveChanged: false } as EngineFrame
    r.stats(f)
    const quiet = [...r.writes]
    expect(quiet).toContain('cells-live')
    expect(quiet).toContain('season')
    expect(quiet).not.toContain('tris-built')
    expect(quiet).not.toContain('dem-share')
    r.writes.length = 0
    f.liveChanged = true
    r.stats(f)
    // nothing moved: the numbers are not formatted again, the strings the frame already has are offered again
    expect(r.writes).not.toContain('cells-live')
    expect(r.writes).toContain('season')
    expect(r.writes).toContain('tris-built')
    expect(r.writes).toContain('cell-budget')
  })
})

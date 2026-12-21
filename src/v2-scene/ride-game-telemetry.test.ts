import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { localProjection } from '../shared/projection'
import { createRideTelemetry, type RideTelemetryDeps } from './ride-game-telemetry'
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
  const vals = new Map<string, string>()
  let probes = 0
  const d = new Proxy(
    {
      setAttr: (k: string, v: string) => {
        writes.push(k)
        vals.set(k, v)
      },
      attr: { ...createAttrSink({ setAttribute: (k, v) => (writes.push(k.slice(5)), vals.set(k.slice(5), v)) }), str: (k: string, v: string) => (writes.push(k), vals.set(k, v)) },
      acct: liveAccount(),
      proj: localProjection(6.13, 45.9),
      live: new Map(),
      liveGroups: new Map(),
      blobStore: null,
      farBlobs: null,
      bake: null,
      autoProbe: false,
      // E8e: the dev hooks come in as a dep (EngineDebug.hooks): off in this test
      dev: false,
      roadProbe: () => {
        probes++
        return anything()
      },
      measureCarHeights: () => {
        throw new Error('the car heights are a dev hook')
      },
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : anything()) },
  ) as unknown as RideTelemetryDeps
  return { tel: createRideTelemetry(d), writes, vals, probes: () => probes, liveGroups: (d as unknown as { liveGroups: Map<string, unknown> }).liveGroups }
}

describe('ride game telemetry', () => {
  it('writes the ledger telemetry only on a ledger tick, the probe counts and the water every frame', () => {
    const r = setup()
    const f = { t: 0, ledgerTick: false } as EngineFrame
    r.tel(f)
    const quiet = [...r.writes]
    expect(quiet).toContain('road-ok')
    expect(quiet).toContain('water-classes')
    expect(quiet).not.toContain('replans')
    expect(quiet).not.toContain('scape')
    r.writes.length = 0
    f.ledgerTick = true
    r.tel(f)
    expect(r.writes).toContain('replans')
    expect(r.writes).toContain('route-matched-near')
    expect(r.writes.indexOf('replans')).toBeLessThan(r.writes.indexOf('road-ok'))
    expect(r.probes()).toBe(0)
  })

  it('sums the water classes first seen first, the pieces and the beds, and writes them again only when they change', () => {
    const r = setup()
    const cell = (name: string, water: Record<string, unknown>) => {
      const g = new THREE.Group()
      g.userData.water = water
      r.liveGroups.set(name, { cell: { z: 14, x: 0, y: 0 }, ring: 0, group: g })
    }
    cell('a', { classes: { 'pond-green': 2, sea: 1 }, dryBeds: 1, maxPieceMs: 3.5 })
    cell('b', { classes: { sea: 4, 'karst-blue': 1 }, maxPieceMs: 7.25 })
    cell('c', {})
    const f = { t: 0, ledgerTick: false } as EngineFrame
    r.tel(f)
    expect(r.vals.get('water-classes')).toBe('pond-green:2 sea:5 karst-blue:1 beds:1')
    expect(r.vals.get('water-piece-ms')).toBe('7.25')
    expect(r.vals.get('water-piece-ms-best')).toBe('3.5')
    r.writes.length = 0
    r.tel(f)
    expect(r.writes).not.toContain('water-classes')
    expect(r.writes).not.toContain('water-piece-ms-best')
    r.liveGroups.delete('b')
    r.tel(f)
    expect(r.vals.get('water-classes')).toBe('pond-green:2 sea:1 beds:1')
    expect(r.vals.get('water-piece-ms')).toBe('3.5')
  })

  it('an empty world says so on the first frame', () => {
    const r = setup()
    r.tel({ t: 0, ledgerTick: false } as EngineFrame)
    expect(r.vals.get('water-classes')).toBe(' beds:0')
    expect(r.vals.get('water-piece-ms')).toBe('0')
    expect(r.vals.get('water-piece-ms-best')).toBe('0.0')
  })
})

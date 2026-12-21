import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ALL_SEASONS, NO_WINTER, inSeason } from '../shared/life'
import { LIFE_KIT } from '../shared-scene/life-scene'

// The shared kit parts (v1 and v2 life): what the life shader hides by season
const { LifeCells, addFlag, addTerrace, addLaundry, FLAGS } = LIFE_KIT

function masks(fill: (c: InstanceType<typeof LifeCells>) => void): Set<number> {
  const c = new LifeCells(100000)
  fill(c)
  const out = new Set<number>()
  for (const b of c.cells.values()) for (const m of b.mk) out.add(m)
  return out
}

describe('shared life kit', () => {
  it('a terrace and a laundry line are hidden in winter, a flag flies all year', () => {
    let k = 0
    const r = () => ((k = (k * 7 + 3) % 10) / 10)
    const terrace = masks((c) => addTerrace(c, [new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 0, 0), new THREE.Vector3(4, 0, 0)], 1, 0, r))
    expect(terrace.size).toBe(1)
    for (const m of terrace) expect(inSeason(m, 'winter')).toBe(false)
    const laundry = masks((c) => addLaundry(c, 0, 0, 1, 0, 0, 1, 0, r))
    for (const m of laundry) expect(m).toBe(NO_WINTER)
    const flag = masks((c) => addFlag(c, new THREE.Vector3(0, 0, 0), FLAGS.FR!))
    for (const m of flag) expect(m).toBe(ALL_SEASONS)
  })
})

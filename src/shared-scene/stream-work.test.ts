import { describe, expect, it } from 'vitest'
import { RouteIndex } from '../shared/route-index'
import { trackFromLocal } from '../shared/route-track'
import { runSync } from '../shared/steps'
import { buildExtras, buildExtrasSteps, type ExtrasInput } from './extras-scene'
import { groundCoverSteps } from './ground-cover'
import type { Color } from 'three'

describe('live scenery streaming', () => {
  it('finds the same closest road on wide and narrow searches, including equal-distance bends', () => {
    const track = trackFromLocal([[100, -500], [100, 500], [-100, 500], [-100, -500]], () => 10, { step: 4, cornerM: 0 })!
    const index = new RouteIndex(track)
    expect(track.x[index.nearest(0, 0, 3000).i]).toBe(-100)
    for (const radius of [10, 160, 161, 600, 3000]) {
      for (let k = 0; k < 60; k++) {
        const x = 1321 * Math.sin(k * .61), z = 2041 * Math.cos(k * 1.4)
        let best = radius * radius, at = -1
        for (let i = 0; i < track.n; i++) {
          const d = (track.x[i] - x) ** 2 + (track.z[i] - z) ** 2
          if (d < best) { best = d; at = i }
        }
        expect(index.nearest(x, z, radius)).toEqual({ i: at, d: at < 0 ? Infinity : Math.sqrt(best) })
      }
    }
    expect(index.nearest(110, 0, 10).i).toBe(-1)
  })

  it('slices classification and initial slope paint without exposing half a texture', () => {
    let calls = 0, red = 1
    const work = groundCoverSteps({ minX: 0, minZ: 0, maxX: 3200, maxZ: 3200 },
      () => { calls++; return 1 }, (c: Color) => { calls++; c.setRGB(red, 0, 0) })
    let step = work.next()
    while (!step.done) {
      expect(calls).toBeLessThanOrEqual(768)
      calls = 0
      step = work.next()
    }
    const cover = step.value!
    expect((cover.tex.image.data as Uint8Array)[0]).toBe(255)
    red = 0
    cover.repaint()
    expect((cover.tex.image.data as Uint8Array)[0]).toBe(0)
    cover.dispose()
  })

  it('yields within a single long wall and keeps the complete geometry', () => {
    const opts: ExtrasInput = { extras: [{ kind: 'wall', id: 'm', line: [[0, 0], [1200, 0]], tags: {} }],
      owns: () => true, roadDist: () => 50, groundY: x => x * .01, countryAt: () => 'FR', lean: false, seed: 1 }
    const steps = buildExtrasSteps(opts)
    expect(steps.next().done).toBe(false)
    const a = runSync(steps), b = buildExtras(opts)
    expect(a.stats.wall).toBe(1200)
    expect(a.props!.attributes.position.array).toEqual(b.props!.attributes.position.array)
    a.props?.dispose()
    b.props?.dispose()
  })
})

import { describe, expect, it } from 'vitest'
import { resampleRoute } from './map-match'
import { OverlayTrack } from './overlay-track'
import { prepareTurn } from './prepare-turn'
import { RoadNetwork } from './road-network'

function setup() {
  const net = new RoadNetwork()
  const dem = (x: number, z: number) => 100 + x * .02 + z * .07
  const load = () => net.ensureProfiles({
    dem: { tryDemAt: dem },
    graph: { ways: [
      { id: 1, k: 'primary', osm: [10, 11], x: [0, 400], z: [0, 0] },
      { id: 2, k: 'tertiary', osm: [11, 12], x: [400, 400], z: [0, 500] },
    ] },
    bounds: { minX: -50, minZ: -50, maxX: 1000, maxZ: 1000 },
  })
  const before = new OverlayTrack(net, resampleRoute([0, 900], [0, 0], [0, 900]), () => 100, dem)
  const turn = () => new OverlayTrack(net, resampleRoute([0, 400, 400], [0, 0, 500], [0, 400, 900]), () => 100, dem)
  const state = { s: 200, time: 0, cancelled: false }
  const opts = {
    behind: 40, ahead: 1800, minAhead: 10, riderS: () => state.s,
    cancelled: () => state.cancelled, version: () => net.version,
    now: () => (state.time += 5), pause: async () => {},
  }
  return { before, turn, opts, state, load }
}

describe('staged turns on the live road graph', () => {
  it('keeps the active bike on its old road and matches the same bend and trainer profile as a single pass', async () => {
    const { before, turn, opts, load } = setup()
    load()
    before.refresh(0, 900)
    const expected = turn()
    expected.inherit(before, expected.matcher.indexAt(400))
    expected.refresh(360, 900, true)
    const next = turn()
    const result = await prepareTurn(next, before, 400, { ...opts, pause: async () => {
      expect(before.track.z.at(-1)).toBe(0)
    } })
    expect(result!.slices).toBeGreaterThan(1)
    expect(next.matcher.wayId).toEqual(expected.matcher.wayId)
    expect(next.matcher.wayId.at(-1)).toBe(2)
    expect(next.track.y).toEqual(expected.track.y)
    expect(next.track.gradeY).toEqual(expected.track.gradeY)
    expect(next.crr).toEqual(expected.crr)
  })

  it('matches again when a cell arrives during preparation', async () => {
    const { before, turn, opts, load } = setup()
    const next = turn()
    await prepareTurn(next, before, 400, { ...opts, pause: async () => { load() } })
    expect(next.matcher.wayId[next.matcher.indexAt(460)]).toBe(2)
    expect(next.matcher.wayId.at(-1)).toBe(2)
  })

  it.each(['late', 'disposed'])('rejects a %s turn after yielding', async reason => {
    const { before, turn, opts, state } = setup()
    const result = await prepareTurn(turn(), before, 400, { ...opts, pause: async () => {
      if (reason === 'late') state.s = 395
      else state.cancelled = true
    } })
    expect(result).toBeNull()
  })
})

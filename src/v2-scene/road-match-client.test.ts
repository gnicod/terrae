import { afterEach, describe, expect, it, vi } from 'vitest'
import { resampleRoute, RouteMatcher } from '../v2/map-match'
import { RoadNetwork } from '../v2/road-network'
import { createRoadMatcher } from './road-match-client'
import type { MatchJob, MatchReply } from './road-match.worker'

function setup() {
  const net = new RoadNetwork()
  net.addWays([
    { id: 11, x: [-200, 0], z: [0, 0], osm: [1, 2], k: 'primary' },
    { id: 12, x: [0, 120], z: [0, 0], osm: [2, 3], k: 'secondary' },
    { id: 13, x: [120, 120], z: [0, 180], osm: [3, 4], k: 'tertiary' },
    { id: 14, x: [-200, 120], z: [2, 2], osm: [5, 6], k: 'path' },
    { id: 15, x: [-9000, -8500], z: [0, 0], osm: [7, 8], k: 'primary' },
  ])
  const samples = resampleRoute([-180, 120, 120], [1, 1, 160], [0, 300, 459])
  const active = new RouteMatcher(net, samples)
  active.match(0, 120)
  return { net, samples, active, client: createRoadMatcher(net) }
}

async function mailbox() {
  const jobs: MatchJob[] = []
  let receive!: (e: { data: MatchReply }) => void
  const scope = {
    onmessage: (e: { data: MatchJob }) => { void e },
    postMessage(data: MatchReply, transfer: Transferable[]) { receive({ data: structuredClone(data, { transfer }) }) },
  }
  vi.stubGlobal('self', scope)
  await import('./road-match.worker')
  vi.stubGlobal('Worker', class {
    set onmessage(cb: typeof receive) { receive = cb }
    postMessage(data: MatchJob, transfer: Transferable[]) { jobs.push(structuredClone(data, { transfer })) }
    terminate() {}
  })
  return { jobs, send: () => scope.onmessage({ data: jobs.shift()! }) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('road matching in the background', () => {
  it('sends only nearby roads and returns the exact same junctions, turns and travel directions', async () => {
    const { jobs, send } = await mailbox()
    const { net, samples, active, client } = setup()
    const expected = new RouteMatcher(net, samples)
    expected.match(0, 459)
    const result = client.match(active, 0, 459, false, () => true)
    expect(jobs[0].request.roads.ways.has(15)).toBe(false)
    expect(jobs[0].request.samples.n).toBeLessThan(samples.n)
    expect(active.wayId.at(-1)).toBe(0)
    send()
    expect(await result).toBe(true)
    for (const k of ['wayId', 't', 'd', 'dir', 'turn'] as const) expect(active[k]).toEqual(expected[k])
    expect(active.junctions(0, 459)).toEqual(expected.junctions(0, 459))
    expect(await client.match(active, 0, 459, false, () => true)).toBe(true)
    expect(jobs).toHaveLength(0)
    client.dispose()
  })

  it.each(['turn', 'road', 'dispose'])('discards an obsolete reply after %s', async reason => {
    const { send } = await mailbox()
    const { net, active, client } = setup()
    let current = true
    const result = client.match(active, 0, 459, true, () => current)
    if (reason === 'turn') current = false
    if (reason === 'road') net.addWays([{ id: 23, x: [0, 10], z: [0, 0], osm: [2, 9], k: 'primary' }])
    if (reason === 'dispose') client.dispose()
    send()
    expect(await result).toBe(false)
    expect(active.wayId.at(-1)).toBe(0)
    client.dispose()
  })

  it('keeps the synchronous matcher available when workers are disabled', async () => {
    vi.stubGlobal('Worker', undefined)
    const { active, client } = setup()
    expect(await client.match(active, 0, 459, false, () => true)).toBe(false)
    active.match(0, 459)
    expect(active.wayId.at(-1)).toBe(13)
  })
})

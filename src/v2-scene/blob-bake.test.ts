import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BAKE_MAX_POINTS, BAKE_POLL_MS, BakeTracker, bakeKeyOf, bakeTrackOf, resetBakeRequests, type BakeClient, type BakeTrack } from './blob-bake'

const line = (n: number, lng0 = 6.0, lat0 = 45.0) =>
  Array.from({ length: n }, (_, i) => ({ lng: lng0 + i * 0.0001, lat: lat0 + i * 0.00005, elevation: 100 + (i % 50), distance: i * 8 }))

describe('bakeTrackOf: exactly the track the world projects from', () => {
  it('keeps points[0] and the order, as [lng, lat, ele]', () => {
    const pts = line(300)
    const t = bakeTrackOf(pts) as BakeTrack
    expect(t).toHaveLength(300)
    expect(t[0]).toEqual([pts[0].lng, pts[0].lat, pts[0].elevation])
    t.forEach((p, i) => expect(p).toEqual([pts[i].lng, pts[i].lat, pts[i].elevation]))
  })

  it('thins a long route like the backend does: first and last kept, in order, within the cap', () => {
    const pts = line(5000)
    const t = bakeTrackOf(pts) as BakeTrack
    expect(t).toHaveLength(BAKE_MAX_POINTS)
    expect(t[0]).toEqual([pts[0].lng, pts[0].lat, pts[0].elevation])
    expect(t[t.length - 1]).toEqual([pts[4999].lng, pts[4999].lat, pts[4999].elevation])
    for (let i = 1; i < t.length; i++) expect(t[i][0]).toBeGreaterThan(t[i - 1][0])
  })

  it('refuses what the backend would refuse', () => {
    expect(bakeTrackOf(line(1))).toBeNull()
    expect(bakeTrackOf([{ lng: 0, lat: 89, elevation: 0 }, { lng: 0, lat: 88, elevation: 0 }])).toBeNull()
    // 300 km
    const far = [{ lng: 0, lat: 40, elevation: 0 }, { lng: 0, lat: 42.7, elevation: 0 }]
    expect(bakeTrackOf(far)).toBeNull()
  })

  it('a missing elevation is sent as 0 (the validator wants finite numbers)', () => {
    const pts = line(5)
    pts[2].elevation = NaN
    expect((bakeTrackOf(pts) as BakeTrack)[2][2]).toBe(0)
  })
})

describe('BakeTracker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetBakeRequests()
  })
  afterEach(() => vi.useRealTimers())

  const api = (states: Array<{ state: 'queued' | 'running' | 'done' | 'failed'; done: number; errors?: string[] }>) => {
    const sent: BakeTrack[] = []
    let polls = 0
    const a: BakeClient = {
      bakeWorld: async (track) => {
        sent.push(track)
        return { jobId: 'abc', cells: [{ z: 14, x: 1, y: 1, state: 'pending' }, { z: 14, x: 1, y: 2, state: 'pending' }] }
      },
      getWorldBake: async () => {
        const s = states[Math.min(polls++, states.length - 1)]
        return { jobId: 'abc', state: s.state, done: s.done, total: 2, msPerCell: null, errors: s.errors ?? [] }
      },
    }
    return { a, sent, polls: () => polls }
  }

  it('posts once per route, even from a second ride', async () => {
    const { a, sent } = api([{ state: 'done', done: 2 }])
    const t1 = new BakeTracker(a)
    t1.start(line(50))
    t1.start(line(50))
    const t2 = new BakeTracker(a)
    t2.start(line(50))
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(1)
    expect(t2.line()).toBe('asked')
    expect(bakeKeyOf(sent[0])).toBe(bakeKeyOf(bakeTrackOf(line(50)) as BakeTrack))
  })

  it('polls once per 10 s until done, then stops', async () => {
    const { a, polls } = api([{ state: 'running', done: 1 }, { state: 'done', done: 2 }])
    const t = new BakeTracker(a)
    t.start(line(50))
    await vi.advanceTimersByTimeAsync(0)
    expect(t.line()).toBe('queued 0/2')
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS - 1)
    expect(polls()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.line()).toBe('running 1/2')
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS)
    expect(t.line()).toBe('done 2/2')
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS * 5)
    expect(polls()).toBe(2)
  })

  it('stops polling when no worker takes the job', async () => {
    const { a, polls } = api([{ state: 'failed', done: 0, errors: ['no bake worker'] }])
    const t = new BakeTracker(a)
    t.start(line(50))
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS * 4)
    expect(t.line()).toBe('no-worker')
    expect(polls()).toBe(1)
  })

  it('a failed request is a quiet status line, never a throw or a retry', async () => {
    let calls = 0
    const a: BakeClient = {
      bakeWorld: async () => {
        calls++
        throw Object.assign(new Error('API Error: 401'), { status: 401 })
      },
      getWorldBake: async () => {
        throw new Error('unreachable')
      },
    }
    const t = new BakeTracker(a)
    t.start(line(50))
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS * 3)
    expect(t.line()).toBe('denied')
    expect(calls).toBe(1)
  })

  it('stop() ends the polling', async () => {
    const { a, polls } = api([{ state: 'running', done: 1 }])
    const t = new BakeTracker(a)
    t.start(line(50))
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS)
    expect(polls()).toBe(1)
    t.stop()
    await vi.advanceTimersByTimeAsync(BAKE_POLL_MS * 5)
    expect(polls()).toBe(1)
  })
})

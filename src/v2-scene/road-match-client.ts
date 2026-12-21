import type { RouteMatcher } from '../v2/map-match'
import { applyMatch, matchRequest, type MatchResult } from '../v2/match-roads'
import type { RoadNetwork } from '../v2/road-network'
import type { MatchJob, MatchReply } from './road-match.worker'

/** One on-demand mailbox for forward matching and turns. Long-running
 * terrain refinement cannot get in front of a junction. No polling, graph
 * replica or worker per cell. At most one look-ahead and one turn in flight. */
export function createRoadMatcher(net: RoadNetwork) {
  let worker: Worker | null = null
  let next = 0
  let stopped = false
  const stats = { jobs: 0, samples: 0, stale: 0, fallback: 0 }
  const jobs = new Map<number, (result: MatchResult | null) => void>()
  const dispose = () => {
    stopped = true
    worker?.terminate()
    worker = null
    for (const resolve of jobs.values()) resolve(null)
    jobs.clear()
  }
  function ensure() {
    if (worker || stopped) return worker
    try {
      worker = new Worker(new URL('./road-match.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<MatchReply>) => {
        const resolve = jobs.get(data.id)
        jobs.delete(data.id)
        resolve?.(data.result)
      }
      worker.onerror = worker.onmessageerror = dispose
    } catch {
      dispose()
    }
    return worker
  }
  const match = async (m: RouteMatcher, from: number, to: number, retry: boolean, current: () => boolean) => {
    const target = ensure()
    if (!target) {
      stats.fallback++
      return false
    }
    const version = net.geometryVersion
    const request = matchRequest(net, m, from, to, retry)
    if (!request) return true
    const id = ++next
    const result = await new Promise<MatchResult | null>(resolve => {
      jobs.set(id, resolve)
      const { samples: s, pending, previous } = request
      try {
        target.postMessage({ id, request } satisfies MatchJob,
          [s.x.buffer, s.z.buffer, s.s.buffer, s.heading.buffer, pending.buffer, previous.buffer])
      } catch {
        jobs.delete(id)
        resolve(null)
      }
    })
    if (!result) {
      stats.fallback++
      return false
    }
    if (stopped || !current() || version !== net.geometryVersion) {
      stats.stale++
      return false
    }
    applyMatch(m, result)
    stats.jobs++
    for (const flag of result.pending) stats.samples += flag
    return true
  }
  return { match, stats, dispose }
}

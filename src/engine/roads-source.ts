// The road tiles from our backend (GET <api>/world/roads, Overpass behind a 30-day cache), kept in memory for the visit: a
// second ride from the same start asks nothing again. In the world engine since E8d (the free ride's lib/free-ride/roads-source.ts
// re-exports it with the build's API base); the engine always passes its DataEndpoints.api.

/** One z13 road tile as the backend sends it (the free ride's road graph reads the same shape) */
export interface RoadsTile {
  z: number
  x: number
  y: number
  /** OSM node ids */
  ids: number[]
  /** Flat [lng, lat, ...] in micro-degrees */
  c: number[]
  ways: Array<{ id: number; n: number[]; k: string; name?: string; ref?: string; surface?: string; ow?: 1 | -1; rb?: 1; br?: 1; tu?: 1; layer?: number }>
}

/** A z13 road tile by x / y, null when it cannot be had */
export type RoadsFetcher = (x: number, y: number, signal?: AbortSignal) => Promise<RoadsTile | null>

/** A cold tile is one Overpass query (about 1 s, up to the backend's 55 s budget when busy) */
const TIMEOUT_MS = 60_000

// Two games may share the same fallback API but mount different local packs.
const bySource = new WeakMap<typeof fetch, Map<string, Promise<RoadsTile | null>>>()
const defaultFetch: typeof fetch = (input, init) => fetch(input, init)

/** Tries per tile (the first plus retries) and the wait before each retry, milliseconds */
export const ROADS_TRIES = 3
/** No new try starts after this long: the backend's own 502 comes after ~55 s, and a cell waits for its roads */
export const ROADS_RETRY_BUDGET_MS = 30_000
export const ROADS_BACKOFF_MS = [1500, 4000] as const
/** The longest Retry-After we sit through */
const RETRY_AFTER_MAX_MS = 20_000

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>

const sleepReal: Sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done)
  })

/** Seconds of a Retry-After header (the date form is not used by our backend), null when absent or unusable */
function retryAfterMs(res: Response): number | null {
  const v = res.headers?.get?.('Retry-After')
  if (!v) return null
  const sec = Number(v)
  return Number.isFinite(sec) && sec >= 0 ? Math.min(RETRY_AFTER_MAX_MS, sec * 1000) : null
}

/**
 * One tile, with retries: a 5xx or a network error is tried again after a backoff (1.5 s, 4 s); a 429 only when it
 * says when (Retry-After), as retrying a busy server blind makes it busier; anything else (a 404 before the backend
 * ships) is final. null after the last try.
 */
export async function fetchTile(api: string, x: number, y: number, signal?: AbortSignal, fetchImpl: typeof fetch = (...a) => fetch(...a), sleep: Sleep = sleepReal): Promise<RoadsTile | null> {
  const t0 = performance.now()
  for (let attempt = 0; attempt < ROADS_TRIES; attempt++) {
    if (signal?.aborted) return null
    if (attempt > 0 && performance.now() - t0 > ROADS_RETRY_BUDGET_MS) return null
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    const onAbort = () => ctrl.abort()
    signal?.addEventListener('abort', onAbort)
    let wait: number | null = ROADS_BACKOFF_MS[Math.min(attempt, ROADS_BACKOFF_MS.length - 1)]
    try {
      const res = await fetchImpl(`${api}/world/roads?z=13&x=${x}&y=${y}`, { signal: ctrl.signal })
      if (res.status === 429) wait = retryAfterMs(res)
      else if (!res.ok && res.status < 500) return null
      if (res.status === 429 || res.status >= 500) {
        if (wait === null) return null
      } else {
        const body = (await res.json()) as { graph?: RoadsTile }
        return body.graph && Array.isArray(body.graph.ways) ? body.graph : null
      }
    } catch {
      if (signal?.aborted) return null
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    if (attempt + 1 < ROADS_TRIES) await sleep(wait ?? 0, signal)
  }
  return null
}

/**
 * The fetcher the cells (and the free ride) walk with, at the API base `api`; failures are not remembered (the next ride asks
 * again). The memory is keyed by the base too: a game on other endpoints never reads the ride's tiles
 */
export function roadsFetcher(api: string, fetchImpl: typeof fetch = defaultFetch): RoadsFetcher {
  const memory = bySource.get(fetchImpl) ?? new Map<string, Promise<RoadsTile | null>>()
  bySource.set(fetchImpl, memory)
  return (x, y, signal) => {
    const key = `${api}|${x}/${y}`
    const known = memory.get(key)
    if (known) return known
    const p = fetchTile(api, x, y, signal, fetchImpl, undefined).then((t) => {
      if (!t) memory.delete(key)
      return t
    })
    memory.set(key, p)
    return p
  }
}

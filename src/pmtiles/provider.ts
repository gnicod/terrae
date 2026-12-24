import { covers, parseCatalog, type Region } from './regions.js'
import { rangeSource, regionalReader, requestedTile, type DownloadedRegion, type RequestTile } from './reader.js'

/** One provider per catalog. Hosts own durable storage and URL configuration. */
export interface RegionalPackOptions {
  /** Absolute catalog URL. Omit for local archives only. */
  manifest?: string | URL
  /** Return stable records while a download is installed, replacing them on update. */
  installed?: () => Promise<readonly DownloadedRegion[]>
  /** Transport for the catalog, range reads and explicit downloads. */
  fetchImpl?: typeof fetch
  /** Existing world API, used on misses and for non-tile requests. */
  fallback?: typeof fetch
}

const network: typeof fetch = (input, init) => fetch(input, init)

export function createRegionalPacks(options: RegionalPackOptions) {
  const request = options.fetchImpl ?? network
  const fallback = options.fallback ?? request
  const manifest = options.manifest && new URL(options.manifest)
  const readers = new WeakMap<Region, ReturnType<typeof regionalReader>>()
  const cooldown = new WeakMap<Region, number>()
  let catalog: Promise<Region[]> | undefined
  let refresh = 0

  function archiveUrl(region: Region) {
    if (!manifest) throw new Error('Regional catalog URL required')
    return new URL(region.file, manifest).href
  }

  function listRegions(): Promise<Region[]> {
    if (!manifest) return Promise.resolve([])
    if (!catalog || Date.now() >= refresh) {
      refresh = Date.now() + 15 * 60_000
      catalog = request(manifest.href, { credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(3000) })
        .then(async res => {
          if (!res.ok) throw new Error('Catalog unavailable')
          return parseCatalog(await res.json())
        })
        .catch(() => {
          refresh = Date.now() + 30_000
          return []
        })
    }
    return catalog
  }

  async function fromPacks(tile: RequestTile, regions: readonly (Region & { blob?: Blob })[], signal: AbortSignal) {
    for (const region of regions) {
      signal.throwIfAborted()
      if (!covers(region, tile.z, tile.x, tile.y) || (cooldown.get(region) ?? 0) > Date.now()) continue
      try {
        let reader = readers.get(region)
        if (!reader) {
          reader = regionalReader(rangeSource(region, region.blob ? undefined : archiveUrl(region), request))
          readers.set(region, reader)
        }
        const result = await reader(tile)
        if (result) return Response.json({ v: 1, ...result }, {
          headers: { 'X-OSM-Source': region.blob ? 'download' : 'pmtiles' },
        })
      } catch {
        readers.delete(region)
        cooldown.set(region, Date.now() + 30_000)
      }
    }
  }

  async function lookup(tile: RequestTile, signal: AbortSignal) {
    if (options.installed) {
      let local: readonly DownloadedRegion[] = []
      try { local = await options.installed() } catch { /* Storage may be disabled. */ }
      const hit = await fromPacks(tile, local, signal)
      if (hit) return hit
    }
    signal.throwIfAborted()
    return fromPacks(tile, await listRegions(), signal)
  }

  // Race the caller's wait, never abort an archive read shared with another
  // layer. Stop looking for further regions when this caller has left.
  const worldFetch: typeof fetch = async (input, init) => {
    const req = typeof input === 'string' || input instanceof URL ? undefined : input
    const method = init?.method ?? req?.method ?? 'GET'
    const tile = method === 'GET' && requestedTile(req?.url ?? String(input))
    if (tile) {
      const caller = init?.signal ?? req?.signal
      caller?.throwIfAborted()
      const timeout = AbortSignal.timeout(6500)
      const signal = caller ? AbortSignal.any([caller, timeout]) : timeout
      let wake: () => void
      const deadline = new Promise<undefined>(resolve => { wake = () => resolve(undefined) })
      signal.addEventListener('abort', wake!, { once: true })
      try {
        const response = await Promise.race([lookup(tile, signal).catch(() => undefined), deadline])
        caller?.throwIfAborted()
        if (response) return response
      } finally {
        signal.removeEventListener('abort', wake!)
      }
    }
    return fallback(input, init)
  }

  /** Only this explicit action transfers an entire archive. Verify before the host stores it. */
  async function download(region: Region, signal: AbortSignal, progress?: (fraction: number) => void): Promise<DownloadedRegion> {
    const res = await request(archiveUrl(region), { signal, credentials: 'omit' })
    if (!res.ok || !res.body) throw new Error('Pack unavailable')
    const reader = res.body.getReader()
    const pieces: BlobPart[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > region.bytes) {
        await reader.cancel()
        throw new Error('Pack larger than expected')
      }
      pieces.push(value)
      progress?.(size / region.bytes)
    }
    if (size !== region.bytes) throw new Error('Incomplete pack')
    const blob = new Blob(pieces)
    pieces.length = 0
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))
    if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== region.sha256) throw new Error('Corrupt pack')
    signal.throwIfAborted()
    return { ...region, blob }
  }

  return { worldFetch, listRegions, download }
}

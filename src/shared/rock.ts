// The bedrock under a point, for rock colour and form (the realism roadmap's Y5): the dominant
// lithology of each 0.5° cell from GLiM, the Global Lithological Map (Hartmann & Moosdorf 2012,
// PANGAEA, CC BY 3.0), built by scripts/build-rock-grid.mjs into public/world3d/rock-v1.bin
// (26 KB, fetched with the climate data when the 3D view opens). Coarse (about 50 km): it names
// the regional rock (Provence limestone, Alpine metamorphics, Canary basalt), not each outcrop.

export type RockClass =
  | 'unconsolidated' | 'basic-volcanic' | 'siliciclastic' | 'basic-plutonic' | 'mixed-sedimentary' | 'carbonate'
  | 'acid-volcanic' | 'metamorphic' | 'acid-plutonic' | 'intermediate-volcanic' | 'water' | 'pyroclastic'
  | 'intermediate-plutonic' | 'evaporite' | 'ice'

/** GLiM classes by value (1..16): su vb ss pb sm sc va mt pa vi wb py pi ev nd ig */
const BY_VALUE: Array<RockClass | null> = [
  null, 'unconsolidated', 'basic-volcanic', 'siliciclastic', 'basic-plutonic', 'mixed-sedimentary', 'carbonate',
  'acid-volcanic', 'metamorphic', 'acid-plutonic', 'intermediate-volcanic', 'water', 'pyroclastic',
  'intermediate-plutonic', 'evaporite', null, 'ice',
]

/** The rock grid's path under the host's static base (DataEndpoints.staticBase + ROCK_PATH = the URL) */
export const ROCK_PATH = '/world3d/rock-v1.bin'
export const ROCK_CREDIT = 'GLiM: Hartmann & Moosdorf 2012 (PANGAEA, CC BY 3.0)'

export interface RockGrid {
  w: number
  h: number
  cells: Uint8Array
}

/** Decodes the gunzipped grid file */
export function decodeRock(b: Uint8Array): RockGrid {
  if (b[0] !== 0x52 || b[1] !== 0x4b || b[2] !== 0x31) throw new Error('not a rock grid')
  const w = b[4] | (b[5] << 8)
  const h = b[6] | (b[7] << 8)
  const cells = new Uint8Array(w * h)
  let i = 0
  let p = 8
  while (i < cells.length && p < b.length) {
    const v = b[p++]
    let len = 0
    let shift = 0
    for (;;) {
      const c = b[p++]
      len |= (c & 127) << shift
      if (c < 128) break
      shift += 7
    }
    cells.fill(v, i, Math.min(cells.length, i + len))
    i += len
  }
  return { w, h, cells }
}

/** The rock class at a point; at sea or without data, the nearest land cell's within one cell */
export function rockFrom(g: RockGrid, lng: number, lat: number): RockClass | null {
  const x = Math.min(g.w - 1, Math.max(0, Math.floor(((lng + 180) / 360) * g.w)))
  const y = Math.min(g.h - 1, Math.max(0, Math.floor(((90 - lat) / 180) * g.h)))
  const at = (xx: number, yy: number) => {
    if (yy < 0 || yy >= g.h) return null
    const c = BY_VALUE[g.cells[yy * g.w + ((xx + g.w) % g.w)]] ?? null
    return c === 'water' ? null : c
  }
  const own = at(x, y)
  if (own) return own
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    const c = at(x + dx, y + dy)
    if (c) return c
  }
  return BY_VALUE[g.cells[y * g.w + x]] ?? null
}

let grid: RockGrid | null = null
let version = 0
let loading: Promise<boolean> | null = null

/** Installs a decoded grid (null uninstalls); biome caches notice through rockVersion() */
export function installRock(g: RockGrid | null): void {
  grid = g
  version++
}

export function rockVersion(): number {
  return version
}

/** The rock class at a point from the installed grid; null before it loads */
export function rockAt(lng: number, lat: number): RockClass | null {
  return grid ? rockFrom(grid, lng, lat) : null
}

/** Fetches and installs the grid once (false when it cannot) */
export function loadRock(url: string): Promise<boolean> {
  if (grid) return Promise.resolve(true)
  if (loading) return loading
  loading = (async () => {
    try {
      if (typeof DecompressionStream === 'undefined') return false
      const res = await fetch(url)
      if (!res.ok || !res.body || (res.headers.get('content-type') ?? '').includes('text/html')) return false
      const raw = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      installRock(decodeRock(new Uint8Array(raw)))
      return true
    } catch {
      return false
    } finally {
      if (!grid) loading = null
    }
  })()
  return loading
}

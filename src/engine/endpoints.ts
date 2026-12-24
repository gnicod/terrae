// The world engine's data endpoints (E8a): every address the world reads its data from, in one object the host hands in.
// The engine never reads the build env, a hard-coded host or the page's location to find its data: the ride app builds a
// DataEndpoints from its build env (src/config/world-endpoints.ts), a game or a tool builds its own (a dev proxy, prod, an
// offline cache served next to the game). Each source takes only the field it needs, so a source stays testable with a
// fake base and a fake fetch.
//
//   api          our backend with its version, no trailing slash: baked cells and far blobs, near roads, extras, ground
//                grids (landcover, crops, forest type, tint, built-up), hires terrain z15, crossings, weather
//   terrarium    the Terrarium PNG template ({z}/{x}/{y}) behind the base terrain, the far rings and the horizon
//   vectorTiles  the TileJSON of the planet vector tiles (V2 also accepts an XYZ template) (OpenMapTiles schema: buildings, landuse, water, R1 roads)
//   staticBase   where the static world files live (climate grids, rock grid): '' = this page's site root, or an origin
//                such as 'https://example.org'; no trailing slash (the files' paths start with one: CLIMATE_PATH,
//                ROCK_PATH)

import type { TileFetcher, TileKey, TilePixels } from './dem'

export interface DataEndpoints {
  /** Optional host adapters for live World v2 tiles. Baked cells and other API calls keep their own transport. */
  worldFetch?: typeof fetch
  dem?: TileFetcher
  hires?: (key: TileKey, signal: AbortSignal) => Promise<{ pixels: TilePixels; bytes: number } | null>
  api: string
  terrarium: string
  vectorTiles: string
  staticBase: string
}

/** OpenFreeMap's TileJSON for the planet vector tiles (anonymous, CORS open; the provider the planner's map style uses) */
export const OPENFREEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet'

/** The backend's hires terrain template (z15 PNGs, Terrarium encoded) */
export function hiresTemplate(api: string): string {
  return `${api}/terrain/{z}/{x}/{y}.png`
}

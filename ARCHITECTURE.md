# Building with Terrae

## A trail elevation inspector

A route tool can use the engine without mounting a renderer. The following example samples a synthetic trail halfway along its length.

```ts
import { buildTrack, gradeAt, localProjection, trackAt } from '@terrae/engine/routes'

const points = [
  { lng: 0, lat: 0, distance: 0, elevation: 400 },
  { lng: 0, lat: .001, distance: 111, elevation: 406 },
  { lng: 0, lat: .002, distance: 221, elevation: 414 },
]
const projection = localProjection(points[0].lng, points[0].lat)
const track = buildTrack(points, projection, { profiled: true })
if (track) {
  const d = track.total / 2
  const p = trackAt(track, d)
  const [lng, lat] = projection.toLngLat(p.x, p.z)
  console.log({ lng, lat, metres: track.baseAlt + p.y, percent: gradeAt(track, d) * 100 })
}
```

Keep the projection fixed while moving the cursor. Local X runs east, Z south and Y up. Track heights are relative to the starting elevation. World elevation samples can be absolute, so check the height reference before placing content. The [showcase landscape](showcase/landscape.ts) shows how to share a road alignment with the profile.

## Stream a real landscape

The [public entry](index.ts) prepares model buffers, creates a World V2 renderer and wraps disposal. A route host supplies a `RoutePlugin`. A custom application supplies a `ControllerFactory` in the options. For example, a survey viewer can move a camera over a selected area without a vehicle simulation.

```ts
import { createEngine, type CustomConfig } from '@terrae/engine'

export async function mountSurvey(stage: HTMLElement, config: CustomConfig) {
  const world = await createEngine(stage, config)
  return () => world.handle.dispose()
}
```

Supply seed points and [world options](renderer.ts). Implement [SceneController](src/v2-scene/controller.ts) to place the camera, step motion, update the near cells and far terrain around the current pose, and release input handlers. Read stream state from the first frame onward. Handle missing height samples while tiles load. Dispose the world when replacing the scene or leaving the page.

| Endpoint | Expected input |
| --- | --- |
| `api` | Versioned API base for baked cells, local roads, ground cover and detail layers |
| `terrarium` | Terrarium PNG elevation URL with `{z}`, `{x}` and `{y}` |
| `vectorTiles` | TileJSON for OpenMapTiles-compatible vector data |
| `staticBase` | Origin for climate and rock grids, or an empty string for same-origin assets |

Check CORS, tile coverage, rate limits and attribution before enabling a provider. None of these services are required for the synthetic showcase. The host owns authentication, persistence, browser preferences, regional content and activity-specific physics.

## Assets and workers

The default model library reads generated JSON. The optional `terraeModels()` plugin from `@terrae/engine/vite` emits binary model data. Use `createEngine` for automatic loading and cleanup. Low-level consumers call `prepareModels()` from `@terrae/engine/content` and retain the returned release function until their last scene is disposed.

Module workers perform terrain and road processing. Keep worker imports visible to the bundler. Serve emitted workers and packs alongside the application and test the built output. Use named package exports for application code. The `tooling/*` paths support offline analysis and may change between releases.

## Regional PMTiles

Use `@terrae/engine/pmtiles` to read compatible World v2 regional archives on the web or in Node. Supply a catalog URL, a function returning saved archives, or both. The host chooses how to store verified downloads.

```ts
import { createRegionalPacks, type DownloadedRegion } from '@terrae/engine/pmtiles'
import { roadsFetcher, type DataEndpoints } from '@terrae/engine/core'

const saved = new Map<string, DownloadedRegion>()
const packs = createRegionalPacks({
  manifest: new URL('/world-packs/manifest.json', document.baseURI),
  installed: async () => [...saved.values()],
})

function usePacks(base: DataEndpoints): DataEndpoints {
  return { ...base, worldFetch: packs.worldFetch }
}

// Call on an explicit download action. A failed transfer leaves the prior file intact.
async function saveRegion(id: string, signal: AbortSignal) {
  const region = (await packs.listRegions()).find(r => r.id === id)
  if (region) saved.set(id, await packs.download(region, signal))
}

// Share the provider with a free-roam road graph.
const roadTile = roadsFetcher('/api/v1', packs.worldFetch)
```

Pass `usePacks(base)` as the scene's `options.endpoints`. A saved Blob takes priority over an HTTP byte range. Missing tiles, unsupported queries and unavailable archives fall through to the supplied `fallback` or the normal API transport. Empty tiles are valid. Baked cells keep their existing priority. A saved pack supplies road and detail tiles only. Terrain, buildings, weather and routing have their own data requirements.

The version 1 catalog contains a `regions` array with `id`, `name`, `bounds` (west, south, east, north), `bytes`, `sha256` and `file` for each entry. Files use `<id>-<first 16 SHA-256 digits>.pmtiles` alongside the catalog. Serve them with HTTP 206 and byte ranges. The [pack writer and format](https://github.com/gnicod/rideplanner-app/tree/bd4e79f87d2bb6b5d29f085b38b2e41bd6febaf5/rideplanner/tools/world-packs) use `ride-world-v1` binary payloads at zoom 13 for roads, features and crossings and JSON at zoom 10 for marks. A general vector basemap uses a different payload.

## World v2 terrain and walls

`terrain512(template, demFallback, hiresFallback)` from `@terrae/engine/dem` returns the `dem` and `hires` fields of `DataEndpoints` for lossless 512-pixel Terrarium sources such as Mapterhorn. The four child tiles share one fetch. Keep your regular terrain URL and fallbacks configured.

Painted relief uses the existing land cover, slope and regional geology data. The nearest walls use four-metre masonry panels with a continuous mesh beyond them. Supply `options.wallModel` to customize the two panel geometries, or `false` for continuous walls only. Each factory call returns an owned, vertex-coloured geometry in metres, centred across Z with X from −2 to 2 and its crest at Y = 1.

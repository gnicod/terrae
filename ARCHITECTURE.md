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

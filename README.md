# Terrae

Build a 3D landscape in the browser with TypeScript and Three.js. Terrae projects geographic routes into metres, samples terrain, streams roads and scenery, and exposes the camera and motion controls to your application.

![The Terrae showcase looking along a mountain road above a lake](docs/lake.jpg)

## Try the lake road

Use Node 24, npm 11 and a WebGL 2 browser. From the repository root run

    npm ci
    npm run showcase

Open [Lac d’Ambre](http://localhost:5188/). Press **Play**, drag the elevation profile or use its arrow keys. Switch **Overlook** and **Sunset** independently. The [example](showcase/main.ts) uses Terrae’s route sampling and generated conifers in a small Three.js scene. Its terrain and route are synthetic. It needs no account, map keys or API.

![Overlook camera at sunset with the road following the shoreline](docs/overlook.jpg)

Use `npm run build:showcase` to generate `showcase/dist/`. Serve that directory over HTTP. The example is separate from the engine package.

## Use Terrae in another project

Download the package archive from [releases](https://github.com/gnicod/terrae/releases) or build one with `npm pack` after installing dependencies. For v0.4.0, run this in the consuming project with the release archive in its root.

    npm install ./terrae-engine-0.4.0.tgz three@^0.186.1
    npm install -D @types/three@^0.186.0

Use a bundler with TypeScript, JSON and module worker support. Keep a single copy of Three.js. In Vite, add `'@terrae/engine'` to `optimizeDeps.exclude` so workers pass through Vite's normal transform.

| Goal | Start here |
| --- | --- |
| Sample a path or build an elevation profile | [Routes](routes.ts) |
| Use generated trees and procedural colours | [Scene kit](scene-kit.ts) |
| Build a streamed world with your own controller | [Engine](index.ts) and [controller contract](src/v2-scene/controller.ts) |
| Connect maps and elevation | [Sources](sources.ts) and [data endpoints](src/engine/endpoints.ts) |
| Stream regional roads or use saved PMTiles | [Regional packs](ARCHITECTURE.md#regional-pmtiles) and [PMTiles API](pmtiles.ts) |
| Package model geometry | [Content](content.ts) and [Vite plugin](vite.ts) |

[Architecture and examples](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE) · [Attribution](NOTICE.md)

Original code and project-generated geometry are AGPL-3.0-only. Applications supply their own licensed geographic data. [RidePlanner](https://github.com/gnicod/rideplanner-app) is one consumer and owns its cycling systems and fictional worlds.

### Optional Epic vegetation and lighting

When creating a World v2 scene, pass `detail: { ...DETAIL_LEVELS.epic, enhancedVegetation: true }`.
This enables layered tree crowns, windblown roadside grass and softer daylight.
The switch defaults to off and applies at scene creation only. All other tiers
ignore it. The cutout atlas is generated in memory from procedural shapes.
No new assets or changes to world data are required.

# Terrae engine

Terrae is a standalone TypeScript engine. The v0.2.0 tag preserves the earlier engine used by Terrae Flight. The engine includes road and terrain streaming, a generic controller interface and shared generated meshes. Regional worlds, bike physics, rider kits, flight controls and application services stay outside this package.

Run `npm ci`, `npm run typecheck`, `npm run boundary` and `npm test -- --maxWorkers=1`. Consumers need a TypeScript-aware bundler supporting JSON imports and module workers. Keep one copy of Three.js. The optional Vite plugin `terraeModels()` from `@terrae/engine/vite` emits the common binary model pack.

Use `createEngine(stage, config)` from `@terrae/engine`. Provide local coordinate points, data endpoints, and either a route plugin or a custom controller. The controller supplies its own movement, streaming policy and camera. Poll `loading()` for progress, then call `handle.dispose()` at unmount.

The original source and project-generated geometry are licensed AGPL-3.0-only. See LICENSE. Supply your own licensed terrain, maps, climate and rock data. Display applicable credits from WORLD_DATA_SOURCES. No external tile archives, third-party imagery or ride traces are included. Tests that require these data files stay in RidePlanner.

## Private releases

Run `npm ci`, `npm run check` and `npm pack` from a clean checkout. Use a matching package version and Git tag. Attach the resulting archive to the private GitHub release. The archive includes the TypeScript entry points and compiled Vite plugin. Keep the package private on npm.

Consumers can install the archive with `npm install ./terrae-engine-0.3.0.tgz`. Use the named exports in package.json for application code. The `@terrae/engine/tooling/*` paths support offline probes and test scenes and may change between releases. Exclude `@terrae/engine` from Vite dependency optimization so Vite processes module workers.

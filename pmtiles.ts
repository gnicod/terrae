// The regional World v2 archive format, usable without a renderer or a DOM.
export { createRegionalPacks, type RegionalPackOptions } from './src/pmtiles/provider.js'
export { requestedTile, regionalReader, rangeSource, type DownloadedRegion, type RequestTile } from './src/pmtiles/reader.js'
export { parseCatalog, covers, tileBounds, exactTile, type Region } from './src/pmtiles/regions.js'
export { decodeTile, expandTile, type Detail, type PackedTile } from './src/pmtiles/codec.js'
export type { RoadsTile } from './src/engine/roads-source.js'

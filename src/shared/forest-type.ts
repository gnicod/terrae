// Forests by leaf type: the Copernicus LC100 2019 forest type (CC BY 4.0) under the route corridor,
// from our backend (GET /forest-type, the same class grid answer as /crops: crops.ts decodes it),
// turned into the leaf type the tree planter takes (trees.ts withLeafType): a spruce wood stays a
// spruce wood, a beech wood a beech wood, where the region's mix used to guess. Pure.

import type { LeafType } from './trees'

/** The backend's class names (backend forest-type/lc100-forest.ts FOREST_CLASSES) */
export type ForestClass = 'evergreen-needle' | 'evergreen-broad' | 'deciduous-needle' | 'deciduous-broad' | 'mixed'

/** The planter's leaf type for a forest class; undefined where the map says nothing (the region's mix decides) */
export function leafTypeOf(cls: string): LeafType | undefined {
  switch (cls) {
    case 'evergreen-needle':
    case 'deciduous-needle':
      return 'needleleaved'
    case 'evergreen-broad':
    case 'deciduous-broad':
      return 'broadleaved'
    case 'mixed':
      return 'mixed'
    default:
      return undefined
  }
}

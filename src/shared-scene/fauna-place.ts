// Where on Earth a point of the world is, for the fauna (biomeAt: the region and render biome),
// with the review stand-in ?w3dregion=southern-africa:savanna (any region and biome) so a herd
// set can be looked at on any cached route.

import { biomeAt, REGIONS, RENDER_BIOMES, type KoppenCode, type Region, type RenderBiome } from '../shared/biome'
import type { LocalProjection } from '../shared/projection'
import { engineDebug } from '../engine/debug'

export function reviewRegion(search: string): { region: Region; biome: RenderBiome } | null {
  const v = new URLSearchParams(search).get('w3dregion')
  if (!v) return null
  const [region, biome] = v.split(':')
  if (!(REGIONS as string[]).includes(region)) return null
  return { region: region as Region, biome: (RENDER_BIOMES as string[]).includes(biome) ? (biome as RenderBiome) : 'savanna' }
}

/** The region and biome at a local point (`y`: local height over the route's base altitude) */
export function chunkBiomeAt(proj: LocalProjection, baseAlt: number): (x: number, z: number, y: number) => { region: Region; biome: RenderBiome; koppen?: KoppenCode; dryness?: number } | null {
  const forced = engineDebug().place
  if (forced) return () => forced
  return (x, z, y) => {
    const [lng, lat] = proj.toLngLat(x, z)
    const b = biomeAt(lng, lat, baseAlt + y)
    return { region: b.region, biome: b.biome, koppen: b.koppen, dryness: b.dryness }
  }
}

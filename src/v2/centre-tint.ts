// The colour of the centre dash in a v2 ride (P8): yellow in the Americas (v1's road-markings table), white elsewhere.
// Pure, so it is testable without THREE; the edge line stays white everywhere

import { biomeAt } from '../shared/biome'
import type { Region } from '../shared/biome'
import { CENTRE_YELLOW, yellowCentreLine } from '../shared/road-markings'

export const CENTRE_WHITE = '#dbd9cc'

/** The review stand-in ?w3dregion=region[:biome] (same parameter as the fauna), the region only */
export function regionOverride(search: string, regions: readonly string[]): Region | null {
  const v = new URLSearchParams(search).get('w3dregion')?.split(':')[0]
  return v && regions.includes(v) ? (v as Region) : null
}

/** '#rrggbb' of the centre dash at a point (override region, else the biome's) */
export function centreTintAt(lng: number, lat: number, altitudeM: number, override: Region | null = null): string {
  const region = override ?? biomeAt(lng, lat, altitudeM).region
  return yellowCentreLine(region) ? CENTRE_YELLOW : CENTRE_WHITE
}

// Road paint by region (the real-world plan): the Americas paint the centre line yellow (US, Canada,
// Mexico, Central and South America); Europe, Africa, Asia and Oceania keep it white.
import type { Region } from './biome-regions'

const YELLOW_CENTRE: ReadonlySet<Region> = new Set<Region>([
  'na-north', 'na-east', 'na-plains', 'na-west', 'na-southwest', 'mexico-central-america',
  'andes', 'amazonia', 'brazil-east', 'pampas-patagonia',
])

/** Road-marking yellow, a touch muted so it never glares (the white dash is #f4f3ef) */
export const CENTRE_YELLOW = '#e2b23a'

/** True where the centre line is painted yellow */
export function yellowCentreLine(region: Region | null | undefined): boolean {
  return !!region && YELLOW_CENTRE.has(region)
}

import type { HouseZone } from '../shared/zones'

const habitats = new Set<HouseZone>(['franche-comte', 'alpine-chalet', 'alpine-valley', 'pyrenees',
  'basque', 'alsace-germany', 'normandy', 'lombardy', 'provence', 'spain-med', 'brittany'])

/** A small family replaces a grazing group on occasional grassy forest margins.
 * Never consume the placement generator, which also lays out other scenery. */
export function deerHabitat(zone: HouseZone, altitude: number, x: number, z: number,
  wooded: (x: number, z: number) => boolean) {
  if (!habitats.has(zone) || altitude > 1990 || altitude < 0) return false
  if (Math.cos(x * .019 + z * .041) < -.25) return false
  return wooded(x + 24, z) || wooded(x - 24, z) || wooded(x, z + 24) || wooded(x, z - 24)
}

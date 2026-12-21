// World v2 road surface (job FC): the surface id a way is drawn with, one rule for the cell road mesh, the route road and the rider-way audit.
import { SURFACE_ID, surfaceFromTag } from '../shared/surface'
import type { ProfileClass } from './road-profile'

/** Highway values of the through roads: an unpaved `surface=*` on one of these is a mapping slip, not a track (Annecy, D 909 Rue de la Tournette: `fine_gravel` on a secondary) */
const THROUGH = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'])

/**
 * The surface id (SURFACE_ID) a way is drawn with, the material of the road itself:
 * - a through road (primary, secondary, tertiary) is paved whatever an unpaved tag says;
 * - the tag otherwise (a lane `unclassified` + `surface=fine_gravel` is a lane of gravel, Montaigu Chemin de Mancy);
 * - no tag: gravel for a track, path or footway, asphalt for any road and for a cycleway (a way drawn for bikes is paved unless it says not).
 */
export function roadSurfaceId(tag: string | null | undefined, cls: ProfileClass, k = ''): number {
  const surf = surfaceFromTag(tag)
  if (surf) return THROUGH.has(k) && (surf === 'gravel' || surf === 'path') ? SURFACE_ID.asphalt : SURFACE_ID[surf]
  return cls === 'path' && k !== 'cycleway' ? SURFACE_ID.gravel : SURFACE_ID.asphalt
}

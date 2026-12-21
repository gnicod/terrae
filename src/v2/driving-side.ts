// The side traffic keeps to in a v2 ride (P1). The sign is module state in lib/world3d/ambient.ts shared with v1, so a
// v2 world sets it explicitly at every start (never inherits the last ride's) and re-checks it as the rider goes, like
// v1's checkSide(). Every lane in v2 is written "right of travel" and mirrored through laneSide() where it goes into
// the world (rider lane, traffic lanes, ghosts, racers, props, TT, TV motos, climb signs)

import { biomeAt } from '../shared/biome'
import { laneSide, setDrivingSide } from '../shared/ambient'

export type DrivingSide = 'left' | 'right'

/** ?w3dside=left|right (review override, same as v1); anything else is no override */
export function sideOverride(search: string): DrivingSide | null {
  const v = new URLSearchParams(search).get('w3dside')
  return v === 'left' || v === 'right' ? v : null
}

/** The side at a point: the override, else the country's (biomeAt's drivingSide) */
export function drivingSideAt(lng: number, lat: number, altitudeM: number, override: DrivingSide | null): DrivingSide {
  return override ?? biomeAt(lng, lat, altitudeM).drivingSide
}

/** Set the shared sign for this point; returns true when it changed */
export function applyDrivingSide(lng: number, lat: number, altitudeM: number, override: DrivingSide | null): boolean {
  const before = laneSide()
  setDrivingSide(drivingSideAt(lng, lat, altitudeM, override))
  return laneSide() !== before
}

import type { HouseZone } from '../shared/zones'

export const JURA_FIRS = ['#486241', '#325944', '#4b743d', '#527443']

// Max scale preserves the road and building clearance cylinder, including
// the widest branch after yaw. Use on mapped woodland and existing garden fir sites.
const fir = { shape: 'fir-far', scale: .58, ink: '#365c49' } as const
const larch = { shape: 'wind-larch-verge', scale: .42, ink: '#596c3e' } as const
const silver = JURA_FIRS.map(ink => ({ shape: 'silver-fir-verge', scale: .33, ink } as const))
const spruce = { shape: 'jura-spruce-far', scale: .54, ink: '#435f49' } as const
const arolla = { shape: 'arolla-far', scale: .53, ink: '#3e5b4b' } as const
const elm = { shape: 'orchard-elm-far', scale: .46, ink: '#687a43' } as const
const oak = { shape: 'oak-far', scale: .39, ink: '#627f41' } as const
const scrub = { shape: 'garrigue-far', scale: 1.1, ink: '#737c49' } as const

export function woodland(zone: HouseZone, altitude: number, key: number) {
  if (zone === 'franche-comte' && altitude >= 200 && altitude <= 1600) {
    return key < .17 ? spruce : key < .24 ? fir : silver[Math.floor((key - .24) * silver.length / .76) % silver.length]
  }
  if ((zone === 'alpine-chalet' || zone === 'alpine-valley') && altitude >= 450 && altitude <= 2050) {
    if (altitude >= 1320 && key > .68) return arolla
    return altitude >= 950 && key < .62 ? larch : fir
  }
  if (zone === 'pyrenees' && altitude >= 750 && altitude <= 1850) return fir
  if ((zone === 'british-isles' || zone === 'normandy' || zone === 'brittany') && altitude < 620) return key < .32 ? elm : oak
  if ((zone === 'provence' || zone === 'spain-med') && altitude < 760) return scrub
  return null
}

export type WoodlandShape = NonNullable<ReturnType<typeof woodland>>['shape']
export type GroveModel = 'silver-fir-grove' | 'wind-larch-grove'

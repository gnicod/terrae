// Distant landmarks on the skyline (realism roadmap L6): the summit structures and towers a rider
// recognises from tens of kilometres away (Ventoux's mast, the Pic du Midi's observatory, the Puy
// de Dôme's mast, the Eiffel Tower over Paris). Sites with dedicated models stay visible on approach. Other masts within
// ~6 km use OSM extras (extras-scene.ts). Generic silhouettes take over from 7 km out to 90 km, scaled up with
// distance so they still read as a silhouette a few pixels tall. The mountains themselves are the
// horizon ring's DEM. Pure data and maths.

export type SkylineKind = 'mast' | 'observatory' | 'spire' | 'ventoux' | 'collserola' | 'mole'

export interface SkylineLandmark {
  id: string
  model?: 'ventoux' | 'collserola' | 'pic-du-midi'
  name: string
  lat: number
  lng: number
  /** Ground altitude at its foot, m (the DEM wins when it has the spot) */
  altM: number
  kind: SkylineKind
  /** Real height, m */
  heightM: number
  /** Its colour as a silhouette: a mid grey a shade darker than the haze (white would vanish into it) */
  colour: string
}

export const SKYLINE: SkylineLandmark[] = [
  { id: 'ventoux', model: 'ventoux', name: 'Mont Ventoux', lat: 44.173769, lng: 5.278666, altM: 1909, kind: 'ventoux', heightM: 50, colour: '#8e939c' },
  // The above-ground section is shorter than the full foundation-to-tip
  // measurement. See torredecollserola.com/torre-collserola.
  { id: 'collserola', model: 'collserola', name: 'Torre de Collserola', lat: 41.41722, lng: 2.11417, altM: 445.5, kind: 'collserola', heightM: 266, colour: '#737e8b' },
  { id: 'mole', name: 'Mole Antonelliana', lat: 45.06898, lng: 7.69324, altM: 235, kind: 'mole', heightM: 167.5, colour: '#877e76' },
  { id: 'pic-du-midi', model: 'pic-du-midi', name: 'Pic du Midi de Bigorre', lat: 42.936397, lng: 0.142354, altM: 2877, kind: 'observatory', heightM: 100, colour: '#8e939c' },
  { id: 'aigoual', name: 'Mont Aigoual', lat: 44.1213, lng: 3.5815, altM: 1567, kind: 'observatory', heightM: 22, colour: '#8e939c' },
  { id: 'puy-de-dome', name: 'Puy de Dôme', lat: 45.7722, lng: 2.964, altM: 1465, kind: 'mast', heightM: 90, colour: '#8e939c' },
  { id: 'grand-ballon', name: 'Grand Ballon', lat: 47.901, lng: 7.0985, altM: 1424, kind: 'observatory', heightM: 18, colour: '#8e939c' },
  { id: 'santis', name: 'Säntis', lat: 47.2494, lng: 9.3434, altM: 2502, kind: 'mast', heightM: 120, colour: '#8e939c' },
  { id: 'monte-cimone', name: 'Monte Cimone', lat: 44.1932, lng: 10.7008, altM: 2165, kind: 'observatory', heightM: 25, colour: '#8e939c' },
  { id: 'izana', name: 'Izaña observatory (Teide)', lat: 28.3003, lng: -16.5095, altM: 2390, kind: 'observatory', heightM: 20, colour: '#8e939c' },
  { id: 'eiffel', name: 'Eiffel Tower', lat: 48.8584, lng: 2.2945, altM: 35, kind: 'spire', heightM: 330, colour: '#5e554c' },
]

const modelSites = SKYLINE.filter(l => l.model)

/** Suppress only the generic structure at a model's footprint, keeping nearby antennas. */
export function hasSummitModel(lng: number, lat: number): boolean {
  return modelSites.some(l => Math.abs(lat - l.lat) < .00011 &&
    Math.hypot((lng - l.lng) * Math.cos(l.lat * Math.PI / 180), lat - l.lat) * 111320 <= 11)
}

/** Seen from this far (m): nearer, Kenji's extras draw the real structure; further, the haze takes it */
export const SKYLINE_FROM_M = 7000
export const SKYLINE_TO_M = 90000

/**
 * How much bigger than life a landmark is drawn at a distance: life size up to 8 km, then ramping
 * to 3 times by 40 km. The eye resolves about 1 arcminute where a phone pixel at our field of view
 * spans about 3, so up to 3 times is what a rider would actually make out, not an exaggeration
 */
export function skylineScale(distM: number): number {
  return 1 + 2 * Math.max(0, Math.min(1, (distM - 8000) / 32000))
}

/** Whether a landmark is drawn at a distance */
export function skylineShown(distM: number, nearM = SKYLINE_FROM_M): boolean {
  return distM >= nearM && distM <= SKYLINE_TO_M
}

/** The landmarks within reach of a route (any of its points within 90 km), for one world */
export function skylineFor(points: ReadonlyArray<{ lng: number; lat: number }>): SkylineLandmark[] {
  const step = Math.max(1, Math.floor(points.length / 200))
  return SKYLINE.filter((l) => {
    const kx = 111320 * Math.cos((l.lat * Math.PI) / 180)
    for (let i = 0; i < points.length; i += step) {
      if (Math.hypot((points[i].lng - l.lng) * kx, (points[i].lat - l.lat) * 110574) <= SKYLINE_TO_M) return true
    }
    return false
  })
}

// The colours of the water classes (realism roadmap L4, from Yusuf's water-colour.ts): what a
// glacier river, a karst river, a peat lake or a muddy wadi looks like at midday, as shallow and
// deep tints and how far they pull the tuned water toward them. The sea, Annecy-like karst lakes
// and big deep lakes keep the founder's tuned turquoise and blue (amount 0). Pure data.

import type { WaterColour } from './water-colour'

/** The classes in shader order: index 0 is the tuned look (a mesh without the attribute reads 0) */
export const WATER_COLOUR_IDS: WaterColour[] = [
  'sea', 'karst-blue', 'deep-blue', 'glacial-milky', 'glacial-turquoise', 'alpine-clear',
  'karst-emerald', 'tannin-brown', 'turbid-brown', 'silty-green', 'pond-green', 'river-green', 'med-turquoise',
]

export interface WaterTint {
  shallow: string
  deep: string
  /** 0 = the tuned water as it is, 1 = this class's colours (scaled to the light's brightness) */
  amt: number
  /** How much of the sky the surface mirrors (1 = the tuned water); a saturated sea mirrors less */
  mirror?: number
}

export const WATER_TINTS: Record<WaterColour, WaterTint> = {
  sea: { shallow: '#36cdbf', deep: '#145c9e', amt: 0 },
  'karst-blue': { shallow: '#36cdbf', deep: '#145c9e', amt: 0 },
  'deep-blue': { shallow: '#36cdbf', deep: '#145c9e', amt: 0 },
  // Rock flour: milky pale jade right below the ice, then a vivid turquoise once it settles
  'glacial-milky': { shallow: '#a6cfc8', deep: '#79aeb0', amt: 0.85 },
  'glacial-turquoise': { shallow: '#71b9b1', deep: '#24788a', amt: 0.9 },
  // High tarns: clear over pale stone at the edge, dark blue-green in the middle
  'alpine-clear': { shallow: '#3bb8a6', deep: '#123f68', amt: 0.7 },
  // The Verdon's emerald
  'karst-emerald': { shallow: '#45d3a2', deep: '#12806d', amt: 0.8 },
  // Peat: tea brown, dark in the middle
  'tannin-brown': { shallow: '#9a8650', deep: '#3a3122', amt: 0.75 },
  // Silt: café-au-lait rivers and wadis
  'turbid-brown': { shallow: '#b09468', deep: '#7a6442', amt: 0.8 },
  'silty-green': { shallow: '#86ac8c', deep: '#456f61', amt: 0.6 },
  'pond-green': { shallow: '#62b088', deep: '#2b6a5a', amt: 0.6 },
  // Ordinary rivers: a little greener than a lake
  'river-green': { shallow: '#70a99a', deep: '#295963', amt: 0.84 },
  'med-turquoise': { shallow: '#0fc6c9', deep: '#0a46a8', amt: 1, mirror: 0.35 },
}

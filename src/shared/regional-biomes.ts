// Art direction for regional landscapes, in degrees and metres above sea level.
// Country clips each envelope to land. These are colour and planting hints,
// never a substitute for a mapped forest, vineyard, road or building.
const regions = {
  'jura-pastures': { countries: ['FR', 'CH'], west: 5.38, south: 46.14, east: 7.24, north: 47.49, low: 190, high: 1660 },
  'rioja-vines': { countries: ['ES'], west: -3.08, south: 41.98, east: -1.72, north: 42.72, low: 260, high: 910 },
  'apulian-olive': { countries: ['IT'], west: 15.82, south: 39.79, east: 18.59, north: 41.4, low: 0, high: 640 },
  'dinaric-karst': { countries: ['HR', 'BA', 'ME', 'SI'], west: 13.44, south: 41.76, east: 19.49, north: 45.92, low: 0, high: 1460 },
  'carpathian-forest': { countries: ['RO', 'SK', 'PL', 'UA', 'CZ'], west: 17.14, south: 44.92, east: 26.81, north: 49.94, low: 540, high: 1810 },
  'nordic-fjord': { countries: ['NO'], west: 4.4, south: 58, east: 22.8, north: 70.9, low: 0, high: 1200 },
  'red-centre': { countries: ['AU'], west: 129, south: -26.3, east: 137.5, north: -20.6, low: 150, high: 1480 },
  'cape-fynbos': { countries: ['ZA'], west: 17.8, south: -34.85, east: 21.3, north: -32.3, low: 0, high: 1500 },
  'andean-puna': { countries: ['PE', 'BO', 'CL', 'AR'], west: -77, south: -26, east: -65, north: -10, low: 3200, high: 4890 },
  'pacific-rainforest': { countries: ['US', 'CA'], west: -128, south: 42, east: -121.8, north: 54, low: 0, high: 1220 },
  'honshu-cedar': { countries: ['JP'], west: 134, south: 34.21, east: 141.8, north: 40.94, low: 200, high: 1710 },
  'sunda-terraces': { countries: ['ID'], west: 105.1, south: -9, east: 116, north: -5.7, low: 0, high: 1550 },
}

export type RegionalBiome = keyof typeof regions
export const REGIONAL_BIOMES = Object.keys(regions) as RegionalBiome[]
const byCountry = new Map<string, RegionalBiome[]>()
for (const id of REGIONAL_BIOMES) {
  for (const country of regions[id].countries) {
    const ids = byCountry.get(country) ?? []
    ids.push(id)
    byCountry.set(country, ids)
  }
}

export function regionalBiome(country: string | null, lng: number, lat: number, altM: number): RegionalBiome | null {
  const ids = country && byCountry.get(country)
  if (!ids) return null
  for (const id of ids) {
    const r = regions[id]
    if (lng >= r.west && lng <= r.east && lat >= r.south && lat <= r.north && altM >= r.low && altM <= r.high) return id
  }
  return null
}

export function isRegionalBiome(id: string): id is RegionalBiome {
  return Object.hasOwn(regions, id)
}

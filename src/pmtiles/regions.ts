export interface Region {
  id: string
  name: string
  bounds: [number, number, number, number]
  file: string
  sha256: string
  bytes: number
}

export function parseCatalog(value: { version?: number; regions?: Region[] }): Region[] {
  if (value.version !== 1 || !Array.isArray(value.regions)) throw new Error('Unsupported regional catalog')
  for (const r of value.regions) {
    if (
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(r.id) ||
      !/^[0-9a-f]{64}$/.test(r.sha256) ||
      r.file !== r.id + '-' + r.sha256.slice(0, 16) + '.pmtiles' ||
      !Number.isSafeInteger(r.bytes) ||
      r.bytes < 127 ||
      typeof r.name !== 'string' ||
      !Array.isArray(r.bounds) ||
      r.bounds.length !== 4 ||
      !r.bounds.every(Number.isFinite) ||
      r.bounds[0] >= r.bounds[2] ||
      r.bounds[1] >= r.bounds[3]
    )
      throw new Error('Invalid regional entry')
  }
  return value.regions
}

export function tileBounds(z: number, x: number, y: number) {
  const size = 2 ** z
  const lon = (i: number) => (i * 360) / size - 180
  const lat = (i: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * i) / size))) * 180) / Math.PI
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)]
}

// Terrae rounds the tile bounds to four decimal places when it builds a query.
export function exactTile(z: number, bbox: number[]) {
  const [west, south, east, north] = bbox
  const x = Math.floor((((west + east) / 2 + 180) * 2 ** z) / 360)
  const y = Math.floor((1 - Math.asinh(Math.tan(((south + north) * Math.PI) / 360)) / Math.PI) * 2 ** (z - 1))
  if (x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return
  if (tileBounds(z, x, y).every((v, i) => Math.abs(v - bbox[i]) <= 0.000051)) return { z, x, y }
}

export function covers(region: Region, z: number, x: number, y: number) {
  const [w, s, e, n] = tileBounds(z, x, y)
  const [west, south, east, north] = region.bounds
  return w >= west && s >= south && e <= east && n <= north
}

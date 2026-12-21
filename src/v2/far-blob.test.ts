import { describe, expect, it } from 'vitest'
import { FAR_BLOB_VERSION, FAR_DEM_N, FarBlobError, decodeFarBlob, demOfTerrarium, encodeFarBlob, terrariumOfDem, type FarBlob } from './far-blob'

const hills = (): Int16Array => {
  const d = new Int16Array(FAR_DEM_N * FAR_DEM_N)
  for (let j = 0; j < FAR_DEM_N; j++) for (let i = 0; i < FAR_DEM_N; i++) d[j * FAR_DEM_N + i] = Math.round(2 * (600 + 300 * Math.sin(i / 23) + 200 * Math.cos(j / 31)))
  return d
}

const sample = (): FarBlob => ({
  z: 10,
  x: 529,
  y: 363,
  dem: hills(),
  built: { west: 6.1, north: 46, dLng: 0.001, dLat: 0.001, w: 4, h: 3, res: 150, heightUnitM: 0.5, frac: new Uint8Array([40, 12]), hgt: new Uint8Array([16, 12]) },
  land: { west: 6.1, north: 46, dLng: 0.0005, dLat: 0.0004, w: 8, h: 6, res: 40, rle: new Uint8Array([10, 48]) },
})

describe('far blob format', () => {
  it('round-trips every section byte for byte', () => {
    const bytes = encodeFarBlob(sample())
    const b = decodeFarBlob(bytes)
    expect(b.z).toBe(10)
    expect([b.x, b.y]).toEqual([529, 363])
    expect(Array.from(b.dem!)).toEqual(Array.from(sample().dem!))
    expect(b.built).toEqual(sample().built)
    expect(b.land).toEqual(sample().land)
    expect(Array.from(encodeFarBlob(b))).toEqual(Array.from(bytes))
  })

  it('leaves out the sections a cell has none of', () => {
    const b = decodeFarBlob(encodeFarBlob({ ...sample(), built: null, land: null }))
    expect(b.dem).not.toBeNull()
    expect(b.built).toBeNull()
    expect(b.land).toBeNull()
  })

  it('keeps a smooth DEM small (under 1.6 bytes a pixel before gzip)', () => {
    expect(encodeFarBlob({ z: 10, x: 1, y: 2, dem: hills(), built: null, land: null }).length).toBeLessThan(FAR_DEM_N * FAR_DEM_N * 1.6)
  })

  it('rejects another version, a bad magic and a cut file', () => {
    const bytes = encodeFarBlob(sample())
    const other = bytes.slice()
    other[4] = FAR_BLOB_VERSION + 1
    expect(() => decodeFarBlob(other)).toThrow(/version/)
    const bad = bytes.slice()
    bad[0] = 0
    expect(() => decodeFarBlob(bad)).toThrow(FarBlobError)
    expect(() => decodeFarBlob(bytes.slice(0, 200))).toThrow(FarBlobError)
    expect(() => decodeFarBlob(new Uint8Array(3))).toThrow(FarBlobError)
  })
})

describe('Terrarium pixels', () => {
  it('half metres go to pixels and back unchanged, and the pixels read as the height within a quarter metre', () => {
    const dem = hills()
    const px = terrariumOfDem(dem)
    expect(px).toHaveLength(FAR_DEM_N * FAR_DEM_N * 4)
    const back = demOfTerrarium(px)
    expect(Array.from(back)).toEqual(Array.from(dem))
    for (const i of [0, 777, 40000, FAR_DEM_N * FAR_DEM_N - 1]) {
      const h = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768
      expect(Math.abs(h - dem[i] / 2)).toBeLessThan(0.25)
    }
  })

  it('reads below sea level', () => {
    const dem = new Int16Array(FAR_DEM_N * FAR_DEM_N).fill(-80)
    expect(demOfTerrarium(terrariumOfDem(dem))[5]).toBe(-80)
  })
})

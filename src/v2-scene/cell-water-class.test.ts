import { describe, expect, it, vi } from 'vitest'
import { localProjection } from '../shared/projection'
import { tileToLngLat } from '../shared/tiles'
import { GROUND_CODE } from '../shared/mvt-classes'
import { WATER_COLOUR_IDS } from '../shared/water-palette'
import { WaterRegistry } from '../v2/water-registry'
import { RASTER_PX } from '../shared-scene/mvt-decode'
import type { CellData } from './cell-data'
import { prepareWater, waterGeometry } from './cell-water'

// biomeAt is the climate/rock lookup (data files): the test sets what it answers per case, the class rules are v1's waterColour
let site: { biome: string; rockClass: string | null; dryness: number } = { biome: 'oceanic', rockClass: null, dryness: 0.1 }
vi.mock('../shared/biome', async (orig) => ({ ...(await orig<object>()), biomeAt: () => site }))

const cell = { z: 14 as const, x: 8470, y: 5835 }
const [lng0, lat0] = tileToLngLat(cell, 0.5, 0.5, 1)
const proj = localProjection(lng0, lat0)
const bounds = { minX: -1200, minZ: -1200, maxX: 1200, maxZ: 1200 }
const square = (cx: number, cz: number, r: number): Array<[number, number]> => [[cx - r, cz - r], [cx + r, cz - r], [cx + r, cz + r], [cx - r, cz + r], [cx - r, cz - r]]

function drive<T>(g: Generator<unknown, T>): T {
  for (;;) {
    const n = g.next()
    if (n.done) return n.value
  }
}

function data(opts: { alt: number; lakes?: Array<{ id: string; sea?: boolean; intermittent?: boolean; r: number; cx?: number }>; ww?: Array<{ points: Array<[number, number]>; width: number; intermittent?: boolean }>; ice?: boolean }): CellData {
  const raster = new Uint8Array(RASTER_PX * RASTER_PX)
  // A glacier block in the north-west quarter of the tile
  if (opts.ice) for (let y = 20; y < 60; y++) for (let x = 20; x < 60; x++) raster[y * RASTER_PX + x] = GROUND_CODE.ice
  return {
    cell,
    dem: { tryDemAt: () => opts.alt, groundAt: () => opts.alt },
    mvt: { lakes: (opts.lakes ?? []).map((l) => ({ id: l.id, rings: [square(l.cx ?? 0, 0, l.r)], cut: [[false, false, false, false, false]], sea: !!l.sea, ...(l.intermittent ? { intermittent: true } : {}) })), waterways: opts.ww ?? [], raster },
    mvtOk: true,
  } as unknown as CellData
}

const run = (d: CellData, registry = new WaterRegistry(), dryBedAt?: (x: number, z: number) => boolean) => drive(prepareWater(d, cell, bounds, { proj, registry, dryBedAt }))
const name = (c: number) => WATER_COLOUR_IDS[c]

describe('water colour classes per cell piece (P9)', () => {
  it('colours the sea, a lake under a glacier, a karst lake and a peat stream with v1 waterColour', () => {
    site = { biome: 'oceanic', rockClass: null, dryness: 0.1 }
    const sea = run(data({ alt: 0, lakes: [{ id: 's', sea: true, r: 400 }] }))!
    expect(name(sea.bodies[0].cls)).toBe('sea')

    const tarn = run(data({ alt: 2250, ice: true, lakes: [{ id: 'g', r: 300 }] }))!
    expect(name(tarn.bodies[0].cls)).toBe('glacial-turquoise')

    site = { biome: 'oceanic', rockClass: 'carbonate', dryness: 0.1 }
    const jura = run(data({ alt: 450, lakes: [{ id: 'j', r: 900 }] }))!
    expect(name(jura.bodies[0].cls)).toBe('karst-blue')

    site = { biome: 'boreal', rockClass: 'acid-plutonic', dryness: 0.1 }
    const peat = run(data({ alt: 120, ww: [{ points: Array.from({ length: 30 }, (_, i) => [i * 30 - 400, 0] as [number, number]), width: 4 }] }))!
    expect(peat.rivers.length).toBeGreaterThan(0)
    expect(name(peat.rivers[0].cls ?? -1)).toBe('tannin-brown')
    const g = drive(waterGeometry(peat, bounds, () => 100))!
    const cls = g.geometry.getAttribute('wClass')
    expect(name(cls.getX(0))).toBe('tannin-brown')
  })

  it('an intermittent river in a dry biome is a bed (no water), in a wet biome it is water', () => {
    const river = [{ points: Array.from({ length: 30 }, (_, i) => [i * 30 - 400, 0] as [number, number]), width: 4, intermittent: true }]
    site = { biome: 'hot-desert', rockClass: null, dryness: 0.95 }
    const dry = run(data({ alt: 300, ww: river }), new WaterRegistry(), () => true)
    expect(dry === null || dry.rivers.length === 0).toBe(true)
    expect(dry?.dryBeds ?? 1).toBe(1)
    site = { biome: 'oceanic', rockClass: null, dryness: 0.1 }
    const wetReg = new WaterRegistry()
    const wet = run(data({ alt: 300, ww: river }), wetReg, () => false)!
    expect(wet.rivers.length).toBeGreaterThan(0)
    // Drawn, but flagged so no road gets a bridge deck over a seasonal stream
    expect(wetReg.waterAt(0, 0)?.eph).toBe(true)
    expect(wet.dryBeds).toBe(0)
    // An intermittent pan polygon likewise
    const pan = run(data({ alt: 300, lakes: [{ id: 'p', r: 300, intermittent: true }] }), new WaterRegistry(), () => true)
    expect(pan === null || pan.bodies.length === 0).toBe(true)
  })

  it.each([38, 300, 900])('samples a shallow shelf on a flat lake of radius %i m', (r) => {
    const registry = new WaterRegistry()
    const lake = run(data({ alt: 230, lakes: [{ id: 'lake', r }] }), registry)!
    const mesh = drive(waterGeometry(lake, bounds, () => 230))!
    const shore = mesh.geometry.getAttribute('wShore')
    expect(Array.from(shore.array).some(d => d > 6 && d < 10)).toBe(true)
    expect(registry.nearLake(r + 12, 0)).toBe(true)
    expect(registry.nearLake(r + 150, 0)).toBe(false)
    mesh.geometry.dispose()
  })

  it('keeps the normal camera at sea', () => {
    const registry = new WaterRegistry()
    run(data({ alt: 0, lakes: [{ id: 'sea', sea: true, r: 300 }] }), registry)
    expect(registry.nearLake(310, 0)).toBe(false)
  })

  it('a lake split over two cells keeps the class its first cell gave it', () => {
    const registry = new WaterRegistry()
    site = { biome: 'oceanic', rockClass: 'carbonate', dryness: 0.1 }
    const a = run(data({ alt: 450, lakes: [{ id: 'split', r: 900 }] }), registry)!
    // The neighbour reads other rock at its end of the lake: it must not recolour the lake
    site = { biome: 'boreal', rockClass: 'acid-plutonic', dryness: 0.1 }
    const b = run(data({ alt: 450, lakes: [{ id: 'split', r: 900 }] }), registry)!
    expect(name(a.bodies[0].cls)).toBe('karst-blue')
    expect(b.bodies[0].cls).toBe(a.bodies[0].cls)
  })
})

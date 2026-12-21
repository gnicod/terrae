import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { BIOME_IDS, PALETTES, type BiomeId } from '../shared/biome-palette'
import { LIGHT_PRESETS, lightFor } from '../shared-scene/gouache'
import { airLight, airOf, createBiomeAir, hysteresis } from './biome-air'

const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
// sRGB luma of the hex as drawn (three's Color is linear)
const hexLuma = (h: string) => 0.2126 * parseInt(h.slice(1, 3), 16) / 255 + 0.7152 * parseInt(h.slice(3, 5), 16) / 255 + 0.0722 * parseInt(h.slice(5, 7), 16) / 255

describe('biome air', () => {
  it('temperate is today: the light comes back untouched', () => {
    const base = lightFor('golden')
    expect(airLight(base, airOf('temperate', 'summer'))).toBe(base)
  })

  it('light x biome table: 9 biomes x 5 parts stay inside a sane luma range', () => {
    for (const id of BIOME_IDS) {
      for (const part of LIGHT_PRESETS) {
        const base = lightFor(part)
        const l = airLight(base, airOf(id, 'summer'))
        // The biome is a modifier: sky stops and key keep their luma (within 3 %), haze/hemi/sun intensities move at most 25 %
        for (const k of ['top', 'mid', 'bot', 'fog', 'sun'] as const) {
          expect(luma(l[k]), `${id} ${part} ${k}`).toBeLessThanOrEqual(luma(base[k]) * 1.03 + 0.01)
          expect(luma(l[k]), `${id} ${part} ${k}`).toBeGreaterThanOrEqual(luma(base[k]) * 0.9 - 0.01)
        }
        expect(l.hemiI / base.hemiI).toBeGreaterThan(0.75)
        expect(l.hemiI / base.hemiI).toBeLessThan(1.25)
        expect(l.sunI / base.sunI).toBeGreaterThan(0.75)
        expect(l.sunI / base.sunI).toBeLessThan(1.25)
        // Lit ground: albedo x (sky + key at the part's elevation); no white clip at midday, no mud at dusk
        const irr = l.hemiI + l.sunI * Math.sin((l.el * Math.PI) / 180)
        const id2 = id as Exclude<BiomeId, 'temperate'>
        const tones = id === 'temperate' ? [] : [PALETTES[id2].meadow, PALETTES[id2].conifer, PALETTES[id2].rock, PALETTES[id2].scree]
        for (const t of tones) {
          const lit = hexLuma(t) * irr
          if (part === 'midday') expect(lit, `${id} midday ${t}`).toBeLessThanOrEqual(1.1)
          if (part === 'dusk') expect(lit, `${id} dusk ${t}`).toBeGreaterThanOrEqual(0.12)
        }
        // Snow above the line at midday: the pale top tone of alpine-high must not clip
        if (id === 'alpine-high' && part === 'midday') expect(hexLuma('#F4F2F4') * irr).toBeLessThanOrEqual(1.1)
      }
    }
  })

  it('Canary is harder and thinner, atlantic and northern are softer and thicker, at every hour', () => {
    for (const part of LIGHT_PRESETS) {
      const base = lightFor(part)
      const can = airLight(base, airOf('canary-volcanic', 'summer'))
      const atl = airLight(base, airOf('atlantic-green', 'summer'))
      const nor = airLight(base, airOf('northern-farm', 'summer'))
      expect(can.grade.contrast).toBeGreaterThan(base.grade.contrast)
      expect(can.haze).toBeLessThan(base.haze)
      for (const s of [atl, nor]) {
        expect(s.haze).toBeGreaterThan(base.haze)
        expect(s.sunI).toBeLessThanOrEqual(base.sunI)
        expect(s.hemiI).toBeGreaterThanOrEqual(base.hemiI)
      }
    }
  })

  it('hysteresis switches at 0.6 and gives back at 0.4', () => {
    expect(hysteresis('garrigue', { a: 'garrigue', b: 'alpine-valley', t: 0.55 })).toBe('garrigue')
    expect(hysteresis('garrigue', { a: 'garrigue', b: 'alpine-valley', t: 0.65 })).toBe('alpine-valley')
    expect(hysteresis('alpine-valley', { a: 'garrigue', b: 'alpine-valley', t: 0.5 })).toBe('alpine-valley')
    expect(hysteresis('alpine-valley', { a: 'garrigue', b: 'alpine-valley', t: 0.35 })).toBe('garrigue')
  })

  it('eases over about a minute and snaps on request', () => {
    const air = createBiomeAir('temperate', 'summer')
    expect(air.setMix({ a: 'canary-volcanic', b: null, t: 0 }, 'summer')).toBe(true)
    air.step(1)
    expect(air.state.amt).toBeGreaterThan(0)
    expect(air.state.amt).toBeLessThan(0.2)
    for (let i = 0; i < 120; i++) air.step(1)
    expect(air.state.amt).toBeGreaterThan(0.99)
    const snap = createBiomeAir('temperate', 'summer')
    snap.setMix({ a: 'garrigue', b: null, t: 0 }, 'summer')
    snap.snap()
    expect(snap.state.amt).toBe(1)
  })
})

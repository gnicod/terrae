import { describe, expect, it } from 'vitest'
import { sunLight, sunPosition, worldAzimuth } from './sun'

const PARIS = { lat: 48.8566, lng: 2.3522 }
const ALPE = { lat: 45.09, lng: 6.07 }

describe('the real sun over the route', () => {
  it('solar noon at midsummer in Paris: about 64.6° up, due south', () => {
    const s = sunPosition(new Date('2026-06-21T11:52:00Z'), PARIS.lat, PARIS.lng)
    expect(s.el).toBeGreaterThan(63.8)
    expect(s.el).toBeLessThan(65.4)
    expect(Math.abs(s.az - 180)).toBeLessThan(3)
  })

  it('midwinter noon in Paris: about 17.7° up', () => {
    const s = sunPosition(new Date('2026-12-21T11:58:00Z'), PARIS.lat, PARIS.lng)
    expect(s.el).toBeGreaterThan(16.9)
    expect(s.el).toBeLessThan(18.5)
  })

  it('equinox sunrise rises in the east, sunset sets in the west', () => {
    const rise = sunPosition(new Date('2026-03-20T05:45:00Z'), ALPE.lat, ALPE.lng)
    expect(Math.abs(rise.el)).toBeLessThan(2.5)
    expect(Math.abs(rise.az - 90)).toBeLessThan(5)
    const set = sunPosition(new Date('2026-03-20T17:45:00Z'), ALPE.lat, ALPE.lng)
    expect(Math.abs(set.el)).toBeLessThan(2.5)
    expect(Math.abs(set.az - 270)).toBeLessThan(5)
  })

  it('the southern hemisphere has its noon sun to the north', () => {
    const s = sunPosition(new Date('2026-06-21T12:00:00Z'), -33.9, 18.4)
    expect(s.az < 30 || s.az > 330).toBe(true)
  })
})

describe('Auto: the sun height to a painted light', () => {
  it('a summer midday in the Alps is Midday', () => {
    const l = sunLight(sunPosition(new Date('2026-07-10T11:30:00Z'), ALPE.lat, ALPE.lng))
    expect(l.nearest).toBe('midday')
    expect(l.from).toBe('midday')
  })

  it('a low morning sun is Dawn, an evening one Golden hour then Dusk', () => {
    expect(sunLight({ el: 2, az: 95 }).nearest).toBe('dawn')
    expect(sunLight({ el: 15, az: 120 })).toMatchObject({ from: 'dawn', to: 'morning' })
    expect(sunLight({ el: 28, az: 130 })).toMatchObject({ from: 'morning', to: 'midday' })
    expect(sunLight({ el: 18, az: 250 }).nearest).toBe('golden')
    expect(sunLight({ el: 6, az: 265 })).toMatchObject({ from: 'golden', to: 'dusk', nearest: 'dusk' })
    expect(sunLight({ el: 1, az: 290 }).nearest).toBe('dusk')
  })

  it('at night the nearer twilight shows, with the sun drawn just above the horizon', () => {
    const lateNight = sunLight(sunPosition(new Date('2026-12-21T04:00:00Z'), PARIS.lat, PARIS.lng))
    expect(lateNight.nearest).toBe('dawn')
    expect(lateNight.el).toBe(2)
    const evening = sunLight(sunPosition(new Date('2026-12-21T19:00:00Z'), PARIS.lat, PARIS.lng))
    expect(evening.nearest).toBe('dusk')
  })

  it('mixes smoothly: no jump across a band edge', () => {
    const weights = (l: ReturnType<typeof sunLight>) => {
      const w: Record<string, number> = { dawn: 0, morning: 0, midday: 0, golden: 0, dusk: 0 }
      w[l.from] += 1 - l.t
      w[l.to] += l.t
      return w
    }
    for (const az of [100, 260]) {
      let prev = weights(sunLight({ el: 0, az }))
      for (let e = 0.5; e <= 60; e += 0.5) {
        const w = weights(sunLight({ el: e, az }))
        for (const k of Object.keys(w)) expect(Math.abs(w[k] - prev[k])).toBeLessThan(0.06)
        prev = w
      }
    }
  })

  it('compass azimuth maps to the world frame (x east, z south)', () => {
    // South (180) points to +z, east (90) to +x
    const toVec = (compass: number) => { const a = (worldAzimuth(compass) * Math.PI) / 180; return [Math.sin(a), Math.cos(a)] }
    const [sx, sz] = toVec(180)
    expect(sx).toBeCloseTo(0)
    expect(sz).toBeCloseTo(1)
    const [ex, ez] = toVec(90)
    expect(ex).toBeCloseTo(1)
    expect(ez).toBeCloseTo(0)
  })
})

import { expect, it } from 'vitest'
import { RideResolution } from '../shared-scene/ride-resolution'
import { needsRidePacing, RidePacer } from './ride-pacer'

it('targets older integrated Intel GPUs', () => {
  expect(needsRidePacing('ANGLE (Intel, Mesa Intel(R) HD Graphics 620 (KBL GT2), OpenGL 4.6)')).toBe(true)
  expect(needsRidePacing('Intel(R) UHD Graphics 630')).toBe(true)
  for (const gpu of ['Intel Arc A750', 'Apple M1', 'AMD Radeon RX 6600', 'NVIDIA RTX 4080', '']) {
    expect(needsRidePacing(gpu)).toBe(false)
  }
})

it('paces from real timestamps and gives slow frames all available ticks', () => {
  for (const hz of [20, 30, 50, 59.94, 60, 90, 120, 144]) {
    const pacer = new RidePacer()
    let count = 0
    for (let i = 0; i < Math.round(10 * hz); i++) {
      if (pacer.take(i * 1000 / hz, true)) count++
    }
    expect(Math.abs(count - Math.min(30, hz) * 10)).toBeLessThanOrEqual(1)
  }
})

it('resumes immediately after an interruption without a catch-up burst', () => {
  const pacer = new RidePacer()
  expect(pacer.take(0, true)).toBe(true)
  expect(pacer.take(16, true)).toBe(false)
  expect(pacer.take(17, false)).toBe(true)
  expect(pacer.take(18, true)).toBe(true)
  expect(pacer.take(7000, true)).toBe(true)
  expect(pacer.take(7017, true)).toBe(false)
  expect(pacer.take(7033, true)).toBe(true)
})

it('recovers full resolution when spare callbacks return after sustained pressure', () => {
  const pacer = new RidePacer()
  const resolution = new RideResolution('Intel HD Graphics 620')
  const ratio = () => resolution.ratio(1280, 720, 1, true)
  let t = 0
  for (let i = 0; i < 80; i++) {
    t += 45
    expect(pacer.take(t, true)).toBe(true)
    resolution.step(pacer.resolutionMs(45))
  }
  expect(ratio()).toBeLessThan(1)
  let previous = t
  for (let i = 0; i < 1200; i++) {
    t += 1000 / 60
    if (!pacer.take(t, true)) continue
    resolution.step(pacer.resolutionMs(t - previous))
    previous = t
  }
  expect(ratio()).toBe(1)
  expect(pacer.resolutionMs(83)).toBe(83)
  pacer.take(t + 20, false)
  expect(pacer.resolutionMs(31)).toBe(31)
})

it('keeps new cells visible immediately during loading and bounds redundant previews', () => {
  const pacer = new RidePacer()
  expect(pacer.preview(0, false)).toBe(true)
  expect(pacer.preview(20, false)).toBe(false)
  expect(pacer.preview(25, true)).toBe(true)
  expect(pacer.preview(100, false)).toBe(false)
  expect(pacer.preview(125, false)).toBe(true)
})

it('only lends surplus work with time left on the real callback clock', () => {
  const pacer = new RidePacer()
  expect(pacer.take(100, true)).toBe(true)
  expect(pacer.take(116, true)).toBe(false)
  expect(pacer.spareBudget(117, 3)).toBe(3)
  expect(pacer.spareBudget(117, 6)).toBe(0)
  expect(pacer.spareBudget(125, 3)).toBe(0)
  expect(pacer.take(133, true)).toBe(true)
  expect(pacer.take(140, false)).toBe(true)
  expect(pacer.spareBudget(141, 3)).toBe(0)
})

it('requires sustained spare refreshes and returns to 30 Hz under streaming or frame pressure', () => {
  const pacer = new RidePacer()
  let now = 0
  const second = (spare: boolean) => {
    let count = 0
    for (let i = 0; i < 60; i++) {
      now += 1000 / 60
      if (pacer.take(now, true, spare)) count++
    }
    return count
  }
  expect(second(true)).toBe(30)
  expect(second(true)).toBe(30)
  second(true)
  expect(second(true)).toBe(39)
  now += 55
  expect(second(true)).toBe(30)
  second(true)
  second(true)
  expect(second(true)).toBe(39)
  second(false)
  expect(second(true)).toBe(30)
})

it('starts the quieter interval on readiness even after a slow download', () => {
  const pacer = new RidePacer()
  expect(pacer.settling(100, false)).toBe(true)
  expect(pacer.settling(40000, true)).toBe(true)
  expect(pacer.settling(64999, true)).toBe(true)
  expect(pacer.settling(65000, true)).toBe(false)
  expect(pacer.settling(81000, true)).toBe(false)
})

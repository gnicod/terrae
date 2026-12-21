import { describe, expect, it } from 'vitest'
import {
  GROUND_DETAIL, HUE_W, NOISE_SIZE, NOISE_STORE, ORIGIN_SNAP_M, PATCH_AMP, PATCH_W, SPECKLE_AMP, groundNoiseBytes, hueAt, patchAt, readNoise, setGroundDetail, speckleAt, valueFactor,
} from './ground-detail'

const bytes = groundNoiseBytes()

function stats(f: (x: number, z: number) => number, span = 640, step = 2): { mean: number; std: number; p: (q: number) => number } {
  const v: number[] = []
  for (let x = 0; x < span; x += step) for (let z = 0; z < span; z += step) v.push(f(x + 0.37, z + 0.11))
  const mean = v.reduce((a, b) => a + b, 0) / v.length
  const std = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length)
  const sorted = [...v].sort((a, b) => a - b)
  return { mean, std, p: (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] }
}

describe('ground detail noise (L1)', () => {
  it('every channel is centred with the stored spread', () => {
    for (let c = 0; c < 4; c++) {
      let s = 0
      let ss = 0
      const n = NOISE_SIZE * NOISE_SIZE
      for (let i = 0; i < n; i++) s += bytes[4 * i + c] / 255
      const mean = s / n
      for (let i = 0; i < n; i++) ss += (bytes[4 * i + c] / 255 - mean) ** 2
      expect(mean).toBeGreaterThan(0.49)
      expect(mean).toBeLessThan(0.51)
      expect(Math.sqrt(ss / n)).toBeGreaterThan(NOISE_STORE * 0.95)
      expect(Math.sqrt(ss / n)).toBeLessThan(NOISE_STORE * 1.05)
    }
  })

  it('tiles without a seam: the read is continuous across the texture edge and across a wrap', () => {
    for (const u of [0, 1, 7, -3]) {
      for (const v of [0.13, 0.5, 0.9]) {
        const a = readNoise(bytes, u - 1e-4, v)
        const b = readNoise(bytes, u + 1e-4, v)
        for (let c = 0; c < 4; c++) expect(Math.abs(a[c] - b[c])).toBeLessThan(0.05)
        const w = readNoise(bytes, u + 0.37 + 5, v)
        const w0 = readNoise(bytes, u + 0.37, v)
        for (let c = 0; c < 4; c++) expect(w[c]).toBeCloseTo(w0[c], 6)
      }
    }
  })

  it('patches and speckle have unit spread, so the amplitudes are the stated ones', () => {
    const p = stats((x, z) => patchAt(bytes, x, z))
    const s = stats((x, z) => speckleAt(bytes, x, z), 160, 0.5)
    expect(p.std).toBeGreaterThan(0.75)
    expect(p.std).toBeLessThan(1.25)
    expect(s.std).toBeGreaterThan(0.75)
    expect(s.std).toBeLessThan(1.25)
    expect(Math.abs(p.mean)).toBeLessThan(0.2)
    const h = stats((x, z) => hueAt(bytes, x, z))
    expect(h.std).toBeGreaterThan(0.75)
    expect(h.std).toBeLessThan(1.25)
    expect(PATCH_W.reduce((a, b) => a + b * b, 0)).toBeCloseTo(1, 6)
    expect(HUE_W.reduce((a, b) => a + b * b, 0)).toBeCloseTo(1, 6)
  })

  it('L1c: most of the patch energy is at 10 m and below, so a 5 m lawn shows it; the hue is slow and not the value', () => {
    // std of the patch value inside 5 m x 25 m windows (a lawn beside the road), averaged: L1b's weights gave about 0.55
    const win: number[] = []
    for (let wx = 0; wx < 800; wx += 37) {
      const v: number[] = []
      for (let x = 0; x < 25; x += 1) for (let z = 0; z < 5; z += 1) v.push(patchAt(bytes, wx + x, 300 + z))
      const m = v.reduce((a, b) => a + b, 0) / v.length
      win.push(Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length))
    }
    expect(win.reduce((a, b) => a + b, 0) / win.length).toBeGreaterThan(0.65)
    // hue changes slowly: inside 5 m it varies about half as much as the value
    const hw: number[] = []
    for (let wx = 0; wx < 800; wx += 37) {
      const v: number[] = []
      for (let x = 0; x < 25; x += 1) for (let z = 0; z < 5; z += 1) v.push(hueAt(bytes, wx + x, 300 + z))
      const m = v.reduce((a, b) => a + b, 0) / v.length
      hw.push(Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length))
    }
    expect(hw.reduce((a, b) => a + b, 0) / hw.length).toBeLessThan((win.reduce((a, b) => a + b, 0) / win.length) * 0.75)
    // decorrelated: value and hue share little
    let sab = 0
    let saa = 0
    let sbb = 0
    for (let x = 0; x < 400; x += 2) {
      for (let z = 0; z < 400; z += 2) {
        const a = patchAt(bytes, x, z)
        const b = hueAt(bytes, x, z)
        sab += a * b
        saa += a * a
        sbb += b * b
      }
    }
    expect(Math.abs(sab / Math.sqrt(saa * sbb))).toBeLessThan(0.45)
  })

  it('the origin snap never moves the pattern: a world point reads the same from any snapped origin', () => {
    for (const [wx, wz] of [[123.4, 987.6], [-4521.7, 3300.2], [10001.5, -7777.7], [0.5, 0.5]]) {
      setGroundDetail(wx, wz, 'summer')
      const o1 = GROUND_DETAIL.gdOrigin.value.clone()
      setGroundDetail(wx + 3 * ORIGIN_SNAP_M, wz - 2 * ORIGIN_SNAP_M, 'summer')
      const o2 = GROUND_DETAIL.gdOrigin.value.clone()
      expect((o2.x - o1.x) % ORIGIN_SNAP_M).toBe(0)
      // a point 40 m from the first rider: its local coordinate under each origin
      const px = wx + 40
      const pz = wz - 25
      expect(patchAt(bytes, px - o1.x, pz - o1.y)).toBeCloseTo(patchAt(bytes, px - o1.x - (o2.x - o1.x), pz - o1.y - (o2.y - o1.y)), 4)
      expect(speckleAt(bytes, px - o1.x, pz - o1.y)).toBeCloseTo(speckleAt(bytes, px - o1.x - (o2.x - o1.x), pz - o1.y - (o2.y - o1.y)), 4)
      expect(Math.abs(px - o1.x)).toBeLessThan(ORIGIN_SNAP_M)
    }
  })

  it('does not repeat over 200 m: the pattern 200 m on is not the pattern here', () => {
    // correlation of the patch field with itself shifted by 160, 96, 200 and 480 m (a single tile would give 1 at its period)
    for (const d of [160, 96, 200, 480]) {
      let sab = 0
      let saa = 0
      let sbb = 0
      for (let x = 0; x < 400; x += 4) {
        for (let z = 0; z < 400; z += 4) {
          const a = patchAt(bytes, x, z)
          const b = patchAt(bytes, x + d, z + 0.7 * d)
          sab += a * b
          saa += a * a
          sbb += b * b
        }
      }
      expect(Math.abs(sab / Math.sqrt(saa * sbb))).toBeLessThan(0.5)
    }
  })

  it('mean ground luminance holds within 5 %, amplitudes within the stated limits', () => {
    const near = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 8, 0, true), 160, 0.5)
    expect(near.mean).toBeGreaterThan(0.97)
    expect(near.mean).toBeLessThan(1.03)
    // 95 % of the pixels inside +-(60 % + 36 %) linear at most (the two octaves are independent, so it is about +-60 %)
    expect(near.p(0.975) - 1).toBeLessThan(PATCH_AMP * 2 + SPECKLE_AMP * 2)
    expect(1 - near.p(0.025)).toBeLessThan(PATCH_AMP * 2 + SPECKLE_AMP * 2)
    const far = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 80, 0, true), 160, 0.5)
    // past 60 m only the patches remain: +-60 % linear at 2 std
    expect(far.p(0.975) - 1).toBeLessThan(PATCH_AMP * 3.2)
    expect(Math.abs(far.mean - 1)).toBeLessThan(0.03)
    // no speckle without the tier
    const lowTier = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 8, 0, false), 160, 0.5)
    expect(lowTier.std).toBeLessThan(near.std)
  })

  it('the visible amplitude: 40-75 % linear (std, log-light patches), which is about 12-22 % on screen after the tone curve (L1c)', () => {
    const near = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 8, 0, true), 160, 0.5)
    expect(near.std).toBeGreaterThan(0.4)
    expect(near.std).toBeLessThan(0.75)
    // a lawn the size of the view (30 m of road) shows the swathes: the patch value alone varies by 8 % std (linear) over any 30 m window
    const windows: number[] = []
    for (let wx = 0; wx < 600; wx += 40) {
      const v: number[] = []
      for (let x = 0; x < 30; x += 1) for (let z = 0; z < 4; z += 1) v.push(PATCH_AMP * patchAt(bytes, wx + x, 120 + z))
      const m = v.reduce((a, b) => a + b, 0) / v.length
      windows.push(Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length))
    }
    expect(windows.reduce((a, b) => a + b, 0) / windows.length).toBeGreaterThan(0.1)
  })

  it('the forest floor reads darker than the open grass, with the same mean elsewhere (wood = 0 is unchanged)', () => {
    const open = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 10, 0, true, hueAt(bytes, x, z), 0), 160, 0.5)
    const wood = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 10, 0, true, hueAt(bytes, x, z), 1), 160, 0.5)
    expect(open.mean).toBeGreaterThan(0.97)
    expect(open.mean).toBeLessThan(1.03)
    expect(open.mean - wood.mean).toBeGreaterThan(0.08)
    expect(wood.std).toBeGreaterThan(open.std)
  })

  it('the mown band stays calmer than the field (patches 10 %, speckle 50 % flatter) and lifts the value a little', () => {
    const open = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 10, 0, true), 160, 0.5)
    const mown = stats((x, z) => valueFactor(patchAt(bytes, x, z), speckleAt(bytes, x, z), 10, 1, true), 160, 0.5)
    expect(mown.std).toBeLessThan(open.std * 0.92)
    expect(mown.std).toBeGreaterThan(open.std * 0.5)
    expect(mown.mean - open.mean).toBeGreaterThan(0.05)
    expect(mown.mean - open.mean).toBeLessThan(0.1)
  })
})

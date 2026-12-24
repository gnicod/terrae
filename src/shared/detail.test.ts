import { describe, expect, it } from 'vitest'
import { AUTO_DAYS, AUTO_KEY, DETAIL_KEY, DETAIL_LEVELS, DETAIL_TIERS, GEOMETRY, WARMUP_MIN_FPS, autoTierFor, detailFor, readDetailPick, richBase, tierBelow, tierForGpu, warmupVerdict, writeAutoTier, writeDetailPick } from './detail'

const phone = (renderer: string, maxTextureSize = 8192) => ({ renderer, maxTextureSize, mobile: true, cores: 8 })
const desk = (renderer: string, maxTextureSize = 16384) => ({ renderer, maxTextureSize, mobile: false, cores: 8 })

describe('detail tier from the GPU', () => {
  it.each([
    ['ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)', 'epic'], // Samsung S23: Epic is its tier (founder 2026-12-14)
    ['Adreno (TM) 740', 'epic'],
    ['Adreno (TM) 750', 'epic'],
    ['Adreno (TM) 830', 'epic'],
    ['Adreno (TM) 730', 'high'],
    ['Adreno (TM) 725', 'high'],
    ['Adreno (TM) 660', 'high'],
    ['Adreno (TM) 642L', 'medium'],
    ['Adreno (TM) 618', 'low'],
    ['Adreno (TM) 530', 'low'],
    ['Mali-G52 MC2', 'low'],
    ['Mali-G57 MC2', 'low'],
    ['Mali-G77 MC9', 'medium'],
    ['Mali-G78 MP14', 'high'],
    ['Mali-G610 MC6', 'medium'],
    ['Mali-G710 MC10', 'high'],
    ['Mali-G715 MC7', 'high'],
    ['Immortalis-G715s MC11', 'ultra'],
    ['Samsung Xclipse 920', 'high'],
    ['Samsung Xclipse 940', 'ultra'],
    ['Apple GPU', 'high'],
    ['Apple A14 GPU', 'medium'],
    ['Apple A16 GPU', 'high'],
    ['PowerVR Rogue GE8320', 'low'],
    ['Mali-T880', 'low'],
  ])('phone %s → %s', (gpu, tier) => {
    expect(tierForGpu(phone(gpu))).toBe(tier)
  })
  it.each([
    ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'ultra'],
    ['ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
    ['ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)', 'ultra'],
    ['ANGLE (AMD, AMD Radeon RX 580 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', 'high'],
    ['ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'medium'],
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'low'],
  ])('desktop %s → %s', (gpu, tier) => {
    expect(tierForGpu(desk(gpu))).toBe(tier)
  })
  it('falls back on the caps when the renderer is masked', () => {
    expect(tierForGpu(desk('', 16384))).toBe('high')
    expect(tierForGpu(desk('WebKit WebGL', 8192))).toBe('medium')
    expect(tierForGpu(phone('', 4096))).toBe('low')
    expect(tierForGpu(phone('', 8192))).toBe('medium')
    expect(tierForGpu(phone('WebKit WebGL', 16384))).toBe('high')
    expect(tierForGpu({ renderer: '', maxTextureSize: 16384, mobile: true, cores: 4 })).toBe('low')
  })
  it('auto resolves through the GPU unless the warm-up settled lower; a pick always wins', () => {
    expect(detailFor('auto', phone('Adreno (TM) 740')).tier).toBe('epic')
    expect(detailFor('auto', phone('Adreno (TM) 740'), 'high').tier).toBe('high')
    expect(detailFor('ultra', phone('Mali-G52')).tier).toBe('ultra')
    expect(detailFor('low', phone('Adreno (TM) 740'), 'ultra').tier).toBe('low')
  })
})

describe('warm-up probe', () => {
  it('keeps the tier when the median holds, steps down one when it does not', () => {
    expect(warmupVerdict([60, 59, 61, 60, 58, 60], 'ultra')).toBe('ultra')
    // One streaming hitch does not count
    expect(warmupVerdict([60, 22, 60, 59, 60, 61], 'ultra')).toBe('ultra')
    expect(warmupVerdict([38, 41, 40, 39, 42, 40], 'ultra')).toBe('high')
    expect(warmupVerdict([WARMUP_MIN_FPS - 1, WARMUP_MIN_FPS - 1], 'medium')).toBe('low')
    expect(warmupVerdict([12, 12, 12], 'low')).toBe('low')
    expect(warmupVerdict([], 'high')).toBe('high')
    // 120 Hz screens
    expect(warmupVerdict([118, 120, 90, 110], 'ultra')).toBe('ultra')
  })
  it('steps through the tiers', () => {
    expect(tierBelow('ultra')).toBe('high')
    expect(tierBelow('high')).toBe('medium')
    expect(tierBelow('medium')).toBe('low')
    expect(tierBelow('low')).toBe('low')
  })
  it('remembers a step-down per renderer for two weeks, never above the GPU tier', () => {
    const map = new Map<string, string>()
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }
    const s23 = phone('Adreno (TM) 740')
    const t0 = 1_800_000_000_000
    expect(autoTierFor(s23, storage, t0)).toBe('epic')
    writeAutoTier(storage, s23.renderer, 'high', t0)
    expect(JSON.parse(map.get(AUTO_KEY)!)).toEqual({ renderer: s23.renderer, tier: 'high', at: t0 })
    expect(autoTierFor(s23, storage, t0 + 86_400_000)).toBe('high')
    // Another GPU (a new phone, an eGPU) or an old verdict: the GPU tier again
    expect(autoTierFor(phone('Adreno (TM) 750'), storage, t0)).toBe('epic')
    expect(autoTierFor(s23, storage, t0 + (AUTO_DAYS + 1) * 86_400_000)).toBe('epic')
    writeAutoTier(storage, 'Mali-G52 MC2', 'high', t0)
    expect(autoTierFor(phone('Mali-G52 MC2'), storage, t0)).toBe('low')
    map.set(AUTO_KEY, '{oops')
    expect(autoTierFor(s23, storage, t0)).toBe('epic')
    const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    expect(autoTierFor(s23, blocked, t0)).toBe('epic')
    expect(() => writeAutoTier(blocked, s23.renderer, 'low', t0)).not.toThrow()
    expect(autoTierFor(s23, null, t0)).toBe('epic')
  })
})

describe('detail levels', () => {
  it('grow with the tier, geometry included', () => {
    for (let i = 1; i < DETAIL_TIERS.length; i++) {
      const a = DETAIL_LEVELS[DETAIL_TIERS[i - 1]]
      const b = DETAIL_LEVELS[DETAIL_TIERS[i]]
      expect(b.pixelRatio).toBeGreaterThanOrEqual(a.pixelRatio)
      expect(b.shadowMap).toBeGreaterThanOrEqual(a.shadowMap)
      expect(b.fogFarM).toBeGreaterThanOrEqual(a.fogFarM)
      expect(b.budget.tris).toBeGreaterThan(a.budget.tris)
      for (const k of ['terrainDensity', 'treeDensity', 'houseDensity', 'flowerDensity', 'lifeDensity', 'drawDistance'] as const) expect(b[k]).toBeGreaterThan(a[k])
    }
    for (const t of DETAIL_TIERS) {
      const d = DETAIL_LEVELS[t]
      // The terrain reaches 15 km: the fog always ends before its edge
      expect(d.fogFarM).toBeLessThanOrEqual(15000)
    }
    expect(DETAIL_LEVELS.high.post).toBe('full')
    expect(richBase(DETAIL_LEVELS.low)).toBe(false)
    expect(richBase(DETAIL_LEVELS.medium)).toBe(false)
    expect(richBase(DETAIL_LEVELS.high)).toBe(true)
    expect(DETAIL_LEVELS.ultra.pixelRatio).toBeGreaterThanOrEqual(2)
  })
})

describe('geometry multipliers per tier (over the Low counts)', () => {
  it('Low stays the step-1 phone world; Medium about 1.3, High about 1.8, Ultra about 2.5 on trees and flowers', () => {
    expect(GEOMETRY.low).toMatchObject({ terrainDensity: 1, treeDensity: 1, houseDensity: 1, flowerDensity: 1, lifeDensity: 1, drawDistance: 1 })
    expect(GEOMETRY.medium).toMatchObject({ terrainDensity: 1.3, treeDensity: 1.3, houseDensity: 1.3, flowerDensity: 1.3, lifeDensity: 1.3, drawDistance: 1.15 })
    expect(GEOMETRY.high).toMatchObject({ terrainDensity: 1.8, treeDensity: 1.8, houseDensity: 1.8, flowerDensity: 1.8, lifeDensity: 1.6, drawDistance: 1.3 })
    expect(GEOMETRY.ultra).toMatchObject({ terrainDensity: 2.5, treeDensity: 2.5, houseDensity: 2.5, flowerDensity: 2.5, lifeDensity: 2.2, drawDistance: 1.6 })
    for (const t of DETAIL_TIERS) expect(DETAIL_LEVELS[t]).toMatchObject(GEOMETRY[t])
    // All tiers draw budgeted rocks. The other extras stay off below Epic.
    for (const t of ['low', 'medium', 'high', 'ultra'] as const) expect(GEOMETRY[t]).toMatchObject({ grassDensity: 0, rocks: true, strata: false, houseFrames: false, hiPolyRiders: false })
  })
  it('Epic is the S23 tier: Auto starts there on an Adreno 740+ phone only, opt-in elsewhere, inside a phone budget', () => {
    expect(tierForGpu({ renderer: 'Adreno (TM) 740', maxTextureSize: 16384, mobile: false })).toBe('ultra')
    expect(DETAIL_LEVELS.epic.budget.tris).toBeLessThanOrEqual(2 * DETAIL_LEVELS.ultra.budget.tris)
    expect(tierForGpu({ renderer: 'NVIDIA GeForce RTX 4090', maxTextureSize: 32768, mobile: false })).toBe('ultra')
    const mem = { getItem: () => JSON.stringify({ renderer: 'NVIDIA GeForce RTX 4090', tier: 'epic', at: 1 }) }
    expect(autoTierFor({ renderer: 'NVIDIA GeForce RTX 4090', maxTextureSize: 32768, mobile: false }, mem, 2)).toBe('ultra')
    expect(GEOMETRY.epic.treeDensity).toBeGreaterThan(GEOMETRY.ultra.treeDensity)
    expect(DETAIL_LEVELS.epic.budget.calls).toBe(450)
    expect(tierBelow('epic')).toBe('ultra')
  })
})

describe('detail pick persistence', () => {
  const mem = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
  }
  it('remembers a pick and reads it back', () => {
    const s = mem()
    expect(readDetailPick(s)).toBe('auto')
    writeDetailPick(s, 'ultra')
    expect(s.m.get(DETAIL_KEY)).toBe('ultra')
    expect(readDetailPick(s)).toBe('ultra')
  })
  it('ignores junk and survives blocked storage', () => {
    const s = mem()
    s.m.set(DETAIL_KEY, 'insane')
    expect(readDetailPick(s)).toBe('auto')
    const blocked = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    expect(readDetailPick(blocked)).toBe('auto')
    expect(() => writeDetailPick(blocked, 'high')).not.toThrow()
    expect(readDetailPick(null)).toBe('auto')
  })
})

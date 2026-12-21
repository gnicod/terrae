import { expect, it } from 'vitest'
import { WATER_COLOUR_IDS } from '../shared/water-palette'
import { makeWaterV2 } from './water-v2'

it('uses the virtual district lake tint for still inland water with no local palette', () => {
  const water = makeWaterV2(undefined, true)
  const district = WATER_COLOUR_IDS.indexOf('glacial-turquoise')
  expect(district).toBeGreaterThan(0)
  expect(water.vertexShader).toContain(`vWcD = wcD[${district}]`)
  expect(water.vertexShader).toContain('wSea < 0.5 && length(wFlow.xy) < 0.05 && vWcA == 0.0')
  expect(water.fragmentShader).toContain('paneK *= 1.0 - lake')
  expect(water.fragmentShader).toContain('smoothstep(0.02, 0.26, shoreSlope)')
  water.dispose()
})

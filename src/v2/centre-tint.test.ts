import { describe, expect, it } from 'vitest'
import { CENTRE_WHITE, centreTintAt, regionOverride } from './centre-tint'
import { CENTRE_YELLOW } from '../shared/road-markings'

describe('centre dash tint (P8)', () => {
  it('is yellow in Denver and Lima, white in Annecy', () => {
    expect(centreTintAt(-104.99, 39.74, 1600)).toBe(CENTRE_YELLOW)
    expect(centreTintAt(-77.03, -12.05, 150)).toBe(CENTRE_YELLOW)
    expect(centreTintAt(6.12, 45.9, 450)).toBe(CENTRE_WHITE)
  })
  it('honours the region override', () => {
    expect(centreTintAt(6.12, 45.9, 450, 'na-west')).toBe(CENTRE_YELLOW)
    expect(regionOverride('?w3dregion=andes:savanna', ['andes'])).toBe('andes')
    expect(regionOverride('?x=1', ['andes'])).toBeNull()
  })
})

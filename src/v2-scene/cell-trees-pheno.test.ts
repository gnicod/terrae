import { describe, expect, it } from 'vitest'
import { treeLookFor, treePainter, type TreePaintLook } from './cell-trees'
import { seasonLook, treeLook, type Season } from '../shared/season'
import type { TreeSite } from '../v2/cell-flora'

// Oisans-like monthly means at the route start (700 m; mid-October the valley beech is at colour, the high larches past it), January first
const TEMP_C = [-1, 0, 4, 7, 11, 15, 18, 17, 12, 10, 4, 0]
const climate = { info: { tempC: TEMP_C }, lat: 45 }

const mkLook = (season: Season, on = true): TreePaintLook => ({
  season,
  baseAlt: 700,
  lookAt: (_x, _z, se) => seasonLook(se ?? season, 'alps'),
  climateAt: () => (on ? climate : null),
})
const site = (sp: TreeSite['sp'], y: number, k = 0.5): TreeSite => ({ x: 0, y, z: 0, s: 1, rot: 0, k, sp, full: true })

describe('P12 per-tree phenology', () => {
  it('an autumn pick turns the trees through their year by height', () => {
    const look = mkLook('autumn')
    const beech = treeLookFor(look, site('beech', 600))
    const larch = treeLookFor(look, site('larch', 1900))
    const high = treeLookFor(look, site('beech', 2200))
    expect(beech.bareShare).toBe(0)
    expect(beech.colours).not.toEqual(treeLook(seasonLook('summer', 'alps'), 'summer', 'beech').colours)
    expect(larch.bareShare).toBeGreaterThan(0)
    expect(high.bareShare).toBe(1)
    // Painted: the tree line broadleaf stands bare
    expect(treePainter(look)(site('beech', 2200)).bare).toBe(1)
  })

  it('memoises one look per cell, season, species and 25 m band', () => {
    const look = mkLook('autumn')
    expect(treeLookFor(look, site('beech', 601))).toBe(treeLookFor(look, site('beech', 605)))
    expect(treeLookFor(look, site('beech', 601))).not.toBe(treeLookFor(look, site('beech', 1500)))
    expect(treeLookFor(mkLook('spring'), site('beech', 601))).not.toBe(treeLookFor(look, site('beech', 601)))
  })

  it('summer and winter picks, evergreens, and phenology off keep the season table', () => {
    for (const se of ['summer', 'winter'] as Season[]) {
      for (const [sp, y] of [['beech', 600], ['larch', 1900], ['beech', 2200]] as const) {
        expect(treeLookFor(mkLook(se), site(sp, y))).toEqual(treeLook(seasonLook(se, 'alps'), se, sp))
      }
    }
    expect(treeLookFor(mkLook('autumn'), site('spruce', 1900))).toEqual(treeLook(seasonLook('autumn', 'alps'), 'autumn', 'spruce'))
    for (const [sp, y] of [['beech', 600], ['larch', 1900], ['beech', 2200]] as const) {
      expect(treeLookFor(mkLook('autumn', false), site(sp, y))).toEqual(treeLook(seasonLook('autumn', 'alps'), 'autumn', sp))
    }
  })
})

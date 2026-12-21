// Trees through their real year (founder list: species and altitude-correct seasons): the
// phenology ramp (phenology.ts, from the place's monthly temperatures at the tree's own height)
// picks between the season tables' looks for a species. In an autumn pick the valley beech is
// copper while the larches above are gold and half bare, and the ones at the tree line are bare;
// in a spring pick the lowland orchards blossom while the mountain wood is still bare. Each tree
// turns on its own (the colour list is dithered between green and autumn by the ramp). Pure.

import type { PhenoGroup } from './phenology'
import type { Season, TreeLook } from './season'
import { SPECIES, type Species } from './trees'

/** Day of the year in the middle of each month (January first) */
export const MID_MONTH_DAY = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349]

/** The plant group of a species, null for the evergreens (they keep their table look) */
export function phenoGroupOf(sp: Species): PhenoGroup | null {
  if (sp === 'larch') return 'larch'
  return SPECIES[sp].leaf === 'deciduous' ? 'broadleaf' : null
}

/** The four season looks of one species at one place */
export type SeasonTreeLooks = Record<Season, TreeLook>

const SLOTS = 8

/** `f` of the colour slots from `b`, the rest from `a` (a tree's slot is fixed: it turns once) */
function dither(a: string[], b: string[], f: number): string[] {
  const n = Math.round(Math.max(0, Math.min(1, f)) * SLOTS)
  return Array.from({ length: SLOTS }, (_, i) => (i < n ? b[i % b.length] : a[i % a.length]))
}

/**
 * The look for a phenology ramp `r` (0 dormant, 0.25 budburst, 0.5 green, 0.75 colour peak, 1
 * leaves down). An autumn pick shows at least some colour where the trees are in leaf (the rider
 * asked for autumn: the ramp is floored at 0.68 there), a summer or winter pick keeps the tables
 */
export function phenoTreeLook(r: number, looks: SeasonTreeLooks, season: Season): TreeLook {
  if (season === 'summer' || season === 'winter') return looks[season]
  const { spring, summer, autumn, winter } = looks
  const rr = season === 'autumn' && r >= 0.5 ? Math.max(r, 0.68) : r
  if (rr < 0.25) return { ...winter, colours: summer.colours, bareShare: 1, blossomShare: 0 }
  if (rr < 0.5) {
    // Budburst: the bare twigs fill with spring's fresh green within the first tenth of the ramp
    return { ...spring, bareShare: Math.max(0, 1 - (rr - 0.25) / 0.1) }
  }
  if (rr === 0.5) return { ...summer, blossomShare: 0 }
  if (rr < 0.75) return { ...autumn, colours: dither(summer.colours, autumn.colours, (rr - 0.5) / 0.25), bareShare: 0 }
  return { ...autumn, bareShare: Math.max(autumn.bareShare, (rr - 0.75) / 0.25) }
}

// World v2 F5 backdrop, part two: the bands on the far slopes. Pure rules, no three.js scene: ground-look.ts (farBackdropAt) feeds them
// the point's altitude, slope, tree line, snow line and land cover, and paints with the palette's own colours.
//
//   forest   a dark band on the lower slopes: the palette's crown tone (the darkest tree tone, conifer x 0.9). Where WorldCover reaches
//            the point (R2 ground, grids landed) it decides: wood is forest, other known cover is not. Where it does not (the R3 ring
//            past 20 km, a grid that has not landed) the band is an altitude band instead: below the tree line, on slopes steeper than
//            a flat field, at a lower strength (and lower still in the dry biomes, whose slopes are scrub rather than woods)
//   rock     bare rock from the palette's rock row on steep far faces, over 35 degrees (the same threshold as PF2's facets)
//   snow     the cap above the snow line of the season (the near cells' rule: the cell's snow line, lowered on shady faces by the caller)
//
// Colour only: 0 geometry, 0 draw calls. A season repaints the far ground (its stamp moves), so the bands recolour at rebuild, never live.

/** The land cover of a far point, as the caller reads it from WorldCover: wood, open or built/water/bare known ground, or not known */
export type FarCover = 'wood' | 'open' | 'unknown'

export interface BandInput {
  /** Altitude, metres (absolute) */
  alt: number
  /** Normal y of the far surface (1 = flat) */
  ny: number
  treelineM: number
  snowLineM: number
  cover: FarCover
  /** Dry biome (garrigue, meseta, canary, med-coast): an unknown slope is scrub, not wood */
  dry: boolean
}

export interface BandWeights {
  forest: number
  rock: number
  snow: number
}

/** 35 degrees as a normal y: the rock threshold (PF2's facet slope) */
export const ROCK_NY = Math.cos((35 * Math.PI) / 180)

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const sstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** How strongly the forest paints a point it is sure of / guesses (share of the way from the ground colour to the crown tone) */
export const FOREST_SURE = 0.82
export const FOREST_GUESS = 0.55
export const FOREST_GUESS_DRY = 0.3
/** The rock takes this share on a steep face, the snow this share above the line */
export const ROCK_AMT = 0.85
export const SNOW_AMT = 0.92

export function bandWeights(i: BandInput): BandWeights {
  // Slope: a flat field (normal y above 0.995, under 6 degrees) is no forest slope; from 22 degrees it is full
  const slope = sstep(0.995, 0.93, i.ny)
  // Below the tree line (a wood stands up to it), thinning over the last 300 m
  const below = 1 - sstep(i.treelineM - 300, i.treelineM + 20, i.alt)
  const cover = i.cover === 'wood' ? FOREST_SURE : i.cover === 'unknown' ? (i.dry ? FOREST_GUESS_DRY : FOREST_GUESS) : 0
  const forest = cover * slope * below
  // Rock: steep faces, full by 6 degrees past the threshold, not under snow
  const steep = 1 - sstep(ROCK_NY - 0.04, ROCK_NY + 0.04, i.ny)
  // Snow: above the line, on faces that are not cliffs
  const snow = sstep(i.snowLineM - 60, i.snowLineM + 140, i.alt) * sstep(0.34, 0.56, i.ny)
  return { forest, rock: ROCK_AMT * steep * (1 - snow) * (1 - 0.35 * forest), snow: SNOW_AMT * snow }
}

export interface BandColours {
  forest: { r: number; g: number; b: number }
  rock: { r: number; g: number; b: number }
  snow: { r: number; g: number; b: number }
}

/** The ground colour (in place) with the bands laid over it: forest, then rock over it, then snow over both */
export function paintBands(out: { r: number; g: number; b: number }, w: BandWeights, c: BandColours): void {
  const mix = (to: { r: number; g: number; b: number }, k: number) => {
    out.r += (to.r - out.r) * k
    out.g += (to.g - out.g) * k
    out.b += (to.b - out.b) * k
  }
  if (w.forest > 0) mix(c.forest, w.forest)
  if (w.rock > 0) mix(c.rock, w.rock)
  if (w.snow > 0) mix(c.snow, w.snow)
}

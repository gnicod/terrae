// The field palette by crop and month (realism roadmap L3): each OSM field takes its EUCROPMAP
// crop (crops.ts majorityCrop) and the crop calendar's stage for the month the ride is in, and
// this table gives its two strip colours: April rapeseed blazing yellow, June wheat turning gold,
// July sunflowers, August stubble, October ploughed brown, maize standing tall and dark into
// September. Stylised but true to the month. Pure data.

import type { CropStage } from './crops'

/** The EUCROPMAP classes the fields know, in slot order (crops.ts CALENDAR keys) */
export const EU_CROPS = [
  'common-wheat', 'durum-wheat', 'barley', 'rye', 'oats', 'triticale', 'other-cereals', 'rapeseed', 'maize',
  'sunflower', 'sugar-beet', 'potatoes', 'other-root-crops', 'soya', 'dry-pulses', 'other-industrial-crops',
  'fodder-crops', 'rice', 'bare-arable',
] as const

/** Two strip colours per stage (a field reads as rows, one strip a shade off the other) */
const STAGE: Record<CropStage, [string, string]> = {
  bare: ['#a58a66', '#9a7f5c'],
  ploughed: ['#8a6a4a', '#7c5e40'],
  sown: ['#9c8460', '#93805a'],
  young: ['#9cbd5a', '#8fb352'],
  green: ['#6fa63e', '#64993a'],
  flowering: ['#7fb048', '#74a442'],
  ripening: ['#c9c062', '#bdb35a'],
  ripe: ['#e2bf5a', '#d6b252'],
  stubble: ['#ddca8e', '#d2bd84'],
  flooded: ['#8fb2b8', '#84a8ae'],
}

/** Crops whose stage looks like nothing else */
const OVERRIDE: Partial<Record<string, Partial<Record<CropStage, [string, string]>>>> = {
  rapeseed: { flowering: ['#f2d72e', '#e8cc26'] },
  sunflower: { flowering: ['#f0c22a', '#e2b524'], ripe: ['#7a6440', '#6e5a38'] },
  potatoes: { flowering: ['#86ae5a', '#e6e8d6'] },
  maize: { green: ['#5b9436', '#528a30'], ripening: ['#a8a65a', '#9c9a52'], ripe: ['#c9ad6a', '#bda262'] },
  'sugar-beet': { green: ['#4f8c3a', '#468232'] },
  'fodder-crops': { green: ['#78ad48', '#6ea242'], young: ['#8fbd56', '#86b250'] },
  rice: { young: ['#8fc06a', '#86b462'], green: ['#74b04e', '#6ba648'] },
}

/** The two strip colours of a field of `crop` at `stage` */
export function cropColours(crop: string, stage: CropStage): [string, string] {
  return OVERRIDE[crop]?.[stage] ?? STAGE[stage]
}

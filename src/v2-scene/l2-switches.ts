// World v2 dev A/B switches of the L2 look work (dev hooks only: w3ddev in the URL, or a dev build)
//   ?w3dshade=off  the look work off: no crown light on the trees, no baked contact pools (the ground shader is terrain-look's own switch)
//   ?w3dcast=off   the sun's shadows and the baked pools off but for the rider's own shadow, so a render isolates what this job adds
import { engineDebug } from '../engine/debug'

export const crownLightOn = (): boolean => !engineDebug().shadeOff
export const castOff = (): boolean => engineDebug().castOff
export const poolsOn = (): boolean => !engineDebug().shadeOff && !castOff()

import { Color, MathUtils } from 'three'

const scoria = new Color('#873638')
const rust = new Color('#a74e43')
const basalt = new Color('#453741')
const needles = new Color('#59603c')

// The same lava flows in world metres in the open world and on mapped
// climbs. Callers supply a local treeline and keep their own snow line.
export function volcanicGround(out: Color, x: number, z: number, slope: number, forest: number) {
  const tongues = Math.sin(x / 177 + Math.cos(z / 111) * 2) + .43 * Math.sin(z / 63 - x / 43)
  const chips = Math.cos(z / 24 + x / 32)
  out.copy(scoria).lerp(rust, .5 + .31 * chips + .18 * Math.sin(x / 48 - z / 32))
    .lerp(basalt, MathUtils.smoothstep(tongues + slope * 2 + chips * .47, .12, 1.41))
    .lerp(needles, forest * (.84 + .1 * chips))
}

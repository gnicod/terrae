import { BufferAttribute, Color, MathUtils } from 'three'
import { WORLDCOVER as WC } from '../shared/landcover'
import { GROUND_CODE as G } from '../shared/mvt-classes'
import { rockAt } from '../shared/rock'
import { rockTintAt } from '../shared/rock-look'
import { bareVentoux } from '../shared/trees'
import type { GroundData } from './ground-sources'
import type { GroundLookHandle } from './ground-look'

export const defaultStone = new Color('#8b8680')

/** Geology decides the colour, never whether a meadow is bare. WorldCover
 * "bare" includes flat sand and soil, so require relief or altitude there.
 * Use the real normal before the roadside smoothing used for grass. */
export function stoneExposure(code: number, wc: number, y: number, ny: number, lng: number, lat: number): number {
  if (code && code !== G.grass && code !== G.rock) return 0
  if (wc && wc !== WC.bare && wc !== WC.grass && wc !== WC.shrub) return 0
  if (code === G.rock || bareVentoux(lng, lat, y)) return 1
  const face = 1 - MathUtils.smoothstep(ny, .55, .81)
  if (wc === WC.bare) return Math.max(face, MathUtils.smoothstep(y, 350, 1150))
  if (wc || code) return 0
  return face * .85
}

export function stoneAttribute(n: number) {
  return new BufferAttribute(new Uint8Array(4 * n), 4, true)
}

/** A single normalised vec4 shared by land and paved shoulders. Premultiply
 * linear colour so transition triangles fade into grass without a black rim. */
export function stonePainter(ground: { data: GroundData; look: GroundLookHandle }, toLngLat: (x: number, z: number) => [number, number]) {
  const tint = new Color()
  return (attr: BufferAttribute, i: number, x: number, y: number, z: number, ny: number, nz: number, code: number, beach = 0) => {
    const wc = ground.data.landcoverAt(x, z)
    if (code !== G.rock && wc !== WC.bare && ny >= .81 && y < 1600) return attr.setXYZW(i, 0, 0, 0, 0)
    const [lng, lat] = toLngLat(x, z)
    let weight = stoneExposure(code, wc, y, ny, lng, lat) * (1 - beach)
    if (!weight) return attr.setXYZW(i, 0, 0, 0, 0)
    const line = ground.look.snowLineAt(x, z, nz)
    weight *= 1 - MathUtils.smoothstep(y, line - 60, line + 40)
    const palette = rockTintAt(lng, lat, y, rockAt(lng, lat))
    if (palette) tint.set(ny < .75 ? palette.rock : palette.scree)
    else tint.copy(ground.look.groundLookAt(x, z).rock ?? defaultStone)
    return attr.setXYZW(i, weight, tint.r * weight, tint.g * weight, tint.b * weight)
  }
}

import type { Color } from 'three'
import { GEOMETRY } from '../shared/detail'
import { vnoise } from '../shared-scene/gouache'

// Keep low and medium tiers lean while breaking up bare hillsides with a small silhouette budget.
export function hillsideCards(density: number): number {
  if (density < GEOMETRY.medium.treeDensity) return 140
  if (density < GEOMETRY.high.treeDensity) return 240
  return Math.round(Math.min(2, density) * 230)
}

// Session metres keep patches continuous across cells, including terrain repaints.
export function hillsidePatch(x: number, z: number): number {
  const broad = vnoise(x / 132 + 9.3, z / 115 - 4.8)
  const edge = vnoise((x + z * .42) / 44, z / 29 + 7.1)
  return Math.max(0, Math.min(1, .41 + broad * .82 + edge * .48))
}

export function paintHillside(c: Color, x: number, z: number, strength = 1, summer = false): void {
  // Cool the turf beneath groves and leave warmer gaps on exposed grass.
  // The green mask leaves snow, stone and dry ground alone.
  const green = strength * Math.min(1, (c.g - c.b) * 8, (c.g - c.r * .88) * 16)
  if (green <= 0) return
  const shade = hillsidePatch(x, z) * green
  // Keep the shaded hollows cool. In summer, dry the exposed blades
  // towards straw instead of darkening the entire meadow to blue-green.
  if (summer) {
    const light = green - shade
    c.r = c.r * (1 - .46 * shade) + light * .105
    c.g = c.g * (1 - .33 * shade) + light * .045
    c.b *= 1 - .26 * light
    return
  }
  c.r *= 1 - .34 * green - .43 * shade
  c.g *= 1 - .08 * green - .38 * shade
  c.b *= 1 + .09 * green + .11 * shade
}

// Sample the actual relief, so a high plateau or a city at altitude
// does not take a mountain's tree budget. Stop as soon as the range is clear.
export function mountainCards(density: number, b: { minX: number; maxX: number; minZ: number; maxZ: number },
  height: (x: number, z: number) => number): number {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
    const y = height(b.minX + (i + .5) * (b.maxX - b.minX) / 5, b.minZ + (j + .5) * (b.maxZ - b.minZ) / 5)
    if (!Number.isFinite(y)) continue
    lo = Math.min(lo, y)
    hi = Math.max(hi, y)
    if (hi - lo >= 110 && lo < 2100) return Math.round(Math.min(1600, 960 * density))
  }
  return 0
}

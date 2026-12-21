import kit from './village-joinery.json'
import { rectPenetration, type Rect, type Rgb, type TriBuilder } from './buildings'
import type { RoadClearance } from './road-clearance'
import type { HouseZone } from './zones'

/** One low enclosure in the existing house batch. No more than 2 wings
 * of 10 wall faces, 10 cap faces, 10 gatepost faces and 30 foliage faces. */
export const GARDEN_TRIS = 120
const NORTH = new Set<HouseZone>(['franche-comte', 'brittany', 'normandy', 'alsace-germany', 'alpine-valley', 'alpine-chalet', 'pyrenees', 'basque'])
const SOUTH = new Set<HouseZone>(['spain-med', 'provence', 'lombardy', 'castile'])
const DARK: Rgb = [.036, .064, .032]
const LEAF: Rgb = [.066, .118, .042]
const SAGE: Rgb = [.137, .182, .065]
const NEEDLE: Rgb = [.047, .103, .066]
const CAP: Rgb = [.58, .527, .43]
const STONE: Rgb = [.363, .336, .283]
const HONEY: Rgb = [.518, .413, .299]
const SLATE: Rgb = [.242, .235, .22]

export interface GardenSite {
  rect: Rect
  zone: HouseZone
}

interface GardenEnv {
  ground: (x: number, z: number) => number
  edge: (x: number, z: number) => number
  roads: Pick<RoadClearance, 'hitRect'>
  near: (r: Rect) => readonly Rect[]
  allowed: (x: number, z: number) => boolean
}

/** Infer an open front garden only where the actual street, terrain and
 * surrounding footprints leave room. The centre stays open for access. */
export function addGarden(g: TriBuilder, site: GardenSite, env: GardenEnv): Rect | null {
  const { rect: r, zone } = site
  const south = SOUTH.has(zone)
  if ((!south && !NORTH.has(zone)) || r.d < 6.5 || r.w > 25) return null
  let nearest = 22
  let ux = 0, uz = 0, depth = 0, half = 0
  for (const sign of [-1, 1]) {
    for (const end of [false, true]) {
      const x = sign * (end ? -r.uz : r.ux)
      const z = sign * (end ? r.ux : r.uz)
      const d = (end ? r.w : r.d) / 2
      const dist = env.edge(r.cx - z * d, r.cz + x * d)
      if (dist >= nearest || !Number.isFinite(dist)) continue
      nearest = dist
      ux = x
      uz = z
      depth = d
      half = (end ? r.d : r.w) / 2
    }
  }
  if (nearest < 3.1 || !depth) return null
  const seed = Math.abs(Math.round(r.cx * 13 + r.cz * 29))
  const reach = Math.min(nearest - 1.4, 3.4 + (seed % 7) * .68)
  const span = Math.min(7.5, half + .6)
  const gate = 1.26 + (seed % 4) * .12
  const cx = r.cx - uz * (depth + reach)
  const cz = r.cz + ux * (depth + reach)
  if (!(env.edge(cx, cz) < nearest - 1)) return null
  const bounds = { cx, cz, ux, uz, w: 2 * span + .6, d: 2.2 }
  if (env.near(bounds).some(h => rectPenetration(h, bounds) > 0)) return null
  const point = (u: number, y: number, v: number) => [cx + ux * u - uz * v, y, cz + uz * u + ux * v]
  const foot = (u: number, v: number) => {
    const x = cx + ux * u - uz * v
    const z = cz + uz * u + ux * v
    return env.allowed(x, z) ? env.ground(x, z) : NaN
  }
  const left = foot(-span, 0), right = foot(span, 0)
  const slope = (right - left) / (2 * span)
  if (!Number.isFinite(slope) || Math.abs(slope) > .18) return null
  const grade = (u: number) => left + (span + u) * slope
  // Probe both sides. A garden must not bridge a bank or a stream.
  const steps = Math.ceil(2 * span / 1.5)
  for (let i = 0; i <= steps; i++) {
    const u = span * (2 * i / steps - 1)
    for (const v of [-1, 0, 1]) if (!(Math.abs(foot(u, v) - grade(u)) < .24)) return null
  }
  if (env.roads.hitRect(cx, cz, ux, uz, bounds.w / 2, bounds.d / 2, Math.min(left, right) - .4, Math.max(left, right) + 2.8)) return null

  const stone = south ? HONEY : seed % 3 ? STONE : SLATE
  const high = .57 + (seed % 5) * .06
  const block = (a: number, b: number, y: number, h: number, w: number, colour: Rgb) => {
    const at = (u: number, v: number, k: number) => point(u, grade(u) + k, .65 + v)
    const A = at(a, w, y), B = at(b, w, y), C = at(b, -w, y), D = at(a, -w, y)
    const E = at(a, w, h), F = at(b, w, h), G = at(b, -w, h), H = at(a, -w, h)
    g.quad(A, B, F, E, colour)
    g.quad(B, C, G, F, colour)
    g.quad(C, D, H, G, colour)
    g.quad(D, A, E, H, colour)
    g.quad(E, F, G, H, CAP)
  }
  for (const sign of [-1, 1]) {
    const a = sign < 0 ? -span : gate + .18
    const b = sign < 0 ? -gate - .18 : span
    block(a, b, -.29, high, .19, stone)
    block(a - .02, b + .02, high, high + .095, .23, CAP)
    block(sign * gate - .21, sign * gate + .21, -.29, high + .44, .265, stone)
    if ((seed + sign) % 5 === 0) continue
    const tall = south && sign === (seed % 2 ? 1 : -1)
    const shape = tall ? kit.cypress : kit.privet
    const palette = [stone, DARK, tall ? NEEDLE : SAGE, CAP, stone, LEAF]
    const scale = Math.min(1.48, (b - a) / 2.72)
    const height = .84 + ((seed + sign + 5) % 5) * .072
    const vertices = shape.p.map(([x, y, z]) => {
      const u = (a + b) * .5 + x * scale * sign
      return point(u, grade(u) + y * height - .1, z - .29)
    })
    for (const [i, j, k, ink] of shape.f) g.tri(vertices[i], vertices[sign > 0 ? j : k], vertices[sign > 0 ? k : j], palette[ink])
  }
  return bounds
}

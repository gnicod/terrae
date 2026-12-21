import kit from './village-joinery.json'
import type { HouseInput, Rect, ResolvedStyle, Rgb, TriBuilder } from './buildings'

export type Face = 'f' | 'b' | 'l' | 'r'
type Project = (x: number, y: number, z: number) => number[]

const REGIONS = new Set(['franche-comte', 'provence', 'spain-med', 'castile', 'lombardy', 'pyrenees', 'alpine-chalet', 'alpine-valley', 'basque'])
const SHADE: Rgb = [.061, .047, .035]
const STONE: Rgb = [.68, .61, .49]
const LIME: Rgb = [.85, .79, .65]
const CLAY: Rgb = [.42, .11, .047]
const LEAF: Rgb = [.075, .122, .036]
const ROSE: Rgb = [.63, .078, .067]
const OCHRE: Rgb = [.91, .51, .13]

export const HAYLOFT_TRIS = 2 * (kit.hayloft.f.length + 2)

/** Shuttered loft and a belt of weathered boards under each half hip. */
export function addHaylofts(g: TriBuilder, style: ResolvedStyle, r: Rect, top: number, project: Project) {
  const panel = kit.hayloft
  const boards = style.timber[0] ?? STONE
  const slots = [STONE, SHADE, style.shutters[0] ?? boards, LIME, CLAY, LEAF, ROSE, style.door]
  for (const sign of [-1, 1]) {
    const point = (u: number, y: number, out: number) => project(sign * (r.w / 2 + out), top + y, -sign * u)
    const span = r.d * .43
    g.quad(point(-span, .04, .02), point(span, .04, .02), point(span, .22, .02), point(-span, .22, .02), boards)
    const vertices = panel.p.map(([x, y, z]) => point(x, y + .81, z))
    for (const [a, b, c, slot] of panel.f) g.tri(vertices[a], vertices[b], vertices[c], slots[slot])
  }
}

/** Fit the Blender kit to one street elevation. Reuse the short-range
 * trim batch or the windowed twin, with a fixed allowance per house. */
export function streetJoinery(g: TriBuilder, style: ResolvedStyle, input: HouseInput, project: Project, reserved = 0) {
  const dist = input.streetDist
  if (!dist || !input.details || input.kind === 'shed' || input.levels > 3 || input.rect.w > 46 || !REGIONS.has(style.id)) return
  const { w, d, cx, cz, ux, uz } = input.rect
  const hw = w / 2
  const hd = d / 2
  let nearest = 38
  let front: Face | undefined
  for (const face of ['f', 'b', 'l', 'r'] as const) {
    const x = face === 'l' ? -hw : face === 'r' ? hw : 0
    const z = face === 'b' ? -hd : face === 'f' ? hd : 0
    const distance = dist(cx + x * ux - z * uz, cz + x * uz + z * ux)
    if (distance < nearest) {
      nearest = distance
      front = face
    }
  }
  if (!front) return
  const seed = Math.abs(Math.round(cx * 13 + cz * 31))
  const paint = style.shutters[seed % style.shutters.length] ?? style.door
  const palette = [STONE, SHADE, paint, LIME, CLAY, LEAF, seed % 3 ? ROSE : OCHRE, style.door]
  const trim = input.trim ?? g
  const southern = ['provence', 'spain-med', 'castile', 'lombardy'].includes(style.id)
  const alpine = style.id === 'alpine-chalet' || style.id === 'alpine-valley'
  let left = 144 - reserved
  let showpiece = false
  const fit = (part: keyof typeof kit, u: number, y: number) => {
    const shape = kit[part]
    if (shape.f.length > left) return
    left -= shape.f.length
    const vertices = shape.p.map(([x, h, out]) => {
      if (front === 'f') return project(u + x, y + h, hd + out)
      if (front === 'b') return project(u - x, y + h, -hd - out)
      if (front === 'r') return project(hw + out, y + h, u - x)
      return project(-hw - out, y + h, u + x)
    })
    const batch = part === 'shutters' ? g : trim
    for (const [a, b, c, slot] of shape.f) batch.tri(vertices[a], vertices[b], vertices[c], palette[slot])
  }
  return {
    front,
    // Follow the ground at the outside of the wall. The lowest corner
    // of a footprint may be several metres below the nearest street.
    cellar(floor: number) {
      const probe = input.streetGround
      const half = front === 'f' || front === 'b' ? hw : hd
      if (!probe || floor < 3.6 || half < 1.45 || nearest > 28) return
      const origin = project(0, 0, 0)[1]
      const alongX = front === 'f' ? ux : front === 'b' ? -ux : front === 'r' ? uz : -uz
      const alongZ = front === 'f' ? uz : front === 'b' ? -uz : front === 'r' ? -ux : ux
      const depth = front === 'f' || front === 'b' ? hd : hw
      const x = cx - alongZ * (depth + .16)
      const z = cz + alongX * (depth + .16)
      const ground = (u: number) => probe(x + alongX * u, z + alongZ * u)
      const span = Math.min(half - 1.2, 4)
      for (const u of span > 1 ? [0, -span, span] : [0]) {
        const a = ground(u - 1), b = ground(u), c = ground(u + 1)
        const y = Math.max(a, b, c)
        if (!Number.isFinite(y) || y - Math.min(a, b, c) > .19 || y < origin - .85 || y + 3.53 > floor + origin) continue
        if (input.roads?.hitRect(x + u * alongX, z + u * alongZ, alongX, alongZ, 1.02, .08, y - .21, y + 2.6)) continue
        fit(southern ? 'portal' : 'lintel', u, y - origin)
        return
      }
    },
    loft: (y: number) => fit('loft', 0, y),
    window(face: Face, u: number, y: number, shutters: boolean) {
      if (face !== front || left < kit.casement.f.length) return false
      const space = (face === 'f' || face === 'b' ? hw : hd) - Math.abs(u)
      if (space < .7) return false
      fit('casement', u, y)
      const featured = !showpiece && space > 1.1
      if (featured) {
        // One dressed bay per street facade. Keep the 144 triangle cap.
        if (southern && y > 3 && seed % 2) fit('balcon', u, y)
        else if (southern && seed % 3 === 0) fit('store', u, y)
        else if (!alpine && seed % 4 === 1) fit('ivy', u, y)
        else if (alpine || style.id === 'franche-comte') fit('planter', u, y)
        showpiece = true
      }
      if (shutters && space > 1.1) fit('shutters', u, y)
      // A second planter goes to a different bay, never on top of
      // the planter or ivy already placed on the first one.
      const windowSeed = seed + Math.round(3 * u + y)
      if (!featured && space > 1.1 && windowSeed % (style.id === 'franche-comte' ? 2 : 4) === 0) fit('planter', u, y)
      return true
    },
  }
}

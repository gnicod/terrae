// Cut the terrain triangles that cross a rider's tunnel. Dropping whole
// triangles here would leave daylight beside the walls on sparse slopes.
import { BufferAttribute, type BufferGeometry } from 'three'
import type { Steps } from '../shared/steps'
import { trackAt, type Track } from '../shared/route-track'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import type { RoadLine } from '../v2/cell-placement'
import { TUBE_ROOF_M } from '../v2/tube'
import { riderTubes, tubeRoofAt, TUBE_STEP_M, TUBE_VERGE_M } from './cell-structures'

type Plane = (x: number, y: number, z: number) => number
type Blend = { a: number; b: number; t: number }

function sections(t: Track, w: number, groundY: (x: number, z: number) => number) {
  const cuts = []
  for (let s = 0; s < t.total; s += TUBE_STEP_M) {
    const end = Math.min(t.total, s + TUBE_STEP_M)
    const a = trackAt(t, s),
      b = trackAt(t, end)
    const dx = b.x - a.x,
      dz = b.z - a.z
    const len = Math.hypot(dx, dz)
    if (len < 0.001) continue
    const along = (x: number, z: number) => ((x - a.x) * dx + (z - a.z) * dz) / len
    const side = (x: number, z: number) => ((x - a.x) * dz - (z - a.z) * dx) / len
    const height: Plane = (x, y, z) => y - a.y - ((b.y - a.y) * along(x, z)) / len
    // Keep the hill above the roof. At the mouths the full arch is open.
    const h0 = tubeRoofAt(t, s, groundY)
    const h1 = tubeRoofAt(t, end, groundY)
    const ceiling: Plane = (x, y, z) => h0 + ((h1 - h0) * along(x, z)) / len - height(x, y, z) + .06
    const planes: Plane[] = [
      (x, y, z) => height(x, y, z) + 0.08,
      ceiling,
      (x, _, z) => w + side(x, z),
      (x, _, z) => w - side(x, z),
      // Each inclined band is a pair of triangles between two roof
      // heights. Use the shallower slope so neither diagonal is exposed.
      ...[-1, 1].flatMap((sign): Plane[] => [
        (x, y, z) => ceiling(x, y, z) - .25 * (sign * side(x, z) / w - .35) * Math.min(h0, h1),
        (x, y, z) => ceiling(x, y, z) - (.1 + .8 * (sign * side(x, z) / w - .75)) * Math.min(h0, h1),
      ]),
      (x, _, z) => along(x, z) + 0.05,
      (x, _, z) => len - along(x, z) + 0.05,
    ]
    cuts.push({
      x0: Math.min(a.x, b.x) - w - 1,
      x1: Math.max(a.x, b.x) + w + 1,
      z0: Math.min(a.z, b.z) - w - 1,
      z1: Math.max(a.z, b.z) + w + 1,
      y0: Math.min(a.y, b.y) - 1,
      y1: Math.max(a.y, b.y) + TUBE_ROOF_M + 1,
      planes,
    })
  }
  return cuts
}

export function* cutTubeOpenings(
  g: BufferGeometry,
  lines: readonly RoadLine[],
  routeDist: (x: number, z: number, maxR: number) => number,
  groundY: (x: number, z: number) => number,
): Steps<(() => void) | undefined> {
  const cuts = lines.flatMap((line) => {
    for (let i = 0; i < line.profile.kind.length; i++) {
      if (line.profile.kind[i] === 'tunnel')
        return riderTubes(line, routeDist).flatMap((t) => sections(t, STRIP_HALF_M[line.cls] + TUBE_VERGE_M, groundY))
    }
    return []
  })
  if (!cuts.length || !g.index) return
  if (!g.boundingBox) g.computeBoundingBox()
  const box = g.boundingBox!
  const local = cuts.filter((c) => c.x0 <= box.max.x && c.z0 <= box.max.z && c.x1 >= box.min.x && c.z1 >= box.min.z)
  if (!local.length) return
  const p = Array.from(g.attributes.position.array)
  const n = p.length / 3
  const blends: Blend[] = []
  const indices: number[] = []
  const split = (a: number, b: number, t: number) => {
    if (t <= 0) return a
    if (t >= 1) return b
    const index = p.length / 3
    for (let k = 0; k < 3; k++) p.push(p[3 * a + k] * (1 - t) + p[3 * b + k] * t)
    blends.push({ a, b, t })
    return index
  }
  // Split a convex polygon by successive half spaces. Save the pieces
  // outside each plane and discard only the piece inside all the planes.
  const subtract = (poly: number[], planes: Plane[], out: number[][]) => {
    const dist = (f: Plane, i: number) => f(p[3 * i], p[3 * i + 1], p[3 * i + 2])
    if (planes.some((f) => poly.every((i) => dist(f, i) <= 0))) {
      out.push(poly)
      return
    }
    for (const f of planes) {
      const inside: number[] = [],
        outside: number[] = []
      let a = poly[poly.length - 1],
        da = dist(f, a)
      for (const b of poly) {
        const db = dist(f, b)
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
          const i = split(a, b, da / (da - db))
          inside.push(i)
          outside.push(i)
        }
        if (db >= 0) inside.push(b)
        if (db <= 0) outside.push(b)
        a = b
        da = db
      }
      if (outside.length >= 3) out.push(outside)
      if (inside.length < 3) break
      poly = inside
    }
  }
  let start = performance.now()
  const src = g.index.array
  for (let i = 0; i < src.length; i += 3) {
    if ((i & 255) === 0 && performance.now() - start > 2) {
      yield
      start = performance.now()
    }
    const a = 3 * src[i],
      b = 3 * src[i + 1],
      c = 3 * src[i + 2]
    const x0 = Math.min(p[a], p[b], p[c]),
      x1 = Math.max(p[a], p[b], p[c])
    const z0 = Math.min(p[a + 2], p[b + 2], p[c + 2]),
      z1 = Math.max(p[a + 2], p[b + 2], p[c + 2])
    const y0 = Math.min(p[a + 1], p[b + 1], p[c + 1]),
      y1 = Math.max(p[a + 1], p[b + 1], p[c + 1])
    let pieces: number[][] | undefined
    for (const cut of local) {
      if (x1 < cut.x0 || x0 > cut.x1 || z1 < cut.z0 || z0 > cut.z1 || y1 < cut.y0 || y0 > cut.y1) continue
      const next: number[][] = []
      for (const poly of pieces ?? [[src[i], src[i + 1], src[i + 2]]]) subtract(poly, cut.planes, next)
      pieces = next
      if (!pieces.length) break
    }
    if (!pieces) indices.push(src[i], src[i + 1], src[i + 2])
    else for (const poly of pieces) for (let j = 2; j < poly.length; j++) indices.push(poly[0], poly[j - 1], poly[j])
  }
  g.setIndex(indices)
  // Preserve all vertex channels, including normalised bytes and geomorph.
  const interpolate = ({ array, itemSize: size }: BufferAttribute) => {
    blends.forEach(({ a, b, t }, i) => {
      for (let k = 0; k < size; k++) array[(n + i) * size + k] = array[a * size + k] * (1 - t) + array[b * size + k] * t
    })
  }
  for (const [name, attr] of Object.entries(g.attributes)) {
    const ArrayType = attr.array.constructor as new (length: number) => typeof attr.array
    const dst = new BufferAttribute(new ArrayType((n + blends.length) * attr.itemSize), attr.itemSize, attr.normalized)
    dst.array.set(attr.array)
    interpolate(dst)
    g.setAttribute(name, dst)
  }
  return () => {
    interpolate(g.attributes.color as BufferAttribute)
    if (g.attributes.aStone) interpolate(g.attributes.aStone as BufferAttribute)
  }
}

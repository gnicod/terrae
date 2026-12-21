import { woodland, type GroveModel } from './regional-woodland'
import type { HouseZone } from '../shared/zones'
import type { Steps } from '../shared/steps'
import { GROUND_CODE as G } from '../shared/mvt-classes'
import { WC_SHRUB_CODE } from '../shared/landcover'
import { tangentAt, trackAt, type Track } from '../shared/route-track'

export interface GroveSite {
  x: number
  y: number
  z: number
  tx: number
  tz: number
  half: number
  river?: boolean
}

export interface Grove {
  x: number
  y: number
  z: number
  yaw: number
  scale: number
  shape: 'cypress' | 'olive' | 'fir' | 'deciduous' | 'scrub' | 'shingle'
  wallSlope?: number
  blossom?: string
  model?: GroveModel
  leaf: string
}

export function* trackSites(track: Track, stations: Iterable<number>): IterableIterator<GroveSite> {
  for (const s of stations) {
    const p = trackAt(track, s)
    const [tx, tz] = tangentAt(track, s)
    yield { x: p.x, y: p.y, z: p.z, tx, tz, half: 3.6 }
  }
}

/** Sample a river in metres so sparse and dense OSM ways get the same bank.
 * A site carries the water level and width, never the height of the rocks. */
export function* bankSites(runs: ReadonlyArray<{ x: ArrayLike<number>; z: ArrayLike<number>; level: ArrayLike<number>; half: ArrayLike<number> }>): IterableIterator<GroveSite> {
  for (const r of runs) {
    let next = 7
    for (let i = 1; i < r.x.length; i++) {
      const dx = r.x[i] - r.x[i - 1]
      const dz = r.z[i] - r.z[i - 1]
      const len = Math.hypot(dx, dz)
      if (!(len > 0) || !Number.isFinite(len)) continue
      while (next < len) {
        const f = next / len
        const half = r.half[i - 1] + f * (r.half[i] - r.half[i - 1])
        const y = r.level[i - 1] + f * (r.level[i] - r.level[i - 1])
        if (half >= 2 && Number.isFinite(y)) yield { x: r.x[i - 1] + f * dx, z: r.z[i - 1] + f * dz, y,
          half, tx: dx / len, tz: dz / len, river: true }
        next += 17
      }
      next -= len
    }
  }
}

interface GroveContext {
  baseAlt: number
  owns(x: number, z: number): boolean
  ground(x: number, z: number): number
  height(x: number, z: number): number
  zone(x: number, z: number, y: number): HouseZone
  clear(x: number, y: number, z: number): boolean
  keepLow?(x: number, z: number): boolean
  place(g: Grove): void
}

// A pair of low wall panels replacing two shrub slots. Keep both ends
// on mapped residential land and follow the chord of the actual slope.
// A complete panel, including the cap, fits in the 2.1 m grove clearance.
function gardenWall(p: GroveSite, o: GroveContext, side: number, dist: number): boolean {
  const x = p.x - p.tz * dist * side
  const z = p.z + p.tx * dist * side
  if (!o.owns(x, z) || o.ground(x, z) !== G.residential) return false
  const y = o.height(x, z)
  if (!Number.isFinite(y) || Math.abs(y - p.y) > 2.5) return false
  const zone = o.zone(x, z, y)
  const pale = zone === 'franche-comte' || zone === 'alpine-chalet' || zone === 'alpine-valley'
  const warm = zone === 'provence' || zone === 'spain-med' || zone === 'lombardy' || zone === 'pyrenees'
  if (!pale && !warm && zone !== 'british-isles' && zone !== 'normandy' && zone !== 'brittany') return false
  const stone = pale ? '#c1af91' : warm ? '#b49572' : '#908879'
  const end = 3.64
  const points: Array<{ x: number; y: number; z: number }> = []
  for (const d of [-end, -end / 2, 0, end / 2, end]) {
    const px = x + d * p.tx, pz = z + d * p.tz
    if (!o.owns(px, pz) || o.ground(px, pz) !== G.residential) return false
    const h = o.height(px, pz)
    if (!Number.isFinite(h) || Math.abs(h - y) > .62) return false
    points.push({ x: px, y: h, z: pz })
  }
  for (const i of [1, 3]) {
    const a = points[i - 1], m = points[i], b = points[i + 1]
    if (Math.abs(m.y - (a.y + b.y) * .5) > .14 || Math.abs(b.y - a.y) > .62) return false
  }
  if (![1, 3].every(i => o.clear(points[i].x, points[i].y, points[i].z))) return false
  for (const i of [1, 3]) {
    const a = points[i - 1], m = points[i], b = points[i + 1]
    o.place({ x: m.x, y: (a.y + b.y) * .5, z: m.z, shape: 'scrub', leaf: stone,
      scale: end / 4.04, yaw: Math.atan2(-p.tz, p.tx), wallSlope: (b.y - a.y) / end })
  }
  return true
}

// Tiny mixed groups under the larger forest canopy and along garden boundaries.
// Independent seeds leave the rest of the road unchanged when one site is blocked.
export function* roadsideGroves(sites: Iterable<GroveSite>, o: GroveContext, limit: number): Steps<number> {
  let n = 0
  let work = 0
  for (const p of sites) {
    if (n >= limit) break
    if (++work % 8 === 0) yield
    let seed = Math.imul(Math.round(p.x * 2), 73856093) ^ Math.imul(Math.round(p.z * 2), 19349663)
    const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const side = rand() < .5 ? 1 : -1
    const distance = p.half + (p.river ? 3.6 + rand() * 1.2 : 3.3 + rand() * 3.8)
    if (!p.river && n + 2 <= limit && (seed & 255) < 126 &&
      gardenWall(p, o, side, p.half + 3.35 + (distance - p.half - 3.3) * .34)) {
      n += 2
      continue
    }
    for (let j = 0; j < 3 && n < limit; j++) {
      const along = (j === 0 ? 0 : j === 1 ? -2.6 : 3.1) + rand() * 1.6
      const d = (distance + rand() * 1.8 - .9) * side
      const x = p.x - p.tz * d + p.tx * along
      const z = p.z + p.tx * d + p.tz * along
      const yaw = rand() * Math.PI * 2
      const scale = .72 + .4 * rand()
      const key = rand()
      if (!o.owns(x, z)) continue
      const code = o.ground(x, z)
      if (p.river) {
        // Only on exposed banks, outside the water, road and building masks.
        if (code !== G.none && code !== G.grass && code !== G.wood && code !== G.rock && code !== G.sand && code !== WC_SHRUB_CODE) continue
        const y = o.height(x, z)
        if (!Number.isFinite(y) || y < p.y || y > p.y + 3.5 || !o.clear(x, y, z)) continue
        const bush = j === 1 && (code === G.grass || code === G.wood || code === WC_SHRUB_CODE) && y + o.baseAlt < 1900
        o.place({ x, y, z, yaw, scale, shape: bush ? 'scrub' : 'shingle',
          leaf: bush ? (y - p.y < .8 ? '#55735a' : '#838b54')
            : y - p.y < .66 ? '#6d716d' : key < .5 ? '#988e80' : '#ada697' })
        n++
        continue
      }
      const garden = code === G.residential
      if (!garden && code !== G.grass && code !== G.wood && code !== WC_SHRUB_CODE) continue
      const y = o.height(x, z)
      const alt = y + o.baseAlt
      if (!Number.isFinite(y) || Math.abs(y - p.y) > 4 || alt > 2050 || !o.clear(x, y, z)) continue
      const zone = o.zone(x, z, y)
      const med = zone === 'spain-med' || zone === 'provence' || zone === 'mediterranean-east' || zone === 'lombardy'
      const alpine = zone === 'alpine-chalet' || zone === 'alpine-valley' || zone === 'franche-comte' || zone === 'pyrenees'
      const dry = zone === 'outback' || zone === 'na-southwest' || zone === 'sahara-mud' || zone === 'arabia' || zone === 'maghreb'
      const tall = zone !== 'arctic' && !dry && code !== WC_SHRUB_CODE && alt < 1850 && (j === 0 || (garden && j === 2 && key < .46)) && !o.keepLow?.(x, z)
      const shape = !tall ? 'scrub' : med ? (key < .46 ? 'cypress' : 'olive') : alpine ? 'fir' : 'deciduous'
      // Reuse the prebuilt world's canopy on forest roads and in existing
      // garden fir slots. The grove variants fit the 32-triangle ledger.
      if (shape === 'fir' && (garden || code === G.wood)) {
        const tree = woodland(zone, alt, key)
        if (tree?.shape === 'silver-fir-verge' || tree?.shape === 'wind-larch-verge') {
          const model = tree.shape === 'silver-fir-verge' ? 'silver-fir-grove' : 'wind-larch-grove'
          o.place({ x, y, z, yaw, shape, model, scale: tree.scale * (.63 + scale * .32), leaf: tree.ink })
          n++
          continue
        }
      }
      if (shape === 'scrub' && !dry && alt < 1700 && (garden || code === G.grass) && key < .82) {
        const blossom = med ? (key < .4 ? '#b495bc' : '#f1da9a')
          : key < .29 ? '#edc44a' : key < .56 ? '#e9e3be' : '#d27b75'
        o.place({ x, y, z, yaw, shape, blossom, leaf: med ? '#6d7846' : '#657c3c', scale: scale * (garden ? 1.12 : .73) })
        n++
        continue
      }
      const leaf = dry ? '#998755' : shape === 'cypress' ? '#405d43' : shape === 'fir' ? '#38614e'
        : med ? (key < .5 ? '#87965e' : '#687f4c') : (key < .5 ? '#789447' : '#577946')
      o.place({ x, y, z, yaw, scale, shape, leaf })
      n++
    }
  }
  return n
}

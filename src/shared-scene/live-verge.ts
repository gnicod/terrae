import { WC_SHRUB_CODE, WC_BARE_CODE } from '../shared/landcover'
import { GROUND_CODE as G } from '../shared/mvt-classes'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import type { HouseZone } from '../shared/zones'
import { bareVentoux } from '../shared/trees'
import { biomeAt } from '../shared/biome'
import { regionalBiome } from '../shared/regional-biomes'
import { barleyRows, fieldRun, ruralScene, streetScene, type WaysideModel } from './wayside'
import type { MeadowSite } from './meadow'
import type { Steps } from '../shared/steps'
import { woodland, type WoodlandShape } from './regional-woodland'

export type VergeShape = WoodlandShape | 'wildflowers' | 'meadow' | 'heath' | 'boulder' | 'scree' | 'tuft' | 'basalt' | 'gorse' | 'margallo' | 'dwarf-pine' | 'gneiss' | 'thyme' | 'spinifex' | 'ironstone' | 'saltbush' | 'aa-lava' | 'retama' | 'tajinaste'
export interface VergePlant {
  shape: VergeShape
  ink: string
  x: number
  y: number
  z: number
  yaw: number
  scale: number
}

type Look = readonly [VergeShape, string, string, string]
const krummholz: Look = ['dwarf-pine', '#496347', '#73814f', '#dfc886']
const moraine: Look = ['gneiss', '#999397', '#97895e', '#e4dfcd']
const alpine: Look = ['scree', '#b6afa2', '#868644', '#e9e9d8']
const scrub: Look = ['heath', '#758043', '#9c934f', '#e9b86a']
const catalan: Look = ['margallo', '#727c45', '#86864c', '#d2a460']
const lavender: Look = ['thyme', '#89709a', '#a8a15b', '#9281b2']
const garrigue: Look = ['garrigue-far', '#697343', '#96874e', '#e7d19c']
const limestone: Look = ['scree', '#c4b8a6', '#a29987', '#d2cabc']
const pasture: Look = ['heath', '#647c41', '#849746', '#f4e3b2']
const moor: Look = ['gorse', '#777440', '#8e914e', '#ac7999']
const hummock: Look = ['spinifex', '#c69943', '#7a813f', '#b55234']
const gibber: Look = ['ironstone', '#b55234', '#bf9949', '#858548']
const ochre: Look = ['boulder', '#af7047', '#ae8a4c', '#d2ad54']

/** Only dress mapped natural surfaces. Never infer a field or hillside
 * in a data gap, courtyard, garden, village, river or glacier. */
export function vergeLook(zone: HouseZone, altitude: number, ground: number, volcanic: boolean): Look | null {
  if (zone === 'outback') {
    if (ground === WC_SHRUB_CODE || ground === G.grass || ground === G.sand) return hummock
    if (ground === WC_BARE_CODE || ground === G.rock && !volcanic) return gibber
  }
  const mountain = zone === 'alpine-chalet' || zone === 'alpine-valley' || zone === 'pyrenees'
  if (ground === WC_SHRUB_CODE) {
    if (mountain && altitude > 950 && altitude < 2150) return krummholz
    if (zone === 'franche-comte' && altitude < 1650) return pasture
    if (zone === 'british-isles') return moor
    if ((zone === 'provence' || zone === 'spain-med') && altitude < 1450) return garrigue
    return null
  }
  if (!volcanic && (ground === WC_BARE_CODE || ground === G.rock)) {
    if (mountain && altitude >= 1550) return moraine
    if (zone === 'provence' && altitude >= 1200) return limestone
  }
  if (ground !== G.grass && ground !== G.farmland && ground !== G.rock && ground !== G.wood && ground !== G.sand) return null
  if (zone === 'alpine-chalet' || zone === 'alpine-valley') {
    if (ground === G.rock && !volcanic) return moraine
    if (ground === G.wood && altitude > 950 && altitude < 2150) return krummholz
    if (ground === G.grass && altitude > 1100 && altitude < 1720) return krummholz
    if (ground === G.grass && altitude > 1970) return moraine
  }
  if (ground === G.rock) return volcanic ? ['basalt', '#594b47', '#836537', '#ca8047']
    : ['scree', zone === 'provence' || zone === 'spain-med' ? '#b79b72' : '#afa793', '#958c59', '#c4aa65']
  if (ground === G.sand) return ['tuft', '#ac955e', '#ad9f65', '#c9ab7d']
  if (ground === G.wood) return ['heath', '#445e36', '#5c743f', '#b9c792']
  if (altitude > 1550 || zone === 'alpine-chalet') return alpine
  if (zone === 'provence') return lavender
  if (zone === 'spain-med' && altitude < 600 && ground === G.grass) return catalan
  if (['spain-med', 'castile', 'mediterranean-east', 'maghreb'].includes(zone)) return scrub
  if (zone === 'british-isles') return moor
  if (['outback', 'na-southwest', 'sahara-mud', 'arabia'].includes(zone)) return ochre
  return pasture
}

interface VergeInput {
  track: Track
  stations: Iterable<number>
  ground: (x: number, z: number) => number
  height: (x: number, z: number) => number
  owns: (x: number, z: number) => boolean
  clear: (x: number, y: number, z: number, heightM: number) => boolean
  zone: (x: number, z: number, y: number) => HouseZone
  toLngLat?: (x: number, z: number) => [number, number]
  tenerife?: (x: number, z: number) => boolean
  volcanic: (x: number, z: number) => boolean
  place: (plant: VergePlant) => void
  limit: number
  meadow?: MeadowSite[]
}

// Each 36 m station has an independent seed so an omitted patch does
// not reshuffle later ones or the cell's original animal placements.
export function* plantVerge(o: VergeInput): Steps<number> {
  let n = 0
  let work = 0
  for (const s of o.stations) {
    if (o.meadow) {
      // A separate seed and budget keep the Blender plants and wildlife
      // identical, even when the cell only owns one side of the bend.
      yield
      sowBank(o, s, o.meadow)
      yield
      sowWayside(o, s, o.meadow)
    }
    if (n >= o.limit) {
      if (!o.meadow) break
      continue
    }
    if (++work % 12 === 0) yield
    const p = trackAt(o.track, s)
    const [tx, tz] = tangentAt(o.track, s)
    let seed = Math.imul(Math.round(s) + 71, 0x45d9f3b)
    const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const side = rand() < 0.5 ? 1 : -1
    const off = 7.4 + rand() * 4.2
    for (let j = 0; j < 4 && n < o.limit; j++) {
      const along = j * 2.5 - 4.5 + rand()
      const d = side * (off + rand() * 2.3 - 1.15)
      const x = p.x + tx * along - tz * d
      const z = p.z + tz * along + tx * d
      const yaw = rand() * 6.28
      const scale = 0.68 + rand() * 0.48
      if (!o.owns(x, z)) continue
      const code = o.ground(x, z)
      if (!code || code === G.residential || (code >= G.ice && code !== WC_SHRUB_CODE && code !== WC_BARE_CODE)) continue
      const y = o.height(x, z)
      const rock = code === G.rock || code === WC_BARE_CODE
      if (!Number.isFinite(y) || y < p.y - 3 || y > p.y + (rock ? 5 : 3)) continue
      const zone = o.zone(x, z, y)
      const model = code === G.wood && j === 0 ? woodland(zone, y + o.track.baseAlt, yaw / 6.28) : null
      if (!o.clear(x, y, z, model ? 6.8 : 2)) continue
      if (model) {
        o.place({ ...model, x, y, z, yaw, scale: model.scale * (.65 + scale * .3) })
        n++
        continue
      }
      if (y + o.track.baseAlt > 1740 && o.tenerife?.(x, z) &&
        (code === G.grass || code === G.rock || code === G.sand || code === WC_SHRUB_CODE || code === WC_BARE_CODE)) {
        const shape = j === 0 || j === 3 && rand() < .6 ? 'aa-lava' : j === 1 && rand() < .4 ? 'tajinaste' : 'retama'
        o.place({ shape, ink: '#ffffff', x, y, z, yaw, scale })
        n++
        continue
      }
      const look = vergeLook(zone, y + o.track.baseAlt, code, rock && o.volcanic(x, z))
      if (!look) continue
      if (rock && (look === moraine || look === limestone)) {
        // A broken fan of rubble with one large stone and smaller fragments.
        // Derive size from the existing sample so tile boundaries stay deterministic.
        const size = j === 0 ? 1 : .24 + yaw * .066
        o.place({ shape: look[0], ink: look[j === 0 ? 1 : j === 1 ? 2 : 3], x, y, z, yaw, scale: scale * size })
        n++
        continue
      }
      if (look === garrigue && j === 2) {
        o.place({ shape: 'thyme', ink: lavender[1], x, y, z, yaw, scale: scale * .78 })
        n++
        continue
      }
      if (look === hummock || look === gibber) {
        const bare = look === gibber
        const shape = j === 0 ? look[0] : j === 3 && !bare ? 'saltbush' : 'spinifex'
        const ink = look[shape === look[0] ? 1 : 2]
        o.place({ shape, ink, x, y, z, yaw, scale: bare ? scale * .77 : scale })
        n++
        continue
      }
      const blooms = j === 2 && code === G.grass && look !== ochre && y + o.track.baseAlt < 2350
      const shape = j === 0 || (look === moraine && j === 3) ? look[0] : blooms ? 'wildflowers' : code === G.grass ? 'meadow' : 'tuft'
      const ink = look[shape === look[0] ? 1 : blooms ? 3 : 2]
      o.place({ shape, ink, x, y, z, yaw, scale })
      n++
    }
  }
  return n
}

function sowBank(o: VergeInput, station: number, sites: MeadowSite[]) {
  let seed = Math.imul(Math.round(station) + 733, 0x45d9f3b)
  const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  for (const side of [-1, 1]) {
    const start = station + rand() * 18
    const off = 6.1 + rand() * 1.65
    const tone = rand()
    for (let j = 0; j < 8; j++) {
      const s = start + j * 2.16 + rand() * 1.05
      const d = side * (off + rand() * 1.72)
      const bloom = rand() < .61
      if (s >= o.track.total) continue
      const p = trackAt(o.track, s)
      const [tx, tz] = tangentAt(o.track, s)
      const x = p.x - tz * d, z = p.z + tx * d
      if (!o.owns(x, z)) continue
      const code = o.ground(x, z)
      if (code !== G.grass && code !== G.farmland) continue
      const y = o.height(x, z)
      const alt = y + o.track.baseAlt
      if (!Number.isFinite(y) || Math.abs(y - p.y) > 2.4 || alt > 2420) continue
      const zone = o.zone(x, z, y)
      const look = vergeLook(zone, alt, code, false)
      if (!look || look === hummock || look === ochre || o.tenerife?.(x, z) && alt > 1740) continue
      if (!o.clear(x, y, z, 1)) continue
      const petals = alt > 1450 ? (tone < .5 ? '#a4a4ef' : '#ffebad')
        : zone === 'provence' ? '#be9ddd' : zone === 'spain-med' ? '#ef7959'
        : tone < .32 ? '#ffcb59' : tone < .58 ? '#c39ade' : '#fff3cc'
      sites.push({ x, y, z, petals: bloom ? petals : '' })
    }
  }
}

/** Larger props need a level footprint. Retain the same building, water,
 * road and track ownership rules as the live verge, even on side roads. */
function sowWayside(o: VergeInput, s: number, sites: MeadowSite[]) {
  const p = trackAt(o.track, s)
  const [tx, tz] = tangentAt(o.track, s)
  const hash = Math.imul(Math.round(s) + 647, 0x45d9f3b) >>> 0
  for (const side of [-1, 1]) {
    const d = side * (7.2 + ((hash >> 12) & 7) * .28)
    const x = p.x - tz * d, z = p.z + tx * d
    if (!o.owns(x, z)) continue
    const code = o.ground(x, z)
    const farm = code === G.farmland
    const wood = code === G.wood
    const town = code === G.residential
    const rock = code === G.rock || code === WC_BARE_CODE
    const detail = o.toLngLat && !town && (hash >>> 12) % 6 === 1 && side === ((hash >>> 14) & 1 ? 1 : -1)
    const standard = farm || wood || town || code === G.grass && hash % 11 === 0
    if (!standard && !(detail && (code === G.grass || rock || code === WC_SHRUB_CODE))) continue
    if (!wood && !farm && side !== ((hash >>> 14) & 1 ? 1 : -1)) continue
    const y = o.height(x, z)
    const alt = y + o.track.baseAlt
    if (!Number.isFinite(y) || Math.abs(y - p.y) > 2.4 || alt > 4850) continue
    if (alt > 1600 && o.toLngLat && bareVentoux(...o.toLngLat(x, z), alt)) continue
    const zone = o.zone(x, z, y)
    let local: WaysideModel | null = null
    if (detail && o.toLngLat) {
      const [lng, lat] = o.toLngLat(x, z)
      const id = regionalBiome(biomeAt(lng, lat, alt).country, lng, lat, alt)
      const cover = farm ? 'farm' : wood ? 'wood' : rock ? 'rock' : code === G.grass ? 'grass' : 'scrub'
      local = ruralScene(id ?? zone, cover, alt)
    }
    if (!local && (!standard || alt > 2140 || ['outback', 'sahara-mud', 'arctic', 'arabia', 'maghreb'].includes(zone))) continue
    if (o.tenerife?.(x, z) && alt > 1650) continue
    const yaw = Math.atan2(-tz, tx) + (side > 0 ? Math.PI : 0)
    const height = (a: number, b: number) => {
      if (!o.owns(a, b) || o.ground(a, b) !== code) return null
      const h = o.height(a, b)
      if (!Number.isFinite(h) || Math.abs(h - y) > 1 || !o.clear(a, h, b, town ? 2.8 : 2.4)) return null
      for (const sign of [-1, 1]) {
        for (const [u, v] of [[a + sign * 1.4, b], [a, b + sign * 1.4]]) {
          if (o.ground(u, v) !== code || !(Math.abs(o.height(u, v) - h) < (wood ? .23 : .13))) return null
        }
      }
      return h
    }
    if (local) {
      if (height(x, z) !== null) sites.push({ x, y, z, model: local, yaw, petals: '' })
      continue
    }
    const model: WaysideModel = farm ? 'tractor' : wood ? 'copse' : town ? streetScene(hash, zone) : 'rest-stop'
    if (farm) {
      if (hash % 7 === 0 && side === ((hash >>> 10) & 1 ? 1 : -1)) {
        const a = x - tz * side * 12, b = z + tx * side * 12
        const h = height(a, b)
        if (h !== null) sites.push({ x: a, y: h, z: b, model, yaw, petals: '', travel: fieldRun(a, b, h, yaw, height) })
      }
      // The rows run along the road and advance away from its shoulder.
      barleyRows(sites, x - tz * side * 4, z + tx * side * 4, yaw + Math.PI, height)
    } else if (height(x, z) !== null && (!town || (hash >>> 7) % 3 !== 0)) {
      const travel = model === 'cafe' || model === 'trattoria' || code === G.grass && (hash >>> 9) % 2 === 0 ? fieldRun(x, z, y, yaw, height) : 0
      sites.push({ x, y, z, model: code === G.grass && travel ? 'hare' : model, yaw, travel, petals: '' })
    }
  }
}

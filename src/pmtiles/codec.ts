// ride-world-v1 z13 payload, regional roads and roadside details. Positions
// are signed microdegrees. OSM ids must stay safe integers beyond 32 bits.
import type { RoadsTile as RoadsGraph } from '../engine/roads-source.js'

type Point = [number, number]
export interface Detail {
  id: string
  k: string
  p?: Point
  l?: Point[]
  t?: Record<string, string>
}
interface Reference {
  tile: number
  road: boolean
  id: number
}
export interface PackedTile {
  graph: RoadsGraph
  details: Map<number, Detail>
  refs: Reference[]
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid regional tile')
}

export function decodeTile(data: ArrayBuffer | Uint8Array, x: number, y: number): PackedTile {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data)
  check(b[0] === 82 && b[1] === 80 && b[2] === 1)
  let pos = 3
  const uint = () => {
    let v = 0
    for (let factor = 1; factor <= Number.MAX_SAFE_INTEGER; factor *= 128) {
      check(pos < b.length)
      const part = b[pos++]
      v += (part & 127) * factor
      check(Number.isSafeInteger(v))
      if (part < 128) return v
    }
    throw new Error('Invalid varint')
  }
  const count = () => {
    const n = uint()
    check(n <= b.length - pos && n <= 2_000_000)
    return n
  }
  const deltas = (length: number) => {
    let last = 0
    return Array.from({ length }, () => {
      const v = uint()
      last += v % 2 ? -(v + 1) / 2 : v / 2
      check(Number.isSafeInteger(last))
      return last
    })
  }
  const ids = deltas(count())
  const lng = deltas(ids.length),
    lat = deltas(ids.length)
  const c = ids.flatMap((id, i) => {
    check(id > 0 && Math.abs(lng[i]) <= 180e6 && Math.abs(lat[i]) <= 90e6)
    return [lng[i], lat[i]]
  })
  let next = 0
  const paths = deltas(count()).map((id) => {
    const length = count()
    check(id > 0 && length >= 2)
    const n = Array.from({ length }, () => {
      const index = next - uint()
      check(index >= 0 && index < ids.length)
      if (index === next) next++
      return index
    })
    return { id, n }
  })
  check(next === ids.length)
  const keys = deltas(count())
  let points = 0
  const lengths = keys.map(() => {
    const len = count()
    points += len || 1
    return len
  })
  check(points * 2 <= b.length - pos)
  const xs = deltas(points),
    ys = deltas(points)
  const refs = Array.from({ length: count() }, () => {
    const kind = uint(),
      id = uint()
    check(kind < 2 * 8192 ** 2 && id > 0)
    return { tile: Math.floor(kind / 2), road: kind % 2 === 0, id }
  })
  const [roads, attrs] = JSON.parse(new TextDecoder().decode(b.subarray(pos)))
  check(Array.isArray(roads) && roads.length === paths.length && Array.isArray(attrs) && attrs.length === keys.length)
  const ways = paths.map(({ id, n }, i) => {
    check(typeof roads[i]?.k === 'string')
    return { ...roads[i], id, n }
  })
  const details = new Map<number, Detail>()
  let at = 0
  for (const [i, key] of keys.entries()) {
    const [k, t] = attrs[i]
    check(typeof k === 'string' && key > 0)
    const id = (key % 2 ? 'w' : 'n') + Math.floor(key / 2)
    const p = Array.from({ length: lengths[i] || 1 }, (): Point => {
      check(Math.abs(xs[at]) <= 180e6 && Math.abs(ys[at]) <= 90e6)
      return [xs[at] / 1e6, ys[at++] / 1e6]
    })
    // A crossing can also be another mapped feature at the same OSM node.
    details.set(k === 'crossing' ? -key : key, { id, k, ...(t ? { t } : {}), ...(lengths[i] ? { l: p } : { p: p[0] }) })
  }
  return { graph: { z: 13, x, y, ids, c, ways }, details, refs }
}

/** Resolve one hop only. Referenced geometry is always stored in its home
 * tile, never in another region or in a chain of neighbouring tiles. */
export async function expandTile(tile: PackedTile, read: (key: number) => Promise<PackedTile | undefined>) {
  const { graph, refs } = tile
  const homes = new Map<number, PackedTile>()
  const keys = [...new Set(refs.map((r) => r.tile))]
  for (let i = 0; i < keys.length; i += 4) {
    await Promise.all(
      keys.slice(i, i + 4).map(async (key) => {
        const home = await read(key)
        check(home)
        homes.set(key, home)
      }),
    )
  }
  const details = [...tile.details.values()]
  const ids = graph.ids.slice(),
    c = graph.c.slice(),
    ways = graph.ways.slice()
  const byId = new Map(ids.map((id, i) => [id, i]))
  for (const ref of refs) {
    const home = homes.get(ref.tile)!
    if (!ref.road) {
      const detail = home.details.get(ref.id)
      check(detail)
      details.push(detail)
      continue
    }
    const way = home.graph.ways.find((w) => w.id === ref.id)
    check(way)
    const n = way.n.map((index) => {
      const id = home.graph.ids[index]
      const known = byId.get(id)
      if (known !== undefined) return known
      const result = ids.length
      byId.set(id, result)
      ids.push(id)
      c.push(home.graph.c[index * 2], home.graph.c[index * 2 + 1])
      return result
    })
    ways.push({ ...way, n })
  }
  const elements = details
    .filter((d) => d.k === 'crossing')
    .map((d) => ({
      type: 'node',
      id: Number(d.id.slice(1)),
      lon: d.p![0],
      lat: d.p![1],
      tags: d.t ?? {},
    }))
  return { graph: { ...graph, ids, c, ways }, features: details.filter((d) => d.k !== 'crossing'), elements }
}

// World v2 roundabout islands (job J13b, junctions perfect): the island of every hole of a ring, into the road buffers.
//
// The ring is one level surface (road-profile `rb`); a raised island is its outline (roundabouts.ts: the hole inset by the strip,
// or the largest disc clear of every strip) as a cap at kerb height, a pale kerb band round its edge, and a skirt below the kerb
// so the ground never shows between the island and the ring (or the ring over a dip). A mini island is a low painted dome on the
// ring's surface (a mini roundabout a car crosses). Same material and attributes as the road strips (aRoad.z = -1: no lane
// markings), so it costs no draw call.
import * as THREE from 'three'
import type { Island, Ring } from '../v2/roundabouts'
import { SURFACE_ID } from '../shared/surface'
import type { RoadMeshBounds, StripBuf } from './cell-road-mesh'

const GRASS = new THREE.Color('#6f8a4c')
const PAVED = new THREE.Color('#a9a498')
const KERB = new THREE.Color('#bdb9ae')
const OLD_KERB = new THREE.Color('#a69f8e')
const MOSS = new THREE.Color('#7f8950')
const WALL = new THREE.Color('#8f8b80')
const PAINT = new THREE.Color('#d8d6cf')
/** Island surface above the ring surface (kerb height 12 cm over the crown), metres */
export const ISLAND_RISE_M = 0.17
/** Mini dome: rim and top above the ring surface, metres */
export const MINI_RIM_M = 0.06
export const MINI_TOP_M = 0.12
const SKIRT_M = 1.6
/** Islands smaller than this (equivalent radius) are paved, bigger ones grass */
const GRASS_MIN_R = 3

/** The islands of one ring into the buffers (an island whose centroid is outside the cell's bounds belongs to the neighbour) */
export function addIsland(buf: StripBuf, ring: Ring, b: RoadMeshBounds): number {
  let n = 0
  for (const isl of ring.islands) {
    if (isl.x < b.minX || isl.x >= b.maxX || isl.z < b.minZ || isl.z >= b.maxZ) continue
    if (isl.kind === 'mini') addMini(buf, isl)
    else addRaised(buf, isl)
    n++
  }
  return n
}

function vertFn(buf: StripBuf) {
  return (x: number, y: number, z: number, c: THREE.Color): number => {
    const k = buf.p.length / 3
    buf.p.push(x, y, z)
    buf.c.push(c.r, c.g, c.b)
    buf.r.push(0, 0, -1)
    buf.sf.push(SURFACE_ID.asphalt)
    return k
  }
}

/** Triangles of a simple polygon (x, z pairs) */
function triangulate(p: readonly number[]): number[][] {
  const contour: THREE.Vector2[] = []
  for (let i = 0; i < p.length; i += 2) contour.push(new THREE.Vector2(p[i], p[i + 1]))
  return THREE.ShapeUtils.triangulateShape(contour, [])
}

function addRaised(buf: StripBuf, isl: Island): void {
  const vert = vertFn(buf)
  const yTop = isl.y + ISLAND_RISE_M
  const cap = isl.r >= GRASS_MIN_R ? GRASS : PAVED
  const n = isl.outer.length / 2
  const capV: number[] = []
  const kerbIn: number[] = []
  const kerbOut: number[] = []
  const wallTop: number[] = []
  const wallBot: number[] = []
  const band = isl.inner.some((v, i) => v !== isl.outer[i])
  for (let i = 0; i < n; i++) {
    const ix = isl.inner[2 * i]
    const iz = isl.inner[2 * i + 1]
    const ox = isl.outer[2 * i]
    const oz = isl.outer[2 * i + 1]
    const sunWorn = (Math.floor((ix + iz) * .76) & 3) === 0
    capV.push(vert(ix, yTop, iz, sunWorn && cap === GRASS ? MOSS : cap))
    if (band) {
      kerbIn.push(vert(ix, yTop, iz, sunWorn ? OLD_KERB : KERB))
      kerbOut.push(vert(ox, yTop, oz, KERB))
    }
    wallTop.push(vert(ox, yTop, oz, WALL))
    wallBot.push(vert(ox, isl.y - SKIRT_M, oz, WALL))
  }
  // Cap (orient() in the mesh builder turns the flat ones face up)
  for (const [a, b2, c] of triangulate(isl.inner)) buf.i.push(capV[a], capV[b2], capV[c])
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    if (band) buf.i.push(kerbIn[i], kerbOut[i], kerbIn[j], kerbIn[j], kerbOut[i], kerbOut[j])
    // Wall: vertical, drawn from both sides (orient() leaves vertical faces alone)
    buf.i.push(wallTop[i], wallBot[i], wallTop[j], wallTop[j], wallBot[i], wallBot[j])
    buf.i.push(wallTop[i], wallTop[j], wallBot[i], wallTop[j], wallBot[j], wallBot[i])
  }
}

function addMini(buf: StripBuf, isl: Island): void {
  const vert = vertFn(buf)
  const n = isl.outer.length / 2
  const top = vert(isl.x, isl.y + MINI_TOP_M, isl.z, PAINT)
  const rim: number[] = []
  const mid: number[] = []
  for (let i = 0; i < n; i++) {
    const ox = isl.outer[2 * i]
    const oz = isl.outer[2 * i + 1]
    rim.push(vert(ox, isl.y + MINI_RIM_M, oz, PAINT))
    // Half way in, most of the rise: a dome, not a cone
    mid.push(vert((ox + isl.x) / 2, isl.y + MINI_RIM_M + (MINI_TOP_M - MINI_RIM_M) * 0.75, (oz + isl.z) / 2, PAINT))
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    buf.i.push(top, mid[i], mid[j])
    buf.i.push(mid[i], rim[i], mid[j], mid[j], rim[i], rim[j])
  }
}

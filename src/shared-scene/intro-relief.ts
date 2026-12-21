// The opening's preview relief (intro-scene.ts): the real mountains of the route's region in the
// first second, before any chunk is built. A few z10 terrain-RGB tiles through the world's own
// tile store (cache and worker decode included), one coarse mesh with the hillshade, an
// elevation-and-slope colour ramp and the season's snow line baked into its vertex colours; the
// scene's fog gives it the real sky's aerial perspective. It sits a little under the real ground,
// so the chunks rise up through it and it fills around their edges; the swoop fades it out.

import * as THREE from 'three'
import { tileFor, type TileId } from '../engine/tile-math'
import type { LocalProjection } from '../shared/projection'
import type { Season } from './gouache'
import type { TileStore } from './tile-store'

/** What the preview needs of a tile source: v1's TileStore, or v2's far DEM behind a small adapter */
export type ReliefTiles = Pick<TileStore, 'ensure' | 'coarseDem' | 'release'>

/** The preview's tiles: z10 (~100 m a pixel at 45° N), at most this many */
const PREVIEW_ZOOM = 10
const MAX_TILES = 9
/** Vertices per side */
const GRID = 192
/** Under the real ground: the chunks come up through it */
const SINK_M = 14
/** The tile store's user id for the preview's tiles (chunks are 0..n, the far layer -1) */
const PREVIEW_USER = -7

/**
 * The place's own colours at a point, when the world knows them: the biome's grass low and high,
 * its forest, its rock, its snow line (metres above sea level) and the WorldCover class there (0
 * unknown or not loaded yet)
 */
export interface ReliefTint {
  low: string
  high: string
  forest: string
  rock: string
  snowLineM: number
  cover: number
}

export interface IntroRelief {
  mesh: THREE.Mesh
  setOpacity(o: number): void
  dispose(): void
}

/** The snow line by season, metres (a rough Alpine figure, enough for a preview) */
const SNOWLINE: Record<Season, number> = { winter: 1200, spring: 1900, summer: 2900, autumn: 2500 }

/** Hex colours parsed once */
const parsed = new Map<string, THREE.Color>()
const pc = (hex: string): THREE.Color => {
  let c = parsed.get(hex)
  if (!c) parsed.set(hex, (c = new THREE.Color(hex)))
  return c
}

/** WorldCover classes the grass colour leans toward (trees, shrubs and bare rock come from the place's own colours) */
const COVER: Record<number, { c: THREE.Color; k: number }> = {
  30: { c: new THREE.Color('#8fae5c'), k: 0.15 },
  40: { c: new THREE.Color('#c8b66f'), k: 0.3 },
  50: { c: new THREE.Color('#a29a8e'), k: 0.7 },
  70: { c: new THREE.Color('#f3f5f8'), k: 1 },
  80: { c: new THREE.Color('#3f6f93'), k: 0.85 },
  90: { c: new THREE.Color('#5e7a5a'), k: 0.4 },
  95: { c: new THREE.Color('#3f5f45'), k: 0.5 },
  100: { c: new THREE.Color('#8a8f6a'), k: 0.4 },
}

const C = {
  low: new THREE.Color('#6f9a55'),
  high: new THREE.Color('#7f9461'),
  alpine: new THREE.Color('#9a9a7c'),
  rock: new THREE.Color('#a39f98'),
  snow: new THREE.Color('#f3f5f8'),
  dry: new THREE.Color('#b9a57c'),
}

/**
 * Build the preview over a local box (x0..x1, z0..z1): fetch the tiles, sample heights, shade.
 * Heights are local (metres above the route's start, `baseAlt` its altitude). Resolves null when
 * the tiles don't come (the opening keeps its ground veil)
 */
export async function buildIntroRelief(
  tiles: ReliefTiles,
  proj: LocalProjection,
  box: { x0: number; z0: number; x1: number; z1: number },
  baseAlt: number,
  sunDir: THREE.Vector3,
  season: Season,
  signal: AbortSignal,
  tintAt?: (x: number, z: number) => ReliefTint | null,
): Promise<IntroRelief | null> {
  const corners = [proj.toLngLat(box.x0, box.z0), proj.toLngLat(box.x1, box.z1)]
  const a = tileFor(Math.min(corners[0][0], corners[1][0]), Math.max(corners[0][1], corners[1][1]), PREVIEW_ZOOM)
  const b = tileFor(Math.max(corners[0][0], corners[1][0]), Math.min(corners[0][1], corners[1][1]), PREVIEW_ZOOM)
  const list: TileId[] = []
  for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) list.push({ z: PREVIEW_ZOOM, x, y })
  if (!list.length || list.length > MAX_TILES) return null
  try {
    await tiles.ensure(PREVIEW_USER, { demNear: [], demFar: list, mvt: [], capped: false }, signal)
  } catch {
    return null
  }
  if (signal.aborted) return null

  const n = GRID
  const w = box.x1 - box.x0
  const d = box.z1 - box.z0
  const hs = new Float32Array(n * n)
  let lo = Infinity
  let seen = 0
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const h = tiles.coarseDem(box.x0 + (i / (n - 1)) * w, box.z0 + (j / (n - 1)) * d)
      if (h !== null && Number.isFinite(h)) {
        hs[j * n + i] = h
        lo = Math.min(lo, h)
        seen++
      } else hs[j * n + i] = NaN
    }
  }
  if (seen < n * n * 0.5) {
    tiles.release(PREVIEW_USER)
    return null
  }
  for (let k = 0; k < hs.length; k++) if (!Number.isFinite(hs[k])) hs[k] = lo

  const pos = new Float32Array(n * n * 3)
  const col = new Float32Array(n * n * 3)
  const dx = w / (n - 1)
  const dz = d / (n - 1)
  const nrm = new THREE.Vector3()
  const c = new THREE.Color()
  const snow = SNOWLINE[season]
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i
      const h = hs[k]
      pos[k * 3] = box.x0 + i * dx
      pos[k * 3 + 1] = h - baseAlt - SINK_M
      pos[k * 3 + 2] = box.z0 + j * dz
      // The normal from the neighbours (central differences)
      const hl = hs[j * n + Math.max(0, i - 1)]
      const hr = hs[j * n + Math.min(n - 1, i + 1)]
      const hu = hs[Math.max(0, j - 1) * n + i]
      const hd = hs[Math.min(n - 1, j + 1) * n + i]
      nrm.set(-(hr - hl) / (2 * dx), 1, -(hd - hu) / (2 * dz)).normalize()
      const slope = Math.acos(Math.min(1, nrm.y)) * (180 / Math.PI)
      const tint = tintAt?.(pos[k * 3], pos[k * 3 + 2]) ?? null
      let rock = C.rock
      let snowAt = snow
      if (tint) {
        // The place's own colours: its grass by height, then what WorldCover says grows there
        rock = pc(tint.rock)
        snowAt = tint.snowLineM
        c.copy(pc(tint.low)).lerp(pc(tint.high), Math.min(1, Math.max(0, (h - lo) / 1400)))
        const cover = COVER[tint.cover]
        if (tint.cover === 10) c.copy(pc(tint.forest)).multiplyScalar(0.82)
        else if (tint.cover === 20) c.lerp(pc(tint.forest), 0.35)
        else if (tint.cover === 60) c.copy(rock)
        else if (cover) c.lerp(cover.c, cover.k)
      } else {
        // The ramp: valley greens, alpine meadow, rock on the steep and high
        if (h < 1100) c.copy(C.low).lerp(C.high, Math.max(0, (h - 300) / 800))
        else if (h < 2100) c.copy(C.high).lerp(C.alpine, (h - 1100) / 1000)
        else c.copy(C.alpine).lerp(C.rock, Math.min(1, (h - 2100) / 500))
        if (season === 'summer' && h < 500) c.lerp(C.dry, 0.15)
      }
      if (slope > 32) c.lerp(rock, Math.min(1, (slope - 32) / 16))
      if (h > snowAt) c.lerp(C.snow, Math.min(1, (h - snowAt) / 250) * (slope > 45 ? 0.4 : 1))
      // The hillshade from the scene's sun: a clear morning, deep shade sides a touch cool
      const ndl = Math.max(0, nrm.dot(sunDir))
      // A low sun (dawn, dusk) lifts the shade floor and takes the cool out of it: shadows stay readable, not navy
      const low = 1 - Math.min(1, Math.max(0, (sunDir.y - 0.05) / 0.45))
      const lit = 0.32 + 0.2 * low + 0.95 * ndl
      const cool = (1 - ndl) * 0.06 * (1 - 0.75 * low)
      col[k * 3] = Math.min(1, c.r * lit)
      col[k * 3 + 1] = Math.min(1, c.g * lit + cool * 0.3)
      col[k * 3 + 2] = Math.min(1, c.b * lit + cool)
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6)
  let o = 0
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const v = j * n + i
      idx[o++] = v; idx[o++] = v + n; idx[o++] = v + 1
      idx[o++] = v + 1; idx[o++] = v + n; idx[o++] = v + n + 1
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  geo.setIndex(new THREE.BufferAttribute(idx, 1))
  geo.computeBoundingSphere()
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, fog: true })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'intro relief'
  mesh.renderOrder = -1
  return {
    mesh,
    setOpacity: (v) => {
      mat.opacity = v
      // Opaque once in: depth sorting as solid ground, the chunks and the ribbon draw over it
      mat.transparent = v < 0.999
      mat.depthWrite = v > 0.5
      mesh.visible = v > 0.01
    },
    dispose: () => {
      geo.dispose()
      mat.dispose()
      tiles.release(PREVIEW_USER)
    },
  }
}

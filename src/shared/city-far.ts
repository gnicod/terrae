// The distant cities (founder, 2026-10-11: "from Tibidabo you should see Barcelona"): past the
// corridor's real houses, how built up the land is and how tall it stands (WSF 3D, DLR, through
// our backend's GET /built-up) as low blocks on the far ground, one per ~150 m cell (Eixample
// blocks are 113 m), two by two on Ultra and Epic. Pure: the grid decode, the tier's density and
// each cell's blocks; components/world3d/city-far-scene.ts places them on the drawn ground.

import { base64Bytes } from './grid-decode'

/** The decoded answer of GET /built-up */
export interface BuiltGrid {
  west: number
  north: number
  dLng: number
  dLat: number
  w: number
  h: number
  res: number
  /** Built fraction per cell, percent; 255 outside the corridor */
  frac: Uint8Array
  /** Mean building height per cell in heightUnitM, 0 unknown */
  hgt: Uint8Array
  heightUnitM: number
}

export const OUTSIDE = 255

/** RLE (u8 value, varint length) pairs, as the backend's landcover-grid encodeRle */
export function decodeRleBytes(b: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(n)
  let i = 0
  let p = 0
  while (i < n && p < b.length) {
    const v = b[p++]
    let len = 0
    let shift = 0
    for (;;) {
      const c = b[p++]
      len |= (c & 127) << shift
      if (c < 128 || p >= b.length) break
      shift += 7
    }
    out.fill(v, i, Math.min(n, i + len))
    i += len
  }
  return out
}

/** The answer checked and decoded; null when it is not one */
export function builtGridOf(j: unknown): BuiltGrid | null {
  const a = j as Record<string, unknown> | null
  if (!a || a.v !== 1) return null
  const nums = ['west', 'north', 'dLng', 'dLat', 'w', 'h', 'res', 'heightUnitM'] as const
  if (!nums.every((k) => typeof a[k] === 'number' && Number.isFinite(a[k] as number))) return null
  if (typeof a.frac !== 'string' || typeof a.hgt !== 'string') return null
  const w = a.w as number
  const h = a.h as number
  if (w <= 0 || h <= 0 || w * h > 40_000_000 || (a.dLng as number) <= 0 || (a.dLat as number) <= 0) return null
  try {
    return {
      west: a.west as number,
      north: a.north as number,
      dLng: a.dLng as number,
      dLat: a.dLat as number,
      w,
      h,
      res: a.res as number,
      heightUnitM: a.heightUnitM as number,
      frac: decodeRleBytes(base64Bytes(a.frac), w * h),
      hgt: decodeRleBytes(base64Bytes(a.hgt), w * h),
    }
  } catch {
    return null
  }
}

/** How dense the distant cities are drawn on a tier */
export interface CityTier {
  /** Cells merged per side (2 on Low: one block per ~300 m) */
  agg: number
  /** Least built fraction (0..1) a cell needs for a block */
  minF: number
  /** Dense cells (built fraction over splitF) get four blocks with streets between them */
  split: boolean
  splitF: number
  /** Blocks at most (the nearest to the rider kept) */
  maxBlocks: number
}

/** By the tier's draw distance (detail.ts: Low 1, Medium 1.15, High 1.3, Ultra 1.6, Epic 2.4) */
export function cityTierFor(drawDistance: number): CityTier {
  if (drawDistance <= 1) return { agg: 2, minF: 0.12, split: false, splitF: 1, maxBlocks: 2500 }
  if (drawDistance <= 1.2) return { agg: 1, minF: 0.08, split: false, splitF: 1, maxBlocks: 7000 }
  if (drawDistance <= 1.4) return { agg: 1, minF: 0.05, split: false, splitF: 1, maxBlocks: 12000 }
  if (drawDistance <= 2) return { agg: 1, minF: 0.05, split: true, splitF: 0.3, maxBlocks: 20000 }
  return { agg: 1, minF: 0.03, split: true, splitF: 0.22, maxBlocks: 36000 }
}

/** A deterministic 0..1 per cell and salt (the same blocks on every far-layer rebuild) */
export function cellHash(ix: number, iy: number, salt: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** One merged cell: its centre (degrees), its built fraction (0..1), mean height (m, 0 unknown) and its index */
export interface CityCell {
  lng: number
  lat: number
  f: number
  h: number
  ix: number
  iy: number
}

/**
 * The cells (merged agg × agg on a grid fixed to the answer, so stable as the rider moves) at least
 * minF built, inside a lng/lat box
 */
export function cityCells(g: BuiltGrid, tier: Pick<CityTier, 'agg' | 'minF'>, box: { west: number; east: number; south: number; north: number }): CityCell[] {
  const out: CityCell[] = []
  const a = Math.max(1, tier.agg)
  const c0 = Math.max(0, Math.floor((box.west - g.west) / g.dLng / a) * a)
  const c1 = Math.min(g.w - 1, Math.ceil((box.east - g.west) / g.dLng))
  const r0 = Math.max(0, Math.floor((g.north - box.north) / g.dLat / a) * a)
  const r1 = Math.min(g.h - 1, Math.ceil((g.north - box.south) / g.dLat))
  for (let r = r0; r <= r1; r += a) {
    for (let c = c0; c <= c1; c += a) {
      let sf = 0
      let n = 0
      let sh = 0
      let sw = 0
      for (let dr = 0; dr < a && r + dr < g.h; dr++) {
        for (let dc = 0; dc < a && c + dc < g.w; dc++) {
          const k = (r + dr) * g.w + c + dc
          const f = g.frac[k]
          if (f === OUTSIDE) continue
          sf += f
          n++
          if (g.hgt[k] && f) {
            sh += f * g.hgt[k] * g.heightUnitM
            sw += f
          }
        }
      }
      if (!n) continue
      const f = sf / (a * a) / 100
      if (f < tier.minF) continue
      out.push({ lng: g.west + (c + a / 2) * g.dLng, lat: g.north - (r + a / 2) * g.dLat, f, h: sw > 0 ? sh / sw : 0, ix: c / a, iy: r / a })
    }
  }
  return out
}

/** One block in a cell, relative to the cell centre (metres, x east, z south as the world), size and turn */
export interface CityBlock {
  ox: number
  oz: number
  w: number
  d: number
  h: number
  rot: number
  /** 0..1 per block: picks its colours */
  pick: number
}

/** Height when the map has none (a settlement it did not measure): two-storey houses */
export const DEFAULT_HEIGHT_M = 6.5
export const MIN_HEIGHT_M = 3.5

/**
 * The blocks standing for a cell `sideM` metres wide: its built area as one block (aspect and
 * height varied a little, a street's width left at the edges), or four with streets between them
 * on a dense cell when the tier splits
 */
export function cellBlocks(c: CityCell, sideM: number, tier: Pick<CityTier, 'split' | 'splitF'>): CityBlock[] {
  const rnd = (salt: number) => cellHash(c.ix, c.iy, salt)
  const baseH = c.h > 0 ? c.h : DEFAULT_HEIGHT_M
  const area = c.f * sideM * sideM
  const rot = (rnd(1) - 0.5) * 0.3
  if (tier.split && c.f >= tier.splitF && sideM >= 90) {
    const out: CityBlock[] = []
    const q = sideM / 4
    const sub = Math.min(sideM * 0.42, Math.sqrt(area / 4) * 1.05)
    for (let k = 0; k < 4; k++) {
      const sx = k & 1 ? 1 : -1
      const sz = k & 2 ? 1 : -1
      const a = 0.8 + 0.4 * rnd(10 + k)
      out.push({
        ox: sx * q + (rnd(20 + k) - 0.5) * q * 0.25,
        oz: sz * q + (rnd(30 + k) - 0.5) * q * 0.25,
        w: Math.min(sideM * 0.46, sub * Math.sqrt(a)),
        d: Math.min(sideM * 0.46, sub / Math.sqrt(a)),
        h: Math.max(MIN_HEIGHT_M, baseH * (0.7 + 0.65 * rnd(40 + k))),
        rot,
        pick: rnd(50 + k),
      })
    }
    return out
  }
  const side = Math.sqrt(area)
  const a = 0.75 + 0.58 * rnd(2)
  const maxSide = sideM * 0.9
  return [
    {
      ox: (rnd(3) - 0.5) * Math.max(0, sideM - side) * 0.5,
      oz: (rnd(4) - 0.5) * Math.max(0, sideM - side) * 0.5,
      w: Math.min(maxSide, side * Math.sqrt(a)),
      d: Math.min(maxSide, side / Math.sqrt(a)),
      h: Math.max(MIN_HEIGHT_M, baseH * (0.85 + 0.35 * rnd(5))),
      rot,
      pick: rnd(6),
    },
  ]
}

/** Camera distances (m) over which a block rises out of the ground: free ground, and ground the corridor's houses hold until they are culled */
export const CITY_FADE_FREE: [number, number] = [900, 1800]
export function cityFadeOverHouses(houseCullM: number): [number, number] {
  return [Math.max(1200, houseCullM - 900), Math.max(1800, houseCullM - 200)]
}

/** Flat roofs on blocks this tall (a city centre's roofs are terraces, not tiles) */
export const FLAT_ROOF_FROM_M = 12

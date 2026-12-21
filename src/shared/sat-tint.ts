// The satellite's pattern on our palette (founder list: a subtle Sentinel-2 tint). The ground
// keeps its painted colours on average; only how each place differs from the corridor's typical
// colour comes through: a ploughed field browner, a harvested one paler, a dark wood darker. So
// Brittany stays our Brittany, but its fields read as the real patchwork. The RGB565 cells are
// averaged 3×3 (about 120 m) to calm their quantisation, and compared in sRGB (in linear light
// the dark imagery's steps would read as noise). Pure maths over world-tint.ts grids.

import { colourAt } from './row-runs'
import type { TintGrid } from './world-tint'

const W = [0.2126, 0.7152, 0.0722] as const
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const lumOf = (c: ArrayLike<number>) => c[0] * W[0] + c[1] * W[1] + c[2] * W[2]

export interface SatRef {
  /** The corridor's typical chroma (colour over luminance, per channel: medians) and luminance */
  chroma: [number, number, number]
  lum: number
}

/** A cell's colour, sRGB 0..1, added into `acc`; false when it has none */
function addCell(g: TintGrid, x: number, y: number, acc: [number, number, number]): boolean {
  const c = colourAt(g.rows, x, y)
  if (c < 0) return false
  acc[0] += (c >> 11) / 31
  acc[1] += ((c >> 5) & 63) / 63
  acc[2] += (c & 31) / 31
  return true
}

/** The 3×3 mean colour around a point, sRGB 0..1; null outside the corridor or with under 5 coloured cells */
export function satMeanAt(g: TintGrid, lng: number, lat: number): [number, number, number] | null {
  const cx = Math.floor((lng - g.west) / g.dLng)
  const cy = Math.floor((g.north - lat) / g.dLat)
  const acc: [number, number, number] = [0, 0, 0]
  let c = 0
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (addCell(g, cx + dx, cy + dy, acc)) c++
  if (c < 5) return null
  return [acc[0] / c, acc[1] / c, acc[2] / c]
}

const median = (a: number[]) => {
  a.sort((x, y) => x - y)
  return a[Math.floor(a.length / 2)]
}

/** The corridor's typical colour (medians over up to ~200,000 cells probed on a lattice); null when it has none */
export function satReference(g: TintGrid, maxCells = 200000): SatRef | null {
  const n = g.w * g.h
  const step = Math.max(1, Math.floor(n / maxCells))
  const cr: number[] = []
  const cg: number[] = []
  const cb: number[] = []
  const ls: number[] = []
  for (let k = 0; k < n; k += step) {
    const c: [number, number, number] = [0, 0, 0]
    if (!addCell(g, k % g.w, Math.floor(k / g.w), c)) continue
    const l = lumOf(c)
    if (l < 1e-3) continue
    cr.push(c[0] / l)
    cg.push(c[1] / l)
    cb.push(c[2] / l)
    ls.push(l)
  }
  if (!ls.length) return null
  return { chroma: [median(cr), median(cg), median(cb)], lum: median(ls) }
}

/**
 * Shift a linear colour (in place) by how the satellite's colour here differs from the corridor's
 * typical one: its chroma ratio per channel (clamped 0.7..1.4) by `amt`, its brightness
 * (0.85..1.2) by half that. amt 0 leaves the colour as it is
 */
export function applySatTint(out: { r: number; g: number; b: number }, here: [number, number, number], ref: SatRef, amt: number): void {
  if (amt <= 0) return
  const lum = lumOf(here)
  if (lum < 1e-3) return
  const l = clamp(lum / ref.lum, 0.85, 1.2)
  const k = (i: number) => (1 + (clamp(here[i] / lum / ref.chroma[i], 0.7, 1.4) - 1) * amt) * (1 + (l - 1) * amt * 0.5)
  out.r *= k(0)
  out.g *= k(1)
  out.b *= k(2)
}

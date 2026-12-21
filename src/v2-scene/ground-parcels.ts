// World v2 S7b field patchwork on the ground, per pixel: turns a cell's parcel grid (lib/world-v2/field-patchwork.ts) into a small
// RGBA8 raster the terrain fragment samples (parcel-material.ts), the way R1's road raster is sampled. rgb = the parcel's tone (sRGB
// bytes, the texture decodes them), a = how much of it the pixel takes (the biome's patchwork strength times the soft edge wash).
// No tone ever goes into the vertex colour: the cell's vertices keep today's farmland paint, so `?w3dfields=off` (no grid, no
// texture, no material swap) is today's ground byte for byte.
//
// The tone comes from the same pure pieces as S7 (parcel-tone.ts: the biome row, the season, the class table), asked once per parcel
// (the class) and once per (parcel, biome node) run of texels: the biome row is read on a NODE_M lattice (the blend is a km wide)
// and the nearest node's row, blended by the second biome's share, colours the texel. A rewrite (season, grids landed) fills the same
// bytes again; nothing is rebuilt and nothing runs per frame.
import * as THREE from 'three'
import { runSync, type Steps } from '../shared/steps'
import type { BiomeId } from '../shared/biome-palette'
import type { Season } from '../shared/season'
import type { ParcelGrid } from '../v2/field-patchwork'
import { PARCEL_STRENGTH, parcelParams, rowHex, toneFrom, washAt, type ParcelParams, type Rgb, type RowRgb } from '../v2/parcel-tone'

export interface ParcelDeps {
  /** The painted biomes at a point and the second's share (GroundLookHandle.mixAt) */
  mixAt(x: number, z: number): { a: BiomeId; b: BiomeId | null; t: number }
  season(): Season
  /** The look's four field tones at a point for a biome (the row of `temperate`, which has no palette row) */
  fieldsOf(id: BiomeId, x: number, z: number): readonly THREE.Color[]
  /** True while EUCROPMAP's crop colours are on (?w3dcrops): the raster then leaves the fields the grid knows to the crop paint */
  cropsActive(): boolean
  /** EUCROPMAP's two strip colours at a point, null where the crop grid knows nothing */
  crop(x: number, z: number): readonly [THREE.Color, THREE.Color] | null
}

export interface ParcelPaint {
  /** Fill `bytes` (nx * nz * 4, RGBA) for the grid's parcels in the current season; returns the texels with a parcel in them */
  fill(bytes: Uint8Array, grid: ParcelGrid): number
  /** Write to a private buffer. Publish only after the last row is complete. */
  fillSteps(bytes: Uint8Array, grid: ParcelGrid): Steps<number>
}

/** Where the crop is known, the share of the parcel's class tone mixed into the crop's colour */
export const CROP_CLASS_SHARE = 0.65

/** Where the crop is known, the saturation of the parcel tone about its luma (1 = as mixed) */
export const CROP_RICH = 1.25

/** The biome row is read on this lattice, metres */
export const NODE_M = 96

/** A linear channel (0..1) as an sRGB byte */
export function srgbByte(v: number): number {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055))
}

/** washAt for every edge byte (0..255: the grid's edge is a Uint8, 255 outside its trusted window) */
const WASH = new Float32Array(256)
for (let e = 0; e < 256; e++) WASH[e] = washAt(e)

let colNodeBuf = new Uint16Array(0)
let colNodeKey = ''
/** floor(i / ns) per texel column, cached for the last (nx, ns) */
function colNodeOf(nx: number, ns: number): Uint16Array {
  const key = nx + ':' + ns
  if (key === colNodeKey) return colNodeBuf
  colNodeBuf = new Uint16Array(nx)
  for (let i = 0; i < nx; i++) colNodeBuf[i] = Math.floor(i / ns)
  colNodeKey = key
  return colNodeBuf
}

const TONE: Rgb = [0, 0, 0]
const ROW: RowRgb = { gold: [0, 0, 0], green: [0, 0, 0], earth: [0, 0, 0] }

export function createParcelPaint(deps: ParcelDeps): ParcelPaint {
  const rows = new Map<BiomeId, Float32Array>()
  /** The nine channels of a biome's row (gold, green, earth), temperate's from the look (it follows the season: not cached) */
  const rowOf = (id: BiomeId, x: number, z: number, out: Float32Array): Float32Array => {
    const hex = id === 'temperate' ? null : rowHex(id)
    if (hex) {
      let r = rows.get(id)
      if (!r) {
        r = new Float32Array(9)
        const c = new THREE.Color()
        ;[hex.gold, hex.green, hex.earth].forEach((h, i) => {
          c.set(h)
          r![3 * i] = c.r
          r![3 * i + 1] = c.g
          r![3 * i + 2] = c.b
        })
        rows.set(id, r)
      }
      out.set(r)
      return out
    }
    const f = deps.fieldsOf(id, x, z)
    ;[f[0], f[1] ?? f[0], f[3] ?? f[0]].forEach((c, i) => {
      out[3 * i] = c.r
      out[3 * i + 1] = c.g
      out[3 * i + 2] = c.b
    })
    return out
  }
  const A = new Float32Array(9)
  const B = new Float32Array(9)
  const paint: ParcelPaint = {
    fill: (bytes, grid) => runSync(paint.fillSteps(bytes, grid)),
    *fillSteps(bytes, grid) {
      const { nx, nz, step, minX, minZ, ids, edge, seeds, count } = grid
      const season = deps.season()
      const params: Array<ParcelParams | undefined> = new Array(count + 1)
      const ns = Math.max(1, Math.round(NODE_M / step))
      const nnx = Math.ceil(nx / ns)
      const nnz = Math.ceil(nz / ns)
      // Per node: s then the nine row channels, filled when a texel first asks
      const node = new Float32Array(nnx * nnz * 10)
      const have = new Uint8Array(nnx * nnz)
      // Where EUCROPMAP knows what grows (?w3dcrops, on unless 0) the parcel takes the crop's own colour: the crop sampled at the
      // parcel's middle texel in raster order, one of the crop's two strip colours by the seed, the parcel's value over it
      const cropTone: Array<Rgb | null> = []
      if (deps.cropsActive()) {
        const total = new Int32Array(count + 1)
        for (let k = 0; k < ids.length; k++) {
          if (k && k % 16384 === 0) yield
          total[ids[k]]++
        }
        const seen = new Int32Array(count + 1)
        for (let k = 0; k < ids.length; k++) {
          if (k && k % 4096 === 0) yield
          const id = ids[k]
          if (!id || seen[id]++ !== total[id] >> 1) continue
          const c = deps.crop(minX + ((k % nx) + 0.5) * step, minZ + (Math.floor(k / nx) + 0.5) * step)
          if (!c) continue
          const col = c[seeds[id] & 1]
          const v = (params[id] ??= parcelParams(season, seeds[id])).v
          cropTone[id] = [col.r * v, col.g * v, col.b * v]
        }
      }
      let texels = 0
      let lastId = -1
      let lastNi = -1
      let lr = 0
      let lg = 0
      let lb = 0
      let ls255 = 0
      // The node column of every texel column, once (the loop below runs over every texel of the cell)
      const colNode = colNodeOf(nx, ns)
      // A slice always ends between rows. The last tone, including its
      // transparent fringe, must survive the pause and any other cell.
      const rowsPerSlice = Math.max(1, Math.floor(1024 / nx))
      for (let j = 0; j < nz; j++) {
        if (j && j % rowsPerSlice === 0) yield
        // A row's carry: texels outside a parcel keep the last tone's rgb (alpha 0) so the filter never blends toward black
        const rowNode = Math.floor(j / ns) * nnx
        let k = j * nx
        let o = 4 * k
        for (let i = 0; i < nx; i++, k++, o += 4) {
          const id = ids[k]
          if (!id) {
            bytes[o] = lr
            bytes[o + 1] = lg
            bytes[o + 2] = lb
            bytes[o + 3] = 0
            continue
          }
          texels++
          const ni = rowNode + colNode[i]
          if (id !== lastId || ni !== lastNi) {
            lastId = id
            lastNi = ni
            const n = ni * 10
            if (!have[ni]) {
              have[ni] = 1
              // The node's centre (clamped inside the grid)
              const cx = minX + Math.min(nx - 0.5, (Math.floor(i / ns) + 0.5) * ns) * step
              const cz = minZ + Math.min(nz - 0.5, (Math.floor(j / ns) + 0.5) * ns) * step
              const m = deps.mixAt(cx, cz)
              rowOf(m.a, cx, cz, A)
              let s = PARCEL_STRENGTH[m.a]
              if (m.b && m.t > 0) {
                rowOf(m.b, cx, cz, B)
                for (let c = 0; c < 9; c++) A[c] += (B[c] - A[c]) * m.t
                s += (PARCEL_STRENGTH[m.b] - s) * m.t
              }
              node[n] = s
              node.set(A, n + 1)
            }
            let ls = node[n]
            ROW.gold[0] = node[n + 1]
            ROW.gold[1] = node[n + 2]
            ROW.gold[2] = node[n + 3]
            ROW.green[0] = node[n + 4]
            ROW.green[1] = node[n + 5]
            ROW.green[2] = node[n + 6]
            ROW.earth[0] = node[n + 7]
            ROW.earth[1] = node[n + 8]
            ROW.earth[2] = node[n + 9]
            const ct = cropTone[id]
            toneFrom(TONE, ROW, (params[id] ??= parcelParams(season, seeds[id])))
            if (ct) {
              // The crop is what grows, so its colour leads; the parcel's own class (ploughed, green, stubble) takes CROP_CLASS_SHARE
              // of it, because one crop class over a whole plain would otherwise paint every field the same wheat yellow
              TONE[0] = ct[0] + (TONE[0] - ct[0]) * CROP_CLASS_SHARE
              TONE[1] = ct[1] + (TONE[1] - ct[1]) * CROP_CLASS_SHARE
              TONE[2] = ct[2] + (TONE[2] - ct[2]) * CROP_CLASS_SHARE
              // The class rows (earth, stubble) are duller than the crop's paint: never darker than the crop's own luma, and a touch
              // richer, so the patchwork adds colour to the field instead of greying it
              const lc = 0.2126 * ct[0] + 0.7152 * ct[1] + 0.0722 * ct[2]
              const lt = 0.2126 * TONE[0] + 0.7152 * TONE[1] + 0.0722 * TONE[2]
              const k = lt < lc ? lc / Math.max(lt, 1e-4) : 1
              const l2 = lt * k
              TONE[0] = l2 + (TONE[0] * k - l2) * CROP_RICH
              TONE[1] = l2 + (TONE[1] * k - l2) * CROP_RICH
              TONE[2] = l2 + (TONE[2] * k - l2) * CROP_RICH
              // A share of the quiet rows' strength is kept, the parcel edge still washes
              ls = ls > 0 ? 0.5 + 0.5 * ls : 0
            }
            ls255 = 255 * ls
            lr = srgbByte(TONE[0])
            lg = srgbByte(TONE[1])
            lb = srgbByte(TONE[2])
          }
          bytes[o] = lr
          bytes[o + 1] = lg
          bytes[o + 2] = lb
          bytes[o + 3] = (ls255 * WASH[edge[k]] + 0.5) | 0
        }
      }
      return texels
    },
  }
  return paint
}

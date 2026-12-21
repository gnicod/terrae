// World v2 F1 verge kit, pure: what stands beside the road between the 0.1-0.6 m flowers and the 6-15 m trees. Boulders, scrub domes
// and a chalky stone line of 0.2-1.8 m, in clusters of 2-5 on both verges, by the biome of the place (spec: .claude/council/indoor/
// world-v2-fullness.md section 2 and F1). The component (components/world-v2/verge-kit.ts) turns the plan into one merged mesh per
// sector; this file decides what, where, how big and what colour, and prices it for the ledger.
import { runSync, type Steps } from '../shared/steps'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import { mixHex } from '../shared/biome-look'
import { PALETTES, type BiomeId, type PaletteRow } from '../shared/biome-palette'
import { rng } from './cell-flora'

/** Kit sectors, metres: the merged mesh of a sector is one draw call; reach is the farthest an object is drawn */
export const KIT_SECTOR_M = 160
export const KIT_FULL_M = 60
export const KIT_REACH_M = 150
/** Width of the screen-door fade at both ends of a level of detail */
export const KIT_FADE_M = 10
/** Objects laid at most per cell (the whole run; the ledger prices the window the rider sees) */
export const CELL_MAX_KIT = 1500

export type KitShape = 'stone' | 'boulder' | 'dome'
export type KitTone = 'rock' | 'scree' | 'conifer' | 'broad' | 'juniper' | 'scrubDry' | 'pumice' | 'cushion'

/** Triangles of each hand-made mesh: [variant 0, 1, 2] full, and the low twin */
export const KIT_TRIS: Record<KitShape, { full: readonly number[]; low: number }> = {
  boulder: { full: [12, 15, 18], low: 8 },
  dome: { full: [25, 30, 40], low: 12 },
  stone: { full: [6, 6, 6], low: 2 },
}
export const KIT_VARIANTS = 3

export interface KitEntry {
  shape: KitShape
  tone: KitTone
  /** Objects per 100 m of road, both verges */
  per100: number
  /** Height range, metres (stone: the stones' height) */
  h: readonly [number, number]
  /** Height factor (an agave clump is flatter than a shrub) */
  flat?: number
}

const B = (tone: KitTone, per100: number, h: [number, number]): KitEntry => ({ shape: 'boulder', tone, per100, h })
const D = (tone: KitTone, per100: number, h: [number, number], flat?: number): KitEntry => ({ shape: 'dome', tone, per100, h, flat })
const S = (tone: KitTone, per100: number): KitEntry => ({ shape: 'stone', tone, per100, h: [0.2, 0.4] })

/** Section 2 of the fullness spec, per biome */
export const KIT: Record<BiomeId, readonly KitEntry[]> = {
  'jura-pastures': [D('conifer', 6, [0.6, 1.5]), B('scree', 3, [0.5, 1.1])],
  'rioja-vines': [S('scree', 8), D('broad', 5, [0.6, 1.1])],
  'apulian-olive': [B('rock', 4, [0.5, 1.15]), D('broad', 6, [0.6, 1.6])],
  'dinaric-karst': [S('scree', 14), B('rock', 6, [0.5, 1.8]), D('juniper', 5, [0.5, 1])],
  'carpathian-forest': [D('conifer', 7, [0.8, 1.6]), B('rock', 4, [0.5, 1.4])],
  'nordic-fjord': [B('rock', 6, [0.7, 2.2]), D('juniper', 5, [0.5, 1.1])],
  'red-centre': [B('rock', 4, [0.5, 1.6]), D('scrubDry', 8, [0.4, 1.2]), S('rock', 9)],
  'cape-fynbos': [D('scrubDry', 9, [0.5, 1.4]), B('rock', 5, [0.5, 1.45])],
  'andean-puna': [S('scree', 12), B('rock', 4, [0.4, 1.4]), D('cushion', 5, [0.4, 0.75])],
  'pacific-rainforest': [D('conifer', 7, [0.7, 1.6]), B('rock', 3, [0.8, 1.8])],
  'honshu-cedar': [B('rock', 4, [0.5, 1.3]), D('conifer', 5, [1, 2])],
  'sunda-terraces': [D('broad', 7, [0.9, 1.9]), B('rock', 3, [0.4, 1.1])],
  'alpine-valley': [B('rock', 4, [0.6, 1.8]), D('juniper', 6, [0.8, 1.5])],
  'alpine-high': [S('scree', 15), B('rock', 6, [1, 3]), D('conifer', 4, [0.4, 1])],
  garrigue: [S('rock', 20), B('rock', 6, [0.5, 1.5]), D('scrubDry', 10, [0.6, 1.6])],
  'med-coast': [D('broad', 8, [1, 2]), D('conifer', 2, [0.5, 0.9], 0.7)],
  meseta: [D('conifer', 5, [0.8, 1.2]), B('rock', 3, [0.5, 1.2])],
  'canary-volcanic': [B('rock', 6, [1, 3]), B('pumice', 4, [0.5, 1]), D('cushion', 8, [0.4, 1])],
  'atlantic-green': [D('conifer', 6, [0.8, 1.5]), B('rock', 2, [1, 2.5])],
  'northern-farm': [D('conifer', 2, [0.8, 1.4])],
  // The ride-biomes concepts: pale limestone and dry tufts by the lavender, basalt blocks on the Auvergne pasture, chalk lumps and
  // gorse on the cliff top, pale limestone boulders under the Dolomites, cypress and olive shrubs in Tuscany, limestone and juniper
  // on the moor, hedgerow shrubs in the English lowland
  lavender: [S('rock', 12), B('rock', 3, [0.5, 1.2]), D('scrubDry', 6, [0.5, 1.1])],
  'volcanic-uplands': [B('rock', 6, [0.6, 1.8]), D('broad', 3, [0.8, 1.5])],
  'chalk-coast': [D('broad', 6, [0.8, 1.6]), B('scree', 2, [0.4, 1])],
  dolomites: [B('rock', 8, [0.8, 2.4]), D('conifer', 3, [0.6, 1.4])],
  'tuscan-hills': [S('rock', 8), D('broad', 5, [0.9, 1.8]), D('conifer', 2, [1.2, 2])],
  'uk-upland': [B('rock', 4, [0.5, 1.4]), D('juniper', 3, [0.5, 1])],
  'english-lowland': [D('broad', 6, [1, 2])],
  temperate: [D('broad', 6, [1, 2]), B('rock', 1, [0.6, 1.4])],
}

/** Biomes that lay no flowers and no grass tufts on the verge (Canary lava and pumice) */
export const NO_COVER_BIOMES: ReadonlySet<BiomeId> = new Set<BiomeId>(['canary-volcanic'])

/** The row temperate cells (and the world outside France and Spain) take: today's grey rock, a mid green */
export const TEMPERATE_ROW: Pick<PaletteRow, 'meadow' | 'meadow2' | 'conifer' | 'broad' | 'rock' | 'scree' | 'earth' | 'pale'> = {
  meadow: '#8FA55A', meadow2: null, conifer: '#4A7A44', broad: '#5E8A4A', rock: '#8C8797', scree: '#BDAE97', earth: '#8C7A62', pale: false,
}
type Row = typeof TEMPERATE_ROW

export const rowOf = (id: BiomeId | null | undefined): Row => (id && id !== 'temperate' ? PALETTES[id] : TEMPERATE_ROW)

/** Kit density of a detail tier: the base phone tier (Low, mid-range) lays half, High and up the full kit */
export const kitDensityOf = (flowerDensity: number): number => (flowerDensity >= 1.8 ? 1 : 0.5)

/** Per instance value jitter, +-6 % */
export const VALUE_JITTER = 0.06

/** The colour of a kit object: the tone from the biome's row, value jittered by `jit` (0..1), `k` (0..1) picks between the two garrigue scrubs */
export function toneHex(tone: KitTone, row: Row, k: number): string {
  switch (tone) {
    case 'rock': return row.rock
    case 'scree': return row.scree
    case 'conifer': return row.conifer
    case 'broad': return row.broad
    case 'juniper': return mixHex(row.conifer, '#ffffff', 0.1)
    case 'scrubDry': return k < 0.5 ? row.meadow : row.conifer
    case 'pumice': return '#D2C2A6'
    case 'cushion': return '#B5A86A'
  }
}

/** Value multiplier of an instance's jitter */
export const jitterK = (jit: number): number => 1 + (jit - 0.5) * 2 * VALUE_JITTER

export interface KitItem {
  x: number
  y: number
  z: number
  yaw: number
  /** Horizontal scales and height (metres per unit of the 1 m mesh) */
  sx: number
  sy: number
  sz: number
  shape: KitShape
  variant: number
  tone: KitTone
  /** 0..1: value jitter, and the scrub pick */
  jit: number
  k: number
  /** The 0..1 draw that chose the second biome of a blend: the colour follows the look's mix at the object */
  pick: number
  /** The run of the rider's road it was laid along, and the metre along it: a sector is a stretch of road, not a map square (one call down a road) */
  run: number
  s: number
}

export interface VergeRun {
  track: Track
  /** Half the road width, metres */
  half: number
}

/** Per-shape multiplier of the kit's density on a ground (rock: boulders x2; wood: domes x1.5; residential: few) */
export type KitMult = Record<KitShape, number>
export const KIT_MULT = {
  open: { boulder: 1, dome: 1, stone: 1 },
  rock: { boulder: 2, dome: 0.5, stone: 1 },
  wood: { boulder: 0.5, dome: 1.5, stone: 0 },
  built: { boulder: 0.3, dome: 0.5, stone: 0 },
  /** Grass or bare inside a residential polygon (promenade lawns, gardens): domes as is, half the boulders, no stone line */
  lawn: { boulder: 0.5, dome: 1, stone: 0 },
} as const satisfies Record<string, KitMult>

/**
 * The kit's ground rule from the OSM raster code and the WorldCover class (0 when the raster has no say): null on water, ice (WC 70) and
 * buildings; rock/bare, wood/tree cover and residential/built-up get their multiplier, anything else is the kit as written
 */
export function kitGroundOf(osm: number, wc: number, codes: { water: number; building: number; ice: number; rock: number; wood: number; residential: number }): KitMult | null {
  if (osm === codes.water || osm === codes.building || osm === codes.ice) return null
  if (osm === codes.rock) return KIT_MULT.rock
  if (osm === codes.wood) return KIT_MULT.wood
  // Residential polygons: only paved or built-up samples (WorldCover 50) are timid; a lawn in one is nearly open ground
  if (osm === codes.residential) return wc === 50 ? KIT_MULT.built : KIT_MULT.lawn
  if (osm !== 0) return KIT_MULT.open
  if (wc === 70 || wc === 80) return null
  if (wc === 60 || wc === 100) return KIT_MULT.rock
  if (wc === 10) return KIT_MULT.wood
  if (wc === 50) return KIT_MULT.built
  return KIT_MULT.open
}

export interface VergeProbes {
  owns: (x: number, z: number) => boolean
  /** The kit's own eligibility (not the flowers' open gate): null on water, ice, buildings; else the per-shape multiplier of the ground */
  ground: (x: number, z: number) => KitMult | null
  /** Ground height if the spot is clear (road, shoulders and the 1.2 m mown strip, J9 clearance, houses, water) for an object of radius r; null if not */
  clear: (x: number, z: number, minEdge: number, r: number) => number | null
  steep: (x: number, z: number) => boolean
  /** The top two biomes at a point and the second's share */
  biomeAt: (x: number, z: number) => { a: BiomeId; b: BiomeId | null; t: number }
  /** Scrub or heath ground (WorldCover shrub): scrub domes ×2 */
  shrub: (x: number, z: number) => boolean
}

export interface VergeArgs {
  runs: ReadonlyArray<VergeRun>
  probes: VergeProbes
  seed: number
  /** 1 = High and up, 0.5 = the base phone tier, 0 = nothing */
  density: number
  maxItems?: number
}

/** Nearest the mown strip may be to an object's edge (the strip is 1.2 m from the asphalt edge) */
export const MOWN_M = 1.2
/** Offsets from the asphalt edge, metres */
export const OFF_MIN = 1.2
export const OFF_SPAN = 18.8

const sum = (es: readonly KitEntry[]) => es.reduce((s, e) => s + e.per100, 0)

function pick(es: readonly KitEntry[], r: number): KitEntry {
  let t = r * sum(es)
  for (const e of es) {
    t -= e.per100
    if (t <= 0) return e
  }
  return es[es.length - 1]
}

/** A seeded 0..1 stream owned by a position (to 1 cm): what is drawn there never depends on what was drawn elsewhere */
export function posRng(x: number, z: number, salt = 0): () => number {
  return rng((Math.imul(Math.round(x * 100), 73856093) ^ Math.imul(Math.round(z * 100), 19349663) ^ Math.imul(salt, 83492791) ^ 0x2f6b) >>> 0)
}

/** Metres per 100 m the biome blend asks at a point */
export function blendDensity(a: BiomeId, b: BiomeId | null, t: number): number {
  return sum(KIT[a]) * (1 - t) + (b ? sum(KIT[b]) * t : sum(KIT[a]) * t)
}

/** The kit of a verge: clusters of 2-5 objects with gaps that give the biome's density per 100 m, both sides, 1.2-20 m off the asphalt edge */
export function planVerge(a: VergeArgs): KitItem[] {
  return runSync(planVergeSteps(a))
}

/** Stream even empty stretches in bounded batches. Keep the RNG in this
 * generator so a pause never changes placement or the cell's budget. */
export function* planVergeSteps(a: VergeArgs): Steps<KitItem[]> {
  let work = 0
  const out: KitItem[] = []
  const max = a.maxItems ?? CELL_MAX_KIT
  if (!(a.density > 0)) return out
  const rnd = rng(a.seed)
  const P = a.probes
  for (let ri = 0; ri < a.runs.length; ri++) {
    const run = a.runs[ri]
    const L = run.track.total
    let s = rnd() * 6
    let guard = 0
    while (s < L && out.length < max && guard++ < 100_000) {
      if (++work % 8 === 0) yield
      const p = trackAt(run.track, s)
      const mix = P.biomeAt(p.x, p.z)
      // The gap follows the blended density (metres of road), the cluster takes the second biome in proportion to the objects it brings
      const dBlend = blendDensity(mix.a, mix.b, mix.t)
      const dSecond = mix.b ? mix.t * sum(KIT[mix.b]) : 0
      const biome = mix.b && dBlend > 0 && rnd() < dSecond / dBlend ? mix.b : mix.a
      const entries = KIT[biome]
      const D100 = dBlend * a.density
      if (!(D100 > 0)) {
        s += 20
        continue
      }
      const n = 2 + Math.floor(rnd() * 4)
      const side = rnd() < 0.5 ? -1 : 1
      const off = run.half + OFF_MIN + Math.pow(rnd(), 1.4) * OFF_SPAN
      const [tx, tz] = tangentAt(run.track, s)
      const cx = p.x - tz * off * side
      const cz = p.z + tx * off * side
      // Colour follows the look's mix at the object: a cluster of the second biome (0) takes the second row where the mix has one, a cluster of the first (1) the first
      const pickBlend = mix.b && biome === mix.b ? 0 : 1
      /** One object at (x, z); `along` is the road's direction there (stones lie along it) */
      const place = (e: KitEntry, x: number, z: number, along: number): boolean => {
        // F3: the object's own draws come from its position, so a different terrain (F2's denser one) re-rolls no site
        const q = posRng(x, z)
        const hMid = e.h[0] + (e.h[1] - e.h[0]) * q()
        const h = hMid * (0.75 + 0.5 * q())
        const wide = e.shape === 'stone' ? 1 : 0.9 + 0.4 * q()
        const r = e.shape === 'stone' ? 0.5 : h * (e.shape === 'boulder' ? 0.8 : 0.75) * wide
        const minEdge = MOWN_M + (e.shape === 'stone' ? 0.2 : r * 0.7)
        if (!P.owns(x, z) || !P.ground(x, z) || P.steep(x, z)) return false
        const y = P.clear(x, z, minEdge, Math.min(r, 1.5))
        if (y === null) return false
        const sink = e.shape === 'boulder' ? 0.15 * h : e.shape === 'stone' ? 0.03 : 0.04 * h
        const yaw = e.shape === 'stone' ? along + (q() - 0.5) * 0.4 : q() * Math.PI * 2
        out.push({
          x, y: y - sink, z, yaw,
          sx: e.shape === 'stone' ? 1 : h * wide, sy: h * (e.flat ?? 1), sz: e.shape === 'stone' ? 1 : h * (0.9 + 0.4 * q()),
          shape: e.shape, variant: Math.floor(q() * KIT_VARIANTS), tone: e.tone, jit: q(), k: q(), pick: pickBlend, run: ri, s,
        })
        return true
      }
      const gm = P.ground(cx, cz)
      for (let i = 0; i < n && out.length < max; i++) {
        const e = pick(entries, rnd())
        // The ground at the cluster decides how many of this shape: x2 lays a twin, x0.5 drops half
        const mm = gm ? gm[e.shape] : 0
        const times = Math.floor(mm) + (rnd() < mm - Math.floor(mm) ? 1 : 0)
        for (let w = 0; w < times && out.length < max; w++) {
        if (e.shape === 'stone') {
          // Stones run along the shoulder, 2 m apart
          const so = Math.max(0, Math.min(L, s + i * 2 + rnd() * 0.4))
          const q = trackAt(run.track, so)
          const [qx, qz] = tangentAt(run.track, so)
          const o = run.half + 1.35 + rnd() * 1.1
          place(e, q.x - qz * o * side, q.z + qx * o * side, Math.atan2(qx, qz))
        } else place(e, cx + (rnd() - 0.5) * 5, cz + (rnd() - 0.5) * 5, 0)
        }
      }
      // Scrub or heath underfoot: one more cluster of domes at the same spot (scrub x2)
      if (P.shrub(cx, cz)) {
        const doms = entries.filter((e) => e.shape === 'dome')
        if (doms.length) {
          const m = 1 + Math.floor(rnd() * 2)
          for (let i = 0; i < m && out.length < max; i++) place(pick(doms, rnd()), cx + (rnd() - 0.5) * 6, cz + (rnd() - 0.5) * 6, 0)
        }
      }
      // The gap to the next cluster gives the biome's density: n objects per 100 / D100 metres, jittered 0.6-1.4
      s += Math.max(4, ((n * 100) / D100) * (0.6 + 0.8 * rnd()))
    }
  }
  return out
}

// ---------- the ledger ----------

/** Triangles of one object, full mesh and low twin (both go through the vertex stage; the dither draws one of them) */
export const itemTris = (it: Pick<KitItem, 'shape' | 'variant'>): number => KIT_TRIS[it.shape].full[it.variant] + KIT_TRIS[it.shape].low

/** Per metre of rider's road at density 1, both verges: the dearest kit (garrigue) is 7.4 tris/m; the ledger asks for this at a tier's density */
export const KIT_TRIS_PER_M = 8

/**
 * Splits a cover grant between the kit and the flowers/tufts: the kit is paid first (it is what makes the verge read), the flowers
 * and plants take the rest. `ask` is the whole cover ask, `kitAsk` the kit's part of it
 */
export function coverSplit(granted: number, ask: number, kitAsk: number): { kit: number; rest: number } {
  if (!(ask > 0)) return { kit: 1, rest: 1 }
  const g = Math.max(0, Math.min(ask, granted))
  const kit = kitAsk > 0 ? Math.min(1, g / kitAsk) : 1
  const restAsk = ask - kitAsk
  const rest = restAsk > 0 ? Math.max(0, Math.min(1, (g - Math.min(g, kitAsk)) / restAsk)) : 1
  return { kit, rest }
}

// ---------- flowers ----------

/**
 * The verge flowers' heads from the biome row: a cream, a pale yellow, the row's second meadow tone where it has one (lavender, the beet
 * field) and a muted pink only in the coastal row. No saturated red, blue or violet outside the palette
 */
export function flowerHeads(id: BiomeId | null | undefined): string[] {
  const r = rowOf(id)
  const cream = mixHex('#F3EEDC', r.scree, 0.25)
  const yellow = mixHex('#E8D27E', r.meadow, 0.3)
  const heads = [cream, cream, yellow, yellow]
  // The Tuscan second tone is a young-crop green, not a flower
  if (r.meadow2 && id !== 'tuscan-hills') heads.push(r.meadow2)
  if (id === 'med-coast') heads.push(mixHex('#D79AA6', r.scree, 0.4))
  if (id === 'atlantic-green') heads.push(mixHex('#D9B84A', r.meadow, 0.2))
  return heads
}

// Detail levels for the Indoor 3D world (founder, 2026-10-04: "modern mobile can handle way more
// polygons and still be fluid; make the world more detailed (configurable)").
// One tier object: the rendering half (pixel ratio, shadows, view distance, post tier, anisotropic
// filtering) is read by world-scene.ts and applies live; the geometry half (densities over the
// Low counts) is read by the world build, so a new tier's geometry comes with the next build.
// Auto picks the tier from the GPU, a short warm-up fps probe steps it down when needed; the
// frame-time governor in post.ts stays the safety net and steps the post tier down on a slow frame.

export type DetailTier = 'low' | 'medium' | 'high' | 'ultra' | 'epic'
export type DetailPick = DetailTier | 'auto'
/**
 * Epic (founder, 2026-10-08: "highly superior to Ultra, absolutely gorgeous"; 2026-12-14: "epic mode should be dedicated to
 * my s23 phone"): the flagship-phone tier, sized for the Samsung S23 (Adreno 740). Auto starts there on an Adreno 740+ phone only;
 * everywhere else it is opt-in
 */
export const DETAIL_TIERS: DetailTier[] = ['low', 'medium', 'high', 'ultra', 'epic']
export const DETAIL_PICKS: DetailPick[] = ['auto', ...DETAIL_TIERS]
export const DETAIL_KEY = 'rideplanner:world3d-detail'

export interface DetailLevel {
  tier: DetailTier
  /** Cap on the device pixel ratio (the canvas never renders above the device's own) */
  pixelRatio: number
  /** MSAA on the canvas (the plain render; the post path uses FXAA on 'full') */
  antialias: boolean
  /** Sun shadow map size, px */
  shadowMap: number
  /** Half size of the sun's shadow box around the rider, metres (one shadow map, no cascades) */
  shadowReachM: number
  /** Trees, houses and the rest cast shadows (otherwise the rider only) */
  shadowCasters: 'rider' | 'all'
  /** Fog distances, metres: how far you see (the terrain reaches 15 km) */
  fogNearM: number
  fogFarM: number
  /** Top post-processing tier; the governor steps down from here */
  post: 'full' | 'light'
  /** Anisotropic filtering on ground textures (capped by the GPU) */
  anisotropy: number
  /**
   * Geometry multipliers for the world build, over the Low counts (the phone world of step 1):
   * terrain points near the route and the far ring's cells, trees (forest, verges, rows,
   * hedges, orchards), houses (count cap and the facade-detail radius), verge flowers and
   * meadow tufts, ambient life (herds, birds, village life, cyclists, cars), and the distance
   * chunks stay drawn (trees, houses, fields, life cells)
   */
  terrainDensity: number
  treeDensity: number
  houseDensity: number
  flowerDensity: number
  lifeDensity: number
  drawDistance: number
  /**
   * Epic only (0 / false below): grass tufts near the rider (instanced blades, density over the
   * Epic base), rock outcrops on steep ground, strata on cliff faces, facade frames and roof ridge
   * caps on near houses, and the high-poly rider, bike and racers
   */
  grassDensity: number
  /** Opt in at world creation to layered vegetation and softer daylight on Epic. */
  enhancedVegetation?: boolean
  rocks: boolean
  strata: boolean
  houseFrames: boolean
  hiPolyRiders: boolean
  /** Budget guideline for the review stats */
  budget: { calls: number; tris: number }
}

export type DetailGeometry = Pick<DetailLevel, 'terrainDensity' | 'treeDensity' | 'houseDensity' | 'flowerDensity' | 'lifeDensity' | 'drawDistance' | 'grassDensity' | 'enhancedVegetation' | 'rocks' | 'strata' | 'houseFrames' | 'hiPolyRiders'>
/**
 * Picked against the tier budgets below under SwiftShader (review tool --detail), High kept
 * sane for an Adreno 740 (Samsung S23) until real-device fps come in: denser trees and flowers
 * add triangles more than draw calls (instanced per cell), life and draw distance add calls
 */
const BASE_EXTRAS = { grassDensity: 0, rocks: false, strata: false, houseFrames: false, hiPolyRiders: false }
/** F1: rock outcrops laid per R0 cell: Epic 160 (half v1's 320: a phone tier), High and Ultra 40 (the ledger does not price rocks: 120 drew +24k on Alpe km 9 at High), Low and Medium none */
export const rockCapFor = (g: Pick<DetailGeometry, 'rocks' | 'strata'> & { terrainDensity?: number }): number => {
  if (!g.rocks) return 0
  if (g.strata) return 160
  if (g.terrainDensity !== undefined) {
    if (g.terrainDensity <= 1.05) return 18
    if (g.terrainDensity <= 1.45) return 32
  }
  return 48
}
export const GEOMETRY: Record<DetailTier, DetailGeometry> = {
  low: { terrainDensity: 1, treeDensity: 1, houseDensity: 1, flowerDensity: 1, lifeDensity: 1, drawDistance: 1, ...BASE_EXTRAS, rocks: true },
  medium: { terrainDensity: 1.3, treeDensity: 1.3, houseDensity: 1.3, flowerDensity: 1.3, lifeDensity: 1.3, drawDistance: 1.15, ...BASE_EXTRAS, rocks: true },
  // F1: High shows the rock outcrops too (rockCap per cell, see below); the kit of the verge is on from High up
  high: { terrainDensity: 1.8, treeDensity: 1.8, houseDensity: 1.8, flowerDensity: 1.8, lifeDensity: 1.6, drawDistance: 1.3, ...BASE_EXTRAS, rocks: true },
  ultra: { terrainDensity: 2.5, treeDensity: 2.5, houseDensity: 2.5, flowerDensity: 2.5, lifeDensity: 2.2, drawDistance: 1.6, ...BASE_EXTRAS, rocks: true },
  // Epic, the S23 tier: Ultra's world a third denser (the painted look's groves and verges), grass tufts near the rider, a longer
  // draw distance and the extras, inside a phone budget (S23 holds Ultra at 60 fps; Epic aims at a steady 45+)
  epic: { terrainDensity: 3.5, treeDensity: 3.4, houseDensity: 3, flowerDensity: 3.4, lifeDensity: 2.5, drawDistance: 1.9, grassDensity: 0.6, rocks: true, strata: true, houseFrames: true, hiPolyRiders: true },
}

/** Rich base: side roads reach further and the road paint stays sharp further out (High and Ultra) */
export function richBase(d: Pick<DetailLevel, 'tier'>): boolean {
  return d.tier === 'high' || d.tier === 'ultra' || d.tier === 'epic'
}

export const DETAIL_LEVELS: Record<DetailTier, DetailLevel> = {
  low: { tier: 'low', pixelRatio: 1.25, antialias: false, shadowMap: 512, shadowReachM: 9, shadowCasters: 'rider', fogNearM: 500, fogFarM: 12000, post: 'light', anisotropy: 2, ...GEOMETRY.low, budget: { calls: 150, tris: 450_000 } },
  medium: { tier: 'medium', pixelRatio: 1.5, antialias: false, shadowMap: 1024, shadowReachM: 64, shadowCasters: 'all', fogNearM: 600, fogFarM: 14000, post: 'light', anisotropy: 4, ...GEOMETRY.medium, budget: { calls: 200, tris: 800_000 } },
  high: { tier: 'high', pixelRatio: 2, antialias: true, shadowMap: 2048, shadowReachM: 70, shadowCasters: 'all', fogNearM: 600, fogFarM: 14000, post: 'full', anisotropy: 4, ...GEOMETRY.high, budget: { calls: 300, tris: 1_500_000 } },
  ultra: { tier: 'ultra', pixelRatio: 3, antialias: true, shadowMap: 4096, shadowReachM: 110, shadowCasters: 'all', fogNearM: 900, fogFarM: 14500, post: 'full', anisotropy: 8, ...GEOMETRY.ultra, budget: { calls: 400, tris: 2_500_000 } },
  // The S23's rendering: Ultra's (it holds 60 fps there) with MSAA (near free on a tiler) and soft shadows
  epic: { tier: 'epic', pixelRatio: 3, antialias: true, shadowMap: 4096, shadowReachM: 110, shadowCasters: 'all', fogNearM: 900, fogFarM: 14500, post: 'full', anisotropy: 8, ...GEOMETRY.epic, budget: { calls: 450, tris: 3_500_000 } },
}

export interface GpuCaps {
  /** UNMASKED_RENDERER_WEBGL (or RENDERER when masked), '' when unknown */
  renderer: string
  maxTextureSize: number
  /** A phone or small tablet (small screen or touch-first) */
  mobile: boolean
  cores?: number
}

/**
 * The tier Auto starts from for a GPU (the warm-up probe steps it down when the frames do not
 * keep up). Ultra: this generation's flagships (Adreno 740+, the S23 holds Ultra at a steady
 * 60 fps; Immortalis; Xclipse 940+; desktop RTX 30+/RX 6000+). High: last generations'
 * flagships (Adreno 650-73x, Mali-G710+ and G78, Xclipse 920/930, Apple GPUs: Safari reports
 * every Apple GPU as "Apple GPU"), other desktop discrete GPUs. Medium: recent mid-range and
 * integrated parts. Low: older phones and software renderers. A masked renderer decides by the caps
 */
export function tierForGpu(caps: GpuCaps): DetailTier {
  const r = caps.renderer.toLowerCase()
  if (/swiftshader|llvmpipe|softpipe|software|microsoft basic/.test(r)) return 'low'
  const adreno = r.match(/adreno[^\d]*(\d{3,4})/)
  if (adreno) {
    const n = Number(adreno[1])
    if (n >= 740) return caps.mobile ? 'epic' : 'ultra'
    if (n >= 650) return 'high'
    if (n >= 640) return 'medium'
    return 'low'
  }
  if (r.includes('immortalis')) return 'ultra'
  const mali = r.match(/mali-?\s*g(\d{2,3})/)
  if (mali) {
    const n = Number(mali[1])
    // Valhall gen 4+ (G710, G715, G720, G925...) and the G78 are high; G610/G615/G77 medium; G52/G57/G72/G76 low
    if (n >= 700 || n === 78) return 'high'
    if (n >= 600 || n === 77) return 'medium'
    return 'low'
  }
  if (/mali-?\s*t\d/.test(r) || r.includes('powervr') || r.includes('videocore')) return 'low'
  const xclipse = r.match(/xclipse\s*(\d{3})/)
  if (xclipse) return Number(xclipse[1]) >= 940 ? 'ultra' : 'high'
  if (r.includes('xclipse')) return 'high'
  const apple = r.match(/apple\s*(a|m)(\d+)/)
  if (apple) return apple[1] === 'm' || Number(apple[2]) >= 15 ? 'high' : 'medium'
  if (r.includes('apple')) return 'high'
  if (/rtx\s*[3-9]\d{3}|radeon\s*rx\s*[6-9]\d{3}/.test(r)) return 'ultra'
  if (/nvidia|geforce|quadro|rtx|gtx|radeon\s*(rx|pro|r9)|\barc\b|amd\s*radeon\s*(rx|pro)/.test(r)) return 'high'
  if (/intel|uhd|iris|hd graphics|radeon/.test(r)) return 'medium'
  // Unknown or masked: decide by the caps (flagship phones of the last years report 16384)
  if (caps.mobile) {
    const cores = caps.cores ?? 8
    if (caps.maxTextureSize >= 16384 && cores >= 8) return 'high'
    return caps.maxTextureSize >= 8192 && cores >= 8 ? 'medium' : 'low'
  }
  return caps.maxTextureSize >= 16384 ? 'high' : 'medium'
}

/** Opt-in tiers: Auto starts there only where tierForGpu says so (Epic: the S23 class of phone) */
export const OPT_IN_TIERS: readonly DetailTier[] = ['epic']

/** One tier lower (Low stays Low) */
export function tierBelow(t: DetailTier): DetailTier {
  return DETAIL_TIERS[Math.max(0, DETAIL_TIERS.indexOf(t) - 1)]
}

/**
 * Warm-up probe on Auto: once the world is ready in preview, the first WARMUP_SKIP fps readings
 * (one every ~0.6 s) settle, the next WARMUP_SAMPLES decide. Under WARMUP_MIN_FPS (median, so
 * one streaming hitch does not count) the tier steps down one and the probe runs again on the
 * new build; the frame-time governor in post.ts stays the safety net during the ride
 */
export const WARMUP_SKIP = 2
export const WARMUP_SAMPLES = 6
export const WARMUP_MIN_FPS = 45

/** The tier after a warm-up: the same when the median fps holds, one lower when it does not */
export function warmupVerdict(fps: number[], tier: DetailTier, target = WARMUP_MIN_FPS): DetailTier {
  if (!fps.length) return tier
  const s = [...fps].sort((a, b) => a - b)
  const mid = s.length >> 1
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
  return median < target ? tierBelow(tier) : tier
}

/** Auto's stepped-down tier, remembered per GPU for AUTO_DAYS so the next visit starts there */
export const AUTO_KEY = 'rideplanner:world3d-auto'
export const AUTO_DAYS = 14

/**
 * The tier Auto starts from: the GPU's, or the warm-up's remembered step-down for this same
 * renderer (never above the GPU's own tier). Unreadable or blocked storage: the GPU's
 */
export function autoTierFor(caps: GpuCaps, storage: Pick<Storage, 'getItem'> | null, now: number): DetailTier {
  const gpuTier = tierForGpu(caps)
  try {
    const v = JSON.parse(storage?.getItem(AUTO_KEY) ?? 'null') as { renderer?: string; tier?: string; at?: number } | null
    if (!v || v.renderer !== caps.renderer || typeof v.at !== 'number' || now - v.at > AUTO_DAYS * 86_400_000) return gpuTier
    const i = DETAIL_TIERS.indexOf(v.tier as DetailTier)
    return i < 0 ? gpuTier : DETAIL_TIERS[Math.min(i, DETAIL_TIERS.indexOf(gpuTier))]
  } catch {
    return gpuTier
  }
}

/** Remember the warm-up's step-down for this renderer (blocked storage: this view only) */
export function writeAutoTier(storage: Pick<Storage, 'setItem'> | null, renderer: string, tier: DetailTier, now: number): void {
  try {
    storage?.setItem(AUTO_KEY, JSON.stringify({ renderer, tier, at: now }))
  } catch {
    // Blocked storage: nothing to do
  }
}

/** The level for a pick (Auto resolves through the GPU, or the tier the warm-up settled on) */
export function detailFor(pick: DetailPick, caps: GpuCaps, auto: DetailTier = tierForGpu(caps)): DetailLevel {
  return DETAIL_LEVELS[pick === 'auto' ? auto : pick]
}

/** The remembered pick ('auto' when none, unreadable or blocked) */
export function readDetailPick(storage: Pick<Storage, 'getItem'> | null): DetailPick {
  try {
    const v = storage?.getItem(DETAIL_KEY) ?? null
    return (DETAIL_PICKS as string[]).includes(v ?? '') ? (v as DetailPick) : 'auto'
  } catch {
    return 'auto'
  }
}

/** Remember a pick (blocked storage: the pick holds for this view only) */
export function writeDetailPick(storage: Pick<Storage, 'setItem'> | null, pick: DetailPick): void {
  try {
    storage?.setItem(DETAIL_KEY, pick)
  } catch {
    // Blocked storage: nothing to do
  }
}

/** The GPU as WebGL reports it (browser only); one throwaway context, read once per page */
let cachedCaps: GpuCaps | null = null
export function probeGpu(): GpuCaps {
  if (cachedCaps) return cachedCaps
  const minSide = Math.min(window.screen?.width ?? 1024, window.screen?.height ?? 768)
  const mobile = minSide < 600 || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && minSide < 900)
  let renderer = ''
  let maxTextureSize = 4096
  try {
    const cv = document.createElement('canvas')
    const gl = (cv.getContext('webgl2') || cv.getContext('webgl')) as WebGLRenderingContext | null
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      renderer = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '')
      maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || maxTextureSize
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  } catch {
    // No WebGL info: the caps fallback decides
  }
  cachedCaps = { renderer, maxTextureSize, mobile, cores: navigator.hardwareConcurrency || undefined }
  return cachedCaps
}

// World v2 PF1: the biome's air. The ground takes the biome's paint through vertex colour (ground-look.ts); the sky, the haze, the
// key light and the shadow take it here, as a MODIFIER on whatever light part the rider picked (Light picker, ?w3dlight, the real
// sun): the part keeps its hour, its sun direction and its luma; the biome pulls the hue (sky stops, haze, key, shadow), thins or
// thickens the haze and, for Canary / Atlantic / northern, hardens or softens the contrast. Never a part of its own (founder
// 2026-10-17: "Rider should be able to ride any time of the day").
//
// The six vec3 uniforms (sky top, mid, horizon, haze, key, shadow) live in BIOME_AIR_UNIFORMS and ease toward the camera cell's
// biome over about 60 s, with hysteresis on which biome counts (switch at 0.6 / 0.4). 0 draw calls, 0 textures.
import * as THREE from 'three'
import { AIR, paletteRow, type BiomeId, type PaletteRow } from '../shared/biome-palette'
import type { Season } from '../shared/season'
import { mixLight, type Light } from '../shared-scene/gouache'
import { setFarHaze } from './far-haze'
import { overcastWeight, WEATHER2_UNIFORMS } from './weather-v2'
import { NIGHT_UNIFORMS } from './painted-night'

/** The camera cell's top two biomes and the second's share 0..1 (ground-look.ts mixAt) */
export interface AirMix {
  a: BiomeId
  b: BiomeId | null
  t: number
}

/** How far the biome pulls each stop toward its own hue (luma kept) */
export const AIR_STRENGTH = { sky: 0.5, haze: 0.55, shadow: 0.5 }
/** Seconds the air takes to settle on a new biome (about 95 % after this long) */
export const AIR_EASE_S = 60

export interface AirState {
  skyTop: THREE.Color
  skyMid: THREE.Color
  skyBot: THREE.Color
  haze: THREE.Color
  key: THREE.Color
  shadow: THREE.Color
  /** 0 = no biome air (the temperate fallback: today's frame), 1 = full */
  amt: number
  /** Share of fog at 10 km (section 3), 0..1 */
  hazeDensity: number
  keyK: number
  hemiK: number
  sunK: number
  contrastK: number
  /** PF1b: how much of the part's own colour strength the tint keeps, 0..1 (soft biomes keep little: grey-blue is their point) */
  satKeep: number
  /** S3: the biome's sea colour and how much of it the water takes (0 = today's water, rows with no `sea`) */
  sea: THREE.Color
  seaAmt: number
  /** S3: the tones the shore reflection band paints in: wood, meadow, rock, facade (from the row; defaults for the temperate fallback) */
  tones: THREE.Color[]
  /** S6: the sky's overcast share 0..1 (the biome's grey: strong where satKeep is high) and the snow caps' amount 0..1; both ease with the air */
  overcast: number
  caps: number
}

/** The six vec3 uniforms (and the floats beside them), shared like FX in gouache.ts */
export const BIOME_AIR_UNIFORMS = {
  airSkyTop: { value: new THREE.Color('#7C9AD6') },
  airSkyMid: { value: new THREE.Color('#D4C8DC') },
  airSkyBot: { value: new THREE.Color('#EEDDE2') },
  airHaze: { value: new THREE.Color('#A9BBD8') },
  airKey: { value: new THREE.Color('#FFF1DC') },
  airShadow: { value: new THREE.Color('#5C6898') },
  airAmt: { value: 0 },
  /** S3: the eased sea colour, its amount, and the four shore-band tones (wood, meadow, rock, facade) */
  airSea: { value: new THREE.Color('#4C9CBC') },
  airSeaAmt: { value: 0 },
  airTones: { value: [new THREE.Color('#4f6e45'), new THREE.Color('#8aa35a'), new THREE.Color('#b9b1a3'), new THREE.Color('#e6dcc8')] },
}

const DEFAULT_TONES = ['#4f6e45', '#8aa35a', '#b9b1a3', '#e6dcc8']
const WHITE = '#ffffff'
/** The pale facade tone of a place: the row's rock, a quarter of the way to white (no new hex) */
const facadeOf = (rock: string): THREE.Color => new THREE.Color(rock).lerp(new THREE.Color(WHITE), 0.25)

export const neutralAir = (): AirState => ({
  skyTop: new THREE.Color('#ffffff'), skyMid: new THREE.Color('#ffffff'), skyBot: new THREE.Color('#ffffff'), haze: new THREE.Color('#ffffff'),
  key: new THREE.Color('#ffffff'), shadow: new THREE.Color('#ffffff'), amt: 0, hazeDensity: 0.3, keyK: 0, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0, overcast: 0, caps: 0,
  sea: new THREE.Color('#4C9CBC'), seaAmt: 0, tones: DEFAULT_TONES.map((h) => new THREE.Color(h)),
})

/** The air of one biome in a season (neutral for the fallback) */
export function airOf(id: BiomeId, season: Season): AirState {
  if (id === 'temperate') return neutralAir()
  const p: PaletteRow = paletteRow(id, season)
  const a = AIR[id]
  return {
    skyTop: new THREE.Color(p.skyTop),
    skyMid: new THREE.Color(p.skyTop).lerp(new THREE.Color(p.skyHorizon), 0.55),
    skyBot: new THREE.Color(p.skyHorizon),
    haze: new THREE.Color(p.haze),
    key: new THREE.Color(a.key),
    shadow: new THREE.Color(a.shadow),
    amt: 1,
    hazeDensity: a.haze,
    keyK: a.keyK,
    hemiK: a.hemiK,
    sunK: a.sunK,
    contrastK: a.contrastK,
    satKeep: a.satKeep,
    overcast: 0,
    caps: 0,
    sea: new THREE.Color(p.sea ?? '#4C9CBC'),
    seaAmt: p.sea ? 1 : 0,
    tones: [new THREE.Color(p.broad).lerp(new THREE.Color(p.conifer), 0.5), new THREE.Color(p.meadow), new THREE.Color(p.rock), facadeOf(p.rock)],
  }
}

const cdist = (a: THREE.Color, b: THREE.Color) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)
const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b

/** Pulls `c` toward the hue of `target` by k, keeping c's luma (so dusk stays dusk, noon stays noon) */
function tintLuma(c: THREE.Color, target: THREE.Color, k: number): void {
  if (k <= 0) return
  const lt = luma(target)
  const f = lt > 1e-4 ? luma(c) / lt : 1
  const t = new THREE.Color(Math.min(1, target.r * f), Math.min(1, target.g * f), Math.min(1, target.b * f))
  c.lerp(t, k)
}

/** Distance from the luma grey, linear (how coloured a stop is) */
const chroma = (c: THREE.Color): number => Math.hypot(c.r - luma(c), c.g - luma(c), c.b - luma(c))

/**
 * tintLuma that gives back `keep` of the colour strength the pull took away: the hue goes to the biome's, a golden horizon stays
 * golden and a blue sky stays blue (the rows' sky and haze are late-morning tones and paler than the dawn / golden parts, so a plain
 * pull alone made every hour paler). A target more coloured than the stop still adds colour. Luma is unchanged either way.
 */
function tintKeep(c: THREE.Color, target: THREE.Color, k: number, keep: number): void {
  if (k <= 0) return
  const c0 = chroma(c)
  tintLuma(c, target, k)
  const c1 = chroma(c)
  if (keep <= 0 || c1 >= c0 || c1 < 1e-5) return
  // Capped at x2: where the pull cancels the colour (pale blue + cream) the stop stays near neutral instead of a random tint
  const s = Math.min(2, 1 + (c0 / c1 - 1) * Math.min(1, keep))
  const y = luma(c)
  c.setRGB(Math.min(1, Math.max(0, y + (c.r - y) * s)), Math.min(1, Math.max(0, y + (c.g - y) * s)), Math.min(1, Math.max(0, y + (c.b - y) * s)))
}

/** The overcast pull of a state, 0..1: the overcast share times the biome's weight (weather-v2.ts overcastWeight) */
export function overcastPull(s: Pick<AirState, 'overcast' | 'satKeep'>): number {
  return s.overcast * overcastWeight(s.satKeep)
}

/**
 * The rider's light with the biome's air on it: returns a new Light, the input is untouched. `k` is the state's own amount
 * (a state half way to the fallback has amt 0.5), so the same code serves the settled biome and the 60 s ease.
 */
export function airLight(base: Light, s: AirState, str: { sky: number; haze: number; shadow: number } = AIR_STRENGTH): Light {
  const k = s.amt
  if (k <= 0.001) return base
  const l = mixLight(base, base, 0)
  // S6: under a grey sky the biome's hue is what is left of the colour: the pull goes up where the biome keeps its colour (satKeep high:
  // med-coast, garrigue, Canary) and gently where it is grey already (Atlantic, northern); the colour the pull gives back shrinks
  const oc = overcastPull(s)
  const keep = s.satKeep * (1 - 0.5 * oc)
  tintKeep(l.top, s.skyTop, Math.min(1, str.sky * k * (1 + 1.4 * oc)), keep)
  tintKeep(l.mid, s.skyMid, Math.min(1, str.sky * k * (1 + 1.4 * oc)), keep)
  tintKeep(l.bot, s.skyBot, Math.min(1, str.sky * k * (1 + 1.4 * oc)), keep)
  tintKeep(l.fog, s.haze, Math.min(1, str.haze * k * (1 + 1.4 * oc)), keep)
  // S5: the moon keeps its cool colour (the biome's warm key is the sun's)
  const keyNight = s.keyK * k * (1 - 0.8 * NIGHT_UNIFORMS.night.value)
  tintLuma(l.sun, s.key, keyNight)
  tintLuma(l.grade.highlight, s.key, keyNight)
  tintKeep(l.grade.shadow, s.shadow, Math.min(1, str.shadow * k * (1 + 1.0 * oc)), keep)
  // Shadow lift (soft biomes) or a darker, harder shade (Canary): the sky light and the key trade strength, the grade follows
  l.hemiI *= 1 + (s.hemiK - 1) * k
  l.sunI *= 1 + (s.sunK - 1) * k
  l.grade.contrast *= 1 + (s.contrastK - 1) * k
  // Haze density (FX.hFog is a uniform already): the row's density against the typical 0.3, 60 % of the way, hazeAmt 40 %
  const ratio = Math.max(0.33, Math.min(2, s.hazeDensity / 0.3))
  l.haze *= 1 + (ratio - 1) * 0.6 * k
  l.grade.hazeAmt = Math.min(0.6, l.grade.hazeAmt * (1 + (ratio - 1) * 0.4 * k))
  return l
}

const lerpState = (a: AirState, b: AirState, k: number): void => {
  // Heading for no air (the fallback), the colours stay and only the amount fades: the stops never drift through white
  if (b.amt > 0.001) {
    a.skyTop.lerp(b.skyTop, k)
    a.skyMid.lerp(b.skyMid, k)
    a.skyBot.lerp(b.skyBot, k)
    a.haze.lerp(b.haze, k)
    a.key.lerp(b.key, k)
    a.shadow.lerp(b.shadow, k)
  }
  // S3: the sea colour stays when heading for a row with no sea (only the amount fades); the tones always ease
  if (b.seaAmt > 0.001) a.sea.lerp(b.sea, k)
  for (let i = 0; i < a.tones.length; i++) a.tones[i].lerp(b.tones[i], k)
  for (const f of ['seaAmt', 'amt', 'hazeDensity', 'keyK', 'hemiK', 'sunK', 'contrastK', 'satKeep', 'overcast', 'caps'] as const) a[f] += (b[f] - a[f]) * k
}

export interface BiomeAir {
  /** The biome the air is settling on (hysteresis applied) */
  readonly primary: BiomeId
  readonly state: AirState
  /** Feeds the camera cell's mix; returns true when the target biome or season changed */
  setMix(mix: AirMix, season: Season): boolean
  /** Eases the state; returns true while it still moves (the caller re-applies the light) */
  step(dt: number): boolean
  /** Snaps to the target (the first frame, a forced review biome) */
  snap(): void
  /** S6: the weather's overcast share and the snow caps' target (0..1), eased with the air */
  setWeather(overcast: number, caps: number): boolean
  modify(base: Light): Light
}

/** Hysteresis: the pair's second takes over above 0.6 and gives back below 0.4 */
export function hysteresis(current: BiomeId, mix: AirMix): BiomeId {
  if (!mix.b) return mix.a
  if (current === mix.a) return mix.t > 0.6 ? mix.b : mix.a
  if (current === mix.b) return mix.t < 0.4 ? mix.a : mix.b
  return mix.t >= 0.5 ? mix.b : mix.a
}

export function createBiomeAir(initial: BiomeId = 'temperate', season: Season = 'summer'): BiomeAir {
  let primary = initial
  let seasonNow = season
  let wxOver = 0
  let wxCaps = 0
  const aim = (id: BiomeId, se: Season): AirState => {
    const a = airOf(id, se)
    a.overcast = wxOver
    a.caps = wxCaps
    return a
  }
  let target = aim(primary, season)
  const state = airOf(primary, season)
  const publish = () => {
    const u = BIOME_AIR_UNIFORMS
    u.airSkyTop.value.copy(state.skyTop)
    u.airSkyMid.value.copy(state.skyMid)
    u.airSkyBot.value.copy(state.skyBot)
    u.airHaze.value.copy(state.haze)
    u.airKey.value.copy(state.key)
    u.airShadow.value.copy(state.shadow)
    u.airAmt.value = state.amt
    u.airSea.value.copy(state.sea)
    u.airSeaAmt.value = state.seaAmt
    for (let i = 0; i < 4; i++) u.airTones.value[i].copy(state.tones[i])
    // F5: the far rings' haze steps follow the eased density
    setFarHaze(state.hazeDensity)
    WEATHER2_UNIFORMS.wxCaps.value = state.caps
  }
  publish()
  return {
    get primary() {
      return primary
    },
    state,
    setMix(mix, se) {
      const next = hysteresis(primary, mix)
      if (next === primary && se === seasonNow) return false
      primary = next
      seasonNow = se
      target = aim(primary, se)
      return true
    },
    setWeather(overcast, caps) {
      if (overcast === wxOver && caps === wxCaps) return false
      wxOver = overcast
      wxCaps = caps
      target.overcast = overcast
      target.caps = caps
      return true
    },
    step(dt) {
      const dist = Math.abs(state.amt - target.amt) + cdist(state.skyTop, target.skyTop) + cdist(state.haze, target.haze) + cdist(state.key, target.key)
        + Math.abs(state.seaAmt - target.seaAmt) + cdist(state.sea, target.sea) * target.seaAmt + state.tones.reduce((t, c, i) => t + cdist(c, target.tones[i]), 0)
        + Math.abs(state.overcast - target.overcast) + Math.abs(state.caps - target.caps) + Math.abs(state.hazeDensity - target.hazeDensity) + Math.abs(state.hemiK - target.hemiK) + Math.abs(state.sunK - target.sunK)
      if (dist < 0.002) return false
      // A biome with no air yet (amt 0, white stops) must not tint through white on its way in: take the target's colours at once
      if (state.amt < 0.001 && target.amt > 0) {
        for (const f of ['skyTop', 'skyMid', 'skyBot', 'haze', 'key', 'shadow'] as const) state[f].copy(target[f])
        state.hazeDensity = target.hazeDensity
        state.keyK = target.keyK
        state.hemiK = target.hemiK
        state.sunK = target.sunK
        state.contrastK = target.contrastK
        state.satKeep = target.satKeep
      }
      // The sea likewise: a sea that had none yet takes the row's colour at once (it fades in by its amount)
      if (state.seaAmt < 0.001 && target.seaAmt > 0) state.sea.copy(target.sea)
      lerpState(state, target, 1 - Math.exp((-dt * 3) / AIR_EASE_S))
      publish()
      return true
    },
    snap() {
      lerpState(state, target, 1)
      publish()
    },
    modify: (base) => airLight(base, state),
  }
}

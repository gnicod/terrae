// World v2 sky rig: the options it takes and the rig it returns (split from sky-rig.ts, which builds it; the types are re-exported there).
import type * as THREE from 'three'
import type { RoutePoint } from '../engine/route-point'
import type { LocalProjection } from '../shared/projection'
import type { WeatherMood } from '../shared/world-weather'
import type { Track } from '../shared/route-track'
import type { Light, Season } from '../shared-scene/gouache'
import type { Weather2Info } from './weather-v2'
import type { V2LightSpec } from './painted-night'
import type { BiomeId } from '../shared/biome-palette'

export type WeatherState = Pick<WeatherMood, 'sky' | 'haze' | 'cloud'> & Partial<Pick<WeatherMood, 'wet' | 'precip'>>

export interface SkyRigOptions {
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  canvas: HTMLCanvasElement
  sun: THREE.DirectionalLight
  hemi: THREE.HemisphereLight
  proj: Pick<LocalProjection, 'toLocal'>
  points: readonly RoutePoint[]
  baseAlt: number
  season: Season
  light?: V2LightSpec
  nearFogM: number
  farFogM: number
  /** J13d: each light applied (the post pass grades with it) */
  onLight?: (l: Light) => void
  /** P10: the valley fog deck (amount 0..1, top world y) each time the light or the weather changes: the post pass draws it */
  onDeck?: (amt: number, top: number) => void
  /** P10: draw the sea of cloud on the deck's top (Medium and up, as v1) */
  cloudSea?: boolean
  /** Ground height at a far spot (the horizon rings), for the skyline's summits */
  demAt(x: number, z: number): number | null
  reducedMotion: boolean
}

export interface SkyRig {
  readonly sunDir: THREE.Vector3
  readonly weather: WeatherState | null
  setLight(spec: V2LightSpec): void
  setSeason(season: Season): void
  setWeather(mood: WeatherMood | null): void
  setBiome(biome: BiomeId): void
  setWind(toX: number, toZ: number, strength: number): void
  /** Per frame: the light grade, the dome and the clouds about the rider, the skyline against the camera */
  update(dt: number, rider: THREE.Vector3, camera: THREE.Camera, s: number, track: Track, sheltered?: boolean, scape?: number): void
  /** J13d: the fog distances of another detail tier (v1's DETAIL_LEVELS fogNearM / fogFarM; the weather scales them) */
  setFogDistances(nearM: number, farM: number): void
  /** J13d phase 3: the opening's aerial view (0) easing to the ride camera (1): no cumulus up there, the landmarks bigger and nearer; null = the ride */
  setOpening(k: number | null): void
  /** What the rig holds now (the review hooks) */
  /** The horizon banks drawn (info().banks without info's strings: the frame's stats read it) */
  banks(): number
  info(): { night: { amount: number; part: string }; weather2: Weather2Info; deck: { amt: number; top: number }; light: string; weather: string; fogNear: number; fogFar: number; clouds: number; banks: number; highSpecies: string; fair: boolean; snowing: boolean }
  dispose(): void
}

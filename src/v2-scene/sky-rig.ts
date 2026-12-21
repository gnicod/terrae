// World v2 sky rig (job J13): the sky dome, the sun and its light, the weather, the wind, the clouds, the skyline and the snow.
//
// v1 builds these inside world-scene.ts next to its post pass; v2 shares its post pass and the same builders (gouache.ts
// sky and glow, biome-sky.ts, sky-clouds.ts, skyline-scene.ts, snowfall.ts) on the plain scene. Nothing here is per cell: the light,
// the fog and the wind are scene-wide uniforms, so a weather or light change reaches every live cell and the far rings at once.
// The clouds and the skyline are keyed on the rider (their window of the route, their distance), not on a cell.
import { WEATHER2_INFO } from './weather-v2'
import * as THREE from 'three'
import { scenicDaylight } from '../shared-scene/scenic-look'
import { livingLight } from '../shared-scene/living-light'
import { rideAir } from '../shared-scene/ride-air'
import { weather2Off } from './weather-v2'
import { engineDebug } from '../engine/debug'
import type { Track } from '../shared/route-track'
import { biomeAt } from '../shared/biome'
import { houseZone } from '../shared/zones'
import { monthForPick } from '../shared/season'
import { SKYLINE_FROM_M, skylineFor } from '../shared/skyline'
import { snowFalling, type DayPart } from '../shared/atmosphere'
import { inversionDeck } from '../shared/atmosphere'
import { deckFor } from './deck'
import { waterTimeScale } from '../shared/motion'
import { approach, visibilityScale, type WeatherMood } from '../shared/world-weather'
import { setAlpenglow } from '../shared-scene/alpenglow'
import { NIGHT_STATE, NIGHT_UNIFORMS, moonUpOfSpec, nightOfSpec, nightOff, nightWeather, v2NightLightForSpec, type V2LightSpec } from './painted-night'
import { DOME_NIGHT, patchDomeNight } from './dome-night'
import { DEFAULT_LIGHT, FX, WIND_DIR, WIND_UNIFORMS, makeSky, makeSunGlow, makeToon, mixLight, setFxLightTints, skyRamp, smoothstep, type Light, type Season } from '../shared-scene/gouache'
import { biomeSky, cloudCover, weatherSky } from '../shared-scene/biome-sky'
import { makeClouds, type Clouds } from '../shared-scene/sky-clouds'
import { backdropOff, bindLongViewDome, longViewOn, unbindLongViewDome } from './far-haze'
import { bankSky } from './horizon-banks'
import { horizonBot, setRamp } from './gouache-air'
import { makeSkyline, type Skyline } from '../shared-scene/skyline-scene'
import { makeSnowfall, SNOWFALL } from '../shared-scene/snowfall'
import { WATER_UNIFORMS } from '../shared-scene/water-material'
import { CLOUD_SHADOW, updateCloudShadows } from '../shared-scene/cloud-shadow'
import { CLOUD_SEA, makeCloudSea } from '../shared-scene/cloud-sea'
import { snapShadowCentre } from './shadow-snap'
import { GRADE_STATE } from './painted-light'
import { FACADE_STATE } from './facade'
import type { BiomeId } from '../shared/biome-palette'
import { createHighClouds, patchPaintedSky, publishPaintedSky, skyDramaOff, type HighCloudsHandle } from './painted-sky'

/** The opening's landmarks: drawn from 1.5 km and 4 times bigger in the aerial view (v1 world-scene.ts) */
const SKYLINE_AERIAL_BOOST = 4
const SKYLINE_AERIAL_NEAR_M = 1500
/** The clouds drift this fast at the default breeze, metres a second */
const CLOUD_DRIFT_MS = 3
/** The horizon banks' ring turns this fast at the default breeze, radians a second (8 m a second at 40 km) */
const BANK_DRIFT_RAD_S = 2e-4
/** A light change grades over this long, seconds */
const LIGHT_FADE_S = 1.2
/** The clouds' shade on the ground, as v1 (world-scene.ts CLOUD_SHADOW_K) */
const CLOUD_SHADOW_K = 0.42

export type { SkyRig, SkyRigOptions, WeatherState } from './sky-rig-types'
import type { SkyRig, SkyRigOptions, WeatherState } from './sky-rig-types'

export function createSkyRig(o: SkyRigOptions): SkyRig {
  const { scene, sun, hemi } = o
  let season = o.season
  // ?w3dnight=off: the night part and the Auto light's night band do not exist (the dusk floor of v1's bands)
  const noNight = nightOff()
  const asDusk = (spec: V2LightSpec): V2LightSpec => (noNight && spec === 'night' ? 'dusk' : spec)
  let lightSpec: V2LightSpec = asDusk(o.light ?? DEFAULT_LIGHT)
  const mid = o.points[Math.floor(o.points.length / 2)] ?? o.points[0]
  const lng = mid?.lng ?? 0
  const lat = mid?.lat ?? 0
  const skyInfo = houseZone(lng, lat, 0) === 'generic' ? biomeAt(lng, lat, o.baseAlt) : null
  // ?w3dweather=<partly|overcast|fog|rain|snow|storm> in dev: a review override that the live weather never replaces
  const param = engineDebug().weather
  const pinned = !!param && ['partly', 'overcast', 'fog', 'rain', 'snow', 'storm'].includes(param)
  let weather: WeatherState | null = pinned
    ? { sky: param as WeatherMood['sky'], haze: param === 'fog' ? 0.8 : 0.2, cloud: param === 'partly' ? 0.5 : 1 }
    : null
  const lightOf = (spec: V2LightSpec, se: Season): Light => {
    const l = v2NightLightForSpec(spec, se)
    const local = skyInfo ? biomeSky(l, skyInfo, monthForPick(se, lat), o.baseAlt) : l
    const n = nightOfSpec(spec)
    const b = scenicDaylight(local, spec, n)
    if (!weather) return b
    // S5: the weather over the night keeps the night's luma (its greys are day greys)
    if (n <= 0) return weatherSky(b, weather)
    const before = mixLight(b, b, 0)
    return nightWeather(before, weatherSky(b, weather), n, weather.sky)
  }
  const L = lightOf(lightSpec, season)
  const sunDir = new THREE.Vector3()
  const shafts = livingLight(scene, sunDir)
  const shadowCentre = new THREE.Vector3()
  const aimSun = (l: Light) => {
    const el = (l.el * Math.PI) / 180
    const az = (l.az * Math.PI) / 180
    sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az))
  }
  aimSun(L)
  const fog = scene.fog as THREE.Fog
  const toon = makeToon()

  const sky = makeSky(sunDir, L, true)
  // (the look sweep in create-world-v2.ts leaves the sky's own shaders alone: v2-look.ts)
  sky.userData.lookSkip = true
  // The tags of the founder's hide switches (hide-switches.ts)
  sky.userData.hide = 'sky'
  scene.add(sky)
  // LV2: the long view's far haze ends on the dome's colour along each view ray (far-haze.ts LONG_SKY_UNIFORMS read these live)
  if (longViewOn()) bindLongViewDome((sky.material as THREE.ShaderMaterial).uniforms)
  const glow = makeSunGlow(L)
  glow.userData.lookSkip = true
  glow.userData.hide = 'sky'
  scene.add(glow)
  scene.add(sun.target)
  // S5b: the stars, the moon and the town glow are terms of the dome's own fragment (dome-night.ts: no extra draw, v1's makeSky untouched)
  if (!noNight) {
    patchDomeNight(sky.material as THREE.ShaderMaterial)
    DOME_NIGHT.px.value = Math.min(2, Math.max(1, o.renderer.getPixelRatio()))
  }
  const air = rideAir(scene, sky.material as THREE.ShaderMaterial, o.reducedMotion)
  // The concept frames' sky is a clean painted gradient: keep only a trace of the fair-weather veil
  air.setVeil(0.15)
  const sky2 = !skyDramaOff()
  if (sky2) patchPaintedSky(sky.material as THREE.ShaderMaterial)
  let biomeNow: BiomeId = 'temperate'
  const highClouds: HighCloudsHandle | null = sky2
    ? createHighClouds(Math.round((o.points[0]?.lng ?? 0) * 1000 + (o.points[0]?.lat ?? 0) * 1000 + o.points.length * 17), biomeNow, weather?.sky ?? null)
    : null
  if (highClouds) scene.add(highClouds.mesh)

  // The wind: the default breeze, or ?w3dwind=<toward degrees from north>,<strength> in dev
  WIND_UNIFORMS.windDir.value.copy(WIND_DIR).normalize()
  WIND_UNIFORMS.windK.value = 1
  WATER_UNIFORMS.flow.value.copy(WIND_UNIFORMS.windDir.value)
  const wp = engineDebug().wind
  if (wp) {
    const a = (wp[0] * Math.PI) / 180
    WIND_UNIFORMS.windDir.value.set(Math.sin(a), -Math.cos(a))
    WATER_UNIFORMS.flow.value.copy(WIND_UNIFORMS.windDir.value)
    WIND_UNIFORMS.windK.value = Math.max(0, Math.min(3, wp[1]))
  }

  // Clouds over the rider's stretch of the route (a new track, a swapped route, rebuilds them)
  const cover = skyInfo ? cloudCover(skyInfo, monthForPick(season, lat), season) : 1
  let clouds: Clouds | null = null
  let cloudsFor: Track | null = null
  let cloudX = 0
  let cloudZ = 0
  let bankDrift = 0
  // The fair-weather cumulus only under a fair sky; their shade on the ground follows the cover (v1 applyWeatherShade)
  const applyCloudFair = () => {
    clouds?.setFair(!weather || weather.sky === 'clear' || weather.sky === 'partly')
    CLOUD_SHADOW.csCover.value = !weather ? 0.6 * cover : weather.sky === 'clear' || weather.sky === 'partly' ? Math.min(0.9, weather.cloud) : 0
  }
  const buildClouds = (track: Track) => {
    if (clouds) {
      scene.remove(clouds)
      clouds.geometry.dispose()
      ;(clouds.material as THREE.Material).dispose()
    }
    clouds = makeClouds(track, toon, cover, false, false, !backdropOff())
    clouds.userData.lookSkip = true
    clouds.userData.hide = 'clouds'
    scene.add(clouds)
    cloudsFor = track
    applyCloudFair()
  }

  // The opening (v1 world-scene.ts SKYLINE_AERIAL_*): from the air the iconic summits read from 1.5 km and 4 times bigger
  let opening: number | null = null
  // V2 terrain and the fallback summit elevations both use absolute metres.
  const skyline: Skyline = makeSkyline(skylineFor(o.points), o.proj, 0, toon, o.demAt)
  scene.add(skyline.group)
  const snow = makeSnowfall()
  snow.userData.lookSkip = true
  snow.userData.hide = 'snow'
  scene.add(snow)

  let nearFogM = o.nearFogM
  let farFogM = o.farFogM
  let visibility = visibilityScale(weather?.sky)
  const weatherFog = () => {
    const k = visibility
    fog.near = nearFogM * Math.min(1, k * 2)
    fog.far = farFogM * k
  }
  const banks = () => (clouds?.userData.backdrop as { banks?: number } | undefined)?.banks ?? 0
  const lightName = () => `${season} ${typeof lightSpec === 'string' ? lightSpec : 'auto'}`
  // P3: pink on the high pale rock and snow at dawn and dusk (alpenglow.ts). v2's world height is the true altitude: baseAlt 0
  let lowest = Infinity
  for (const p of o.points) lowest = Math.min(lowest, p.elevation)
  // P10: the valley fog deck (deck.ts, v1's atmoFor rule) over the route's lowest road, on the light that is aimed at
  const airInfo = skyInfo ?? biomeAt(lng, lat, o.baseAlt)
  const deck = { amt: 0, top: -1e6 }
  const deckFrom = (l: Light) => {
    const part: DayPart = typeof lightSpec === 'string' ? lightSpec : lightSpec.from
    const d = deckFor({ season, part, elDeg: l.el, dryness: airInfo.dryness, biome: airInfo.biome, weatherSky: weather?.sky ?? null, lng, lat, minY: Number.isFinite(lowest) ? lowest : 0 })
    deck.amt = d.amt
    deck.top = d.top
    o.onDeck?.(deck.amt * deckBack, deck.top)
  }
  // The deck's share in the opening: 0 aerial (it would be a white wall beside the camera), back over the second half of the swoop
  let deckBack = 1
  // The sea of cloud on the deck's top, seen from above (cloud-sea.ts; one plane, one draw call); its light follows the sky's
  const sea = o.cloudSea ? makeCloudSea(!!inversionDeck(lng, lat)) : null
  if (sea) {
    sea.mesh.userData.lookSkip = true
    sea.mesh.userData.hide = 'clouds'
    scene.add(sea.mesh)
  }
  const seaLight = (l: Light) => {
    CLOUD_SEA.csLit.value.setRGB(0.95, 0.95, 0.97).lerp(l.sun, 0.25)
    CLOUD_SEA.csShade.value.copy(l.hemiSky).lerp(l.fog, 0.4).multiplyScalar(0.92)
    CLOUD_SEA.csSun.value.copy(sunDir)
  }
  const atmoFor = () => {
    SNOWFALL.snowing.value = snowFalling(weather, season) ? 1 : 0
    deckFrom(lightTo)
  }
  const glowFor = (l: Light) => {
    const w = weather?.sky
    setAlpenglow(l.el, l.sun, sunDir, 0, Number.isFinite(lowest) ? lowest : 0, !w || w === 'partly' ? 1 - 0.4 * (weather?.cloud ?? 0) : 0.1)
  }
  const clearMid = new THREE.Color('#4280e4')
  const clearTop = new THREE.Color('#2055c5')
  /** A light into the sun, the sky light, the fog, the dome and the glow (`nightNow`: the night share of the light being applied) */
  const applyLight = (l: Light) => {
    NIGHT_UNIFORMS.night.value = nightNow
    NIGHT_STATE.night = nightNow
    NIGHT_STATE.part = nightNow > 0.999 ? 'night' : nightNow > 0 ? 'blue hour' : 'day'
    // The daylight sky tint fades with cloud cover and twilight.
    const clear = !weather?.sky || weather.sky === 'partly' || weather.sky === 'clear'
    const day = clear ? smoothstep(10, 30, l.el) * (1 - nightNow) * (1 - (weather?.cloud ?? 0)) : 0
    hemi.color.copy(l.hemiSky)
    hemi.groundColor.copy(l.hemiGround)
    hemi.intensity = l.hemiI * Math.PI
    sun.color.copy(l.sun)
    sun.intensity = l.sunI * Math.PI
    // Crisper sun shadows by day, soft at dawn and dusk; never black (v1 world-scene.ts)
    // (the moon is a soft key: the shadows stay gentle at night)
    sun.shadow.intensity = (0.65 + 0.13 * smoothstep(15, 35, l.el)) * (1 - 0.35 * nightNow)
    aimSun(l)
    FX.hFog.value.x = l.haze
    FX.rimColor.value.copy(l.rim)
    FX.rimAmt.value = l.rimAmt
    setFxLightTints(l)
    o.renderer.setClearColor(l.fog)
    fog.color.copy(l.fog)
    const su = (sky.material as THREE.ShaderMaterial).uniforms
    su.top.value.copy(l.top).lerp(clearTop, day * .44)
    su.mid.value.copy(l.mid).lerp(clearMid, day * .66)
    horizonBot(su.bot.value, l.bot, l.fog)
    setRamp(l.el, nightNow)
    su.ramp.value.set(...skyRamp(l.el))
    su.sunCol.value.copy(new THREE.Color('#fff1d0').lerp(l.sun, 0.3 + 0.7 * nightNow))
    publishPaintedSky(l, nightNow)
    if (highClouds) {
      const hu = (highClouds.mesh.material as THREE.ShaderMaterial).uniforms
      hu.uSunCol.value.copy(su.sunCol.value)
      hu.uFogCol.value.copy(l.fog)
    }
    glow.material.color.copy(l.sun).multiplyScalar((sky2 ? 0.65 : 0.55) * (1 - 0.8 * nightNow))
    DOME_NIGHT.moon.value.set(sunDir.x, sunDir.y, sunDir.z, moonNow)
    glowFor(l)
    if (sea) seaLight(l)
    o.onLight?.(l)
  }
  let lightFrom = L
  let lightTo = L
  let lightNow = L
  let lightK = 1
  // S5: the night share of the light now, and the two it eases between (one fade with the light)
  let nightFrom = nightOfSpec(lightSpec)
  let nightTo = nightFrom
  let nightNow = nightFrom
  // S5b: the real moon's visibility eases with the light too
  let moonFrom = moonUpOfSpec(lightSpec)
  let moonTo = moonFrom
  let moonNow = moonFrom
  const retarget = () => {
    lightFrom = lightNow
    lightTo = lightOf(lightSpec, season)
    nightFrom = nightNow
    nightTo = nightOfSpec(lightSpec)
    moonFrom = moonNow
    moonTo = moonUpOfSpec(lightSpec)
    lightK = 0
    atmoFor()
  }
  applyLight(L)
  weatherFog()
  atmoFor()
  applyCloudFair()
  o.canvas.dataset.light = lightName()
  o.canvas.dataset.weather = weather?.sky ?? 'fair'

  return {
    sunDir,
    get weather() {
      return weather
    },
    setLight(picked) {
      const spec = asDusk(picked)
      if (JSON.stringify(spec) === JSON.stringify(lightSpec)) return
      lightSpec = spec
      retarget()
    },
    setSeason(se) {
      if (se === season) return
      season = se
      retarget()
    },
    setWeather(mood) {
      if (pinned) return
      weather = mood
      o.canvas.dataset.weather = mood?.sky ?? 'fair'
      highClouds?.setBiome(biomeNow, mood?.sky ?? null)
      applyCloudFair()
      glowFor(lightNow)
      weatherFog()
      if (mood) {
        // The wind blows from windFromDeg (north = -z): toward the opposite bearing; 15 km/h is the default breeze
        const a = ((mood.windFromDeg + 180) * Math.PI) / 180
        WIND_UNIFORMS.windDir.value.set(Math.sin(a), -Math.cos(a))
        WATER_UNIFORMS.flow.value.copy(WIND_UNIFORMS.windDir.value)
        WIND_UNIFORMS.windK.value = Math.max(0.15, Math.min(3, mood.windKmh / 15))
      }
      retarget()
    },
    setBiome(b) {
      biomeNow = b
      highClouds?.setBiome(b, weather?.sky ?? null)
    },
    setFogDistances(nearM, farM) {
      nearFogM = nearM
      farFogM = farM
      weatherFog()
    },
    setWind(toX, toZ, strength) {
      const l = Math.hypot(toX, toZ)
      if (l > 1e-6) {
        WIND_UNIFORMS.windDir.value.set(toX / l, toZ / l)
        WATER_UNIFORMS.flow.value.copy(WIND_UNIFORMS.windDir.value)
      }
      WIND_UNIFORMS.windK.value = Math.max(0, Math.min(3, strength))
    },
    update(dt, rider, camera, s, track, sheltered, scape = 0) {
      const range = visibilityScale(weather?.sky)
      if (visibility !== range) {
        visibility = approach(visibility, range, dt, 8, 6)
        weatherFog()
      }
      const fair = !weather || weather.sky === 'clear' || weather.sky === 'partly'
      shafts.update(o.reducedMotion ? 0 : dt, rider, scape, fair && !sheltered && nightNow === 0)
      air.update(dt, season, weather?.sky, nightNow, sheltered || weather2Off(), rider, WEATHER2_INFO.wet, weather?.haze, weather?.cloud)
      if (lightK < 1) {
        lightK = Math.min(1, lightK + Math.min(0.1, dt) / LIGHT_FADE_S)
        lightNow = mixLight(lightFrom, lightTo, smoothstep(0, 1, lightK))
        nightNow = nightFrom + (nightTo - nightFrom) * smoothstep(0, 1, lightK)
        moonNow = moonFrom + (moonTo - moonFrom) * smoothstep(0, 1, lightK)
        applyLight(lightNow)
        if (lightK >= 1) o.canvas.dataset.light = lightName()
      }
      // The dome and the glow stand on the camera; the sun lights the ground about the rider
      sky.position.copy(camera.position)
      glow.position.copy(camera.position).addScaledVector(sunDir, 25000)
      if (highClouds) {
        const sunEl = (Math.asin(Math.max(-1, Math.min(1, sunDir.y))) * 180) / Math.PI
        highClouds.update(dt, camera, sunDir, sunEl, nightNow, WIND_UNIFORMS.windDir.value, WIND_UNIFORMS.windK.value, waterTimeScale(o.reducedMotion))
        if (opening !== null && opening <= 0) highClouds.mesh.visible = false
      }
      if (nightNow > 0.001) DOME_NIGHT.time.value += dt
      // L2: the shadow box is centred on the rider moved to the nearest texel of the light's own grid, so the shadow edges hold still
      snapShadowCentre(rider, sunDir, sun.shadow.camera.right, sun.shadow.mapSize.x, shadowCentre)
      sun.position.copy(shadowCentre).addScaledVector(sunDir, 400)
      sun.target.position.copy(shadowCentre)
      if (track.n >= 2 && track !== cloudsFor) buildClouds(track)
      if (highClouds) {
        scene.remove(highClouds.mesh)
        highClouds.dispose()
      }
      if (clouds) {
        clouds.visible = opening === null || opening > 0
        clouds.setWindow(s)
        const drift = dt * waterTimeScale(o.reducedMotion) * CLOUD_DRIFT_MS * WIND_UNIFORMS.windK.value
        cloudX += WIND_UNIFORMS.windDir.value.x * drift
        cloudZ += WIND_UNIFORMS.windDir.value.y * drift
        clouds.position.set(cloudX, 0, cloudZ)
        // F5: the horizon banks, on the rider (the mesh's own drift taken off), the ring drifting slowly, off the sun at dawn and dusk
        if (clouds.setBanks) {
          const { want, size } = bankSky(weather?.sky ?? null)
          bankDrift += dt * waterTimeScale(o.reducedMotion) * BANK_DRIFT_RAD_S * WIND_UNIFORMS.windK.value
          clouds.setBanks({ dt, rider, sunAz: Math.atan2(sunDir.x, sunDir.z), sunElDeg: (Math.asin(Math.max(-1, Math.min(1, sunDir.y))) * 180) / Math.PI, want, size, drift: bankDrift, offX: cloudX, offZ: cloudZ })
        }
        // Their shade drifts over the ground about the rider (cloud-shadow.ts, as v1)
        updateCloudShadows(clouds.active, clouds.activeCount, sunDir, rider.y, rider.x, rider.z, CLOUD_SHADOW_K, cloudX, cloudZ)
        CLOUD_SHADOW.csDrift.value.set(-cloudX, -cloudZ)
      }
      sea?.update(camera, deck.top, deck.amt * deckBack, dt)
      if (opening === null) skyline.update(camera)
      else {
        const m = Math.min(1, opening * 1.2)
        skyline.update(camera, 1 + (SKYLINE_AERIAL_BOOST - 1) * (1 - m), SKYLINE_AERIAL_NEAR_M * (1 - m) + SKYLINE_FROM_M * m)
      }
    },
    setOpening(k) {
      opening = k
      const back = k === null ? 1 : Math.min(1, Math.max(0, (k - 0.4) / 0.6))
      if (back !== deckBack) {
        deckBack = back
        o.onDeck?.(deck.amt * back, deck.top)
      }
    },
    banks,
    info() {
      return {
        night: { amount: NIGHT_STATE.night, part: NIGHT_STATE.part },
        deck: { amt: deck.amt, top: deck.top },
        light: lightName(),
        weather: weather?.sky ?? 'fair',
        fogNear: fog.near,
        fogFar: fog.far,
        clouds: clouds?.activeCount ?? 0,
        banks: banks(),
        highSpecies: highClouds?.species ?? 'none',
        fair: !weather || weather.sky === 'clear' || weather.sky === 'partly',
        grade: { part: lightName(), key: GRADE_STATE.key.getHexString(), shadow: GRADE_STATE.shadow.getHexString(), rim: GRADE_STATE.rim.getHexString(), rimAmt: GRADE_STATE.rimAmt, cloudTop: GRADE_STATE.cloudTop.getHexString(), cloudBelly: GRADE_STATE.cloudBelly.getHexString() },
        snowing: SNOWFALL.snowing.value === 1,
        weather2: { ...WEATHER2_INFO },
        facade: { styles: FACADE_STATE.styles, core: FACADE_STATE.core, roofs: FACADE_STATE.roofs, roofTris: FACADE_STATE.roofTris },
      }
    },
    dispose() {
      shafts.dispose()
      air.dispose()
      unbindLongViewDome((sky.material as THREE.ShaderMaterial).uniforms)
      for (const m of [sky, glow, snow]) {
        scene.remove(m)
        ;(m as THREE.Mesh).geometry?.dispose?.()
        const mat = (m as THREE.Mesh).material as THREE.Material
        mat.dispose()
      }
      if (highClouds) {
        scene.remove(highClouds.mesh)
        highClouds.dispose()
      }
      if (clouds) {
        scene.remove(clouds)
        clouds.geometry.dispose()
        ;(clouds.material as THREE.Material).dispose()
      }
      scene.remove(skyline.group)
      skyline.dispose()
      if (sea) {
        scene.remove(sea.mesh)
        sea.dispose()
      }
    },
  }
}

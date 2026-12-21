// Weather along the route for the 3D world's sky (backend GET /world-weather, Open-Meteo data,
// CC BY 4.0): samples every ~10 km, the one at a distance, and a mood the light and season
// pickers can follow in an "Auto (now)" mode. Pure; the fetch is components/world3d/weather-source.ts.

export type PrecipType = 'none' | 'drizzle' | 'rain' | 'snow' | 'sleet' | 'freezing' | 'hail' | 'thunder'

export interface WeatherSample {
  km: number
  lng: number
  lat: number
  tempC: number | null
  cloudCover: number | null
  cloudLow: number | null
  cloudMid: number | null
  cloudHigh: number | null
  cloudBaseM: number | null
  precipMm: number | null
  precipType: PrecipType
  snowfallCm: number | null
  weatherCode: number | null
  windKmh: number | null
  windFromDeg: number | null
  gustKmh: number | null
  visibilityM: number | null
  isDay: boolean | null
}

export interface WorldWeather {
  v: 1
  credit: string
  time: string
  samples: WeatherSample[]
}

/** The backend answer, or null when malformed */
export function parseWorldWeather(json: unknown): WorldWeather | null {
  const a = json as Partial<WorldWeather>
  if (!a || a.v !== 1 || !Array.isArray(a.samples) || !a.samples.length || typeof a.time !== 'string') return null
  const samples = a.samples.filter((s) => s && Number.isFinite(s.km) && Number.isFinite(s.lng) && Number.isFinite(s.lat))
  if (!samples.length) return null
  return { v: 1, credit: String(a.credit ?? ''), time: a.time, samples: samples.sort((x, y) => x.km - y.km) }
}

/** The sample nearest a distance along the route, metres */
export function weatherAt(w: WorldWeather, distanceM: number): WeatherSample {
  const km = distanceM / 1000
  let best = w.samples[0]
  for (const s of w.samples) if (Math.abs(s.km - km) < Math.abs(best.km - km)) best = s
  return best
}

export type SkyKind = 'clear' | 'partly' | 'overcast' | 'fog' | 'rain' | 'snow' | 'storm'

export interface WeatherMood {
  sky: SkyKind
  /** 0 clear air .. 1 thick haze or fog (from visibility) */
  haze: number
  /** 0..1 how much of the sky is cloud */
  cloud: number
  /** Precipitation now */
  precip: PrecipType
  /** Ground wet (rain now or in the hour) */
  wet: boolean
  /** Wind, km/h, and where it comes from */
  windKmh: number
  windFromDeg: number
  /** Night at this sample (Open-Meteo is_day) */
  night: boolean
}

/** What the sky looks like at one sample: the light pickers' "Auto (now)" input */
export function weatherMood(s: WeatherSample): WeatherMood {
  const cloud = Math.min(1, Math.max(0, (s.cloudCover ?? 0) / 100))
  const vis = s.visibilityM ?? 30000
  const haze = Math.min(1, Math.max(0, (20000 - vis) / 19000))
  const p = s.precipType
  const sky: SkyKind = p === 'thunder' || p === 'hail' ? 'storm'
    : p === 'snow' || p === 'sleet' ? 'snow'
      : p !== 'none' ? 'rain'
        : vis < 1000 ? 'fog'
          : cloud >= 0.85 ? 'overcast'
            : cloud >= 0.3 ? 'partly'
              : 'clear'
  return {
    sky,
    haze: Math.round(haze * 100) / 100,
    cloud: Math.round(cloud * 100) / 100,
    precip: p,
    wet: p !== 'none' || (s.precipMm ?? 0) > 0.1,
    windKmh: s.windKmh ?? 0,
    windFromDeg: s.windFromDeg ?? 0,
    night: s.isDay === false,
  }
}

/** Follow the route forecast. Preserve the observed precipitation at the
 * nearest sample. Cloud, visibility and wind build across the boundary
 * between stations, rounding wind direction across north by the short arc. */
export function weatherAlong(w: WorldWeather, distanceM: number): WeatherMood {
  const km = distanceM / 1000
  const i = w.samples.findIndex(sample => sample.km >= km)
  if (i <= 0) return weatherMood(w.samples[i < 0 ? w.samples.length - 1 : 0])
  const a = w.samples[i - 1]
  const b = w.samples[i]
  const half = Math.min(1, (b.km - a.km) / 2)
  if (half <= 0) return weatherMood(b)
  const u = (km - (a.km + b.km) / 2) / half
  if (u <= -1) return weatherMood(a)
  if (u >= 1) return weatherMood(b)
  const t = 0.5 + 0.25 * u * (3 - u * u)
  const blend = (x: number | null, y: number | null) =>
    x == null || y == null ? (u <= 0 ? x : y) : x + (y - x) * t
  const wind = a.windFromDeg == null || b.windFromDeg == null
    ? blend(a.windFromDeg, b.windFromDeg)
    : (360 + a.windFromDeg + ((b.windFromDeg - a.windFromDeg + 540) % 360 - 180) * t) % 360
  return weatherMood({
    ...(u <= 0 ? a : b),
    cloudCover: blend(a.cloudCover, b.cloudCover),
    visibilityM: blend(a.visibilityM, b.visibilityM),
    windKmh: Math.round(blend(a.windKmh, b.windKmh) ?? 0),
    windFromDeg: Math.round(wind ?? 0) % 360,
  })
}

export function visibilityScale(sky?: SkyKind) {
  return sky === 'fog' ? 0.06 : sky === 'rain' || sky === 'snow' || sky === 'storm' ? 0.3 : sky === 'overcast' ? 0.75 : 1
}

export function approach(v: number, to: number, dt: number, inS: number, outS: number): number {
  const step = dt / (to > v ? inS : outS)
  return to > v ? Math.min(to, v + step) : Math.max(to, v - step)
}

// Shared by the two road shaders. Wetting and drying take much longer
// than the storm's arrival. No abrupt reset between two weather samples.
export const WET_IN_S = 20
export const WET_DRY_S = 180

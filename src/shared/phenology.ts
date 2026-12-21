// Where the vegetation is in its year (the realism roadmap's Y7, with Lucía): budburst, full
// green, autumn colour and leaf fall from the place's real monthly temperatures (biomeAt tempC),
// by plant group. A ramp 0..1: 0 dormant (bare, before budburst), 0.25 budburst, 0.5 full
// green, 0.75 the autumn colour peak, 1 leaves down. Pure; a place's year is computed once
// (about 10 µs) and kept, so a call costs well under a microsecond after that.

export type PhenoGroup = 'broadleaf' | 'larch' | 'grass' | 'vine' | 'evergreen'

interface Rule {
  /** Growing degree-days above `base` °C to budburst */
  gdd: number
  base: number
  /** Days from budburst to full green */
  greenDays: number
  /** Mean daily temperature (°C) under which autumn colour starts (after midsummer) */
  autumnBelowC: number
  /** Days from the start of colour to its peak, and to leaves down */
  peakDays: number
  fallDays: number
}

// Calibrated on the Alps (Lucía, 2026-10-09): larches flush in June and peak gold in early to
// mid October at 2,000 m, late October at 1,500 m; mountain beech peaks early October at 1,000 m
// (the first rules left 2,000 m larches bare in July and 1,500 m bare by mid October)
const RULES: Record<Exclude<PhenoGroup, 'evergreen'>, Rule> = {
  broadleaf: { gdd: 160, base: 5, greenDays: 25, autumnBelowC: 11.5, peakDays: 18, fallDays: 36 },
  larch: { gdd: 80, base: 3, greenDays: 20, autumnBelowC: 4, peakDays: 16, fallDays: 30 },
  grass: { gdd: 70, base: 5, greenDays: 20, autumnBelowC: 5, peakDays: 20, fallDays: 40 },
  vine: { gdd: 260, base: 5, greenDays: 30, autumnBelowC: 12, peakDays: 14, fallDays: 28 },
}

const LAPSE = 6.5 / 1000
const MID = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349]

/** Mean temperature on a day of the year (1..365) from monthly means, linear between mid-months */
function dayTemp(t: ArrayLike<number>, day: number): number {
  const d = ((day - 1) % 365) + 1
  let i = 11
  while (i >= 0 && MID[i] > d) i--
  const a = i < 0 ? 11 : i
  const b = (a + 1) % 12
  const da = MID[a] - (i < 0 ? 365 : 0)
  const db = MID[b] + (b === 0 ? 365 : 0)
  const f = (d - da) / (db - da)
  return t[a] + (t[b] - t[a]) * f
}

/** A place's plant year: the key days counted from `start` (the coldest month's middle) */
interface PhenoYear {
  /** 'green' all year, 'dormant' all year, or a yearly cycle */
  kind: 'green' | 'dormant' | 'cycle'
  start: number
  bud: number
  green: number
  colour: number
  peak: number
  down: number
}

function plantYear(t: number[], r: Rule): PhenoYear {
  const none = { start: 0, bud: 0, green: 0, colour: 0, peak: 0, down: 0 }
  // Never cold enough to stop (the tropics): always green
  if (Math.min(...t) >= r.autumnBelowC + 2) return { kind: 'green', ...none }
  // Start the plant year in the coldest month
  let coldest = 0
  for (let m = 1; m < 12; m++) if (t[m] < t[coldest]) coldest = m
  const start = MID[coldest]
  let gdd = 0
  let bud = -1
  let warmest = -1
  let warmT = -Infinity
  const daily = new Float64Array(365)
  for (let k = 0; k < 365; k++) {
    const T = dayTemp(t, start + k)
    daily[k] = T
    if (T > warmT) {
      warmT = T
      warmest = k
    }
    if (bud < 0) {
      gdd += Math.max(0, T - r.base)
      if (gdd >= r.gdd) bud = k
    }
  }
  // Never warm enough: dormant
  if (bud < 0) return { kind: 'dormant', ...none }
  let colour = -1
  for (let k = Math.max(bud + r.greenDays, warmest); k < 365; k++) {
    if (daily[k] < r.autumnBelowC) {
      colour = k
      break
    }
  }
  if (colour < 0) colour = 364 - r.fallDays
  return { kind: 'cycle', start, bud, green: bud + r.greenDays, colour, peak: colour + r.peakDays, down: colour + r.fallDays }
}

/** Plant years by place (temperatures to 0.1 °C, altitude to 10 m) and group: one year's work per cell */
const YEARS = new Map<string, PhenoYear>()
const YEARS_MAX = 2048

/**
 * The ramp position on `dayOfYear` (1..365). `tempC` are monthly means (January first) at
 * `tempAltM`; they are lapse-corrected to `altitudeM`. The year starts at the coldest month,
 * so the southern hemisphere works the same way (the latitude is implied by the temperatures).
 * The place's year is worked out once and kept: later calls cost a lookup
 */
export function phenology(
  tempC: ArrayLike<number>,
  altitudeM: number,
  lat: number,
  dayOfYear: number,
  group: PhenoGroup,
  tempAltM = altitudeM,
): number {
  if (group === 'evergreen') return 0.5
  // Short days turn larches sooner up north (late September in Lapland, not October): their
  // autumn trigger warms 0.2 °C per degree of latitude past 50° (broadleaf follow the cold alone)
  const g = RULES[group]
  const photo = group === 'larch' ? Math.round(Math.max(0, Math.abs(lat) - 50) * 0.2 * 10) / 10 : 0
  const r = photo ? { ...g, autumnBelowC: g.autumnBelowC + photo } : g
  const dt = -LAPSE * (altitudeM - tempAltM)
  let key = `${group}|${photo}`
  const t: number[] = []
  for (let m = 0; m < 12; m++) {
    const v = Math.round((tempC[m] + dt) * 10) / 10
    t.push(v)
    key += `|${v}`
  }
  let y = YEARS.get(key)
  if (!y) {
    y = plantYear(t, r)
    if (YEARS.size >= YEARS_MAX) YEARS.clear()
    YEARS.set(key, y)
  }
  if (y.kind === 'green') return 0.5
  if (y.kind === 'dormant') return 0
  const rel = (((dayOfYear - y.start) % 365) + 365) % 365
  if (rel < y.bud) return 0
  if (rel < y.green) return 0.25 + (0.25 * (rel - y.bud)) / r.greenDays
  if (rel < y.colour) return 0.5
  if (rel < y.peak) return 0.5 + (0.25 * (rel - y.colour)) / r.peakDays
  if (rel < y.down) return 0.75 + (0.25 * (rel - y.peak)) / Math.max(1, r.fallDays - r.peakDays)
  return 1
}

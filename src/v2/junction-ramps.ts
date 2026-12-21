// Fit a vertical curve to the short recovery after a level junction. Work
// between solved nodes, in metres (the OSM samples are very uneven). A
// constant grade with linear entry/exit ramps has a closed-form integral,
// so we can hit the far anchor exactly without a last-sample correction.
import { GRADE_CAP, limitGrades, MOUTH_BLEND_M, MOUTH_FLAT_M, MOUTH_MIN_FLAT_M, type Profile, type WaySamples } from './road-profile'

const RECOVERY_M = 120
const RAMP_M = 40
const SHARED_M = 2 * (MOUTH_FLAT_M + MOUTH_BLEND_M)

export interface JunctionCurves {
  surface: Profile
  ridden: Profile
}

/** Only a rapid departure from a shelf is a candidate. Leave ordinary
 * rolling ground, hairpins, structures and already smooth roads alone. */
export function roundJunctionRamps(p: Profile, osm: ArrayLike<number>, solved: (id: number) => boolean): JunctionCurves | undefined {
  const { y, s, kind, nodeAt } = p
  if (p.straight || p.dive || s.length < 4) return
  let curves: JunctionCurves | undefined
  const cap = GRADE_CAP[p.cls]
  const grade = (i: number) => (y[i + 1] - y[i]) / Math.max(0.001, s[i + 1] - s[i])
  const sharp = (i: number, dir: number, stop: number) => {
    for (let k = i; k !== stop && Math.abs(s[k] - s[i]) < 22; k += dir) {
      if (Math.abs(grade(dir > 0 ? k : k - 1)) > 0.065) return true
    }
    return false
  }

  function fit(a: number, b: number, from: number, to: number) {
    if (b - a < 2) return
    const len = s[b] - s[a]
    if (len < 1) return
    const rise = y[b] - y[a]
    const mean = rise / len
    // Keep an existing summit or hollow. A bend away from the mouth
    // should not be erased because the next junction is a long way off.
    const lo = Math.min(y[a], y[b]) - 0.15
    const hi = Math.max(y[a], y[b]) + 0.15
    let peak = 0
    for (let i = a; i < b; i++) {
      if (y[i] < lo || y[i] > hi) return
      peak = Math.max(peak, Math.abs(grade(i)))
    }
    const slope = (g: number) => Math.sign(mean) * Math.max(0, Math.min(g * Math.sign(mean), cap, 1.5 * Math.abs(mean)))
    const g0 = from < a ? 0 : slope(grade(a))
    const g1 = to > b ? 0 : slope(grade(b - 1))
    // Short steep links need almost the entire run for the rise. Shorten
    // the ramps before allowing a peak above the class cap. If the anchors
    // themselves exceed the cap, the straight chord is the gentlest fit.
    const limit = Math.min(cap, peak)
    const margin = Math.max(0, limit * len - Math.abs(rise))
    const ramp = Math.min(RAMP_M, len * 0.30, margin / Math.max(1e-6, limit - Math.abs(g0 + g1) / 2))
    const cruise = (rise - (g0 + g1) * ramp / 2) / (len - ramp)
    const area = (d: number) => d >= ramp ? ramp / 2 : d - d * d / (2 * ramp)
    curves ??= { surface: { ...p, y: y.slice() }, ridden: { ...p, y: y.slice() } }
    // A flat cut through the junction is for mesh clearance. For the
    // bike restore the local road trend only across the artificial shelf
    // and its old blend, using the original heights just beyond it.
    const ridden = curves.ridden.y
    const chord = (i: number, j: number) => {
      for (let k = i + 1; k < j; k++) {
        ridden[k] = y[i] + (y[j] - y[i]) * (s[k] - s[i]) / (s[j] - s[i])
      }
    }
    let l = from
    let r = to
    if (from < a) while (l < to && s[l] - s[from] < MOUTH_FLAT_M + MOUTH_BLEND_M) l++
    if (to > b) while (r > from && s[to] - s[r] < MOUTH_FLAT_M + MOUTH_BLEND_M) r--
    if (l >= r) chord(from, to)
    else {
      chord(from, l)
      chord(r, to)
    }
    for (let i = a + 1; i < b; i++) {
      const d = s[i] - s[a]
      curves.surface.y[i] = y[a] + cruise * d + (g0 - cruise) * area(d) + (g1 - cruise) * (ramp / 2 - area(len - d))
    }
  }

  function span(start: number, end: number, startNode: boolean, endNode: boolean) {
    if (end - start < 3) return
    let a = start
    let b = end
    if (startNode) while (a < b && y[a + 1] === y[start]) a++
    if (endNode) while (b > a && y[b - 1] === y[end]) b--
    if (a === b) return
    // Two closely spaced through junctions can have a sub-metre
    // sample next to a fixed node. Replacing just that sample's neighbour
    // with the solved height made a sharp V (Stelvio). Ease between the
    // two fixed elevations only where the boundary step exceeds the cap.
    if (startNode && endNode && a === start && b === end && s[end] - s[start] <= MOUTH_MIN_FLAT_M &&
        Math.max(Math.abs(grade(start)), Math.abs(grade(end - 1))) > cap) {
      const length = s[end] - s[start]
      const rise = y[end] - y[start]
      if (length <= 0 || Math.abs(rise) > cap * length) return
      const ease = Math.abs(rise) * 1.5 <= cap * length
      curves ??= { surface: { ...p, y: y.slice() }, ridden: { ...p, y: y.slice() } }
      for (let k = start + 1; k < end; k++) {
        const u = (s[k] - s[start]) / length
        const height = y[start] + rise * (ease ? u * u * (3 - 2 * u) : u)
        curves.surface.y[k] = height
        curves.ridden.y[k] = height
      }
      return
    }
    const left = a > start && sharp(a, 1, b)
    const right = b < end && sharp(b, -1, a)
    if (!left && !right) return
    // Shared mouths already shorten their flats to fit. On steep links
    // reserve enough run for the climb too, still keeping the first sample
    // beyond the 12 m cut on either side. Isolated mouths stay untouched.
    // A solved through node inside one mouth's recovery also shares the
    // span. A sparse grid can otherwise leave only a few metres to climb.
    const shared = a > start && b < end
    const single = startNode && endNode && !shared && s[end] - s[start] < MOUTH_FLAT_M + MOUTH_BLEND_M
    const threshold = shared ? .16 : cap
    if ((shared || single) && s[end] - s[start] < SHARED_M && Math.abs(y[b] - y[a]) > threshold * (s[b] - s[a])) {
      while (a > start && s[a - 1] - s[start] >= MOUTH_MIN_FLAT_M) a--
      while (b < end && s[end] - s[b + 1] >= MOUTH_MIN_FLAT_M) b++
    }
    let l = a
    let r = b
    if (left) while (l < b && s[l] - s[a] < RECOVERY_M) l++
    if (right) while (r > a && s[b] - s[r] < RECOVERY_M) r--
    if (l >= r) fit(a, b, start, end)
    else {
      if (left) fit(a, l, start, l)
      if (right) fit(r, b, r, end)
    }
  }

  let first = 0
  let pinned = false
  let node = 0
  for (let i = 0; i < s.length; i++) {
    let junction = false
    while (node < nodeAt.length && nodeAt[node] === i) {
      if (osm[node] && solved(osm[node])) junction = true
      node++
    }
    const structure = kind[i] === 'bridge' || kind[i] === 'tunnel'
    if (structure || junction || i === s.length - 1) {
      if (pinned || junction) span(first, structure ? i - 1 : i, pinned, junction && !structure)
      first = structure ? i + 1 : i
      pinned = junction && !structure
    }
  }
  return curves
}

// Two minor-road mouths can share a short connector. A 10 m grid often
// puts the first sample beyond each 12 m cut much too far inside the link.
// Add exact cut stations only when that quantisation forces a wall. The
// original sample layout stays intact for DEM fills and saved cell blobs.
export function refineSharedCuts(p: Profile, samples: WaySamples, raw: Float64Array, osm: ArrayLike<number>, solved: (id: number) => boolean) {
  const { s, y, nodeAt } = p
  const last = s.length - 1
  if (p.straight || p.dive || last < 3 || s[last] >= SHARED_M || s[last] <= MOUTH_MIN_FLAT_M) return
  if (!solved(osm[0]) || !solved(osm[osm.length - 1])) return
  let a = 0
  let b = last
  while (a < b && y[a + 1] === y[0]) a++
  while (b > a && y[b - 1] === y[last]) b--
  // A through node at one end has no cut. Preserve the opposite cut,
  // even when a full 10 m sampling interval straddles its boundary.
  if (a === b || (a === 0 && b === last)) return
  if ((a === 0 || b === last) && s[last] >= MOUTH_FLAT_M + MOUTH_BLEND_M) return
  const left = a === 0 ? 0 : MOUTH_MIN_FLAT_M
  const right = b === last ? s[last] : s[last] - MOUTH_MIN_FLAT_M
  if (left >= right || s[a] < left || s[b] > right) return
  while (s[a - 1] >= left) a--
  while (s[b + 1] <= right) b++
  if (Math.abs(y[b] - y[a]) <= GRADE_CAP[p.cls] * (s[b] - s[a])) return
  if (p.kind.some(k => k === 'bridge' || k === 'tunnel')) return
  for (let i = 1; i < osm.length - 1; i++) if (osm[i] && solved(osm[i])) return
  const cuts = []
  if (s[a] - left > 0.01) cuts.push({ i: a, at: left })
  if (right - s[b] > 0.01) cuts.push({ i: b + 1, at: right })
  if (!cuts.length) return

  const pos = Array.from(s)
  const heights = Array.from(y)
  const kind = p.kind.slice()
  const nodes = nodeAt.slice()
  const x = Array.from(samples.x)
  const z = Array.from(samples.z)
  const ground = Array.from(raw)
  for (const { i, at } of cuts.reverse()) {
    const u = (at - s[i - 1]) / (s[i] - s[i - 1])
    for (const values of [x, z, ground, heights]) values.splice(i, 0, values[i - 1] + (values[i] - values[i - 1]) * u)
    pos.splice(i, 0, at)
    kind.splice(i, 0, kind[i])
    for (let k = 0; k < nodes.length; k++) if (nodes[k] >= i) nodes[k]++
  }
  return {
    profile: { ...p, s: Float32Array.from(pos), y: Float32Array.from(heights), nodeAt: nodes, kind },
    x: Float64Array.from(x), z: Float64Array.from(z), raw: Float64Array.from(ground),
  }
}

// A rendered vector tile has no surveyed vertical profile. Leave
// room for the vertical curves on major roads between the junctions.
export const previewCap = (cls: Profile['cls']) => cls === 'secondary' ? .16 : cls === 'tertiary' ? .18 : GRADE_CAP[cls]

// Only a quarter of the normal rise is available over the first
// four metres of a junction. This leaves space for a cross street.
export const approachRun = (distance: number) => distance - .75 * Math.min(4, distance)

/** After solving junctions a pinned sample can sit metres above or below
 * its neighbours. Refit only excessive grades between fixed points. Keep
 * structural spans intact and allow an unconnected end to move. */
export function repairGrades(p: Profile, osm: ArrayLike<number>, solved: (id: number) => boolean): Profile {
  const { y, s, nodeAt, kind } = p
  if (p.straight || p.dive || s.length < 2) return p
  const cap = previewCap(p.cls)
  let out: Float32Array | undefined
  let start = 0, fixed = false, node = 0, steep = false
  for (let i = 0; i < s.length; i++) {
    let pin = kind[i] === 'tunnel'
    while (node < nodeAt.length && nodeAt[node] === i) {
      if (osm[node] && solved(osm[node])) pin = true
      node++
    }
    if (i > start && Math.abs(y[i] - y[i - 1]) > cap * (s[i] - s[i - 1]) + .01) steep = true
    if (!pin && i + 1 < s.length) continue
    const span = s[i] - s[start]
    if (steep && span > .01 && (i - start > 1 || !fixed || !pin)) {
      const values = Float64Array.from(y.subarray(start, i + 1))
      const last = i - start
      const excess = Math.abs(values[last] - values[0]) - cap * span
      if (excess > 0) {
        const shift = Math.sign(values[last] - values[0]) * excess
        if (!fixed) values[0] += pin ? shift : shift / 2
        if (!pin) values[last] -= fixed ? shift : shift / 2
      }
      const fit = limitGrades(s.subarray(start, i + 1), values, cap)
      out ??= y.slice()
      out.set(fit, start)
    }
    if ((fixed || pin) && span > .01 && i > start + 1) {
      // Keep a low crossfall over the junction mouth. Respect both
      // anchors even when a previously loaded tile fixed their heights.
      const rise = Math.abs(y[i] - y[start])
      const half = span / 2
      const endRun = (d: number) => d <= half ? approachRun(d) : 2 * approachRun(half) - approachRun(span - d)
      const rate = Math.max(cap, rise / (2 * approachRun(span / 2)))
      for (let k = start + 1; k < i; k++) {
        const a = fixed ? rate * endRun(s[k] - s[start]) : Infinity
        const b = pin ? rate * endRun(s[i] - s[k]) : Infinity
        const val = (out ?? y)[k]
        const clamped = Math.max(y[start] - a, y[i] - b, Math.min(val, y[start] + a, y[i] + b))
        if (Math.abs(val - clamped) < .001) continue
        out ??= y.slice()
        out[k] = clamped
      }
    }
    start = i
    fixed = pin
    steep = false
  }
  return out ? { ...p, y: out } : p
}

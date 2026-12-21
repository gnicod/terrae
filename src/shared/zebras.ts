// Pedestrian crossings (passages piétons) from OSM: `highway=crossing` nodes marked on the road
// (crossing=zebra|marked|uncontrolled, or crossing:markings other than "no"). OpenMapTiles
// carries no crossing nodes, so they come from Overpass through our backend, one query for the
// route's corridor (crossings-source.ts, backend pois/crossings-query.ts). Only where OSM has
// one: nothing is invented. Pure: the line sent, the parsing, and which road a node sits on.

import type { RouteIndex } from './route-index'
import type { Track } from './route-track'

export interface CrossingNode {
  lng: number
  lat: number
}

/** A route line thinned to one point every `step` metres (lng, lat), its ends kept */
export function thinLine(pts: ReadonlyArray<{ lng: number; lat: number; distance: number }>, step = 200): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let next = -Infinity
  for (const p of pts) {
    if (p.distance >= next) {
      out.push([p.lng, p.lat])
      next = p.distance + step
    }
  }
  const last = pts[pts.length - 1]
  if (last && (out.length === 0 || out[out.length - 1][0] !== last.lng || out[out.length - 1][1] !== last.lat)) out.push([last.lng, last.lat])
  return out
}

/** A line (lng, lat) as a Google encoded polyline, precision 5 (the backend's crossings GET) */
export function encodePolyline(line: ReadonlyArray<readonly [number, number]>): string {
  let out = ''
  let pLat = 0
  let pLng = 0
  const put = (d: number) => {
    let v = d < 0 ? ~(d << 1) : d << 1
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63)
      v >>>= 5
    }
    out += String.fromCharCode(v + 63)
  }
  for (const [lng, lat] of line) {
    const iLat = Math.round(lat * 1e5)
    const iLng = Math.round(lng * 1e5)
    put(iLat - pLat)
    put(iLng - pLng)
    pLat = iLat
    pLng = iLng
  }
  return out
}

/** Points the backend takes at most, and the query length kept under the proxies' limits */
export const MAX_LINE_POINTS = 600
export const MAX_LINE_URL_CHARS = 6000

/**
 * The route for the crossings GET: thinned to one point every 200 m, more on long routes so it
 * stays under MAX_LINE_POINTS points and MAX_LINE_URL_CHARS characters once URL-encoded
 */
export function corridorLine(pts: ReadonlyArray<{ lng: number; lat: number; distance: number }>): { line: Array<[number, number]>; encoded: string } {
  const total = pts.length ? pts[pts.length - 1].distance - pts[0].distance : 0
  let step = Math.max(200, total / (MAX_LINE_POINTS - 2))
  for (;;) {
    const line = thinLine(pts, step)
    const encoded = encodePolyline(line)
    if ((line.length <= MAX_LINE_POINTS && encodeURIComponent(encoded).length <= MAX_LINE_URL_CHARS) || step > 1e6) return { line, encoded }
    step *= 1.5
  }
}

/** Marked crossings from an Overpass answer (anything else is left out) */
export function parseCrossings(json: unknown): CrossingNode[] {
  const els = (json as { elements?: unknown[] })?.elements
  if (!Array.isArray(els)) return []
  const out: CrossingNode[] = []
  for (const el of els) {
    const e = el as { type?: string; lat?: number; lon?: number; tags?: Record<string, string> }
    if (e.type !== 'node' || !Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue
    const t = e.tags ?? {}
    const marked = ['zebra', 'marked', 'uncontrolled'].includes(t.crossing ?? '') || (!!t['crossing:markings'] && t['crossing:markings'] !== 'no')
    if (t.highway !== 'crossing' || !marked) continue
    out.push({ lng: e.lon!, lat: e.lat! })
  }
  return out
}

/** A crossing on our road at metres s, or on a side road at a local point with its direction */
export type ZebraSite = { on: 'route'; s: number } | { on: 'side'; x: number; z: number; ux: number; uz: number; half: number }

/** On our road when this close to our centre line */
export const ON_ROUTE_M = 3.2
/** Two crossings on our road closer than this are one (the two halves of a split way) */
const SAME_M = 6

/**
 * Where each crossing node is drawn: on our road (metres along it), or on the side road it sits
 * on (its asphalt, with that road's direction and half width), or nowhere (a footpath crossing
 * a road we don't draw)
 */
export function zebraSites(nodes: ReadonlyArray<{ x: number; z: number }>, track: Track, index: RouteIndex, sideRoads: ReadonlyArray<{ track: Track; half: number }>): ZebraSite[] {
  const out: ZebraSite[] = []
  for (const p of nodes) {
    const near = index.distanceToLine(p.x, p.z, ON_ROUTE_M + 1)
    if (near.i >= 0 && near.d <= ON_ROUTE_M) {
      const s = track.s[near.i]
      if (!out.some((o) => o.on === 'route' && Math.abs(o.s - s) < SAME_M)) out.push({ on: 'route', s })
      continue
    }
    let best: { d: number; ux: number; uz: number; half: number } | null = null
    for (const r of sideRoads) {
      const t = r.track
      for (let i = 0; i + 1 < t.n; i++) {
        const ax = t.x[i]
        const az = t.z[i]
        const vx = t.x[i + 1] - ax
        const vz = t.z[i + 1] - az
        const l2 = vx * vx + vz * vz
        if (l2 <= 0) continue
        if (Math.abs(p.x - ax) > 30 || Math.abs(p.z - az) > 30) continue
        const u = Math.max(0, Math.min(1, ((p.x - ax) * vx + (p.z - az) * vz) / l2))
        const d = Math.hypot(ax + vx * u - p.x, az + vz * u - p.z)
        if (d <= r.half + 0.8 && (!best || d < best.d)) {
          const l = Math.sqrt(l2)
          best = { d, ux: vx / l, uz: vz / l, half: r.half }
        }
      }
    }
    if (best) out.push({ on: 'side', x: p.x, z: p.z, ux: best.ux, uz: best.uz, half: best.half })
  }
  return out
}

/** Zebra stripes: 0.5 m wide, 0.5 m apart, 4 m long along the road, across its width (the French town marking) */
export const STRIPE_W = 0.5
export const STRIPE_GAP = 0.5
export const STRIPE_LEN = 4

/** Lateral centres of the stripes across a carriageway of half width `half` */
export function stripeOffsets(half: number): number[] {
  const out: number[] = []
  const span = half - 0.35
  const n = Math.max(1, Math.floor((2 * span + STRIPE_GAP) / (STRIPE_W + STRIPE_GAP)))
  const used = n * STRIPE_W + (n - 1) * STRIPE_GAP
  for (let k = 0; k < n; k++) out.push(-used / 2 + STRIPE_W / 2 + k * (STRIPE_W + STRIPE_GAP))
  return out
}

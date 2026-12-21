import type { Candidate, NetWay } from './road-network'

export const BUCKET_M = 100
export const bucketKey = (bx: number, bz: number) => bx * 1048576 + bz

export interface MatchWindow {
  buckets: Map<number, Array<{ entry: { way: NetWay; cum: Float64Array }; seg: number }>>
  ways: Map<number, NetWay>
}

/** Shared by live and background matching. Keep bucket traversal and
 * the tie order at parallel streets and junctions identical. */
export function candidatesAt(buckets: MatchWindow['buckets'], x: number, z: number, maxM: number): Candidate[] {
  const r = Math.ceil(maxM / BUCKET_M)
  const cx = Math.floor(x / BUCKET_M)
  const cz = Math.floor(z / BUCKET_M)
  const best = new Map<number, Candidate>()
  for (let bx = cx - r; bx <= cx + r; bx++) {
    if (x + maxM < bx * BUCKET_M || x - maxM > (bx + 1) * BUCKET_M) continue
    for (let bz = cz - r; bz <= cz + r; bz++) {
      if (z + maxM < bz * BUCKET_M || z - maxM > (bz + 1) * BUCKET_M) continue
      const list = buckets.get(bucketKey(bx, bz))
      if (!list) continue
      for (const { entry, seg } of list) {
        const w = entry.way
        const ax = w.x[seg]
        const az = w.z[seg]
        const dx = w.x[seg + 1] - ax
        const dz = w.z[seg + 1] - az
        const len2 = dx * dx + dz * dz
        const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0
        const ex = x - (ax + dx * u), ez = z - (az + dz * u)
        if (ex * ex + ez * ez > maxM * maxM + 1e-8) continue
        const d = Math.hypot(ex, ez)
        if (d > maxM) continue
        const prev = best.get(w.id)
        if (prev && prev.d <= d) continue
        const len = Math.sqrt(len2) || 1
        const endNode = u === 0 && seg === 0 ? w.osm[0]
          : u === 1 && seg + 2 === w.x.length ? w.osm[seg + 1] : undefined
        best.set(w.id, { wayId: w.id, t: entry.cum[seg] + len * u, d, dx: dx / len, dz: dz / len, endNode })
      }
    }
  }
  return [...best.values()].sort((a, b) => a.d - b.d)
}

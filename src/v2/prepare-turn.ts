import type { OverlayTrack } from './overlay-track'

/** Prepare an unpublished overlay. Matching needs the previous way at
 * junctions, so work in route order and solve heights once across the
 * entire window. The active track remains usable between batches. */
export async function prepareTurn(next: OverlayTrack, old: OverlayTrack, keepS: number, options: {
  behind: number
  ahead: number
  minAhead: number
  riderS: () => number
  version: () => number
  cancelled: () => boolean
  pause: () => Promise<void>
  matchAhead?: (from: number, to: number) => Promise<boolean>
  now: () => number
}) {
  const { behind, ahead, minAhead, riderS, version, cancelled, pause, now } = options
  const late = () => cancelled() || riderS() > keepS - minAhead
  if (next.track.n < 2 || late()) return null
  let start = now()
  let peakMs = 0
  let slices = 1
  const revision = version()
  const m = next.matcher
  const keep = m.indexAt(keepS)
  next.inherit(old, keep)
  const from = Math.max(0, keepS - behind)
  const end = m.indexAt(riderS() + ahead)
  const s = m.samples.s
  let matched = false
  if (options.matchAhead && from <= riderS() + ahead && keepS - riderS() >= minAhead + 15) {
    peakMs = now() - start
    matched = await options.matchAhead(from, riderS() + ahead)
    if (late()) return null
    start = now()
    slices++
  }
  for (let i = m.indexAt(from); !matched && i <= end; i += 32) {
    m.match(s[i], s[Math.min(i + 31, end)], true)
    const elapsed = now() - start
    // A last-second choice has little time to spare. Otherwise yield to
    // input and rendering before taking another batch of 128 metres.
    if (elapsed < 4 || keepS - riderS() < minAhead + 15) continue
    peakMs = Math.max(peakMs, elapsed)
    await pause()
    if (late()) return null
    start = now()
    slices++
    if (version() !== revision) break
  }
  // Cells can arrive or retire while we yield. Never publish a mixed
  // generation of matches. Reuse the current prefix and resolve again
  // against the live graph in that uncommon case.
  const changed = !matched && revision !== version()
  if (changed) {
    m.reset(keep)
    next.inherit(old, keep)
  }
  next.refresh(from, riderS() + ahead, changed)
  return { peakMs: Math.max(peakMs, now() - start), slices }
}

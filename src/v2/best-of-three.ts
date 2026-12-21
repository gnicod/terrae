// Best of three measurements for the timing gates (J11 chore): a timing read in a loaded test browser has
// outliers (GC, another process), so a gate reads the best of three independent measurements. The samples
// arrive in time order and are cut into three consecutive runs; each run is measured (`measure`) and the
// smallest measurement is the result. With fewer than three samples there is one run per sample.

/** The smallest of `measure(run)` over up to three consecutive runs of `samples` (0 when empty) */
export function bestOfThree(samples: readonly number[], measure: (run: number[]) => number): number {
  if (!samples.length) return 0
  const runs = Math.min(3, samples.length)
  let best = Infinity
  for (let r = 0; r < runs; r++) {
    const a = Math.floor((r * samples.length) / runs)
    const b = Math.floor(((r + 1) * samples.length) / runs)
    const v = measure(samples.slice(a, b))
    if (v < best) best = v
  }
  return best
}

/** The 95th percentile of a run (nearest rank, as the network stats read it) */
export function p95Of(run: readonly number[]): number {
  if (!run.length) return 0
  const s = [...run].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(0.95 * s.length))]
}

export function maxOf(run: readonly number[]): number {
  let m = 0
  for (const v of run) if (v > m) m = v
  return m
}

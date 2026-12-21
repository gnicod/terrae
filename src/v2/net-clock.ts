// SL1's dev param w3dnetdelay (out of lookahead.ts when E2 moved the lookahead to lib/world-engine): every tile fetch waits
// `delayMs` first (0 = off). The harness swaps `sleep` for its virtual clock.

export const netClock: { delayMs: number; sleep: (ms: number) => Promise<void> } = {
  delayMs: 0,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
}

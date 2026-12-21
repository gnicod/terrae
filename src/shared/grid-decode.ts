// Decoding the corridor data grids (landcover, crops, satellite tint) off the main thread: one
// pure function the tiles worker runs (tiles.worker.ts job 'grid') and the main thread falls back
// on. Everything in and out is typed arrays, transferred, never copied twice.

import { classRowsFromRle, type ClassRows, type ColourRows } from './row-runs'
import { decodeTint, type TintGrid } from './world-tint'

export type GridJob =
  /** Run-length class bytes (the backend's row-major RLE), with the values to keep (allowed[v] = 1) */
  | { kind: 'class'; bytes: Uint8Array; w: number; h: number; allowed: Uint8Array }
  /** The tint's binary answer */
  | { kind: 'tint'; buf: ArrayBuffer }

export type GridResult = { kind: 'class'; rows: ClassRows } | { kind: 'tint'; grid: TintGrid | null }

/** Runs a job (worker or main thread) */
export function decodeGridJob(job: GridJob): GridResult {
  if (job.kind === 'class') return { kind: 'class', rows: classRowsFromRle(job.bytes, job.w, job.h, (v) => (job.allowed[v] ? v : 0)) }
  return { kind: 'tint', grid: decodeTint(job.buf) }
}

/** What to transfer back from the worker */
export function gridTransferables(r: GridResult): ArrayBuffer[] {
  const rows: ClassRows | ColourRows | null = r.kind === 'class' ? r.rows : r.grid?.rows ?? null
  if (!rows) return []
  const arrays = 'vals' in rows ? [rows.rowStart, rows.ends, rows.vals] : [rows.rowStart, rows.starts, rows.lens, rows.offs, rows.rgb]
  return arrays.map((a) => a.buffer as ArrayBuffer)
}

/** A decoder that may run elsewhere (the tile store's worker); null = decode here */
export type GridDecoder = (job: GridJob) => Promise<GridResult> | null

/** Decode with the given decoder when it takes the job, else here */
export async function decodeGrid(job: GridJob, decoder?: GridDecoder): Promise<GridResult> {
  const p = decoder?.(job)
  if (p) {
    try {
      return await p
    } catch {
      // The worker failed: decode here
    }
  }
  return decodeGridJob(job)
}

/** base64 → bytes */
export function base64Bytes(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

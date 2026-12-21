// Corridor grids kept as they come, row by row, so a long or diagonal ride never holds a full
// bounding-box raster in memory (a 300 km diagonal route at 40 m would be 56 MB a grid). Two
// shapes, both plain typed arrays so the tiles worker can build them and transfer them:
// - ClassRows (landcover, crops): run-length rows of class values, 0 = nothing;
// - ColourRows (satellite tint): the corridor's cell runs per row with an RGB565 colour per cell.
// Lookups binary-search the row's runs: a fraction of a microsecond.

export interface ClassRows {
  w: number
  h: number
  /** Index of each row's first run, plus one past the last run */
  rowStart: Uint32Array
  /** Each run's exclusive end column */
  ends: Uint16Array
  vals: Uint8Array
}

/**
 * Builds class rows from the backend's row-major run-length bytes ((u8 value, varint length)
 * pairs, runs may cross rows). `map` turns a wire value into a class (0 = nothing)
 */
export function classRowsFromRle(bytes: Uint8Array, w: number, h: number, map: (v: number) => number): ClassRows {
  if (w <= 0 || h <= 0 || w > 65535) throw new Error('bad grid size')
  let ends = new Uint16Array(Math.max(16, h * 2))
  let vals = new Uint8Array(ends.length)
  const rowStart = new Uint32Array(h + 1)
  let n = 0
  let x = 0
  let y = 0
  let p = 0
  const push = (end: number, v: number) => {
    // Merge with the previous run of the same row and value
    if (n > rowStart[y] && vals[n - 1] === v) {
      ends[n - 1] = end
      return
    }
    if (n === ends.length) {
      const e2 = new Uint16Array(n * 2)
      e2.set(ends)
      ends = e2
      const v2 = new Uint8Array(n * 2)
      v2.set(vals)
      vals = v2
    }
    ends[n] = end
    vals[n] = v
    n++
  }
  while (y < h && p < bytes.length) {
    const v = map(bytes[p++])
    let len = 0
    let shift = 0
    for (;;) {
      if (p >= bytes.length) throw new Error('truncated grid')
      const c = bytes[p++]
      len |= (c & 127) << shift
      if (c < 128) break
      shift += 7
    }
    while (len > 0 && y < h) {
      const take = Math.min(len, w - x)
      push(x + take, v)
      x += take
      len -= take
      if (x === w) {
        x = 0
        y++
        rowStart[y] = n
      }
    }
  }
  for (let r = y + 1; r <= h; r++) rowStart[r] = n
  return { w, h, rowStart, ends: ends.slice(0, n), vals: vals.slice(0, n) }
}

export function classAt(g: ClassRows, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return 0
  let lo = g.rowStart[y]
  let hi = g.rowStart[y + 1] - 1
  if (hi < lo) return 0
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (g.ends[mid] > x) hi = mid
    else lo = mid + 1
  }
  return g.vals[lo]
}

export interface ColourRows {
  w: number
  h: number
  rowStart: Uint32Array
  /** Each run's first column and length, and where its colours start in `rgb` */
  starts: Uint16Array
  lens: Uint16Array
  offs: Uint32Array
  /** RGB565 per corridor cell; 0xffff = no imagery */
  rgb: Uint16Array
}

/** Parses the rows part of the tint's binary answer (see backend world-tint.ts packTintRows) */
export function colourRowsFromBytes(dv: DataView, at: number, w: number, h: number): ColourRows {
  const rowStart = new Uint32Array(h + 1)
  const starts: number[] = []
  const lens: number[] = []
  const offs: number[] = []
  // First pass to size the colour array
  let p = at
  let cells = 0
  for (let y = 0; y < h; y++) {
    const runs = dv.getUint16(p, true)
    p += 2
    for (let r = 0; r < runs; r++) {
      const len = dv.getUint16(p + 2, true)
      p += 4 + len * 2
      cells += len
    }
  }
  const rgb = new Uint16Array(cells)
  p = at
  let c = 0
  for (let y = 0; y < h; y++) {
    rowStart[y] = starts.length
    const runs = dv.getUint16(p, true)
    p += 2
    for (let r = 0; r < runs; r++) {
      const s = dv.getUint16(p, true)
      const len = dv.getUint16(p + 2, true)
      p += 4
      starts.push(s)
      lens.push(len)
      offs.push(c)
      for (let k = 0; k < len; k++, p += 2) rgb[c++] = dv.getUint16(p, true)
    }
  }
  rowStart[h] = starts.length
  return { w, h, rowStart, starts: Uint16Array.from(starts), lens: Uint16Array.from(lens), offs: Uint32Array.from(offs), rgb }
}

/** RGB565 at a cell, -1 outside the corridor or without imagery */
export function colourAt(g: ColourRows, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return -1
  let lo = g.rowStart[y]
  let hi = g.rowStart[y + 1] - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const s = g.starts[mid]
    if (x < s) hi = mid - 1
    else if (x >= s + g.lens[mid]) lo = mid + 1
    else {
      const v = g.rgb[g.offs[mid] + x - s]
      return v === 0xffff ? -1 : v
    }
  }
  return -1
}

/** Bytes these rows hold */
export function rowsBytes(g: ClassRows | ColourRows): number {
  return 'vals' in g ? g.rowStart.byteLength + g.ends.byteLength + g.vals.byteLength : g.rowStart.byteLength + g.starts.byteLength * 2 + g.offs.byteLength + g.rgb.byteLength
}

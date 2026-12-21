export interface Plant {
  x: number
  y: number
  z: number
  yaw: number
  s: number
  k: number
  rank: number
}

// Pack one cell per message. The order is also the seasonal paint and LOD order.
export function plantBuffer(items: Plant[]) {
  // Preserve world coordinates and rank ties at full precision. Only this
  // disposable snapshot is transferred, never the live paint records.
  const values = new Float64Array(items.length * 6)
  for (let i = 0; i < items.length; i++) {
    const p = items[i], o = 6 * i
    values[o] = p.x
    values[o + 1] = p.y
    values[o + 2] = p.z
    values[o + 3] = p.yaw
    values[o + 4] = p.s
    values[o + 5] = p.rank
  }
  return values
}

export function packCover(values: Float64Array, size: number) {
  const countIn = values.length / 6
  const sectors = new Map<string, number[]>()
  for (let i = 0; i < countIn; i++) {
    const key = Math.floor(values[i * 6] / size) + ':' + Math.floor(values[i * 6 + 2] / size)
    const list = sectors.get(key)
    if (list) list.push(i)
    else sectors.set(key, [i])
  }
  const order = new Uint32Array(countIn)
  const matrices = new Float32Array(countIn * 16)
  const offsets = new Uint32Array(sectors.size + 1)
  let count = 0, sector = 0
  for (const list of sectors.values()) {
    list.sort((a, b) => values[6 * a + 5] - values[6 * b + 5])
    for (const i of list) {
      const o = 16 * count
      const p = 6 * i
      const x = values[p], y = values[p + 1], z = values[p + 2], yaw = values[p + 3], s = values[p + 4]
      const c = s * Math.cos(yaw), t = s * Math.sin(yaw)
      matrices[o] = matrices[o + 10] = c
      matrices[o + 2] = -t
      matrices[o + 5] = s
      matrices[o + 8] = t
      matrices[o + 12] = x
      matrices[o + 13] = y
      matrices[o + 14] = z
      matrices[o + 15] = 1
      order[count++] = i
    }
    offsets[++sector] = count
  }
  return { order, matrices, offsets }
}

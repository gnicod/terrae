import * as THREE from 'three'
import { seeded } from './gouache'

let sharedMarks: Uint8Array<ArrayBuffer> | undefined

// Seamless, mip-filtered marks. Wide pigment patches (R), smaller
// broken edges (G), directional cuts (B), and dabs of grass (A).
function strokes() {
  const n = 256,
    data = new Uint8Array(n * n * 4),
    rand = seeded(61771)
  data.fill(128)
  function brush(x: number, y: number, rx: number, ry: number, a: number, k: number, tone: number) {
    const c = Math.cos(a),
      s = Math.sin(a)
    const w = Math.ceil(Math.abs(rx * c) + Math.abs(ry * s))
    const h = Math.ceil(Math.abs(ry * c) + Math.abs(rx * s))
    const skew = (rand() - 0.5) * 0.8
    for (let i = -h; i <= h; i++)
      for (let j = -w; j <= w; j++) {
        const u = (j * c + i * s) / rx,
          v = (i * c - j * s) / ry
        const d = Math.max(Math.abs(u + skew * v), Math.abs(v) + 0.42 * u * u)
        if (d > 1) continue
        const b = (((y + i) & 255) * 256 + ((x + j) & 255)) * 4 + k
        const fade = Math.min(1, (1 - d) * (k < 2 ? 2.6 : 13))
        data[b] += (tone - data[b]) * fade
      }
  }
  for (const k of [0, 2, 3]) {
    const count = [350, 0, 2100, 2600][k]
    for (let j = 0; j < count; j++) {
      const x = (rand() * 256) | 0,
        y = (rand() * 256) | 0
      const s = [25, 7, 13, 6][k] * (0.42 + rand())
      const a = [0.12, 0.6, -0.18, 0.92][k] + (rand() - 0.5) * [2.2, 2.4, 0.61, 0.94][k]
      const t = rand() * 236 + 10
      brush(x, y, s, s * [0.72, 0.67, 0.29, 0.26][k], a, k, t)
      if (k === 2) brush(x, y + 2, s * 0.85, 1.3, a, k, t * 0.54 + 116)
      if (k === 3 && j % 2 === 0) brush(x + 2, y, s * 0.74, 1, a - 0.6, k, t)
    }
  }
  // Paint planes rather than sand grain. Each broken piece has a darker
  // face and a warm tip. Wrap the sites and their neighbours at the seam.
  const site = new Float32Array(16 * 16 * 3)
  for (let i = 0; i < site.length; i++) site[i] = 0.07 + rand() * 0.86
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      let best = 4,
        plane = 0
      for (let i = (x >> 4) - 1; i <= (x >> 4) + 1; i++)
        for (let j = (y >> 4) - 1; j <= (y >> 4) + 1; j++) {
          const n = ((i & 15) + (j & 15) * 16) * 3
          const u = x / 16 - i - site[n],
            v = y / 16 - j - site[n + 1]
          const d = u * u + v * v
          if (d < best) {
            best = d
            const hue = site[n + 2]
            plane = 0.61 * hue + (u * 0.56 + v > 0.12 ? 0.295 : 0.055) + (u - v > 0.24 ? 0.105 : 0)
          }
        }
      data[4 * (y * 256 + x) + 1] = Math.min(255, plane * 255)
    }
  return data
}

export function hillsideMarks() {
  sharedMarks ??= strokes()
  const tex = new THREE.DataTexture(sharedMarks, 256, 256)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.generateMipmaps = true
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

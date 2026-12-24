import { describe, expect, it, vi } from 'vitest'
import { terrain512 } from './terrain'

const template = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'
const signal = new AbortController().signal

describe('Mapterhorn parent tiles', () => {
  it('reads all four quadrants at native resolution with a single request', async () => {
    const pixels = new Uint8ClampedArray(512 * 512 * 4).fill(255)
    for (let i = 0; i < 512 * 512; i++) {
      pixels[i * 4] = Math.floor(i / 512 / 256)
      pixels[i * 4 + 1] = Math.floor((i % 512) / 256)
      pixels[i * 4 + 2] = i % 256
    }
    const load = vi.fn(async () => ({ pixels, bytes: 3900 }))
    const { hires } = terrain512(template, vi.fn(), vi.fn(), load)
    const result = await Promise.all([0, 1, 2, 3].map(i => hires({ z: 15, x: 10 + i % 2, y: 12 + (i >> 1) }, signal)))
    expect(load).toHaveBeenCalledExactlyOnceWith('https://tiles.mapterhorn.com/14/5/6.webp')
    expect(result.reduce((sum, r) => sum + r!.bytes, 0)).toBe(3900)
    for (const [i, r] of result.entries()) {
      expect([...r!.pixels.slice(0, 4)]).toEqual([i >> 1, i % 2, 0, 255])
      expect([...r!.pixels.slice(-4)]).toEqual([i >> 1, i % 2, 255, 255])
    }
  })

  it('uses the correct fallback and retries failed parents, without retrying an aborted cell', async () => {
    const fallback = vi.fn(async () => null)
    const fine = vi.fn(async () => null)
    const load = vi.fn(async () => { throw new Error('offline') })
    const { dem, hires } = terrain512(template, fallback, fine, load)
    const t = { x: 1, y: 5, z: 13 }
    await dem(t, signal)
    await hires(t, signal)
    await dem(t, AbortSignal.abort())
    expect(fallback).toHaveBeenCalledExactlyOnceWith(t, signal)
    expect(fine).toHaveBeenCalledExactlyOnceWith(t, signal)
    expect(load).toHaveBeenCalledTimes(2)
  })
})

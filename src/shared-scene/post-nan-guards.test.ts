// BB1-2: the post chain and the scene shaders must stay NaN-proof (a NaN texel in the half-float scene target
// becomes a black rectangle through the separable blur, see post.ts). Source guards: cheap, no GL needed
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

describe('post chain NaN guards', () => {
  const post = read('./post.ts')
  it('sanitises the scene colour in the bright pass and the combine, and the bloom reads', () => {
    expect(post).toContain('!(c.r <= 1e30)')
    expect(post).toMatch(/BRIGHT_FRAG = SANE_GLSL/)
    expect(post).toMatch(/COMBINE_FRAG = SANE_GLSL/)
    expect(post).toContain('sane(texture2D(tColor, vUv).rgb, vec3(0.0), 64.0)')
    expect(post).toContain('sane(col4.rgb, hazeColor, 1024.0)')
    expect(post).toContain('sane(texture2D(tBloom, vUv).rgb')
  })
  it('tests the exponent bits, not only a comparison (Adreno folds comparisons with a NaN)', () => {
    expect(post).toContain('floatBitsToUint(x) & 0x7f800000u')
    expect(post).toContain('badv(col) ? clamp(hazeColor')
  })
  it('never takes pow of a value that can be negative inside the sRGB mix', () => {
    expect(post).toContain('pow(max(c, vec3(0.0031308))')
  })
})

describe('scene shader NaN guards', () => {
  it('no normalize of a bare derivative cross product (zero on a degenerate quad)', () => {
    const src = read('./gouache.ts')
    const bare = src.match(/normalize\(cross\(dFdx\([^)]*\), dFdy\([^)]*\)\)\)/g)
    expect(bare).toBeNull()
    expect(src.match(/cross\(dFdx\(\w+\), dFdy\(\w+\)\) \+ vec3\(0\.0, 1e-12, 0\.0\)/g)?.length).toBe(3)
  })
})

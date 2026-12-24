import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { COMBINE_FRAG } from './post'
import { lightFor } from './gouache'
import { scenicAmount, scenicLight } from './scenic-look'
import { tuneThemeLight, facetShareOf, withWorldThemeFrag } from './world-theme-shader'

describe('world theme anti-aliasing & purity', () => {
  it('avoids stacking daylight saturation and leaves the night light alone', () => {
    const light = lightFor('midday')
    const base = scenicLight(light, scenicAmount(light))
    const daylight = tuneThemeLight(base, 'ghibli')
    expect(daylight.grade.saturation).toBe(base.grade.saturation)
    expect(daylight.grade.saturation).toBeLessThanOrEqual(1.22)
    expect(scenicLight(light, scenicAmount(light, 1))).toEqual(light)
  })

  it('uses smooth terrain normals in ukiyo-e so woodblock ridges avoid flat-triangle aliasing', () => {
    expect(facetShareOf('ukiyoe')).toBe(0)
    expect(facetShareOf('facets')).toBe(1)
  })

  it('patches COMBINE_FRAG cleanly without mutating the pure base combine shader', () => {
    expect(COMBINE_FRAG).not.toContain('uThemeMode')
    const patched = withWorldThemeFrag(COMBINE_FRAG)
    expect(patched).toContain('fwidth(uVal)')
    expect(patched).toContain('skyFrac')
    expect(patched).toContain('px.y * 0.14')
    expect(patched).not.toContain('px.y * 0.55')
    expect(patched).not.toContain('max(max(step(0.99999, dL)')
  })

  it('keeps FXAA for light and full themes, with one direct pass when post is off', () => {
    const src = readFileSync(new URL('./post.ts', import.meta.url), 'utf8')
    expect(src).toContain("const fastThemeOnly = this.quality === 'off'")
    expect(src).toContain('if (full || (themeOn && !fastThemeOnly))')
    expect(src).toContain('this.pass(this.combine, null)')
  })

  it('uses contour-aligned oil strokes for pleinair and clean optical clarity for real', () => {
    const patched = withWorldThemeFrag(COMBINE_FRAG)
    expect(patched).toContain('vec2 edgeDir')
    expect(patched).not.toContain('sin(px.x * 1.15)')
    expect(patched).not.toContain('floor(lumO * 10.0')
    expect(patched).not.toContain('wpos.xz * 8.2')
    expect(patched).not.toContain('crease * 0.18 + sil * 0.06')
  })
})

import { describe, expect, it } from 'vitest'
import { addLandmark, landmarkFor, type LandmarkKind } from './landmarks'
import { TriBuilder } from './buildings'

describe('places of worship by region', () => {
  it('names decide when they say; the mosque only where it is the overwhelming landmark', () => {
    expect(landmarkFor('maghreb', '')).toBe('mosque-maghreb')
    expect(landmarkFor('sahara-mud', 'Mosquée de Merzouga')).toBe('mosque-mud')
    expect(landmarkFor('arabia', 'مسجد')).toBe('mosque')
    expect(landmarkFor('central-asia', '')).toBe('mosque-tiled')
    expect(landmarkFor('maghreb', 'Église Notre-Dame')).toBe('church')
    expect(landmarkFor('india', 'Shri Ganesh Mandir')).toBe('hindu-temple')
    expect(landmarkFor('india', 'Jama Masjid')).toBe('mosque')
    expect(landmarkFor('india', '')).toBeNull()
    expect(landmarkFor('east-asia', '')).toBeNull()
    expect(landmarkFor('east-asia', 'Lingyin Temple')).toBe('pagoda')
    expect(landmarkFor('southeast-asia', 'Wat Phra Kaew')).toBe('stupa')
    expect(landmarkFor('japan', '八坂神社')).toBe('shrine')
    expect(landmarkFor('japan', '清水寺')).toBe('pagoda')
    expect(landmarkFor('japan', '')).toBeNull()
    expect(landmarkFor('southeast-asia', 'วัดพระสิงห์')).toBe('stupa')
    expect(landmarkFor('southeast-asia', 'มัสยิดช้างเผือก')).toBe('mosque')
    expect(landmarkFor('southeast-asia', 'ศาสนจักร พระเยซูคริสต์')).toBe('church')
    expect(landmarkFor('east-asia', '圣母无原罪主教座堂')).toBe('church')
    expect(landmarkFor('east-asia', '불국사')).toBe('pagoda')
    expect(landmarkFor('east-asia', '사랑방 카페')).toBeNull()
    expect(landmarkFor('central-asia', 'Мечеть Накшин')).toBe('mosque-tiled')
  })
  it('each landmark is a modest massing', () => {
    const kinds: LandmarkKind[] = ['mosque', 'mosque-maghreb', 'mosque-mud', 'mosque-tiled', 'hindu-temple', 'pagoda', 'stupa', 'shrine']
    for (const k of kinds) {
      const G = new TriBuilder()
      addLandmark(G, k, { rect: { cx: 0, cz: 0, w: 20, d: 14, ux: 1, uz: 0 }, ground: [0, 0.5, 0, 0, 0], rnd: () => 0.3 })
      expect(G.triangles).toBeGreaterThan(20)
      expect(G.triangles).toBeLessThan(800)
    }
  })
})

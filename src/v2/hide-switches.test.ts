import { describe, expect, it } from 'vitest'
import { formatHide, hideTagOf, parseHide, toggleHide } from './hide-switches'

describe('hide switches', () => {
  it('parses known chips only, in registry order', () => {
    expect(parseHide('post, clouds,bogus,clouds')).toEqual(['clouds', 'post'])
    expect(parseHide('')).toEqual([])
    expect(parseHide(null)).toEqual([])
  })
  it('toggles', () => {
    expect(toggleHide(['clouds'], 'sky')).toEqual(['clouds', 'sky'])
    expect(toggleHide(['clouds', 'sky'], 'clouds')).toEqual(['sky'])
    expect(formatHide(['post', 'sky'])).toBe('sky,post')
  })
  it('tags objects', () => {
    expect(hideTagOf({ name: '', userData: { kind: 'treeCards' } })).toBe('cards')
    expect(hideTagOf({ name: '', userData: { water: true } })).toBe('water')
    expect(hideTagOf({ name: 'far rings', userData: {} })).toBe('far')
    expect(hideTagOf({ name: '', userData: { hide: 'sky' } })).toBe('sky')
    expect(hideTagOf({ name: 'x', userData: {} })).toBeNull()
  })
})

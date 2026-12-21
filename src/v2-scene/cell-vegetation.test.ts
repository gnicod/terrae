import { describe, expect, it } from 'vitest'
import { CARD_TRIS, CARDS_R0, FULL_TREE_TRIS, TREES_FULL_R0, treeCaps } from './cell-vegetation'

describe('treeCaps (the dense-cell rule for trees, J11b)', () => {
  it('keeps the J11 numbers without an allowance or when they fit', () => {
    expect(treeCaps(TREES_FULL_R0, CARDS_R0)).toEqual({ full: TREES_FULL_R0, cards: CARDS_R0 })
    expect(treeCaps(TREES_FULL_R0, CARDS_R0, 1e9)).toEqual({ full: TREES_FULL_R0, cards: CARDS_R0 })
  })

  it('gives full trees up first (their places become cards), then thins the cards', () => {
    const J11 = TREES_FULL_R0 * FULL_TREE_TRIS + CARDS_R0 * CARD_TRIS
    const half = treeCaps(TREES_FULL_R0, CARDS_R0, J11 / 2)
    expect(half.cards).toBe(CARDS_R0)
    expect(half.full).toBeLessThan(TREES_FULL_R0)
    expect(half.full * FULL_TREE_TRIS + half.cards * CARD_TRIS).toBeLessThanOrEqual(J11 / 2)
    const tiny = treeCaps(TREES_FULL_R0, CARDS_R0, 400)
    expect(tiny.full).toBe(0)
    expect(tiny.cards).toBe(Math.floor(400 / CARD_TRIS))
    expect(treeCaps(TREES_FULL_R0, CARDS_R0, 0)).toEqual({ full: 0, cards: 0 })
  })
})

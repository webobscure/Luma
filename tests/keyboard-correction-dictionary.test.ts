import { describe, expect, it } from 'vitest'
import {
  defaultIgnoredAbbreviations,
  isIgnoredCorrectionWord,
  normalizeIgnoredWords
} from '../src/shared/keyboard-correction-dictionary'
import { createPhysicalTypingPlan, findLayoutCorrection } from '../src/modules/keyboard-layout/layout-correction'

describe('keyboard correction dictionary', () => {
  it.each(defaultIgnoredAbbreviations)('preserves the built-in abbreviation %s in both cases', (word) => {
    const layout = /[а-яё]/iu.test(word) ? 'ru' : 'en'
    for (const token of [word, word.toLocaleLowerCase('ru'), `${word}.`]) {
      const strokes = createPhysicalTypingPlan(token)
      expect(strokes).not.toBeNull()
      expect(findLayoutCorrection(strokes!, layout, { allowSingleLetter: true })).toBeNull()
    }
  })

  it('normalizes imported words, deduplicating case while retaining display spelling', () => {
    expect(normalizeIgnoredWords([' ЖБЦ ', 'ZBC', 'zbc', 42, null, '', 'two words', 'x'.repeat(101)]))
      .toEqual(['ЖБЦ', 'ZBC'])
    expect(normalizeIgnoredWords(null)).toEqual([])
  })

  it('matches full words, including a trailing punctuation mark, rather than prefixes', () => {
    expect(isIgnoredCorrectionWord('ghbdtn.', ['GHBDTN'])).toBe(true)
    expect(isIgnoredCorrectionWord('ghbdtns', ['GHBDTN'])).toBe(false)
  })

  it('bounds imported dictionaries', () => {
    expect(normalizeIgnoredWords(Array.from({ length: 1005 }, (_, index) => `A${index}`)))
      .toHaveLength(1000)
  })
})

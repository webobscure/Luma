import { describe, expect, it } from 'vitest'
import {
  isProductMode,
  productModeHasDictation,
  productModeHasKeyboardCorrection
} from '../src/shared/product-mode'

describe('product mode policy', () => {
  it('keeps dictation-only as the backward-compatible default capability', () => {
    expect(productModeHasDictation('dictation')).toBe(true)
    expect(productModeHasKeyboardCorrection('dictation')).toBe(false)
  })

  it('enables both capabilities only in the combined mode', () => {
    expect(productModeHasDictation('dictation-keyboard')).toBe(true)
    expect(productModeHasKeyboardCorrection('dictation-keyboard')).toBe(true)
  })

  it('disables microphone functionality in keyboard-only mode', () => {
    expect(productModeHasDictation('keyboard')).toBe(false)
    expect(productModeHasKeyboardCorrection('keyboard')).toBe(true)
    expect(isProductMode('unknown')).toBe(false)
  })
})

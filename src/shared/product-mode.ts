import type { ProductMode } from './contracts'

export function productModeHasDictation(mode: ProductMode): boolean {
  return mode !== 'keyboard'
}

export function productModeHasKeyboardCorrection(mode: ProductMode): boolean {
  return mode !== 'dictation'
}

export function isProductMode(value: unknown): value is ProductMode {
  return ['dictation', 'dictation-keyboard', 'keyboard'].includes(String(value))
}

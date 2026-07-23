import { describe, expect, it } from 'vitest'
import {
  findLayoutCorrection,
  wordForLayout,
  type PhysicalKeyStroke
} from '../src/modules/keyboard-layout/layout-correction'

const keycodes: Readonly<Record<string, number>> = {
  q: 16, w: 17, e: 18, r: 19, t: 20, y: 21, u: 22, i: 23, o: 24, p: 25,
  a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38,
  z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50
}

describe('keyboard layout correction', () => {
  it('corrects a well-known Russian word typed with the English layout', () => {
    const strokes = physicalWord('ghbdtn', true)
    expect(wordForLayout(strokes, 'en')).toBe('Ghbdtn')
    expect(findLayoutCorrection(strokes, 'en')).toEqual({
      original: 'Ghbdtn',
      replacement: 'Привет'
    })
  })

  it('corrects an English word typed with the Russian layout', () => {
    const strokes = physicalWord('hello')
    expect(wordForLayout(strokes, 'ru')).toBe('руддщ')
    expect(findLayoutCorrection(strokes, 'ru')).toEqual({
      original: 'руддщ',
      replacement: 'hello'
    })
  })

  it('does not rewrite a valid word or an uncertain token', () => {
    expect(findLayoutCorrection(physicalWord('hello'), 'en')).toBeNull()
    expect(findLayoutCorrection(physicalWord('qzxv'), 'en')).toBeNull()
  })
})

function physicalWord(value: string, capitalize = false): PhysicalKeyStroke[] {
  return [...value].map((character, index) => {
    const keycode = keycodes[character]
    if (!keycode) throw new Error(`Missing test keycode for ${character}`)
    return { keycode, shiftKey: capitalize && index === 0 }
  })
}

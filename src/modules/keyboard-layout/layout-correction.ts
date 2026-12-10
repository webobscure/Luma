import { isIgnoredCorrectionWord } from '../../shared/keyboard-correction-dictionary'
import { technicalEnglishWords } from './technical-dictionary'
import { trigramPlausibility } from './trigram-model'
import { commonEnglishWords, commonRussianWords } from './common-language-words'

export type SupportedKeyboardLayout = 'en' | 'ru'

export interface PhysicalKeyStroke {
  keycode: number
  shiftKey: boolean
}

export interface PhysicalTypingStroke extends PhysicalKeyStroke {
  layout: SupportedKeyboardLayout | null
}

export interface LayoutCorrection {
  original: string
  replacement: string
}

export interface LayoutCorrectionOptions {
  allowSingleLetter?: boolean
  ignoredWords?: readonly string[]
  /**
   * Language the word before this one turned out to be. People write in runs,
   * so it shifts the margin slightly rather than deciding anything.
   */
  previousLayout?: SupportedKeyboardLayout
}

export interface TextLayoutConversion {
  sourceLayout: SupportedKeyboardLayout
  targetLayout: SupportedKeyboardLayout
  replacement: string
}

const physicalLetters: Readonly<Record<number, readonly [string, string]>> = {
  16: ['q', 'й'], 17: ['w', 'ц'], 18: ['e', 'у'], 19: ['r', 'к'], 20: ['t', 'е'],
  21: ['y', 'н'], 22: ['u', 'г'], 23: ['i', 'ш'], 24: ['o', 'щ'], 25: ['p', 'з'],
  30: ['a', 'ф'], 31: ['s', 'ы'], 32: ['d', 'в'], 33: ['f', 'а'], 34: ['g', 'п'],
  35: ['h', 'р'], 36: ['j', 'о'], 37: ['k', 'л'], 38: ['l', 'д'], 44: ['z', 'я'],
  45: ['x', 'ч'], 46: ['c', 'с'], 47: ['v', 'м'], 48: ['b', 'и'], 49: ['n', 'т'],
  50: ['m', 'ь'], 39: [';', 'ж'], 40: ["'", 'э'], 41: ['`', 'ё'], 26: ['[', 'х'],
  27: [']', 'ъ'], 51: [',', 'б'], 52: ['.', 'ю']
}

const shiftedCharacters: Readonly<Partial<Record<SupportedKeyboardLayout, Readonly<Record<number, string>>>>> = {
  en: { 39: ':', 40: '"', 41: '~', 26: '{', 27: '}', 51: '<', 52: '>' }
}

const layoutIndependentCharacters: Readonly<Record<string, number>> = {
  ' ': 57,
  '\n': 28,
  '\t': 15
}

const englishSymbolKeys: Readonly<Record<string, PhysicalKeyStroke>> = {
  '-': { keycode: 12, shiftKey: false }, '_': { keycode: 12, shiftKey: true },
  '=': { keycode: 13, shiftKey: false }, '+': { keycode: 13, shiftKey: true },
  '/': { keycode: 53, shiftKey: false }, '?': { keycode: 53, shiftKey: true },
  '1': { keycode: 2, shiftKey: false }, '!': { keycode: 2, shiftKey: true },
  '2': { keycode: 3, shiftKey: false }, '@': { keycode: 3, shiftKey: true },
  '3': { keycode: 4, shiftKey: false }, '#': { keycode: 4, shiftKey: true },
  '4': { keycode: 5, shiftKey: false }, '$': { keycode: 5, shiftKey: true },
  '5': { keycode: 6, shiftKey: false }, '%': { keycode: 6, shiftKey: true },
  '6': { keycode: 7, shiftKey: false }, '^': { keycode: 7, shiftKey: true },
  '7': { keycode: 8, shiftKey: false }, '&': { keycode: 8, shiftKey: true },
  '8': { keycode: 9, shiftKey: false }, '*': { keycode: 9, shiftKey: true },
  '9': { keycode: 10, shiftKey: false }, '(': { keycode: 10, shiftKey: true },
  '0': { keycode: 11, shiftKey: false }, ')': { keycode: 11, shiftKey: true }
}

/** What one physical key produces in one layout: unshifted, then shifted. */
type KeyCharacters = readonly [string, string]
type LayoutKeyTable = Readonly<Record<number, KeyCharacters>>

export type KeyboardLayoutMap = Readonly<
  Partial<Record<SupportedKeyboardLayout, Readonly<Record<string, readonly string[]>>>>
>

function defaultKeyTables(): Record<SupportedKeyboardLayout, LayoutKeyTable> {
  const en: Record<number, KeyCharacters> = {}
  const ru: Record<number, KeyCharacters> = {}
  for (const [rawKeycode, pair] of Object.entries(physicalLetters)) {
    const keycode = Number(rawKeycode)
    en[keycode] = [pair[0], shiftedCharacters.en?.[keycode] ?? pair[0].toLocaleUpperCase('en')]
    ru[keycode] = [pair[1], pair[1].toLocaleUpperCase('ru')]
  }
  return { en, ru }
}

let keyTables = defaultKeyTables()
let englishToRussianCharacters = createLayoutCharacterMap('en', 'ru')
let russianToEnglishCharacters = createLayoutCharacterMap('ru', 'en')
const englishPunctuationKeycodes = new Set([39, 40, 41, 26, 27, 51, 52])

/**
 * Replaces the assumed US/ЙЦУКЕН table with what the user's installed input
 * sources actually produce, as reported by the macOS helper.
 *
 * A layout such as Russian — PC, ABC-QWERTZ or Dvorak puts different letters on
 * the same keys, and every conversion built from the assumed table would be
 * wrong. The map is rejected rather than half-applied when it looks incomplete,
 * because a partial table would silently corrupt words.
 */
export function installKeyboardLayoutMap(map: KeyboardLayoutMap): boolean {
  const next: Record<SupportedKeyboardLayout, Record<number, KeyCharacters>> = { en: {}, ru: {} }
  for (const layout of ['en', 'ru'] as const) {
    for (const [rawKeycode, characters] of Object.entries(map[layout] ?? {})) {
      const keycode = Number(rawKeycode)
      const plain = characters[0]
      if (!Number.isInteger(keycode) || typeof plain !== 'string' || plain.length === 0) continue
      next[layout][keycode] = [plain, characters[1] ?? plain]
    }
  }
  const shared = Object.keys(next.en).filter((keycode) => next.ru[Number(keycode)] !== undefined)
  if (shared.length < 20) return false

  keyTables = next
  englishToRussianCharacters = createLayoutCharacterMap('en', 'ru')
  russianToEnglishCharacters = createLayoutCharacterMap('ru', 'en')
  return true
}

/** Restores the built-in table. Used when the helper is unavailable. */
export function resetKeyboardLayoutMap(): void {
  keyTables = defaultKeyTables()
  englishToRussianCharacters = createLayoutCharacterMap('en', 'ru')
  russianToEnglishCharacters = createLayoutCharacterMap('ru', 'en')
}

const englishWords = new Set([...commonEnglishWords, ...technicalEnglishWords])
const russianWords = commonRussianWords

// A word that is in the dictionary is decided on that alone; this only has to
// separate a plausible unknown word from a wrong-layout token.
const DICTIONARY_SCORE = 12

export function isLetterKey(keycode: number): boolean {
  return keyTables.en[keycode] !== undefined
}

export function wordForLayout(
  strokes: readonly PhysicalKeyStroke[],
  layout: SupportedKeyboardLayout
): string {
  return strokes.map((stroke) => {
    const characters = keyTables[layout][stroke.keycode]
    if (!characters) return ''
    return characters[stroke.shiftKey ? 1 : 0]
  }).join('')
}

export function findLayoutCorrection(
  strokes: readonly PhysicalKeyStroke[],
  activeLayout: SupportedKeyboardLayout,
  options: LayoutCorrectionOptions = {}
): LayoutCorrection | null {
  if (isIgnoredCorrectionWord(wordForLayout(strokes, activeLayout), options.ignoredWords)) return null
  // Punctuation-position keys are also Russian letters, so `djj,ot.` converts
  // as a whole to the pronounceable `вообщею`. When dropping that final key
  // leaves a word the dictionary knows, the user typed punctuation instead:
  // prefer `вообще.` and keep the mark.
  const withPunctuation = findTrailingPunctuationCorrection(strokes, activeLayout, options)
  if (withPunctuation?.prefixKnown) return withPunctuation.correction

  const direct = findDirectLayoutCorrection(strokes, activeLayout, options)
  if (direct) return direct
  return withPunctuation?.correction ?? null
}

function findTrailingPunctuationCorrection(
  strokes: readonly PhysicalKeyStroke[],
  activeLayout: SupportedKeyboardLayout,
  options: LayoutCorrectionOptions
): { correction: LayoutCorrection; prefixKnown: boolean } | null {
  if (activeLayout !== 'en' || strokes.length <= 1) return null
  const trailing = strokes.at(-1)
  if (!trailing || !isEnglishPunctuationStroke(trailing)) return null
  const prefixCorrection = findDirectLayoutCorrection(
    strokes.slice(0, -1),
    activeLayout,
    options
  )
  if (!prefixCorrection) return null
  const punctuation = wordForLayout([trailing], activeLayout)
  return {
    correction: {
      original: prefixCorrection.original + punctuation,
      replacement: prefixCorrection.replacement + punctuation
    },
    prefixKnown: dictionaryFor(activeLayout === 'en' ? 'ru' : 'en')
      .has(prefixCorrection.replacement.toLocaleLowerCase('ru'))
  }
}

function findDirectLayoutCorrection(
  strokes: readonly PhysicalKeyStroke[],
  activeLayout: SupportedKeyboardLayout,
  options: LayoutCorrectionOptions
): LayoutCorrection | null {
  if (strokes.length < 1 || strokes.length > 40) return null
  if (strokes.length === 1 && !options.allowSingleLetter) return null
  const otherLayout: SupportedKeyboardLayout = activeLayout === 'en' ? 'ru' : 'en'
  const original = wordForLayout(strokes, activeLayout)
  const replacement = wordForLayout(strokes, otherLayout)
  const originalScore = wordScore(original, activeLayout)
  const replacementScore = wordScore(replacement, otherLayout)
  const replacementKnown = dictionaryFor(otherLayout).has(replacement.toLocaleLowerCase(otherLayout))
  const originalKnown = dictionaryFor(activeLayout).has(original.toLocaleLowerCase(activeLayout))
  const lengthAdvantage = strokes.length >= 8 ? 3 : strokes.length >= 5 ? 4 : 6
  const minimumAdvantage = lengthAdvantage + contextAdjustment(
    options.previousLayout,
    activeLayout,
    otherLayout
  )
  if (
    originalKnown ||
    (!replacementKnown && replacementScore < originalScore + minimumAdvantage)
  ) return null
  return { original, replacement }
}

export function createPhysicalTypingPlan(text: string): PhysicalTypingStroke[] | null {
  const plan: PhysicalTypingStroke[] = []
  for (const character of Array.from(text)) {
    const independentKeycode = layoutIndependentCharacters[character]
    if (independentKeycode !== undefined) {
      plan.push({ keycode: independentKeycode, shiftKey: false, layout: null })
      continue
    }
    const preferredLayouts: readonly SupportedKeyboardLayout[] = /[а-яё]/iu.test(character)
      ? ['ru', 'en']
      : ['en', 'ru']
    let stroke: PhysicalTypingStroke | null = null
    for (const layout of preferredLayouts) {
      const physical = physicalStrokeForCharacter(character, layout)
      if (!physical) continue
      stroke = { ...physical, layout }
      break
    }
    if (!stroke) return null
    plan.push(stroke)
  }
  return plan
}

export function convertTextKeyboardLayout(text: string): TextLayoutConversion | null {
  const characters = Array.from(text)
  const latinCount = characters.filter((character) => /[a-z]/iu.test(character)).length
  const cyrillicCount = characters.filter((character) => /[а-яё]/iu.test(character)).length
  if (latinCount === 0 && cyrillicCount === 0) return null
  const sourceLayout: SupportedKeyboardLayout = latinCount >= cyrillicCount ? 'en' : 'ru'
  const targetLayout: SupportedKeyboardLayout = sourceLayout === 'en' ? 'ru' : 'en'
  const characterMap = sourceLayout === 'en'
    ? englishToRussianCharacters
    : russianToEnglishCharacters
  const replacement = characters.map((character) => characterMap[character] ?? character).join('')
  if (replacement === text) return null
  return { sourceLayout, targetLayout, replacement }
}

function createLayoutCharacterMap(
  sourceLayout: SupportedKeyboardLayout,
  targetLayout: SupportedKeyboardLayout
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const rawKeycode of Object.keys(keyTables[sourceLayout])) {
    const keycode = Number(rawKeycode)
    const source = keyTables[sourceLayout][keycode]
    const target = keyTables[targetLayout][keycode]
    if (!source || !target) continue
    result[source[0]] = target[0]
    result[source[1]] = target[1]
  }
  return result
}

function isEnglishPunctuationStroke(stroke: PhysicalKeyStroke): boolean {
  return englishPunctuationKeycodes.has(stroke.keycode)
}

function physicalStrokeForCharacter(
  character: string,
  layout: SupportedKeyboardLayout
): PhysicalKeyStroke | null {
  if (layout === 'en') {
    const symbol = englishSymbolKeys[character]
    if (symbol) return symbol
  }
  for (const rawKeycode of Object.keys(keyTables[layout])) {
    const keycode = Number(rawKeycode)
    const characters = keyTables[layout][keycode]
    if (!characters) continue
    if (characters[0] === character) return { keycode, shiftKey: false }
    if (characters[1] === character) return { keycode, shiftKey: true }
  }
  return null
}

function wordScore(word: string, layout: SupportedKeyboardLayout): number {
  const lower = word.toLocaleLowerCase(layout)
  let score = dictionaryFor(layout).has(lower) ? DICTIONARY_SCORE : 0
  score += plausibilityBonus(trigramPlausibility(lower, layout))
  const vowels = layout === 'en' ? /[aeiouy]/gu : /[аеёиоуыэюя]/gu
  if (vowels.test(lower)) score += 1
  else if (lower.length >= 4) score -= 2
  return score
}

/**
 * Nudges the margin by the language of the preceding word. Someone mid-sentence
 * in Russian is likely still writing Russian, but a single point cannot
 * override the dictionary or a clear statistical verdict.
 */
function contextAdjustment(
  previousLayout: SupportedKeyboardLayout | undefined,
  activeLayout: SupportedKeyboardLayout,
  otherLayout: SupportedKeyboardLayout
): number {
  if (!previousLayout) return 0
  if (previousLayout === otherLayout) return -1
  if (previousLayout === activeLayout) return 1
  return 0
}

/**
 * Maps an average trigram log-probability onto the same scale the decision
 * margins use. A natural word sits near -7 and scores about 8; a wrong-layout
 * token sits near -12 and scores about 0.
 */
function plausibilityBonus(plausibility: number): number {
  return Math.max(-6, Math.min(10, (plausibility + 12) * 1.5))
}

function dictionaryFor(layout: SupportedKeyboardLayout): ReadonlySet<string> {
  return layout === 'en' ? englishWords : russianWords
}

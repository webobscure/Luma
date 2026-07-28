import { technicalEnglishWords } from './technical-dictionary'

export type SupportedKeyboardLayout = 'en' | 'ru'

export interface PhysicalKeyStroke {
  keycode: number
  shiftKey: boolean
}

export interface LayoutCorrection {
  original: string
  replacement: string
}

export interface LayoutCorrectionOptions {
  allowSingleLetter?: boolean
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

const englishToRussianCharacters = createLayoutCharacterMap('en', 'ru')
const russianToEnglishCharacters = createLayoutCharacterMap('ru', 'en')

const englishWords = new Set([
  'a', 'about', 'add', 'after', 'all', 'also', 'and', 'app', 'are', 'as', 'at', 'be', 'before',
  'but', 'by', 'can', 'client', 'code', 'controller', 'create', 'data', 'do', 'endpoint', 'error',
  'fetch', 'file', 'for', 'from', 'function', 'get', 'good', 'has', 'have', 'hello', 'how', 'i',
  'if', 'in', 'into', 'is', 'it', 'key', 'layout', 'local', 'make', 'message', 'new', 'not', 'of',
  'on', 'or', 'please', 'query', 'react', 'return', 'set', 'signal', 'storage', 'text', 'that',
  'the', 'this', 'to', 'type', 'typescript', 'use', 'user', 'was', 'we', 'what', 'when', 'with',
  'word', 'work', 'yes', 'you', 'your',
  ...technicalEnglishWords
])

const russianWords = new Set([
  'а', 'будет', 'без', 'был', 'было', 'в', 'вам', 'вас', 'вот', 'все', 'всего', 'вы',
  'да', 'давай', 'дела', 'для', 'до', 'добавь', 'его', 'если', 'есть', 'еще', 'и', 'из',
  'или', 'к', 'как', 'клавиатура', 'когда', 'который', 'можем', 'можно', 'мы', 'на', 'надо', 'не',
  'но', 'новый', 'нужно', 'о', 'он', 'она', 'оно', 'от', 'отлично', 'по', 'пока', 'потом', 'почему',
  'привет', 'приложение', 'с', 'сейчас', 'сделай', 'собрать', 'так', 'текст', 'то', 'только', 'тут', 'ты', 'у',
  'уже', 'хорошо', 'хочу', 'что', 'чтобы', 'это', 'этот', 'я'
])

const englishNgrams = ['th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd', 'ti', 'es', 'or', 'te', 'of']
const russianNgrams = ['ст', 'но', 'ен', 'то', 'на', 'ов', 'ни', 'ра', 'во', 'ко', 'пр', 'по', 'ет', 'ть', 'ог']

export function isLetterKey(keycode: number): boolean {
  return physicalLetters[keycode] !== undefined
}

export function wordForLayout(
  strokes: readonly PhysicalKeyStroke[],
  layout: SupportedKeyboardLayout
): string {
  const index = layout === 'en' ? 0 : 1
  return strokes.map((stroke) => {
    const pair = physicalLetters[stroke.keycode]
    if (!pair) return ''
    const character = pair[index]
    if (!stroke.shiftKey) return character
    return shiftedCharacters[layout]?.[stroke.keycode] ?? character.toLocaleUpperCase(layout)
  }).join('')
}

export function findLayoutCorrection(
  strokes: readonly PhysicalKeyStroke[],
  activeLayout: SupportedKeyboardLayout,
  options: LayoutCorrectionOptions = {}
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
  const minimumAdvantage = strokes.length >= 8 ? 3 : strokes.length >= 5 ? 4 : 6
  if (
    originalKnown ||
    (!replacementKnown && replacementScore < originalScore + minimumAdvantage)
  ) return null
  return { original, replacement }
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
  const sourceIndex = sourceLayout === 'en' ? 0 : 1
  const targetIndex = targetLayout === 'en' ? 0 : 1
  for (const [rawKeycode, pair] of Object.entries(physicalLetters)) {
    const keycode = Number(rawKeycode)
    const source = pair[sourceIndex]
    const target = pair[targetIndex]
    result[source] = target
    const uppercaseSource = source.toLocaleUpperCase(sourceLayout)
    if (uppercaseSource !== source) {
      result[uppercaseSource] = target.toLocaleUpperCase(targetLayout)
    }
    const shiftedSource = shiftedCharacters[sourceLayout]?.[keycode]
      ?? source.toLocaleUpperCase(sourceLayout)
    const shiftedTarget = shiftedCharacters[targetLayout]?.[keycode]
      ?? target.toLocaleUpperCase(targetLayout)
    result[shiftedSource] = shiftedTarget
  }
  return result
}

function wordScore(word: string, layout: SupportedKeyboardLayout): number {
  const lower = word.toLocaleLowerCase(layout)
  let score = dictionaryFor(layout).has(lower) ? 12 : 0
  for (const ngram of layout === 'en' ? englishNgrams : russianNgrams) {
    if (lower.includes(ngram)) score += 2
  }
  const vowels = layout === 'en' ? /[aeiouy]/gu : /[аеёиоуыэюя]/gu
  if (vowels.test(lower)) score += 1
  else if (lower.length >= 4) score -= 2
  return score
}

function dictionaryFor(layout: SupportedKeyboardLayout): ReadonlySet<string> {
  return layout === 'en' ? englishWords : russianWords
}

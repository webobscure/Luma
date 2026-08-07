import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventType, type UiohookKeyboardEvent } from 'uiohook-napi'
import {
  createPhysicalTypingPlan,
  convertTextKeyboardLayout,
  findLayoutCorrection,
  wordForLayout,
  installKeyboardLayoutMap,
  resetKeyboardLayoutMap,
  type KeyboardLayoutMap,
  type PhysicalKeyStroke
} from '../src/modules/keyboard-layout/layout-correction'
import { KeyboardLayoutCorrectionService } from '../src/main/services/keyboard-layout-correction'
import { trigramPlausibility } from '../src/modules/keyboard-layout/trigram-model'
import { commonRussianWords } from '../src/modules/keyboard-layout/common-language-words'

const keycodes: Readonly<Record<string, number>> = {
  q: 16, w: 17, e: 18, r: 19, t: 20, y: 21, u: 22, i: 23, o: 24, p: 25,
  a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38,
  z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50,
  ';': 39, "'": 40, '`': 41, '[': 26, ']': 27, ',': 51, '.': 52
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

  it('corrects Jnkbxyj to Отлично', () => {
    expect(findLayoutCorrection(physicalWord('jnkbxyj', true), 'en')).toEqual({
      original: 'Jnkbxyj',
      replacement: 'Отлично'
    })
  })

  it('corrects Ntgthm to Теперь and preserves capitalization', () => {
    expect(findLayoutCorrection(physicalWord('ntgthm', true), 'en')).toEqual({
      original: 'Ntgthm',
      replacement: 'Теперь'
    })
  })

  it('corrects the reported Crfxfk and preserves sentence punctuation', () => {
    expect(findLayoutCorrection(physicalWord('crfxfk', true), 'en')).toEqual({
      original: 'Crfxfk',
      replacement: 'Скачал'
    })
    expect(findLayoutCorrection(physicalWord('djj,ot.'), 'en')).toEqual({
      original: 'djj,ot.',
      replacement: 'вообще.'
    })
  })

  it('corrects representative high-frequency Russian words', () => {
    const examples = new Map([
      ['cgfcb,j', 'спасибо'],
      ['gj;fkeqcnf', 'пожалуйста'],
      ['gjyzk', 'понял'],
      ['hf,jnftn', 'работает'],
      ['ghjdthbnm', 'проверить'],
      ['bcghfdbnm', 'исправить'],
      ['rjytxyj', 'конечно'],
      ['ghfdbkmyj', 'правильно']
    ])
    for (const [typed, replacement] of examples) {
      expect(findLayoutCorrection(physicalWord(typed), 'en')?.replacement).toBe(replacement)
    }
  })

  it('corrects the reported conversational phrases', () => {
    const examples = new Map([
      ['yerf', 'нука'],
      ['ghjdthbv', 'проверим'],
      ['nt,z', 'тебя'],
      ['djj,ot', 'вообще'],
      ['hf,jnftim', 'работаешь']
    ])
    for (const [typed, replacement] of examples) {
      expect(findLayoutCorrection(physicalWord(typed), 'en')?.replacement).toBe(replacement)
    }
  })

  it('keeps representative common English words in the English layout', () => {
    for (const word of ['always', 'another', 'because', 'possible', 'problem', 'today']) {
      expect(findLayoutCorrection(physicalWord(word), 'en')).toBeNull()
    }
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

  it('does not rewrite a valid Russian verb form typed with the Russian layout', () => {
    const strokes = physicalWord('pflth;bdftimcz')
    expect(wordForLayout(strokes, 'ru')).toBe('задерживаешься')
    expect(findLayoutCorrection(strokes, 'ru')).toBeNull()
  })

  it('recognizes inflected Russian words typed in the English layout', () => {
    expect(findLayoutCorrection(physicalWord('dsltktybtv'), 'en')?.replacement)
      .toBe('выделением')
    expect(findLayoutCorrection(physicalWord('ntrcnf'), 'en')?.replacement)
      .toBe('текста')
  })

  it('recognizes common developer commands typed with the Russian layout', () => {
    for (const command of ['npm', 'run', 'dev', 'dist', 'artisan', 'yii', 'node.js', 'useeffect', 'vue']) {
      expect(findLayoutCorrection(physicalWord(command), 'ru')?.replacement).toBe(command)
    }
  })

  it('treats punctuation-position keys as Russian letters when appropriate', () => {
    const strokes = physicalWord('cj,hfnm')
    expect(wordForLayout(strokes, 'en')).toBe('cj,hfnm')
    expect(findLayoutCorrection(strokes, 'en')).toEqual({
      original: 'cj,hfnm',
      replacement: 'собрать'
    })
  })

  it('manually converts selected text in both directions', () => {
    expect(convertTextKeyboardLayout('Ghbdtn, rfr ltkf!')).toEqual({
      sourceLayout: 'en',
      targetLayout: 'ru',
      replacement: 'Приветб как дела!'
    })
    expect(convertTextKeyboardLayout('Руддщ цщкдв')).toEqual({
      sourceLayout: 'ru',
      targetLayout: 'en',
      replacement: 'Hello world'
    })
  })

  it('can correct a separated one-letter Russian preposition', () => {
    expect(findLayoutCorrection(physicalWord('c', true), 'en', { allowSingleLetter: true }))
      .toEqual({ original: 'C', replacement: 'С' })
  })

  it('rewrites the complete phrase ghbdtn rfr ltkf after the idle timeout', async () => {
    vi.useFakeTimers()
    const replacements: Array<{
      count: number
      text: string
      targetLayout: string
      keystrokeCount: number
    }> = []
    const service = new KeyboardLayoutCorrectionService(
      {
        getActiveKeyboardLayout: async () => 'en',
        replaceRecentText: async (count, text, context) => {
          replacements.push({
            count,
            text,
            targetLayout: context.targetLayout,
            keystrokeCount: context.keystrokes.length
          })
        }
      },
      {
        getActiveApplication: async () => ({
          platform: 'darwin',
          processId: 200,
          isSecureField: false,
          capturedAt: new Date().toISOString()
        })
      },
      100
    )

    for (const character of 'ghbdtn rfr ltkf') {
      service.observe(eventFor(character))
    }
    await vi.advanceTimersByTimeAsync(320)

    expect(replacements).toEqual([{
      count: 15,
      text: 'привет как дела',
      targetLayout: 'ru',
      keystrokeCount: 15
    }])
  })

  it('rewrites C dsltktybtv ntrcnf and keeps the Russian layout as the target', async () => {
    vi.useFakeTimers()
    const replacements: Array<{ text: string; targetLayout: string }> = []
    const service = new KeyboardLayoutCorrectionService(
      {
        getActiveKeyboardLayout: async () => 'en',
        replaceRecentText: async (_count, text, context) => {
          replacements.push({ text, targetLayout: context.targetLayout })
        }
      },
      {
        getActiveApplication: async () => ({
          platform: 'darwin',
          processId: 200,
          isSecureField: false,
          capturedAt: new Date().toISOString()
        })
      },
      100
    )

    for (const character of 'C dsltktybtv ntrcnf') service.observe(eventFor(character))
    await vi.advanceTimersByTimeAsync(320)

    expect(replacements).toEqual([{
      text: 'С выделением текста',
      targetLayout: 'ru'
    }])
  })

  it('rewrites the exact reported sentence as a rapid input burst', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      {
        getActiveKeyboardLayout: async () => 'en',
        replaceRecentText
      },
      {
        getActiveApplication: async () => ({
          platform: 'darwin',
          processId: 200,
          isSecureField: false,
          capturedAt: new Date().toISOString()
        })
      },
      100
    )

    for (const character of 'Crfxfk Ybxtuj yt hf,jnftn djj,ot.') {
      service.observe(eventFor(character))
    }
    await vi.advanceTimersByTimeAsync(320)

    expect(replaceRecentText).toHaveBeenCalledWith(
      33,
      'Скачал Ничего не работает вообще.',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 200 })
    )
  })

  it('builds a physical typing plan for mixed corrected text without a clipboard', () => {
    const plan = createPhysicalTypingPlan('Скачал. hello')
    expect(plan).not.toBeNull()
    expect(plan?.filter((stroke) => stroke.layout === 'ru')).toHaveLength(6)
    expect(plan?.filter((stroke) => stroke.layout === 'en')).toHaveLength(6)
    expect(plan?.at(-1)).toEqual({ keycode: 24, shiftKey: false, layout: 'en' })
  })
})

afterEach(() => {
  vi.useRealTimers()
})

function physicalWord(value: string, capitalize = false): PhysicalKeyStroke[] {
  return [...value].map((character, index) => {
    const keycode = keycodes[character]
    if (!keycode) throw new Error(`Missing test keycode for ${character}`)
    return { keycode, shiftKey: capitalize && index === 0 }
  })
}

function eventFor(character: string): UiohookKeyboardEvent {
  const normalized = character.toLocaleLowerCase('en')
  const keycode = character === ' ' ? 57 : keycodes[normalized]
  if (!keycode) throw new Error(`Missing test keycode for ${character}`)
  return {
    type: EventType.EVENT_KEY_PRESSED,
    time: Date.now(),
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: character !== normalized,
    keycode
  }
}

describe('expanded vocabulary', () => {
  const strokesFor = (word: string): PhysicalKeyStroke[] => {
    const plan = createPhysicalTypingPlan(word)
    if (!plan) throw new Error(`No typing plan for ${word}`)
    return plan.map(({ keycode, shiftKey }) => ({ keycode, shiftKey }))
  }

  it('corrects Russian words that use the punctuation-position keys', () => {
    // "можешь" needs ; (ж) and "люблю" needs both . (ю) and , (б). These keys
    // are letters in the Russian layout, so a word must not stop at them.
    for (const [word, typed] of [['можешь', 'vj;tim'], ['люблю', 'k.,k.']] as const) {
      const correction = findLayoutCorrection(strokesFor(word), 'en', { allowSingleLetter: true })
      expect(correction, `${word} must be corrected`).toEqual({
        original: typed,
        replacement: word
      })
    }
  })

  it('recovers developer terms typed on the Russian layout', () => {
    for (const word of ['claude', 'codex', 'cursor', 'commit', 'docker', 'python', 'branch']) {
      const correction = findLayoutCorrection(strokesFor(word), 'ru', { allowSingleLetter: true })
      expect(correction?.replacement, `${word} must be recovered`).toBe(word)
    }
  })

  it('leaves correctly typed words in both languages alone', () => {
    for (const word of ['привет', 'спасибо', 'сегодня', 'можешь', 'люблю', 'настройки']) {
      expect(findLayoutCorrection(strokesFor(word), 'ru', { allowSingleLetter: true }), word).toBeNull()
    }
    for (const word of ['hello', 'thanks', 'because', 'computer', 'settings', 'different']) {
      expect(findLayoutCorrection(strokesFor(word), 'en', { allowSingleLetter: true }), word).toBeNull()
    }
  })
})

describe('trigram plausibility', () => {
  const strokesFor = (word: string): PhysicalKeyStroke[] => {
    const plan = createPhysicalTypingPlan(word)
    if (!plan) throw new Error(`No typing plan for ${word}`)
    return plan.map(({ keycode, shiftKey }) => ({ keycode, shiftKey }))
  }

  it('recovers Russian words that no dictionary entry covers', () => {
    for (const word of [
      'разработчик', 'конфигурация', 'пользовательский', 'обстоятельство',
      'взаимодействие', 'характеристика', 'последовательность'
    ]) {
      expect(commonRussianWords.has(word), `${word} must stay out of the dictionary`).toBe(false)
      expect(findLayoutCorrection(strokesFor(word), 'en', { allowSingleLetter: true })?.replacement, word)
        .toBe(word)
    }
  })

  it('scores real words far above wrong-layout tokens', () => {
    // "привет" typed on the English layout reads "ghbdtn", which no English
    // text produces. The gap is what the decision margin is measured against.
    expect(trigramPlausibility('привет', 'ru')).toBeGreaterThan(-9)
    expect(trigramPlausibility('ghbdtn', 'en')).toBeLessThan(-11)
    expect(trigramPlausibility('hello', 'en')).toBeGreaterThan(-9)
    expect(trigramPlausibility('руддщ', 'ru')).toBeLessThan(-11)
  })

  it('leaves text alone when neither reading is plausible', () => {
    // Keyboard mashing must not be rewritten in either direction.
    for (const noise of ['фывапр', 'йцукен', 'asdfgh', 'qwerty']) {
      const strokes = strokesFor(noise)
      const asRussian = findLayoutCorrection(strokes, 'ru', { allowSingleLetter: true })
      expect(asRussian?.replacement ?? null, `${noise} on the Russian layout`).toBeNull()
    }
  })

  it('treats an unseen sequence as the corpus floor rather than a free pass', () => {
    // Latin letters have no Russian trigrams at all, so the score must sink.
    expect(trigramPlausibility('zzzzzz', 'ru')).toBeLessThan(-14)
    expect(trigramPlausibility('ъъъъъъ', 'en')).toBeLessThan(-14)
  })
})

describe('previous word context', () => {
  const strokesFor = (word: string): PhysicalKeyStroke[] => {
    const plan = createPhysicalTypingPlan(word)
    if (!plan) throw new Error(`No typing plan for ${word}`)
    return plan.map(({ keycode, shiftKey }) => ({ keycode, shiftKey }))
  }

  it('cannot override a dictionary hit in either direction', () => {
    // "hello" is English however Russian the surrounding text is.
    for (const previousLayout of ['ru', 'en'] as const) {
      expect(findLayoutCorrection(strokesFor('hello'), 'en', { previousLayout })).toBeNull()
    }
    // And a wrong-layout token is still corrected after an English word.
    expect(findLayoutCorrection(strokesFor('привет'), 'en', { previousLayout: 'en' })?.replacement)
      .toBe('привет')
  })

  it('shifts only the margin, so a clear verdict is unchanged', () => {
    for (const word of ['разработчик', 'конфигурация', 'взаимодействие']) {
      const strokes = strokesFor(word)
      for (const previousLayout of [undefined, 'ru', 'en'] as const) {
        expect(findLayoutCorrection(strokes, 'en', { previousLayout })?.replacement, `${word}/${previousLayout}`)
          .toBe(word)
      }
    }
  })

  it('carries the resolved language across a buffered phrase', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      {
        getActiveApplication: async () => ({
          platform: 'darwin' as const,
          processId: 42,
          isSecureField: false,
          capturedAt: new Date().toISOString()
        })
      },
      99
    )
    // "привет как дела " typed on the English layout.
    for (const character of 'ghbdtn rfr ltkf ') service.observe(eventFor(character))
    await vi.advanceTimersByTimeAsync(20)

    expect(replaceRecentText).toHaveBeenCalledOnce()
    expect(replaceRecentText).toHaveBeenCalledWith(
      'ghbdtn rfr ltkf '.length,
      'привет как дела ',
      expect.objectContaining({ targetLayout: 'ru' })
    )
  })
})

describe('installed keyboard layout map', () => {
  afterEach(() => {
    resetKeyboardLayoutMap()
  })

  const usAndJcuken = (): KeyboardLayoutMap => ({
    en: Object.fromEntries(Object.entries({
      16: ['q', 'Q'], 17: ['w', 'W'], 18: ['e', 'E'], 19: ['r', 'R'], 20: ['t', 'T'],
      21: ['y', 'Y'], 22: ['u', 'U'], 23: ['i', 'I'], 24: ['o', 'O'], 25: ['p', 'P'],
      30: ['a', 'A'], 31: ['s', 'S'], 32: ['d', 'D'], 33: ['f', 'F'], 34: ['g', 'G'],
      35: ['h', 'H'], 36: ['j', 'J'], 37: ['k', 'K'], 38: ['l', 'L'], 44: ['z', 'Z'],
      45: ['x', 'X'], 46: ['c', 'C'], 47: ['v', 'V'], 48: ['b', 'B'], 49: ['n', 'N'],
      50: ['m', 'M']
    })),
    ru: Object.fromEntries(Object.entries({
      16: ['й', 'Й'], 17: ['ц', 'Ц'], 18: ['у', 'У'], 19: ['к', 'К'], 20: ['е', 'Е'],
      21: ['н', 'Н'], 22: ['г', 'Г'], 23: ['ш', 'Ш'], 24: ['щ', 'Щ'], 25: ['з', 'З'],
      30: ['ф', 'Ф'], 31: ['ы', 'Ы'], 32: ['в', 'В'], 33: ['а', 'А'], 34: ['п', 'П'],
      35: ['р', 'Р'], 36: ['о', 'О'], 37: ['л', 'Л'], 38: ['д', 'Д'], 44: ['я', 'Я'],
      45: ['ч', 'Ч'], 46: ['с', 'С'], 47: ['м', 'М'], 48: ['и', 'И'], 49: ['т', 'Т'],
      50: ['ь', 'Ь']
    }))
  })

  it('converts through the installed table rather than the built-in one', () => {
    const swapped = usAndJcuken()
    // A layout that puts "ы" where ЙЦУКЕН puts "ф".
    const russian = { ...swapped.ru, 30: ['ы', 'Ы'], 31: ['ф', 'Ф'] }
    expect(installKeyboardLayoutMap({ en: swapped.en, ru: russian })).toBe(true)

    expect(wordForLayout([{ keycode: 30, shiftKey: false }], 'ru')).toBe('ы')
    expect(wordForLayout([{ keycode: 31, shiftKey: false }], 'ru')).toBe('ф')
  })

  it('rejects an incomplete map instead of half-applying it', () => {
    const before = wordForLayout([{ keycode: 30, shiftKey: false }], 'ru')
    expect(installKeyboardLayoutMap({ en: { 30: ['a', 'A'] }, ru: { 30: ['ф', 'Ф'] } })).toBe(false)
    expect(wordForLayout([{ keycode: 30, shiftKey: false }], 'ru')).toBe(before)
  })

  it('keeps correcting words after a map is installed', () => {
    expect(installKeyboardLayoutMap(usAndJcuken())).toBe(true)
    expect(findLayoutCorrection(physicalWord('ghbdtn', false), 'en')?.replacement).toBe('привет')
  })

  it('restores the built-in table on reset', () => {
    installKeyboardLayoutMap({ ...usAndJcuken(), ru: { ...usAndJcuken().ru, 30: ['ы', 'Ы'] } })
    resetKeyboardLayoutMap()
    expect(wordForLayout([{ keycode: 30, shiftKey: false }], 'ru')).toBe('ф')
  })
})

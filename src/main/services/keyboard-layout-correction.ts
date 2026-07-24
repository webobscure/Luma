import type { UiohookKeyboardEvent } from 'uiohook-napi'
import {
  findLayoutCorrection,
  isLetterKey,
  type PhysicalKeyStroke,
  type SupportedKeyboardLayout,
  wordForLayout
} from '../../modules/keyboard-layout/layout-correction'
import type { ActiveApplicationProvider } from '../../modules/insertion/ports'

const BACKSPACE_KEY = 14
const SPACE_KEY = 57
const ENTER_KEY = 28
const TAB_KEY = 15
const SEPARATOR_SETTLE_MS = 25
const WORD_IDLE_MS = 500
const MAX_BUFFERED_CHARACTERS = 120

interface BufferedWord {
  strokes: PhysicalKeyStroke[]
  separator: string
}

export interface KeyboardCorrectionInput {
  getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'>
  replaceRecentText(
    characterCount: number,
    replacement: string,
    context: KeyboardCorrectionReplacementContext
  ): Promise<void>
}

export interface KeyboardCorrectionReplacementContext {
  targetLayout: SupportedKeyboardLayout
  keystrokes: PhysicalKeyStroke[]
  expectedProcessId?: number
}

export class KeyboardLayoutCorrectionService {
  private strokes: PhysicalKeyStroke[] = []
  private words: BufferedWord[] = []
  private generation = 0
  private contextPromise: ReturnType<ActiveApplicationProvider['getActiveApplication']> | null = null
  private layoutPromise: ReturnType<KeyboardCorrectionInput['getActiveKeyboardLayout']> | null = null
  private environmentCapturedAt = 0
  private correctionTimer: ReturnType<typeof setTimeout> | null = null
  private replacing = false

  constructor(
    private readonly input: KeyboardCorrectionInput,
    private readonly applications: ActiveApplicationProvider,
    private readonly ownProcessId: number,
    private readonly reportFailure: (error: unknown) => void = () => undefined
  ) {}

  get isReplacing(): boolean {
    return this.replacing
  }

  reset(): void {
    if (this.correctionTimer) clearTimeout(this.correctionTimer)
    this.correctionTimer = null
    this.generation += 1
    this.strokes = []
    this.words = []
    this.contextPromise = null
    this.layoutPromise = null
    this.environmentCapturedAt = 0
  }

  prepare(): void {
    this.reset()
    this.captureEnvironment()
  }

  observe(event: UiohookKeyboardEvent, blockedApplicationIds: readonly string[] = []): void {
    if (this.replacing) return
    if (event.metaKey || event.ctrlKey || event.altKey) {
      this.reset()
      return
    }
    if (isLetterKey(event.keycode)) {
      this.cancelScheduledCorrection()
      if (this.strokes.length === 0 && this.words.length === 0) this.captureEnvironment()
      if (this.strokes.length >= 40) {
        this.reset()
        return
      }
      this.strokes.push({ keycode: event.keycode, shiftKey: event.shiftKey })
      this.generation += 1
      if (this.bufferedCharacterCount() > MAX_BUFFERED_CHARACTERS) {
        this.reset()
        return
      }
      this.scheduleCorrection(WORD_IDLE_MS, blockedApplicationIds)
      return
    }
    if (event.keycode === BACKSPACE_KEY) {
      this.cancelScheduledCorrection()
      if (this.strokes.length > 0) {
        this.strokes.pop()
      } else {
        const previousWord = this.words.pop()
        if (previousWord) this.strokes = previousWord.strokes
      }
      this.generation += 1
      if (this.strokes.length > 0) this.scheduleCorrection(WORD_IDLE_MS, blockedApplicationIds)
      return
    }
    const separator = separatorFor(event.keycode)
    if (separator && this.strokes.length > 0) {
      this.cancelScheduledCorrection()
      this.words.push({ strokes: this.strokes, separator })
      this.strokes = []
      this.generation += 1
      this.scheduleCorrection(SEPARATOR_SETTLE_MS, blockedApplicationIds)
      return
    }
    this.reset()
  }

  private cancelScheduledCorrection(): void {
    if (!this.correctionTimer) return
    clearTimeout(this.correctionTimer)
    this.correctionTimer = null
  }

  private scheduleCorrection(delay: number, blockedApplicationIds: readonly string[]): void {
    this.cancelScheduledCorrection()
    const generation = this.generation
    const blocked = new Set(blockedApplicationIds.map((value) => value.toLocaleLowerCase()))
    this.correctionTimer = setTimeout(() => {
      this.correctionTimer = null
      void this.correct(generation, blocked).catch(this.reportFailure)
    }, delay)
  }

  private bufferedCharacterCount(): number {
    return this.strokes.length + this.words.reduce(
      (total, word) => total + word.strokes.length + word.separator.length,
      0
    )
  }

  private captureEnvironment(): void {
    if (
      this.contextPromise &&
      this.layoutPromise &&
      Date.now() - this.environmentCapturedAt < 2_000
    ) return
    this.environmentCapturedAt = Date.now()
    this.contextPromise = this.applications.getActiveApplication().catch(() => ({
      platform: 'unknown',
      capturedAt: new Date().toISOString(),
      isSecureField: true
    }))
    this.layoutPromise = this.input.getActiveKeyboardLayout().catch(() => 'unknown')
  }

  private async correct(
    generation: number,
    blockedApplicationIds: ReadonlySet<string>
  ): Promise<void> {
    const contextPromise = this.contextPromise
    const layoutPromise = this.layoutPromise
    if (!contextPromise || !layoutPromise) return
    const [context, layout] = await Promise.all([contextPromise, layoutPromise])
    if (
      generation !== this.generation ||
      layout === 'unknown' ||
      context.isSecureField !== false ||
      context.processId === this.ownProcessId ||
      Boolean(context.applicationId && blockedApplicationIds.has(context.applicationId.toLocaleLowerCase())) ||
      Boolean(context.executablePath && blockedApplicationIds.has(context.executablePath.toLocaleLowerCase()))
    ) {
      if (generation === this.generation) this.reset()
      return
    }
    const bufferedWords = [
      ...this.words,
      ...(this.strokes.length > 0 ? [{ strokes: this.strokes, separator: '' }] : [])
    ]
    const corrections = bufferedWords.map((word) =>
      findLayoutCorrection(word.strokes, layout, {
        allowSingleLetter: word.separator.length > 0
      })
    )
    const allWordsNeedCorrection = corrections.every((correction) => correction !== null)
    const replacement = bufferedWords.map((word, index) =>
      `${corrections[index]?.replacement ?? wordForLayout(word.strokes, layout)}${word.separator}`
    ).join('')
    const characterCount = bufferedWords.reduce(
      (total, word) => total + word.strokes.length + word.separator.length,
      0
    )
    if (!allWordsNeedCorrection || characterCount < 1 || generation !== this.generation) {
      if (generation === this.generation) {
        const unfinishedWordCanContinue = this.words.length === 0 && this.strokes.length > 0
        if (!unfinishedWordCanContinue) this.reset()
      }
      return
    }
    this.replacing = true
    try {
      const targetLayout: SupportedKeyboardLayout = layout === 'en' ? 'ru' : 'en'
      await this.input.replaceRecentText(characterCount, replacement, {
        targetLayout,
        expectedProcessId: context.processId,
        keystrokes: bufferedWords.flatMap((word) => [
          ...word.strokes,
          ...separatorKeystrokes(word.separator)
        ])
      })
      this.reset()
    } finally {
      this.replacing = false
    }
  }
}

function separatorKeystrokes(separator: string): PhysicalKeyStroke[] {
  if (separator === ' ') return [{ keycode: SPACE_KEY, shiftKey: false }]
  if (separator === '\n') return [{ keycode: ENTER_KEY, shiftKey: false }]
  if (separator === '\t') return [{ keycode: TAB_KEY, shiftKey: false }]
  return []
}

function separatorFor(keycode: number): string | null {
  if (keycode === SPACE_KEY) return ' '
  if (keycode === ENTER_KEY) return '\n'
  if (keycode === TAB_KEY) return '\t'
  return null
}

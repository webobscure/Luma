import { isGamingApplication } from '../../modules/keyboard-layout/game-mode'
import type { UiohookKeyboardEvent } from 'uiohook-napi'
import {
  findLayoutCorrection,
  isLetterKey,
  type PhysicalKeyStroke,
  type SupportedKeyboardLayout,
  wordForLayout
} from '../../modules/keyboard-layout/layout-correction'
import type { ActiveApplicationProvider } from '../../modules/insertion/ports'
import type { KeyboardCorrectionScope } from '../../shared/contracts'

const MINUS_KEYS = new Set([12, 74])
const SHIFT_KEYS = new Set([42, 54])
const BACKSPACE_KEY = 14
const SPACE_KEY = 57
const ENTER_KEY = 28
const TAB_KEY = 15
const MODIFIER_KEYS = new Set([29, 3613, 56, 3640, 42, 54, 3675, 3676])
// A completed word must be corrected before a fast typist reaches the next
// character. The native helper keeps replacement serialized, so only a tiny
// event-settle window is needed here.
const SEPARATOR_SETTLE_MS = 8
const WORD_IDLE_MS = 300
const MAX_BUFFERED_CHARACTERS = 120

interface BufferedWord {
  strokes: PhysicalKeyStroke[]
  separator: string
}

interface PendingWordSnapshot {
  strokes: PhysicalKeyStroke[]
  contextPromise: ReturnType<ActiveApplicationProvider['getActiveApplication']>
  layoutPromise: ReturnType<KeyboardCorrectionInput['getActiveKeyboardLayout']>
}

export interface KeyboardCorrectionApplicationPolicy {
  scope: KeyboardCorrectionScope
  applicationIds: readonly string[]
  ignoredWords?: readonly string[]
}

/** Why a buffered word was left untouched. Carries no text and no app identity. */
export type CorrectionSkipReason =
  | 'gaming-application'
  | 'layout-unknown'
  /** The focused element could not be read at all, usually a missing permission. */
  | 'focus-unknown'
  | 'protected-field'
  | 'own-process'
  | 'excluded-application'

export interface KeyboardCorrectionApplicationProvider extends ActiveApplicationProvider {
  getKeyboardCorrectionApplication?(): ReturnType<ActiveApplicationProvider['getActiveApplication']>
}

const defaultApplicationPolicy: KeyboardCorrectionApplicationPolicy = {
  scope: 'all-except',
  applicationIds: []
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
  private dashPrefixedToken = false
  private strokes: PhysicalKeyStroke[] = []
  private words: BufferedWord[] = []
  private generation = 0
  private contextPromise: ReturnType<ActiveApplicationProvider['getActiveApplication']> | null = null
  private layoutPromise: ReturnType<KeyboardCorrectionInput['getActiveKeyboardLayout']> | null = null
  private environmentCapturedAt = 0
  private correctionTimer: ReturnType<typeof setTimeout> | null = null
  private replacing = false
  private recentPendingWord: PendingWordSnapshot | null = null

  constructor(
    private readonly input: KeyboardCorrectionInput,
    private readonly applications: KeyboardCorrectionApplicationProvider,
    private readonly ownProcessId: number,
    private readonly reportFailure: (error: unknown) => void = () => undefined,
    /**
     * Receives a reason code whenever a buffered word is deliberately left
     * alone. Reason codes only; never the typed text or the application name.
     */
    private readonly reportSkip: (reason: CorrectionSkipReason) => void = () => undefined,
    private readonly canModifyLayout: (processId?: number) => Promise<boolean> = async () => true
  ) {}

  private skipReason(
    context: Awaited<ReturnType<ActiveApplicationProvider['getActiveApplication']>>,
    applicationPolicy: KeyboardCorrectionApplicationPolicy
  ): CorrectionSkipReason | null {
    // Both still fail closed. They are reported apart because an unreadable
    // focus points at Accessibility/Automation permission, while a true secure
    // field is the feature working as intended.
    if (isGamingApplication(context)) return 'gaming-application'
    if (context.isSecureField === undefined) return 'focus-unknown'
    if (context.isSecureField) return 'protected-field'
    if (context.processId === this.ownProcessId) return 'own-process'
    if (!applicationPolicyAllows(context, applicationPolicy)) return 'excluded-application'
    return null
  }

  get isReplacing(): boolean {
    return this.replacing
  }

  reset(clearRecentPendingWord = true): void {
    if (this.correctionTimer) clearTimeout(this.correctionTimer)
    this.correctionTimer = null
    this.generation += 1
    this.strokes = []
    this.words = []
    this.dashPrefixedToken = false
    this.contextPromise = null
    this.layoutPromise = null
    this.environmentCapturedAt = 0
    if (clearRecentPendingWord) this.recentPendingWord = null
  }

  prepare(): void {
    this.reset()
    this.captureEnvironment()
  }

  observe(
    event: UiohookKeyboardEvent,
    applicationPolicy: KeyboardCorrectionApplicationPolicy = defaultApplicationPolicy
  ): void {
    if (this.replacing) return
    if (MODIFIER_KEYS.has(event.keycode)) {
      const preserveDash = this.dashPrefixedToken && SHIFT_KEYS.has(event.keycode)
      this.rememberPendingWord()
      this.reset(false)
      this.dashPrefixedToken = preserveDash
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      this.reset()
      return
    }
    if (MINUS_KEYS.has(event.keycode) && (!event.shiftKey || event.keycode === 74)) {
      this.reset()
      this.dashPrefixedToken = true
      return
    }
    if (this.dashPrefixedToken) {
      // Keep the entire flag intact, including pauses, Shift and Backspace.
      // Navigation or a separator ends it; the next word is checked normally.
      if (!isLetterKey(event.keycode) && event.keycode !== BACKSPACE_KEY &&
          !(event.keycode >= 2 && event.keycode <= 13)) this.reset()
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
      this.scheduleCorrection(WORD_IDLE_MS, applicationPolicy)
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
      if (this.strokes.length > 0) this.scheduleCorrection(WORD_IDLE_MS, applicationPolicy)
      return
    }
    const separator = separatorFor(event.keycode)
    if (separator && this.strokes.length > 0) {
      this.cancelScheduledCorrection()
      this.words.push({ strokes: this.strokes, separator })
      this.strokes = []
      this.generation += 1
      this.scheduleCorrection(SEPARATOR_SETTLE_MS, applicationPolicy)
      return
    }
    this.reset()
  }

  async correctPendingWord(
    applicationPolicy: KeyboardCorrectionApplicationPolicy = defaultApplicationPolicy
  ): Promise<boolean> {
    this.cancelScheduledCorrection()
    const generation = this.generation
    const pending = this.currentPendingWord() ?? this.validRecentPendingWord()
    if (!pending || this.replacing) return false
    const [context, layout] = await Promise.all([
      pending.contextPromise,
      pending.layoutPromise
    ])
    if (layout === 'unknown') {
      this.reportSkip('layout-unknown')
      this.reset()
      return false
    }
    const skip = this.skipReason(context, normalizeApplicationPolicy(applicationPolicy))
    if (skip) {
      this.reportSkip(skip)
      this.reset()
      return false
    }
    const allowed = await this.canModifyLayout(context.processId)
    if (generation !== this.generation) return false
    if (!allowed) {
      this.reset()
      return false
    }
    const targetLayout: SupportedKeyboardLayout = layout === 'en' ? 'ru' : 'en'
    this.replacing = true
    try {
      await this.input.replaceRecentText(
        pending.strokes.length,
        wordForLayout(pending.strokes, targetLayout),
        {
          targetLayout,
          expectedProcessId: context.processId,
          keystrokes: pending.strokes
        }
      )
      this.reset()
      return true
    } finally {
      this.replacing = false
    }
  }

  private cancelScheduledCorrection(): void {
    if (!this.correctionTimer) return
    clearTimeout(this.correctionTimer)
    this.correctionTimer = null
  }

  private scheduleCorrection(
    delay: number,
    applicationPolicy: KeyboardCorrectionApplicationPolicy
  ): void {
    this.cancelScheduledCorrection()
    const generation = this.generation
    const policy = normalizeApplicationPolicy(applicationPolicy)
    this.correctionTimer = setTimeout(() => {
      this.correctionTimer = null
      void this.correct(generation, policy).catch(this.reportFailure)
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
    const keyboardContext = this.applications.getKeyboardCorrectionApplication?.()
    this.contextPromise = (keyboardContext ?? this.applications.getActiveApplication()).catch(() => ({
      platform: 'unknown',
      capturedAt: new Date().toISOString(),
      // Unknown, not "protected": the probe failed rather than reporting a
      // secure field. Correction still refuses to run, but the log says why.
      isSecureField: undefined
    }))
    this.layoutPromise = this.input.getActiveKeyboardLayout().catch(() => 'unknown')
  }

  private currentPendingWord(): PendingWordSnapshot | null {
    if (
      this.words.length > 0 ||
      this.strokes.length === 0 ||
      !this.contextPromise ||
      !this.layoutPromise
    ) return null
    return {
      strokes: [...this.strokes],
      contextPromise: this.contextPromise,
      layoutPromise: this.layoutPromise
    }
  }

  private rememberPendingWord(): void {
    const pending = this.currentPendingWord()
    if (pending) this.recentPendingWord = pending
  }

  private validRecentPendingWord(): PendingWordSnapshot | null {
    return this.recentPendingWord
  }

  private async correct(
    generation: number,
    applicationPolicy: KeyboardCorrectionApplicationPolicy
  ): Promise<void> {
    const contextPromise = this.contextPromise
    const layoutPromise = this.layoutPromise
    if (!contextPromise || !layoutPromise) return
    const [context, layout] = await Promise.all([contextPromise, layoutPromise])
    if (generation !== this.generation) return
    if (layout === 'unknown') {
      this.reportSkip('layout-unknown')
      this.reset()
      return
    }
    const skip = this.skipReason(context, applicationPolicy)
    if (skip) {
      this.reportSkip(skip)
      this.reset()
      return
    }
    const bufferedWords = [
      ...this.words,
      ...(this.strokes.length > 0 ? [{ strokes: this.strokes, separator: '' }] : [])
    ]
    const otherLayout: SupportedKeyboardLayout = layout === 'en' ? 'ru' : 'en'
    // Each word is judged knowing what the word before it turned out to be, so
    // a run of Russian words makes the next one slightly easier to accept.
    let previousLayout: SupportedKeyboardLayout | undefined
    const corrections = bufferedWords.map((word) => {
      const correction = findLayoutCorrection(word.strokes, layout, {
        allowSingleLetter: word.separator.length > 0,
        previousLayout,
        ignoredWords: applicationPolicy.ignoredWords
      })
      previousLayout = correction ? otherLayout : layout
      return correction
    })
    const trailingWordNeedsCorrection = corrections.at(-1) !== null
    const hasCorrection = corrections.some((correction) => correction !== null)
    const replacement = bufferedWords.map((word, index) =>
      `${corrections[index]?.replacement ?? wordForLayout(word.strokes, layout)}${word.separator}`
    ).join('')
    const characterCount = bufferedWords.reduce(
      (total, word) => total + word.strokes.length + word.separator.length,
      0
    )
    if (
      !hasCorrection ||
      !trailingWordNeedsCorrection ||
      characterCount < 1 ||
      generation !== this.generation
    ) {
      if (generation === this.generation) {
        const unfinishedWordCanContinue = this.words.length === 0 && this.strokes.length > 0
        if (!unfinishedWordCanContinue) this.reset()
      }
      return
    }
    const allowed = await this.canModifyLayout(context.processId)
    if (generation !== this.generation) return
    if (!allowed) {
      this.reset()
      return
    }
    this.replacing = true
    try {
      await this.input.replaceRecentText(characterCount, replacement, {
        targetLayout: otherLayout,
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

function normalizeApplicationPolicy(
  policy: KeyboardCorrectionApplicationPolicy
): KeyboardCorrectionApplicationPolicy {
  return {
    scope: policy.scope,
    ignoredWords: policy.ignoredWords,
    applicationIds: policy.applicationIds
      .map((value) => value.trim().toLocaleLowerCase())
      .filter(Boolean)
  }
}

/**
 * Every name a user could reasonably enter for the active application.
 *
 * macOS reports `localizedName`, which is often the short menu-bar name
 * ("Code"), while the name a user recognises is the installed bundle
 * ("Visual Studio Code"). Matching only the short name silently ignored such
 * rules, so the bundle name derived from its path is accepted as well.
 */
export function applicationRuleIdentifiers(
  context: Awaited<ReturnType<ActiveApplicationProvider['getActiveApplication']>>
): string[] {
  const values = [context.applicationId, context.applicationName, context.executablePath]
    .filter((value): value is string => Boolean(value))
  const bundleName = context.executablePath?.split('/').pop()?.replace(/\.app$/iu, '')
  if (bundleName) values.push(bundleName)
  return values.map((value) => value.toLocaleLowerCase())
}

function applicationPolicyAllows(
  context: Awaited<ReturnType<ActiveApplicationProvider['getActiveApplication']>>,
  policy: KeyboardCorrectionApplicationPolicy
): boolean {
  const identifiers = applicationRuleIdentifiers(context)
  const matches = policy.applicationIds.some((rule) => identifiers.some((identifier) =>
    identifier === rule || (rule.includes('/') && identifier.startsWith(rule))))
  return policy.scope === 'only' ? matches : !matches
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

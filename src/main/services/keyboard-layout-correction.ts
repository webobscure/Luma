import type { UiohookKeyboardEvent } from 'uiohook-napi'
import {
  findLayoutCorrection,
  isLetterKey,
  type PhysicalKeyStroke,
  type SupportedKeyboardLayout
} from '../../modules/keyboard-layout/layout-correction'
import type { ActiveApplicationProvider } from '../../modules/insertion/ports'

const BACKSPACE_KEY = 14
const SPACE_KEY = 57
const ENTER_KEY = 28
const TAB_KEY = 15

export interface KeyboardCorrectionInput {
  getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'>
  replaceRecentText(characterCount: number, replacement: string): Promise<void>
}

export class KeyboardLayoutCorrectionService {
  private strokes: PhysicalKeyStroke[] = []
  private generation = 0
  private contextPromise: ReturnType<ActiveApplicationProvider['getActiveApplication']> | null = null
  private layoutPromise: ReturnType<KeyboardCorrectionInput['getActiveKeyboardLayout']> | null = null
  private replacing = false

  constructor(
    private readonly input: KeyboardCorrectionInput,
    private readonly applications: ActiveApplicationProvider,
    private readonly ownProcessId: number
  ) {}

  get isReplacing(): boolean {
    return this.replacing
  }

  reset(): void {
    this.generation += 1
    this.strokes = []
    this.contextPromise = null
    this.layoutPromise = null
  }

  observe(event: UiohookKeyboardEvent, blockedApplicationIds: readonly string[] = []): void {
    if (this.replacing) return
    if (event.metaKey || event.ctrlKey || event.altKey) {
      this.reset()
      return
    }
    if (isLetterKey(event.keycode)) {
      if (this.strokes.length === 0) this.captureEnvironment()
      if (this.strokes.length < 40) {
        this.strokes.push({ keycode: event.keycode, shiftKey: event.shiftKey })
      }
      this.generation += 1
      return
    }
    if (event.keycode === BACKSPACE_KEY) {
      this.strokes.pop()
      this.generation += 1
      return
    }
    const separator = separatorFor(event.keycode)
    if (separator && this.strokes.length > 0) {
      const strokes = this.strokes
      const contextPromise = this.contextPromise
      const layoutPromise = this.layoutPromise
      const generation = ++this.generation
      this.strokes = []
      this.contextPromise = null
      this.layoutPromise = null
      void this.correct(
        strokes,
        separator,
        generation,
        contextPromise,
        layoutPromise,
        new Set(blockedApplicationIds.map((value) => value.toLocaleLowerCase()))
      ).catch(() => undefined)
      return
    }
    this.reset()
  }

  private captureEnvironment(): void {
    this.contextPromise = this.applications.getActiveApplication().catch(() => ({
      platform: 'unknown',
      capturedAt: new Date().toISOString(),
      isSecureField: true
    }))
    this.layoutPromise = this.input.getActiveKeyboardLayout().catch(() => 'unknown')
  }

  private async correct(
    strokes: readonly PhysicalKeyStroke[],
    separator: string,
    generation: number,
    contextPromise: ReturnType<ActiveApplicationProvider['getActiveApplication']> | null,
    layoutPromise: ReturnType<KeyboardCorrectionInput['getActiveKeyboardLayout']> | null,
    blockedApplicationIds: ReadonlySet<string>
  ): Promise<void> {
    if (!contextPromise || !layoutPromise) return
    const [context, layout] = await Promise.all([contextPromise, layoutPromise])
    if (generation !== this.generation) return
    const currentContext = await this.applications.getActiveApplication().catch(() => null)
    if (
      generation !== this.generation ||
      !currentContext ||
      currentContext.processId !== context.processId ||
      layout === 'unknown' ||
      context.isSecureField !== false ||
      currentContext.isSecureField !== false ||
      context.processId === this.ownProcessId ||
      Boolean(context.applicationId && blockedApplicationIds.has(context.applicationId.toLocaleLowerCase())) ||
      Boolean(context.executablePath && blockedApplicationIds.has(context.executablePath.toLocaleLowerCase()))
    ) return
    const correction = findLayoutCorrection(strokes, layout)
    if (!correction || generation !== this.generation) return
    this.replacing = true
    try {
      await this.input.replaceRecentText(correction.original.length + separator.length, `${correction.replacement}${separator}`)
    } finally {
      this.replacing = false
    }
  }
}

function separatorFor(keycode: number): string | null {
  if (keycode === SPACE_KEY) return ' '
  if (keycode === ENTER_KEY) return '\n'
  if (keycode === TAB_KEY) return '\t'
  return null
}

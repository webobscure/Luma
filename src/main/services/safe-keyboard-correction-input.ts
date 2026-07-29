import type {
  PhysicalKeyStroke,
  SupportedKeyboardLayout
} from '../../modules/keyboard-layout/layout-correction'
import type {
  KeyboardCorrectionInput,
  KeyboardCorrectionReplacementContext
} from './keyboard-layout-correction'

export interface KeyboardCorrectionPlatformInput {
  getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'>
  replaceRecentText(characterCount: number, replacement: string): Promise<void>
  ensureKeyboardLayout(layout: SupportedKeyboardLayout): Promise<void>
  replaceRecentTextWithKeystrokes(
    characterCount: number,
    replacement: string,
    keystrokes: readonly PhysicalKeyStroke[],
    targetLayout: SupportedKeyboardLayout,
    expectedProcessId?: number
  ): Promise<void>
}

export interface KeyboardLayoutSwitchGuard {
  <Result>(operation: () => Promise<Result>): Promise<Result>
}

export class SafeKeyboardCorrectionInput implements KeyboardCorrectionInput {
  constructor(
    private readonly input: KeyboardCorrectionPlatformInput,
    private readonly withLayoutShortcutSuspended: KeyboardLayoutSwitchGuard = (operation) => operation(),
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'> {
    return this.input.getActiveKeyboardLayout()
  }

  async replaceRecentText(
    characterCount: number,
    replacement: string,
    context: KeyboardCorrectionReplacementContext
  ): Promise<void> {
    await this.withLayoutShortcutSuspended(async () => {
      if (this.platform === 'darwin') {
        await this.input.replaceRecentTextWithKeystrokes(
          characterCount,
          replacement,
          context.keystrokes,
          context.targetLayout,
          context.expectedProcessId
        )
        return
      }
      await this.input.ensureKeyboardLayout(context.targetLayout)
      await this.input.replaceRecentText(characterCount, replacement)
    })
  }
}

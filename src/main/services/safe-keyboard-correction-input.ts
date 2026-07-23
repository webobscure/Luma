import { randomUUID } from 'node:crypto'
import type { ClipboardTransactionManager } from '../../modules/clipboard/clipboard-transaction'
import type { SupportedKeyboardLayout } from '../../modules/keyboard-layout/layout-correction'
import type { KeyboardCorrectionInput } from './keyboard-layout-correction'

export interface KeyboardCorrectionPlatformInput {
  getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'>
  replaceRecentText(characterCount: number, replacement: string): Promise<void>
  selectRecentText(characterCount: number): Promise<void>
  pasteShortcut(): Promise<void>
}

export class SafeKeyboardCorrectionInput implements KeyboardCorrectionInput {
  constructor(
    private readonly input: KeyboardCorrectionPlatformInput,
    private readonly transactions: ClipboardTransactionManager,
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'> {
    return this.input.getActiveKeyboardLayout()
  }

  async replaceRecentText(characterCount: number, replacement: string): Promise<void> {
    if (this.platform !== 'darwin') {
      await this.input.replaceRecentText(characterCount, replacement)
      return
    }

    await this.transactions.run(randomUUID(), replacement, async () => {
      await this.input.selectRecentText(characterCount)
      await this.input.pasteShortcut()
    })
  }
}

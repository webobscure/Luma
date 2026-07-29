import { describe, expect, it, vi } from 'vitest'
import { SafeKeyboardCorrectionInput } from '../src/main/services/safe-keyboard-correction-input'

const keystrokes = [
  { keycode: 35, shiftKey: false },
  { keycode: 18, shiftKey: false }
]

describe('SafeKeyboardCorrectionInput', () => {
  it('uses a target-layout Unicode replacement without selection or clipboard on macOS', async () => {
    const calls: string[] = []
    const input = new SafeKeyboardCorrectionInput(
      {
        getActiveKeyboardLayout: async () => 'en',
        ensureKeyboardLayout: async (layout) => {
          calls.push(`layout:${layout}`)
        },
        replaceRecentText: async () => {
          calls.push('unicode')
        },
        replaceRecentTextWithKeystrokes: async (count, text, strokes, targetLayout, processId) => {
          calls.push(`native:${count}:${text}:${strokes.length}:${targetLayout}:${processId}`)
        }
      },
      async (operation) => {
        calls.push('suspend')
        const result = await operation()
        calls.push('resume')
        return result
      },
      'darwin'
    )

    await input.replaceRecentText(2, 'ру', {
      targetLayout: 'ru',
      expectedProcessId: 42,
      keystrokes
    })

    expect(calls).toEqual(['suspend', 'native:2:ру:2:ru:42', 'resume'])
  })

  it('leaves the target layout active and uses direct Unicode replacement on Windows', async () => {
    const ensureKeyboardLayout = vi.fn(async () => undefined)
    const replaceRecentText = vi.fn(async () => undefined)
    const input = new SafeKeyboardCorrectionInput(
      {
        getActiveKeyboardLayout: async () => 'ru',
        ensureKeyboardLayout,
        replaceRecentText,
        replaceRecentTextWithKeystrokes: async () => undefined
      },
      async (operation) => operation(),
      'win32'
    )

    await input.replaceRecentText(2, 'he', { targetLayout: 'en', keystrokes })

    expect(ensureKeyboardLayout).toHaveBeenCalledWith('en')
    expect(replaceRecentText).toHaveBeenCalledWith(2, 'he')
  })
})

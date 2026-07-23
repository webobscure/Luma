import { describe, expect, it, vi } from 'vitest'
import { ClipboardTransactionManager } from '../src/modules/clipboard/clipboard-transaction'
import type { ClipboardPort, ClipboardSnapshot } from '../src/modules/clipboard/types'
import { SafeKeyboardCorrectionInput } from '../src/main/services/safe-keyboard-correction-input'

describe('SafeKeyboardCorrectionInput', () => {
  it('selects before pasting and restores all clipboard formats on macOS', async () => {
    const previous = snapshot({ 'text/plain': 'old', 'text/html': '<b>old</b>' })
    const clipboard = new MemoryClipboard(previous)
    const calls: string[] = []
    const input = new SafeKeyboardCorrectionInput(
      {
        getActiveKeyboardLayout: async () => 'en',
        replaceRecentText: async () => {
          calls.push('direct')
        },
        selectRecentText: async (count) => {
          calls.push(`select:${count}`)
        },
        pasteShortcut: async () => {
          calls.push(`paste:${await clipboard.readText()}`)
        }
      },
      new ClipboardTransactionManager(clipboard, { wait: async () => undefined }),
      'darwin'
    )

    await input.replaceRecentText(7, 'привет ')

    expect(calls).toEqual(['select:7', 'paste:привет '])
    expect(clipboard.current).toEqual(previous)
  })

  it('keeps direct Unicode replacement on Windows', async () => {
    const replaceRecentText = vi.fn(async () => undefined)
    const clipboard = new MemoryClipboard(snapshot({ 'text/plain': 'old' }))
    const input = new SafeKeyboardCorrectionInput(
      {
        getActiveKeyboardLayout: async () => 'ru',
        replaceRecentText,
        selectRecentText: async () => undefined,
        pasteShortcut: async () => undefined
      },
      new ClipboardTransactionManager(clipboard),
      'win32'
    )

    await input.replaceRecentText(6, 'hello ')
    expect(replaceRecentText).toHaveBeenCalledWith(6, 'hello ')
  })
})

class MemoryClipboard implements ClipboardPort {
  constructor(public current: ClipboardSnapshot) {}
  async readSnapshot(): Promise<ClipboardSnapshot> {
    return structuredClone(this.current)
  }
  async writeSnapshot(value: ClipboardSnapshot): Promise<void> {
    this.current = structuredClone(value)
  }
  async writeText(text: string): Promise<void> {
    this.current = snapshot({ 'text/plain': text })
  }
  async readText(): Promise<string> {
    const entry = this.current.formats.find((value) => value.format === 'text/plain')
    return entry ? new TextDecoder().decode(entry.data) : ''
  }
  async clear(): Promise<void> {
    this.current = { formats: [] }
  }
}

function snapshot(entries: Record<string, string>): ClipboardSnapshot {
  return {
    formats: Object.entries(entries).map(([format, value]) => ({
      format,
      data: new TextEncoder().encode(value)
    }))
  }
}

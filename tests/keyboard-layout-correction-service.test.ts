import { describe, expect, it, vi } from 'vitest'
import type { UiohookKeyboardEvent } from 'uiohook-napi'
import { KeyboardLayoutCorrectionService } from '../src/main/services/keyboard-layout-correction'

describe('KeyboardLayoutCorrectionService', () => {
  it('replaces a completed high-confidence word without using the clipboard', async () => {
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) service.observe(event(keycode))
    await vi.waitFor(() => expect(replaceRecentText).toHaveBeenCalledWith(7, 'привет '))
  })

  it('fails closed for protected or unknown text fields', async () => {
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: true, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) service.observe(event(keycode))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('does not replace after the user continues typing', async () => {
    let resolveLayout: (layout: 'en') => void = () => undefined
    const layout = new Promise<'en'>((resolve) => { resolveLayout = resolve })
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: () => layout, replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const keycode of [34, 35, 48, 32, 20, 49, 57, 30]) service.observe(event(keycode))
    resolveLayout('en')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(replaceRecentText).not.toHaveBeenCalled()
  })
})

function event(keycode: number): UiohookKeyboardEvent {
  return {
    type: 4,
    time: Date.now(),
    keycode,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false
  }
}

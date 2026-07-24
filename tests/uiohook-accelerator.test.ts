import { describe, expect, it } from 'vitest'
import { EventType, UiohookKey, type UiohookKeyboardEvent } from 'uiohook-napi'
import { matchesUiohookAccelerator } from '../src/main/services/uiohook-accelerator'

describe('uiohook accelerator matching', () => {
  it('matches CommandOrControl on the current platform without accepting extra modifiers', () => {
    expect(matchesUiohookAccelerator(
      'CommandOrControl+Shift+L',
      event(UiohookKey.L, { metaKey: true, shiftKey: true }),
      'darwin'
    )).toBe(true)
    expect(matchesUiohookAccelerator(
      'CommandOrControl+Shift+L',
      event(UiohookKey.L, { ctrlKey: true, shiftKey: true }),
      'win32'
    )).toBe(true)
    expect(matchesUiohookAccelerator(
      'CommandOrControl+Shift+L',
      event(UiohookKey.L, { altKey: true, metaKey: true, shiftKey: true }),
      'darwin'
    )).toBe(false)
  })

  it('supports a function key without modifiers', () => {
    expect(matchesUiohookAccelerator('F8', event(UiohookKey.F8), 'darwin')).toBe(true)
  })
})

function event(
  keycode: number,
  modifiers: Partial<Pick<UiohookKeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>> = {}
): UiohookKeyboardEvent {
  return {
    type: EventType.EVENT_KEY_PRESSED,
    time: Date.now(),
    keycode,
    altKey: modifiers.altKey ?? false,
    ctrlKey: modifiers.ctrlKey ?? false,
    metaKey: modifiers.metaKey ?? false,
    shiftKey: modifiers.shiftKey ?? false
  }
}

import { describe, expect, it } from 'vitest'
import {
  acceleratorFromKeyEvent,
  modifierOnlyAcceleratorFromKeyEvent,
  singleModifierAcceleratorFromKeyEvent
} from '../src/renderer/features/shortcuts/accelerator-capture'

describe('shortcut accelerator capture', () => {
  it('captures an Option/Alt plus Space shortcut', () => {
    expect(acceleratorFromKeyEvent(keyEvent('Space', { altKey: true }))).toBe('Alt+Space')
  })

  it('captures macOS Command shortcuts and physical Latin key codes', () => {
    expect(acceleratorFromKeyEvent(keyEvent('KeyL', { metaKey: true, shiftKey: true })))
      .toBe('Command+Shift+L')
  })

  it('accepts function keys without a modifier and rejects bare letters', () => {
    expect(acceleratorFromKeyEvent(keyEvent('F8'))).toBe('F8')
    expect(acceleratorFromKeyEvent(keyEvent('KeyR'))).toBeNull()
  })

  it('captures Shift plus Option without requiring a regular key', () => {
    expect(modifierOnlyAcceleratorFromKeyEvent(keyEvent('AltLeft', {
      altKey: true,
      shiftKey: true
    }))).toBe('Shift+Alt')
    expect(modifierOnlyAcceleratorFromKeyEvent(keyEvent('ShiftLeft', {
      shiftKey: true
    }))).toBeNull()
  })

  it('captures the physical side of a single Option key', () => {
    expect(singleModifierAcceleratorFromKeyEvent(keyEvent('AltLeft', { altKey: true })))
      .toBe('LeftOption')
    expect(singleModifierAcceleratorFromKeyEvent(keyEvent('AltRight', { altKey: true })))
      .toBe('RightOption')
  })
})

function keyEvent(
  code: string,
  modifiers: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}
) {
  return {
    code,
    altKey: modifiers.altKey ?? false,
    ctrlKey: modifiers.ctrlKey ?? false,
    metaKey: modifiers.metaKey ?? false,
    shiftKey: modifiers.shiftKey ?? false
  }
}

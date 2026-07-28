import { UiohookKey } from 'uiohook-napi'
import type { ModifierShortcutEvent } from '../../shared/modifier-shortcut'

const modifierGroups = {
  altKey: [UiohookKey.Alt, UiohookKey.AltRight],
  ctrlKey: [UiohookKey.Ctrl, UiohookKey.CtrlRight],
  metaKey: [UiohookKey.Meta, UiohookKey.MetaRight],
  shiftKey: [UiohookKey.Shift, UiohookKey.ShiftRight]
} as const

const modifierKeyCodes = new Set<number>(Object.values(modifierGroups).flat())

export interface ModifierKeyDownResult {
  chordStarted: boolean
  consumed: boolean
}

export interface ModifierKeyUpResult {
  consumed: boolean
  allReleased: boolean
}

export class ModifierGestureState {
  private readonly pressed = new Set<number>()
  private readonly consumed = new Set<number>()

  keyDown(keycode: number): ModifierKeyDownResult {
    if (!modifierKeyCodes.has(keycode) || this.pressed.has(keycode)) {
      return { chordStarted: false, consumed: this.consumed.has(keycode) }
    }
    const chordStarted = this.pressed.size > 0
    if (chordStarted) this.consumePressed()
    this.pressed.add(keycode)
    if (chordStarted) this.consumed.add(keycode)
    return { chordStarted, consumed: this.consumed.has(keycode) }
  }

  keyUp(keycode: number): ModifierKeyUpResult {
    const consumed = this.consumed.has(keycode)
    if (modifierKeyCodes.has(keycode)) {
      this.pressed.delete(keycode)
      this.consumed.delete(keycode)
    }
    const allReleased = this.pressed.size === 0
    if (allReleased) this.consumed.clear()
    return { consumed, allReleased }
  }

  consumePressed(): void {
    for (const keycode of this.pressed) this.consumed.add(keycode)
  }

  isConsumed(keycode: number): boolean {
    return this.consumed.has(keycode)
  }

  modifiers(): ModifierShortcutEvent {
    return {
      altKey: modifierGroups.altKey.some((keycode) => this.pressed.has(keycode)),
      ctrlKey: modifierGroups.ctrlKey.some((keycode) => this.pressed.has(keycode)),
      metaKey: modifierGroups.metaKey.some((keycode) => this.pressed.has(keycode)),
      shiftKey: modifierGroups.shiftKey.some((keycode) => this.pressed.has(keycode))
    }
  }

  reset(): void {
    this.pressed.clear()
    this.consumed.clear()
  }
}

export function isModifierKeyCode(keycode: number): boolean {
  return modifierKeyCodes.has(keycode)
}

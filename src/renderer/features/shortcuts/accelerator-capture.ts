import type { SingleModifierShortcut } from '../../../shared/modifier-shortcut'

export interface AcceleratorKeyEvent {
  code: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

const namedKeys: Readonly<Record<string, string>> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  Delete: 'Delete'
}

export function acceleratorFromKeyEvent(event: AcceleratorKeyEvent): string | null {
  const key = acceleratorKey(event.code)
  if (!key) return null
  const modifiers: string[] = []
  if (event.metaKey) modifiers.push('Command')
  if (event.ctrlKey) modifiers.push('Control')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (modifiers.length === 0 && !/^F(?:[1-9]|1\d|2[0-4])$/u.test(key)) return null
  return [...modifiers, key].join('+')
}

export function modifierOnlyAcceleratorFromKeyEvent(
  event: AcceleratorKeyEvent
): string | null {
  if (!modifierCodes.has(event.code)) return null
  const modifiers: string[] = []
  if (event.shiftKey) modifiers.push('Shift')
  if (event.altKey) modifiers.push('Alt')
  if (event.ctrlKey) modifiers.push('Control')
  if (event.metaKey) modifiers.push('Command')
  return modifiers.length >= 2 ? modifiers.join('+') : null
}

export function singleModifierAcceleratorFromKeyEvent(
  event: AcceleratorKeyEvent
): SingleModifierShortcut | null {
  const shortcuts: Readonly<Record<string, SingleModifierShortcut>> = {
    AltLeft: 'LeftOption',
    AltRight: 'RightOption',
    ControlLeft: 'LeftControl',
    ControlRight: 'RightControl',
    MetaLeft: 'LeftCommand',
    MetaRight: 'RightCommand',
    ShiftLeft: 'LeftShift',
    ShiftRight: 'RightShift'
  }
  return shortcuts[event.code] ?? null
}

const modifierCodes = new Set([
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'ControlLeft',
  'ControlRight',
  'MetaLeft',
  'MetaRight'
])

function acceleratorKey(code: string): string | null {
  if (/^Key[A-Z]$/u.test(code)) return code.slice(3)
  if (/^Digit\d$/u.test(code)) return code.slice(5)
  if (/^F(?:[1-9]|1\d|2[0-4])$/u.test(code)) return code
  return namedKeys[code] ?? null
}

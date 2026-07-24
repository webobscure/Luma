export interface ModifierShortcutEvent {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

export interface ModifierShortcut {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

export type SingleModifierShortcut =
  | 'LeftOption'
  | 'RightOption'
  | 'LeftControl'
  | 'RightControl'
  | 'LeftCommand'
  | 'RightCommand'
  | 'LeftShift'
  | 'RightShift'

const singleModifierShortcuts = new Set<SingleModifierShortcut>([
  'LeftOption', 'RightOption', 'LeftControl', 'RightControl',
  'LeftCommand', 'RightCommand', 'LeftShift', 'RightShift'
])

export function parseSingleModifierShortcut(value: string): SingleModifierShortcut | null {
  return singleModifierShortcuts.has(value as SingleModifierShortcut)
    ? value as SingleModifierShortcut
    : null
}

const modifierAliases: Readonly<Record<string, keyof ModifierShortcut>> = {
  alt: 'altKey',
  option: 'altKey',
  control: 'ctrlKey',
  ctrl: 'ctrlKey',
  command: 'metaKey',
  cmd: 'metaKey',
  meta: 'metaKey',
  super: 'metaKey',
  shift: 'shiftKey'
}

export function parseModifierOnlyShortcut(value: string): ModifierShortcut | null {
  const tokens = value
    .split('+')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)
  if (tokens.length < 2) return null

  const shortcut: ModifierShortcut = {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false
  }
  for (const token of tokens) {
    const key = modifierAliases[token]
    if (!key || shortcut[key]) return null
    shortcut[key] = true
  }
  return shortcut
}

export function matchesModifierShortcut(
  shortcut: ModifierShortcut,
  event: ModifierShortcutEvent
): boolean {
  return shortcut.altKey === event.altKey &&
    shortcut.ctrlKey === event.ctrlKey &&
    shortcut.metaKey === event.metaKey &&
    shortcut.shiftKey === event.shiftKey
}

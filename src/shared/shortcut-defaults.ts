export const SHORTCUT_DEFAULTS_VERSION = 3
export const LEGACY_SELECTION_TRANSFORM_SHORTCUT = 'CommandOrControl+Shift+R'
export const LEGACY_DICTATION_PRESET_SHORTCUT = 'CommandOrControl+Shift+P'

export const defaultShortcutBindings: Readonly<Record<string, string>> = {
  'selection.transform': '',
  'keyboard.correct-selection-or-word': 'CommandOrControl+Shift+L',
  'editor.open': 'CommandOrControl+Shift+E',
  'history.open': 'CommandOrControl+Shift+H',
  'dictation.cancel': 'CommandOrControl+Shift+Backspace',
  'insertion.repeat': 'CommandOrControl+Shift+I',
  'dictation.preset': ''
}

export function migrateShortcutBindings(
  stored: Readonly<Record<string, string>>,
  storedVersion: number
): Record<string, string> {
  const bindings = { ...defaultShortcutBindings, ...stored }
  if (
    storedVersion < 2 &&
    bindings['dictation.preset'] === LEGACY_DICTATION_PRESET_SHORTCUT
  ) {
    bindings['dictation.preset'] = ''
  }
  if (storedVersion < 3 && bindings['selection.transform'] === LEGACY_SELECTION_TRANSFORM_SHORTCUT) {
    bindings['selection.transform'] = ''
  }
  return bindings
}

import { describe, expect, it } from 'vitest'
import {
  LEGACY_DICTATION_PRESET_SHORTCUT,
  LEGACY_SELECTION_TRANSFORM_SHORTCUT,
  defaultShortcutBindings,
  migrateShortcutBindings,
  SHORTCUT_DEFAULTS_VERSION
} from '../src/shared/shortcut-defaults'

describe('shortcut defaults migration', () => {
  it('leaves hard reload available in new profiles', () => {
    expect(defaultShortcutBindings['selection.transform']).toBe('')
    expect(Object.values(defaultShortcutBindings)).not.toContain(LEGACY_SELECTION_TRANSFORM_SHORTCUT)
  })

  it.each([0, 1, 2])('removes the old hard reload binding from version %s', (version) => {
    expect(migrateShortcutBindings({
      'selection.transform': LEGACY_SELECTION_TRANSFORM_SHORTCUT
    }, version)['selection.transform']).toBe('')
  })

  it('keeps custom shortcuts and previously disabled actions', () => {
    expect(migrateShortcutBindings({
      'selection.transform': 'Alt+Shift+T',
      'editor.open': ''
    }, 2)).toMatchObject({ 'selection.transform': 'Alt+Shift+T', 'editor.open': '' })
  })

  it('does not rerun the older dictation migration on a version 2 custom binding', () => {
    expect(migrateShortcutBindings({
      'dictation.preset': LEGACY_DICTATION_PRESET_SHORTCUT
    }, 2)['dictation.preset']).toBe(LEGACY_DICTATION_PRESET_SHORTCUT)
  })

  it('removes the legacy Cmd/Ctrl+Shift+P dictation binding once', () => {
    expect(migrateShortcutBindings({
      'dictation.preset': LEGACY_DICTATION_PRESET_SHORTCUT
    }, 0)['dictation.preset']).toBe('')
  })

  it('preserves a shortcut explicitly configured after the migration', () => {
    expect(migrateShortcutBindings({
      'dictation.preset': LEGACY_DICTATION_PRESET_SHORTCUT
    }, SHORTCUT_DEFAULTS_VERSION)['dictation.preset'])
      .toBe(LEGACY_DICTATION_PRESET_SHORTCUT)
  })
})

import { describe, expect, it } from 'vitest'
import {
  LEGACY_DICTATION_PRESET_SHORTCUT,
  migrateShortcutBindings,
  SHORTCUT_DEFAULTS_VERSION
} from '../src/shared/shortcut-defaults'

describe('shortcut defaults migration', () => {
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

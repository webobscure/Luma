import { describe, expect, it } from 'vitest'
import {
  matchesModifierShortcut,
  parseModifierOnlyShortcut,
  parseSingleModifierShortcut
} from '../src/shared/modifier-shortcut'

describe('modifier-only shortcuts', () => {
  it('accepts Shift plus Alt or Option in either order', () => {
    expect(parseModifierOnlyShortcut('Shift+Alt')).toEqual({
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: true
    })
    expect(parseModifierOnlyShortcut('Option+Shift')).toEqual(
      parseModifierOnlyShortcut('Shift+Alt')
    )
  })

  it('rejects regular keys, duplicates, and a single modifier', () => {
    expect(parseModifierOnlyShortcut('Shift+Alt+Space')).toBeNull()
    expect(parseModifierOnlyShortcut('Shift+Shift')).toBeNull()
    expect(parseModifierOnlyShortcut('Alt')).toBeNull()
  })

  it('does not match when an extra modifier is held', () => {
    const shortcut = parseModifierOnlyShortcut('Shift+Alt')
    expect(shortcut).not.toBeNull()
    if (!shortcut) return
    expect(matchesModifierShortcut(shortcut, {
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: true
    })).toBe(true)
    expect(matchesModifierShortcut(shortcut, {
      altKey: true,
      ctrlKey: true,
      metaKey: false,
      shiftKey: true
    })).toBe(false)
  })

  it('recognizes only side-specific single modifier shortcuts', () => {
    expect(parseSingleModifierShortcut('LeftOption')).toBe('LeftOption')
    expect(parseSingleModifierShortcut('RightOption')).toBe('RightOption')
    expect(parseSingleModifierShortcut('Option')).toBeNull()
    expect(parseSingleModifierShortcut('Shift+Alt')).toBeNull()
  })
})

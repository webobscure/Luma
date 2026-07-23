import { describe, expect, it } from 'vitest'
import {
  createMacInputSourceSwitchScript,
  parseMacInputSourceShortcut
} from '../src/platform/macos/input-source-shortcut'

describe('macOS input source shortcut', () => {
  it('uses the enabled next-source shortcut', () => {
    const preferences = `
    60 =     {
        enabled = 0;
        value = { parameters = ( 32, 49, 262144 ); };
    };
    61 =     {
        enabled = 1;
        value = { parameters = ( 32, 49, 524288 ); };
    };`

    expect(parseMacInputSourceShortcut(preferences)).toEqual({
      keyCode: 49,
      modifiers: 524_288
    })
  })

  it('builds a fixed System Events command without interpolated text', () => {
    expect(createMacInputSourceSwitchScript({ keyCode: 49, modifiers: 786_432 }))
      .toBe('tell application "System Events" to key code 49 using {option down, control down}')
  })

  it('returns null when both input-source shortcuts are disabled', () => {
    expect(parseMacInputSourceShortcut('    61 = { enabled = 0; };')).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { parseMacGlobalInputLine } from '../src/main/services/macos-global-input-monitor'

describe('macOS global input monitor protocol', () => {
  it('accepts a physical key event without text content', () => {
    expect(parseMacGlobalInputLine(
      'CVINPUT:{"event":"keydown","keycode":56,"altKey":true,"ctrlKey":false,"metaKey":false,"shiftKey":false}'
    )).toEqual({
      event: 'keydown',
      keycode: 56,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false
    })
  })

  it('accepts ready and mouse-up events', () => {
    expect(parseMacGlobalInputLine('CVINPUT:{"event":"ready"}')).toEqual({ event: 'ready' })
    expect(parseMacGlobalInputLine(
      'CVINPUT:{"event":"mouseup","keycode":0,"altKey":false,"ctrlKey":false,"metaKey":false,"shiftKey":false}'
    )?.event).toBe('mouseup')
  })

  it('rejects malformed, unprefixed, and content-bearing events', () => {
    expect(parseMacGlobalInputLine('{"event":"ready"}')).toBeNull()
    expect(parseMacGlobalInputLine('CVINPUT:not-json')).toBeNull()
    expect(parseMacGlobalInputLine(
      'CVINPUT:{"event":"keydown","keycode":30,"altKey":false,"ctrlKey":false,"metaKey":false,"shiftKey":false,"text":"secret"}'
    )).toBeNull()
  })
})

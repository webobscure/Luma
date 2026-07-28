import { describe, expect, it } from 'vitest'
import { UiohookKey } from 'uiohook-napi'
import { ModifierGestureState } from '../src/main/services/modifier-gesture-state'
import { matchesModifierShortcut, parseModifierOnlyShortcut } from '../src/shared/modifier-shortcut'

describe('modifier gesture state', () => {
  it('recognizes Shift+Option from physical key state in either order', () => {
    const shortcut = parseModifierOnlyShortcut('Shift+Alt')
    expect(shortcut).not.toBeNull()

    for (const order of [
      [UiohookKey.Shift, UiohookKey.Alt],
      [UiohookKey.Alt, UiohookKey.Shift]
    ]) {
      const state = new ModifierGestureState()
      state.keyDown(order[0]!)
      expect(matchesModifierShortcut(shortcut!, state.modifiers())).toBe(false)
      state.keyDown(order[1]!)
      expect(matchesModifierShortcut(shortcut!, state.modifiers())).toBe(true)
    }
  })

  it('consumes both keys in a chord so Option release is not treated as a tap', () => {
    const state = new ModifierGestureState()
    expect(state.keyDown(UiohookKey.Alt).consumed).toBe(false)
    expect(state.keyDown(UiohookKey.Shift)).toEqual({
      chordStarted: true,
      consumed: true
    })
    expect(state.keyUp(UiohookKey.Shift)).toEqual({ consumed: true, allReleased: false })
    expect(state.keyUp(UiohookKey.Alt)).toEqual({ consumed: true, allReleased: true })
  })

  it('keeps a standalone Option tap available for manual correction', () => {
    const state = new ModifierGestureState()
    expect(state.keyDown(UiohookKey.Alt)).toEqual({
      chordStarted: false,
      consumed: false
    })
    expect(state.keyUp(UiohookKey.Alt)).toEqual({ consumed: false, allReleased: true })
  })
})

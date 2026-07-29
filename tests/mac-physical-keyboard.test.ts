import { describe, expect, it, vi } from 'vitest'
import { createPhysicalTypingPlan } from '../src/modules/keyboard-layout/layout-correction'
import { replaceWithMacPhysicalKeyboard } from '../src/main/services/mac-physical-keyboard'

describe('macOS physical keyboard replacement', () => {
  it('checks layout and focus before deletion, types mixed text, and restores target layout', async () => {
    const calls: string[] = []
    const plan = createPhysicalTypingPlan('Привет. hello')
    if (!plan) throw new Error('Expected a physical typing plan')

    await replaceWithMacPhysicalKeyboard(plan.length, plan, 'ru', {
      ensureLayout: async (layout) => { calls.push(`layout:${layout}`) },
      assertTarget: async () => { calls.push('target') },
      emitKey: (keycode, shiftKey) => { calls.push(`key:${keycode}:${shiftKey}`) }
    })

    expect(calls.slice(0, 2)).toEqual(['layout:ru', 'target'])
    expect(calls.slice(2, 2 + plan.length)).toEqual(
      Array.from({ length: plan.length }, () => 'key:14:false')
    )
    expect(calls).toContain('layout:en')
    expect(calls.at(-1)).toBe('layout:ru')
  })

  it('does not delete anything when focus validation fails', async () => {
    const emitKey = vi.fn()
    await expect(replaceWithMacPhysicalKeyboard(
      1,
      [{ keycode: 30, shiftKey: false, layout: 'en' }],
      'en',
      {
        ensureLayout: async () => undefined,
        assertTarget: async () => { throw new Error('target changed') },
        emitKey
      }
    )).rejects.toThrow('target changed')
    expect(emitKey).not.toHaveBeenCalled()
  })
})

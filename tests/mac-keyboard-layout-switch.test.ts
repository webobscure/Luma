import { describe, expect, it, vi } from 'vitest'
import { switchMacKeyboardLayoutOnce } from '../src/main/services/mac-keyboard-layout-switch'

describe('macOS keyboard layout switching', () => {
  it('uses the fallback only when no native client exists', async () => {
    const fallback = vi.fn(async () => undefined)

    await switchMacKeyboardLayoutOnce(null, fallback)

    expect(fallback).toHaveBeenCalledOnce()
  })

  it('never toggles a second time after an ambiguous native failure', async () => {
    const error = new Error('Acknowledgement timed out after the layout changed')
    const fallback = vi.fn(async () => undefined)
    const toggleKeyboardLayout = vi.fn(async (): Promise<'en'> => {
      throw error
    })

    await expect(switchMacKeyboardLayoutOnce({ toggleKeyboardLayout }, fallback))
      .rejects.toBe(error)
    expect(toggleKeyboardLayout).toHaveBeenCalledOnce()
    expect(fallback).not.toHaveBeenCalled()
  })
})

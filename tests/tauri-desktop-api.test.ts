import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { CoreSettingsController } from '../src/renderer/app/core-settings-controller'
import { defaultShortcutBindings } from '../src/shared/shortcut-defaults'
import { createTauriDesktopApi, subscribe } from '../src/renderer/tauri/desktop-api'

afterEach(() => vi.unstubAllGlobals())
describe('Tauri desktop transport', () => {
  it('keeps Rust defaults compatible with the existing preference contract', () => {
    const defaults = JSON.parse(readFileSync(new URL('../native/luma-core/default-preferences.json', import.meta.url), 'utf8'))
    expect(defaults).toEqual({ ...new CoreSettingsController().getSnapshot().preferences, shortcutBindings: defaultShortcutBindings })
  })
  it('unsubscribes a late registration and suppresses callbacks after disposal', async () => {
    let resolve!: (stop: () => void) => void
    let deliver!: (event: { payload: string }) => void
    const stopped = vi.fn()
    const callback = vi.fn()
    vi.stubGlobal('window', { __TAURI__: { event: { listen: (_name: string, listener: typeof deliver) => {
      deliver = listener
      return new Promise<() => void>(done => { resolve = done })
    } } } })
    const dispose = subscribe('editor:open-text', callback)
    dispose()
    resolve(stopped)
    await Promise.resolve()
    deliver({ payload: 'stale' })
    expect(stopped).toHaveBeenCalledOnce()
    expect(callback).not.toHaveBeenCalled()
  })

  it('sends binary audio and applies the existing vocabulary before session delivery', async () => {
    const samples = new Uint8Array([0, 0, 0, 0])
    const invoke = vi.fn(async (command: string) => command === 'finish_recording'
      ? { text: 'Добавь реакт на тайп скрипт', vocabulary: ['React'], recordingPath: '', latencyMs: 99 }
      : { transcript: 'Добавь React на TypeScript', recordingPath: '', latencyMs: 100, engine: 'Parakeet V3 · Core ML', insertion: 'skipped' })
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    const result = await createTauriDesktopApi().finishRecording({ sessionId: 'session', samples, sampleRate: 16000, durationMs: 500 })
    expect(invoke).toHaveBeenNthCalledWith(1, 'finish_recording', samples, { headers: {
      'x-session-id': 'session', 'x-duration-ms': '500', 'x-sample-rate': '16000'
    } })
    expect(invoke).toHaveBeenNthCalledWith(2, 'desktop', { command: 'recording:deliver', payload: {
      sessionId: 'session', transcript: 'Добавь React на TypeScript', recordingPath: '', latencyMs: 99
    } })
    expect(result.transcript).toBe('Добавь React на TypeScript')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameLayoutGuard, isGamingApplication } from '../src/modules/keyboard-layout/game-mode'
import { KeyboardLayoutCorrectionService } from '../src/main/services/keyboard-layout-correction'
import type { ActiveApplicationContext } from '../src/shared/types/insertion'
import type { UiohookKeyboardEvent } from 'uiohook-napi'

const editor: ActiveApplicationContext = {
  platform: 'darwin', applicationId: 'com.apple.TextEdit', processId: 42,
  isSecureField: false, capturedAt: new Date().toISOString()
}
const game: ActiveApplicationContext = { ...editor, applicationId: 'com.notproton.launcher.12200', processId: 43 }

describe('game application detection', () => {
  it.each([
    { applicationId: 'com.notproton.launcher.12200' },
    { applicationId: 'com.notproton.game.2124490' },
    { executablePath: '/Users/me/Library/Application Support/notproton/launchers/12200/Game.app' },
    { processExecutablePath: '/Users/me/Library/Application Support/notproton/runners/wine/bin/wine64-preloader' },
    { executablePath: '/Volumes/Games/SteamLibrary/steamapps/common/Example/Game.app' },
    { executablePath: 'D:\\SteamLibrary\\steamapps\\common\\Game\\game.exe' }
  ])('recognizes game identity %j', (identity) => {
    expect(isGamingApplication({ ...editor, ...identity })).toBe(true)
  })

  it.each([
    { applicationId: 'com.notproton.NotProton' },
    { applicationId: 'com.notproton.launcher.notes' },
    { applicationId: 'com.notproton.launcher.123.editor' },
    { applicationId: 'com.valvesoftware.steam' },
    { executablePath: '/Applications/Steam.app' },
    { executablePath: '/Applications/CrossOver.app' },
    { executablePath: '/work/notproton/README.md' },
    { executablePath: '/work/steamapps/commonplace/Editor.app' },
    { applicationName: 'NotProton game', windowTitle: 'steamapps/common/Game' }
  ])('leaves normal applications active: %j', (identity) => {
    expect(isGamingApplication({ ...editor, ...identity })).toBe(false)
  })
})

describe('game layout action guard', () => {
  it('blocks shortcut actions in a game and resumes after switching to an editor', async () => {
    let active = game
    const operation = vi.fn(async () => undefined)
    const guard = new GameLayoutGuard({ getActiveApplication: async () => active })
    await expect(guard.run(operation)).resolves.toBe(false)
    expect(operation).not.toHaveBeenCalled()
    active = editor
    await expect(guard.run(operation)).resolves.toBe(true)
    expect(operation).toHaveBeenCalledOnce()
  })

  it('uses the keyboard context instead of an unrelated cached context', async () => {
    const operation = vi.fn(async () => undefined)
    const guard = new GameLayoutGuard({
      getActiveApplication: async () => editor,
      getKeyboardCorrectionApplication: async () => game
    })
    await expect(guard.run(operation)).resolves.toBe(false)
    expect(operation).not.toHaveBeenCalled()
  })

  it('does not switch layout if focus moved to another process', async () => {
    const operation = vi.fn(async () => undefined)
    const guard = new GameLayoutGuard({ getActiveApplication: async () => editor })
    await expect(guard.run(operation, 999)).resolves.toBe(false)
    expect(operation).not.toHaveBeenCalled()
  })

  it('does not switch layout when the foreground application cannot be read', async () => {
    const operation = vi.fn(async () => undefined)
    const guard = new GameLayoutGuard({ getActiveApplication: async () => { throw new Error('unavailable') } })
    await expect(guard.run(operation)).resolves.toBe(false)
    expect(operation).not.toHaveBeenCalled()
  })
})

describe('keyboard correction in games', () => {
  afterEach(() => vi.useRealTimers())

  it.each(['com.notproton.launcher.12200', 'com.notproton.game.2124490'])('never corrects automatic or pending words in %s', async (applicationId) => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ ...game, applicationId }) },
      99
    )
    typeWord(service)
    await vi.advanceTimersByTimeAsync(500)
    await expect(service.correctPendingWord()).resolves.toBe(false)
    typeWord(service)
    await expect(service.correctPendingWord()).resolves.toBe(false)
    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('cancels a word queued in an editor if a game takes focus before replacement', async () => {
    vi.useFakeTimers()
    let active = editor
    const applications = { getActiveApplication: async () => active }
    const guard = new GameLayoutGuard(applications)
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText }, applications, 99,
      undefined, undefined, (processId) => guard.allowsLayoutChange(processId)
    )
    typeWord(service)
    active = game
    await vi.advanceTimersByTimeAsync(500)
    expect(replaceRecentText).not.toHaveBeenCalled()
    active = editor
    typeWord(service)
    await vi.advanceTimersByTimeAsync(500)
    expect(replaceRecentText).toHaveBeenCalledOnce()
    expect(replaceRecentText).toHaveBeenCalledWith(6, 'привет', expect.objectContaining({ expectedProcessId: 42 }))
  })
})

function typeWord(service: KeyboardLayoutCorrectionService): void {
  for (const keycode of [34, 35, 48, 32, 20, 49]) {
    service.observe({ keycode, shiftKey: false, metaKey: false, altKey: false, ctrlKey: false, type: 4, time: Date.now() } as UiohookKeyboardEvent)
  }
}

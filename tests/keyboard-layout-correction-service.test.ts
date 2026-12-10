import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UiohookKeyboardEvent } from 'uiohook-napi'
import { KeyboardLayoutCorrectionService } from '../src/main/services/keyboard-layout-correction'

describe('KeyboardLayoutCorrectionService', () => {
  it.each(['B', 'W', 'BW', 'b', 'w', 'bw'].flatMap((flag) => [12, 74].map((minus) => ({ flag, minus }))))('keeps -$flag intact with minus key $minus through pauses, Shift and Backspace', async ({ flag, minus }) => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    service.observe(event(minus))
    service.observe({ ...event(42), shiftKey: true })
    for (const character of flag) {
      service.observe(asciiEvent(character))
      await vi.advanceTimersByTimeAsync(500)
    }
    service.observe(event(14))
    service.observe(asciiEvent(flag.at(-1)!))
    service.observe(event(57))
    await vi.advanceTimersByTimeAsync(500)
    expect(replaceRecentText).not.toHaveBeenCalled()
    for (const character of 'ghbdtn ') service.observe(asciiEvent(character))
    await vi.advanceTimersByTimeAsync(8)
    expect(replaceRecentText).toHaveBeenCalledWith(7, 'привет ', expect.objectContaining({ targetLayout: 'ru' }))
  })

  it.each(['en', 'ru'] as const)('uses custom dictionary entries in the %s layout', async (layout) => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => layout, replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    const text = layout === 'en' ? 'ghbdtn' : 'руддщ'
    const physical = layout === 'en' ? 'ghbdtn' : 'hello'
    const policy = { scope: 'all-except' as const, applicationIds: [], ignoredWords: [text.toLocaleUpperCase('ru')] }
    for (const character of physical + ' ') service.observe(asciiEvent(character), policy)
    await vi.advanceTimersByTimeAsync(500)
    expect(replaceRecentText).not.toHaveBeenCalled()
    // Removing the entry immediately allows normal correction again.
    for (const character of physical + ' ') service.observe(asciiEvent(character))
    await vi.advanceTimersByTimeAsync(8)
    expect(replaceRecentText).toHaveBeenCalledOnce()
  })

  it('cancels a buffered automatic correction on Ctrl+Shift+R', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const character of 'ghbdtn') service.observe(asciiEvent(character))
    service.observe({ ...event(29), ctrlKey: true })
    service.observe({ ...event(42), ctrlKey: true, shiftKey: true })
    service.observe({ ...event(19), ctrlKey: true, shiftKey: true })
    await vi.advanceTimersByTimeAsync(500)
    expect(replaceRecentText).not.toHaveBeenCalled()
    await expect(service.correctPendingWord()).resolves.toBe(false)
  })

  it.each(['npm run dev', 'npm run dist'])(
    'corrects the developer command %s typed with the Russian layout',
    async (command) => {
      vi.useFakeTimers()
      const replaceRecentText = vi.fn(async () => undefined)
      const service = new KeyboardLayoutCorrectionService(
        { getActiveKeyboardLayout: async () => 'ru', replaceRecentText },
        { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
        99
      )

      for (const character of command) service.observe(asciiEvent(character))
      await vi.advanceTimersByTimeAsync(300)

      expect(replaceRecentText).toHaveBeenCalledWith(
        command.length,
        command,
        expect.objectContaining({ targetLayout: 'en', expectedProcessId: 42 })
      )
    }
  )

  it('corrects the reported phrase after rapid typing without requiring a trailing space', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    service.prepare()
    await Promise.resolve()
    const words = [[34, 35, 48, 32, 20, 49], [19, 33, 19], [38, 20, 37, 33]]
    for (const [index, word] of words.entries()) {
      for (const keycode of word) service.observe(event(keycode))
      if (index < words.length - 1) service.observe(event(57))
    }
    await vi.advanceTimersByTimeAsync(300)
    expect(replaceRecentText).toHaveBeenCalledWith(
      15,
      'привет как дела',
      expect.objectContaining({ targetLayout: 'ru' })
    )
  })

  it('replaces a completed high-confidence word without using the clipboard', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) service.observe(event(keycode))
    await vi.advanceTimersByTimeAsync(7)
    expect(replaceRecentText).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(replaceRecentText).toHaveBeenCalledWith(
      7,
      'привет ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
  })

  it('replaces Ntgthm with Теперь and leaves the Russian layout active', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const character of 'Ntgthm') service.observe(asciiEvent(character))
    await vi.advanceTimersByTimeAsync(300)

    expect(replaceRecentText).toHaveBeenCalledWith(
      6,
      'Теперь',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
  })

  it('keeps the first letter when typing continues after the idle timeout', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    service.observe(event(34))
    await vi.advanceTimersByTimeAsync(300)
    expect(replaceRecentText).not.toHaveBeenCalled()

    for (const keycode of [35, 48, 32, 20, 49, 57]) service.observe(event(keycode))
    await vi.advanceTimersByTimeAsync(8)

    expect(replaceRecentText).toHaveBeenCalledWith(
      7,
      'привет ',
      expect.objectContaining({ targetLayout: 'ru' })
    )
  })

  it('fails closed for protected or unknown text fields', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: true, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) service.observe(event(keycode))
    await vi.advanceTimersByTimeAsync(8)
    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('uses the macOS keyboard security context when generic AX focus is unknown', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const getActiveApplication = vi.fn(async () => ({
      platform: 'darwin' as const,
      processId: 42,
      isSecureField: undefined,
      capturedAt: new Date().toISOString()
    }))
    const getKeyboardCorrectionApplication = vi.fn(async () => ({
      platform: 'darwin' as const,
      applicationName: 'Codex',
      applicationId: 'com.openai.codex',
      processId: 42,
      isSecureField: false,
      capturedAt: new Date().toISOString()
    }))
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication, getKeyboardCorrectionApplication },
      99
    )

    for (const character of 'ghbdtn ') service.observe(asciiEvent(character))
    await vi.advanceTimersByTimeAsync(8)

    expect(getKeyboardCorrectionApplication).toHaveBeenCalledOnce()
    expect(getActiveApplication).not.toHaveBeenCalled()
    expect(replaceRecentText).toHaveBeenCalledWith(
      7,
      'привет ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
  })

  it('does not replace after the user continues typing', async () => {
    vi.useFakeTimers()
    let resolveLayout: (layout: 'en') => void = () => undefined
    const layout = new Promise<'en'>((resolve) => { resolveLayout = resolve })
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: () => layout, replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )
    for (const keycode of [34, 35, 48, 32, 20, 49, 57, 30]) service.observe(event(keycode))
    resolveLayout('en')
    await vi.advanceTimersByTimeAsync(8)
    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('applies the configured per-application correction scope', async () => {
    vi.useFakeTimers()
    const excludedReplacement = vi.fn(async () => undefined)
    const allowedReplacement = vi.fn(async () => undefined)
    const applications = {
      getActiveApplication: async () => ({
        platform: 'darwin' as const,
        applicationName: 'Codex',
        applicationId: 'com.openai.codex',
        processId: 42,
        isSecureField: false,
        capturedAt: new Date().toISOString()
      })
    }
    const excluded = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText: excludedReplacement },
      applications,
      99
    )
    const allowed = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText: allowedReplacement },
      applications,
      99
    )

    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) {
      excluded.observe(event(keycode), { scope: 'all-except', applicationIds: ['Codex'] })
      allowed.observe(event(keycode), { scope: 'only', applicationIds: ['com.openai.codex'] })
    }
    await vi.advanceTimersByTimeAsync(8)

    expect(excludedReplacement).not.toHaveBeenCalled()
    expect(allowedReplacement).toHaveBeenCalledOnce()
  })

  it('excludes an application by its bundle name, not only its short name', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    // Exactly what macOS reports for VS Code: the menu-bar name is "Code",
    // while the bundle the user installed is "Visual Studio Code".
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      {
        getActiveApplication: async () => ({
          platform: 'darwin' as const,
          applicationName: 'Code',
          applicationId: 'com.microsoft.VSCode',
          executablePath: '/Applications/Visual Studio Code.app',
          processId: 42,
          isSecureField: false,
          capturedAt: new Date().toISOString()
        })
      },
      99
    )

    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) {
      service.observe(event(keycode), {
        scope: 'all-except',
        applicationIds: ['Visual Studio Code']
      })
    }
    await vi.advanceTimersByTimeAsync(8)

    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('still matches the short name and the bundle identifier', async () => {
    vi.useFakeTimers()
    const applications = {
      getActiveApplication: async () => ({
        platform: 'darwin' as const,
        applicationName: 'Code',
        applicationId: 'com.microsoft.VSCode',
        executablePath: '/Applications/Visual Studio Code.app',
        processId: 42,
        isSecureField: false,
        capturedAt: new Date().toISOString()
      })
    }
    for (const rule of ['Code', 'com.microsoft.VSCode', '/Applications/Visual Studio Code.app']) {
      const replaceRecentText = vi.fn(async () => undefined)
      const service = new KeyboardLayoutCorrectionService(
        { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
        applications,
        99
      )
      for (const keycode of [34, 35, 48, 32, 20, 49, 57]) {
        service.observe(event(keycode), { scope: 'all-except', applicationIds: [rule] })
      }
      await vi.advanceTimersByTimeAsync(8)
      expect(replaceRecentText, `rule ${rule} must exclude the application`).not.toHaveBeenCalled()
    }
  })

  it('does not exclude an unrelated application with a similar name', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      {
        getActiveApplication: async () => ({
          platform: 'darwin' as const,
          applicationName: 'Xcode',
          applicationId: 'com.apple.dt.Xcode',
          executablePath: '/Applications/Xcode.app',
          processId: 42,
          isSecureField: false,
          capturedAt: new Date().toISOString()
        })
      },
      99
    )

    for (const keycode of [34, 35, 48, 32, 20, 49, 57]) {
      service.observe(event(keycode), { scope: 'all-except', applicationIds: ['Code'] })
    }
    await vi.advanceTimersByTimeAsync(8)

    // "Code" must not swallow "Xcode": matching stays exact per identifier.
    expect(replaceRecentText).toHaveBeenCalledOnce()
  })

  it('reports why a word was left alone instead of staying silent', async () => {
    vi.useFakeTimers()
    const applications = (isSecureField: boolean) => ({
      getActiveApplication: async () => ({
        platform: 'darwin' as const,
        applicationName: 'Visual Studio Code',
        applicationId: 'com.microsoft.VSCode',
        processId: 42,
        isSecureField,
        capturedAt: new Date().toISOString()
      })
    })
    const type = async (
      service: KeyboardLayoutCorrectionService,
      policy: { scope: 'all-except' | 'only'; applicationIds: string[] }
    ): Promise<void> => {
      for (const keycode of [34, 35, 48, 32, 20, 49, 57]) service.observe(event(keycode), policy)
      await vi.advanceTimersByTimeAsync(8)
    }

    const excludedSkips: string[] = []
    await type(
      new KeyboardLayoutCorrectionService(
        { getActiveKeyboardLayout: async () => 'en', replaceRecentText: async () => undefined },
        applications(false),
        99,
        () => undefined,
        (reason) => excludedSkips.push(reason)
      ),
      { scope: 'all-except', applicationIds: ['Visual Studio Code'] }
    )
    expect(excludedSkips).toEqual(['excluded-application'])

    const protectedSkips: string[] = []
    await type(
      new KeyboardLayoutCorrectionService(
        { getActiveKeyboardLayout: async () => 'en', replaceRecentText: async () => undefined },
        applications(true),
        99,
        () => undefined,
        (reason) => protectedSkips.push(reason)
      ),
      { scope: 'all-except', applicationIds: [] }
    )
    expect(protectedSkips).toEqual(['protected-field'])

    const unknownLayoutSkips: string[] = []
    await type(
      new KeyboardLayoutCorrectionService(
        {
          getActiveKeyboardLayout: async () => 'unknown',
          replaceRecentText: async () => undefined
        },
        applications(false),
        99,
        () => undefined,
        (reason) => unknownLayoutSkips.push(reason)
      ),
      { scope: 'all-except', applicationIds: [] }
    )
    expect(unknownLayoutSkips).toEqual(['layout-unknown'])

    // A probe that failed outright must not masquerade as a password field:
    // that reading sent us hunting for the wrong bug.
    const unreadableSkips: string[] = []
    await type(
      new KeyboardLayoutCorrectionService(
        { getActiveKeyboardLayout: async () => 'en', replaceRecentText: async () => undefined },
        { getActiveApplication: async () => { throw new Error('Accessibility unavailable') } },
        99,
        () => undefined,
        (reason) => unreadableSkips.push(reason)
      ),
      { scope: 'all-except', applicationIds: [] }
    )
    expect(unreadableSkips).toEqual(['focus-unknown'])
  })

  it('corrects each completed word before the next fast keystroke', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const character of 'ghbdtn rfr ltkf ') {
      service.observe(asciiEvent(character))
      await vi.advanceTimersByTimeAsync(20)
    }

    expect(replaceRecentText).toHaveBeenNthCalledWith(
      1,
      7,
      'привет ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
    expect(replaceRecentText).toHaveBeenNthCalledWith(
      2,
      4,
      'как ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
    expect(replaceRecentText).toHaveBeenNthCalledWith(
      3,
      5,
      'дела ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
  })

  it('preserves a valid English prefix while correcting the trailing Russian phrase', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const character of 'hello ghbdtn ') {
      service.observe(asciiEvent(character))
      await vi.advanceTimersByTimeAsync(20)
    }
    expect(replaceRecentText).toHaveBeenCalledWith(
      7,
      'привет ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
  })

  it('does not switch layout for a valid current-layout word', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const character of 'hello ') {
      service.observe(asciiEvent(character))
      await vi.advanceTimersByTimeAsync(20)
    }

    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('corrects the reported mixed phrase привет руддщ как дела in both directions', async () => {
    vi.useFakeTimers()
    let layout: 'en' | 'ru' = 'ru'
    const replaceRecentText = vi.fn(async (
      _characterCount: number,
      _replacement: string,
      context: { targetLayout: 'en' | 'ru' }
    ) => {
      layout = context.targetLayout
    })
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => layout, replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const word of ['ghbdtn ', 'hello ', 'rfr ', 'ltkf ']) {
      for (const character of word) {
        service.observe(asciiEvent(character))
        await vi.advanceTimersByTimeAsync(20)
      }
    }

    expect(replaceRecentText).toHaveBeenNthCalledWith(
      1,
      6,
      'hello ',
      expect.objectContaining({ targetLayout: 'en', expectedProcessId: 42 })
    )
    expect(replaceRecentText).toHaveBeenNthCalledWith(
      2,
      4,
      'как ',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
    expect(replaceRecentText).toHaveBeenCalledTimes(2)
  })

  it('manually flips the unfinished word after the shortcut modifiers reset live input', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const keycode of [34, 35, 48, 32, 20, 49]) service.observe(event(keycode))
    service.observe({ ...event(3675), metaKey: true })
    service.observe({ ...event(42), metaKey: true, shiftKey: true })

    await vi.advanceTimersByTimeAsync(5_000)

    await expect(service.correctPendingWord()).resolves.toBe(true)
    expect(replaceRecentText).toHaveBeenCalledWith(
      6,
      'привет',
      expect.objectContaining({ targetLayout: 'ru', expectedProcessId: 42 })
    )
  })

  it('is a no-op when a modifier tap has no buffered unfinished word', async () => {
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    await expect(service.correctPendingWord()).resolves.toBe(false)
    expect(replaceRecentText).not.toHaveBeenCalled()
  })

  it('discards the pending word when a different command such as Select All is used', async () => {
    vi.useFakeTimers()
    const replaceRecentText = vi.fn(async () => undefined)
    const service = new KeyboardLayoutCorrectionService(
      { getActiveKeyboardLayout: async () => 'en', replaceRecentText },
      { getActiveApplication: async () => ({ platform: 'darwin', processId: 42, isSecureField: false, capturedAt: new Date().toISOString() }) },
      99
    )

    for (const keycode of [34, 35, 48, 32, 20, 49]) service.observe(event(keycode))
    service.observe({ ...event(3675), metaKey: true })
    service.observe({ ...event(30), metaKey: true })

    await expect(service.correctPendingWord()).resolves.toBe(false)
    expect(replaceRecentText).not.toHaveBeenCalled()
  })
})

afterEach(() => {
  vi.useRealTimers()
})

function event(keycode: number): UiohookKeyboardEvent {
  return {
    type: 4,
    time: Date.now(),
    keycode,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false
  }
}

const asciiKeycodes: Readonly<Record<string, number>> = {
  q: 16, w: 17, e: 18, r: 19, t: 20, y: 21, u: 22, i: 23, o: 24, p: 25,
  a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38,
  z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50
}

function asciiEvent(character: string): UiohookKeyboardEvent {
  if (character === ' ') return event(57)
  const normalized = character.toLocaleLowerCase('en')
  const keycode = asciiKeycodes[normalized]
  if (!keycode) throw new Error(`Missing keycode for ${character}`)
  return { ...event(keycode), shiftKey: character !== normalized }
}

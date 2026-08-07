import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function source(relativePath: string): Promise<string> {
  const contents = await readFile(path.join(projectRoot, relativePath), 'utf8')
  // A Windows checkout uses CRLF, which would break every substring and
  // line-order assertion below.
  return contents.replace(/\r\n/gu, '\n')
}

/**
 * These are source-level guards for two invariants that caused user-visible
 * regressions and cannot be observed from a unit test of a single module.
 */
describe('main process startup contract', () => {
  it('brings global input up before the first Chromium session or window', async () => {
    const main = await source('src/main/index.ts')
    const globalInput = main.indexOf("logStartupStage('activating-global-input')")
    const session = main.indexOf("logStartupStage('creating-session')")
    const windows = main.indexOf("logStartupStage('creating-windows')")

    expect(globalInput).toBeGreaterThan(-1)
    expect(session).toBeGreaterThan(-1)
    expect(windows).toBeGreaterThan(-1)

    // macOS can block session and window creation behind a Keychain prompt for
    // the Safe Storage item. Shortcuts, layout switching and layout correction
    // must already be registered by then.
    expect(globalInput).toBeLessThan(session)
    expect(session).toBeLessThan(windows)
  })

  it('warms the Carbon input helper only after the windows exist', async () => {
    const main = await source('src/main/index.ts')
    const prewarm = main.indexOf('prewarmKeyboardInput()\n', main.indexOf('tray = createTray()'))
    const windows = main.indexOf("logStartupStage('creating-windows')")

    // Spawning `cure-voicer-input serve` in the first milliseconds of launch can
    // leave it with no selectable input sources, which breaks every later layout
    // switch and correction.
    expect(prewarm).toBeGreaterThan(windows)
  })

  it('does not let the input helper cache an empty input-source list', async () => {
    const helper = await source('native/macos-asr/Sources/CureVoicerInput/main.swift')
    const cacheWrite = helper.indexOf('keyboardInputSourceCache.values[targetLayout] = matches')
    const guard = helper.lastIndexOf('if !matches.isEmpty {', cacheWrite)

    expect(cacheWrite).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(-1)
    // The guard must be the statement immediately wrapping the cache write.
    expect(helper.slice(guard, cacheWrite)).not.toContain('}')
  })

  it('derives modifier press state from the event, not from cached key state', async () => {
    const helper = await source('native/macos-asr/Sources/CureVoicerInput/main.swift')
    // Comments in this branch legitimately name the rejected approach, so
    // compare the code alone.
    const flagsBranch = helper
      .slice(
        helper.indexOf('if eventType == .flagsChanged {'),
        helper.indexOf('guard let keycode = canonicalKeycode(for: macKeycode)')
      )
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n')

    // The tap is head-inserted, so cached key state reports the situation
    // before the event and inverts every modifier press. The device-dependent
    // flag bit on the event itself is the only reliable source.
    expect(flagsBranch).toContain('deviceModifierMask(for: macKeycode)')
    expect(flagsBranch.indexOf('deviceModifierMask'))
      .toBeLessThan(flagsBranch.indexOf('CGEventSource.keyState'))

    // Left and right keys of a pair must stay distinguishable.
    for (const mask of ['0x0002', '0x0004', '0x0020', '0x0040']) {
      expect(helper).toContain(mask)
    }
  })

  it('registers IPC before activating global input', async () => {
    const main = await source('src/main/index.ts')

    expect(main.indexOf("logStartupStage('registering-ipc')"))
      .toBeLessThan(main.indexOf("logStartupStage('activating-global-input')"))
  })

  it('routes every prompting trust check through the permission service', async () => {
    const files = [
      'src/main/index.ts',
      'src/main/text-inserter.ts',
      'src/main/services/platform-text-input.ts'
    ]

    for (const file of files) {
      const contents = await source(file)
      // A `true` argument makes macOS show its own Accessibility dialog. Only
      // AccessibilityPermissionService may do that, and only once per session.
      expect(
        contents.includes('isTrustedAccessibilityClient(true)'),
        `${file} must not prompt for Accessibility directly`
      ).toBe(false)
    }
  })

  it('lets the permission service own the prompt and keeps checks silent', async () => {
    const service = await source('src/main/services/accessibility-permission-service.ts')

    expect(service).toContain('isTrusted(true)')
    // The watcher polls silently; only requestPromptOnce may pass true.
    const watchBody = service.slice(service.indexOf('startWatching('))
    expect(watchBody).not.toContain('isTrusted(true)')
  })

  it('never disables protected storage or stores secrets in plaintext', async () => {
    const main = await source('src/main/index.ts')
    const manager = await source('src/main/security/protected-storage-manager.ts')

    for (const contents of [main, manager]) {
      expect(contents).not.toContain('setUsePlainTextEncryption')
      expect(contents).not.toContain('use-mock-keychain')
    }
    expect(main).toContain('safeStorage.encryptString')
    expect(main).toContain('safeStorage.decryptString')
  })
})

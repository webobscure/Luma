import { describe, expect, it } from 'vitest'
import { parseMacContext } from '../src/main/services/mac-application-context'

describe('macOS application context parsing', () => {
  it('keeps bundle and native process paths for NotProton game detection', () => {
    const context = parseMacContext(JSON.stringify({
      applicationId: 'com.notproton.game.2124490',
      processId: 501,
      bundlePath: '/Games/Game.app',
      executablePath: '/Library/Application Support/notproton/runners/wine64-preloader',
      isSecureField: false
    }))
    expect(context.executablePath).toBe('/Games/Game.app')
    expect(context.processExecutablePath).toBe('/Library/Application Support/notproton/runners/wine64-preloader')
  })

  it('accepts the keyboard-context response, which omits the window title', () => {
    // Verbatim shape emitted by `cure-voicer-input keyboard-context`. Swift's
    // JSONEncoder drops nil optionals, so no `windowTitle` key is present.
    // Requiring it here made every layout correction fail closed.
    const context = parseMacContext(
      '{"applicationId":"com.apple.TextEdit","applicationName":"TextEdit","processId":501,"isSecureField":false}'
    )

    expect(context.isSecureField).toBe(false)
    expect(context.applicationName).toBe('TextEdit')
    expect(context.applicationId).toBe('com.apple.TextEdit')
    expect(context.processId).toBe(501)
    expect(context.windowTitle).toBeUndefined()
  })

  it('accepts the full context response including a window title', () => {
    const context = parseMacContext(
      '{"applicationName":"TextEdit","applicationId":"com.apple.TextEdit",' +
      '"processId":501,"windowTitle":"Untitled","isSecureField":true}'
    )

    expect(context.windowTitle).toBe('Untitled')
    expect(context.isSecureField).toBe(true)
  })

  it('accepts a frontmost application with no identity at all', () => {
    const context = parseMacContext('{"isSecureField":false}')

    expect(context.platform).toBe('darwin')
    expect(context.applicationName).toBeUndefined()
    expect(context.processId).toBeUndefined()
    expect(context.isSecureField).toBe(false)
  })

  it('still rejects a response without the secure-field verdict', () => {
    // This one must keep failing: correction may never run against a field
    // whose protection status is unknown.
    expect(() => parseMacContext('{"applicationName":"TextEdit"}')).toThrow()
  })

  it('rejects a non-boolean secure-field verdict', () => {
    expect(() => parseMacContext('{"isSecureField":"false"}')).toThrow()
  })
})

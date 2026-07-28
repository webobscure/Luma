import { describe, expect, it, vi } from 'vitest'
import { StructuredLogger, type DiagnosticSink } from '../src/modules/diagnostics/structured-logger'
import { SignedUpdateService, type UpdatePort } from '../src/main/services/signed-update-service'

describe('SignedUpdateService', () => {
  it('never checks an update feed for an unsigned package', async () => {
    const updater = new FakeUpdatePort()
    const service = new SignedUpdateService(updater, async () => false, logger())

    await expect(service.start(true)).resolves.toBe(false)

    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    expect(service.currentStatus).toMatchObject({
      state: 'disabled',
      reason: 'unsigned-or-development-build'
    })
  })

  it('enables downloads without downgrade only after signature verification', async () => {
    const updater = new FakeUpdatePort()
    const service = new SignedUpdateService(
      updater,
      async () => true,
      logger(),
      60_000,
      () => '1.2.3'
    )

    await expect(service.start(true)).resolves.toBe(true)

    expect(updater.autoDownload).toBe(true)
    expect(updater.autoInstallOnAppQuit).toBe(true)
    expect(updater.allowDowngrade).toBe(false)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    expect(service.currentStatus).toMatchObject({ state: 'up-to-date', currentVersion: '1.2.3' })
    service.stop()
  })

  it('allows a signed build to check manually when automatic checks are disabled', async () => {
    const updater = new FakeUpdatePort()
    const service = new SignedUpdateService(updater, async () => true, logger())

    await expect(service.start(false)).resolves.toBe(false)
    await service.checkForUpdates()

    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('publishes download progress and installs only a downloaded update', async () => {
    const updater = new FakeUpdatePort()
    const service = new SignedUpdateService(updater, async () => true, logger())
    const states: string[] = []
    service.subscribe((status) => states.push(status.state))
    await service.start(true)

    expect(service.installDownloadedUpdate()).toBe(false)
    updater.emit('update-available', { version: '1.3.0' })
    updater.emit('download-progress', { percent: 47.8 })
    expect(service.currentStatus).toMatchObject({
      state: 'downloading',
      availableVersion: '1.3.0',
      progress: 47.8
    })
    updater.emit('update-downloaded', { version: '1.3.0' })

    expect(service.installDownloadedUpdate()).toBe(true)
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(states).toContain('available')
    expect(states).toContain('downloaded')
    service.stop()
  })

  it('reports update failures without exposing the underlying error', async () => {
    const updater = new FakeUpdatePort()
    updater.checkForUpdates.mockRejectedValueOnce(new Error('private network details'))
    const service = new SignedUpdateService(updater, async () => true, logger())

    await service.checkForUpdates()

    expect(service.currentStatus).toEqual({
      state: 'error',
      currentVersion: 'unknown',
      errorCode: 'UPDATE_CHECK_FAILED'
    })
  })
})

type UpdateEvent =
  | 'checking-for-update'
  | 'update-available'
  | 'update-not-available'
  | 'download-progress'
  | 'update-downloaded'
  | 'error'

class FakeUpdatePort implements UpdatePort {
  autoDownload = false
  autoInstallOnAppQuit = false
  allowDowngrade = true
  readonly checkForUpdates = vi.fn(async (): Promise<undefined> => undefined)
  readonly quitAndInstall = vi.fn()
  private readonly listeners = new Map<UpdateEvent, Array<(value: unknown) => void>>()

  on(event: 'checking-for-update', listener: () => void): void
  on(
    event: 'update-available' | 'update-not-available' | 'update-downloaded',
    listener: (value: unknown) => void
  ): void
  on(event: 'download-progress', listener: (value: unknown) => void): void
  on(event: 'error', listener: (value: unknown) => void): void
  on(
    event: UpdateEvent,
    listener: (() => void) | ((value: unknown) => void)
  ): void {
    const callbacks = this.listeners.get(event) ?? []
    callbacks.push((value) => (listener as (eventValue: unknown) => void)(value))
    this.listeners.set(event, callbacks)
  }

  emit(event: UpdateEvent, value?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(value)
  }
}

function logger(): StructuredLogger {
  const sink: DiagnosticSink = { write: vi.fn() }
  return new StructuredLogger('updates', sink)
}

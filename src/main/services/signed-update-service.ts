import type { StructuredLogger } from '../../modules/diagnostics/structured-logger'
import type { UpdateStatus } from '../../shared/contracts'

export interface UpdatePort {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowDowngrade: boolean
  on(event: 'checking-for-update', listener: () => void): void
  on(event: 'update-available' | 'update-not-available' | 'update-downloaded', listener: (value: unknown) => void): void
  on(event: 'download-progress', listener: (value: unknown) => void): void
  on(event: 'error', listener: (value: unknown) => void): void
  checkForUpdates(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export type UpdateStatusListener = (status: UpdateStatus) => void

const defaultIntervalMs = 6 * 60 * 60 * 1_000

export class SignedUpdateService {
  private interval: ReturnType<typeof setInterval> | null = null
  private readonly listeners = new Set<UpdateStatusListener>()
  private listenersAttached = false
  private packageVerified: boolean | null = null
  private ready = false
  private checking: Promise<UpdateStatus> | null = null
  private status: UpdateStatus

  constructor(
    private readonly updater: UpdatePort,
    private readonly verifyCurrentPackage: () => Promise<boolean>,
    private readonly logger: StructuredLogger,
    private readonly intervalMs = defaultIntervalMs,
    private readonly currentVersion: () => string = () => 'unknown'
  ) {
    this.status = {
      state: 'disabled',
      currentVersion: this.currentVersion(),
      reason: 'unsigned-or-development-build'
    }
  }

  get currentStatus(): UpdateStatus {
    return { ...this.status }
  }

  subscribe(listener: UpdateStatusListener): () => void {
    this.listeners.add(listener)
    listener(this.currentStatus)
    return () => this.listeners.delete(listener)
  }

  async start(enabled: boolean): Promise<boolean> {
    this.clearInterval()
    if (!enabled) {
      if (this.status.state !== 'downloaded') {
        this.publish({
          state: 'disabled',
          currentVersion: this.currentVersion(),
          reason: 'disabled-by-user'
        })
      }
      this.logger.info('updater-disabled', { reason: 'user-preference' })
      return false
    }
    if (!(await this.ensureReady())) return false
    await this.checkForUpdates()
    this.interval = setInterval(() => {
      void this.checkForUpdates()
    }, this.intervalMs)
    this.interval.unref()
    return true
  }

  async checkForUpdates(): Promise<UpdateStatus> {
    if (!(await this.ensureReady())) return this.currentStatus
    if (this.status.state === 'downloaded' || this.status.state === 'downloading') {
      return this.currentStatus
    }
    if (this.checking) return this.checking

    this.checking = (async () => {
      this.publish({ state: 'checking', currentVersion: this.currentVersion() })
      this.logger.info('update-check-started')
      try {
        await this.updater.checkForUpdates()
        // Real updaters emit update-available or update-not-available. This
        // fallback keeps custom/fake adapters deterministic if they do not.
        if (this.status.state === 'checking') {
          this.publish({ state: 'up-to-date', currentVersion: this.currentVersion() })
        }
      } catch {
        this.publish({
          state: 'error',
          currentVersion: this.currentVersion(),
          errorCode: 'UPDATE_CHECK_FAILED'
        })
        this.logger.warn('update-error', { stage: 'check' })
      } finally {
        this.checking = null
      }
      return this.currentStatus
    })()
    return this.checking
  }

  installDownloadedUpdate(): boolean {
    if (this.status.state !== 'downloaded') return false
    this.logger.info('update-install-requested', {
      version: this.status.availableVersion ?? 'unknown'
    })
    this.updater.quitAndInstall(false, true)
    return true
  }

  stop(): void {
    this.clearInterval()
  }

  private async ensureReady(): Promise<boolean> {
    if (this.ready) return true
    if (this.packageVerified === null) {
      this.packageVerified = await this.verifyCurrentPackage().catch(() => false)
    }
    if (!this.packageVerified) {
      this.publish({
        state: 'disabled',
        currentVersion: this.currentVersion(),
        reason: 'unsigned-or-development-build'
      })
      this.logger.info('updater-disabled', { reason: 'unsigned-package' })
      return false
    }

    this.updater.autoDownload = true
    this.updater.autoInstallOnAppQuit = true
    this.updater.allowDowngrade = false
    this.attachListeners()
    this.ready = true
    this.publish({ state: 'idle', currentVersion: this.currentVersion() })
    return true
  }

  private attachListeners(): void {
    if (this.listenersAttached) return
    this.listenersAttached = true
    this.updater.on('checking-for-update', () => {
      this.publish({ state: 'checking', currentVersion: this.currentVersion() })
    })
    this.updater.on('update-available', (value) => {
      const availableVersion = versionFrom(value)
      this.publish({
        state: 'available',
        currentVersion: this.currentVersion(),
        ...(availableVersion ? { availableVersion } : {})
      })
      this.logger.info('update-available', {
        version: availableVersion ?? 'unknown'
      })
    })
    this.updater.on('download-progress', (value) => {
      this.publish({
        state: 'downloading',
        currentVersion: this.currentVersion(),
        ...(this.status.availableVersion
          ? { availableVersion: this.status.availableVersion }
          : {}),
        progress: progressFrom(value)
      })
    })
    this.updater.on('update-not-available', () => {
      this.publish({ state: 'up-to-date', currentVersion: this.currentVersion() })
      this.logger.info('update-not-available')
    })
    this.updater.on('update-downloaded', (value) => {
      const availableVersion = versionFrom(value) ?? this.status.availableVersion
      this.publish({
        state: 'downloaded',
        currentVersion: this.currentVersion(),
        ...(availableVersion ? { availableVersion } : {}),
        progress: 100
      })
      this.logger.info('update-downloaded', {
        version: availableVersion ?? 'unknown'
      })
    })
    this.updater.on('error', () => {
      this.publish({
        state: 'error',
        currentVersion: this.currentVersion(),
        errorCode: 'UPDATE_OPERATION_FAILED'
      })
      this.logger.warn('update-error', { stage: 'event' })
    })
  }

  private publish(status: UpdateStatus): void {
    this.status = status
    for (const listener of this.listeners) listener(this.currentStatus)
  }

  private clearInterval(): void {
    if (this.interval) clearInterval(this.interval)
    this.interval = null
  }
}

function versionFrom(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const version = Reflect.get(value, 'version')
  return typeof version === 'string' && version.length <= 100 ? version : undefined
}

function progressFrom(value: unknown): number {
  if (!value || typeof value !== 'object') return 0
  const percent = Reflect.get(value, 'percent')
  return typeof percent === 'number' && Number.isFinite(percent)
    ? Math.max(0, Math.min(100, percent))
    : 0
}

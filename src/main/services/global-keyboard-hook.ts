import { access } from 'node:fs/promises'
import { uIOhook, type UiohookKeyboardEvent } from 'uiohook-napi'
import type { MacGlobalInputMonitor } from './macos-global-input-monitor'

const NATIVE_READY_FALLBACK_MS = 3_500

export type KeyboardHookBackend = 'native' | 'uiohook' | 'none'

export interface GlobalKeyboardHookHandlers {
  keyDown(event: UiohookKeyboardEvent): void
  keyUp(event: UiohookKeyboardEvent): void
  mouseUp(): void
  /** Called once the hook is really observing input. */
  ready?(backend: KeyboardHookBackend): void
  /** Called when no backend could be started, so the UI can explain why. */
  failure?(error: Error): void
}

export interface UiohookPort {
  on(event: string, listener: (payload: never) => void): unknown
  removeListener(event: string, listener: (payload: never) => void): unknown
  start(): void
  stop(): void
}

export interface GlobalKeyboardHookOptions {
  platform?: NodeJS.Platform
  uiohook?: UiohookPort
  binaryExists?(path: string): Promise<boolean>
}

/**
 * Runs exactly one global keyboard observer.
 *
 * On macOS the bundled Swift monitor is preferred because its event tap lives
 * outside Electron's main thread. When the helper is missing, or fails to
 * become ready, the in-process uIOhook tap is used instead so global shortcuts,
 * layout correction and hold-to-talk keep working rather than failing silently.
 *
 * `start` is idempotent: it always tears the previous backend down first, and a
 * start that is superseded while probing the helper is discarded, so neither a
 * second listener nor a second native tap can be created.
 */
export class GlobalKeyboardHookController {
  private handlers: GlobalKeyboardHookHandlers | null = null
  private backend: KeyboardHookBackend = 'none'
  private observeMouseUp = false
  private nativeFallbackTimer: ReturnType<typeof setTimeout> | null = null
  private uiohookStarted = false
  private startToken = 0
  private readonly platform: NodeJS.Platform
  private readonly hook: UiohookPort
  private readonly binaryExists: (path: string) => Promise<boolean>

  constructor(
    private readonly macMonitor: MacGlobalInputMonitor | null,
    private readonly macBinaryPath: string,
    options: GlobalKeyboardHookOptions = {}
  ) {
    this.platform = options.platform ?? process.platform
    this.hook = options.uiohook ?? (uIOhook as unknown as UiohookPort)
    this.binaryExists = options.binaryExists ?? fileExists
  }

  get isRunning(): boolean {
    return this.backend !== 'none'
  }

  get activeBackend(): KeyboardHookBackend {
    return this.backend
  }

  async start(
    handlers: GlobalKeyboardHookHandlers,
    options: { observeMouseUp: boolean }
  ): Promise<void> {
    this.stop()
    const token = ++this.startToken
    this.handlers = handlers
    this.observeMouseUp = options.observeMouseUp

    if (this.platform === 'darwin' && this.macMonitor) {
      const available = await this.binaryExists(this.macBinaryPath)
      // `stop` or another `start` may have run while the probe was pending.
      if (token !== this.startToken) return
      if (available) {
        this.startNativeMonitor(token)
        return
      }
    }
    if (token !== this.startToken) return
    this.startUiohookMonitor(token)
  }

  stop(): void {
    this.startToken += 1
    this.clearNativeFallbackTimer()
    this.macMonitor?.stop()
    this.detachUiohookListeners()
    if (this.uiohookStarted) {
      this.uiohookStarted = false
      try {
        this.hook.stop()
      } catch (error) {
        console.warn('Could not stop the uIOhook keyboard monitor', failureName(error))
      }
    }
    this.backend = 'none'
    this.handlers = null
  }

  private startNativeMonitor(token: number): void {
    const monitor = this.macMonitor
    if (!monitor) return
    monitor.start({
      keyDown: (event) => this.handlers?.keyDown(event),
      keyUp: (event) => this.handlers?.keyUp(event),
      mouseUp: () => this.handlers?.mouseUp(),
      ready: () => {
        if (token !== this.startToken) return
        this.clearNativeFallbackTimer()
        this.backend = 'native'
        this.handlers?.ready?.('native')
      },
      failure: (error) => {
        if (token !== this.startToken) return
        console.warn(
          'Native macOS keyboard monitor unavailable; falling back to uIOhook',
          failureName(error)
        )
        this.startUiohookMonitor(token)
      }
    })
    this.nativeFallbackTimer = setTimeout(() => {
      this.nativeFallbackTimer = null
      if (token !== this.startToken || this.backend === 'native') return
      console.warn('Native macOS keyboard monitor timed out; falling back to uIOhook')
      monitor.stop()
      this.startUiohookMonitor(token)
    }, NATIVE_READY_FALLBACK_MS)
    this.nativeFallbackTimer.unref?.()
  }

  private startUiohookMonitor(token: number): void {
    if (token !== this.startToken || !this.handlers) return
    this.clearNativeFallbackTimer()
    this.macMonitor?.stop()
    // A native failure and the readiness timeout can both ask for the fallback.
    if (this.backend === 'uiohook') return

    this.detachUiohookListeners()
    this.hook.on('keydown', this.handleKeyDown as (payload: never) => void)
    this.hook.on('keyup', this.handleKeyUp as (payload: never) => void)
    if (this.observeMouseUp) {
      this.hook.on('mouseup', this.handleMouseUp as (payload: never) => void)
    }
    try {
      if (!this.uiohookStarted) {
        this.hook.start()
        this.uiohookStarted = true
      }
    } catch (error) {
      this.detachUiohookListeners()
      this.backend = 'none'
      this.handlers.failure?.(asError(error))
      return
    }
    this.backend = 'uiohook'
    this.handlers.ready?.('uiohook')
  }

  private detachUiohookListeners(): void {
    this.hook.removeListener('keydown', this.handleKeyDown as (payload: never) => void)
    this.hook.removeListener('keyup', this.handleKeyUp as (payload: never) => void)
    this.hook.removeListener('mouseup', this.handleMouseUp as (payload: never) => void)
  }

  private readonly handleKeyDown = (event: UiohookKeyboardEvent): void => {
    this.handlers?.keyDown(event)
  }

  private readonly handleKeyUp = (event: UiohookKeyboardEvent): void => {
    this.handlers?.keyUp(event)
  }

  private readonly handleMouseUp = (): void => {
    this.handlers?.mouseUp()
  }

  private clearNativeFallbackTimer(): void {
    if (!this.nativeFallbackTimer) return
    clearTimeout(this.nativeFallbackTimer)
    this.nativeFallbackTimer = null
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  return access(filePath).then(
    () => true,
    () => false
  )
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Global keyboard hook failed to start')
}

function failureName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError'
}

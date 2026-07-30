import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiohookKeyboardEvent } from 'uiohook-napi'
import {
  GlobalKeyboardHookController,
  type UiohookPort
} from '../src/main/services/global-keyboard-hook'
import type {
  MacGlobalInputMonitor,
  MacGlobalInputMonitorHandlers
} from '../src/main/services/macos-global-input-monitor'

/** Counts listeners and starts so a duplicated hook cannot pass unnoticed. */
class FakeUiohook implements UiohookPort {
  readonly listeners = new Map<string, Set<(payload: never) => void>>()
  starts = 0
  stops = 0
  startError: Error | null = null

  on(event: string, listener: (payload: never) => void): void {
    const bucket = this.listeners.get(event) ?? new Set()
    bucket.add(listener)
    this.listeners.set(event, bucket)
  }

  removeListener(event: string, listener: (payload: never) => void): void {
    this.listeners.get(event)?.delete(listener)
  }

  start(): void {
    if (this.startError) throw this.startError
    this.starts += 1
  }

  stop(): void {
    this.stops += 1
  }

  count(event: string): number {
    return this.listeners.get(event)?.size ?? 0
  }

  emit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as (value: unknown) => void)(payload)
    }
  }
}

class FakeMacMonitor {
  handlers: MacGlobalInputMonitorHandlers | null = null
  starts = 0
  stops = 0

  start(handlers: MacGlobalInputMonitorHandlers): void {
    this.starts += 1
    this.handlers = handlers
  }

  stop(): void {
    this.stops += 1
    this.handlers = null
  }
}

function asMonitor(monitor: FakeMacMonitor): MacGlobalInputMonitor {
  return monitor as unknown as MacGlobalInputMonitor
}

function keyEvent(keycode: number): UiohookKeyboardEvent {
  return {
    keycode,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false
  } as UiohookKeyboardEvent
}

function handlers() {
  return {
    keyDown: vi.fn(),
    keyUp: vi.fn(),
    mouseUp: vi.fn(),
    ready: vi.fn(),
    failure: vi.fn()
  }
}

describe('GlobalKeyboardHookController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('delivers native keys once the monitor reports ready', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'darwin',
      uiohook: hook,
      binaryExists: async () => true
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: true })
    monitor.handlers?.ready?.()

    expect(controller.activeBackend).toBe('native')
    expect(sink.ready).toHaveBeenCalledWith('native')
    expect(hook.starts).toBe(0)

    monitor.handlers?.keyDown(keyEvent(30))
    expect(sink.keyDown).toHaveBeenCalledTimes(1)
  })

  it('falls back to uIOhook when the helper binary is missing', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'darwin',
      uiohook: hook,
      binaryExists: async () => false
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: true })

    expect(monitor.starts).toBe(0)
    expect(controller.activeBackend).toBe('uiohook')
    expect(sink.ready).toHaveBeenCalledWith('uiohook')

    hook.emit('keydown', keyEvent(30))
    hook.emit('mouseup', {})
    expect(sink.keyDown).toHaveBeenCalledTimes(1)
    expect(sink.mouseUp).toHaveBeenCalledTimes(1)
  })

  it('falls back to uIOhook when the native monitor never becomes ready', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'darwin',
      uiohook: hook,
      binaryExists: async () => true
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: false })
    expect(controller.activeBackend).toBe('none')

    vi.advanceTimersByTime(4_000)

    expect(monitor.stops).toBeGreaterThan(0)
    expect(controller.activeBackend).toBe('uiohook')
    expect(hook.starts).toBe(1)
  })

  it('starts only one fallback when the monitor fails and then times out', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'darwin',
      uiohook: hook,
      binaryExists: async () => true
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: true })
    monitor.handlers?.failure?.(new Error('tap denied'))
    vi.advanceTimersByTime(10_000)

    expect(hook.starts).toBe(1)
    expect(hook.count('keydown')).toBe(1)
    expect(hook.count('keyup')).toBe(1)
    expect(hook.count('mouseup')).toBe(1)

    // A single physical key must not be reported twice.
    hook.emit('keydown', keyEvent(30))
    expect(sink.keyDown).toHaveBeenCalledTimes(1)
  })

  it('repeated starts never add a second listener or a second native tap', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'win32',
      uiohook: hook,
      binaryExists: async () => false
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: true })
    await controller.start(sink, { observeMouseUp: true })
    await controller.start(sink, { observeMouseUp: true })

    expect(hook.count('keydown')).toBe(1)
    expect(hook.count('keyup')).toBe(1)
    expect(hook.count('mouseup')).toBe(1)
    expect(hook.starts).toBe(3)
    expect(hook.stops).toBe(2)

    hook.emit('keydown', keyEvent(30))
    expect(sink.keyDown).toHaveBeenCalledTimes(1)
  })

  it('stop detaches every listener and stops both backends', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'darwin',
      uiohook: hook,
      binaryExists: async () => false
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: true })
    controller.stop()

    expect(controller.isRunning).toBe(false)
    expect(controller.activeBackend).toBe('none')
    expect(hook.stops).toBe(1)
    expect(hook.count('keydown')).toBe(0)
    expect(hook.count('mouseup')).toBe(0)

    hook.emit('keydown', keyEvent(30))
    expect(sink.keyDown).not.toHaveBeenCalled()
  })

  it('discards a start that was superseded while probing the helper', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const probe: { release: (() => void) | null } = { release: null }
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'darwin',
      uiohook: hook,
      binaryExists: () =>
        new Promise<boolean>((resolve) => {
          probe.release = () => resolve(true)
        })
    })
    const sink = handlers()

    const pending = controller.start(sink, { observeMouseUp: false })
    controller.stop()
    probe.release?.()
    await pending

    expect(monitor.starts).toBe(0)
    expect(hook.starts).toBe(0)
    expect(controller.activeBackend).toBe('none')
  })

  it('reports a failure instead of pretending to observe input', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    hook.startError = new Error('uiohook refused')
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'win32',
      uiohook: hook,
      binaryExists: async () => false
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: false })

    expect(sink.ready).not.toHaveBeenCalled()
    expect(sink.failure).toHaveBeenCalledTimes(1)
    expect(controller.isRunning).toBe(false)
    expect(hook.count('keydown')).toBe(0)
  })

  it('leaves mouse-up unobserved when layout correction is disabled', async () => {
    const monitor = new FakeMacMonitor()
    const hook = new FakeUiohook()
    const controller = new GlobalKeyboardHookController(asMonitor(monitor), '/helper', {
      platform: 'win32',
      uiohook: hook,
      binaryExists: async () => false
    })
    const sink = handlers()

    await controller.start(sink, { observeMouseUp: false })

    expect(hook.count('mouseup')).toBe(0)
    hook.emit('mouseup', {})
    expect(sink.mouseUp).not.toHaveBeenCalled()
  })
})

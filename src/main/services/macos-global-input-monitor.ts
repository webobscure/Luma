import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventType, type UiohookKeyboardEvent } from 'uiohook-napi'
import { z } from 'zod'

const PROTOCOL_PREFIX = 'CVINPUT:'
const MAX_PROTOCOL_BUFFER = 64 * 1024
const MAX_STDERR_BUFFER = 2 * 1024
const MAX_RESTART_ATTEMPTS = 5
const START_TIMEOUT_MS = 3_000

const readyEventSchema = z.object({ event: z.literal('ready') }).strict()
const keyboardEventSchema = z.object({
  event: z.enum(['keydown', 'keyup']),
  keycode: z.number().int().nonnegative(),
  altKey: z.boolean(),
  ctrlKey: z.boolean(),
  metaKey: z.boolean(),
  shiftKey: z.boolean()
}).strict()
const mouseEventSchema = z.object({
  event: z.literal('mouseup'),
  keycode: z.number().int().nonnegative(),
  altKey: z.boolean(),
  ctrlKey: z.boolean(),
  metaKey: z.boolean(),
  shiftKey: z.boolean()
}).strict()
const monitorEventSchema = z.union([
  readyEventSchema,
  keyboardEventSchema,
  mouseEventSchema
])

export type MacGlobalInputEvent = z.infer<typeof monitorEventSchema>
export type MacGlobalInputMonitorLauncher = (
  binaryPath: string
) => ChildProcessWithoutNullStreams

export interface MacGlobalInputMonitorHandlers {
  keyDown(event: UiohookKeyboardEvent): void
  keyUp(event: UiohookKeyboardEvent): void
  mouseUp(): void
  ready?(): void
  failure?(error: Error): void
}

export function parseMacGlobalInputLine(line: string): MacGlobalInputEvent | null {
  if (!line.startsWith(PROTOCOL_PREFIX)) return null
  try {
    return monitorEventSchema.parse(JSON.parse(line.slice(PROTOCOL_PREFIX.length)))
  } catch {
    return null
  }
}

/**
 * Keeps macOS' event tap outside Electron's main thread. The Swift callback
 * only forwards physical key metadata and always returns the original event,
 * so renderer or main-process stalls cannot block system input delivery.
 */
export class MacGlobalInputMonitor {
  private child: ChildProcessWithoutNullStreams | null = null
  private handlers: MacGlobalInputMonitorHandlers | null = null
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private restartAttempts = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private startTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = true

  constructor(
    private readonly binaryPath: string,
    private readonly launch: MacGlobalInputMonitorLauncher = (binaryPath) =>
      spawn(binaryPath, ['monitor'], { stdio: ['pipe', 'pipe', 'pipe'] })
  ) {}

  start(handlers: MacGlobalInputMonitorHandlers): void {
    this.stop()
    this.handlers = handlers
    this.stopped = false
    this.launchChild()
  }

  stop(): void {
    this.stopped = true
    this.handlers = null
    this.restartAttempts = 0
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.startTimer) clearTimeout(this.startTimer)
    this.restartTimer = null
    this.startTimer = null
    const child = this.child
    this.child = null
    child?.removeAllListeners()
    child?.stdout.removeAllListeners()
    child?.stderr.removeAllListeners()
    child?.kill()
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
  }

  private launchChild(): void {
    if (this.stopped || !this.handlers) return
    const child = this.launch(this.binaryPath)
    this.child = child
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.startTimer = setTimeout(() => {
      this.startTimer = null
      this.handleExit(child, new Error('Native input monitor did not become ready'))
      child.kill()
    }, START_TIMEOUT_MS)

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.consumeStdout(chunk, child))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderrBuffer = `${this.stderrBuffer}${chunk}`.slice(-MAX_STDERR_BUFFER)
    })
    child.on('error', (error) => this.handleExit(child, error))
    child.on('exit', (code, signal) => {
      this.handleExit(
        child,
        new Error(`Native input monitor exited (${code ?? signal ?? 'unknown'})`)
      )
    })
  }

  private consumeStdout(chunk: string, child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return
    this.stdoutBuffer += chunk
    if (this.stdoutBuffer.length > MAX_PROTOCOL_BUFFER) {
      this.handleExit(child, new Error('Native input monitor returned oversized output'))
      child.kill()
      return
    }
    let newline = this.stdoutBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      this.consumeLine(line)
      newline = this.stdoutBuffer.indexOf('\n')
    }
  }

  private consumeLine(line: string): void {
    const event = parseMacGlobalInputLine(line)
    const handlers = this.handlers
    if (!event || !handlers) return
    if (event.event === 'ready') {
      if (this.startTimer) clearTimeout(this.startTimer)
      this.startTimer = null
      handlers.ready?.()
      return
    }
    if (event.event === 'mouseup') {
      handlers.mouseUp()
      return
    }
    const keyboardEvent: UiohookKeyboardEvent = {
      type: event.event === 'keydown'
        ? EventType.EVENT_KEY_PRESSED
        : EventType.EVENT_KEY_RELEASED,
      time: Date.now(),
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      keycode: event.keycode
    }
    if (event.event === 'keydown') handlers.keyDown(keyboardEvent)
    else handlers.keyUp(keyboardEvent)
  }

  private handleExit(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.child !== child) return
    this.child = null
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = null
    child.removeAllListeners()
    child.stdout.removeAllListeners()
    child.stderr.removeAllListeners()
    if (this.stopped) return

    this.restartAttempts += 1
    if (this.restartAttempts > MAX_RESTART_ATTEMPTS) {
      this.stopped = true
      this.handlers?.failure?.(error)
      return
    }
    const delay = Math.min(2_000, 200 * 2 ** (this.restartAttempts - 1))
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.launchChild()
    }, delay)
  }
}

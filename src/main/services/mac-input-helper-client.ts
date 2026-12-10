import { macContextSchema, parseMacContext } from './mac-application-context'
import type { ActiveApplicationContext } from '../../shared/types/insertion'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SupportedKeyboardLayout } from '../../modules/keyboard-layout/layout-correction'

const PROTOCOL_PREFIX = 'CVINPUT:'
const MAX_PROTOCOL_BUFFER = 64 * 1024
const START_TIMEOUT_MS = 3_000
const REQUEST_TIMEOUT_MS = 3_000

const responseSchema = z.object({
  id: z.string().optional(),
  event: z.literal('ready').optional(),
  layout: z.enum(['en', 'ru', 'unknown']).optional(),
  context: macContextSchema.optional(),
  isKeyDown: z.boolean().optional(),
  error: z.string().optional(),
  errorCode: z.enum([
    'ACCESSIBILITY_PERMISSION_MISSING',
    'KEYBOARD_LAYOUT_UNAVAILABLE',
    'ACTIVE_APPLICATION_CHANGED',
    'INVALID_REQUEST',
    'INPUT_OPERATION_FAILED',
    'UNKNOWN'
  ]).optional()
})

type HelperResponse = z.infer<typeof responseSchema>
export type MacInputHelperLauncher = (binaryPath: string) => ChildProcessWithoutNullStreams

export class MacInputHelperUnavailableError extends Error {
  override readonly name = 'MacInputHelperUnavailableError'

  constructor(cause: unknown) {
    super('Native input helper is unavailable', { cause })
  }
}

export class MacInputHelperRequestError extends Error {
  override readonly name = 'MacInputHelperRequestError'

  constructor(
    readonly code: NonNullable<HelperResponse['errorCode']>,
    message: string
  ) {
    super(message)
  }

  get safeToFallback(): boolean {
    return this.code === 'ACCESSIBILITY_PERMISSION_MISSING' ||
      this.code === 'KEYBOARD_LAYOUT_UNAVAILABLE' ||
      this.code === 'INVALID_REQUEST'
  }
}

interface PendingRequest {
  resolve: (response: HelperResponse) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

export class MacInputHelperClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private starting: Promise<void> | null = null
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private readonly pending = new Map<string, PendingRequest>()
  private disposed = false

  constructor(
    private readonly binaryPath: string,
    private readonly launch: MacInputHelperLauncher = (binaryPath) => spawn(binaryPath, ['serve'], {
      stdio: ['pipe', 'pipe', 'pipe']
    })
  ) {}

  async getKeyboardContext(): Promise<ActiveApplicationContext> {
    const response = await this.request({ type: 'keyboard-context' })
    if (!response.context) throw new Error('Native input helper omitted keyboard context')
    return parseMacContext(JSON.stringify(response.context))
  }
  async isPhysicalKeyDown(keycode: number): Promise<boolean> {
    const response = await this.request({ type: 'key-state', keycode })
    if (response.isKeyDown === undefined) throw new Error('Native helper omitted key state')
    return response.isKeyDown
  }

  async getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'> {
    const response = await this.request({ type: 'layout' })
    return response.layout ?? 'unknown'
  }

  async ensureKeyboardLayout(targetLayout: SupportedKeyboardLayout): Promise<void> {
    const response = await this.request({ type: 'ensure-layout', targetLayout })
    if (response.layout !== targetLayout) {
      throw new Error(`Native input helper could not activate ${targetLayout}`)
    }
  }

  async toggleKeyboardLayout(): Promise<SupportedKeyboardLayout> {
    const response = await this.request({ type: 'toggle-layout' })
    if (response.layout !== 'en' && response.layout !== 'ru') {
      throw new Error('Native input helper could not toggle the keyboard layout')
    }
    return response.layout
  }

  async correctRecentText(
    deletionCount: number,
    replacement: string,
    targetLayout: SupportedKeyboardLayout,
    expectedProcessId?: number
  ): Promise<void> {
    await this.request({
      type: 'correct',
      deletionCount,
      replacement,
      targetLayout,
      expectedProcessId
    })
  }

  dispose(): void {
    this.disposed = true
    const child = this.child
    this.fail(new Error('Native input helper was disposed'), child)
    child?.kill()
  }

  private async request(payload: Readonly<Record<string, unknown>>): Promise<HelperResponse> {
    try {
      await this.start()
    } catch (error) {
      throw new MacInputHelperUnavailableError(error)
    }
    const child = this.child
    if (!child || child.exitCode !== null) {
      throw new MacInputHelperUnavailableError(new Error('Helper exited before the request'))
    }
    const id = randomUUID()
    return new Promise<HelperResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Native input helper request timed out'))
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timeout })
      child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, (error) => {
        if (!error) return
        const pending = this.pending.get(id)
        if (!pending) return
        clearTimeout(pending.timeout)
        this.pending.delete(id)
        pending.reject(error)
      })
    })
  }

  private start(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Native input helper was disposed'))
    if (this.child && this.child.exitCode === null && !this.starting) return Promise.resolve()
    if (this.starting) return this.starting

    let startTimeout: ReturnType<typeof setTimeout>
    const starting = new Promise<void>((resolve, reject) => {
      const child = this.launch(this.binaryPath)
      this.child = child
      this.stdoutBuffer = ''
      this.stderrBuffer = ''
      this.readyResolve = resolve
      this.readyReject = reject
      startTimeout = setTimeout(() => {
        this.fail(new Error('Native input helper did not become ready'), child)
        child.kill()
      }, START_TIMEOUT_MS)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => this.consumeStdout(chunk))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        this.stderrBuffer = `${this.stderrBuffer}${chunk}`.slice(-2_048)
      })
      child.on('error', (error) => this.fail(error, child))
      child.on('exit', (code, signal) => {
        const details = this.stderrBuffer.trim()
        this.fail(new Error(
          `Native input helper exited (${code ?? signal ?? 'unknown'})${details ? `: ${details}` : ''}`
        ), child)
      })
    })
    this.starting = starting
    const settle = (): void => {
      clearTimeout(startTimeout)
      this.readyResolve = null
      this.readyReject = null
      if (this.starting === starting) this.starting = null
    }
    starting.then(settle, settle)
    return starting
  }

  private consumeStdout(chunk: string): void {
    this.stdoutBuffer += chunk
    if (this.stdoutBuffer.length > MAX_PROTOCOL_BUFFER) {
      const child = this.child
      this.fail(new Error('Native input helper returned an oversized response'))
      child?.kill()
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
    if (!line.startsWith(PROTOCOL_PREFIX)) return
    let response: HelperResponse
    try {
      response = responseSchema.parse(JSON.parse(line.slice(PROTOCOL_PREFIX.length)))
    } catch {
      const child = this.child
      this.fail(new Error('Native input helper returned an invalid response'))
      child?.kill()
      return
    }
    if (response.event === 'ready') {
      this.readyResolve?.()
      return
    }
    if (!response.id) return
    const pending = this.pending.get(response.id)
    if (!pending) return
    clearTimeout(pending.timeout)
    this.pending.delete(response.id)
    if (response.error) {
      pending.reject(new MacInputHelperRequestError(response.errorCode ?? 'UNKNOWN', response.error))
    }
    else pending.resolve(response)
  }

  private fail(error: Error, source: ChildProcessWithoutNullStreams | null = this.child): void {
    if (source && this.child !== source) return
    this.readyReject?.(error)
    this.readyResolve = null
    this.readyReject = null
    this.starting = null
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    this.pending.clear()
    this.child = null
  }
}

import type { RecordingResult, RecordingState } from '../../shared/contracts'

export interface RecordingDriver {
  begin(id: string): Promise<void>
  capture(id: string): Promise<void>
  finish(id: string, durationMs: number): Promise<RecordingResult>
  cancel(id: string): Promise<void>
}
interface Session { id: string; phase: RecordingState; stopRequested: boolean; started: number; finishing?: Promise<void> }
export interface RecordingPresentation {
  state(state: RecordingState, id: string): Promise<void> | void
  result(result: RecordingResult): Promise<void> | void
  error(error: unknown): void
}

/** One owner per recording. A cancelled operation can settle later, but can
 * never publish state/text into the next operation. Shared by both hosts. */
export class RecordingController {
  private session: Session | null = null
  constructor(private readonly driver: RecordingDriver, private readonly ui: RecordingPresentation,
    private readonly id: () => string = () => crypto.randomUUID(), private readonly now = () => performance.now()) {}
  get activeId(): string | null { return this.session?.id ?? null }
  get state(): RecordingState { return this.session?.phase ?? 'idle' }
  async toggle(): Promise<void> {
    if (!this.session) return this.start()
    if (this.state === 'starting' || this.state === 'recording') return this.stop()
  }
  async start(): Promise<void> {
    if (this.session) return
    const current: Session = { id: this.id(), phase: 'starting', stopRequested: false, started: this.now() }
    this.session = current
    try {
      // Register in the host before publishing state, so it has the same ID.
      await this.driver.begin(current.id)
      if (this.session !== current) return
      await this.ui.state('starting', current.id)
      await this.driver.capture(current.id)
      if (this.session !== current) return
      current.started = this.now()
      current.phase = 'recording'
      await this.ui.state('recording', current.id)
      if (current.stopRequested && this.session === current) await this.stop()
    } catch (error) { await this.fail(current, error) }
  }
  async stop(): Promise<void> {
    const current = this.session
    if (!current) return
    if (current.phase === 'starting') { current.stopRequested = true; return }
    if (current.finishing) return current.finishing
    if (current.phase !== 'recording') return
    current.phase = 'transcribing'
    current.finishing = (async () => {
      try {
        await this.ui.state('transcribing', current.id)
        const result = await this.driver.finish(current.id, Math.round(this.now() - current.started))
        if (this.session !== current) return
        await this.ui.result(result)
        if (this.session !== current) return
        await this.ui.state('idle', current.id)
        if (this.session === current) this.session = null
      } catch (error) { await this.fail(current, error) }
    })()
    return current.finishing
  }
  async cancel(expectedId = this.activeId): Promise<void> {
    const current = this.session
    if (!current || current.id !== expectedId) return
    // Detach synchronously, before any resource/IPC await.
    this.session = null
    const closing = this.driver.cancel(current.id).catch(error => this.ui.error(error))
    await this.ui.state('idle', current.id)
    await closing
  }
  private async fail(current: Session, error: unknown): Promise<void> {
    if (this.session !== current) return
    this.session = null
    await this.driver.cancel(current.id).catch(() => undefined)
    // A new recording may have started while native resources were closing.
    if (this.session) return
    await this.ui.state('error', current.id)
    this.ui.error(error)
  }
}

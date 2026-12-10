import { PcmCaptureSession } from '../modules/dictation/audio-capture-port'
import type { AudioCapturePort, MicrophoneCaptureOptions } from '../modules/dictation/audio-capture-port'
const TARGET_SAMPLE_RATE = 16_000
const MICROPHONE_TIMEOUT_MS = 8_000
const AUDIO_CONTEXT_TIMEOUT_MS = 5_000
interface Capture {
  id: string; cancelled: boolean; stopping: boolean; rate: number
  context?: AudioContext; stream?: MediaStream; source?: MediaStreamAudioSourceNode
  worklet?: AudioWorkletNode; output?: GainNode; session?: PcmCaptureSession; error?: Error
  flush?: { resolve(): void; reject(error: Error): void }; closing?: Promise<void>
}
export class AudioRecorder implements AudioCapturePort {
  private active: Capture | null = null
  private readonly captures = new Map<string, Capture>()
  constructor(private readonly onLevel: (level: number) => void) {}
  async start(options: MicrophoneCaptureOptions): Promise<void> {
    if (this.active) throw new Error('Recorder is already running')
    const capture: Capture = { id: options.sessionId, cancelled: false, stopping: false, rate: TARGET_SAMPLE_RATE }
    this.active = capture
    this.captures.set(capture.id, capture)
    try {
      await Promise.all([...this.captures.values()].filter(item => item !== capture && item.closing).map(item => item.closing))
      this.assertCurrent(capture)
      let expired = false
      const request = navigator.mediaDevices.getUserMedia({ audio: {
        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true
      } })
      void request.then(stream => {
        if (expired || capture.cancelled) stream.getTracks().forEach(track => track.stop())
      }, () => undefined)
      let stream: MediaStream
      try {
        stream = await withTimeout(request, MICROPHONE_TIMEOUT_MS, 'Микрофон не ответил. Проверьте разрешение в системных настройках.')
      } catch (error) { expired = true; throw normalizeMicrophoneError(error, Boolean(options.deviceId)) }
      if (capture.cancelled) { stream.getTracks().forEach(track => track.stop()); throw new Error('Audio capture was cancelled') }
      capture.stream = stream
      this.assertCurrent(capture)
      const context = capture.context = new AudioContext({ latencyHint: 'interactive' })
      capture.rate = context.sampleRate
      capture.session = new PcmCaptureSession(capture.id, Math.ceil(capture.rate * options.maxDurationMs / 1000))
      if (context.state === 'suspended') await withTimeout(context.resume(), AUDIO_CONTEXT_TIMEOUT_MS, 'Не удалось активировать аудиосистему.')
      this.assertCurrent(capture)
      await withTimeout(context.audioWorklet.addModule(new URL('./audio-recorder-worklet.js', window.location.href).toString()), AUDIO_CONTEXT_TIMEOUT_MS, 'Не удалось запустить обработку аудио.')
      this.assertCurrent(capture)
      capture.source = context.createMediaStreamSource(stream)
      const worklet = capture.worklet = new AudioWorkletNode(context, 'cure-voicer-recorder')
      capture.output = context.createGain()
      capture.output.gain.value = 0
      worklet.port.onmessage = (event: MessageEvent<ArrayBuffer | { type: string }>) => {
        if (capture.cancelled) return
        if (!(event.data instanceof ArrayBuffer)) {
          if (event.data.type === 'flushed') capture.flush?.resolve()
          return
        }
        if (!capture.stopping && this.active !== capture) return
        const samples = new Float32Array(event.data)
        try { capture.session?.append(samples) } catch (error) { capture.error = error instanceof Error ? error : new Error(String(error)); return }
        if (this.active === capture) this.onLevel(calculateRms(samples))
      }
      capture.source.connect(worklet); worklet.connect(capture.output); capture.output.connect(context.destination)
    } catch (error) { await this.release(capture); throw error }
  }
  async stop(sessionId = this.active?.id): Promise<Float32Array> {
    const capture = sessionId ? this.captures.get(sessionId) : undefined
    if (!capture?.context || capture.cancelled || capture.stopping) throw new Error('Recorder is not running')
    capture.stopping = true
    if (this.active === capture) this.active = null
    try {
      capture.source?.disconnect()
      // FIFO port acknowledgement includes every sample queued before stop.
      if (capture.worklet) {
        const flushed = new Promise<void>((resolve, reject) => { capture.flush = { resolve, reject } })
        capture.worklet.port.postMessage({ type: 'flush' })
        await withTimeout(flushed, 1_000, 'Не удалось завершить запись аудио.')
      }
      if (capture.cancelled) throw new Error('Audio capture was cancelled')
      if (capture.error) throw capture.error
      return resampleLinear(capture.session?.finish() ?? new Float32Array(), capture.rate, TARGET_SAMPLE_RATE)
    } finally { await this.release(capture) }
  }
  async pause(): Promise<void> { if (this.active?.context) await this.active.context.suspend() }
  async resume(): Promise<void> { if (this.active?.context) await this.active.context.resume() }
  async cancel(sessionId?: string): Promise<void> {
    const captures = [...this.captures.values()].filter(item => sessionId === undefined || item.id === sessionId)
    for (const capture of captures) {
      capture.cancelled = true
      capture.flush?.reject(new Error('Audio capture was cancelled'))
      if (this.active === capture) this.active = null
    }
    await Promise.all(captures.map(capture => this.release(capture)))
  }
  private assertCurrent(capture: Capture): void {
    if (capture.cancelled || this.active !== capture) throw new Error('Audio capture was cancelled')
  }
  private release(capture: Capture): Promise<void> {
    if (capture.closing) return capture.closing
    if (this.active === capture) this.active = null
    if (capture.worklet) capture.worklet.port.onmessage = null
    capture.source?.disconnect(); capture.worklet?.disconnect(); capture.output?.disconnect()
    capture.stream?.getTracks().forEach(track => track.stop())
    capture.session?.cancel()
    capture.closing = (async () => {
      if (capture.context && capture.context.state !== 'closed') await capture.context.close()
      if (this.captures.get(capture.id) === capture) this.captures.delete(capture.id)
      if (!this.active) this.onLevel(0)
    })()
    return capture.closing
  }
}

export class MicrophonePermissionError extends Error {
  override readonly name = 'MicrophonePermissionError'
}

export function normalizeMicrophoneError(error: unknown, requestedSpecificDevice: boolean): Error {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return new Error(
      requestedSpecificDevice
        ? 'Выбранный микрофон больше недоступен. Подключите его или выберите системный микрофон.'
        : 'Микрофон не найден. Подключите USB/Bluetooth-микрофон или гарнитуру.'
    )
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new MicrophonePermissionError(
      'Нет доступа к микрофону. Разрешите его для Luma в системных настройках.'
    )
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return new Error('Не удалось открыть микрофон. Проверьте, не занят ли он другим приложением.')
  }
  return error instanceof Error ? error : new Error(String(error))
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function resampleLinear(
  input: Float32Array,
  sourceRate: number,
  targetRate: number
): Float32Array {
  if (sourceRate === targetRate) return input
  if (input.length === 0) return input

  const ratio = sourceRate / targetRate
  const outputLength = Math.max(1, Math.round(input.length / ratio))
  const output = new Float32Array(outputLength)

  for (let index = 0; index < outputLength; index += 1) {
    const sourcePosition = index * ratio
    const leftIndex = Math.floor(sourcePosition)
    const rightIndex = Math.min(leftIndex + 1, input.length - 1)
    const fraction = sourcePosition - leftIndex
    const left = input[leftIndex] ?? 0
    const right = input[rightIndex] ?? left
    output[index] = left + (right - left) * fraction
  }

  return output
}

function calculateRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.min(1, Math.sqrt(sum / samples.length) * 4)
}

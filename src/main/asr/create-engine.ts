import { existsSync } from 'node:fs'
import { FluidAudioEngine } from './fluid-audio-engine'
import { MockAsrEngine } from './mock-engine'
import { SherpaOnnxEngine } from './sherpa-onnx-engine'
import type { AsrEngine } from './types'

export function createAsrEngine(options: {
  windowsWorkerPath: string
  windowsModelsDirectory: string
}): AsrEngine {
  if (process.env.CURE_VOICER_E2E === '1' && process.env.CURE_VOICER_E2E_ASR === '1' && process.env.CURE_VOICER_SMOKE_USER_DATA) {
    let sequence = 0
    return {
      id: 'e2e-fixture',
      status: { state: 'ready', progress: 1, engine: 'e2e-fixture', modelName: 'Synthetic test', modelSizeBytes: 0 },
      isAvailable: async () => true,
      prepare: async () => undefined,
      transcribe: async () => {
        const number = ++sequence
        await new Promise(resolve => setTimeout(resolve, number === 1 ? 1500 : 25))
        return { text: `Test dictation ${number}` }
      }
    }
  }
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    const engine = new FluidAudioEngine()
    if (existsSync(engine.helperExecutablePath)) return engine
  }

  if (process.platform === 'win32' && process.arch === 'x64') {
    return new SherpaOnnxEngine(options.windowsWorkerPath, options.windowsModelsDirectory)
  }

  return new MockAsrEngine()
}

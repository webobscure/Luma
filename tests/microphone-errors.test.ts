import { describe, expect, it } from 'vitest'
import {
  MicrophonePermissionError,
  normalizeMicrophoneError
} from '../src/renderer/audio-recorder'

describe('microphone errors', () => {
  it('explains when the system has no input device', () => {
    const result = normalizeMicrophoneError(
      new DOMException('Requested device not found', 'NotFoundError'),
      false
    )
    expect(result.message).toContain('Микрофон не найден')
  })

  it('explains a stale saved microphone', () => {
    const result = normalizeMicrophoneError(
      new DOMException('Constraint failed', 'OverconstrainedError'),
      true
    )
    expect(result.message).toContain('больше недоступен')
  })

  it('marks a denied permission so the UI can open macOS settings', () => {
    const result = normalizeMicrophoneError(
      new DOMException('Permission denied', 'NotAllowedError'),
      false
    )

    expect(result).toBeInstanceOf(MicrophonePermissionError)
    expect(result.message).toContain('Нет доступа к микрофону')
  })

  it('keeps an unknown error intact', () => {
    const original = new Error('AudioContext failed')
    expect(normalizeMicrophoneError(original, false)).toBe(original)
  })
})

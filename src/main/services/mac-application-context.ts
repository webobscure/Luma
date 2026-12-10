import { z } from 'zod'
import type { ActiveApplicationContext } from '../../shared/types/insertion'

// Swift's JSONEncoder omits nil optionals rather than emitting null, so every
// optional field must tolerate an absent key. `keyboard-context` never reports a
// window title, and a strict schema here rejected every response, which
// disabled keyboard layout correction entirely.
export const macContextSchema = z.object({
  applicationName: z.string().nullish(),
  applicationId: z.string().nullish(),
  processId: z.number().int().positive().nullish(),
  windowTitle: z.string().nullish(),
  bundlePath: z.string().nullish(),
  executablePath: z.string().nullish(),
  isSecureField: z.boolean()
})

/**
 * Parses a context response from the macOS input helper.
 *
 * `isSecureField` stays authoritative: the helper reports it explicitly, and a
 * caller must keep treating a missing or true value as unsafe to edit.
 */
export function parseMacContext(output: string): ActiveApplicationContext {
  const parsed = macContextSchema.parse(JSON.parse(output))
  return {
    platform: 'darwin',
    applicationName: parsed.applicationName ?? undefined,
    applicationId: parsed.applicationId ?? undefined,
    processId: parsed.processId ?? undefined,
    windowTitle: parsed.windowTitle ?? undefined,
    executablePath: parsed.bundlePath ?? undefined,
    processExecutablePath: parsed.executablePath ?? undefined,
    isSecureField: parsed.isSecureField,
    capturedAt: new Date().toISOString()
  }
}

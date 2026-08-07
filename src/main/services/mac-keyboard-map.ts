import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  installKeyboardLayoutMap,
  resetKeyboardLayoutMap
} from '../../modules/keyboard-layout/layout-correction'
import { resolveMacInputBinary } from './platform-text-input'

const execFileAsync = promisify(execFile)

// Keyed by canonical keycode, each value is the unshifted and shifted
// character that key produces under the layout.
const keymapSchema = z.record(
  z.enum(['en', 'ru']),
  z.record(z.string(), z.array(z.string()).min(1).max(2))
)

/**
 * Replaces the assumed US/ЙЦУКЕН key table with the one the user's installed
 * input sources really produce.
 *
 * Without this a Russian — PC, ABC-QWERTZ or Dvorak user has every conversion
 * built from the wrong letters. Failure is not fatal: the built-in table stays
 * in place, which is correct for the common setup.
 */
export async function loadMacKeyboardLayoutMap(): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  try {
    const { stdout } = await execFileAsync(resolveMacInputBinary(), ['keymap'], { timeout: 3_000 })
    const parsed = keymapSchema.parse(JSON.parse(stdout.toString()))
    const installed = installKeyboardLayoutMap(parsed)
    if (!installed) {
      console.warn('Native keyboard map was incomplete; keeping the built-in table')
      resetKeyboardLayoutMap()
    }
    return installed
  } catch (error) {
    console.warn(
      'Could not read the native keyboard map; keeping the built-in table',
      error instanceof Error ? error.name : 'UnknownError'
    )
    return false
  }
}

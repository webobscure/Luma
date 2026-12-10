import type {
  PhysicalTypingStroke,
  SupportedKeyboardLayout
} from '../../modules/keyboard-layout/layout-correction'

const BACKSPACE_KEYCODE = 14

export interface MacPhysicalKeyboardPort {
  ensureLayout(layout: SupportedKeyboardLayout): Promise<void>
  assertTarget(): Promise<void>
  emitKey(keycode: number, shiftKey: boolean): void
}

/**
 * Replaces recent text without a clipboard or a separately privileged helper.
 * Every fallible precondition runs before the first Backspace.
 */
export async function replaceWithMacPhysicalKeyboard(
  characterCount: number,
  plan: readonly PhysicalTypingStroke[],
  finalLayout: SupportedKeyboardLayout,
  port: MacPhysicalKeyboardPort
): Promise<void> {
  if (characterCount < 1 || plan.length !== characterCount) {
    throw new Error('Invalid physical keyboard replacement')
  }

  // A queued correction must not even switch the system layout after focus
  // has moved to a game. Validate again after selecting the input source.
  await port.assertTarget()
  await port.ensureLayout(finalLayout)
  await port.assertTarget()

  for (let index = 0; index < characterCount; index += 1) {
    port.emitKey(BACKSPACE_KEYCODE, false)
  }

  let activeLayout = finalLayout
  for (const stroke of plan) {
    if (stroke.layout && stroke.layout !== activeLayout) {
      await port.ensureLayout(stroke.layout)
      activeLayout = stroke.layout
    }
    port.emitKey(stroke.keycode, stroke.shiftKey)
  }
  if (activeLayout !== finalLayout) await port.ensureLayout(finalLayout)
}

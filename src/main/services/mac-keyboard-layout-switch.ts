import type { SupportedKeyboardLayout } from '../../modules/keyboard-layout/layout-correction'

export interface MacKeyboardLayoutToggle {
  toggleKeyboardLayout(): Promise<SupportedKeyboardLayout>
}

/**
 * A layout toggle is not idempotent. If the native request changes the input
 * source and its acknowledgement is delayed or lost, retrying with a system
 * shortcut immediately changes it back. Once a native client accepted the
 * operation, propagate its error instead of attempting a second toggle.
 */
export async function switchMacKeyboardLayoutOnce(
  client: MacKeyboardLayoutToggle | null,
  fallback: () => Promise<void>
): Promise<void> {
  if (client) {
    await client.toggleKeyboardLayout()
    return
  }
  await fallback()
}

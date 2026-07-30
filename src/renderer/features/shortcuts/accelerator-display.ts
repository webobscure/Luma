/**
 * Splits a stored accelerator into the individual keys to render as keycaps.
 *
 * Input is the persisted Electron accelerator (`CommandOrControl+Shift+R`) or
 * one of the side-specific modifier names the layout actions accept
 * (`LeftOption`). Output is display-only and never fed back into settings.
 */
export function acceleratorKeyLabels(
  accelerator: string,
  platform: NodeJS.Platform = detectPlatform()
): string[] {
  const isMac = platform === 'darwin'
  return accelerator
    .split('+')
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => keyLabel(token, isMac))
}

function keyLabel(token: string, isMac: boolean): string {
  const sided = sidedModifierLabel(token, isMac)
  if (sided) return sided

  switch (token.toLowerCase()) {
    case 'commandorcontrol':
    case 'cmdorctrl':
    case 'command':
    case 'cmd':
    case 'super':
    case 'meta':
      return isMac ? '⌘' : 'Win'
    case 'control':
    case 'ctrl':
      return isMac ? '⌃' : 'Ctrl'
    case 'alt':
    case 'option':
      return isMac ? '⌥' : 'Alt'
    case 'shift':
      return isMac ? '⇧' : 'Shift'
    case 'space':
      return 'Space'
    case 'backspace':
      return isMac ? '⌫' : 'Backspace'
    case 'delete':
      return isMac ? '⌦' : 'Del'
    case 'return':
    case 'enter':
      return isMac ? '↩' : 'Enter'
    case 'escape':
    case 'esc':
      return 'Esc'
    case 'tab':
      return isMac ? '⇥' : 'Tab'
    case 'up':
      return '↑'
    case 'down':
      return '↓'
    case 'left':
      return '←'
    case 'right':
      return '→'
    default:
      // Single characters read better capitalised; named keys such as F7 or
      // PageDown are already in their canonical form.
      return token.length === 1 ? token.toUpperCase() : token
  }
}

function sidedModifierLabel(token: string, isMac: boolean): string | null {
  const match = /^(left|right)(option|alt|control|ctrl|command|cmd|shift)$/iu.exec(token)
  if (!match) return null
  const [, side = '', key = ''] = match
  const sideLabel = side.toLowerCase() === 'left' ? 'L' : 'R'
  const keyLabels: Record<string, string> = {
    option: isMac ? '⌥' : 'Alt',
    alt: isMac ? '⌥' : 'Alt',
    control: isMac ? '⌃' : 'Ctrl',
    ctrl: isMac ? '⌃' : 'Ctrl',
    command: isMac ? '⌘' : 'Win',
    cmd: isMac ? '⌘' : 'Win',
    shift: isMac ? '⇧' : 'Shift'
  }
  return `${sideLabel} ${keyLabels[key.toLowerCase()] ?? key}`
}

function detectPlatform(): NodeJS.Platform {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent)
    ? 'darwin'
    : 'win32'
}

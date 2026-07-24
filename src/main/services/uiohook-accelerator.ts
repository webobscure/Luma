import { UiohookKey, type UiohookKeyboardEvent } from 'uiohook-napi'

const keyNames = new Map<number, string>([
  ...Array.from({ length: 26 }, (_, index) => {
    const name = String.fromCharCode(65 + index)
    return [UiohookKey[name as keyof typeof UiohookKey], name] as const
  }),
  ...Array.from({ length: 10 }, (_, index) => [UiohookKey[index as keyof typeof UiohookKey], String(index)] as const),
  ...Array.from({ length: 24 }, (_, index) => {
    const name = `F${index + 1}`
    return [UiohookKey[name as keyof typeof UiohookKey], name] as const
  }),
  [UiohookKey.Space, 'SPACE'],
  [UiohookKey.Enter, 'ENTER'],
  [UiohookKey.Tab, 'TAB'],
  [UiohookKey.Backspace, 'BACKSPACE'],
  [UiohookKey.Delete, 'DELETE'],
  [UiohookKey.ArrowUp, 'UP'],
  [UiohookKey.ArrowDown, 'DOWN'],
  [UiohookKey.ArrowLeft, 'LEFT'],
  [UiohookKey.ArrowRight, 'RIGHT'],
  [UiohookKey.Home, 'HOME'],
  [UiohookKey.End, 'END'],
  [UiohookKey.PageUp, 'PAGEUP'],
  [UiohookKey.PageDown, 'PAGEDOWN'],
  [UiohookKey.Semicolon, ';'],
  [UiohookKey.Equal, '='],
  [UiohookKey.Comma, ','],
  [UiohookKey.Minus, '-'],
  [UiohookKey.Period, '.'],
  [UiohookKey.Slash, '/'],
  [UiohookKey.Backquote, '`'],
  [UiohookKey.BracketLeft, '['],
  [UiohookKey.Backslash, '\\'],
  [UiohookKey.BracketRight, ']'],
  [UiohookKey.Quote, "'"]
].filter((entry): entry is readonly [number, string] => typeof entry[0] === 'number'))

export function matchesUiohookAccelerator(
  accelerator: string,
  event: UiohookKeyboardEvent,
  platform: NodeJS.Platform = process.platform
): boolean {
  const tokens = accelerator.split('+').map((token) => token.trim().toUpperCase()).filter(Boolean)
  const key = tokens.find((token) => !isModifierToken(token))
  if (!key || keyNames.get(event.keycode) !== key) return false
  const commandOrControl = tokens.includes('COMMANDORCONTROL')
  const requiresMeta = tokens.some((token) => ['COMMAND', 'CMD', 'META', 'SUPER'].includes(token)) ||
    (commandOrControl && platform === 'darwin')
  const requiresControl = tokens.some((token) => token === 'CONTROL' || token === 'CTRL') ||
    (commandOrControl && platform !== 'darwin')
  const requiresAlt = tokens.some((token) => token === 'ALT' || token === 'OPTION')
  const requiresShift = tokens.includes('SHIFT')
  return event.metaKey === requiresMeta &&
    event.ctrlKey === requiresControl &&
    event.altKey === requiresAlt &&
    event.shiftKey === requiresShift
}

function isModifierToken(token: string): boolean {
  return [
    'ALT', 'OPTION', 'CONTROL', 'CTRL', 'COMMAND', 'CMD',
    'COMMANDORCONTROL', 'SHIFT', 'META', 'SUPER'
  ].includes(token)
}

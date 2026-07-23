export interface MacInputSourceShortcut {
  keyCode: number
  modifiers: number
}

const shiftMask = 131_072
const controlMask = 262_144
const optionMask = 524_288
const commandMask = 1_048_576

export function parseMacInputSourceShortcut(value: string): MacInputSourceShortcut | null {
  for (const actionId of [61, 60]) {
    const marker = new RegExp(`(?:^|\\n)\\s{4}${actionId}\\s*=\\s*\\{`, 'u')
    const match = marker.exec(value)
    if (!match) continue
    const start = match.index + match[0].length
    const nextAction = /\n\s{4}\d+\s*=\s*\{/gu
    nextAction.lastIndex = start
    const end = nextAction.exec(value)?.index ?? value.length
    const block = value.slice(start, end)
    if (!/\benabled\s*=\s*1\s*;/u.test(block)) continue
    const parameters = /\bparameters\s*=\s*\(\s*-?\d+\s*,\s*(\d+)\s*,\s*(\d+)/u.exec(block)
    if (!parameters) continue
    const keyCode = Number(parameters[1])
    const modifiers = Number(parameters[2])
    if (!Number.isInteger(keyCode) || keyCode < 0 || keyCode > 255) continue
    if (!Number.isInteger(modifiers) || modifiers < 0) continue
    return { keyCode, modifiers }
  }
  return null
}

export function createMacInputSourceSwitchScript(shortcut: MacInputSourceShortcut): string {
  const modifiers: string[] = []
  if ((shortcut.modifiers & commandMask) !== 0) modifiers.push('command down')
  if ((shortcut.modifiers & optionMask) !== 0) modifiers.push('option down')
  if ((shortcut.modifiers & controlMask) !== 0) modifiers.push('control down')
  if ((shortcut.modifiers & shiftMask) !== 0) modifiers.push('shift down')
  const suffix = modifiers.length > 0 ? ` using {${modifiers.join(', ')}}` : ''
  return `tell application "System Events" to key code ${shortcut.keyCode}${suffix}`
}

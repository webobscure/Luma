import { describe, expect, it } from 'vitest'
import { acceleratorKeyLabels } from '../src/renderer/features/shortcuts/accelerator-display'

describe('accelerator keycap labels', () => {
  it('splits a combination into one label per key', () => {
    expect(acceleratorKeyLabels('CommandOrControl+Shift+R', 'darwin')).toEqual(['⌘', '⇧', 'R'])
    expect(acceleratorKeyLabels('CommandOrControl+Shift+R', 'win32')).toEqual(['Win', 'Shift', 'R'])
  })

  it('uses macOS glyphs and Windows words for the same accelerator', () => {
    expect(acceleratorKeyLabels('CommandOrControl+Option+Space', 'darwin'))
      .toEqual(['⌘', '⌥', 'Space'])
    expect(acceleratorKeyLabels('CommandOrControl+Option+Space', 'win32'))
      .toEqual(['Win', 'Alt', 'Space'])
  })

  it('renders a modifier-only combination as two keys', () => {
    expect(acceleratorKeyLabels('Shift+Alt', 'darwin')).toEqual(['⇧', '⌥'])
    expect(acceleratorKeyLabels('Shift+Alt', 'win32')).toEqual(['Shift', 'Alt'])
  })

  it('marks which side a single-modifier shortcut uses', () => {
    expect(acceleratorKeyLabels('LeftOption', 'darwin')).toEqual(['L ⌥'])
    expect(acceleratorKeyLabels('RightOption', 'darwin')).toEqual(['R ⌥'])
    expect(acceleratorKeyLabels('LeftShift', 'win32')).toEqual(['L Shift'])
  })

  it('names editing keys instead of showing raw tokens', () => {
    expect(acceleratorKeyLabels('CommandOrControl+Shift+Backspace', 'darwin'))
      .toEqual(['⌘', '⇧', '⌫'])
    expect(acceleratorKeyLabels('CommandOrControl+Shift+Backspace', 'win32'))
      .toEqual(['Win', 'Shift', 'Backspace'])
  })

  it('leaves named keys such as function keys untouched', () => {
    expect(acceleratorKeyLabels('F7', 'darwin')).toEqual(['F7'])
    expect(acceleratorKeyLabels('CommandOrControl+PageDown', 'win32')).toEqual(['Win', 'PageDown'])
  })

  it('returns nothing for an unset shortcut so the UI can show its own text', () => {
    expect(acceleratorKeyLabels('', 'darwin')).toEqual([])
    expect(acceleratorKeyLabels('   ', 'darwin')).toEqual([])
    expect(acceleratorKeyLabels('+', 'darwin')).toEqual([])
  })
})

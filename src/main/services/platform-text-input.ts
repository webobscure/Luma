import { app, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { PlatformTextInputPort } from '../../modules/insertion/ports'
import type { ActiveApplicationContext } from '../../shared/types/insertion'
import type {
  PhysicalKeyStroke,
  SupportedKeyboardLayout
} from '../../modules/keyboard-layout/layout-correction'
import { MACOS_PASTE_SCRIPT } from '../../shared/platform-shortcuts'
import {
  canUseAccessibilityInsertion,
  canUseKeyboardInsertion,
  canUsePasteShortcut
} from '../../platform/input-capabilities'
import {
  createMacInputSourceSwitchScript,
  parseMacInputSourceShortcut
} from '../../platform/macos/input-source-shortcut'
import {
  MacInputHelperClient,
  MacInputHelperRequestError,
  MacInputHelperUnavailableError
} from './mac-input-helper-client'

const execFileAsync = promisify(execFile)

export class PlatformTextInputService implements PlatformTextInputPort {
  private readonly macInputClient: MacInputHelperClient | null

  constructor(private readonly macInputBinary = resolveMacInputBinary()) {
    this.macInputClient = process.platform === 'darwin'
      ? new MacInputHelperClient(macInputBinary)
      : null
  }

  dispose(): void {
    this.macInputClient?.dispose()
  }

  async supportsKeyboardInsertion(context: ActiveApplicationContext): Promise<boolean> {
    const macRequirementsMet =
      process.platform === 'darwin' &&
      systemPreferences.isTrustedAccessibilityClient(false) &&
      (await fileExists(this.macInputBinary))
    return canUseKeyboardInsertion(process.platform, context, macRequirementsMet)
  }

  async supportsAccessibilityInsertion(
    context: ActiveApplicationContext
  ): Promise<boolean> {
    const macRequirementsMet =
      process.platform === 'darwin' &&
      systemPreferences.isTrustedAccessibilityClient(false) &&
      (await fileExists(this.macInputBinary))
    return canUseAccessibilityInsertion(
      process.platform,
      context,
      macRequirementsMet
    )
  }

  async supportsPasteShortcut(context: ActiveApplicationContext): Promise<boolean> {
    return canUsePasteShortcut(
      process.platform,
      context,
      process.platform === 'darwin' &&
        systemPreferences.isTrustedAccessibilityClient(false)
    )
  }

  async insertWithKeyboard(text: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    if (process.platform === 'darwin') {
      await execFileAsync(this.macInputBinary, ['type', encodeText(text)], {
        timeout: 15_000,
        signal
      })
      return
    }
    if (process.platform === 'win32') {
      await runWindowsUnicodeInput(text, signal)
      return
    }
    throw new Error('Direct keyboard insertion is unsupported on this platform')
  }

  async insertWithAccessibility(text: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    if (process.platform !== 'darwin') {
      throw new Error('Accessibility insertion is unsupported on this platform')
    }
    await execFileAsync(this.macInputBinary, ['accessibility', encodeText(text)], {
      timeout: 15_000,
      signal
    })
  }

  async pasteShortcut(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    if (process.platform === 'darwin') {
      await execFileAsync('/usr/bin/osascript', ['-e', MACOS_PASTE_SCRIPT], {
        timeout: 5_000,
        signal
      })
      return
    }
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')"
        ],
        { windowsHide: true, timeout: 5_000, signal }
      )
      return
    }
    throw new Error('Paste shortcut is unsupported on this platform')
  }

  async copyShortcut(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    if (process.platform === 'darwin') {
      await execFileAsync(
        '/usr/bin/osascript',
        ['-e', 'tell application "System Events" to key code 8 using command down'],
        { timeout: 5_000, signal }
      )
      return
    }
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^c')"
        ],
        { windowsHide: true, timeout: 5_000, signal }
      )
      return
    }
    throw new Error('Copy shortcut is unsupported on this platform')
  }

  async getActiveKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'> {
    if (process.platform === 'darwin') {
      try {
        if (this.macInputClient) return await this.macInputClient.getActiveKeyboardLayout()
      } catch {
        // Development may temporarily run an older helper. Retain the bounded
        // one-shot command as a compatibility fallback.
      }
      const { stdout } = await execFileAsync(this.macInputBinary, ['layout'], { timeout: 3_000 })
      const layout = stdout.trim()
      return layout === 'en' || layout === 'ru' ? layout : 'unknown'
    }
    if (process.platform === 'win32') return getWindowsKeyboardLayout()
    return 'unknown'
  }

  async switchKeyboardLayout(): Promise<void> {
    if (process.platform === 'darwin') {
      if (this.macInputClient) {
        try {
          const activeLayout = await this.macInputClient.getActiveKeyboardLayout()
          if (activeLayout === 'en' || activeLayout === 'ru') {
            await this.macInputClient.ensureKeyboardLayout(activeLayout === 'en' ? 'ru' : 'en')
            return
          }
        } catch {
          // Older development helpers may not support the persistent protocol.
          // Retain the configured system shortcut as a compatibility fallback.
        }
      }
      const { stdout } = await execFileAsync(
        '/usr/bin/defaults',
        ['read', 'com.apple.symbolichotkeys', 'AppleSymbolicHotKeys'],
        { timeout: 3_000 }
      )
      const shortcut = parseMacInputSourceShortcut(stdout)
      if (!shortcut) {
        throw new Error('Enable the previous or next input source shortcut in macOS settings')
      }
      await execFileAsync(
        '/usr/bin/osascript',
        ['-e', createMacInputSourceSwitchScript(shortcut)],
        { timeout: 3_000 }
      )
      await wait(120)
      return
    }
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class CureVoicerLayout { [DllImport(\"user32.dll\")] static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam); public static void Next() { IntPtr window=GetForegroundWindow(); if(window==IntPtr.Zero || !PostMessage(window, 0x0050, IntPtr.Zero, new IntPtr(1))) throw new System.ComponentModel.Win32Exception(); } }'; [CureVoicerLayout]::Next()"
        ],
        { windowsHide: true, timeout: 3_000 }
      )
      await wait(120)
      return
    }
    throw new Error('Keyboard layout switching is unsupported on this platform')
  }

  async ensureKeyboardLayout(target: SupportedKeyboardLayout): Promise<void> {
    if (process.platform === 'darwin' && this.macInputClient) {
      try {
        await this.macInputClient.ensureKeyboardLayout(target)
        return
      } catch {
        // Fall through to the configured macOS input-source shortcut when the
        // native selector is unavailable for a custom layout.
      }
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if ((await this.getActiveKeyboardLayout()) === target) return
      await this.switchKeyboardLayout()
    }
    if ((await this.getActiveKeyboardLayout()) !== target) {
      throw new Error(`Could not activate the ${target} keyboard layout`)
    }
  }

  async replaceRecentText(characterCount: number, replacement: string): Promise<void> {
    if (!Number.isInteger(characterCount) || characterCount < 1 || characterCount > 128) {
      throw new Error('Invalid replacement length')
    }
    if (process.platform === 'darwin') {
      throw new Error('macOS keyboard correction requires physical keystrokes')
    }
    if (process.platform === 'win32') {
      await runWindowsTextReplacement(characterCount, replacement)
      return
    }
    throw new Error('Keyboard layout correction is unsupported on this platform')
  }

  async replaceRecentTextWithKeystrokes(
    characterCount: number,
    keystrokes: readonly PhysicalKeyStroke[],
    targetLayout: SupportedKeyboardLayout,
    expectedProcessId?: number
  ): Promise<void> {
    validatePhysicalReplacement(characterCount, keystrokes)
    if (process.platform !== 'darwin') {
      throw new Error('Physical keystroke replacement is unsupported on this platform')
    }
    if (this.macInputClient) {
      try {
        await this.macInputClient.correctRecentText(
          characterCount,
          targetLayout,
          keystrokes,
          expectedProcessId
        )
        return
      } catch (error) {
        const safeFallback = error instanceof MacInputHelperUnavailableError ||
          (error instanceof MacInputHelperRequestError && error.safeToFallback)
        if (!safeFallback) throw error
        // Preserve the old path for unsigned development builds or when a
        // helper update has not been built yet.
      }
    }
    await this.ensureKeyboardLayout(targetLayout)
    const typingCommands = keystrokes.map((stroke) => {
      const virtualKey = macVirtualKeyCodes[stroke.keycode]
      if (virtualKey === undefined) throw new Error('Unsupported physical key')
      return `key code ${virtualKey}${stroke.shiftKey ? ' using shift down' : ''}`
    })
    await execFileAsync(
      '/usr/bin/osascript',
      [
        '-e',
        [
          'on run argv',
          'set deletionCount to (item 1 of argv) as integer',
          'tell application "System Events"',
          'repeat deletionCount times',
          'key code 51',
          'end repeat',
          ...typingCommands,
          'end tell',
          'end run'
        ].join('\n'),
        '--',
        String(characterCount)
      ],
      { timeout: 5_000 }
    )
  }
}

const macVirtualKeyCodes: Readonly<Record<number, number>> = {
  16: 12, 17: 13, 18: 14, 19: 15, 20: 17, 21: 16, 22: 32, 23: 34, 24: 31,
  25: 35, 30: 0, 31: 1, 32: 2, 33: 3, 34: 5, 35: 4, 36: 38, 37: 40,
  38: 37, 44: 6, 45: 7, 46: 8, 47: 9, 48: 11, 49: 45, 50: 46,
  39: 41, 40: 39, 41: 50, 26: 33, 27: 30, 51: 43, 52: 47,
  57: 49, 28: 36, 15: 48
}

function validatePhysicalReplacement(
  characterCount: number,
  keystrokes: readonly PhysicalKeyStroke[]
): void {
  if (
    !Number.isInteger(characterCount) ||
    characterCount < 1 ||
    characterCount > 128 ||
    keystrokes.length !== characterCount
  ) {
    throw new Error('Invalid physical replacement')
  }
}

const windowsUnicodeScript = String.raw`
using System;
using System.Runtime.InteropServices;
public static class CureVoicerUnicodeInput {
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint threadId);
  const uint INPUT_KEYBOARD = 1; const uint KEYEVENTF_KEYUP = 2; const uint KEYEVENTF_UNICODE = 4;
  static void Key(ushort virtualKey) {
    var down = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = virtualKey } } };
    var up = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = virtualKey, dwFlags = KEYEVENTF_KEYUP } } };
    var inputs = new INPUT[] { down, up };
    if (SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT))) != 2) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }
  public static void Type(string value) {
    foreach (char character in value) {
      var down = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wScan = character, dwFlags = KEYEVENTF_UNICODE } } };
      var up = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wScan = character, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } } };
      var inputs = new INPUT[] { down, up };
      if (SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT))) != 2) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
  }
  public static void Replace(int count, string value) {
    for (int index = 0; index < count; index++) Key(0x08);
    Type(value);
  }
  public static string Layout() {
    uint threadId = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    int language = unchecked((int)GetKeyboardLayout(threadId).ToInt64()) & 0xffff;
    if (language == 0x0419) return "ru";
    if (language == 0x0409) return "en";
    return "unknown";
  }
}`

async function runWindowsUnicodeInput(text: string, signal?: AbortSignal): Promise<void> {
  const command = [
    `$source=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(windowsUnicodeScript).toString('base64')}'))`,
    '$value=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0]))',
    'Add-Type -TypeDefinition $source',
    '[CureVoicerUnicodeInput]::Type($value)'
  ].join(';')
  await execFileAsync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      command,
      encodeText(text)
    ],
    { windowsHide: true, timeout: 15_000, signal }
  )
}

async function runWindowsTextReplacement(characterCount: number, text: string): Promise<void> {
  const command = windowsBridgeCommand(
    '$value=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[1])); [CureVoicerUnicodeInput]::Replace([int]$args[0], $value)'
  )
  await execFileAsync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command, String(characterCount), encodeText(text)],
    { windowsHide: true, timeout: 5_000 }
  )
}

async function getWindowsKeyboardLayout(): Promise<SupportedKeyboardLayout | 'unknown'> {
  const command = windowsBridgeCommand('[CureVoicerUnicodeInput]::Layout()')
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
    { windowsHide: true, timeout: 3_000 }
  )
  const layout = stdout.trim()
  return layout === 'en' || layout === 'ru' ? layout : 'unknown'
}

function windowsBridgeCommand(action: string): string {
  return [
    `$source=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(windowsUnicodeScript).toString('base64')}'))`,
    'Add-Type -TypeDefinition $source',
    action
  ].join(';')
}

export function resolveMacInputBinary(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin', 'cure-voicer-input')
  return path.join(app.getAppPath(), 'native', 'macos-asr', '.build', 'release', 'cure-voicer-input')
}

function encodeText(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

async function fileExists(filePath: string): Promise<boolean> {
  return access(filePath).then(
    () => true,
    () => false
  )
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Insertion operation was cancelled')
}

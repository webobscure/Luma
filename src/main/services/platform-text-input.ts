import { app, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { uIOhook, UiohookKey } from 'uiohook-napi'
import type { PlatformTextInputPort } from '../../modules/insertion/ports'
import type { ActiveApplicationContext } from '../../shared/types/insertion'
import {
  createPhysicalTypingPlan,
  type PhysicalKeyStroke,
  type SupportedKeyboardLayout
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
import { MacInputHelperClient } from './mac-input-helper-client'
import { replaceWithMacPhysicalKeyboard } from './mac-physical-keyboard'
import { switchMacKeyboardLayoutOnce } from './mac-keyboard-layout-switch'

const execFileAsync = promisify(execFile)

export interface PhysicalKeyEmitter {
  keyTap(keycode: number, modifiers?: number[]): void
}

export class PlatformTextInputService implements PlatformTextInputPort {
  private readonly macInputClient: MacInputHelperClient | null

  constructor(
    private readonly macInputBinary = resolveMacInputBinary(),
    private readonly physicalKeyEmitter: PhysicalKeyEmitter = uIOhook
  ) {
    this.macInputClient = process.platform === 'darwin'
      ? new MacInputHelperClient(macInputBinary)
      : null
  }

  async getKeyboardContext(): Promise<ActiveApplicationContext> {
    if (!this.macInputClient) throw new Error('Native keyboard context is unavailable')
    return this.macInputClient.getKeyboardContext()
  }
  async isPhysicalKeyDown(keycode: number): Promise<boolean | undefined> {
    if (process.platform !== 'darwin' || !this.macInputClient) return undefined
    return this.macInputClient.isPhysicalKeyDown(keycode)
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
      await switchMacKeyboardLayoutOnce(this.macInputClient, async () => {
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
    replacement: string,
    keystrokes: readonly PhysicalKeyStroke[],
    targetLayout: SupportedKeyboardLayout,
    expectedProcessId?: number
  ): Promise<void> {
    validatePhysicalReplacement(characterCount, replacement, keystrokes)
    if (process.platform !== 'darwin') {
      throw new Error('Native keyboard correction is unsupported on this platform')
    }
    const typingPlan = createPhysicalTypingPlan(replacement)
    if (!typingPlan || typingPlan.length !== characterCount) {
      throw new Error('Corrected text cannot be emitted with physical keys')
    }

    // Layout selection does not require Accessibility. Do it before deletion,
    // then verify focus once more so a failed selection or app switch cannot
    // destroy the user's original text.
    await replaceWithMacPhysicalKeyboard(
      characterCount,
      typingPlan,
      targetLayout,
      {
        ensureLayout: (layout) => this.ensureKeyboardLayout(layout),
        assertTarget: () => this.assertMacFrontmostProcess(expectedProcessId),
        emitKey: (keycode, shiftKey) => {
          this.physicalKeyEmitter.keyTap(
            keycode,
            shiftKey ? [UiohookKey.Shift] : undefined
          )
        }
      }
    )
  }

  private async assertMacFrontmostProcess(expectedProcessId?: number): Promise<void> {
    if (!expectedProcessId) return
    const parsed = await this.getKeyboardContext()
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Reflect.get(parsed, 'processId') !== expectedProcessId
    ) {
      throw new Error('Active application changed before keyboard correction')
    }
  }
}

function validatePhysicalReplacement(
  characterCount: number,
  replacement: string,
  keystrokes: readonly PhysicalKeyStroke[]
): void {
  if (
    !Number.isInteger(characterCount) ||
    characterCount < 1 ||
    characterCount > 128 ||
    Array.from(replacement).length !== characterCount ||
    keystrokes.length !== characterCount
  ) {
    throw new Error('Invalid keyboard correction replacement')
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

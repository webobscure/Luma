# Luma

Local-first desktop dictation for macOS and Windows.

## Current milestone

The application currently provides:

- a Tauri + Rust background host on macOS and an isolated Electron host on Windows;
- tray/menu-bar operation and a global recording shortcut;
- a configurable global shortcut for switching the active keyboard layout;
- a focus-safe floating recording pill with working finish/cancel actions;
- a draggable recording pill with saved position and left/center/right presets;
- microphone capture with a live level meter;
- conversion to mono 16 kHz PCM WAV;
- optional local recording storage (disabled by default for new profiles);
- local Parakeet TDT 0.6B V3 recognition on Apple Silicon through FluidAudio/Core ML;
- local Parakeet TDT 0.6B V3 INT8 recognition on Windows x64 through sherpa-onnx;
- direct Unicode insertion without the clipboard, with accessibility,
  transactional clipboard and internal-editor fallbacks.
- three product modes: dictation only, dictation plus keyboard-layout
  correction, or keyboard-layout correction without microphone features;
- conservative local correction of high-confidence Russian/English layout
  mistakes such as `Ghbdtn` → `Привет`; correction switches to the detected
  target layout, replaces the bounded fragment with process-targeted Unicode
  without the clipboard, and leaves that layout active for continued typing.
  **Settings → Exceptions** can apply the
  feature everywhere except a list, or only in explicitly selected apps.
  The same page includes a persistent Russian/English abbreviation dictionary
  with built-in and custom entries (case-insensitive). Hyphen-prefixed tokens
  such as `-B`, `-W`, and `-BW` are always left untouched by automatic correction.
  NotProton games (both `com.notproton.launcher.<id>` and
  `com.notproton.game.<id>`) and games under Steam's `steamapps/common` folders
  are automatically protected from layout correction and Luma's layout-switch
  shortcuts, including modifier-only and pending-word gestures. Foreground
  identity is rechecked before a layout action; returning to a normal app
  resumes correction without disabling the feature globally.
  Manual layout conversion remains available outside games. The selection-transform shortcut
  is unassigned by default to leave Ctrl/Cmd+Shift+R available for browser reload;
  the previous default is removed when existing settings are migrated.

Audio and transcription stay on the device. The platform-specific runtime downloads
the Parakeet model once on the first run and keeps it in its local model cache.

## Development prerequisites

- Node.js 24;
- npm;
- stable Rust and CMake for the macOS host;
- Xcode 16 / Swift 6 on macOS when building the FluidAudio helper;
- Windows 11 x64 for producing and validating Windows installers.

## Install and run

```bash
npm install
npm run build:macos-asr
npm run dev
```

Windows development does not use the Swift build step:

```bash
npm install
npm run dev
```

## Quality checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:smoke
npm run test:e2e
npm run test:macos-keyboard
```

Run all non-GUI checks:

```bash
npm run check
```

## Install as a normal desktop application

On macOS Apple Silicon, create the installer and open the generated DMG:

```bash
npm ci
npm run pack:mac
open release
```

Open the newly built `Luma-<version>-macos-arm64.dmg`, drag **Luma** into **Applications**, launch it from Applications, and
complete the microphone and Accessibility prompts. Do not run the unpacked app
from the repository for everyday use: macOS permissions and update identity are
tied to the installed application bundle.

On Windows x64, download and run the `*-setup.exe` asset from GitHub Releases.
The NSIS installation is the normal, auto-updatable edition. The portable EXE is
intended for temporary testing and should be updated manually.

Signed installed builds check the public
[GitHub Releases page](https://github.com/webobscure/curekey/releases) at
startup and every six hours. The update downloads in the background; when it is
ready, choose **Restart and install** under **Settings → Clipboard & data**, or
use **Install update…** in the tray menu. Development and unsigned local builds
open GitHub Releases for manual download instead of trusting an unsigned update.

## Packaging

Build an unsigned macOS Apple Silicon DMG and ZIP:

```bash
npm run pack:mac
```

The artifacts are written to `release/` as
`Luma-<version>-macos-arm64.dmg` and `.zip`. This command rebuilds the
app icon, tray icons, both Swift helpers and the native Tauri production bundle.
An unsigned local build is suitable for testing on the same Mac; distribution
without Gatekeeper warnings requires the Developer ID and notarization
credentials described below.

Tagged releases use the single `.github/workflows/release.yml` workflow. It
publishes nothing until signed macOS and Windows builds, smoke tests and updater
metadata have all succeeded. Required signing secret names, the release command
and fail-closed verification steps are documented in
[`docs/releasing.md`](docs/releasing.md),
[`docs/platform-macos.md`](docs/platform-macos.md) and
[`docs/platform-windows.md`](docs/platform-windows.md).

Build Windows x64 portable and NSIS packages on Windows:

```bash
npm run pack:win
```

Build Windows artifacts separately when needed:

```bash
npm run pack:win:portable
npm run pack:win:nsis
```

The same build is available through the `Windows x64 beta` GitHub Actions
workflow. See [docs/WINDOWS_BETA.md](docs/WINDOWS_BETA.md) for tester setup and
the QA checklist.

The default activation mode is hold-to-talk: hold right Option on macOS or right
Ctrl on Windows, speak, and release to transcribe and insert. Toggle mode with
`CommandOrControl+Shift+Space` is available in settings.

The initial setup and **Settings → General** let the user choose which product
capabilities are active. Existing installations migrate to dictation-only, so
global normal-typing observation is never enabled implicitly. Keyboard modes
keep only the current physical-key sequence in memory, do not log it, and skip
fields that the platform reports as protected.

On macOS, global hotkeys and external insertion require **System Settings →
Privacy & Security → Accessibility** access for Luma. Direct insertion
runs in the native Rust host, selects the required input source and has safe fallbacks.
The layout-switch action directly selects the other Russian/English input
source and can be assigned its own chord under **Keyboard shortcuts**.
Modifier-only `Shift+Option` (`Shift+Alt` on Windows) is supported through the
global input hook even though Electron's regular shortcut API does not accept it.
The **Fix layout of word or selection** action defaults to
`CommandOrControl+Shift+L`. Without a selection it flips the unfinished word to
the other layout; with a selection it converts and replaces the selected text.
The target Russian or English layout remains active after the operation.
The action also accepts a single side-specific modifier such as `LeftOption` or
`RightOption`: tap it to correct text. When the same modifier is assigned to
hold-to-talk, a short tap corrects text while holding it starts dictation.
Preset dictation has no default global shortcut, so common editor actions such
as `Cmd+Shift+P` / `Ctrl+Shift+P` remain available. It can be assigned manually
under **Keyboard shortcuts**.

The orb can be moved by holding the left mouse button over it. Presets are
available under **Settings → Dictation**; a manually dragged position is saved
and restored on the next launch.

Right-click the orb to open its context menu. From there you can open settings,
hide the orb until the next dictation hotkey, or quit Luma.

## Architecture

- `src/main` — Electron lifecycle, tray, permissions, recording persistence, ASR and paste orchestration.
- `native/macos-asr` — persistent Swift/FluidAudio Parakeet V3 helper.
- `src/preload` — the narrow renderer-to-main IPC bridge.
- `src/renderer` — Liquid-style settings, the transparent voice overlay, and Web Audio capture.
- `src/shared` — cross-process contracts.
- `tests` — audio pipeline unit tests.

The application is being migrated incrementally to domain modules, React views,
runtime-validated IPC and provider-based insertion. See:

- [current-state audit](docs/current-state-audit.md);
- [rewrite plan](docs/rewrite-plan.md);
- [architecture](docs/architecture.md);
- [security](docs/security.md);
- [testing](docs/testing.md);
- [text insertion](docs/text-insertion.md);
- [clipboard safety](docs/clipboard-safety.md);
- [macOS platform notes](docs/platform-macos.md);
- [Windows platform notes](docs/platform-windows.md).
- [adding an integration](docs/adding-integration.md);
- [adding a voice command](docs/adding-voice-command.md);
- [adding a transcription provider](docs/adding-transcription-provider.md).
- [signed update policy](docs/update-policy.md).

ASR adapters:

- macOS Apple Silicon: implemented with FluidAudio/Core ML and Parakeet TDT 0.6B V3.
- Windows x64: implemented in an isolated Electron utility process with
  sherpa-onnx and the SHA-256-verified ONNX Parakeet INT8 model.

## Native macOS host

macOS builds now use Tauri + Rust. Recording, hotkeys and recognition remain
operational while the settings window is hidden. Session-scoped cancellation
prevents old audio or transcripts from entering the next recording.

```bash
npm run test:rust
npm run pack:tauri:mac
npm run test:tauri:lifecycle
```

`pack:mac` produces the app, DMG and ZIP; `pack:mac:electron` retains the fallback
build. The native app uses the existing profile and creates a SQLite backup
before the first migration. Windows continues to use Electron.

See [architecture and verification](docs/architecture/tauri-rust.md) and
[measurements](performance/README.md).

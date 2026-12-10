# Luma desktop architecture

macOS uses Tauri 2 and a Rust background host. The React settings and editor
remain shared with the Windows Electron application. macOS ships no Electron,
Node runtime, Node native modules or hidden Electron process.

## Ownership

- Rust owns microphone capture (CPAL/Core Audio), resampling, recording sessions,
  cancellation, global input, keyboard buffers, insertion, SQLite, tray,
  autostart, clipboard transactions and local model supervision.
- Swift/FluidAudio 0.15.5 retains Parakeet TDT 0.6B V3 on Core ML. Rewriting the
  recognizer would change accuracy without improving the measured bottleneck.
- A small persistent Swift helper reads NSWorkspace/Carbon input-source state
  and pasteboard formats. It does not own recording or the global event tap.
- Optional Qwen3.5-0.8B Q8_0 runs through llama.cpp/Metal in a supervised Rust
  worker. Requests are serialized, bounded and isolated from cancelled work.
- Shared TypeScript text rules are compiled into a pure ECMAScript bundle and
  executed by bounded QuickJS inside Rust. This preserves vocabulary, developer
  terms, transformations, command matching and integration rules exactly without
  requiring a WebView or Node to process a transcript.

## Recording lifecycle

The host owns a unique session ID and cancellation token. Start, stop and cancel
work while the settings window is hidden. Stop during microphone initialization
is remembered and executed once capture becomes ready. Repeated stop/checkmark
requests coalesce. Cancel immediately detaches the session and closes its capture;
late completion cannot publish, insert or enter history for another session.

The floating pill sends finish/cancel directly to Rust. Cancel remains available
while recognizing. The UI observes monotonically numbered snapshots; it never
controls native audio through a background WebView callback. Held-key release has
an independent path around queued context probes, plus a physical-key watchdog.
Mouse clicks and consumed modifier chords cannot prevent release from stopping.

A helper request takes ownership of its child process before writing. Dropping a
request future, including an outer timeout, kills the uncertain pipe. Subsequent
requests start a new worker rather than consuming an old response.

## Keyboard and insertion

The Rust layout detector uses a generated shared corpus and more than 8,000 parity
cases against the TypeScript implementation. User exceptions and built-in Russian
and English abbreviations remain intact. Dash-prefixed flags survive Shift,
Backspace and pauses. The default Ctrl/Cmd+Shift+R binding stays empty.

The native event tap consumes only configured ordinary shortcuts. Modifier
shortcuts remain observable by the foreground application. NotProton numeric
launcher/game identifiers, NotProton runner paths and Steam game paths pause
layout actions. Unknown/secure contexts fail closed; queued changes recheck PID
and game identity immediately before switching input source. Automatic word
replacement validates the focused editable control and caret without writing AX
selection attributes. Tagged Backspace and Unicode events replace the word after
rechecking focus, process, secure context and input revision. This avoids editors
that report successful AX writes while leaving the original word selected. Key
releases do not invalidate a pending edit. Explicit insertion falls back to the editor when it cannot complete
safely. Clipboard paste snapshots all bounded formats, compares change counts
before writing and restores only if the user has not copied something else.
Clipboard history is opt-in and shares sensitive-text filtering.

## Profile and packaging

The production identifier remains `com.curevoicer.desktop`; the profile is
`~/Library/Application Support/cure-voicer`. Before the first Rust profile open,
an online SQLite snapshot includes committed WAL pages. Existing preferences,
vocabulary, layout exceptions, templates, history and models stay in place.
Legacy WebRTC microphone IDs that cannot match a native device return to the
system microphone. The selected native microphone can then be changed normally.

`npm run dev` selects Tauri on macOS and Electron on Windows. `pack:mac` produces
the native app, DMG and ZIP. `pack:mac:electron` retains the fallback build.
Windows remains on Electron until its native input/recognition adapters are
ported and verified. Local ad-hoc builds do not offer automatic update install;
release links and diagnostics remain available. The hardened-runtime signature
explicitly includes the audio-input entitlement; packaged signature checks reject
a build without it. Permission status is verified from the launched application,
since a CLI child can inherit the calling app’s permissions. Developer ID signing and
notarization use Tauri's signing flow in CI.

## Verification

- `npm run check`: shared TypeScript contracts, lint, unit tests and legacy build.
- `npm run test:e2e`: legacy UI and recording lifecycle regression coverage.
- `npm run test:rust`: core parity, storage, cancellation and resampler tests.
- `npm run test:tauri:lifecycle`: packaged UI + real pill IPC with isolated fake
  capture/ASR; cancellation during start/capture/recognition, duplicate finish,
  stale cancellation and held release after modifiers/mouse.
- `npm run test:tauri:smoke`: local synthetic speech fixture through real Core ML
  and binary IPC. Generate fixtures with `scripts/performance/create-fixtures.mjs`.

Test-only workers require both an explicit smoke configuration and a separate
profile. Smoke runs never install global input observers or enable autostart.

The initial matched-host study measured about 48% less idle RSS and 31% less RSS
after ASR for Tauri. Warm recognition latency was essentially unchanged. Those
figures describe the matched laboratory builds, not a claim that rewriting the
host improves recognition accuracy. Reports and methodology are in `performance/`.

References: [Tauri Rust commands](https://v2.tauri.app/develop/calling-rust/),
[Tauri tray](https://v2.tauri.app/learn/system-tray/),
[Tauri autostart](https://v2.tauri.app/plugin/autostart/),
[Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/).

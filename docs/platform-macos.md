# macOS platform notes

Local transcription uses the existing FluidAudio/Parakeet helper. Direct text
input and active-field inspection use the separate `cure-voicer-input` Swift
executable in the same Swift package.

Required permissions:

- Microphone for renderer audio capture.
- Accessibility for global hold-key input, Unicode events, focused-element
  inspection and accessibility insertion.

The input helper accepts fixed commands plus bounded counts and base64 UTF-8
data. Keyboard layout detection does not require the helper to receive a second
Accessibility grant. The parent Electron process inspects the focused element
through its granted System Events channel and explicitly skips
`AXSecureTextField`; a signed helper context probe is retained as a fallback.
The probe reports only application identity, PID, focused-window title and the
secure-field boolean; it does not read field contents. Window titles are used
for in-memory integration matching and are not included in diagnostics or logs.

Keyboard correction keeps `cure-voicer-input serve` alive behind a bounded
JSON-lines protocol. A single native request selects the detected Russian or
English input source with Carbon `TISSelectInputSource`, removes the bounded
recent fragment with process-targeted `CGEvent` Backspaces, and writes the
validated replacement as process-targeted Unicode. It does not select text or
touch the clipboard, preserves valid English prefixes in mixed phrases, and the
corrected layout remains active for subsequent typing. The helper verifies that the
foreground process still matches the one captured when typing began before it
posts any replacement events. Responses are schema-validated by
the Electron main process, requests have timeouts, and no typed text is written
to logs. A bounded one-shot Unicode command remains a compatibility fallback for
an outdated or unavailable persistent helper.

Global physical-key observation uses the same bundled helper in `monitor`
mode instead of running `uiohook`'s macOS event tap inside Electron. Its native
callback always returns the original event and writes only key codes and
modifier flags to a non-blocking pipe; it never sends the typed text. This
isolates Electron stalls from macOS input delivery. A full pipe may drop an
observation but cannot delay the user's keyboard or mouse. The parent validates
every protocol line, restarts a failed monitor with bounded backoff and stops
after repeated failures.

The helper reports typed error codes. Compatibility fallback is allowed only
when the helper did not start or rejects Accessibility/layout selection before
posting an event. Timeouts, target-process changes and failures that could occur
after deletion begins never retry, preventing double deletion. Users can scope
keyboard correction from **Settings → Exceptions** by application name, bundle
ID or executable path; protected fields remain excluded regardless of scope.

The correction decision uses an 8 ms event-settle window after a separator.
If the next word starts first, the timer is cancelled and both words stay in a
single bounded buffer, preventing replacement from racing a fast typist. The
300 ms unfinished-word window remains longer so
ordinary pauses inside a word do not cause partial replacements. The persistent
input helper is prewarmed at startup; bounded Backspace events use a 1 ms
spacing and the replacement is emitted in Unicode chunks. Language
selection itself uses deterministic keyboard mapping, dictionaries and
character n-grams; no LLM is placed on this latency-sensitive path.
The bundled general vocabulary contains balanced high-frequency Russian and
English sets. Both sets are evaluated before replacement so broader Russian
coverage does not cause valid common English input to be rewritten.
Developer vocabulary is maintained separately from general language words and
covers common Node.js package scripts plus Laravel, Yii, React and Vue CLI/API
terms. This allows phrases such as `тзь кгт вум` and `тзь кгт вшые` to be
corrected locally to `npm run dev` and `npm run dist` without inference latency.

The configurable `keyboard.switch-layout` action reads the active Russian or
English source and selects the other source directly through the persistent
native helper. It does not require the macOS “next input source” shortcut to be
enabled. An older development helper falls back to the configured macOS symbolic
shortcut without changing preferences or input state.
The helper resolves and caches enabled input sources during background prewarm;
`toggle-layout` considers only enabled, select-capable keyboard sources. This
excludes English-language services such as Character Palette and PressAndHold
that Carbon can accept without changing the typing layout. The helper polls for
the actual target source before acknowledging each request, so a successful
response means the system layout really changed.

`Shift+Option` is a modifier-only shortcut and therefore cannot be registered
with Electron `globalShortcut`. It is captured and executed by the native
global input monitor used for hold-to-talk and keyboard correction, with a latch
that permits only one layout change per press. Accessibility permission is
required. The hook tracks physically pressed modifiers instead of relying on
event flags that macOS may update out of order. Once modifiers form a chord,
their releases are consumed so `Option` cannot also trigger the separate manual
correction action. Synthetic layout-switch events are ignored while the system
chord is being emitted, preventing recursion.

Manual layout correction is registered as
`keyboard.correct-selection-or-word` (`Command+Shift+L` by default). The
unfinished-word path uses the in-memory physical-key buffer and never reads the
clipboard. If the user selected text, the cross-platform selection service uses
a unique clipboard ownership probe, restores all previous formats only while it
still owns the temporary value, and refuses to reuse stale clipboard content
when Copy produced no selection. It polls the result in 8 ms steps instead of
using a fixed delay. The destination layout remains selected.
The shortcut capture also accepts a single `LeftOption` or `RightOption` on key
release. A modifier tap is cancelled when another key or the mouse is used. If
the chosen modifier is also the hold-to-talk key, release before 220 ms invokes
correction; holding beyond that threshold starts dictation and release stops it.
The single-modifier gesture is intentionally limited to a buffered unfinished
word. The word remains available until a real input, navigation, mouse or
application-context action invalidates it; it no longer expires based on how
quickly the user presses Option. If no such word exists the gesture is a no-op
and never enters selected-text Copy, clipboard or replacement flows.

Build both helpers with `npm run build:macos-asr`. The build script accepts
`CURE_VOICER_MACOS_SDK=/path/to/MacOSX.sdk` and retries versioned Command Line
Tools SDKs when the default compiler/SDK pair is mismatched. Packaged builds put
both executables under `Contents/Resources/bin`.

Release builds require a Developer ID Application certificate and notarization.
The repository supplies hardened-runtime entitlements, microphone and Apple
Events usage descriptions; CI/release credentials must provide signing identity
and Apple notarization credentials. Unsigned local DMGs are development artifacts
and must not be offered through automatic update.

The `afterSign` hook notarizes the signed `.app` with `notarytool`, staples the
ticket, validates it, and only then lets electron-builder create the DMG and ZIP.
Local builds skip the hook when credentials are absent. Tagged CI releases fail
closed unless all signing secrets are present:

- `MACOS_CSC_LINK`: base64/P12 Developer ID Application certificate accepted by electron-builder;
- `MACOS_CSC_KEY_PASSWORD`: certificate password;
- `APPLE_API_KEY_P8`: App Store Connect API private-key contents;
- `APPLE_API_KEY_ID`: API key ID;
- `APPLE_API_ISSUER`: API issuer ID.

The tagged `release.yml` workflow verifies `codesign`, Gatekeeper assessment and
the stapled ticket before uploading artifacts. It also publishes the ZIP and
`latest-mac.yml` required by electron-updater; the DMG alone is not a valid
automatic-update feed. These checks cannot be completed locally without the
project owner's Apple Developer credentials.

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
JSON-lines protocol for layout detection and Carbon `TISSelectInputSource`.
Text replacement itself no longer depends on the helper having a separate
Accessibility identity. The trusted Curekey main process validates the
foreground PID, emits bounded physical Backspaces, and replays a prevalidated
RU/EN physical-key plan. Mixed-language replacements switch layout only at run
boundaries and finish in the detected target layout. This path does not select
text or touch the clipboard, and it runs every fallible layout/focus check before
the first deletion. No typed text is written to logs.

Global physical-key observation uses the same bundled helper in passive
`monitor` mode instead of running `uiohook`'s macOS event tap inside Electron.
Its native callback cannot alter events, always returns the original event and writes only key codes and
modifier flags to a non-blocking pipe; it never sends the typed text. This
isolates Electron stalls from macOS input delivery. A full pipe may drop an
observation but cannot delay the user's keyboard or mouse. The parent validates
every protocol line, restarts a failed monitor with bounded backoff and stops
after repeated failures.

The helper reports typed error codes for its request protocol. Timeouts and
target-process changes fail before deletion, and replacement is never retried
after key emission begins, preventing double deletion. Users can scope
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
enabled. A toggle is deliberately never retried after the native client accepts
the request: a delayed acknowledgement may arrive after the source changed, and
a fallback toggle would immediately change it back. The macOS symbolic shortcut
is used only when no native client exists.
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

An ad-hoc signed beta has a different code hash after every rebuild. macOS can
therefore invalidate previously granted Microphone and Accessibility entries
after an update even though the bundle identifier and installation path did not
change. Curekey detects a denied microphone on the next explicit dictation
attempt, shows a specific error and opens the Microphone privacy pane. Stable
permission identity across updates requires a Developer ID signed release.

## Startup, permissions and the Safe Storage Keychain item

Startup order is load-bearing. Global input is registered before the first
Chromium session or `BrowserWindow` is created, because Chromium initialises its
`OSCrypt` key from the login Keychain on that first touch, and on macOS that call
blocks the Electron main thread until the user answers. An ad-hoc signed bundle
makes that prompt likely: the Keychain ACL for the `cure-voicer Safe Storage`
item can only pin raw code hashes when there is no Developer ID designated
requirement, so every rebuild produces a hash the ACL does not list. Registering
shortcuts, the keyboard hook and layout switching first keeps those features
alive while the prompt is pending. `logStartupStage` records each step with the
elapsed milliseconds; the stage that never appears is the one that blocked.

The prompt itself cannot be removed without stable signing. It appears once per
new code hash and, once the user allows it, does not return for that build.
Answering "Always Allow" appends the new hash to the ACL, which is why a
long-lived beta profile accumulates several entries. Never work around this by
disabling `safeStorage`, by `--use-mock-keychain`, or by deleting the user's
Keychain item.

`ProtectedStorageManager` owns every `safeStorage` call. It probes availability
at most once per session and records refusals, so a denied Keychain cannot turn
into a prompt loop, and it converts a failed decrypt into
`ProtectedStorageDecryptError`. `readProtectedSecret` treats an undecryptable
value as absent and leaves the stored bytes untouched, so a value written by an
older or differently signed build can still be recovered later rather than being
silently overwritten.

`AXIsProcessTrusted` returns a false negative for a short while after launch even
when Accessibility is granted. A single negative answer must therefore never
trigger the system dialog. `AccessibilityPermissionService` keeps status checks
silent, shows the dialog at most once per session and only from an explicit user
action, and otherwise polls quietly until the permission appears or is no longer
needed. The renderer refreshes permission state on window focus through the same
non-prompting path.

If the app exits abnormally, the Chromium `SingletonLock` in the user data
directory can survive. Chromium usually breaks a stale lock on the next launch,
but not deterministically; when it does not, `requestSingleInstanceLock` returns
false and the process exits with no window and no tray. That case is logged.
Removing `SingletonLock` from the user data directory recovers it.

## Input-source state in the persistent helper

`cure-voicer-input serve` is long-lived and blocks on stdin between requests.
Carbon refreshes its cached "current keyboard input source" only while a process
pumps its run loop, so without draining pending notifications the helper keeps
reporting whichever layout was active when it started. Every layout decision then
runs against stale state: `toggle-layout` picks the wrong target, `ensure-layout`
believes it is already done, and automatic correction compares the typed word
against the wrong layout and silently declines. `currentKeyboardLayout()` drains
already-signalled run-loop sources before reading, which keeps the answer
current without ever blocking.

The helper's context commands are also the source of truth for whether a field
may be edited. Swift's `JSONEncoder` omits nil optionals rather than emitting
null, and `keyboard-context` never reports a window title, so the parsing schema
must accept absent keys. A schema that required them rejected every response,
which the correction service could only interpret as "focus unknown" and fail
closed — disabling correction entirely while looking like a permission problem.
`isSecureField` stays mandatory: a response without it is still rejected.

## Deciding which layout a word belongs to

A typed word is judged by three things in order: the dictionaries in
`common-language-words.ts` and `technical-dictionary.ts`, the character-trigram
tables in `trigrams-ru.json` and `trigrams-en.json`, and a margin that scales
with word length. A dictionary hit on the typed form settles the question and
no conversion happens.

The trigram tables carry an average log-probability per three-character
sequence, padded with spaces so word beginnings and endings count. A natural
word scores near -7 and a wrong-layout token near -12, which is what lets the
correction work for words no dictionary lists — `разработчик`,
`взаимодействие` and the like are recovered on statistics alone.

`scripts/build-trigram-tables.mjs` regenerates the tables from any corpus in
the Leipzig Corpora Collection sentence format. Only relative letter-sequence
frequencies are stored; no corpus text is copied into the repository.

Punctuation-position keys are Russian letters, so a token can convert whole
(`djj,ot.` to `вообщею`) or as a word plus its punctuation (`вообще.`). The
second reading wins whenever dropping the final key leaves a word the
dictionary knows, because that is the only case where the mark was deliberate.

## Key tables come from the user's own layouts

Conversion between layouts assumed a US keyboard paired with ЙЦУКЕН. Anyone on
Russian — PC, ABC-QWERTZ, Dvorak or a non-US Latin layout types keys that carry
different letters, so every conversion built from that assumption was wrong for
them.

The helper's `keymap` command asks `UCKeyTranslate` what each key really
produces under the installed Russian and English input sources, and the main
process installs the answer at startup. The built-in table remains the fallback
and is kept whenever the helper is unavailable or returns fewer than twenty
keys shared by both layouts — a partially applied table would silently corrupt
words, so it is rejected outright rather than merged.

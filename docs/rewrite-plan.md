# Cure Voicer rewrite plan

This document is the migration ledger. It must be updated after every stage.
Existing working features remain in place until their replacement has passing
tests and has been exercised in the application.

## Architecture principles

1. The main process owns application and dictation state.
2. Renderers are untrusted views. They request typed commands and subscribe to
   sanitized snapshots; they never receive raw Node/Electron primitives.
3. Business modules depend on interfaces, not Electron or a specific OS.
4. Platform code implements those interfaces under `src/platform`.
5. All IPC and persisted inputs receive runtime schema validation.
6. Text insertion is a policy-driven provider chain. Clipboard is a fallback,
   not the default transport.
7. Sensitive text, clipboard data, audio and secrets never enter diagnostics.
8. Every long-running operation has an ID, cancellation signal and explicit
   state transition.

## Target structure

```text
src/
  main/
    app/                 # composition root and lifecycle
    ipc/                 # validated channel registration
    security/            # navigation, URL, secret and permission policies
    services/            # Electron-facing application services
    shortcuts/           # action-based shortcut registry
    windows/             # hardened BrowserWindow factories
  preload/               # capability-scoped bridges
  renderer/
    app/                  # React roots, routes and providers
    components/           # reusable presentation components
    features/             # UI adapters/hooks by feature
    pages/                # top-level product pages
    stores/               # renderer view state only
  shared/
    contracts/            # transport DTOs and channel definitions
    types/                # domain types safe in every process
    validation/           # Zod schemas and decoders
  platform/
    macos/                # Accessibility, active app, input and clipboard adapters
    windows/              # Win32 input, active window and integrity adapters
  modules/
    dictation/            # state machine and use cases
    transcription/        # provider registry/adapters
    transformations/      # text pipeline and presets
    insertion/            # provider registry and fallback policy
    clipboard/            # transactional clipboard abstraction
    commands/             # voice command registry/parser
    integrations/         # active-app policies
    history/              # repositories and retention
    settings/             # schema, migration and repositories
    diagnostics/          # redacted structured events/reports
```

## Compatibility strategy

- The current entry point remains operational during stages 1–3.
- New domain modules are framework-free and are tested before they are composed.
- Existing ASR engines are wrapped as `SpeechRecognitionProvider` instances;
  their model/runtime implementation is not rewritten initially.
- The current renderer is replaced page-by-page after the React shell can display
  state from the compatibility API.
- `settings.json` remains the source of truth until the database importer and
  migration tests are complete.
- The legacy inserter remains available only as an explicit last-resort adapter
  during stage 3, then is removed after provider parity.

## Stage 1 — foundation and safe shell

Status: **completed on 2026-07-23**

- [x] Audit repository and document current state.
- [x] Define target module boundaries and migration strategy.
- [x] Add React/ReactDOM feature root without removing the working renderer or overlay.
- [x] Add Zod schemas for IPC envelopes, preferences and core commands.
- [x] Split overlay/settings capabilities and add a validated IPC handler foundation.
- [x] Add hardened renderer policy: deny navigation/window-open, validate dev URL,
      capability-scope preload access.
- [x] Add application composition root and move lifecycle registration out of `main/index.ts`.
- [x] Add versioned settings schema and compatibility migration interface.
- [x] Add structured redacted logger foundation.
- [x] Add Oxlint and scripts for `lint`, macOS build and exact README commands.
- [x] Add baseline IPC/security tests and Electron smoke-test harness.
- [x] Verify macOS smoke launch and review the Windows x64 CI/build configuration.

Exit criteria:

- A React diagnostics feature runs through electron-vite beside the preserved UI.
- The old dictation/ASR/insertion path remains wired during migration.
- The overlay preload is capability-scoped and privileged IPC checks renderer role.
- `typecheck`, `lint`, 40 unit tests, production build and macOS smoke test pass.

Windows packaging is defined and checked by `.github/workflows/windows-build.yml`;
the binary build itself still requires the Windows runner and is tracked as a
release validation task in stage 8.

## Stage 2 — dictation domain and transcription

Status: **completed on 2026-07-23**

- [x] Implement authoritative state machine with `idle`, `starting`, `recording`,
      `paused`, `processing`, `recognizing`, `editing`, `inserting`, `completed`,
      `error` and `cancelled` states.
- [x] Add event guards, operation IDs, cancellation and deterministic recovery.
- [x] Move microphone capture behind a renderer capture port with chunk/session
      protocol and bounded memory.
- [x] Add silence detection, automatic stop and pause/resume capture capability.
- [x] Define `SpeechRecognitionProvider` and provider registry.
- [x] Adapt FluidAudio and sherpa-onnx engines without changing model behaviour.
- [x] Add cloud/system/backend extension points and secure credential references.
- [x] Drive tray/overlay presentation from state-machine snapshots while retaining
      the compatibility renderer commands.
- [x] Add state-machine, cancellation, capture-session, silence and
      provider-selection tests.

Exit criteria: existing local dictation works through the new state machine on
macOS and Windows, including cancellation and actionable errors.

The existing native ASR API cannot interrupt an inference already executing.
Cancellation is nevertheless immediate in the UI and prevents correction,
history and insertion after the native call returns. Cooperative native-worker
cancellation remains a stage 8 hardening task.

## Stage 3 — insertion and clipboard safety

Status: **completed on 2026-07-23**

- [x] Add `InsertionMode`, context/result/error types and
      `TextInsertionProvider` interface.
- [x] Implement provider registry, support probes and deterministic fallback.
- [x] Implement macOS keyboard/accessibility adapters and native Swift helper.
- [x] Implement Windows Unicode input/active-window adapters.
- [x] Add clipboard-only and internal-editor providers.
- [x] Implement serialized safe clipboard transaction: all formats snapshot,
      ownership fingerprint, target wait, mutation detection and conditional
      restoration.
- [x] Capture active application before recording and revalidate before insert.
- [x] Block detected password/secure fields and blacklisted applications.
- [x] Add redacted insertion journal and diagnostics.
- [x] Add simulated Punto/clipboard-manager race, user-copy, double-insert,
      focus-change,
      Unicode/emoji/newline and UAC failure tests.

Exit criteria: default insertion does not modify the clipboard; clipboard fallback
never overwrites newer user/third-party data.

The macOS helper was compiled and its active-application JSON contract was
exercised locally. Windows Unicode/UIPI capability is unit-tested; the Windows
native runtimes, Electron shell and packaged application are exercised by CI.
A real elevated target still requires the manual release matrix in stage 8.
The Punto tests simulate its observable clipboard mutation; a release candidate
still requires the manual Punto matrix documented in `docs/testing.md`.

## Stage 4 — editor and transformations

Status: **completed on 2026-07-23**

- [x] Add an explicit-focus React result editor; automatic insertion continues
      without focusing Cure Voicer.
- [x] Add original/transformed/manual versions and undo/redo history.
- [x] Define `TextTransformation`, pipeline and transformation registry.
- [x] Implement deterministic cleanup transforms and local Qwen adapter.
- [x] Add presets: none, punctuation, spelling, filler/repeat removal, written
      style, shorten/expand, tones, list, email, message, specification, translate
      and custom instruction.
- [x] Add preview/compare/retry/find-replace/insert/copy controls.
- [x] Require explicit opt-in for every external provider; stage 4 registers only
      deterministic and local-model transformations.

The editor preserves the application captured at dictation start. Explicit
Insert reactivates that process, revalidates focus and uses the same provider
chain as automatic insertion. Failure returns to the editor without discarding
the edited text.

## Stage 5 — commands, selection and shortcuts

Status: **completed on 2026-07-23**

- [x] Define `VoiceCommand`, registry, editable aliases and enable/disable configuration.
- [x] Add conservative command-intent detection and dangerous-action confirmation.
- [x] Connect newline/paragraph/punctuation/edit/insert/copy/transform/settings/
      repeat/clear/note commands and undo.
- [x] Add selected-text acquisition/replacement with safe clipboard rollback and a
      global transformation shortcut.
- [x] Replace secondary shortcut globals with action IDs and persisted preset bindings.
- [x] Support a modifier-only `Shift+Option` / `Shift+Alt` layout-switch action
      through the platform keyboard hook with single-press latching.
- [x] Add manual correction of the pending word or selected text with a
      configurable action and stale-clipboard detection.
- [x] Accept a side-specific single modifier for manual correction and
      disambiguate tap-to-correct from hold-to-dictate.
- [x] Remove and migrate the conflicting default `Cmd/Ctrl+Shift+P` preset
      dictation shortcut while preserving explicit post-migration choices.
- [x] Add a persisted cross-platform action for switching the active keyboard layout.
- [x] Add command false-positive, confirmation, shortcut-conflict and selection
      failure tests.

The hold-to-talk hook remains a dedicated low-level input path because Electron's
global shortcut API has no key-up event. All other global actions now have stable
IDs and persisted bindings. Dangerous commands are executed only after a native
confirmation dialog; command phrases are exact-match by default and can be edited
or disabled in settings.

## Stage 6 — active application integrations

Status: **completed on 2026-07-23**

- [x] Define `ActiveApplicationContext`, `AppIntegration` and integration registry.
- [x] Implement platform active-window adapters and secure-field capability.
- [x] Add generic browser, messenger, mail, IDE and text-editor integrations.
- [x] Add initial profiles for Telegram, Slack, Discord, Teams, Mail, Outlook,
      Gmail, Notion, Obsidian, VS Code and JetBrains.
- [x] Add per-app insertion, transformation, shortcut and blacklist rules.
- [x] Disable prose formatting by default in IDE/code contexts.

Specific profiles precede generic browser/editor matching. User rules can match a
profile ID or literal application identity fragment and override insertion,
transformation and contextual shortcut behavior. A blocked rule routes text to
the internal editor instead of typing into the target. Secure fields remain a
separate non-overridable insertion safety check.

## Stage 7 — product data and settings

Status: **complete**

- [x] Add SQLite repositories and idempotent migrations from `settings.json`.
- [x] Add independent, opt-in history retention and deletion controls.
- [x] Add templates, pinned fragments and optional clipboard history.
- [x] Add sensitive-data heuristics, application exclusions and retention TTL.
- [x] Add import/export with schema validation and secret exclusion.
- [x] Complete system/light/dark theme handling, including live OS changes.
- [x] Complete Russian/English localization across every renderer surface.
- [x] Migrate onboarding to a feature-based React page and controller.
- [x] Migrate the remaining legacy settings panels to feature-based React pages.

SQLite is now the source of truth; the legacy JSON file is read only for a
one-time, idempotent import and is not deleted. Clipboard history never polls the
system clipboard: it records only explicit Cure Voicer copy results after opt-in,
applies retention on reads, and rejects credential/private-key/payment-card
patterns and excluded applications. Templates support pinning, search and
optional global insertion shortcuts.

The onboarding flow is now a React feature backed by a framework-independent
controller. It no longer mutates a parallel tree of imperative DOM elements.
The shared typed localization store covers onboarding, shell navigation and
shared product copy. Every feature page resolves Russian/English presentation
from the same typed locale source. Vocabulary and history use React pages backed by a shared
external data store, so dictation results can update them without DOM mutation.
The models page is also React-owned; ASR/Qwen status remains authoritative in
main and reaches the page through a presentation-only external store. Explicit
light/dark preferences override the OS correctly, while the system preference
tracks live color-scheme changes.

The General and Dictation panels are React-owned as well. Recording,
silence detection, microphone enumeration and native hold-key capture remain in
the renderer service and publish presentation state through a typed external
controller; React components do not call IPC directly. Sidebar navigation,
page headings and all feature surfaces now live in one bilingual React shell.
The static settings markup has been removed, and the floating overlay follows
the same locale preference without adding Node access to its renderer.

## Stage 8 — hardening, diagnostics and release

Status: **source complete; signed release credential verification pending**

- [x] Complete threat model and security documentation.
- [x] Store API secrets with `safeStorage`; add explicit cloud consent.
- [x] Add diagnostics page/report with redaction and service probes.
- [x] Add user-data deletion and model/cache controls.
- [x] Add IPC integration, Electron smoke and Playwright E2E suites.
- [x] Test packaged macOS/Windows builds and native runtime loading.
- [x] Configure macOS entitlements/signing/notarization and Windows signing inputs.
- [x] Add signed auto-update policy with staged rollout and rollback notes.
- [x] Add typed update lifecycle, settings/tray controls and signed-build guard.
- [x] Publish both platforms atomically with updater metadata from one tagged workflow.
- [x] Finish all extension and platform documentation.

The first Electron E2E test caught and fixed a production-only preload failure:
Rollup had extracted IPC constants into a shared chunk that Electron's sandboxed
preload cannot require. Both preload bundles are now self-contained, and the E2E
asserts that Node/raw IPC are absent while the typed diagnostics capability is
present. Production dependency audit currently reports zero vulnerabilities;
dev-tool advisories remain isolated from packaged dependencies.

The macOS arm64 `.app`, DMG and ZIP were built locally and the packaged app
passed a separate smoke launch; both arm64 Swift helpers, usage descriptions and
the generated branded ICNS were inspected in the bundle. Signing was skipped
because no Developer ID identity is installed. Windows workflow run
`30009747899` passed source checks, Electron E2E, native runtime loading, x64
portable/NSIS packaging, packaged-app smoke launch, checksum generation and
artifact upload. The workflow accepts optional Authenticode secrets. The signed
update rollout/rollback policy is documented and enforced: update checks remain
disabled when the installed application does not have a valid package signature.
The macOS release workflow now fails closed for tags without a Developer ID
certificate and App Store Connect API key, notarizes and staples the signed app
before installer creation, and verifies codesign, Gatekeeper and the ticket.
Actual macOS notarization and Windows Authenticode verification remain external
release checks blocked on project-owner credentials rather than source work.

## Validation required after every stage

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:smoke
```

Platform packaging is additionally required before a platform release:

```bash
npm run pack:mac
npm run pack:win
```

## Decision log

### 2026-07-23 — incremental replacement

Decision: do not move the current implementation wholesale into `legacy` yet.
Build new domain modules beside it, adapt stable providers, and replace the
composition root only after contract tests pass.

Reason: the ASR/native packaging path already works and is expensive to recover
if a broad file move breaks sidecar path resolution.

### 2026-07-23 — clipboard is a fallback

Decision: direct platform input/accessibility providers precede clipboard-safe.
Clipboard-only and internal-editor modes remain explicit user choices.

Reason: this is the only architecture that removes the Punto Switcher race from
the default path rather than attempting to tune timing around it.

### 2026-07-23 — explicit product modes and keyboard correction

Decision: expose dictation-only, combined, and keyboard-only modes in onboarding
and General settings. Existing profiles migrate to dictation-only. Keyboard
correction is opt-in, local and high-confidence only. It switches to the detected
target layout and performs bounded direct key replacement without the clipboard.

Reason: global keyboard observation must never be enabled by a migration or an
unrelated dictation setting. A single capability policy now controls microphone
requirements, recording shortcuts, the voice overlay and keyboard hooks on both
platforms.

### 2026-07-23 — macOS keyboard-correction reliability

The macOS layout and protected-input probes no longer depend on a second
Accessibility grant for the bundled helper. Focused-field inspection first uses
the already authorized parent Electron process and rejects unknown or secure
contexts. Correction buffers a short completed fragment and also flushes the
last word after an idle pause, avoiding the race where fast typing cancelled
every preceding word. It then switches to the target layout and uses bounded,
process-targeted Backspace and Unicode events without selection or clipboard
access, leaving the corrected layout active. The reported `ghbdtn rfr ltkf` and
`C dsltktybtv ntrcnf` cases have regression coverage.

### 2026-07-23 — missing-microphone handling

Dictation now distinguishes a missing, disconnected, denied or busy microphone
from a generic recording failure. The settings screen disables recording when
macOS/Windows exposes no usable input and refreshes automatically after an audio
device is connected.

Onboarding permissions are no longer a completion trap: users can finish setup
without a currently connected microphone or Accessibility grant and enable the
missing capability later from Settings. The final action persists completion
and closes the first-run window exactly once.

### 2026-07-24 — native low-latency keyboard correction

Decision: keep language detection deterministic and move the latency-sensitive
macOS replacement path into a persistent Swift process. The main process sends
bounded, schema-validated commands; the helper selects the target input source,
deletes the recent fragment and writes process-targeted Unicode as one native
operation. A 120 ms post-separator quiet window prevents rapid next-word input
from racing correction; unfinished-word detection uses 300 ms. Mixed phrases
keep valid current-layout words while correcting a trailing wrong-layout
segment. Bounded Backspace events use 1 ms spacing, and selected-text
acquisition polls in 8 ms increments instead of a fixed 120 ms wait. A bounded
one-shot Unicode helper command remains a compatibility fallback until packaged
versions containing the new protocol are ubiquitous.

Reason: an LLM would add inference latency without improving the deterministic
mapping between physical Russian and English key positions. Profiling identified
per-word process startup, AppleScript dispatch and a fixed layout wait—not the
dictionary scorer—as the visible delay. Windows still uses its platform adapter;
a persistent Win32 helper is the next platform-specific optimization rather than
sharing the macOS implementation.

### 2026-07-24 — keyboard correction application scope

Decision: keyboard-layout correction has its own application policy instead of
reusing dictation insertion exclusions. Users can choose an all-applications
denylist or an explicit allowlist, matching case-insensitively by application
name, bundle ID or executable path. Existing profiles migrate to an empty
denylist. Protected fields and Cure Voicer itself remain unconditionally blocked.

Reason: insertion policy and global keyboard observation are different security
boundaries. Separate preferences make the behavior understandable and avoid an
insertion rule unexpectedly enabling or disabling key observation.

### 2026-07-28 — reliable rapid modifier layout switching

The keyboard hook now derives `Shift+Option` from tracked physical modifier
state, consumes both releases after a chord, and keeps standalone Option-tap
correction isolated from layout switching. The post-switch guard was reduced to
one frame. The native helper filters Carbon sources to enabled, select-capable
keyboard inputs and waits until macOS reports the requested source before
acknowledging it. This avoids mistaking English-language auxiliary services for
the ABC layout. A four-request system-level test confirms the actual layout,
not only helper responses, alternates Russian and English and is restored at
the end. A standalone Option tap is now word-only and cannot invoke selected-
text clipboard or replacement operations when no buffered word exists.

Reason: the previous independent event flags and 80 ms cooldown could make a
valid chord start manual correction, while the unfiltered source list could
report successful English selection without changing the typing layout. The
selection fallback also made an accidental Option tap too destructive.

### 2026-07-28 — developer command correction

Added an isolated technical dictionary for common Node.js package scripts and
Laravel, Yii, React and Vue commands, generators, libraries and API identifiers.
The exact reported phrases `тзь кгт вум` and `тзь кгт вшые` now have phrase-level
regression coverage and resolve locally to `npm run dev` and `npm run dist`.
Manual Option correction no longer expires its safely buffered unfinished word
after 1.5 seconds; normal typing, navigation, mouse input and context changes
still invalidate the buffer.

Reason: technical tokens such as `npm`, `dev` and `dist` score poorly in a
natural-language n-gram model despite being unambiguous developer commands. A
curated deterministic dictionary is faster and safer than adding an LLM to the
global keyboard hook, while event-based invalidation makes the manual gesture
consistent without retaining stale text across user actions.

### 2026-07-28 — balanced common-word vocabulary

Replaced the small inline word samples with bundled high-frequency dictionaries
containing 273 Russian and 262 English words. Representative everyday Russian
words have wrong-layout regression coverage, while common English words are
verified to remain unchanged.

Reason: adding reported Russian words one at a time does not produce useful
automatic correction. Expanding only Russian would also increase false
positives, so source- and target-language vocabularies must remain balanced.

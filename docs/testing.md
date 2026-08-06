# Testing

## Local checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:smoke
npm run test:e2e
npm run test:macos-keyboard
```

`npm run check` runs typecheck, lint, unit tests and the production build. The
Electron smoke test is separate because it opens a real application process and
may require desktop permissions in a sandboxed development environment.
`test:macos-keyboard` opens a temporary unsaved TextEdit document and verifies
native RU/EN word replacement plus the final input source without touching the
clipboard. It requires macOS Accessibility permission and an installed app at
`/Applications/Curekey.app` (override with `CURE_VOICER_APP_PATH`).

Quit Curekey before running it. The script drives the input helper directly, so
a running instance corrects the same keystrokes a second time and the assertion
fails with doubled text. A pass while Curekey is running means live correction
is not working.

## Current suites

- audio resampling and WAV encoding;
- deterministic transcript post-processing and vocabulary;
- local smart-correction prompt/output safeguards;
- Windows model manifest integrity metadata;
- platform shortcut construction;
- settings schema/default/migration tests;
- renderer URL policy tests;
- validated IPC handler tests;
- structured log redaction tests;
- dictation state-machine, stale operation and cancellation tests;
- bounded PCM capture-session and silence detector tests;
- transcription provider selection tests;
- insertion provider/fallback/focus/security policy tests;
- multi-format clipboard transaction, ownership and concurrency tests;
- platform input capability and mixed-Unicode tests;
- native macOS input-monitor protocol validation without starting a live event tap;
- SQLite migration/retention and secret-vault tests;
- Playwright Electron launch, renderer sandbox and preload-capability E2E.

## Required insertion scenarios

The stage 3 harness uses fake platform/clipboard ports and a deterministic
scheduler for the transport-level cases below. Application-specific cases stay
in the manual release matrix:

1. Punto Switcher or a clipboard manager mutating temporary text;
2. a user copying new data before restoration;
3. two insertion requests arriving concurrently;
4. target application changing while recognition runs;
5. target rejecting simulated keyboard input;
6. cancellation at every phase;
7. recognition/transform failure before insertion;
8. missing macOS Accessibility permission;
9. Windows elevated target mismatch;
10. Cyrillic, Latin, emoji and multiline Unicode;
11. IDE, browser and messenger integration policy.

Tests must assert that newer clipboard data survives and that logs contain no
text payload.

## Platform validation

### macOS

- unsigned local development launch;
- microphone and Accessibility grant/revocation;
- hidden-window hold-to-talk;
- FluidAudio helper packaged path;
- direct/accessibility insertion in native and Chromium apps;
- signed/notarized package before release.

### Windows

- Windows 11 x64 standard-user install and portable launch;
- microphone permission;
- native runtime load in CI;
- Unicode input in Notepad, Office, browsers, messengers and IDEs;
- elevated target safe failure;
- signed NSIS/portable artifacts before public release.

## Releases from main

A code push to `main` runs `.github/workflows/main-release.yml`. It bumps the
prerelease version with `npm version prerelease --preid=beta`, commits the new
`package.json` and `package-lock.json`, tags that commit, and pushes both. The
bump commit carries `[skip ci]` so it cannot start a second release run.

The tag job then calls `release.yml` through `workflow_call`, which is the same
pipeline a manual `v*` tag push uses. Both entry points resolve the tag into
`RELEASE_TAG` and check out that tag, so a release always builds the exact
commit the version belongs to. Documentation-only pushes are skipped through
`paths-ignore`.

Every release produced this way is a **prerelease**, because `release.yml`
treats a version containing `-` as unsigned. Publishing a stable version
requires the macOS and Windows signing secrets; without them the signing guards
in `release.yml` fail the run on purpose.

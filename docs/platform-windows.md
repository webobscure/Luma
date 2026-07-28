# Windows platform notes

Windows x64 transcription uses the existing sherpa-onnx utility process and
verified Parakeet model download.

Direct text input uses Win32 `SendInput` with `KEYEVENTF_UNICODE`, so Cyrillic,
Latin text, surrogate-pair emoji and newlines do not depend on the current
keyboard layout and do not use the clipboard. A fixed C# bridge is compiled by
PowerShell; dictated text is passed as base64 data.

The foreground window PID, process name, executable path, window title and token
elevation are captured through `GetForegroundWindow`/`GetWindowThreadProcessId`
and token inspection. A normal process cannot inject
input into a higher-integrity target because of UIPI. Cure Voicer does not ask
for elevation; that provider fails and the policy falls back to a safe mode.

Keyboard mode resolves the foreground thread layout with `GetKeyboardLayout`,
checks the focused UI Automation element's password flag, and replaces only a
completed high-confidence word with bounded Backspace and Unicode `SendInput`
events. It first requests the detected target layout for the foreground window
and leaves that layout active. If the protected-field status is unavailable,
correction is skipped.
The configurable `keyboard.switch-layout` shortcut requests the next input
language for the foreground window with `WM_INPUTLANGCHANGEREQUEST`; it does not
modify the system-wide list of installed layouts.

Microphone permission is managed by Windows privacy settings. Distribution
builds use per-user NSIS and portable x64 targets. Production releases should be
Authenticode-signed to reduce SmartScreen warnings; SmartScreen reputation
cannot be bypassed safely in application code.

The tagged release workflow passes `WINDOWS_CSC_LINK` and
`WINDOWS_CSC_KEY_PASSWORD` to electron-builder. Tagged production builds should
configure both repository secrets and fail unless every installer has a valid
Authenticode signature. Install the per-user NSIS `setup.exe` for normal use and
automatic updates; the portable executable is a manual-update build. Signing
establishes publisher identity but does not instantly guarantee SmartScreen
reputation; EV signing or reputation accumulated over time may still be required.

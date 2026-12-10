import { RecordingController } from '../modules/dictation/recording-controller'
import type {
  AsrStatus,
  AppPreferences,
  CureVoicerApi,
  HoldKey,
  OverlayPlacement,
  RecordingState,
  RecordingResult,
  RecordingCommand,
  SmartCorrectionStatus
} from '../shared/contracts'
import {
  AudioRecorder,
  MicrophonePermissionError,
  normalizeMicrophoneError
} from './audio-recorder'
import { SilenceDetector } from '../modules/dictation/silence-detector'
import { mountReactFeatures } from './app/bootstrap'
import { AppearanceController } from './app/appearance'
import { I18nStore } from './app/i18n/i18n-store'
import { onboardingController } from './features/onboarding/onboarding-controller'
import { settingsDataStore } from './app/settings-data-store'
import { modelSettingsStore } from './app/model-settings-store'
import { coreSettingsController } from './app/core-settings-controller'
import { settingsShellController } from './app/settings-shell-controller'
import { productModeHasDictation } from '../shared/product-mode'
import {
  defaultShortcutBindings,
  SHORTCUT_DEFAULTS_VERSION
} from '../shared/shortcut-defaults'

const api = window.cureVoicer as CureVoicerApi | undefined
const i18n = new I18nStore('system', navigator.language)
const appearance = new AppearanceController(
  document,
  window.matchMedia('(prefers-color-scheme: dark)'),
  navigator.language
)
appearance.start()
mountReactFeatures(api, i18n, applyAppearance)

const resultText = getElement('resultText')
const resultPath = getElement('resultPath')

let state: RecordingState = 'idle'
let recordingStartedAt = 0
let recordingTimer: number | null = null
let lastAudioLevelSentAt = 0
let appPlatform: NodeJS.Platform = 'darwin'
let globalInputAvailable = true
let isCapturingHoldKey = false
let holdKeyCaptureTimer: number | null = null
let microphonePermissionGranted = false
let microphonePermissionDenied = false
let microphoneUnavailable = false
let preferences: AppPreferences = {
  productMode: 'dictation',
  launchAtLogin: false,
  activationMode: 'hold',
  accelerator: 'CommandOrControl+Shift+Space',
  holdKey: 'right-option',
  microphoneId: '',
  autoPaste: true,
  insertionMode: 'keyboard',
  blockedApplicationIds: [],
  keyboardCorrectionScope: 'all-except',
  keyboardCorrectionApplicationIds: [],
  keyboardCorrectionIgnoredWords: [],
  transformationPresetId: 'none',
  shortcutDefaultsVersion: SHORTCUT_DEFAULTS_VERSION,
  shortcutBindings: { ...defaultShortcutBindings },
  voiceCommands: {},
  integrationRules: [],
  historyEnabled: false,
  clipboardHistoryEnabled: false,
  cloudProcessingEnabled: false,
  automaticUpdatesEnabled: true,
  clipboardRetentionDays: 7,
  theme: 'system',
  locale: 'system',
  keepRecordings: false,
  showOverlayWhenIdle: true,
  overlayMotion: 'balanced',
  smartCorrectionEnabled: false,
  autoStopSilenceMs: 0,
  onboardingCompleted: false
}
let smartCorrectionStatus: SmartCorrectionStatus = {
  state: 'not-downloaded',
  progress: 0,
  modelName: 'Qwen3.5-0.8B Q8_0',
  modelSizeBytes: 834_000_000
}
let asrStatus: AsrStatus = {
  state: 'loading',
  progress: 0,
  engine: 'Подготовка…',
  modelName: 'Parakeet TDT 0.6B V3',
  modelSizeBytes: 0
}
const recorder = new AudioRecorder(updateLevel)
const silenceDetector = new SilenceDetector(() => {
  if (state === 'recording') void finishRecording()
})

async function setState(nextState: RecordingState, recordingDetail = '', sessionId?: string): Promise<void> {
  state = nextState
  coreSettingsController.update({ recordingState: nextState, recordingDetail })
  document.body.dataset.state = nextState
  onboardingController.update({ recordingState: nextState })
  if (api && !api.nativeAudio) await api.setRecordingState(nextState, sessionId)
}

const recordingController = new RecordingController({
  begin: async (id) => { if (!api) throw new Error('Desktop API is unavailable'); await api.beginDictation(id) },
  capture: async (id) => {
    silenceDetector.reset({ silenceMs: preferences.autoStopSilenceMs })
    await recorder.start({ sessionId: id, deviceId: preferences.microphoneId, maxDurationMs: 15 * 60_000 })
  },
  finish: async (id, durationMs) => {
    const samples = await recorder.stop(id)
    if (samples.length < 4_800) throw new Error('Запись слишком короткая. Подержите клавишу чуть дольше и произнесите фразу.')
    if (!api) throw new Error('Desktop API is unavailable')
    return api.finishRecording({ sessionId: id, samples: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), sampleRate: 16_000, durationMs })
  },
  cancel: async (id) => { await Promise.all([recorder.cancel(id), api?.cancelDictation(id)]) }
}, {
  state: async (next, id) => {
    if (next !== 'recording') stopRecordingTimer()
    if (next === 'starting') { resultText.textContent = 'Подключаю микрофон…'; resultPath.textContent = '' }
    if (next === 'recording') { recordingStartedAt = performance.now(); resultText.textContent = 'Идёт запись…'; startRecordingTimer() }
    if (next === 'transcribing') resultText.textContent = 'Распознаю…'
    await setState(next, '', id)
  },
  result: renderRecordingResult,
  error: (error) => {
    if (error instanceof MicrophonePermissionError) {
      microphonePermissionDenied = true
      renderOnboardingPermissions()
      void api?.openSystemSettings('microphone').catch(() => undefined)
    }
    showError(error)
  }
})
async function toggleRecording(): Promise<void> {
  if (!productModeHasDictation(preferences.productMode)) return
  if (api?.nativeAudio) { await api.nativeAudio.command('toggle'); return }
  await recordingController.toggle()
}
async function handleRecordingCommand(command: RecordingCommand): Promise<void> {
  if (api?.nativeAudio) { await api.nativeAudio.command(typeof command === 'object' ? 'cancel' : command, typeof command === 'object' ? command.sessionId : undefined); return }
  if (typeof command === 'object') { await recordingController.cancel(command.sessionId); return }
  if (command === 'stop') { await recordingController.stop(); return }
  if (!productModeHasDictation(preferences.productMode)) return
  if (command === 'start') await recordingController.start()
  else await recordingController.toggle()
}
async function finishRecording(): Promise<void> { if (api?.nativeAudio) { await api.nativeAudio.command('stop'); return }; await recordingController.stop() }
async function cancelRecording(): Promise<void> {
  if (api?.nativeAudio) { await api.nativeAudio.command('cancel'); return }
  await recordingController.cancel()
  if (!recordingController.activeId) { resultText.textContent = 'Диктовка отменена'; resultPath.textContent = '' }
}
async function renderRecordingResult(result: RecordingResult): Promise<void> {
  if (result.transcript) {
    resultText.textContent = result.transcript
    if (onboardingController.getSnapshot().visible) onboardingController.update({ transcript: result.transcript })
    coreSettingsController.update({ recordingDetail: i18n.translate(
      result.insertion === 'pasted' ? 'general.insertedResult' : result.insertion === 'clipboard' ? 'general.copiedResult' : 'general.editorResult',
      { latency: result.latencyMs }) })
  } else {
    resultText.textContent = 'Речь не распознана. Попробуйте говорить немного ближе к микрофону.'
    if (onboardingController.getSnapshot().visible) onboardingController.update({ transcript: i18n.translate('onboarding.testEmpty') })
  }
  const label = result.insertion === 'pasted' ? 'Текст вставлен' : result.insertion === 'clipboard' ? 'Текст оставлен в буфере обмена' : 'Без вставки'
  resultPath.textContent = `${label} · ${result.recordingPath}`
  if (api) { const info = await api.getAppInfo(); settingsDataStore.update({ history: info.history }) }
}

function showError(error: unknown): void {
  stopRecordingTimer()
  console.error(error)
  const message = formatRecordingError(error)
  resultText.textContent = message
  void setState('error', message)
  window.setTimeout(() => {
    if (state === 'error') void setState('idle')
  }, 1_600)
}

function formatRecordingError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (
    message.includes('Invalid audio data') ||
    message.includes('avfaudio') ||
    message.includes('2003334207')
  ) {
    return 'Аудио не успело записаться. Подождите немного после начала и повторите.'
  }
  return message || 'Неизвестная ошибка'
}

function startRecordingTimer(): void {
  stopRecordingTimer()
  const renderElapsedTime = (): void => {
    const elapsedSeconds = Math.floor((performance.now() - recordingStartedAt) / 1000)
    const minutes = Math.floor(elapsedSeconds / 60)
    const seconds = elapsedSeconds % 60
    const finishHint =
      preferences.activationMode === 'hold'
        ? i18n.translate('general.releaseToFinish', {
            key: formatHoldKey(preferences.holdKey, appPlatform)
          })
        : i18n.translate('general.pressToFinish')
    coreSettingsController.update({
      recordingDetail: `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')} · ${finishHint}`
    })
  }

  renderElapsedTime()
  recordingTimer = window.setInterval(renderElapsedTime, 250)
}

function stopRecordingTimer(): void {
  if (recordingTimer !== null) window.clearInterval(recordingTimer)
  recordingTimer = null
}

function updateLevel(level: number): void {
  silenceDetector.observe(level)
  coreSettingsController.update({ audioLevel: level })

  const now = performance.now()
  if (level === 0 || now - lastAudioLevelSentAt >= 32) {
    lastAudioLevelSentAt = now
    if (!api?.nativeAudio) api?.setAudioLevel(level)
  }
}

function selectPane(paneId: string): void {
  settingsShellController.select(paneId)
}

api?.onInternalEditorText(() => selectPane('editor'))
api?.onSettingsNavigate((pane) => selectPane(pane))

function renderOverlayPlacement(placement: OverlayPlacement): void {
  coreSettingsController.update({ overlayPlacement: placement })
}

function renderPreferences(): void {
  applyAppearance(preferences)
  coreSettingsController.update({
    preferences,
    platform: appPlatform,
    globalInputAvailable,
    holdKeyCaptureActive: isCapturingHoldKey,
    asrStatus,
    error: ''
  })
  modelSettingsStore.update({ smartCorrectionEnabled: preferences.smartCorrectionEnabled })
  renderAsrStatus()
  renderSmartCorrectionStatus()
  renderStateCopy()
}

function applyAppearance(value: AppPreferences): void {
  appearance.update(value)
  i18n.setPreference(value.locale)
  document.documentElement.lang = i18n.getSnapshot()
}

function renderAsrStatus(): void {
  modelSettingsStore.update({ asr: asrStatus })
  renderOnboardingModelStatus()
}

function renderOnboardingModelStatus(): void {
  onboardingController.update({ asrStatus })
}

/**
 * Opens the setup flow. `step` jumps straight to a stage, which is how a
 * returning user is taken to the permissions screen instead of having to find
 * the right settings pane themselves.
 */
function showOnboarding(firstRun = false, step?: number): void {
  renderOnboardingPermissions()
  renderOnboardingModelStatus()
  onboardingController.update({
    productMode: preferences.productMode,
    holdKeyGlyph: holdKeyGlyphFor(preferences.holdKey),
    holdKeyLabel: formatHoldKey(preferences.holdKey, appPlatform),
    transcript: ''
  })
  onboardingController.show(firstRun)
  if (step !== undefined) onboardingController.setStep(step)
}

/** Step of the setup flow that grants Accessibility and the microphone. */
const PERMISSIONS_STEP = 2

/**
 * Whether the main process wants the setup flow opened. It owns the decision so
 * the two sides cannot drift over which permissions a mode actually needs.
 */
let permissionSetupRequired = false

function renderOnboardingPermissions(): void {
  onboardingController.update({
    platform: appPlatform,
    globalInputAvailable,
    microphonePermission: microphonePermissionGranted
      ? 'granted'
      : microphonePermissionDenied
        ? 'denied'
        : microphoneUnavailable
          ? 'unavailable'
        : 'unknown'
  })
}

async function requestOnboardingMicrophone(): Promise<boolean> {
  if (microphonePermissionGranted) return true
  if (microphonePermissionDenied) {
    await api?.openSystemSettings('microphone')
    return false
  }
  microphoneUnavailable = false
  try {
    if (api?.nativeAudio) {
      if (!await api.nativeAudio.requestPermission()) throw new DOMException('Microphone access denied', 'NotAllowedError')
    } else {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
    }
    microphonePermissionGranted = true
    microphonePermissionDenied = false
    microphoneUnavailable = false
    await populateMicrophones()
  } catch (error) {
    console.warn('Microphone permission was not granted', error)
    const name = error instanceof DOMException ? error.name : ''
    microphoneUnavailable = name === 'NotFoundError' || name === 'OverconstrainedError'
    microphonePermissionDenied = name === 'NotAllowedError' || name === 'SecurityError'
    onboardingController.update({
      permissionMessage: microphoneUnavailable
        ? i18n.translate('onboarding.microphoneUnavailable')
        : normalizeMicrophoneError(error, false).message
    })
  }
  renderOnboardingPermissions()
  return microphonePermissionGranted
}

async function requestOnboardingAccessibility(): Promise<void> {
  if (appPlatform !== 'darwin' || globalInputAvailable) return
  try {
    globalInputAvailable = (await api?.requestGlobalInputAccess({ prompt: true })) ?? true
    if (!globalInputAvailable) {
      await api?.openSystemSettings('accessibility')
      onboardingController.update({
        permissionMessage: i18n.translate('onboarding.permissionOpenMac')
      })
    }
  } catch (error) {
    onboardingController.update({
      permissionMessage: error instanceof Error ? error.message : String(error)
    })
  }
  renderOnboardingPermissions()
  renderPreferences()
}

async function finishOnboarding(): Promise<void> {
  onboardingController.update({ busy: true })
  try {
    const wasFirstRun = onboardingController.getSnapshot().firstRun
    if (api) preferences = await api.completeOnboarding(wasFirstRun)
    else preferences = { ...preferences, onboardingCompleted: true }
    renderPreferences()
    onboardingController.hide()
  } catch (error) {
    onboardingController.update({
      busy: false,
      permissionMessage: error instanceof Error ? error.message : String(error)
    })
  }
}

function renderSmartCorrectionStatus(): void {
  modelSettingsStore.update({
    smartCorrection: smartCorrectionStatus,
    smartCorrectionEnabled: preferences.smartCorrectionEnabled
  })
}

async function updatePreferences(patch: Partial<AppPreferences>): Promise<boolean> {
  try {
    preferences = api
      ? await api.updatePreferences(patch)
      : { ...preferences, ...patch }
    renderPreferences()
    return true
  } catch (error) {
    renderPreferences()
    coreSettingsController.update({ error: error instanceof Error ? error.message : String(error) })
    return false
  }
}

async function populateMicrophones(): Promise<void> {
  if (api?.nativeAudio) {
    try {
      const devices = await api.nativeAudio.devices()
      const permission = await api.nativeAudio.permissionStatus()
      microphonePermissionGranted = permission === 'granted'
      microphonePermissionDenied = permission === 'denied' || permission === 'restricted'
      coreSettingsController.update({ microphones: [{ id: '', label: 'System', available: devices.length > 0 }, ...devices,
        ...(preferences.microphoneId && !devices.some(device => device.id === preferences.microphoneId) ? [{ id: preferences.microphoneId, label: 'Unavailable microphone', available: false }] : [])] })
      renderOnboardingPermissions()
    } catch (error) { console.warn('Could not enumerate native microphones', error) }
    return
  }
  if (!navigator.mediaDevices?.enumerateDevices) return
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
      (device) => device.kind === 'audioinput'
    )
    coreSettingsController.update({
      microphones: [
        { id: '', label: 'System', available: devices.length > 0 },
        ...devices.map((device, index) => ({
          id: device.deviceId,
          label: device.label || `Microphone ${index + 1}`,
          available: true
        })),
        ...(preferences.microphoneId && !devices.some((device) => device.deviceId === preferences.microphoneId)
          ? [{ id: preferences.microphoneId, label: 'Unavailable microphone', available: false }]
          : [])
      ]
    })
  } catch (error) {
    console.warn('Could not enumerate microphones', error)
  }
}

function renderStateCopy(): void {
  coreSettingsController.update({ recordingState: state })
}

function formatHoldKey(key: HoldKey, platform: NodeJS.Platform): string {
  const russian = i18n.getSnapshot() === 'ru'
  const labels: Record<HoldKey, string> = {
    'left-control': `${russian ? 'Левый' : 'Left'} ${platform === 'darwin' ? 'Control' : 'Ctrl'}`,
    'right-control': `${russian ? 'Правый' : 'Right'} ${platform === 'darwin' ? 'Control' : 'Ctrl'}`,
    'left-option': `${russian ? 'Левый' : 'Left'} ${platform === 'darwin' ? 'Option' : 'Alt'}`,
    'right-option': `${russian ? 'Правый' : 'Right'} ${platform === 'darwin' ? 'Option' : 'Alt'}`,
    'left-command': `${russian ? 'Левый' : 'Left'} ${platform === 'darwin' ? 'Command' : 'Win'}`,
    'right-command': `${russian ? 'Правый' : 'Right'} ${platform === 'darwin' ? 'Command' : 'Win'}`,
    'left-shift': `${russian ? 'Левый' : 'Left'} Shift`,
    'right-shift': `${russian ? 'Правый' : 'Right'} Shift`,
    f6: 'F6',
    f7: 'F7',
    f8: 'F8',
    f9: 'F9',
    f10: 'F10',
    f11: 'F11',
    f12: 'F12'
  }
  return labels[key]
}

function holdKeyGlyphFor(key: HoldKey): string {
  if (key.includes('control')) return appPlatform === 'darwin' ? '⌃' : 'Ctrl'
  if (key.includes('option')) return appPlatform === 'darwin' ? '⌥' : 'Alt'
  if (key.includes('command')) return appPlatform === 'darwin' ? '⌘' : 'Win'
  if (key.includes('shift')) return '⇧'
  return key.toUpperCase()
}

function holdKeyFromCode(code: string): HoldKey | null {
  const keys: Record<string, HoldKey> = {
    ControlLeft: 'left-control',
    ControlRight: 'right-control',
    AltLeft: 'left-option',
    AltRight: 'right-option',
    MetaLeft: 'left-command',
    MetaRight: 'right-command',
    ShiftLeft: 'left-shift',
    ShiftRight: 'right-shift',
    F6: 'f6',
    F7: 'f7',
    F8: 'f8',
    F9: 'f9',
    F10: 'f10',
    F11: 'f11',
    F12: 'f12'
  }
  return keys[code] ?? null
}

async function beginHoldKeyCapture(): Promise<void> {
  if (preferences.activationMode !== 'hold' || isCapturingHoldKey) return
  try {
    if (!globalInputAvailable) {
      globalInputAvailable = (await api?.requestGlobalInputAccess()) ?? true
      if (!globalInputAvailable) {
        coreSettingsController.update({
          globalInputAvailable,
          holdKeyStatus: i18n.translate('general.accessibilityRetry')
        })
        return
      }
      await api?.setHotkeyCapture(false)
    }
    await api?.setHotkeyCapture(true)
    isCapturingHoldKey = true
    coreSettingsController.update({
      holdKeyCaptureActive: true,
      holdKeyStatus: i18n.translate('general.captureInstruction')
    })
    if (holdKeyCaptureTimer !== null) window.clearTimeout(holdKeyCaptureTimer)
    holdKeyCaptureTimer = window.setTimeout(() => void cancelHoldKeyCapture(), 10_000)
  } catch (error) {
    coreSettingsController.update({
      holdKeyCaptureActive: false,
      holdKeyStatus: error instanceof Error ? error.message : i18n.translate('general.captureFailed')
    })
  }
}

async function finishHoldKeyCapture(key: HoldKey): Promise<void> {
  if (!isCapturingHoldKey) return
  stopHoldKeyCaptureUi()
  const saved = await updatePreferences({ holdKey: key })
  try {
    globalInputAvailable = (await api?.setHotkeyCapture(false)) ?? true
  } catch (error) {
    coreSettingsController.update({
      holdKeyStatus: error instanceof Error ? error.message : String(error)
    })
    return
  }
  if (saved) {
    const holdKeyStatus = globalInputAvailable
      ? i18n.translate('general.keyAssigned', { key: formatHoldKey(key, appPlatform) })
      : i18n.translate('general.keyAssignedNeedsAccess')
    coreSettingsController.update({
      globalInputAvailable,
      holdKeyCaptureActive: false,
      holdKeyStatus
    })
  }
}

async function cancelHoldKeyCapture(): Promise<void> {
  if (!isCapturingHoldKey) return
  stopHoldKeyCaptureUi()
  await api?.setHotkeyCapture(false).catch(() => undefined)
  renderPreferences()
}

function stopHoldKeyCaptureUi(): void {
  isCapturingHoldKey = false
  if (holdKeyCaptureTimer !== null) window.clearTimeout(holdKeyCaptureTimer)
  holdKeyCaptureTimer = null
  coreSettingsController.update({ holdKeyCaptureActive: false })
}

function getElement<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing element #${id}`)
  return element as T
}

coreSettingsController.configure({
  toggleRecording,
  updatePreferences: async (patch) => {
    if (
      patch.productMode === 'keyboard' &&
      (state === 'starting' || state === 'recording' || state === 'transcribing')
    ) {
      await cancelRecording()
    }
    if (isCapturingHoldKey && patch.activationMode && patch.activationMode !== 'hold') {
      await cancelHoldKeyCapture()
    }
    const updated = await updatePreferences(patch)
    if (
      updated &&
      patch.productMode !== undefined &&
      patch.productMode !== 'dictation' &&
      appPlatform === 'darwin' &&
      !globalInputAvailable
    ) {
      await requestOnboardingAccessibility()
    }
    return updated
  },
  requestGlobalInputAccess: requestOnboardingAccessibility,
  beginHoldKeyCapture,
  cancelHoldKeyCapture,
  setOverlayPlacement: async (mode) => {
    coreSettingsController.update({ overlayPlacementBusy: true })
    try {
      renderOverlayPlacement(api ? await api.setOverlayPlacement(mode) : { mode })
    } catch (error) {
      coreSettingsController.update({
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      coreSettingsController.update({ overlayPlacementBusy: false })
    }
  },
  restartOnboarding: () => showOnboarding(false)
})
onboardingController.configure({
  requestMicrophone: async () => {
    await requestOnboardingMicrophone()
  },
  requestAccessibility: requestOnboardingAccessibility,
  setProductMode: async (productMode) => {
    await updatePreferences({ productMode })
  },
  toggleRecording,
  finish: finishOnboarding
})
window.addEventListener('focus', () => {
  void populateMicrophones()
  if (appPlatform === 'darwin' && !globalInputAvailable) {
    void refreshGlobalInputAccess()
  }
  if (onboardingController.getSnapshot().visible && microphonePermissionDenied) {
    microphonePermissionDenied = false
    renderOnboardingPermissions()
  }
  if (microphoneUnavailable) void requestOnboardingMicrophone()
})

async function refreshGlobalInputAccess(): Promise<void> {
  try {
    globalInputAvailable = (await api?.requestGlobalInputAccess()) ?? true
    coreSettingsController.update({ globalInputAvailable })
    renderOnboardingPermissions()
  } catch (error) {
    console.warn('Could not refresh macOS Accessibility permission', error)
  }
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => void populateMicrophones())
window.addEventListener(
  'keydown',
  (event) => {
    if (isCapturingHoldKey) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.code === 'Escape') {
        void cancelHoldKeyCapture()
        return
      }
      const key = holdKeyFromCode(event.code)
      if (key) void finishHoldKeyCapture(key)
      else coreSettingsController.update({
        holdKeyStatus: i18n.translate('general.invalidKey')
      })
      return
    }

    if (
      event.code === 'Escape' &&
      (state === 'starting' || state === 'recording' || state === 'transcribing')
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void cancelRecording().catch(showError)
    }
  },
  true
)
window.addEventListener('blur', () => void cancelHoldKeyCapture())
if (api) {
  if (api.nativeAudio) {
    let lastRevision = -1
    const nativeStatus = (snapshot: import('../shared/contracts').NativeRecordingSnapshot): void => {
      if (snapshot.revision <= lastRevision) return
      lastRevision = snapshot.revision
      if (snapshot.state !== 'recording') stopRecordingTimer()
      if (snapshot.state === 'recording' && state !== 'recording') { recordingStartedAt = performance.now(); startRecordingTimer() }
      if (snapshot.state === 'starting') { resultText.textContent = 'Подключаю микрофон…'; resultPath.textContent = '' }
      if (snapshot.state === 'recording') resultText.textContent = 'Идёт запись…'
      if (snapshot.state === 'transcribing') resultText.textContent = 'Распознаю…'
      if (snapshot.cancelled) { resultText.textContent = 'Диктовка отменена'; resultPath.textContent = '' }
      void setState(snapshot.state)
      if (snapshot.error) showError(new Error(snapshot.error))
      if (snapshot.result) void renderRecordingResult(snapshot.result)
    }
    api.nativeAudio.onStatus(nativeStatus)
    void api.nativeAudio.status().then(nativeStatus).catch(showError)
    api.onOverlayAudioLevel(level => coreSettingsController.update({ audioLevel: level }))
  }
  api.onRecordingCommand((command) => void handleRecordingCommand(command))
  api.onOverlayPlacementChanged(renderOverlayPlacement)
  api.onSmartCorrectionStatusChanged((status) => {
    smartCorrectionStatus = status
    renderSmartCorrectionStatus()
  })
  api.onAsrStatusChanged((status) => {
    asrStatus = status
    renderAsrStatus()
  })
  api.getAppInfo().then((info) => {
    document.body.dataset.platform = info.platform
    appPlatform = info.platform
    globalInputAvailable = info.globalInputAvailable
    permissionSetupRequired = info.permissionSetupRequired ?? false
    coreSettingsController.update({
      platform: info.platform,
      globalInputAvailable: info.globalInputAvailable
    })
    settingsShellController.setVersion(info.version)
    preferences = info.preferences
    smartCorrectionStatus = info.smartCorrection
    asrStatus = info.asrStatus
    settingsDataStore.update({ vocabulary: info.vocabulary, history: info.history })
    modelSettingsStore.update({
      platform: info.platform,
      asr: info.asrStatus,
      smartCorrection: info.smartCorrection,
      smartCorrectionEnabled: info.preferences.smartCorrectionEnabled
    })
    renderPreferences()
    renderOverlayPlacement(info.overlayPlacement)
    onboardingController.update({
      platform: appPlatform,
      holdKeyGlyph: holdKeyGlyphFor(preferences.holdKey),
      holdKeyLabel: formatHoldKey(preferences.holdKey, appPlatform)
    })
    renderOnboardingPermissions()
    void populateMicrophones()
    if (!preferences.onboardingCompleted) showOnboarding(true)
    else if (permissionSetupRequired) showOnboarding(false, PERMISSIONS_STEP)
    else onboardingController.hide()
  })
    .catch(showError)
} else {
  document.body.dataset.platform = 'darwin'
  renderPreferences()
  settingsDataStore.update({ vocabulary: [], history: [] })
  renderOverlayPlacement({ mode: 'bottom-center' })
}

updateLevel(0)
void setState('idle')

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  type MessageBoxOptions,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  safeStorage,
  systemPreferences,
  Tray
} from 'electron'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { UiohookKey, type UiohookKeyboardEvent } from 'uiohook-napi'
import type {
  AppInfo,
  AppPreferences,
  DictationHistoryItem,
  HoldKey,
  InstalledApplication,
  OverlayMotion,
  OverlayPlacement,
  OverlayPlacementMode,
  OverlayRecordingAction,
  PcmRecordingPayload,
  RecordingState
} from '../shared/contracts'
import { IPC } from '../shared/contracts'
import { isTextInsertionInProgress } from '../modules/insertion/insertion-activity'
import { createApplicationServices } from './app/create-application-services'
import type { RecordingService } from './recording-service'
import { registerApplicationLifecycle } from './app/application-lifecycle'
import { hardenWindow, RendererPolicy } from './security/renderer-policy'
import type { DictationSnapshot, DictationState } from '../shared/types/dictation'
import type { InsertionResult } from '../shared/types/insertion'
import { templateRequestSchema, textRequestSchema, transformTextRequestSchema } from '../shared/validation/ipc'
import type { InternalEditorDocumentInput } from '../modules/insertion/ports'
import {
  audioLevelSchema,
  booleanValueSchema,
  copyTextSchema,
  dictationSessionIdSchema,
  historyIdSchema,
  legacyPreferencesPatchSchema,
  overlayPlacementModeSchema,
  pcmRecordingPayloadSchema,
  permissionSettingsKindSchema,
  recordingStateSchema,
  requestGlobalInputAccessSchema,
  vocabularyTermSchema
} from '../shared/validation/legacy-ipc'
import { LocalDatabase } from './storage/local-database'
import { isPotentiallySensitiveText } from '../modules/clipboard/sensitive-text'
import type { ClipboardHistoryItem, TextTemplate } from '../shared/contracts'
import type { ActiveApplicationContext } from '../shared/types/insertion'
import { SecretVault } from './security/secret-vault'
import electronUpdater from 'electron-updater'
import { SignedUpdateService } from './services/signed-update-service'
import { isCurrentApplicationSigned } from './security/application-signature'
import { ConsoleDiagnosticSink, StructuredLogger } from '../modules/diagnostics/structured-logger'
import { normalizeIgnoredWords } from '../shared/keyboard-correction-dictionary'
import { GameLayoutGuard } from '../modules/keyboard-layout/game-mode'
import { KeyboardLayoutCorrectionService } from './services/keyboard-layout-correction'
import { describeApplicationBundle, listInstalledApplications } from './services/installed-applications'
import { SafeKeyboardCorrectionInput } from './services/safe-keyboard-correction-input'
import {
  isProductMode,
  productModeHasDictation,
  productModeHasKeyboardCorrection
} from '../shared/product-mode'
import {
  matchesModifierShortcut,
  parseModifierOnlyShortcut,
  parseSingleModifierShortcut,
  type SingleModifierShortcut
} from '../shared/modifier-shortcut'
import { convertTextKeyboardLayout } from '../modules/keyboard-layout/layout-correction'
import { matchesUiohookAccelerator } from './services/uiohook-accelerator'
import {
  isModifierKeyCode,
  ModifierGestureState
} from './services/modifier-gesture-state'
import {
  defaultShortcutBindings,
  migrateShortcutBindings,
  SHORTCUT_DEFAULTS_VERSION
} from '../shared/shortcut-defaults'
import { MacGlobalInputMonitor } from './services/macos-global-input-monitor'
import { resolveMacInputBinary } from './services/platform-text-input'
import { loadMacKeyboardLayoutMap } from './services/mac-keyboard-map'
import { PermissionSetupState } from './services/permission-setup-state'
import { AccessibilityPermissionService } from './services/accessibility-permission-service'
import { GlobalKeyboardHookController } from './services/global-keyboard-hook'
import { ProtectedStorageManager } from './security/protected-storage-manager'

const currentDirectory = path.dirname(fileURLToPath(import.meta.url))
const smokeTestMode = process.env.CURE_VOICER_SMOKE_TEST === '1'
const e2eTestMode = process.env.CURE_VOICER_E2E === '1'
const smokeTestUserData = process.env.CURE_VOICER_SMOKE_USER_DATA
if ((smokeTestMode || e2eTestMode) && smokeTestUserData && path.isAbsolute(smokeTestUserData)) {
  app.setPath('userData', smokeTestUserData)
} else {
  // The display name can change without moving existing settings and models.
  const legacyUserData = path.join(app.getPath('appData'), 'cure-voicer')
  mkdirSync(legacyUserData, { recursive: true })
  app.setPath('userData', legacyUserData)
}
app.setName('Luma')
const rendererPolicy = new RendererPolicy({
  rendererDirectory: path.join(currentDirectory, '../renderer'),
  allowedFiles: ['index.html', 'overlay.html'],
  developmentUrl: process.env.ELECTRON_RENDERER_URL
})
const defaultAccelerator = 'CommandOrControl+Shift+Space'
const releasesPageUrl = 'https://github.com/webobscure/curekey/releases'
const defaultHoldKey: HoldKey =
  process.platform === 'darwin' ? 'right-option' : 'right-control'
const MANUAL_MODIFIER_HOLD_DELAY_MS = 220
const startupBeganAt = Date.now()
const hasSingleInstanceLock = app.requestSingleInstanceLock()
// Dictation starts from a global key while the settings window is hidden, so
// Chromium must allow the recorder's AudioContext without a renderer click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
const applicationServices = createApplicationServices(currentDirectory)
const {
  asrEngine,
  dictation: dictationMachine,
  activeApplications,
  internalEditor,
  transformations,
  insertion,
  applicationActivator,
  selectedText,
  commandUi,
  integrations,
  voiceCommands,
  recording: recordingService,
  smartCorrection: smartCorrectionService,
  input: platformTextInput
} = applicationServices
const gameLayoutGuard = new GameLayoutGuard(activeApplications)
const keyboardLayoutCorrection = new KeyboardLayoutCorrectionService(
  new SafeKeyboardCorrectionInput(
    platformTextInput,
    withKeyboardLayoutShortcutSuspended
  ),
  activeApplications,
  process.pid,
  (error) => {
    const failure = error instanceof Error
      ? `${error.name}: ${error.message}`
      : 'UnknownError'
    console.warn(
      'Keyboard layout correction failed',
      failure
    )
  },
  (reason) => {
    // Silence here used to be indistinguishable from a dead keyboard hook.
    console.info('Keyboard layout correction skipped', { reason })
  },
  (processId) => gameLayoutGuard.allowsLayoutChange(processId)
)
const macGlobalInputMonitor = process.platform === 'darwin'
  ? new MacGlobalInputMonitor(resolveMacInputBinary())
  : null
const globalKeyboardHook = new GlobalKeyboardHookController(
  macGlobalInputMonitor,
  resolveMacInputBinary()
)
const accessibilityPermission = new AccessibilityPermissionService({
  isTrusted: (prompt) => systemPreferences.isTrustedAccessibilityClient(prompt)
})

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let tray: Tray | null = null
let trayMenu: Menu | null = null
let currentState: RecordingState = 'idle'
let overlayPlacement: OverlayPlacement = { mode: 'bottom-center' }
let preferences: AppPreferences = {
  productMode: 'dictation',
  launchAtLogin: false,
  activationMode: 'hold',
  accelerator: defaultAccelerator,
  holdKey: defaultHoldKey,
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
let vocabulary: string[] = []
let history: DictationHistoryItem[] = []
let templates: TextTemplate[] = []
let clipboardHistory: ClipboardHistoryItem[] = []
let localDatabase: LocalDatabase | null = null
let secretVault: SecretVault | null = null
let protectedStorageManager: ProtectedStorageManager | null = null
let permissionSetup: PermissionSetupState | null = null
const updateService = new SignedUpdateService(
  electronUpdater.autoUpdater,
  async () => app.isPackaged && isCurrentApplicationSigned(),
  new StructuredLogger('updates', new ConsoleDiagnosticSink()),
  undefined,
  () => app.getVersion()
)
let isQuitting = false
let applicationResourcesDisposed = false
let isProgrammaticOverlayMove = false
let overlayMoveSaveTimer: ReturnType<typeof setTimeout> | null = null
let overlayDragTimer: ReturnType<typeof setInterval> | null = null
let overlayDragSafetyTimer: ReturnType<typeof setTimeout> | null = null
const recordingOperations = new Map<string, { abort: AbortController; finish?: ReturnType<RecordingService['finish']> }>()
const activeApplicationByOperation = new Map<string, Awaited<ReturnType<typeof activeApplications.getActiveApplication>>>()
let latestEditorInput: InternalEditorDocumentInput | null = null
let overlayHiddenUntilRecording = false
let keyboardHookFailure: string | null = null
let holdKeyPressed = false
let holdReleaseWatchdog: ReturnType<typeof setInterval> | null = null
let holdReleaseProbePending = false
let activeHoldKeyCode: number = UiohookKey.CtrlRight
let hotkeyCaptureActive = false
let hotkeyCaptureSafetyTimer: ReturnType<typeof setTimeout> | null = null
let shortcutConflicts: string[] = []
let modifierLayoutShortcutLatched = false
let keyboardLayoutShortcutSuspended = false
const modifierGestureState = new ModifierGestureState()
let manualCorrectionModifierPressed: number | null = null
let manualCorrectionModifierUsed = false
let manualCorrectionModifierStartedDictation = false
let manualCorrectionModifierHoldTimer: ReturnType<typeof setTimeout> | null = null

dictationMachine.subscribe((snapshot) => synchronizeLegacyPresentation(snapshot))
if (e2eTestMode) Reflect.set(globalThis, '__lumaTestInput', { down: handleGlobalKeyDown, up: handleGlobalKeyUp })
internalEditor.setHandler((input) => {
  latestEditorInput = input
  showWindow()
  mainWindow?.webContents.send(IPC.internalEditorText, {
    originalText: input.originalText,
    text: input.text,
    applicationName: input.activeApplication.applicationName,
    insertionMode: input.insertionMode
  })
})
commandUi.setListener(async (event, text) => {
  if (event === 'open-settings') {
    showWindow()
    return
  }
  if (event === 'clear-editor') {
    latestEditorInput = null
    mainWindow?.webContents.send(IPC.internalEditorText, {
      originalText: '',
      text: '',
      insertionMode: 'internal-editor'
    })
    return
  }
  if (event === 'undo-editor') {
    showWindow('editor')
    mainWindow?.webContents.send(IPC.editorCommand, 'undo')
    return
  }
  if (!text) return
  const note: DictationHistoryItem = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    text,
    durationMs: 0,
    latencyMs: 0,
    insertion: 'skipped'
  }
  history = [
    note,
    ...history
  ].slice(0, 100)
  await saveAppState()
})
commandUi.setConfirmationListener(async (commandId) => {
  const options: MessageBoxOptions = {
    type: 'warning',
    buttons: ['Отмена', 'Выполнить'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Подтверждение голосовой команды',
    message:
      commandId === 'clear-editor'
        ? 'Очистить текст во встроенном редакторе?'
        : 'Выполнить потенциально опасную команду?'
  }
  const result = mainWindow
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options)
  return result.response === 1
})

interface PersistedAppState {
  overlayPlacement: OverlayPlacement
  preferences: AppPreferences
  vocabulary: string[]
  history: DictationHistoryItem[]
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 900,
    height: 640,
    minWidth: 760,
    minHeight: 560,
    show: false,
    backgroundColor: process.platform === 'darwin' ? '#00000000' : '#f3f3f5',
    ...(process.platform === 'win32'
      ? { icon: path.join(app.getAppPath(), 'assets', 'branding', 'cure-voicer.ico') }
      : {}),
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          vibrancy: 'under-window' as const,
          visualEffectState: 'active' as const
        }
      : {
          titleBarStyle: 'default' as const,
          backgroundMaterial: 'mica' as const
        }),
    webPreferences: {
      preload: path.join(currentDirectory, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })

  window.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      window.hide()
    }
  })

  // The Dock icon exists only while a window does, so it follows both.
  window.on('hide', updateDockVisibility)
  window.on('show', updateDockVisibility)

  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
    updateDockVisibility()
  })

  hardenWindow(window, rendererPolicy)

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(path.join(currentDirectory, '../renderer/index.html'))
  }

  return window
}

function createOverlayWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 140,
    height: 30,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    closable: false,
    focusable: false,
    acceptFirstMouse: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(currentDirectory, '../preload/overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })

  window.setAlwaysOnTop(true, process.platform === 'darwin' ? 'floating' : 'normal')
  if (process.platform === 'darwin') {
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  hardenWindow(window, rendererPolicy)

  window.webContents.once('did-finish-load', () => {
    window.webContents.send(IPC.overlayState, currentState)
    window.webContents.send(IPC.overlayPreferencesChanged, preferences)
    positionOverlay(window)
    if (
      preferences.onboardingCompleted &&
      productModeHasDictation(preferences.productMode) &&
      preferences.showOverlayWhenIdle
    ) {
      window.showInactive()
    }
  })

  window.on('move', () => {
    if (isProgrammaticOverlayMove) return
    if (overlayMoveSaveTimer) clearTimeout(overlayMoveSaveTimer)
    overlayMoveSaveTimer = setTimeout(() => {
      if (window.isDestroyed()) return
      const { x, y } = window.getBounds()
      overlayPlacement = { mode: 'custom', x, y }
      void saveOverlayPlacement()
      mainWindow?.webContents.send(IPC.overlayPlacementChanged, overlayPlacement)
    }, 180)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(new URL('/overlay.html', process.env.ELECTRON_RENDERER_URL).toString())
  } else {
    void window.loadFile(path.join(currentDirectory, '../renderer/overlay.html'))
  }

  return window
}

function createTray(): Tray {
  const iconFile =
    process.platform === 'win32'
      ? 'cure-voicer-tray-windows.png'
      : 'cure-voicer-trayTemplate.png'
  const icon = nativeImage
    .createFromPath(
      path.join(
        app.getAppPath(),
        'assets',
        'branding',
        iconFile
      )
    )

  if (icon.isEmpty()) throw new Error('Could not create Luma tray icon')
  if (process.platform === 'darwin') icon.setTemplateImage(true)

  const appTray = new Tray(icon)
  appTray.setToolTip('Luma')
  appTray.on('click', () => {
    if (trayMenu) appTray.popUpContextMenu(trayMenu)
  })
  appTray.on('right-click', () => {
    if (trayMenu) appTray.popUpContextMenu(trayMenu)
  })
  rebuildTrayMenu(appTray)
  return appTray
}

function rebuildTrayMenu(appTray = tray): void {
  if (!appTray) return

  const stateLabels: Record<RecordingState, string> = {
    idle: 'Начать запись',
    starting: 'Подготовка микрофона…',
    recording: 'Остановить запись',
    transcribing: 'Транскрибация…',
    error: 'Повторить запись'
  }

  const dictationEnabled = productModeHasDictation(preferences.productMode)
  const updateStatus = updateService.currentStatus
  const updateLabel = updateStatus.state === 'downloaded'
    ? `Установить обновление${updateStatus.availableVersion ? ` ${updateStatus.availableVersion}` : ''}…`
    : updateStatus.state === 'checking'
      ? 'Проверяю обновления…'
      : updateStatus.state === 'downloading'
        ? `Загрузка обновления ${Math.round(updateStatus.progress ?? 0)}%…`
        : 'Проверить обновления…'
  trayMenu = Menu.buildFromTemplate([
    {
      label: preferences.onboardingCompleted && !dictationEnabled
        ? 'Автокоррекция клавиатуры включена'
        : preferences.onboardingCompleted
        ? stateLabels[currentState]
        : 'Завершить настройку…',
      enabled:
        !dictationEnabled
          ? false
          : !preferences.onboardingCompleted ||
        (currentState !== 'starting' && currentState !== 'transcribing'),
      click: preferences.onboardingCompleted ? requestRecordingToggle : () => showWindow()
    },
    { type: 'separator' },
    { label: 'Настройки…', click: () => showWindow() },
    {
      label: updateLabel,
      enabled: updateStatus.state !== 'checking' && updateStatus.state !== 'downloading',
      click: () => {
        if (updateStatus.state === 'downloaded') {
          void confirmAndInstallUpdate()
          return
        }
        showWindow('clipboard')
        void updateService.checkForUpdates()
      }
    },
    {
      label: 'Выйти',
      click: quitApplication
    }
  ])
}

function registerIpc(): void {
  ipcMain.handle(IPC.getAppInfo, (event): AppInfo => {
    assertSettingsSender(event)
    return {
      version: app.getVersion(),
      platform: process.platform,
      accelerator: preferences.accelerator,
      recordingsDirectory: recordingService.recordingsDirectory,
      asrEngine: asrEngine.id,
      overlayPlacement,
      preferences,
      globalInputAvailable: isGlobalInputAvailable(),
      permissionSetupRequired: permissionSetupRequired(),
      vocabulary,
      history,
      smartCorrection: smartCorrectionService.status,
      asrStatus: asrEngine.status,
      shortcutConflicts,
      templates,
      clipboardHistory
    }
  })

  ipcMain.handle(IPC.getOverlayInfo, (event) => {
    assertOverlaySender(event)
    return { preferences }
  })

  ipcMain.handle(IPC.getUpdateStatus, (event) => {
    assertSettingsSender(event)
    return updateService.currentStatus
  })

  ipcMain.handle(IPC.checkForUpdates, async (event) => {
    assertSettingsSender(event)
    return updateService.checkForUpdates()
  })

  ipcMain.handle(IPC.installUpdate, (event) => {
    assertSettingsSender(event)
    return updateService.installDownloadedUpdate()
  })

  ipcMain.handle(IPC.openReleasesPage, async (event) => {
    assertSettingsSender(event)
    await shell.openExternal(releasesPageUrl)
  })

  ipcMain.handle(IPC.setRecordingState, (event, state: RecordingState, sessionId?: string) => {
    assertSettingsSender(event)
    const validatedState = recordingStateSchema.parse(state)
    if (!productModeHasDictation(preferences.productMode) && validatedState !== 'idle') {
      throw new Error('Dictation is disabled in keyboard-only mode')
    }
    if (sessionId !== undefined && dictationSessionIdSchema.parse(sessionId) !== dictationMachine.snapshot.operationId) return
    synchronizeLegacyRecordingEvent(validatedState)
  })

  ipcMain.handle(IPC.beginDictation, async (event, sessionId: string) => {
    assertSettingsSender(event)
    if (!productModeHasDictation(preferences.productMode)) {
      throw new Error('Dictation is disabled in keyboard-only mode')
    }
    const operationId = dictationSessionIdSchema.parse(sessionId)
    if (recordingOperations.has(operationId)) throw new Error('Dictation session ID is already in use')
    const snapshot = dictationMachine.snapshot
    if (!isTerminalDictationState(snapshot.state)) {
      throw new Error('Another dictation operation is already active')
    }
    dictationMachine.dispatch({ type: 'START', operationId })
    recordingOperations.set(operationId, { abort: new AbortController() })
    const activeApplication = await activeApplications.getActiveApplication().catch(() => ({
      platform:
        process.platform === 'darwin' || process.platform === 'win32'
          ? process.platform
          : 'unknown',
      capturedAt: new Date().toISOString()
    } as const))
    if (dictationMachine.snapshot.operationId === operationId && !recordingOperations.get(operationId)?.abort.signal.aborted) {
      activeApplicationByOperation.set(operationId, activeApplication)
    }
  })

  ipcMain.handle(IPC.cancelDictation, (event, sessionId?: string) => {
    assertSettingsSender(event)
    if (sessionId !== undefined && dictationSessionIdSchema.parse(sessionId) !== dictationMachine.snapshot.operationId) return
    cancelActiveDictation('user-request', false)
  })

  ipcMain.handle(IPC.transformText, async (event, request: unknown) => {
    assertSettingsSender(event)
    const validated = transformTextRequestSchema.parse(request)
    const result = await transformations.transform(validated.text, {
      operationId: randomUUID(),
      presetId: validated.presetId,
      targetLanguage: validated.targetLanguage,
      customInstruction: validated.customInstruction,
      preferredTerms: vocabulary,
      allowExternalService: false
    })
    return {
      transformedText: result.transformedText,
      changed: result.changed,
      durationMs: result.durationMs
    }
  })

  ipcMain.handle(IPC.insertEditorText, async (event, request: unknown) => {
    assertSettingsSender(event)
    const { text } = textRequestSchema.parse(request)
    const editorInput = latestEditorInput
    if (!editorInput) throw new Error('There is no editor target to restore')
    await applicationActivator.activate(editorInput.activeApplication)
    return insertion.insertText(text, {
      operationId: randomUUID(),
      requestedMode:
        preferences.insertionMode === 'internal-editor'
          ? 'keyboard'
          : preferences.insertionMode,
      activeApplication: editorInput.activeApplication,
      originalText: editorInput.originalText,
      blockedApplicationIds: preferences.blockedApplicationIds,
      allowFallback: true
    })
  })

  ipcMain.on(IPC.setAudioLevel, (event, level: number) => {
    assertSettingsSender(event)
    const validatedLevel = audioLevelSchema.parse(level)
    overlayWindow?.webContents.send(
      IPC.overlayAudioLevel,
      validatedLevel
    )
  })

  ipcMain.handle(
    IPC.finishRecording,
    async (event, payload: PcmRecordingPayload) => {
      assertSettingsSender(event)
      if (!productModeHasDictation(preferences.productMode)) {
        throw new Error('Dictation is disabled in keyboard-only mode')
      }
      const validatedPayload = pcmRecordingPayloadSchema.parse(payload)
      if (dictationMachine.snapshot.operationId !== validatedPayload.sessionId) throw new Error('Audio belongs to a stale dictation session')
      const operation = recordingOperations.get(validatedPayload.sessionId)
      if (!operation || operation.abort.signal.aborted) throw new Error('Dictation was cancelled')
      if (operation.finish) return operation.finish

      const operationId = validatedPayload.sessionId
      operation.finish = (async () => {
        prepareMachineForAudio(operationId)
      const activeApplication = activeApplicationByOperation.get(operationId) ?? {
        platform:
          process.platform === 'darwin' || process.platform === 'win32'
            ? process.platform
            : 'unknown',
        capturedAt: new Date().toISOString()
      }
      const integration = await integrations.resolve(
        activeApplication,
        preferences.integrationRules
      )
      const insertionMode =
        preferences.insertionMode === 'keyboard'
          ? integration.strategy.preferredMode
          : preferences.insertionMode
      const isIde = integration.integrationId === 'vscode' || integration.integrationId === 'jetbrains'
      const transformationPresetId = integration.matchedRuleId
        ? integration.transformationPresetId ?? 'none'
        : isIde
          ? 'none'
          : preferences.transformationPresetId !== 'none'
            ? preferences.transformationPresetId
            : preferences.smartCorrectionEnabled
              ? integration.transformationPresetId ?? 'none'
              : 'none'

      if (operation.abort.signal.aborted) throw new Error('Dictation was cancelled')
      const transcription = recordingService.finish(validatedPayload, {
        autoPaste: preferences.autoPaste,
        keepRecording: preferences.keepRecordings,
        preferredTerms: vocabulary,
        smartCorrectionEnabled: preferences.smartCorrectionEnabled,
        signal: operation.abort.signal,
        operationId,
        activeApplication,
        insertionMode,
        blockedApplicationIds: preferences.blockedApplicationIds,
        transformationPresetId
      })
      try {
        const result = await transcription
        if (operation.abort.signal.aborted || dictationMachine.snapshot.operationId !== operationId) throw new Error('Dictation was cancelled')
        completeMachineFromLegacyResult(operationId, result.transcript, result.insertion)
        if (result.transcript && preferences.historyEnabled) {
          history = [
            {
              id: randomUUID(),
              createdAt: new Date().toISOString(),
              text: result.transcript,
              durationMs: validatedPayload.durationMs,
              latencyMs: result.latencyMs,
              insertion: result.insertion
            },
            ...history
          ].slice(0, 100)
          await saveAppState()
        }
        if (
          result.transcript &&
          result.insertion === 'clipboard' &&
          preferences.clipboardHistoryEnabled
        ) {
          await addClipboardHistoryItem(result.transcript, activeApplication)
        }
        return result
      } catch (error) {
        failMachineOperation(operationId, error)
        throw error
      }
      })().finally(() => {
        recordingOperations.delete(operationId)
        activeApplicationByOperation.delete(operationId)
      })
      return operation.finish
    }
  )

  ipcMain.handle(
    IPC.setOverlayPlacement,
    async (event, mode: OverlayPlacementMode) => {
      assertSettingsSender(event)
      const validatedMode = overlayPlacementModeSchema.parse(mode)
      overlayPlacement = { mode: validatedMode }
      await saveOverlayPlacement()
      positionOverlay()
      mainWindow?.webContents.send(IPC.overlayPlacementChanged, overlayPlacement)
      return overlayPlacement
    }
  )

  ipcMain.handle(
    IPC.updatePreferences,
    async (event, patch: Partial<AppPreferences>) => {
      assertSettingsSender(event)
      const automaticUpdatesPreviouslyEnabled = preferences.automaticUpdatesEnabled
      preferences = await applyPreferencePatch(legacyPreferencesPatchSchema.parse(patch))
      applyVoiceCommandPreferences()
      clipboardHistory = preferences.clipboardHistoryEnabled
        ? localDatabase?.listClipboardHistory(preferences.clipboardRetentionDays) ?? []
        : []
      await saveAppState()
      overlayWindow?.webContents.send(IPC.overlayPreferencesChanged, preferences)
      updateOverlayState(currentState)
      rebuildTrayMenu()
      if (automaticUpdatesPreviouslyEnabled !== preferences.automaticUpdatesEnabled) {
        void updateService.start(preferences.automaticUpdatesEnabled)
      }
      return preferences
    }
  )

  ipcMain.handle(IPC.requestGlobalInputAccess, (event, options?: unknown) => {
    assertSettingsSender(event)
    if (process.platform !== 'darwin') return true
    const validated = requestGlobalInputAccessSchema.parse(options)
    // A plain status refresh must never prompt: the renderer calls this on
    // every window focus. Only an explicit user action passes `prompt`.
    const granted = validated?.prompt
      ? accessibilityPermission.requestPromptOnce()
      : accessibilityPermission.isGranted()
    if (granted) {
      if (preferences.onboardingCompleted && !hotkeyCaptureActive) {
        configureRecordingActivation(preferences)
      }
    } else {
      watchAccessibilityPermission()
    }
    return granted
  })

  ipcMain.handle(IPC.openSystemSettings, async (event, kind: unknown) => {
    assertSettingsSender(event)
    const validatedKind = permissionSettingsKindSchema.parse(kind)
    const target =
      process.platform === 'darwin'
        ? validatedKind === 'microphone'
          ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
          : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        : validatedKind === 'microphone'
          ? 'ms-settings:privacy-microphone'
          : 'ms-settings:easeofaccess'
    await shell.openExternal(target)
  })

  ipcMain.handle(IPC.completeOnboarding, async (event, hideWindow = false) => {
    assertSettingsSender(event)
    booleanValueSchema.parse(hideWindow)
    preferences = { ...preferences, onboardingCompleted: true }
    if (productModeHasDictation(preferences.productMode) && !e2eTestMode) {
      void asrEngine.prepare?.().catch((error) => {
        console.warn('Could not prepare local ASR after onboarding', error)
      })
    }
    await saveAppState()
    prewarmKeyboardInput()
    try {
      configureRecordingActivation(preferences)
    } catch (error) {
      console.warn('Could not configure recording activation after onboarding', error)
    }
    overlayWindow?.webContents.send(IPC.overlayPreferencesChanged, preferences)
    updateOverlayState('idle')
    rebuildTrayMenu()
    if (hideWindow) mainWindow?.hide()
    return preferences
  })

  ipcMain.handle(IPC.setHotkeyCapture, (event, active: boolean) => {
    assertSettingsSender(event)
    setHotkeyCapture(booleanValueSchema.parse(active))
    return isGlobalInputAvailable()
  })

  ipcMain.handle(IPC.addVocabularyTerm, async (event, rawTerm: string) => {
    assertSettingsSender(event)
    const term = sanitizeVocabularyTerm(vocabularyTermSchema.parse(rawTerm))
    if (!vocabulary.some((item) => item.localeCompare(term, undefined, { sensitivity: 'accent' }) === 0)) {
      vocabulary = [...vocabulary, term].sort((left, right) => left.localeCompare(right))
      await saveAppState()
    }
    return vocabulary
  })

  ipcMain.handle(IPC.removeVocabularyTerm, async (event, rawTerm: string) => {
    assertSettingsSender(event)
    const term = vocabularyTermSchema.parse(rawTerm)
    vocabulary = vocabulary.filter((item) => item !== term)
    await saveAppState()
    return vocabulary
  })

  ipcMain.handle(IPC.removeHistoryEntry, async (event, id: string) => {
    assertSettingsSender(event)
    const validatedId = historyIdSchema.parse(id)
    history = history.filter((item) => item.id !== validatedId)
    await saveAppState()
    return history
  })

  ipcMain.handle(IPC.clearHistory, async (event) => {
    assertSettingsSender(event)
    history = []
    await saveAppState()
  })

  ipcMain.handle(IPC.upsertTemplate, async (event, request: unknown) => {
    assertSettingsSender(event)
    const value = templateRequestSchema.parse(request)
    const existing = templates.find((item) => item.id === value.id)
    const now = new Date().toISOString()
    const template: TextTemplate = {
      ...value,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }
    localDatabase?.upsertTemplate(template)
    templates = localDatabase?.listTemplates() ?? [template, ...templates]
    if (preferences.onboardingCompleted && !hotkeyCaptureActive) configureRecordingActivation(preferences)
    return templates
  })

  ipcMain.handle(IPC.removeTemplate, (event, id: unknown) => {
    assertSettingsSender(event)
    const validatedId = historyIdSchema.parse(id)
    localDatabase?.removeTemplate(validatedId)
    templates = templates.filter((item) => item.id !== validatedId)
    if (preferences.onboardingCompleted && !hotkeyCaptureActive) configureRecordingActivation(preferences)
    return templates
  })

  ipcMain.handle(IPC.clearClipboardHistory, (event) => {
    assertSettingsSender(event)
    localDatabase?.clearClipboardHistory()
    clipboardHistory = []
  })

  ipcMain.handle(IPC.exportSettings, async (event) => {
    assertSettingsSender(event)
    const options: Electron.SaveDialogOptions = {
      title: 'Экспорт настроек Luma',
      defaultPath: 'cure-voicer-settings.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      preferences,
      overlayPlacement,
      vocabulary,
      templates
    }, null, 2), { mode: 0o600 })
    return true
  })

  ipcMain.handle(IPC.importSettings, async (event) => {
    assertSettingsSender(event)
    const options: Electron.OpenDialogOptions = {
      title: 'Импорт настроек Luma',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    const filePath = result.filePaths[0]
    if (result.canceled || !filePath) return null
    const imported = JSON.parse(await readFile(filePath, 'utf8')) as unknown
    if (!imported || typeof imported !== 'object' || !('preferences' in imported)) {
      throw new Error('Invalid Luma settings file')
    }
    preferences = await applyPreferencePatch(
      legacyPreferencesPatchSchema.parse(imported.preferences)
    )
    if ('vocabulary' in imported && Array.isArray(imported.vocabulary)) {
      vocabulary = imported.vocabulary
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter(Boolean)
        .slice(0, 500)
    }
    if ('templates' in imported && Array.isArray(imported.templates)) {
      for (const candidate of imported.templates.slice(0, 500)) {
        const parsed = templateRequestSchema.safeParse(candidate)
        if (!parsed.success) continue
        const existing = templates.find((item) => item.id === parsed.data.id)
        const now = new Date().toISOString()
        localDatabase?.upsertTemplate({
          ...parsed.data,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now
        })
      }
      templates = localDatabase?.listTemplates() ?? templates
    }
    applyVoiceCommandPreferences()
    await saveAppState()
    overlayWindow?.webContents.send(IPC.overlayPreferencesChanged, preferences)
    return preferences
  })

  ipcMain.handle(IPC.listInstalledApplications, async (event) => {
    assertSettingsSender(event)
    installedApplicationsRequest ??= listInstalledApplications(loadApplicationIcon)
      .catch((error: unknown) => {
        installedApplicationsRequest = null
        throw error
      })
    return installedApplicationsRequest
  })

  ipcMain.handle(IPC.pickApplication, async (event) => {
    assertSettingsSender(event)
    const options: Electron.OpenDialogOptions = {
      title: 'Выбор приложения',
      defaultPath: process.platform === 'darwin' ? '/Applications' : undefined,
      properties: ['openFile'],
      filters: process.platform === 'darwin'
        ? [{ name: 'Applications', extensions: ['app'] }]
        : [{ name: 'Applications', extensions: ['exe'] }]
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    const filePath = result.filePaths[0]
    if (result.canceled || !filePath) return null
    const candidate = await describeApplicationBundle(filePath)
    if (!candidate) return null
    return {
      name: candidate.name,
      ruleId: candidate.ruleId,
      iconDataUrl: await loadApplicationIcon(candidate.iconPath).catch(() => undefined)
    }
  })

  ipcMain.handle(IPC.getDiagnosticReport, async (event) => {
    assertSettingsSender(event)
    return createDiagnosticReport()
  })

  ipcMain.handle(IPC.copyDiagnosticReport, async (event) => {
    assertSettingsSender(event)
    clipboard.writeText(JSON.stringify(await createDiagnosticReport(), null, 2))
  })

  ipcMain.handle(IPC.deleteAllUserData, async (event) => {
    assertSettingsSender(event)
    await deleteAllUserData()
  })

  ipcMain.handle(IPC.copyText, async (event, text: string) => {
    assertSettingsSender(event)
    const validatedText = copyTextSchema.parse(text)
    clipboard.writeText(validatedText)
    if (preferences.clipboardHistoryEnabled) {
      const activeApplication = await activeApplications.getActiveApplication().catch(() => undefined)
      await addClipboardHistoryItem(validatedText, activeApplication)
    }
  })

  ipcMain.handle(IPC.prepareAsr, async (event) => {
    assertSettingsSender(event)
    await asrEngine.prepare?.()
    return asrEngine.status
  })

  ipcMain.handle(IPC.prepareSmartCorrection, async (event) => {
    assertSettingsSender(event)
    return smartCorrectionService.prepare()
  })

  ipcMain.on(IPC.beginOverlayDrag, (event) => {
    assertOverlaySender(event)
    beginOverlayDrag()
  })

  ipcMain.on(IPC.endOverlayDrag, (event) => {
    assertOverlaySender(event)
    endOverlayDrag()
  })

  ipcMain.on(IPC.showOverlayMenu, (event) => {
    assertOverlaySender(event)
    showOverlayContextMenu()
  })

  ipcMain.on(IPC.overlayRecordingAction, (event, action: unknown) => {
    assertOverlaySender(event)
    if (action !== 'cancel' && action !== 'complete') {
      throw new Error('Invalid overlay recording action')
    }
    handleOverlayRecordingAction(action)
  })
}

function handleOverlayRecordingAction(action: OverlayRecordingAction): void {
  if (action === 'cancel') {
    cancelActiveDictation('overlay-cancel')
    return
  }
  if (currentState === 'starting' || currentState === 'recording') {
    sendRecordingCommand('stop')
  }
}

function assertTrustedSender(event: IpcMainInvokeEvent | IpcMainEvent): void {
  const senderUrl = event.senderFrame?.url
  if (!senderUrl || !isTrustedRendererUrl(senderUrl)) {
    throw new Error('Rejected IPC request from an untrusted renderer')
  }
}

let installedApplicationsRequest: Promise<InstalledApplication[]> | null = null

async function loadApplicationIcon(iconPath: string): Promise<string | undefined> {
  const icon = await app.getFileIcon(iconPath, { size: 'normal' })
  return icon.isEmpty() ? undefined : icon.toDataURL()
}

function assertSettingsSender(event: IpcMainInvokeEvent | IpcMainEvent): void {
  assertRendererRole(event, 'settings')
}

function assertOverlaySender(event: IpcMainInvokeEvent | IpcMainEvent): void {
  assertRendererRole(event, 'overlay')
}

function assertRendererRole(
  event: IpcMainInvokeEvent | IpcMainEvent,
  role: 'settings' | 'overlay'
): void {
  assertTrustedSender(event)
  const senderUrl = new URL(event.senderFrame?.url ?? '')
  const expectedPath = role === 'settings' ? '/index.html' : '/overlay.html'
  const matchesDevelopmentSettings =
    role === 'settings' && Boolean(process.env.ELECTRON_RENDERER_URL) && senderUrl.pathname === '/'
  if (!senderUrl.pathname.endsWith(expectedPath) && !matchesDevelopmentSettings) {
    throw new Error(`Rejected ${role} capability from another renderer`)
  }
}

function isTrustedRendererUrl(url: string): boolean {
  return rendererPolicy.isTrustedUrl(url)
}

function synchronizeLegacyRecordingEvent(state: RecordingState): void {
  const snapshot = dictationMachine.snapshot

  if (state === 'starting') {
    if (snapshot.state === 'starting') return
    if (isTerminalDictationState(snapshot.state)) {
      dictationMachine.dispatch({ type: 'START', operationId: randomUUID() })
    }
    return
  }

  const operationId = snapshot.operationId
  if (!operationId) return

  if (state === 'recording' && snapshot.state === 'starting') {
    dictationMachine.dispatch({ type: 'CAPTURE_READY', operationId })
    return
  }

  if (
    state === 'transcribing' &&
    (snapshot.state === 'recording' || snapshot.state === 'paused')
  ) {
    dictationMachine.dispatch({ type: 'STOP', operationId })
    return
  }

  if (state === 'error' && isActiveDictationState(snapshot.state)) {
    recordingOperations.get(operationId)?.abort.abort()
    dictationMachine.dispatch({
      type: 'FAIL',
      operationId,
      code: 'LEGACY_RENDERER_ERROR',
      recoverable: true
    })
    return
  }

  if (state === 'idle') {
    if (isActiveDictationState(snapshot.state)) {
      cancelActiveDictation('renderer-reset', false)
    }
    const terminal = dictationMachine.snapshot
    if (terminal.operationId && terminal.state !== 'idle') {
      dictationMachine.dispatch({
        type: 'RESET',
        operationId: terminal.operationId
      })
    }
  }
}

function prepareMachineForAudio(sessionId: string): string {
  let snapshot = dictationMachine.snapshot
  if (isTerminalDictationState(snapshot.state)) {
    const operationId = sessionId
    dictationMachine.dispatch({ type: 'START', operationId })
    dictationMachine.dispatch({ type: 'CAPTURE_READY', operationId })
    dictationMachine.dispatch({ type: 'STOP', operationId })
    snapshot = dictationMachine.snapshot
  }

  const operationId = snapshot.operationId
  if (!operationId) throw new Error('Dictation operation is missing')
  if (operationId !== sessionId) throw new Error('Audio belongs to a stale dictation session')
  if (snapshot.state === 'processing') {
    dictationMachine.dispatch({ type: 'AUDIO_READY', operationId })
  }
  if (dictationMachine.snapshot.state !== 'recognizing') {
    throw new Error(`Audio cannot be processed in state ${dictationMachine.snapshot.state}`)
  }
  return operationId
}

function completeMachineFromLegacyResult(
  operationId: string,
  transcript: string,
  insertionStatus: 'pasted' | 'clipboard' | 'skipped'
): void {
  if (!isCurrentMachineOperation(operationId, 'recognizing')) return
  dictationMachine.dispatch({
    type: 'TRANSCRIPTION_READY',
    operationId,
    text: transcript
  })

  if (!transcript || insertionStatus === 'skipped') {
    dictationMachine.dispatch({ type: 'COMPLETE', operationId })
    return
  }

  dictationMachine.dispatch({ type: 'INSERT', operationId })
  const outcome = insertionStatus === 'pasted' ? 'inserted' : 'copied'
  const result: InsertionResult = {
    operationId,
    providerId: 'legacy-clipboard',
    outcome,
    usedFallback: true,
    attempts: [
      {
        providerId: 'legacy-clipboard',
        outcome,
        durationMs: 0
      }
    ]
  }
  dictationMachine.dispatch({ type: 'INSERTION_COMPLETE', operationId, result })
}

function failMachineOperation(operationId: string, error: unknown): void {
  const snapshot = dictationMachine.snapshot
  if (snapshot.operationId !== operationId || !isActiveDictationState(snapshot.state)) return
  dictationMachine.dispatch({
    type: 'FAIL',
    operationId,
    code: errorCodeFor(error),
    recoverable: true
  })
}

function cancelActiveDictation(reason: string, notifyRenderer = true): void {
  const snapshot = dictationMachine.snapshot
  if (snapshot.operationId) {
    recordingOperations.get(snapshot.operationId)?.abort.abort()
    if (notifyRenderer) mainWindow?.webContents.send(IPC.recordingCommand, { type: 'cancel', sessionId: snapshot.operationId })
    activeApplicationByOperation.delete(snapshot.operationId)
    if (!recordingOperations.get(snapshot.operationId)?.finish) recordingOperations.delete(snapshot.operationId)
  }
  if (!snapshot.operationId || !isActiveDictationState(snapshot.state)) return
  dictationMachine.dispatch({
    type: 'CANCEL',
    operationId: snapshot.operationId,
    reason
  })
}

function isCurrentMachineOperation(operationId: string, state: DictationState): boolean {
  const snapshot = dictationMachine.snapshot
  return snapshot.operationId === operationId && snapshot.state === state
}

function isTerminalDictationState(state: DictationState): boolean {
  return state === 'idle' || state === 'completed' || state === 'error' || state === 'cancelled'
}

function isActiveDictationState(state: DictationState): boolean {
  return !isTerminalDictationState(state)
}

function synchronizeLegacyPresentation(snapshot: Readonly<DictationSnapshot>): void {
  const nextState: RecordingState =
    snapshot.state === 'idle' ||
    snapshot.state === 'completed' ||
    snapshot.state === 'cancelled'
      ? 'idle'
      : snapshot.state === 'starting'
        ? 'starting'
        : snapshot.state === 'recording' || snapshot.state === 'paused'
          ? 'recording'
          : snapshot.state === 'error'
            ? 'error'
            : 'transcribing'

  currentState = nextState
  rebuildTrayMenu()
  updateOverlayState(nextState)
}

function errorCodeFor(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  return 'DICTATION_PROCESSING_FAILED'
}

function requestRecordingToggle(): void {
  if (!preferences.onboardingCompleted) {
    showWindow()
    return
  }
  if (!productModeHasDictation(preferences.productMode)) return
  sendRecordingCommand('toggle')
}

function sendRecordingCommand(command: 'toggle' | 'start' | 'stop'): void {
  if (command === 'start' && holdKeyPressed) startHoldReleaseWatchdog()
  if (!productModeHasDictation(preferences.productMode) && command !== 'stop') return
  const shouldStart =
    command === 'start' ||
    (command === 'toggle' && (currentState === 'idle' || currentState === 'error'))
  const shouldStop =
    command === 'stop' || (command === 'toggle' && currentState === 'recording')

  if (shouldStart && (currentState === 'idle' || currentState === 'error')) {
    updateOverlayState('starting')
  } else if (shouldStop && (currentState === 'starting' || currentState === 'recording')) {
    updateOverlayState('transcribing')
  }

  if (!mainWindow || mainWindow.isDestroyed()) return
  const deliver = (): void => {
    mainWindow?.webContents.send(IPC.recordingCommand, command)
  }
  if (mainWindow.webContents.isLoadingMainFrame()) {
    mainWindow.webContents.once('did-finish-load', deliver)
    return
  }
  deliver()
}

function startHoldReleaseWatchdog(): void {
  if (holdReleaseWatchdog || process.platform !== 'darwin' || e2eTestMode || smokeTestMode) return
  holdReleaseWatchdog = setInterval(() => {
    if (!holdKeyPressed) {
      if (holdReleaseWatchdog) clearInterval(holdReleaseWatchdog)
      holdReleaseWatchdog = null
      return
    }
    if (holdReleaseProbePending) return
    holdReleaseProbePending = true
    const keycode = activeHoldKeyCode
    void platformTextInput.isPhysicalKeyDown(keycode).then((pressed) => {
      if (pressed === false && holdKeyPressed && activeHoldKeyCode === keycode) {
        holdKeyPressed = false
        sendRecordingCommand('stop')
      }
    }).catch(() => undefined).finally(() => { holdReleaseProbePending = false })
  }, 125)
  holdReleaseWatchdog.unref?.()
}

function handleGlobalKeyDown(event: UiohookKeyboardEvent): void {
  const modifierGesture = modifierGestureState.keyDown(event.keycode)
  if (modifierGesture.chordStarted) cancelManualCorrectionModifierTap()
  if (handleModifierLayoutShortcut(event)) {
    modifierGestureState.consumePressed()
    cancelManualCorrectionModifierTap()
    keyboardLayoutCorrection.reset()
    return
  }
  if (modifierGesture.consumed || modifierGestureState.isConsumed(event.keycode)) return
  if (handleManualCorrectionModifierKeyDown(event)) return
  if (matchesUiohookAccelerator(
    preferences.shortcutBindings['keyboard.correct-selection-or-word'] ?? '',
    event
  )) {
    return
  }
  if (isTextInsertionInProgress()) {
    keyboardLayoutCorrection.reset()
    return
  }
  if (productModeHasKeyboardCorrection(preferences.productMode)) {
    keyboardLayoutCorrection.observe(event, {
      scope: preferences.keyboardCorrectionScope,
      applicationIds: preferences.keyboardCorrectionApplicationIds,
      ignoredWords: preferences.keyboardCorrectionIgnoredWords
    })
  }
  if (!productModeHasDictation(preferences.productMode)) return
  if (preferences.activationMode !== 'hold') return
  if (event.keycode !== activeHoldKeyCode || holdKeyPressed) return
  holdKeyPressed = true
  sendRecordingCommand('start')
}

function handleGlobalKeyUp(event: UiohookKeyboardEvent): void {
  const modifierGesture = modifierGestureState.keyUp(event.keycode)
  if (modifierGesture.allReleased) modifierLayoutShortcutLatched = false
  const manualHandled = handleManualCorrectionModifierKeyUp(event)
  // Release ends a capture even when another modifier consumed the gesture or
  // an insertion is settling. Dropping this edge leaves hold-to-talk latched.
  if (event.keycode === activeHoldKeyCode && holdKeyPressed) {
    holdKeyPressed = false
    sendRecordingCommand('stop')
  }
  if (manualHandled || modifierGesture.consumed) return
}

function handleGlobalMouseUp(): void {
  cancelManualCorrectionModifierTap()
  if (
    isTextInsertionInProgress() ||
    !productModeHasKeyboardCorrection(preferences.productMode)
  ) return
  keyboardLayoutCorrection.prepare()
}

function configureRecordingActivation(nextPreferences: AppPreferences): void {
  if (holdKeyPressed) sendRecordingCommand('stop')
  globalShortcut.unregisterAll()
  shortcutConflicts = []
  stopKeyboardHook()
  // Integration tests drive the same renderer IPC with a synthetic microphone;
  // native event taps must not request OS trust or intercept the real keyboard.
  if (e2eTestMode || smokeTestMode) {
    activeHoldKeyCode = holdKeyCode(nextPreferences.holdKey)
    return
  }
  const dictationEnabled = productModeHasDictation(nextPreferences.productMode)
  const keyboardCorrectionEnabled = productModeHasKeyboardCorrection(nextPreferences.productMode)
  const modifierLayoutShortcut = parseModifierOnlyShortcut(
    nextPreferences.shortcutBindings['keyboard.switch-layout'] ?? ''
  )
  const manualCorrectionModifier = parseSingleModifierShortcut(
    nextPreferences.shortcutBindings['keyboard.correct-selection-or-word'] ?? ''
  )
  const needsKeyboardHook = keyboardCorrectionEnabled || (
    dictationEnabled && nextPreferences.activationMode === 'hold'
  ) || modifierLayoutShortcut !== null || manualCorrectionModifier !== null

  if (needsKeyboardHook) {
    if (process.platform === 'darwin' && !accessibilityPermission.isGranted()) {
      // Do not prompt here. Startup reaches this branch even when permission is
      // granted, because macOS answers the first trust check late.
      console.info(
        'Global keyboard features are waiting for macOS Accessibility permission'
      )
      watchAccessibilityPermission()
      registerSecondaryShortcuts(nextPreferences)
      return
    }
    stopAccessibilityPermissionMonitor()
    if (dictationEnabled) activeHoldKeyCode = holdKeyCode(nextPreferences.holdKey)
    void globalKeyboardHook.start(
      {
        keyDown: handleGlobalKeyDown,
        keyUp: handleGlobalKeyUp,
        mouseUp: handleGlobalMouseUp,
        ready: (backend) => {
          keyboardHookFailure = null
          console.info('Global keyboard hook started', {
            backend,
            dictationEnabled,
            keyboardCorrectionEnabled
          })
          if (keyboardCorrectionEnabled) keyboardLayoutCorrection.prepare()
        },
        failure: (error) => {
          // Reaching this point means the trust check already passed, so a
          // retry would fail the same way. Record it for diagnostics and the
          // settings UI instead of looping.
          keyboardHookFailure = error.name
          console.warn(
            'Global keyboard hook could not be started; shortcuts that need it are inactive',
            error.name
          )
        }
      },
      { observeMouseUp: keyboardCorrectionEnabled }
    )
  }

  if (!needsKeyboardHook) stopAccessibilityPermissionMonitor()

  if (
    dictationEnabled &&
    nextPreferences.activationMode === 'toggle' &&
    !globalShortcut.register(nextPreferences.accelerator, requestRecordingToggle)
  ) {
    throw new Error('Эта горячая клавиша уже занята другой программой')
  }
  registerSecondaryShortcuts(nextPreferences)
}

function registerSecondaryShortcuts(nextPreferences: AppPreferences): void {
  const actions: Record<string, () => void> = {
    'selection.transform': () => {
      void processSelectedText().catch((error) => {
        console.warn('Selected text processing failed', error)
      })
    },
    'editor.open': () => showWindow('editor'),
    'history.open': () => showWindow('history'),
    'keyboard.switch-layout': requestKeyboardLayoutSwitch,
    'keyboard.correct-selection-or-word': requestManualKeyboardLayoutCorrection,
    'dictation.cancel': () => cancelActiveDictation('shortcut'),
    'insertion.repeat': () => {
      void repeatLastInsertion().catch((error) => {
        console.warn('Could not repeat the last insertion', error)
      })
    },
    'dictation.preset': () => sendRecordingCommand('start')
  }
  for (const [actionId, accelerator] of Object.entries(nextPreferences.shortcutBindings)) {
    const callback = actions[actionId]
    if (
      callback &&
      accelerator &&
      !(actionId === 'keyboard.switch-layout' && parseModifierOnlyShortcut(accelerator)) &&
      !(actionId === 'keyboard.correct-selection-or-word' && parseSingleModifierShortcut(accelerator))
    ) {
      registerOptionalShortcut(accelerator, callback)
    }
  }
  for (const rule of nextPreferences.integrationRules) {
    if (!rule.enabled || !rule.shortcut) continue
    registerOptionalShortcut(rule.shortcut, () => {
      void processSelectedText(rule.id).catch((error) => {
        console.warn(`Integration shortcut failed: ${rule.id}`, error)
      })
    })
  }
  for (const template of templates) {
    if (!template.pinned || !template.shortcut) continue
    registerOptionalShortcut(template.shortcut, () => {
      void insertTemplate(template).catch((error) => {
        console.warn(`Template shortcut failed: ${template.id}`, error)
      })
    })
  }
}

function requestKeyboardLayoutSwitch(): void {
  void switchKeyboardLayoutFromShortcut().catch((error) => {
    console.warn('Could not switch the keyboard layout', describeInputHelperFailure(error))
  })
}

/**
 * Names the failure and, for a helper protocol error, its typed code. The code
 * distinguishes a missing permission from an unavailable input source, which
 * otherwise look identical in a user-supplied log. No text content is included.
 */
function describeInputHelperFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError'
  const code = Reflect.get(error, 'code')
  return typeof code === 'string' ? `${error.name}(${code})` : error.name
}

async function switchKeyboardLayoutFromShortcut(): Promise<void> {
  await gameLayoutGuard.run(() =>
    withKeyboardLayoutShortcutSuspended(() => platformTextInput.switchKeyboardLayout()))
}

async function withKeyboardLayoutShortcutSuspended<Result>(
  operation: () => Promise<Result>
): Promise<Result> {
  const accelerator = preferences.shortcutBindings['keyboard.switch-layout']?.trim()
  const modifierOnly = accelerator ? parseModifierOnlyShortcut(accelerator) !== null : false
  // If the user chose the same chord as the macOS input-source shortcut,
  // release our registration while emitting it to avoid calling ourselves.
  keyboardLayoutShortcutSuspended = true
  if (accelerator && !modifierOnly) globalShortcut.unregister(accelerator)
  try {
    return await operation()
  } finally {
    // The native helper has completed its input-source request by this point.
    // Keep only a single-frame guard against observing our own fallback events;
    // a longer cooldown drops intentional rapid modifier chords.
    await new Promise<void>((resolve) => setTimeout(resolve, 12))
    keyboardLayoutShortcutSuspended = false
    if (
      accelerator &&
      !modifierOnly &&
      !isQuitting &&
      !hotkeyCaptureActive &&
      preferences.shortcutBindings['keyboard.switch-layout']?.trim() === accelerator
    ) {
      registerOptionalShortcut(accelerator, requestKeyboardLayoutSwitch)
    }
  }
}

async function repeatLastInsertion(): Promise<void> {
  const text = history.find((item) => item.text.trim())?.text
  if (!text) throw new Error('There is no previous text to insert')
  const activeApplication = await activeApplications.getActiveApplication()
  await insertion.insertText(text, {
    operationId: randomUUID(),
    requestedMode:
      preferences.insertionMode === 'internal-editor'
        ? 'keyboard'
        : preferences.insertionMode,
    activeApplication,
    originalText: text,
    blockedApplicationIds: preferences.blockedApplicationIds,
    allowFallback: true
  })
}

async function insertTemplate(template: TextTemplate): Promise<void> {
  const activeApplication = await activeApplications.getActiveApplication()
  const resolution = await integrations.resolve(activeApplication, preferences.integrationRules)
  await insertion.insertText(template.text, {
    operationId: randomUUID(),
    requestedMode: resolution.strategy.preferredMode,
    activeApplication,
    originalText: template.text,
    blockedApplicationIds: preferences.blockedApplicationIds,
    allowFallback: true
  })
}

function applyVoiceCommandPreferences(): void {
  for (const [commandId, configuration] of Object.entries(preferences.voiceCommands)) {
    try {
      voiceCommands.configure(commandId, configuration)
    } catch (error) {
      console.warn(`Ignored unknown voice command preference: ${commandId}`, error)
    }
  }
}

function registerOptionalShortcut(accelerator: string, callback: () => void): void {
  if (!globalShortcut.register(accelerator, callback)) {
    shortcutConflicts.push(accelerator)
    console.warn(`Optional shortcut is unavailable: ${accelerator}`)
  }
}

async function processSelectedText(requiredRuleId?: string): Promise<void> {
  const activeApplication = await activeApplications.getActiveApplication()
  const integration = await integrations.resolve(
    activeApplication,
    preferences.integrationRules
  )
  if (requiredRuleId && integration.matchedRuleId !== requiredRuleId) return
  if (integration.strategy.blockReason) {
    throw new Error(integration.strategy.blockReason)
  }
  const presetId =
    integration.matchedRuleId && integration.transformationPresetId
      ? integration.transformationPresetId
      : preferences.transformationPresetId !== 'none'
      ? preferences.transformationPresetId
      : smartCorrectionService.status.state === 'ready'
        ? 'written-style'
        : 'remove-fillers'
  await selectedText.process(
    {
      operationId: randomUUID(),
      activeApplication
    },
    async (text) =>
      transformations
        .transform(text, {
          operationId: randomUUID(),
          presetId,
          activeApplication,
          preferredTerms: vocabulary,
          allowExternalService: false
        })
        .then((result) => result.transformedText)
  )
}

async function correctSelectedTextOrPendingWord(): Promise<void> {
  if (!await gameLayoutGuard.allowsLayoutChange()) {
    keyboardLayoutCorrection.reset()
    return
  }
  // This is an explicit user action, so per-app rules for automatic correction
  // do not block it. Secure fields and our own process remain protected by the service.
  if (await keyboardLayoutCorrection.correctPendingWord()) return

  const activeApplication = await activeApplications.getActiveApplication()
  if (!await gameLayoutGuard.allowsLayoutChange(activeApplication.processId)) return
  await selectedText.process(
    {
      operationId: randomUUID(),
      activeApplication
    },
    async (text) => {
      const conversion = convertTextKeyboardLayout(text)
      if (!conversion) throw new Error('Selected text has no Russian or English letters')
      const allowed = await gameLayoutGuard.run(() => withKeyboardLayoutShortcutSuspended(
        () => platformTextInput.ensureKeyboardLayout(conversion.targetLayout)
      ), activeApplication.processId)
      if (!allowed) throw new Error('Foreground application changed before layout correction')
      return conversion.replacement
    }
  )
}

function requestManualKeyboardLayoutCorrection(): void {
  void correctSelectedTextOrPendingWord().catch((error) => {
    console.warn(
      'Manual keyboard layout correction failed',
      error instanceof Error ? `${error.name}: ${error.message}` : 'UnknownError'
    )
  })
}

function requestPendingWordKeyboardLayoutCorrection(): void {
  // A single-modifier tap must never fall back to selection acquisition: that
  // path emits Copy and replacement shortcuts and is too destructive for an
  // easy-to-hit gesture. With no buffered unfinished word this is a safe no-op.
  void gameLayoutGuard.run(async () => {
    await keyboardLayoutCorrection.correctPendingWord()
  }).then((allowed) => {
    if (!allowed) keyboardLayoutCorrection.reset()
  }).catch((error) => {
    console.warn(
      'Pending word keyboard layout correction failed',
      error instanceof Error ? `${error.name}: ${error.message}` : 'UnknownError'
    )
  })
}

function setHotkeyCapture(active: boolean): void {
  if (hotkeyCaptureSafetyTimer) clearTimeout(hotkeyCaptureSafetyTimer)
  hotkeyCaptureSafetyTimer = null
  hotkeyCaptureActive = active

  if (active) {
    if (holdKeyPressed) sendRecordingCommand('stop')
    globalShortcut.unregisterAll()
    stopKeyboardHook()
    hotkeyCaptureSafetyTimer = setTimeout(() => setHotkeyCapture(false), 12_000)
    return
  }

  configureRecordingActivation(preferences)
}

function isGlobalInputAvailable(): boolean {
  return process.platform !== 'darwin' || accessibilityPermission.isGranted()
}

/**
 * Observes the permission without prompting. `AXIsProcessTrusted` reports a
 * false negative for a short while after launch even when the user already
 * granted access, so startup must wait for this watch instead of showing the
 * system dialog on the first negative answer.
 */
function watchAccessibilityPermission(): void {
  if (process.platform !== 'darwin') return
  accessibilityPermission.startWatching(
    () => {
      console.info('macOS Accessibility permission detected; starting global keyboard hook')
      try {
        configureRecordingActivation(preferences)
      } catch (error) {
        console.warn('Could not start global keyboard hook after permission grant', error)
      }
    },
    () =>
      !applicationResourcesDisposed &&
      preferences.onboardingCompleted &&
      !hotkeyCaptureActive &&
      requiresKeyboardHook(preferences)
  )
}

function stopAccessibilityPermissionMonitor(): void {
  accessibilityPermission.stopWatching()
}

/**
 * True when something the user already switched on needs a macOS permission
 * that is missing. Used to decide whether the setup window opens by itself.
 */
function permissionSetupRequired(): boolean {
  if (requiresKeyboardHook(preferences) && !isGlobalInputAvailable()) return true
  return microphoneSetupRequired()
}

/**
 * True only when the microphone was never asked for. A refusal is a decision,
 * and reopening the window over it every launch is exactly the nagging the
 * permission handling is meant to avoid; settings and diagnostics still show
 * the denied state.
 */
function microphoneSetupRequired(): boolean {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return false
  if (!productModeHasDictation(preferences.productMode)) return false
  return systemPreferences.getMediaAccessStatus('microphone') === 'not-determined'
}

function requiresKeyboardHook(nextPreferences: AppPreferences): boolean {
  return productModeHasKeyboardCorrection(nextPreferences.productMode) || (
    productModeHasDictation(nextPreferences.productMode) &&
    nextPreferences.activationMode === 'hold'
  ) || parseModifierOnlyShortcut(
    nextPreferences.shortcutBindings['keyboard.switch-layout'] ?? ''
  ) !== null || parseSingleModifierShortcut(
    nextPreferences.shortcutBindings['keyboard.correct-selection-or-word'] ?? ''
  ) !== null
}

function stopKeyboardHook(): void {
  if (holdReleaseWatchdog) clearInterval(holdReleaseWatchdog)
  holdReleaseWatchdog = null
  holdKeyPressed = false
  modifierLayoutShortcutLatched = false
  modifierGestureState.reset()
  resetManualCorrectionModifierState()
  keyboardLayoutCorrection.reset()
  globalKeyboardHook.stop()
}

function handleManualCorrectionModifierKeyDown(event: UiohookKeyboardEvent): boolean {
  const configuredKeyCode = manualCorrectionModifierKeyCode(
    preferences.shortcutBindings['keyboard.correct-selection-or-word'] ?? ''
  )
  if (configuredKeyCode === null) return false
  if (
    manualCorrectionModifierPressed !== null &&
    event.keycode !== manualCorrectionModifierPressed
  ) {
    cancelManualCorrectionModifierTap()
    return false
  }
  if (event.keycode !== configuredKeyCode) return false
  if (manualCorrectionModifierPressed === configuredKeyCode) return true

  manualCorrectionModifierPressed = configuredKeyCode
  manualCorrectionModifierUsed = false
  manualCorrectionModifierStartedDictation = false
  if (productModeHasKeyboardCorrection(preferences.productMode)) {
    keyboardLayoutCorrection.observe(event, {
      scope: preferences.keyboardCorrectionScope,
      applicationIds: preferences.keyboardCorrectionApplicationIds,
      ignoredWords: preferences.keyboardCorrectionIgnoredWords
    })
  }
  if (
    productModeHasDictation(preferences.productMode) &&
    preferences.activationMode === 'hold' &&
    activeHoldKeyCode === configuredKeyCode
  ) {
    manualCorrectionModifierHoldTimer = setTimeout(() => {
      manualCorrectionModifierHoldTimer = null
      if (
        manualCorrectionModifierPressed !== configuredKeyCode ||
        manualCorrectionModifierUsed
      ) return
      manualCorrectionModifierStartedDictation = true
      holdKeyPressed = true
      sendRecordingCommand('start')
    }, MANUAL_MODIFIER_HOLD_DELAY_MS)
  }
  return true
}

function handleManualCorrectionModifierKeyUp(event: UiohookKeyboardEvent): boolean {
  if (event.keycode !== manualCorrectionModifierPressed) return false
  const used = manualCorrectionModifierUsed
  const startedDictation = manualCorrectionModifierStartedDictation
  resetManualCorrectionModifierState()
  if (startedDictation) {
    holdKeyPressed = false
    sendRecordingCommand('stop')
  } else if (!used) {
    requestPendingWordKeyboardLayoutCorrection()
  }
  return true
}

function cancelManualCorrectionModifierTap(): void {
  if (manualCorrectionModifierPressed === null) return
  manualCorrectionModifierUsed = true
  if (manualCorrectionModifierHoldTimer) clearTimeout(manualCorrectionModifierHoldTimer)
  manualCorrectionModifierHoldTimer = null
}

function resetManualCorrectionModifierState(): void {
  if (manualCorrectionModifierHoldTimer) clearTimeout(manualCorrectionModifierHoldTimer)
  manualCorrectionModifierHoldTimer = null
  manualCorrectionModifierPressed = null
  manualCorrectionModifierUsed = false
  manualCorrectionModifierStartedDictation = false
}

function manualCorrectionModifierKeyCode(value: string): number | null {
  const shortcut = parseSingleModifierShortcut(value)
  if (!shortcut) return null
  const keyCodes: Record<SingleModifierShortcut, number> = {
    LeftOption: UiohookKey.Alt,
    RightOption: UiohookKey.AltRight,
    LeftControl: UiohookKey.Ctrl,
    RightControl: UiohookKey.CtrlRight,
    LeftCommand: UiohookKey.Meta,
    RightCommand: UiohookKey.MetaRight,
    LeftShift: UiohookKey.Shift,
    RightShift: UiohookKey.ShiftRight
  }
  return keyCodes[shortcut]
}

function handleModifierLayoutShortcut(event: UiohookKeyboardEvent): boolean {
  if (
    keyboardLayoutShortcutSuspended ||
    modifierLayoutShortcutLatched ||
    !isModifierKeyCode(event.keycode)
  ) {
    return false
  }
  const shortcut = parseModifierOnlyShortcut(
    preferences.shortcutBindings['keyboard.switch-layout'] ?? ''
  )
  if (!shortcut || !matchesModifierShortcut(shortcut, modifierGestureState.modifiers())) {
    return false
  }
  modifierLayoutShortcutLatched = true
  if (holdKeyPressed) {
    holdKeyPressed = false
    sendRecordingCommand('stop')
  }
  requestKeyboardLayoutSwitch()
  return true
}

function holdKeyCode(key: HoldKey): number {
  const codes: Record<HoldKey, number> = {
    'left-control': UiohookKey.Ctrl,
    'right-control': UiohookKey.CtrlRight,
    'left-option': UiohookKey.Alt,
    'right-option': UiohookKey.AltRight,
    'left-command': UiohookKey.Meta,
    'right-command': UiohookKey.MetaRight,
    'left-shift': UiohookKey.Shift,
    'right-shift': UiohookKey.ShiftRight,
    f6: UiohookKey.F6,
    f7: UiohookKey.F7,
    f8: UiohookKey.F8,
    f9: UiohookKey.F9,
    f10: UiohookKey.F10,
    f11: UiohookKey.F11,
    f12: UiohookKey.F12
  }
  return codes[key]
}

function updateOverlayState(state: RecordingState): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  if (!preferences.onboardingCompleted || !productModeHasDictation(preferences.productMode)) {
    overlayWindow.hide()
    return
  }

  if (state !== 'idle') overlayHiddenUntilRecording = false
  if (
    state === 'idle' &&
    (overlayHiddenUntilRecording || !preferences.showOverlayWhenIdle)
  ) {
    overlayWindow.hide()
    return
  }

  positionOverlay()
  overlayWindow.webContents.send(IPC.overlayState, state)
  overlayWindow.showInactive()
}

function beginOverlayDrag(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  endOverlayDrag()

  const startCursor = screen.getCursorScreenPoint()
  const [startX = 0, startY = 0] = overlayWindow.getPosition()
  overlayDragTimer = setInterval(() => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      endOverlayDrag()
      return
    }
    const cursor = screen.getCursorScreenPoint()
    overlayWindow.setPosition(
      startX + cursor.x - startCursor.x,
      startY + cursor.y - startCursor.y,
      false
    )
  }, 16)

  overlayDragSafetyTimer = setTimeout(endOverlayDrag, 15_000)
}

function endOverlayDrag(): void {
  if (overlayDragTimer) clearInterval(overlayDragTimer)
  if (overlayDragSafetyTimer) clearTimeout(overlayDragSafetyTimer)
  overlayDragTimer = null
  overlayDragSafetyTimer = null
}

function showOverlayContextMenu(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  endOverlayDrag()

  const menu = Menu.buildFromTemplate([
    { label: 'Настройки…', click: () => showWindow() },
    {
      label: 'Скрыть до следующей диктовки',
      enabled: currentState === 'idle' || currentState === 'error',
      click: () => {
        overlayHiddenUntilRecording = true
        overlayWindow?.hide()
      }
    },
    { type: 'separator' },
    {
      label: 'Выйти из Luma',
      click: quitApplication
    }
  ])
  menu.popup({ window: overlayWindow })
}

function positionOverlay(targetWindow = overlayWindow): void {
  if (!targetWindow) return
  const referencePoint =
    overlayPlacement.mode === 'custom' &&
    Number.isFinite(overlayPlacement.x) &&
    Number.isFinite(overlayPlacement.y)
      ? { x: overlayPlacement.x ?? 0, y: overlayPlacement.y ?? 0 }
      : screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(referencePoint)
  const bounds = targetWindow.getBounds()
  const margin = 16
  const defaultY = Math.round(
    display.workArea.y + display.workArea.height - bounds.height - 2
  )

  let x: number
  let y: number
  switch (overlayPlacement.mode) {
    case 'bottom-left':
      x = display.workArea.x + margin
      y = defaultY
      break
    case 'bottom-right':
      x = display.workArea.x + display.workArea.width - bounds.width - margin
      y = defaultY
      break
    case 'custom':
      x = clamp(
        Math.round(overlayPlacement.x ?? display.workArea.x + margin),
        display.workArea.x,
        display.workArea.x + display.workArea.width - bounds.width
      )
      y = clamp(
        Math.round(overlayPlacement.y ?? defaultY),
        display.workArea.y,
        display.workArea.y + display.workArea.height - bounds.height
      )
      break
    default:
      x = Math.round(display.workArea.x + (display.workArea.width - bounds.width) / 2)
      y = defaultY
  }

  if (targetWindow.getPosition()[0] === x && targetWindow.getPosition()[1] === y) return
  isProgrammaticOverlayMove = true
  targetWindow.setPosition(x, y, false)
  setTimeout(() => {
    isProgrammaticOverlayMove = false
  }, 120)
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function isPresetPlacement(
  value: unknown
): value is Exclude<OverlayPlacementMode, 'custom'> {
  return ['bottom-left', 'bottom-center', 'bottom-right'].includes(String(value))
}

function isInsertionMode(value: unknown): value is AppPreferences['insertionMode'] {
  return [
    'keyboard',
    'accessibility',
    'clipboard-safe',
    'clipboard-only',
    'internal-editor'
  ].includes(String(value))
}

function isTheme(value: unknown): value is AppPreferences['theme'] {
  return ['system', 'light', 'dark'].includes(String(value))
}

function isLocale(value: unknown): value is AppPreferences['locale'] {
  return ['system', 'ru', 'en'].includes(String(value))
}

async function loadAppState(): Promise<void> {
  try {
    await mkdir(app.getPath('userData'), { recursive: true })
    localDatabase = new LocalDatabase(databaseFilePath())
    const databaseState = localDatabase.loadApplicationState()
    let state: Partial<PersistedAppState> = databaseState ?? {}
    if (!databaseState) {
      const contents = await readFile(settingsFilePath(), 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return ''
        throw error
      })
      if (contents) state = JSON.parse(contents) as Partial<PersistedAppState>
    }
    const value = state.overlayPlacement
    if (value && isPresetPlacement(value.mode)) overlayPlacement = { mode: value.mode }
    else if (
      value?.mode === 'custom' &&
      Number.isFinite(value.x) &&
      Number.isFinite(value.y)
    ) {
      overlayPlacement = { mode: 'custom', x: value.x, y: value.y }
    }

    const stored = state.preferences
    const shortcutDefaultsNeedMigration = Boolean(
      stored && (
        typeof stored.shortcutDefaultsVersion !== 'number' ||
        stored.shortcutDefaultsVersion < SHORTCUT_DEFAULTS_VERSION
      )
    )
    if (stored) {
      preferences = {
        productMode: isProductMode(stored.productMode) ? stored.productMode : 'dictation',
        launchAtLogin: typeof stored.launchAtLogin === 'boolean' ? stored.launchAtLogin : false,
        activationMode: isRecordingActivationMode(stored.activationMode)
          ? stored.activationMode
          : 'hold',
        accelerator: isSupportedAccelerator(stored.accelerator)
          ? stored.accelerator
          : defaultAccelerator,
        holdKey: isHoldKey(stored.holdKey) ? stored.holdKey : defaultHoldKey,
        microphoneId: typeof stored.microphoneId === 'string' ? stored.microphoneId : '',
        autoPaste: typeof stored.autoPaste === 'boolean' ? stored.autoPaste : true,
        insertionMode: isInsertionMode(stored.insertionMode)
          ? stored.insertionMode
          : 'keyboard',
        blockedApplicationIds: Array.isArray(stored.blockedApplicationIds)
          ? stored.blockedApplicationIds
              .filter((value): value is string => typeof value === 'string')
              .map((value) => value.trim())
              .filter(Boolean)
              .slice(0, 500)
          : [],
        keyboardCorrectionScope:
          stored.keyboardCorrectionScope === 'only' ? 'only' : 'all-except',
        keyboardCorrectionApplicationIds: Array.isArray(stored.keyboardCorrectionApplicationIds)
          ? stored.keyboardCorrectionApplicationIds
              .filter((value): value is string => typeof value === 'string')
              .map((value) => value.trim())
              .filter(Boolean)
              .slice(0, 500)
          : [],
        keyboardCorrectionIgnoredWords: normalizeIgnoredWords(stored.keyboardCorrectionIgnoredWords),
        transformationPresetId:
          typeof stored.transformationPresetId === 'string' &&
          stored.transformationPresetId.trim().length > 0 &&
          stored.transformationPresetId.length <= 100
            ? stored.transformationPresetId
            : 'none',
        shortcutDefaultsVersion: SHORTCUT_DEFAULTS_VERSION,
        shortcutBindings: migrateShortcutBindings(
          isStringRecord(stored.shortcutBindings) ? stored.shortcutBindings : {},
          typeof stored.shortcutDefaultsVersion === 'number'
            ? stored.shortcutDefaultsVersion
            : 0
        ),
        voiceCommands: isVoiceCommandPreferences(stored.voiceCommands)
          ? stored.voiceCommands
          : {},
        integrationRules: isIntegrationRules(stored.integrationRules)
          ? stored.integrationRules
          : [],
        historyEnabled:
          typeof stored.historyEnabled === 'boolean' ? stored.historyEnabled : false,
        clipboardHistoryEnabled:
          typeof stored.clipboardHistoryEnabled === 'boolean'
            ? stored.clipboardHistoryEnabled
            : false,
        cloudProcessingEnabled:
          typeof stored.cloudProcessingEnabled === 'boolean'
            ? stored.cloudProcessingEnabled
            : false,
        automaticUpdatesEnabled:
          typeof stored.automaticUpdatesEnabled === 'boolean'
            ? stored.automaticUpdatesEnabled
            : true,
        clipboardRetentionDays:
          typeof stored.clipboardRetentionDays === 'number' &&
          Number.isInteger(stored.clipboardRetentionDays) &&
          stored.clipboardRetentionDays >= 1 &&
          stored.clipboardRetentionDays <= 365
            ? stored.clipboardRetentionDays
            : 7,
        theme: isTheme(stored.theme) ? stored.theme : 'system',
        locale: isLocale(stored.locale) ? stored.locale : 'system',
        keepRecordings:
          typeof stored.keepRecordings === 'boolean' ? stored.keepRecordings : false,
        showOverlayWhenIdle:
          typeof stored.showOverlayWhenIdle === 'boolean' ? stored.showOverlayWhenIdle : true,
        overlayMotion: isOverlayMotion(stored.overlayMotion)
          ? stored.overlayMotion
          : 'balanced',
        smartCorrectionEnabled:
          typeof stored.smartCorrectionEnabled === 'boolean'
            ? stored.smartCorrectionEnabled
            : false,
        autoStopSilenceMs:
          typeof stored.autoStopSilenceMs === 'number' &&
          Number.isInteger(stored.autoStopSilenceMs) &&
          stored.autoStopSilenceMs >= 0 &&
          stored.autoStopSilenceMs <= 30_000
            ? stored.autoStopSilenceMs
            : 0,
        onboardingCompleted:
          typeof stored.onboardingCompleted === 'boolean'
            ? stored.onboardingCompleted
            : false
      }
    }

    vocabulary = Array.isArray(state.vocabulary)
      ? state.vocabulary
          .filter((term): term is string => typeof term === 'string')
          .map((term) => term.trim())
          .filter(Boolean)
          .slice(0, 500)
      : []
    history = Array.isArray(state.history)
      ? state.history.filter(isHistoryItem).slice(0, 100)
      : []
    const normalizedState = { overlayPlacement, preferences, vocabulary, history }
    const imported = localDatabase.importLegacyOnce(normalizedState)
    if (!imported && shortcutDefaultsNeedMigration) {
      localDatabase.saveApplicationState(normalizedState)
    }
    templates = localDatabase.listTemplates()
    clipboardHistory = preferences.clipboardHistoryEnabled
      ? localDatabase.listClipboardHistory(preferences.clipboardRetentionDays)
      : []
  } catch (error) {
    console.warn('Could not load local application state', error)
  }
}

async function saveOverlayPlacement(): Promise<void> {
  await saveAppState()
}

async function saveAppState(): Promise<void> {
  const state: PersistedAppState = { overlayPlacement, preferences, vocabulary, history }
  if (!localDatabase) {
    await mkdir(app.getPath('userData'), { recursive: true })
    localDatabase = new LocalDatabase(databaseFilePath())
  }
  localDatabase.saveApplicationState(state)
}

async function applyPreferencePatch(patch: Partial<AppPreferences>): Promise<AppPreferences> {
  if (!patch || typeof patch !== 'object') throw new Error('Invalid preferences')
  const next = { ...preferences }

  if (patch.productMode !== undefined) {
    if (!isProductMode(patch.productMode)) throw new Error('Unsupported product mode')
    if (
      patch.productMode === 'keyboard' &&
      currentState !== 'idle' &&
      currentState !== 'error'
    ) {
      throw new Error('Stop the current dictation before enabling keyboard-only mode')
    }
    next.productMode = patch.productMode
  }

  if (patch.accelerator !== undefined) {
    if (!isSupportedAccelerator(patch.accelerator)) throw new Error('Unsupported hotkey')
    next.accelerator = patch.accelerator
  }
  if (patch.activationMode !== undefined) {
    if (!isRecordingActivationMode(patch.activationMode)) {
      throw new Error('Unsupported activation mode')
    }
    next.activationMode = patch.activationMode
  }
  if (patch.holdKey !== undefined) {
    if (!isHoldKey(patch.holdKey)) throw new Error('Unsupported hold key')
    next.holdKey = patch.holdKey
  }

  for (const key of [
    'launchAtLogin',
    'autoPaste',
    'historyEnabled',
    'clipboardHistoryEnabled',
    'cloudProcessingEnabled',
    'automaticUpdatesEnabled',
    'keepRecordings',
    'showOverlayWhenIdle',
    'smartCorrectionEnabled',
    'onboardingCompleted'
  ] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== 'boolean') throw new Error(`Invalid ${key}`)
      next[key] = patch[key]
    }
  }

  if (patch.microphoneId !== undefined) {
    if (typeof patch.microphoneId !== 'string' || patch.microphoneId.length > 512) {
      throw new Error('Invalid microphone')
    }
    next.microphoneId = patch.microphoneId
  }
  if (patch.overlayMotion !== undefined) {
    if (!isOverlayMotion(patch.overlayMotion)) throw new Error('Invalid overlay motion')
    next.overlayMotion = patch.overlayMotion
  }
  if (patch.insertionMode !== undefined) {
    if (!isInsertionMode(patch.insertionMode)) throw new Error('Invalid insertion mode')
    next.insertionMode = patch.insertionMode
  }
  if (patch.blockedApplicationIds !== undefined) {
    next.blockedApplicationIds = patch.blockedApplicationIds
  }
  if (patch.keyboardCorrectionScope !== undefined) {
    next.keyboardCorrectionScope = patch.keyboardCorrectionScope
  }
  if (patch.keyboardCorrectionApplicationIds !== undefined) {
    next.keyboardCorrectionApplicationIds = patch.keyboardCorrectionApplicationIds
  }
  if (patch.keyboardCorrectionIgnoredWords !== undefined) {
    next.keyboardCorrectionIgnoredWords = normalizeIgnoredWords(patch.keyboardCorrectionIgnoredWords)
    keyboardLayoutCorrection.reset()
  }
  if (patch.transformationPresetId !== undefined) {
    next.transformationPresetId = patch.transformationPresetId
  }
  if (patch.shortcutBindings !== undefined) {
    next.shortcutBindings = patch.shortcutBindings
  }
  if (patch.voiceCommands !== undefined) {
    next.voiceCommands = patch.voiceCommands
  }
  if (patch.integrationRules !== undefined) {
    next.integrationRules = patch.integrationRules
  }
  if (patch.clipboardRetentionDays !== undefined) {
    if (!Number.isInteger(patch.clipboardRetentionDays) || patch.clipboardRetentionDays < 1 || patch.clipboardRetentionDays > 365) {
      throw new Error('Invalid clipboard retention period')
    }
    next.clipboardRetentionDays = patch.clipboardRetentionDays
  }
  if (patch.theme !== undefined) {
    if (!isTheme(patch.theme)) throw new Error('Invalid theme')
    next.theme = patch.theme
  }
  if (patch.locale !== undefined) {
    if (!isLocale(patch.locale)) throw new Error('Invalid locale')
    next.locale = patch.locale
  }
  if (patch.autoStopSilenceMs !== undefined) {
    if (
      !Number.isInteger(patch.autoStopSilenceMs) ||
      patch.autoStopSilenceMs < 0 ||
      patch.autoStopSilenceMs > 30_000
    ) {
      throw new Error('Invalid auto-stop silence duration')
    }
    next.autoStopSilenceMs = patch.autoStopSilenceMs
  }

  if (next.launchAtLogin !== preferences.launchAtLogin) {
    app.setLoginItemSettings({ openAtLogin: next.launchAtLogin })
  }

  const activationChanged =
    next.productMode !== preferences.productMode ||
    next.activationMode !== preferences.activationMode ||
    next.accelerator !== preferences.accelerator ||
    next.holdKey !== preferences.holdKey ||
    next.shortcutBindings !== preferences.shortcutBindings ||
    next.integrationRules !== preferences.integrationRules
  if (activationChanged && next.onboardingCompleted && !hotkeyCaptureActive) {
    try {
      configureRecordingActivation(next)
    } catch (error) {
      configureRecordingActivation(preferences)
      throw error
    }
  }
  if (
    patch.productMode !== undefined &&
    productModeHasDictation(next.productMode) &&
    !e2eTestMode
  ) {
    void asrEngine.prepare?.().catch((error) => {
      console.warn('Could not prepare local ASR after enabling dictation', error)
    })
  }
  return next
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return Boolean(
    value &&
    typeof value === 'object' &&
    Object.entries(value).every(
      ([key, entry]) => key.length <= 100 && typeof entry === 'string' && entry.length <= 100
    )
  )
}

function isVoiceCommandPreferences(
  value: unknown
): value is AppPreferences['voiceCommands'] {
  return Boolean(
    value &&
    typeof value === 'object' &&
    Object.values(value).every(
      (entry) =>
        entry &&
        typeof entry === 'object' &&
        'enabled' in entry &&
        typeof entry.enabled === 'boolean' &&
        'phrases' in entry &&
        Array.isArray(entry.phrases) &&
        entry.phrases.every((phrase: unknown) => typeof phrase === 'string')
    )
  )
}

function isIntegrationRules(value: unknown): value is AppPreferences['integrationRules'] {
  return Boolean(
    Array.isArray(value) &&
    value.every(
      (rule) =>
        rule &&
        typeof rule === 'object' &&
        'id' in rule &&
        typeof rule.id === 'string' &&
        'match' in rule &&
        typeof rule.match === 'string' &&
        'enabled' in rule &&
        typeof rule.enabled === 'boolean' &&
        'blocked' in rule &&
        typeof rule.blocked === 'boolean'
    )
  )
}

function isSupportedAccelerator(value: unknown): value is string {
  return [
    defaultAccelerator,
    'CommandOrControl+Option+Space',
    'CommandOrControl+Shift+D'
  ].includes(String(value))
}

function isOverlayMotion(value: unknown): value is OverlayMotion {
  return ['calm', 'balanced', 'expressive'].includes(String(value))
}

function isRecordingActivationMode(
  value: unknown
): value is AppPreferences['activationMode'] {
  return ['toggle', 'hold'].includes(String(value))
}

function isHoldKey(value: unknown): value is HoldKey {
  return [
    'left-control',
    'right-control',
    'left-option',
    'right-option',
    'left-command',
    'right-command',
    'left-shift',
    'right-shift',
    'f6',
    'f7',
    'f8',
    'f9',
    'f10',
    'f11',
    'f12'
  ].includes(String(value))
}

function sanitizeVocabularyTerm(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Введите слово или термин')
  const term = value.replace(/\s+/g, ' ').trim()
  if (!term || term.length > 80) throw new Error('Термин должен содержать от 1 до 80 символов')
  if (vocabulary.length >= 500) throw new Error('В словаре может быть не более 500 терминов')
  return term
}

function isHistoryItem(value: unknown): value is DictationHistoryItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<DictationHistoryItem>
  return (
    typeof item.id === 'string' &&
    typeof item.createdAt === 'string' &&
    typeof item.text === 'string' &&
    typeof item.durationMs === 'number' &&
    typeof item.latencyMs === 'number' &&
    ['pasted', 'clipboard', 'skipped'].includes(String(item.insertion))
  )
}

function settingsFilePath(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

function databaseFilePath(): string {
  return path.join(app.getPath('userData'), 'cure-voicer.sqlite3')
}

async function createDiagnosticReport(): Promise<import('../shared/contracts').DiagnosticReport> {
  const activeApplication = await activeApplications.getActiveApplication().catch(() => ({
    platform: process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'unknown',
    capturedAt: new Date().toISOString()
  } as const))
  const integration = await integrations.resolve(activeApplication, preferences.integrationRules)
  const available = await insertion.availableModes({
    operationId: randomUUID(),
    requestedMode: preferences.insertionMode,
    activeApplication,
    blockedApplicationIds: preferences.blockedApplicationIds,
    allowFallback: true
  })
  const microphone = process.platform === 'darwin' || process.platform === 'win32'
    ? systemPreferences.getMediaAccessStatus('microphone')
    : 'unknown'
  return {
    generatedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? 'unknown',
    nodeVersion: process.versions.node,
    platform: process.platform,
    architecture: process.arch,
    osRelease: os.release(),
    permissions: {
      microphone,
      globalInput: isGlobalInputAvailable(),
      globalInputBackend: globalKeyboardHook.activeBackend,
      ...(keyboardHookFailure ? { globalInputFailure: keyboardHookFailure } : {})
    },
    shortcuts: {
      configured: Object.keys(preferences.shortcutBindings).length,
      conflicts: [...shortcutConflicts]
    },
    insertion: { configured: preferences.insertionMode, available },
    recognition: { provider: asrEngine.id, state: asrEngine.status.state },
    activeIntegrationId: integration.integrationId,
    protectedStorageAvailable: secretVault?.isAvailable() ?? false,
    storage: {
      historyEnabled: preferences.historyEnabled,
      historyEntries: history.length,
      clipboardHistoryEnabled: preferences.clipboardHistoryEnabled,
      clipboardEntries: clipboardHistory.length,
      templates: templates.length
    }
  }
}

async function deleteAllUserData(): Promise<void> {
  cancelActiveDictation('delete-user-data')
  localDatabase?.close()
  localDatabase = null
  const userData = path.resolve(app.getPath('userData'))
  const targets = [
    databaseFilePath(),
    `${databaseFilePath()}-wal`,
    `${databaseFilePath()}-shm`,
    settingsFilePath(),
    path.join(userData, 'recordings'),
    path.join(userData, 'models'),
    path.join(userData, 'secrets')
  ]
  for (const target of targets) {
    const resolved = path.resolve(target)
    if (resolved !== userData && !resolved.startsWith(`${userData}${path.sep}`)) {
      throw new Error('Refused to remove a path outside the application data directory')
    }
    await rm(resolved, { recursive: true, force: true })
  }
  app.relaunch()
  app.exit(0)
}

async function addClipboardHistoryItem(
  text: string,
  activeApplication?: ActiveApplicationContext
): Promise<void> {
  if (!preferences.clipboardHistoryEnabled || isPotentiallySensitiveText(text)) return
  if (activeApplication?.isSecureField) return
  const identities = [
    activeApplication?.applicationId,
    activeApplication?.applicationName,
    activeApplication?.executablePath
  ].filter((value): value is string => Boolean(value))
  if (
    identities.some((identity) =>
      preferences.blockedApplicationIds.some(
        (blocked) => blocked.toLocaleLowerCase() === identity.toLocaleLowerCase()
      )
    )
  ) return
  const item: ClipboardHistoryItem = {
    id: randomUUID(),
    text,
    createdAt: new Date().toISOString(),
    applicationId: activeApplication?.applicationId ?? activeApplication?.applicationName
  }
  localDatabase?.addClipboardItem(item)
  clipboardHistory = localDatabase?.listClipboardHistory(preferences.clipboardRetentionDays) ?? [item, ...clipboardHistory].slice(0, 100)
}

/**
 * Luma lives in the menu bar, so it hides its Dock icon. While a window is
 * open that costs the user Cmd+Tab and Mission Control: switching to another
 * app left settings unreachable except through the tray. The icon is therefore
 * shown for as long as a window is.
 */
function updateDockVisibility(): void {
  if (process.platform !== 'darwin') return
  const windowVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
  if (windowVisible) void app.dock?.show()
  else app.dock?.hide()
}

function showWindow(pane?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    const replacement = createWindow()
    mainWindow = replacement
    replacement.once('ready-to-show', () => {
      if (replacement.isDestroyed()) return
      replacement.show()
      replacement.focus()
      updateDockVisibility()
      if (pane) replacement.webContents.send(IPC.settingsNavigate, pane)
    })
    return
  }

  const window = mainWindow
  if (window.webContents.isLoadingMainFrame()) {
    window.once('ready-to-show', () => {
      if (window.isDestroyed()) return
      window.show()
      window.focus()
      updateDockVisibility()
      if (pane) window.webContents.send(IPC.settingsNavigate, pane)
    })
    return
  }

  window.show()
  window.focus()
  updateDockVisibility()
  if (pane) window.webContents.send(IPC.settingsNavigate, pane)
}

async function confirmAndInstallUpdate(): Promise<void> {
  const status = updateService.currentStatus
  if (status.state !== 'downloaded') return
  const options: MessageBoxOptions = {
    type: 'info',
    buttons: ['Позже', 'Перезапустить и установить'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
    title: 'Обновление Luma',
    message: status.availableVersion
      ? `Версия ${status.availableVersion} готова к установке.`
      : 'Обновление готово к установке.',
    detail: 'Приложение закроется, установит обновление и запустится снова.'
  }
  const result = mainWindow
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options)
  if (result.response === 1) updateService.installDownloadedUpdate()
}

function quitApplication(): void {
  if (isQuitting) return
  isQuitting = true
  disposeApplicationResources()

  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.destroy()
  mainWindow = null
  overlayWindow = null
  tray?.destroy()
  tray = null
  trayMenu = null

  // This menu action is explicitly a full exit. `app.exit` guarantees that a
  // background tray or native hook cannot keep the Electron process alive.
  app.exit(0)
}

function disposeApplicationResources(): void {
  if (applicationResourcesDisposed) return
  applicationResourcesDisposed = true
  cancelActiveDictation('application-quit')
  if (hotkeyCaptureSafetyTimer) clearTimeout(hotkeyCaptureSafetyTimer)
  if (overlayMoveSaveTimer) clearTimeout(overlayMoveSaveTimer)
  hotkeyCaptureSafetyTimer = null
  overlayMoveSaveTimer = null
  accessibilityPermission.dispose()
  globalShortcut.unregisterAll()
  stopKeyboardHook()
  endOverlayDrag()
  asrEngine.dispose?.()
  platformTextInput.dispose()
  smartCorrectionService.dispose()
  updateService.stop()
  localDatabase?.close()
  localDatabase = null
}

if (!hasSingleInstanceLock) {
  // Normally another Luma is already running and owns the tray. A lock left
  // behind by a crash or a force quit produces the same answer, and the app
  // would then exit with no window and no tray for no visible reason, so say so
  // rather than disappearing silently.
  console.warn(
    'Another Luma instance already holds the single-instance lock; exiting. ' +
    'If no other Luma is running, remove SingletonLock from the user data directory.'
  )
  app.quit()
}

registerApplicationLifecycle({
  start: async () => {
    if (!hasSingleInstanceLock) return
    if (process.platform === 'win32') app.setAppUserModelId('com.curevoicer.desktop')
    if (process.platform === 'darwin') app.dock?.hide()
    logStartupStage('loading-state')
    await loadAppState()
    protectedStorageManager = new ProtectedStorageManager({
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
      encryptString: (value) => safeStorage.encryptString(value),
      decryptString: (value) => safeStorage.decryptString(value)
    })
    secretVault = protectedStorageManager.createVault(path.join(app.getPath('userData'), 'secrets'))
    permissionSetup = new PermissionSetupState(
      path.join(app.getPath('userData'), 'permission-setup.json')
    )
    applyVoiceCommandPreferences()

    logStartupStage('registering-ipc')
    registerIpc()

    // Global input is brought up before the first Chromium session or window.
    // It depends only on preferences, and macOS can block session creation
    // behind a Keychain prompt for the Safe Storage item; starting here keeps
    // shortcuts, layout switching and layout correction alive regardless.
    if (preferences.onboardingCompleted) {
      logStartupStage('activating-global-input')
      try {
        configureRecordingActivation(preferences)
      } catch (error) {
        console.warn('Could not configure recording activation', error)
      }
    }

    logStartupStage('creating-session')
    session.defaultSession.setPermissionRequestHandler(
      (webContents, permission, callback, details) => {
        if (permission !== 'media' || !('mediaTypes' in details)) {
          callback(false)
          return
        }

        const mediaTypes = details.mediaTypes ?? []
        const isAudioOnly = mediaTypes.every((type) => type === 'audio')
        callback(
          isAudioOnly && isTrustedRendererUrl(webContents.getURL())
        )
      }
    )

    void updateService.start(preferences.automaticUpdatesEnabled)
    updateService.subscribe((status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.updateStatusChanged, status)
      }
      rebuildTrayMenu()
    })
    smartCorrectionService.onStatusChanged((status) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send(IPC.smartCorrectionStatusChanged, status)
    })
    asrEngine.onStatusChanged?.((status) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send(IPC.asrStatusChanged, status)
    })
    await smartCorrectionService.refreshStatus()
    await asrEngine.refreshStatus?.()
    logStartupStage('creating-windows')
    mainWindow = createWindow()
    // Open on first run, and again whenever a feature the user already enabled
    // cannot run for want of a permission. An unsigned build loses its
    // Accessibility grant on every update, and leaving the window closed made
    // the app look broken with the explanation buried two panes deep.
    // Offered once per version: a trust check cannot tell a refusal from a
    // permission never asked for, and an unsigned build loses its grant exactly
    // when the version changes.
    const setupNeeded = permissionSetupRequired()
    const offerSetup = setupNeeded && await (permissionSetup?.shouldOffer(app.getVersion()) ?? false)
    // Permission states only; nothing about what the user types or records.
    console.info('Luma permission state', {
      globalInput: isGlobalInputAvailable(),
      microphone: process.platform === 'darwin' || process.platform === 'win32'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown',
      setupNeeded,
      offerSetup
    })
    if (!preferences.onboardingCompleted || offerSetup) {
      if (offerSetup) void permissionSetup?.record(app.getVersion())
      const onboardingWindow = mainWindow
      onboardingWindow.once('ready-to-show', () => {
        if (onboardingWindow.isDestroyed()) return
        onboardingWindow.show()
        onboardingWindow.focus()
        updateDockVisibility()
      })
    }
    overlayWindow = createOverlayWindow()
    tray = createTray()
    // The Carbon input-source helper is warmed only once the app is fully up.
    // Spawning it during the first milliseconds of launch can leave it without
    // a usable input-source list.
    if (preferences.onboardingCompleted) prewarmKeyboardInput()
    // Reads what the user's own layouts put on each key. The built-in US and
    // ЙЦУКЕН table stays in place when this fails.
    void loadMacKeyboardLayoutMap().then((installed) => {
      if (installed) console.info('Using the native keyboard map for layout conversion')
    })

    if (smokeTestMode) {
      await Promise.all([
        waitForRendererLoad(mainWindow),
        waitForRendererLoad(overlayWindow)
      ])
      console.info('CURE_VOICER_SMOKE_OK')
      quitApplication()
      return
    }

    if (
      !e2eTestMode &&
      preferences.onboardingCompleted &&
      productModeHasDictation(preferences.productMode)
    ) {
      void asrEngine.prepare?.().catch((error) => {
        console.error('Could not prepare local ASR engine', error)
      })
      if (preferences.smartCorrectionEnabled) {
        void smartCorrectionService.prepare().catch((error) => {
          console.warn('Could not prepare smart correction', error)
        })
      }
    }

    // Clicking the Dock icon must reopen settings; without this the icon is
    // present while a window is open but does nothing once it is hidden.
    app.on('activate', () => showWindow())

    logStartupStage('ready')
  },
  secondInstance: () => {
    // The tray app does not open settings for repeated launches.
  },
  beforeQuit: () => {
    isQuitting = true
  },
  willQuit: disposeApplicationResources,
  windowAllClosed: () => {
    // Tray apps intentionally stay alive on both desktop platforms.
    if (e2eTestMode) app.quit()
  },
  fatal: (error) => {
    console.error('Luma failed to start', error)
    isQuitting = true
    app.exit(1)
  }
})

/**
 * Records how far startup got and how long it took. A stage that never reports
 * is the one that blocked, which is how a pending macOS Keychain or permission
 * dialog becomes visible in a user-supplied log. Only stage names and elapsed
 * milliseconds are written: never transcripts, clipboard, audio or secrets.
 */
function logStartupStage(stage: string): void {
  console.info('Luma startup stage', {
    stage,
    elapsedMs: Date.now() - startupBeganAt
  })
}

function waitForRendererLoad(window: BrowserWindow): Promise<void> {
  if (!window.webContents.isLoadingMainFrame()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    window.webContents.once('did-finish-load', () => resolve())
    window.webContents.once('did-fail-load', (_event, code, description) => {
      reject(new Error(`Renderer failed to load (${code}): ${description}`))
    })
  })
}

function prewarmKeyboardInput(): void {
  if (process.platform !== 'darwin' || e2eTestMode) return
  void platformTextInput.getActiveKeyboardLayout().catch((error) => {
    console.warn(
      'Could not prewarm keyboard input helper',
      error instanceof Error ? error.name : 'UnknownError'
    )
  })
}

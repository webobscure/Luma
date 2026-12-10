export const IPC = {
  getAppInfo: 'app:get-info',
  getOverlayInfo: 'overlay:get-info',
  setRecordingState: 'recording:set-state',
  beginDictation: 'recording:begin',
  setAudioLevel: 'recording:set-audio-level',
  finishRecording: 'recording:finish',
  cancelDictation: 'recording:cancel',
  recordingCommand: 'recording:command',
  overlayState: 'overlay:state',
  overlayAudioLevel: 'overlay:audio-level',
  setOverlayPlacement: 'overlay:set-placement',
  overlayPlacementChanged: 'overlay:placement-changed',
  beginOverlayDrag: 'overlay:begin-drag',
  endOverlayDrag: 'overlay:end-drag',
  showOverlayMenu: 'overlay:show-menu',
  overlayRecordingAction: 'overlay:recording-action',
  overlayPreferencesChanged: 'overlay:preferences-changed',
  updatePreferences: 'settings:update-preferences',
  requestGlobalInputAccess: 'permissions:request-global-input',
  openSystemSettings: 'permissions:open-system-settings',
  completeOnboarding: 'onboarding:complete',
  setHotkeyCapture: 'settings:set-hotkey-capture',
  addVocabularyTerm: 'settings:add-vocabulary-term',
  removeVocabularyTerm: 'settings:remove-vocabulary-term',
  removeHistoryEntry: 'settings:remove-history-entry',
  clearHistory: 'settings:clear-history',
  upsertTemplate: 'templates:upsert',
  removeTemplate: 'templates:remove',
  clearClipboardHistory: 'clipboard-history:clear',
  exportSettings: 'settings:export',
  importSettings: 'settings:import',
  listInstalledApplications: 'settings:list-installed-applications',
  pickApplication: 'settings:pick-application',
  getDiagnosticReport: 'diagnostics:get-report',
  copyDiagnosticReport: 'diagnostics:copy-report',
  deleteAllUserData: 'settings:delete-all-user-data',
  copyText: 'settings:copy-text',
  prepareAsr: 'models:prepare-asr',
  prepareSmartCorrection: 'models:prepare-smart-correction',
  smartCorrectionStatusChanged: 'models:smart-correction-status-changed',
  asrStatusChanged: 'models:asr-status-changed',
  internalEditorText: 'editor:open-text',
  editorCommand: 'editor:command',
  transformText: 'editor:transform-text',
  insertEditorText: 'editor:insert-text',
  settingsNavigate: 'settings:navigate',
  getUpdateStatus: 'updates:get-status',
  checkForUpdates: 'updates:check',
  installUpdate: 'updates:install',
  openReleasesPage: 'updates:open-releases-page',
  updateStatusChanged: 'updates:status-changed'
} as const

export type RecordingState =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'transcribing'
  | 'error'

export type OverlayPlacementMode =
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'custom'

export interface OverlayPlacement {
  mode: OverlayPlacementMode
  x?: number
  y?: number
}

export type OverlayMotion = 'calm' | 'balanced' | 'expressive'

export type RecordingActivationMode = 'toggle' | 'hold'

export type SmartCorrectionState =
  | 'not-downloaded'
  | 'downloaded'
  | 'downloading'
  | 'loading'
  | 'ready'
  | 'error'

export interface SmartCorrectionStatus {
  state: SmartCorrectionState
  progress: number
  modelName: string
  modelSizeBytes: number
  error?: string
}

export interface AsrStatus {
  state: SmartCorrectionState
  progress: number
  engine: string
  modelName: string
  modelSizeBytes: number
  error?: string
}

export type UpdateState =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error'

export interface UpdateStatus {
  state: UpdateState
  currentVersion: string
  availableVersion?: string
  progress?: number
  reason?: 'disabled-by-user' | 'unsigned-or-development-build'
  errorCode?: 'UPDATE_CHECK_FAILED' | 'UPDATE_OPERATION_FAILED'
}

export type HoldKey =
  | 'left-control'
  | 'right-control'
  | 'left-option'
  | 'right-option'
  | 'left-command'
  | 'right-command'
  | 'left-shift'
  | 'right-shift'
  | 'f6'
  | 'f7'
  | 'f8'
  | 'f9'
  | 'f10'
  | 'f11'
  | 'f12'

export type RecordingCommand = 'toggle' | 'start' | 'stop' | { type: 'cancel'; sessionId: string }
export type OverlayRecordingAction = 'cancel' | 'complete'

export type PermissionSettingsKind = 'microphone' | 'accessibility'

export type ProductMode = 'dictation' | 'dictation-keyboard' | 'keyboard'
export type KeyboardCorrectionScope = 'all-except' | 'only'

export interface AppPreferences {
  productMode: ProductMode
  launchAtLogin: boolean
  activationMode: RecordingActivationMode
  accelerator: string
  holdKey: HoldKey
  microphoneId: string
  autoPaste: boolean
  insertionMode: import('./types/insertion').InsertionMode
  blockedApplicationIds: string[]
  keyboardCorrectionScope: KeyboardCorrectionScope
  keyboardCorrectionApplicationIds: string[]
  keyboardCorrectionIgnoredWords: string[]
  transformationPresetId: string
  shortcutDefaultsVersion: number
  shortcutBindings: Record<string, string>
  voiceCommands: Record<string, { enabled: boolean; phrases: string[] }>
  integrationRules: import('./types/integrations').AppIntegrationRule[]
  historyEnabled: boolean
  clipboardHistoryEnabled: boolean
  cloudProcessingEnabled: boolean
  automaticUpdatesEnabled: boolean
  clipboardRetentionDays: number
  theme: 'system' | 'light' | 'dark'
  locale: 'system' | 'ru' | 'en'
  keepRecordings: boolean
  showOverlayWhenIdle: boolean
  overlayMotion: OverlayMotion
  smartCorrectionEnabled: boolean
  autoStopSilenceMs: number
  onboardingCompleted: boolean
}

export interface TextTemplate {
  id: string
  name: string
  text: string
  pinned: boolean
  shortcut?: string
  createdAt: string
  updatedAt: string
}

export interface ClipboardHistoryItem {
  id: string
  text: string
  createdAt: string
  applicationId?: string
}

export interface DiagnosticReport {
  generatedAt: string
  appVersion: string
  electronVersion: string
  nodeVersion: string
  platform: NodeJS.Platform
  architecture: string
  osRelease: string
  permissions: {
    microphone: string
    globalInput: boolean
    /** Which observer is actually delivering global keys, if any. */
    globalInputBackend?: 'native' | 'uiohook' | 'none'
    /** Error name when no global input observer could be started. */
    globalInputFailure?: string
  }
  shortcuts: {
    configured: number
    conflicts: string[]
  }
  insertion: {
    configured: import('./types/insertion').InsertionMode
    available: import('./types/insertion').InsertionMode[]
  }
  recognition: {
    provider: string
    state: string
  }
  activeIntegrationId: string
  protectedStorageAvailable: boolean
  storage: {
    historyEnabled: boolean
    historyEntries: number
    clipboardHistoryEnabled: boolean
    clipboardEntries: number
    templates: number
  }
}

export interface DictationHistoryItem {
  id: string
  createdAt: string
  text: string
  durationMs: number
  latencyMs: number
  insertion: TextInsertionStatus
}

export interface AppInfo {
  version: string
  platform: NodeJS.Platform
  accelerator: string
  recordingsDirectory: string
  asrEngine: string
  overlayPlacement: OverlayPlacement
  preferences: AppPreferences
  globalInputAvailable: boolean
  /** A feature the user enabled cannot run without a permission macOS withholds. */
  permissionSetupRequired?: boolean
  vocabulary: string[]
  history: DictationHistoryItem[]
  smartCorrection: SmartCorrectionStatus
  asrStatus: AsrStatus
  shortcutConflicts: string[]
  templates: TextTemplate[]
  clipboardHistory: ClipboardHistoryItem[]
}

export interface OverlayInfo {
  preferences: AppPreferences
}

export interface PcmRecordingPayload {
  sessionId: string
  samples: Uint8Array
  sampleRate: 16000
  durationMs: number
}

export type TextInsertionStatus = 'pasted' | 'clipboard' | 'skipped'

export interface RecordingResult {
  recordingPath: string
  transcript: string
  engine: string
  latencyMs: number
  insertion: TextInsertionStatus
}

export interface TransformTextRequest {
  text: string
  presetId: string
  targetLanguage?: string
  customInstruction?: string
}

export interface TransformTextResponse {
  transformedText: string
  changed: boolean
  durationMs: number
}

export interface InternalEditorPayload {
  originalText: string
  text: string
  applicationName?: string
  insertionMode: string
}

export type EditorCommand = 'undo'

export interface InstalledApplication {
  name: string
  /** Value stored in `keyboardCorrectionApplicationIds` for this application. */
  ruleId: string
  iconDataUrl?: string
}

export interface NativeRecordingSnapshot {
  state: RecordingState
  sessionId?: string | null
  revision: number
  error?: string
  cancelled?: boolean
  result?: RecordingResult
}
export interface NativeAudioApi {
  command(command: 'start' | 'stop' | 'toggle' | 'cancel', sessionId?: string): Promise<NativeRecordingSnapshot>
  status(): Promise<NativeRecordingSnapshot>
  onStatus(callback: (snapshot: NativeRecordingSnapshot) => void): () => void
  devices(): Promise<Array<{ id: string; label: string; available: boolean }>>
  requestPermission(): Promise<boolean>
  permissionStatus(): Promise<string>
}
export interface CureVoicerApi {
  /** Present when the background host owns capture and recognition. */
  nativeAudio?: NativeAudioApi
  getAppInfo(): Promise<AppInfo>
  setRecordingState(state: RecordingState, sessionId?: string): Promise<void>
  beginDictation(sessionId: string): Promise<void>
  setAudioLevel(level: number): void
  finishRecording(payload: PcmRecordingPayload): Promise<RecordingResult>
  cancelDictation(sessionId?: string): Promise<void>
  setOverlayPlacement(mode: Exclude<OverlayPlacementMode, 'custom'>): Promise<OverlayPlacement>
  updatePreferences(patch: Partial<AppPreferences>): Promise<AppPreferences>
  requestGlobalInputAccess(options?: { prompt?: boolean }): Promise<boolean>
  openSystemSettings(kind: PermissionSettingsKind): Promise<void>
  completeOnboarding(hideWindow?: boolean): Promise<AppPreferences>
  setHotkeyCapture(active: boolean): Promise<boolean>
  addVocabularyTerm(term: string): Promise<string[]>
  removeVocabularyTerm(term: string): Promise<string[]>
  removeHistoryEntry(id: string): Promise<DictationHistoryItem[]>
  clearHistory(): Promise<void>
  upsertTemplate(template: Pick<TextTemplate, 'id' | 'name' | 'text' | 'pinned' | 'shortcut'>): Promise<TextTemplate[]>
  removeTemplate(id: string): Promise<TextTemplate[]>
  clearClipboardHistory(): Promise<void>
  exportSettings(): Promise<boolean>
  importSettings(): Promise<AppPreferences | null>
  listInstalledApplications(): Promise<InstalledApplication[]>
  pickApplication(): Promise<InstalledApplication | null>
  getDiagnosticReport(): Promise<DiagnosticReport>
  copyDiagnosticReport(): Promise<void>
  deleteAllUserData(): Promise<void>
  copyText(text: string): Promise<void>
  prepareAsr(): Promise<AsrStatus>
  prepareSmartCorrection(): Promise<SmartCorrectionStatus>
  getUpdateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateStatus>
  installUpdate(): Promise<boolean>
  openReleasesPage(): Promise<void>
  beginOverlayDrag(): void
  endOverlayDrag(): void
  showOverlayMenu(): void
  onRecordingCommand(callback: (command: RecordingCommand) => void): () => void
  onOverlayState(callback: (state: RecordingState) => void): () => void
  onOverlayAudioLevel(callback: (level: number) => void): () => void
  onOverlayPlacementChanged(callback: (placement: OverlayPlacement) => void): () => void
  onOverlayPreferencesChanged(callback: (preferences: AppPreferences) => void): () => void
  onSmartCorrectionStatusChanged(
    callback: (status: SmartCorrectionStatus) => void
  ): () => void
  onAsrStatusChanged(callback: (status: AsrStatus) => void): () => void
  onUpdateStatusChanged(callback: (status: UpdateStatus) => void): () => void
  onInternalEditorText(callback: (payload: InternalEditorPayload) => void): () => void
  onEditorCommand(callback: (command: EditorCommand) => void): () => void
  transformText(request: TransformTextRequest): Promise<TransformTextResponse>
  insertEditorText(text: string): Promise<import('./types/insertion').InsertionResult>
  onSettingsNavigate(callback: (pane: string) => void): () => void
}

export interface CureVoicerOverlayApi {
  getOverlayInfo(): Promise<OverlayInfo>
  beginOverlayDrag(): void
  endOverlayDrag(): void
  showOverlayMenu(): void
  recordingAction(action: OverlayRecordingAction): void
  onOverlayState(callback: (state: RecordingState) => void): () => void
  onOverlayAudioLevel(callback: (level: number) => void): () => void
  onOverlayPreferencesChanged(callback: (preferences: AppPreferences) => void): () => void
}

import type { CureVoicerApi, PcmRecordingPayload, RecordingResult } from '../../shared/contracts'
import { IPC } from '../../shared/contracts'
import { postProcessTranscript } from '../../shared/transcript-postprocessor'
import { legacyPreferencesPatchSchema } from '../../shared/validation/legacy-ipc'

type Unlisten = () => void
interface TauriRuntime {
  core: { invoke<T>(command: string, args?: Record<string, unknown> | Uint8Array, options?: { headers: Record<string, string> }): Promise<T> }
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<Unlisten> }
}
const runtime = (): TauriRuntime => (window as unknown as { __TAURI__: TauriRuntime }).__TAURI__

/** Async registration can finish after a React effect has unmounted. */
export function subscribe<T>(name: string, callback: (payload: T) => void): Unlisten {
  let disposed = false
  let unlisten: Unlisten | undefined
  void runtime().event.listen<T>(name, event => { if (!disposed) callback(event.payload) }).then(stop => {
    if (disposed) stop(); else unlisten = stop
  }).catch(error => console.error(`Luma event subscription failed: ${name}`, error))
  return () => { disposed = true; unlisten?.() }
}
export function createTauriDesktopApi(): CureVoicerApi {
  const call = <T>(command: string, payload: unknown = null): Promise<T> => runtime().core.invoke<T>('desktop', { command, payload })
  const notify = (command: string, payload?: unknown): void => { void call(command, payload).catch(console.error) }
  const finishRecording = async (payload: PcmRecordingPayload): Promise<RecordingResult> => {
    // Binary PCM avoids per-sample JSON numbers and extra large array copies.
    const raw = await runtime().core.invoke<{ text: string; recordingPath: string; latencyMs: number; vocabulary: string[] }>('finish_recording', payload.samples, { headers: {
      'x-session-id': payload.sessionId, 'x-duration-ms': String(payload.durationMs), 'x-sample-rate': String(payload.sampleRate)
    } })
    const transcript = postProcessTranscript(raw.text, raw.vocabulary)
    return call('recording:deliver', { sessionId: payload.sessionId, transcript, recordingPath: raw.recordingPath, latencyMs: raw.latencyMs })
  }
  return {
    nativeAudio: {
      command: (command, sessionId) => call(`recording:native-${command}`, sessionId),
      status: () => call('recording:native-status'), onStatus: cb => subscribe('recording:native-status', cb),
      devices: () => call('audio:devices'), requestPermission: () => call('audio:request-permission'), permissionStatus: () => call('audio:permission-status')
    },
    getAppInfo: () => call(IPC.getAppInfo),
    setRecordingState: (state, sessionId) => call(IPC.setRecordingState, { state, sessionId }),
    beginDictation: id => call(IPC.beginDictation, id),
    setAudioLevel: level => notify(IPC.setAudioLevel, level), finishRecording,
    cancelDictation: sessionId => call(IPC.cancelDictation, sessionId),
    setOverlayPlacement: mode => call(IPC.setOverlayPlacement, mode),
    updatePreferences: patch => call(IPC.updatePreferences, legacyPreferencesPatchSchema.parse(patch)),
    requestGlobalInputAccess: options => call(IPC.requestGlobalInputAccess, options),
    openSystemSettings: kind => call(IPC.openSystemSettings, kind),
    completeOnboarding: hideWindow => call(IPC.completeOnboarding, hideWindow),
    setHotkeyCapture: active => call(IPC.setHotkeyCapture, active),
    addVocabularyTerm: term => call(IPC.addVocabularyTerm, term), removeVocabularyTerm: term => call(IPC.removeVocabularyTerm, term),
    removeHistoryEntry: id => call(IPC.removeHistoryEntry, id), clearHistory: () => call(IPC.clearHistory),
    upsertTemplate: template => call(IPC.upsertTemplate, template), removeTemplate: id => call(IPC.removeTemplate, id),
    clearClipboardHistory: () => call(IPC.clearClipboardHistory), exportSettings: () => call(IPC.exportSettings), importSettings: () => call(IPC.importSettings),
    listInstalledApplications: () => call(IPC.listInstalledApplications), pickApplication: () => call(IPC.pickApplication),
    getDiagnosticReport: () => call(IPC.getDiagnosticReport), copyDiagnosticReport: () => call(IPC.copyDiagnosticReport), deleteAllUserData: () => call(IPC.deleteAllUserData),
    copyText: text => call(IPC.copyText, text), prepareAsr: () => call(IPC.prepareAsr), prepareSmartCorrection: () => call(IPC.prepareSmartCorrection),
    getUpdateStatus: () => call(IPC.getUpdateStatus), checkForUpdates: () => call(IPC.checkForUpdates), installUpdate: () => call(IPC.installUpdate), openReleasesPage: () => call(IPC.openReleasesPage),
    beginOverlayDrag: () => notify(IPC.beginOverlayDrag), endOverlayDrag: () => notify(IPC.endOverlayDrag), showOverlayMenu: () => notify(IPC.showOverlayMenu),
    onRecordingCommand: cb => subscribe(IPC.recordingCommand, cb), onOverlayState: cb => subscribe(IPC.overlayState, cb), onOverlayAudioLevel: cb => subscribe(IPC.overlayAudioLevel, cb),
    onOverlayPlacementChanged: cb => subscribe(IPC.overlayPlacementChanged, cb), onOverlayPreferencesChanged: cb => subscribe(IPC.overlayPreferencesChanged, cb),
    onSmartCorrectionStatusChanged: cb => subscribe(IPC.smartCorrectionStatusChanged, cb), onAsrStatusChanged: cb => subscribe(IPC.asrStatusChanged, cb), onUpdateStatusChanged: cb => subscribe(IPC.updateStatusChanged, cb),
    onInternalEditorText: cb => subscribe(IPC.internalEditorText, cb), onEditorCommand: cb => subscribe(IPC.editorCommand, cb), onSettingsNavigate: cb => subscribe(IPC.settingsNavigate, cb),
    transformText: request => call(IPC.transformText, request), insertEditorText: text => call(IPC.insertEditorText, text)
  }
}

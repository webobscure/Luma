// Executed only by the explicit local smoke harness, with an isolated profile.
void (async () => {
  const invoke = window.__TAURI__.core.invoke
  const deadline = Date.now() + 15000
  while (!window.cureVoicer || !document.querySelector('#appReactRoot')?.textContent) {
    if (Date.now() > deadline) throw new Error('Production React interface did not mount')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const api = window.cureVoicer
  const initial = await api.getAppInfo()
  if (initial.history.length) throw new Error('Smoke profile must start empty')
  await api.updatePreferences({ historyEnabled: true, keyboardCorrectionIgnoredWords: ['API', 'WMS', 'БД'] })
  await api.addVocabularyTerm('React')
  const template = { id: crypto.randomUUID(), name: 'Smoke', text: 'Rust template', pinned: true }
  if (!(await api.upsertTemplate(template)).some(item => item.id === template.id)) throw new Error('Template was not stored')
  await api.removeTemplate(template.id)
  let delivered
  const stop = api.onInternalEditorText(payload => { delivered = payload })
  await new Promise(resolve => setTimeout(resolve, 100))
  const buffer = await invoke('smoke_fixture')
  if (!(buffer instanceof ArrayBuffer)) throw new Error('Binary IPC fell back to JSON; check the WebView CSP')
  const samples = new Uint8Array(buffer)
  if (!samples.byteLength) throw new Error('Empty binary audio response')
  await api.beginDictation(crypto.randomUUID())
  await api.cancelDictation()
  const sessionId = crypto.randomUUID()
  await api.beginDictation(sessionId)
  const result = await api.finishRecording({ sessionId, samples, sampleRate: 16000, durationMs: Math.round(samples.byteLength / 64) })
  await new Promise(resolve => setTimeout(resolve, 100))
  stop()
  const info = await api.getAppInfo()
  if (!result.transcript.includes('React') || !result.transcript.includes('TypeScript')) throw new Error('Unexpected transcript')
  if (delivered?.text !== result.transcript) throw new Error('Editor event was not delivered')
  if (info.history[0]?.text !== result.transcript) throw new Error('History did not store transcript')
  if (info.preferences.keyboardCorrectionIgnoredWords.join(',') !== 'API,WMS,БД') throw new Error('Exceptions did not survive update')
  if (info.preferences.shortcutBindings['selection.transform']) throw new Error('Hard reload shortcut was rebound')
  await invoke('smoke_report', { result: {
    ok: true, version: info.version, frontendMounted: true, binaryAudioIpc: true,
    nativeAsr: true, editorEvent: true, history: true, vocabulary: info.vocabulary, responseTransport: buffer instanceof ArrayBuffer ? 'array-buffer' : 'byte-array-fallback',
    exceptions: info.preferences.keyboardCorrectionIgnoredWords, templateCrud: true,
    globalInputEnabled: info.globalInputAvailable, transcript: result.transcript, latencyMs: result.latencyMs
  } })
})().catch(error => { void window.__TAURI__.core.invoke('smoke_report', { result: { ok: false, error: String(error), stack: error.stack } }) })

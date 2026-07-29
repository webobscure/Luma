import type {
  AppPreferences,
  CureVoicerOverlayApi,
  OverlayMotion,
  RecordingState
} from '../shared/contracts'
import { resolveLocale, type ResolvedLocale } from './app/i18n/i18n-store'

const caption = document.getElementById('overlayCaption')
const api = window.cureVoicerOverlay as CureVoicerOverlayApi | undefined
const rootStyle = document.documentElement.style
const stage = document.querySelector<HTMLElement>('.pill-stage')
const waveformBars = Array.from(document.querySelectorAll<HTMLElement>('.waveform i'))
const cancelAction = document.querySelector<HTMLButtonElement>('.cancel-action')
const completeAction = document.querySelector<HTMLButtonElement>('.complete-action')
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

let targetLevel = 0
let fastLevel = 0
let slowLevel = 0
let phase = 0
let currentState: RecordingState = 'idle'
let previousFrame = performance.now()
let isDragging = false
let overlayMotion: OverlayMotion = 'balanced'
let locale: ResolvedLocale = resolveLocale('system', navigator.language)

const stateLabels: Record<ResolvedLocale, Record<RecordingState, string>> = {
  ru: { idle: 'Готово', starting: 'Подключаюсь…', recording: 'Слушаю', transcribing: 'Распознаю…', error: 'Ошибка' },
  en: { idle: 'Ready', starting: 'Connecting…', recording: 'Listening', transcribing: 'Recognizing…', error: 'Error' }
}

function setState(state: RecordingState): void {
  currentState = state
  document.body.dataset.state = state
  if (caption) caption.textContent = stateLabels[locale][state]
  if (state !== 'recording') targetLevel = state === 'transcribing' ? 0.24 : 0
}

function render(timestamp: number): void {
  const deltaSeconds = Math.min(0.05, Math.max(0.001, (timestamp - previousFrame) / 1000))
  previousFrame = timestamp

  const stateLevel =
    currentState === 'recording'
      ? Math.min(1, Math.pow(targetLevel, 0.82) * 1.12)
      : currentState === 'transcribing'
        ? 0.25
        : 0

  const responseSpeed = stateLevel > fastLevel ? 10 : 5
  fastLevel += (stateLevel - fastLevel) * (1 - Math.exp(-deltaSeconds * responseSpeed))
  slowLevel += (fastLevel - slowLevel) * (1 - Math.exp(-deltaSeconds * 2.1))

  const transient = clamp((fastLevel - slowLevel) * 3.4)
  const baseMotion = reducedMotion
    ? 0
    : currentState === 'recording'
      ? 0.12 + fastLevel * 0.56
      : 0.1
  const motionFactor = overlayMotion === 'calm' ? 0.5 : overlayMotion === 'expressive' ? 1.28 : 1
  const activeMotion = baseMotion * motionFactor
  phase += deltaSeconds * (1.35 + activeMotion * 5.2 + transient * 3.4)

  rootStyle.setProperty('--voice-level', fastLevel.toFixed(3))
  rootStyle.setProperty('--voice-transient', transient.toFixed(3))

  if (currentState === 'recording') {
    waveformBars.forEach((bar, index) => {
      const wave = Math.sin(phase * 1.7 + index * 0.82) * 0.5 + 0.5
      const centerWeight = 1 -
        Math.abs(index - (waveformBars.length - 1) / 2) / waveformBars.length
      const scale = 0.2 +
        fastLevel * (0.32 + wave * 0.42) * centerWeight +
        transient * 0.12
      bar.style.transform = `scaleY(${Math.min(0.82, scale).toFixed(3)})`
      bar.style.opacity = (0.62 + fastLevel * 0.34 + wave * 0.04).toFixed(3)
    })
  } else if (currentState === 'idle' || currentState === 'error') {
    waveformBars.forEach((bar, index) => {
      const breath = Math.sin(timestamp * 0.002 + index * 0.55) * 0.5 + 0.5
      bar.style.transform = `scaleY(${(0.18 + breath * 0.14).toFixed(3)})`
      bar.style.opacity = currentState === 'error' ? '0.9' : '0.62'
    })
  }

  requestAnimationFrame(render)
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value))
}

if (api) {
  api.onOverlayState(setState)
  const applyPreferences = (preferences: AppPreferences): void => {
    overlayMotion = preferences.overlayMotion
    locale = resolveLocale(preferences.locale, navigator.language)
    document.body.dataset.motion = overlayMotion
    document.documentElement.lang = locale
    if (caption) caption.textContent = stateLabels[locale][currentState]
  }
  api.onOverlayPreferencesChanged(applyPreferences)
  api.getOverlayInfo().then((info) => applyPreferences(info.preferences)).catch(console.error)
  api.onOverlayAudioLevel((level) => {
    targetLevel = Math.max(0, Math.min(1, level))
  })
} else {
  // Visual preview outside Electron.
  const previewState = new URLSearchParams(window.location.search).get('state')
  if (previewState === 'idle') {
    setState('idle')
  } else {
    setState('recording')
    window.setInterval(() => {
      targetLevel = 0.18 + Math.random() * 0.68
    }, 140)
  }
}

stage?.addEventListener('pointerdown', (event) => {
  if (!api || event.button !== 0) return
  event.preventDefault()
  isDragging = true
  stage.setPointerCapture(event.pointerId)
  api.beginOverlayDrag()
})

const finishDrag = (event?: PointerEvent): void => {
  if (!isDragging || !api) return
  isDragging = false
  if (event && stage?.hasPointerCapture(event.pointerId)) {
    stage.releasePointerCapture(event.pointerId)
  }
  api.endOverlayDrag()
}

stage?.addEventListener('pointerup', finishDrag)
stage?.addEventListener('pointercancel', finishDrag)
stage?.addEventListener('lostpointercapture', () => finishDrag())
stage?.addEventListener('contextmenu', (event) => {
  if (!api) return
  event.preventDefault()
  finishDrag()
  api.showOverlayMenu()
})

for (const action of [cancelAction, completeAction]) {
  action?.addEventListener('pointerdown', (event) => event.stopPropagation())
}

cancelAction?.addEventListener('click', (event) => {
  event.stopPropagation()
  api?.recordingAction('cancel')
})

completeAction?.addEventListener('click', (event) => {
  event.stopPropagation()
  if (currentState === 'starting' || currentState === 'recording') {
    api?.recordingAction('complete')
  }
})
window.addEventListener('blur', () => finishDrag())

requestAnimationFrame(render)

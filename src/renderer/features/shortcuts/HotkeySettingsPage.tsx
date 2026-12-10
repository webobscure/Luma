import { useEffect, useRef, useState } from 'react'
import type { DesktopClient } from '../../app/services/desktop-client'
import { useI18n } from '../../app/i18n/i18n-context'
import {
  acceleratorFromKeyEvent,
  modifierOnlyAcceleratorFromKeyEvent,
  singleModifierAcceleratorFromKeyEvent
} from './accelerator-capture'
import { acceleratorKeyLabels } from './accelerator-display'

const actions = [
  ['selection.transform', 'Обработать выделенный текст', 'Process selected text'],
  ['keyboard.correct-selection-or-word', 'Исправить раскладку слова или выделения', 'Fix layout of word or selection'],
  ['editor.open', 'Открыть редактор', 'Open editor'],
  ['history.open', 'Открыть историю', 'Open history'],
  ['keyboard.switch-layout', 'Переключить раскладку', 'Switch keyboard layout'],
  ['dictation.cancel', 'Отменить операцию', 'Cancel operation'],
  ['insertion.repeat', 'Повторить последнюю вставку', 'Repeat last insertion'],
  ['dictation.preset', 'Диктовка с выбранным пресетом', 'Dictate with selected preset']
] as const

function renderShortcut(accelerator: string, emptyLabel: string): React.JSX.Element {
  const keys = acceleratorKeyLabels(accelerator)
  if (keys.length === 0) return <span className="shortcut-capture-empty">{emptyLabel}</span>
  return (
    <span className="shortcut-keys">
      {keys.map((key, index) => (
        // Keys repeat across a combination only in malformed input, so the
        // index keeps the list stable without inventing an identity.
        <kbd key={`${key}-${index}`}>{key}</kbd>
      ))}
    </span>
  )
}

export function HotkeySettingsPage({ client }: { client: DesktopClient }): React.JSX.Element {
  const { locale } = useI18n()
  const tr = (ru: string, en: string): string => locale === 'ru' ? ru : en
  const [bindings, setBindings] = useState<Record<string, string>>({})
  const [status, setStatus] = useState('')
  const [capturingId, setCapturingId] = useState<string | null>(null)
  const captureActive = useRef(false)
  const captureAction = useRef<string | null>(null)
  const captureTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const singleModifierCandidate = useRef<{
    actionId: string
    code: string
    accelerator: string
  } | null>(null)
  useEffect(() => {
    void client.getPreferences().then((value) => setBindings(value.shortcutBindings))
    const stopCapture = (): void => {
      if (captureTimeout.current !== null) clearTimeout(captureTimeout.current)
      captureTimeout.current = null
      captureAction.current = null
      singleModifierCandidate.current = null
      setCapturingId(null)
      if (captureActive.current) { captureActive.current = false; void client.setHotkeyCapture(false).catch(() => undefined) }
    }
    const outsideCapture = (event: PointerEvent): void => {
      if (!(event.target instanceof Element) || !event.target.closest('.shortcut-capture')) stopCapture()
    }
    document.addEventListener('pointerdown', outsideCapture, true)
    window.addEventListener('blur', stopCapture)
    return () => {
      document.removeEventListener('pointerdown', outsideCapture, true)
      window.removeEventListener('blur', stopCapture)
      stopCapture()
    }
  }, [client])

  const save = async (actionId: string, accelerator: string): Promise<void> => {
    const previous = bindings
    const next = { ...bindings, [actionId]: accelerator.trim() }
    setBindings(next)
    try {
      const saved = await client.updatePreferences({ shortcutBindings: next })
      setBindings(saved.shortcutBindings)
      setStatus(tr('Сохранено. Конфликты отображаются в диагностике.', 'Saved. Conflicts are shown in Diagnostics.'))
    } catch (error) {
      setBindings(previous)
      setStatus(error instanceof Error ? error.message : tr('Сочетание недоступно', 'Shortcut is unavailable'))
    }
  }

  const beginCapture = async (actionId: string): Promise<void> => {
    if (captureAction.current === actionId) return
    captureAction.current = actionId
    singleModifierCandidate.current = null
    setCapturingId(actionId)
    setStatus(tr('Нажмите нужную комбинацию. Esc — отменить, Backspace — очистить.', 'Press the shortcut. Esc cancels; Backspace clears.'))
    captureActive.current = true
    try {
      await client.setHotkeyCapture(true)
      if (captureAction.current === actionId) {
        if (captureTimeout.current !== null) clearTimeout(captureTimeout.current)
        captureTimeout.current = setTimeout(() => { void endCapture() }, 30_000)
      }
    } catch (error) {
      captureActive.current = false
      captureAction.current = null
      setCapturingId(null)
      setStatus(error instanceof Error ? error.message : tr('Не удалось начать захват', 'Could not start capture'))
    }
  }

  const endCapture = async (): Promise<void> => {
    if (captureTimeout.current !== null) clearTimeout(captureTimeout.current)
    captureTimeout.current = null
    captureAction.current = null
    singleModifierCandidate.current = null
    setCapturingId(null)
    if (!captureActive.current) return
    captureActive.current = false
    await client.setHotkeyCapture(false)
  }

  return (
    <div className="command-settings-list">
      {actions.map(([id, ru, en]) => (
        <div className="command-setting-card" key={id}>
          <div className="command-setting-copy"><strong>{tr(ru, en)}</strong><span>{id}</span></div>
          <button
            type="button"
            className={`shortcut-capture${capturingId === id ? ' is-capturing' : ''}`}
            aria-label={tr(ru, en)}
            // The rendered keycaps are platform-specific glyphs; this keeps the
            // stored accelerator readable for tests and support reports.
            data-accelerator={bindings[id] ?? ''}
            onClick={(event) => {
              // WebKit on macOS does not focus buttons on a mouse click.
              // Focus explicitly so key events reach this control as well.
              event.currentTarget.focus()
              void beginCapture(id)
            }}
            onFocus={() => void beginCapture(id)}
            onBlur={() => void endCapture()}
            onKeyDown={(event) => {
              const input = event.currentTarget
              if (event.code === 'Escape') {
                event.preventDefault()
                input.blur()
                return
              }
              if (event.code === 'Backspace' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                event.preventDefault()
                void save(id, '').finally(() => input.blur())
                return
              }
              if (id === 'keyboard.correct-selection-or-word') {
                const singleModifier = singleModifierAcceleratorFromKeyEvent(event)
                if (singleModifier) {
                  event.preventDefault()
                  if (!event.repeat) {
                    singleModifierCandidate.current = {
                      actionId: id,
                      code: event.code,
                      accelerator: singleModifier
                    }
                  }
                  return
                }
                singleModifierCandidate.current = null
              }
              const accelerator = id === 'keyboard.switch-layout'
                ? modifierOnlyAcceleratorFromKeyEvent(event) ?? acceleratorFromKeyEvent(event)
                : acceleratorFromKeyEvent(event)
              event.preventDefault()
              if (!accelerator || event.repeat) return
              void save(id, accelerator).finally(() => input.blur())
            }}
            onKeyUp={(event) => {
              const candidate = singleModifierCandidate.current
              if (
                id !== 'keyboard.correct-selection-or-word' ||
                !candidate ||
                candidate.actionId !== id ||
                candidate.code !== event.code
              ) return
              event.preventDefault()
              singleModifierCandidate.current = null
              const input = event.currentTarget
              void save(id, candidate.accelerator).finally(() => input.blur())
            }}
          >
            {capturingId === id
              ? <span className="shortcut-capture-hint">{tr('Нажмите сочетание…', 'Press shortcut…')}</span>
              : renderShortcut(bindings[id] ?? '', tr('Не задано', 'Not set'))}
          </button>
        </div>
      ))}
      <p className="inline-message" role="status">{status}</p>
    </div>
  )
}

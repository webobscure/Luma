import { useEffect, useState } from 'react'
import type { KeyboardCorrectionScope } from '../../../shared/contracts'
import type { DesktopClient } from '../../app/services/desktop-client'
import { useI18n } from '../../app/i18n/i18n-context'

const suggestedApplications = [
  'Codex', 'Visual Studio Code', 'Xcode', 'JetBrains', 'Telegram',
  'Slack', 'Discord', 'Safari', 'Google Chrome', 'Notion', 'Obsidian'
] as const

export function KeyboardCorrectionExceptionsPage({
  client
}: {
  client: DesktopClient
}): React.JSX.Element {
  const { locale } = useI18n()
  const tr = (ru: string, en: string): string => locale === 'ru' ? ru : en
  const [scope, setScope] = useState<KeyboardCorrectionScope>('all-except')
  const [applications, setApplications] = useState<string[]>([])
  const [input, setInput] = useState('')
  const [status, setStatus] = useState('')

  useEffect(() => {
    void client.getPreferences().then((preferences) => {
      setScope(preferences.keyboardCorrectionScope)
      setApplications(preferences.keyboardCorrectionApplicationIds)
    })
  }, [client])

  const save = async (
    nextScope: KeyboardCorrectionScope,
    nextApplications: string[]
  ): Promise<void> => {
    setScope(nextScope)
    setApplications(nextApplications)
    try {
      const saved = await client.updatePreferences({
        keyboardCorrectionScope: nextScope,
        keyboardCorrectionApplicationIds: nextApplications
      })
      setScope(saved.keyboardCorrectionScope)
      setApplications(saved.keyboardCorrectionApplicationIds)
      setStatus(tr('Правило сохранено', 'Rule saved'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : tr('Не удалось сохранить', 'Could not save'))
    }
  }

  const add = (rawValue = input): void => {
    const value = rawValue.trim()
    if (!value || applications.some((item) => item.toLocaleLowerCase() === value.toLocaleLowerCase())) return
    void save(scope, [...applications, value])
    setInput('')
  }

  const remove = (value: string): void => {
    void save(scope, applications.filter((item) => item !== value))
  }

  return <div className="exception-settings">
    <div className="section-intro">
      <div className="empty-pane-icon blue" aria-hidden="true">⌨</div>
      <div>
        <h2>{tr('Автозамена раскладки', 'Automatic layout correction')}</h2>
        <p>{tr('Пароли и защищённые поля всегда исключены.', 'Passwords and protected fields are always excluded.')}</p>
      </div>
    </div>

    <div className="group-label">{tr('Режим', 'Mode')}</div>
    <div className="exception-scope" role="radiogroup" aria-label={tr('Режим автозамены', 'Correction mode')}>
      <button type="button" role="radio" aria-checked={scope === 'all-except'} onClick={() => void save('all-except', applications)}>
        <strong>{tr('Везде, кроме списка', 'Everywhere except the list')}</strong>
        <span>{tr('Добавленные приложения будут игнорироваться', 'Listed applications will be ignored')}</span>
      </button>
      <button type="button" role="radio" aria-checked={scope === 'only'} onClick={() => void save('only', applications)}>
        <strong>{tr('Только в списке', 'Only in the list')}</strong>
        <span>{tr('Автозамена будет работать только в выбранных приложениях', 'Correction will run only in selected applications')}</span>
      </button>
    </div>

    <div className="group-label">{scope === 'only' ? tr('Разрешённые приложения', 'Allowed applications') : tr('Исключённые приложения', 'Excluded applications')}</div>
    <div className="custom-rule-form">
      <input
        value={input}
        onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') add() }}
        placeholder={tr('Имя, bundle ID или путь приложения', 'Application name, bundle ID, or path')}
      />
      <button type="button" onClick={() => add()}>{tr('Добавить', 'Add')}</button>
    </div>
    <div className="exception-suggestions" aria-label={tr('Быстрый выбор', 'Quick selection')}>
      {suggestedApplications.map((application) => <button type="button" key={application} disabled={applications.includes(application)} onClick={() => add(application)}>+ {application}</button>)}
    </div>
    <div className="exception-list">
      {applications.length === 0
        ? <p className="list-empty-row">{scope === 'only' ? tr('Список пуст — автозамена нигде не сработает.', 'The list is empty, so correction will not run anywhere.') : tr('Список пуст — автозамена работает везде.', 'The list is empty, so correction runs everywhere.')}</p>
        : applications.map((application) => <div className="custom-rule-row" key={application}><span>{application}</span><button type="button" onClick={() => remove(application)}>{tr('Удалить', 'Remove')}</button></div>)}
    </div>
    <p className="inline-message" role="status">{status}</p>
  </div>
}

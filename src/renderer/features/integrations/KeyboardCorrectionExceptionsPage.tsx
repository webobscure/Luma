import { defaultIgnoredAbbreviations, normalizeIgnoredWords } from '../../../shared/keyboard-correction-dictionary'
import { useEffect, useMemo, useState } from 'react'
import type { InstalledApplication, KeyboardCorrectionScope } from '../../../shared/contracts'
import type { DesktopClient } from '../../app/services/desktop-client'
import { useI18n } from '../../app/i18n/i18n-context'

const sameRule = (left: string, right: string): boolean =>
  left.toLocaleLowerCase() === right.toLocaleLowerCase()

/** Older rules may hold an application name instead of its bundle identifier. */
const ruleMatchesApplication = (rule: string, application: InstalledApplication): boolean =>
  sameRule(rule, application.ruleId) || sameRule(rule, application.name)

export function KeyboardCorrectionExceptionsPage({
  client
}: {
  client: DesktopClient
}): React.JSX.Element {
  const { locale } = useI18n()
  const tr = (ru: string, en: string): string => locale === 'ru' ? ru : en
  const [scope, setScope] = useState<KeyboardCorrectionScope>('all-except')
  const [applications, setApplications] = useState<string[]>([])
  const [installed, setInstalled] = useState<InstalledApplication[] | null>(null)
  const [picked, setPicked] = useState<InstalledApplication[]>([])
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [ignoredWords, setIgnoredWords] = useState<string[]>([])
  const [wordInput, setWordInput] = useState('')
  const [savingWords, setSavingWords] = useState(false)
  const [wordsLoaded, setWordsLoaded] = useState(false)

  useEffect(() => {
    void client.getPreferences().then((preferences) => {
      setScope(preferences.keyboardCorrectionScope)
      setApplications(preferences.keyboardCorrectionApplicationIds)
      setIgnoredWords(preferences.keyboardCorrectionIgnoredWords)
      setWordsLoaded(true)
    })
    void client.listInstalledApplications()
      .then(setInstalled)
      .catch(() => setInstalled([]))
  }, [client])

  const known = useMemo(() => [...picked, ...(installed ?? [])], [picked, installed])
  const describe = (rule: string): InstalledApplication =>
    known.find((application) => ruleMatchesApplication(rule, application)) ?? { name: rule, ruleId: rule }
  const isSelected = (application: InstalledApplication): boolean =>
    applications.some((rule) => ruleMatchesApplication(rule, application))

  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!installed) return []
    if (!needle) return installed
    return installed.filter((application) =>
      application.name.toLocaleLowerCase().includes(needle) ||
      application.ruleId.toLocaleLowerCase().includes(needle))
  }, [installed, query])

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

  const add = (rule: string): void => {
    const value = rule.trim()
    if (!value || applications.some((item) => sameRule(item, value))) return
    void save(scope, [...applications, value])
  }

  const remove = (rule: string): void => {
    void save(scope, applications.filter((item) => item !== rule))
  }

  const toggle = (application: InstalledApplication): void => {
    if (isSelected(application)) {
      void save(scope, applications.filter((rule) => !ruleMatchesApplication(rule, application)))
    } else add(application.ruleId)
  }

  const pick = async (): Promise<void> => {
    const application = await client.pickApplication().catch(() => null)
    if (!application) return
    setPicked((current) => [application, ...current])
    add(application.ruleId)
  }

  const saveWords = async (next: string[]): Promise<void> => {
    setSavingWords(true)
    try {
      const saved = await client.updatePreferences({ keyboardCorrectionIgnoredWords: next })
      setIgnoredWords(saved.keyboardCorrectionIgnoredWords)
      setWordInput('')
      setStatus(tr('Словарь сохранён', 'Dictionary saved'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : tr('Не удалось сохранить словарь', 'Could not save dictionary'))
    } finally {
      setSavingWords(false)
    }
  }
  const newWords = normalizeIgnoredWords(wordInput.split(/[\s,;]+/u))
  const addWords = (): void => {
    if (newWords.length === 0 || savingWords || !wordsLoaded) return
    void saveWords(normalizeIgnoredWords([...ignoredWords, ...newWords]))
  }

  const manualValue = query.trim()
  const canAddManually = manualValue.length > 0 &&
    !applications.some((rule) => sameRule(rule, manualValue)) &&
    !matches.some((application) => sameRule(application.name, manualValue) || sameRule(application.ruleId, manualValue))

  return <div className="exception-settings">
    <div className="section-intro">
      <div className="empty-pane-icon blue" aria-hidden="true">⌨</div>
      <div>
        <h2>{tr('Автозамена раскладки', 'Automatic layout correction')}</h2>
        <p>{tr('Пароли и защищённые поля всегда исключены.', 'Passwords and protected fields are always excluded.')}</p>
      </div>
    </div>

    <p className="inline-message">{tr(
      'Игры NotProton и игры из папок Steam автоматически исключены: автозамена и команды Luma для смены раскладки в них не срабатывают. При возврате в другое приложение работа возобновляется.',
      'NotProton games and games in Steam library folders are excluded automatically: automatic correction and Luma layout commands do not run in them. They resume when you return to another application.'
    )}</p>

    <div className="group-label">{tr('Словарь сокращений', 'Abbreviation dictionary')}</div>
    <p className="inline-message">{tr(
      'Слова из словаря сохраняют раскладку независимо от регистра. Добавляйте русские и английские варианты через пробел: БВ BW. Фрагменты с дефисом, например -B, -W, -BW, всегда исключены из автозамены.',
      'Dictionary words keep their layout in any letter case. Add Russian and English variants separated by spaces: БВ BW. Tokens prefixed with a hyphen, such as -B, -W, -BW, are always excluded from automatic correction.'
    )}</p>
    <form className="custom-rule-form" onSubmit={(event) => { event.preventDefault(); addWords() }}>
      <input
        aria-label={tr('Сокращения на русском и английском', 'Russian and English abbreviations')}
        placeholder={tr('Например: БВ BW', 'For example: БВ BW')}
        value={wordInput}
        onChange={(event) => setWordInput(event.target.value)}
        disabled={!wordsLoaded || savingWords}
      />
      <button type="submit" disabled={!wordsLoaded || savingWords || newWords.length === 0 || ignoredWords.length >= 1000}>{tr('Добавить', 'Add')}</button>
    </form>
    <div className="exception-list">
      {ignoredWords.length === 0 && <p className="list-empty-row">{tr('Ваших сокращений пока нет.', 'No custom abbreviations yet.')}</p>}
      {ignoredWords.map((word) => <div className="custom-rule-row" key={word}>
        <span>{word}</span>
        <button type="button" disabled={savingWords} aria-label={tr(`Удалить ${word}`, `Remove ${word}`)} onClick={() => void saveWords(ignoredWords.filter((entry) => entry !== word))}>{tr('Удалить', 'Remove')}</button>
      </div>)}
    </div>
    <details>
      <summary>{tr('Встроенные сокращения RU / EN', 'Built-in abbreviations RU / EN')}</summary>
      <p className="inline-message">{defaultIgnoredAbbreviations.join(', ')}</p>
    </details>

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
    <div className="exception-list">
      {applications.length === 0
        ? <p className="list-empty-row">{scope === 'only' ? tr('Список пуст — автозамена нигде не сработает.', 'The list is empty, so correction will not run anywhere.') : tr('Список пуст — автозамена работает везде.', 'The list is empty, so correction runs everywhere.')}</p>
        : applications.map((rule) => <div className="custom-rule-row" key={rule}>
          <ApplicationLabel application={describe(rule)} />
          <button type="button" onClick={() => remove(rule)}>{tr('Удалить', 'Remove')}</button>
        </div>)}
    </div>

    <div className="group-label">{tr('Добавить приложение', 'Add an application')}</div>
    <div className="custom-rule-form">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          const [only] = matches
          if (only && matches.length === 1) toggle(only)
          else if (canAddManually) add(manualValue)
          else return
          setQuery('')
        }}
        placeholder={tr('Поиск по установленным приложениям', 'Search installed applications')}
      />
      <button type="button" onClick={() => void pick()}>{tr('Выбрать…', 'Browse…')}</button>
    </div>
    <div className="application-picker" aria-label={tr('Установленные приложения', 'Installed applications')}>
      {installed === null && <p className="list-empty-row">{tr('Загрузка списка приложений…', 'Loading applications…')}</p>}
      {installed !== null && matches.length === 0 && !canAddManually && <p className="list-empty-row">{tr('Ничего не найдено', 'Nothing found')}</p>}
      {matches.map((application) => {
        const selected = isSelected(application)
        return <button
          type="button"
          aria-pressed={selected}
          key={application.ruleId}
          className="application-option"
          onClick={() => toggle(application)}
        >
          <ApplicationLabel application={application} />
          <span className="application-check" aria-hidden="true">{selected ? '✓' : '+'}</span>
        </button>
      })}
      {canAddManually && <button type="button" className="application-option" onClick={() => { add(manualValue); setQuery('') }}>
        <span className="application-label">
          <span className="application-icon placeholder" aria-hidden="true">+</span>
          <span className="application-text"><span>{tr(`Добавить «${manualValue}» вручную`, `Add “${manualValue}” manually`)}</span><small>{tr('Имя, bundle ID или путь приложения', 'Application name, bundle ID, or path')}</small></span>
        </span>
      </button>}
    </div>
    <p className="inline-message" role="status">{status}</p>
  </div>
}

function ApplicationLabel({ application }: { application: InstalledApplication }): React.JSX.Element {
  return <span className="application-label">
    {application.iconDataUrl
      ? <img className="application-icon" src={application.iconDataUrl} alt="" />
      : <span className="application-icon placeholder" aria-hidden="true">{application.name.slice(0, 1).toLocaleUpperCase()}</span>}
    <span className="application-text">
      <span>{application.name}</span>
      {!sameRule(application.name, application.ruleId) && <small>{application.ruleId}</small>}
    </span>
  </span>
}

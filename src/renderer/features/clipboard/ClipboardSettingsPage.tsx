import { useEffect, useMemo, useState } from 'react'
import type { AppPreferences, ClipboardHistoryItem, UpdateStatus } from '../../../shared/contracts'
import type { DesktopClient } from '../../app/services/desktop-client'
import { useI18n } from '../../app/i18n/i18n-context'

export function ClipboardSettingsPage({ client }: { client: DesktopClient }): React.JSX.Element {
  const { locale } = useI18n()
  const tr = (ru: string, en: string): string => locale === 'ru' ? ru : en
  const [preferences, setPreferences] = useState<AppPreferences | null>(null)
  const [items, setItems] = useState<ClipboardHistoryItem[]>([])
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)

  useEffect(() => {
    const unsubscribe = client.onUpdateStatusChanged(setUpdateStatus)
    void Promise.all([
      client.getPreferences(),
      client.getClipboardHistory(),
      client.getUpdateStatus()
    ]).then(([next, history, updater]) => {
      setPreferences(next); setItems(history); setUpdateStatus(updater)
    })
    return unsubscribe
  }, [client])

  const update = async (patch: Partial<AppPreferences>): Promise<void> => {
    try {
      setPreferences(await client.updatePreferences(patch))
      setItems(await client.getClipboardHistory())
      setStatus(tr('Настройки сохранены', 'Settings saved'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : tr('Не удалось сохранить', 'Could not save settings'))
    }
  }

  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    return query ? items.filter((item) => item.text.toLocaleLowerCase().includes(query)) : items
  }, [items, search])

  const updaterMessage = updateStatus
    ? describeUpdateStatus(updateStatus, locale)
    : tr('Получаю состояние обновлений…', 'Loading update status…')
  const updateBusy = updateStatus?.state === 'checking' || updateStatus?.state === 'downloading'
  const requiresManualDownload =
    updateStatus?.reason === 'unsigned-or-development-build'

  if (!preferences) return <p>{tr('Загрузка…', 'Loading…')}</p>
  return (
    <div className="clipboard-feature">
      <div className="settings-group">
        <label className="setting-row"><span className="setting-copy"><strong>{tr('Сохранять историю диктовок', 'Save dictation history')}</strong><span>{tr('По умолчанию выключено', 'Off by default')}</span></span><input type="checkbox" checked={preferences.historyEnabled} onChange={(event) => void update({ historyEnabled: event.target.checked })} /></label>
        <label className="setting-row"><span className="setting-copy"><strong>{tr('История буфера обмена', 'Clipboard history')}</strong><span>{tr('Нет фонового мониторинга; сохраняются только операции Cure Voicer', 'No background monitoring; only Cure Voicer operations are saved')}</span></span><input type="checkbox" checked={preferences.clipboardHistoryEnabled} onChange={(event) => void update({ clipboardHistoryEnabled: event.target.checked })} /></label>
        <label className="setting-row"><span className="setting-copy"><strong>{tr('Облачная обработка', 'Cloud processing')}</strong><span>{tr('Только для явно выбранных будущих провайдеров; сейчас внешние сервисы не подключены', 'Consent for explicitly selected future providers; no external service is currently connected')}</span></span><input type="checkbox" checked={preferences.cloudProcessingEnabled} onChange={(event) => void update({ cloudProcessingEnabled: event.target.checked })} /></label>
        <label className="setting-row"><span className="setting-copy"><strong>{tr('Автоматические обновления', 'Automatic updates')}</strong><span>{tr('Проверять GitHub Releases и загружать подписанные обновления', 'Check GitHub Releases and download signed updates')}</span></span><input type="checkbox" checked={preferences.automaticUpdatesEnabled} onChange={(event) => void update({ automaticUpdatesEnabled: event.target.checked })} /></label>
        <label className="setting-row"><span className="setting-copy"><strong>{tr('Срок хранения', 'Retention')}</strong><span>{tr('Старые записи удаляются автоматически', 'Old entries are removed automatically')}</span></span><select value={preferences.clipboardRetentionDays} onChange={(event) => void update({ clipboardRetentionDays: Number(event.target.value) })}>{[1, 7, 30, 90].map((days) => <option key={days} value={days}>{days} {tr('дн.', 'days')}</option>)}</select></label>
        <label className="setting-row"><span className="setting-copy"><strong>{tr('Тема', 'Theme')}</strong></span><select value={preferences.theme} onChange={(event) => void update({ theme: event.target.value as AppPreferences['theme'] })}><option value="system">{tr('Системная', 'System')}</option><option value="light">{tr('Светлая', 'Light')}</option><option value="dark">{tr('Тёмная', 'Dark')}</option></select></label>
        <label className="setting-row"><span className="setting-copy"><strong>{tr('Язык интерфейса', 'Interface language')}</strong></span><select value={preferences.locale} onChange={(event) => void update({ locale: event.target.value as AppPreferences['locale'] })}><option value="system">{tr('Системный', 'System')}</option><option value="ru">Русский</option><option value="en">English</option></select></label>
      </div>
      <section className="update-card" aria-label={tr('Обновления приложения', 'Application updates')}>
        <div className="update-card-copy">
          <strong>{tr('Cure Voicer', 'Cure Voicer')} {updateStatus?.currentVersion ?? ''}</strong>
          <span role="status">{updaterMessage}</span>
        </div>
        {updateStatus?.state === 'downloading' && (
          <progress value={updateStatus.progress ?? 0} max="100">
            {Math.round(updateStatus.progress ?? 0)}%
          </progress>
        )}
        <div className="update-actions">
          {updateStatus?.state === 'downloaded' ? (
            <button type="button" onClick={() => void client.installUpdate()}>
              {tr('Перезапустить и установить', 'Restart and install')}
            </button>
          ) : requiresManualDownload ? (
            <button type="button" onClick={() => void client.openReleasesPage()}>
              {tr('Открыть GitHub Releases', 'Open GitHub Releases')}
            </button>
          ) : (
            <button type="button" disabled={updateBusy} onClick={() => void client.checkForUpdates()}>
              {updateBusy ? tr('Проверяю…', 'Checking…') : tr('Проверить обновления', 'Check for updates')}
            </button>
          )}
        </div>
      </section>
      <div className="data-actions"><button type="button" onClick={() => void client.exportSettings().then((done) => setStatus(done ? tr('Настройки экспортированы', 'Settings exported') : tr('Экспорт отменён', 'Export canceled')))}>{tr('Экспорт', 'Export')}</button><button type="button" onClick={() => void client.importSettings().then((next) => { if (next) setPreferences(next); setStatus(next ? tr('Настройки импортированы', 'Settings imported') : tr('Импорт отменён', 'Import canceled')) })}>{tr('Импорт', 'Import')}</button><button type="button" className="danger" onClick={() => void client.clearClipboardHistory().then(() => { setItems([]); setStatus(tr('История буфера очищена', 'Clipboard history cleared')) })}>{tr('Очистить буфер', 'Clear clipboard')}</button></div>
      <input className="template-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={tr('Поиск в истории буфера', 'Search clipboard history')} disabled={!preferences.clipboardHistoryEnabled} />
      <div className="clipboard-list">{visible.map((item) => <button type="button" key={item.id} onClick={() => void client.copyText(item.text)}><span>{item.text}</span><small>{new Date(item.createdAt).toLocaleString(locale)}</small></button>)}</div>
      <p className="inline-message" role="status">{status}</p>
    </div>
  )
}

function describeUpdateStatus(status: UpdateStatus, locale: 'ru' | 'en'): string {
  const tr = (ru: string, en: string): string => locale === 'ru' ? ru : en
  switch (status.state) {
    case 'disabled':
      return status.reason === 'unsigned-or-development-build'
        ? tr(
          'Автообновление доступно в установленной подписанной сборке. Для этой сборки можно скачать релиз вручную.',
          'Automatic updates are available in signed installed builds. Download a release manually for this build.'
        )
        : tr('Автоматическая проверка отключена', 'Automatic checks are disabled')
    case 'idle':
      return tr('Готово к проверке обновлений', 'Ready to check for updates')
    case 'checking':
      return tr('Проверяю GitHub Releases…', 'Checking GitHub Releases…')
    case 'available':
      return tr(
        `Найдена версия ${status.availableVersion ?? ''}. Начинаю загрузку…`,
        `Version ${status.availableVersion ?? ''} is available. Starting download…`
      )
    case 'downloading':
      return tr(
        `Загружаю обновление: ${Math.round(status.progress ?? 0)}%`,
        `Downloading update: ${Math.round(status.progress ?? 0)}%`
      )
    case 'downloaded':
      return tr(
        `Версия ${status.availableVersion ?? ''} готова к установке`,
        `Version ${status.availableVersion ?? ''} is ready to install`
      )
    case 'up-to-date':
      return tr('У вас установлена последняя версия', 'You are running the latest version')
    case 'error':
      return tr(
        'Не удалось проверить обновления. Проверьте интернет или откройте GitHub Releases.',
        'Could not check for updates. Check your connection or open GitHub Releases.'
      )
  }
}

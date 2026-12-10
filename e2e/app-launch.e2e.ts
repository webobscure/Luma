import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'

test('launches hardened settings UI and exposes only the typed preload surface', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'cure-voicer-e2e-'))
  const application = await electron.launch({
    // The scenario intentionally starts in Russian and then verifies the live
    // switch to English. GitHub runners otherwise inherit different OS locales.
    args: ['.', '--lang=ru'],
    env: {
      ...process.env,
      CURE_VOICER_E2E: '1',
      CURE_VOICER_SMOKE_USER_DATA: userData
    }
  })
  try {
    await application.firstWindow()
    await expect
      .poll(() => application.windows().some((candidate) => candidate.url().includes('/index.html')))
      .toBe(true)
    await expect
      .poll(() => application.windows().some((candidate) => candidate.url().includes('/overlay.html')))
      .toBe(true)
    const page = application.windows().find((candidate) => candidate.url().includes('/index.html'))
    const overlay = application.windows().find((candidate) => candidate.url().includes('/overlay.html'))
    if (!page) throw new Error('Settings window was not created')
    if (!overlay) throw new Error('Overlay window was not created')
    await expect(page).toHaveTitle('Luma')
    await expect(overlay).toHaveTitle('Luma')
    await expect(overlay.locator('.cancel-action')).toHaveAttribute(
      'aria-label',
      'Отменить диктовку'
    )
    await expect(overlay.locator('.complete-action')).toHaveAttribute(
      'aria-label',
      'Завершить диктовку'
    )
    await expect.poll(() => overlay.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      recordingActionType: typeof window.cureVoicerOverlay?.recordingAction
    }))).toEqual({
      width: 140,
      height: process.platform === 'win32' ? 39 : 30,
      recordingActionType: 'function'
    })
    await expect(page.locator('.sidebar-brand img')).toHaveAttribute(
      'src',
      /luma-liquid-glass-icon/
    )
    const security = await page.evaluate(() => ({
      requireType: typeof Reflect.get(window, 'require'),
      processType: typeof Reflect.get(window, 'process'),
      diagnosticType: typeof window.cureVoicer?.getDiagnosticReport,
      rawSendType: typeof Reflect.get(window.cureVoicer ?? {}, 'send'),
      rawInvokeType: typeof Reflect.get(window.cureVoicer ?? {}, 'invoke')
    }))
    expect(security.requireType).toBe('undefined')
    expect(security.processType).toBe('undefined')
    expect(security.rawSendType).toBe('undefined')
    expect(security.rawInvokeType).toBe('undefined')
    expect(security.diagnosticType).toBe('function')

    await expect(page.locator('#onboarding')).toBeVisible()
    await page.locator('#onboarding').getByRole('button', { name: 'Продолжить' }).click()
    await expect(page.getByRole('heading', { name: 'Как вы будете использовать Luma?' })).toBeVisible()
    const keyboardOnly = page.locator('#onboarding').getByRole('radio', { name: /Только клавиатура/u })
    await keyboardOnly.click()
    await expect(keyboardOnly).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then((info) => info.preferences.productMode))).toBe('keyboard')
    const dictationOnly = page.locator('#onboarding').getByRole('radio', { name: /Только диктовка/u })
    await dictationOnly.click()
    await expect(dictationOnly).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then((info) => info.preferences.productMode))).toBe('dictation')
    await page.locator('#onboarding').evaluate((element) => {
      ;(element as HTMLElement).hidden = true
    })
    await page.getByRole('button', { name: 'Диагностика' }).click()
    await expect(page.getByText('Защищённое хранилище')).toBeVisible()
    await expect(page.getByText('Диагностика не включает распознанный текст')).toBeVisible()

    await page.getByRole('button', { name: 'Словарь' }).click()
    await expect(page.locator('#vocabularyReactRoot input')).toBeVisible()
    await page.getByRole('button', { name: 'История' }).click()
    await expect(page.locator('#historyReactRoot .history-empty')).toBeVisible()

    await page.getByRole('button', { name: 'Буфер и данные' }).click()
    const preferenceSelects = page.locator('#clipboardReactRoot select')
    await preferenceSelects.nth(1).selectOption('dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await preferenceSelects.nth(2).selectOption('en')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await page.getByRole('button', { name: 'History' }).click()
    await expect(page.getByText('History is empty')).toBeVisible()
    await page.getByRole('button', { name: 'Models' }).click()
    await expect(page.getByText('Active model')).toBeVisible()
    await expect(page.getByText('Text correction')).toBeVisible()
    await page.getByRole('button', { name: 'General' }).click()
    await expect(page.locator('#generalReactRoot').getByText('Quick access')).toBeVisible()
    await expect(page.locator('#generalReactRoot').getByText('Insertion method')).toBeVisible()
    await page.getByRole('button', { name: 'Dictation' }).click()
    await expect(page.locator('#dictationReactRoot').getByText('Floating indicator')).toBeVisible()
    await expect(page.locator('#dictationReactRoot').getByText('Screen position')).toBeVisible()
    await page.getByRole('button', { name: 'Voice commands' }).click()
    await expect(page.locator('#commandsReactRoot').getByText('Cancel', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Editor' }).click()
    await expect(page.locator('#editorReactRoot').getByRole('button', { name: 'Process' })).toBeVisible()
    await page.getByRole('button', { name: 'Keyboard shortcuts' }).click()
    await expect(page.locator('#hotkeysReactRoot').getByText('Process selected text')).toBeVisible()
    await expect(page.locator('#hotkeysReactRoot').getByText('Fix layout of word or selection')).toBeVisible()
    const settingsScroll = page.locator('.content-scroll')
    const initialScrollMetrics = await settingsScroll.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop
    }))
    expect(initialScrollMetrics.scrollHeight).toBeGreaterThan(initialScrollMetrics.clientHeight)
    expect(initialScrollMetrics.scrollTop).toBe(0)
    await settingsScroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await expect.poll(() => settingsScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0)
    await settingsScroll.evaluate((element) => {
      element.scrollTop = 0
    })
    const correctionShortcut = page
      .locator('#hotkeysReactRoot .command-setting-card')
      .filter({ hasText: 'Fix layout of word or selection' })
      .locator('.shortcut-capture')
    await correctionShortcut.click()
    await correctionShortcut.evaluate((element) => {
      element.dispatchEvent(new KeyboardEvent('keydown', {
        altKey: true,
        bubbles: true,
        code: 'AltRight',
        key: 'Alt'
      }))
      element.dispatchEvent(new KeyboardEvent('keyup', {
        bubbles: true,
        code: 'AltRight',
        key: 'Alt'
      }))
    })
    await expect(correctionShortcut).toHaveAttribute('data-accelerator', 'RightOption')
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then(
      (info) => info.preferences.shortcutBindings['keyboard.correct-selection-or-word']
    ))).toBe('RightOption')
    const presetDictationShortcut = page
      .locator('#hotkeysReactRoot .command-setting-card')
      .filter({ hasText: 'Dictate with selected preset' })
      .locator('.shortcut-capture')
    await expect(presetDictationShortcut).toHaveAttribute('data-accelerator', '')
    const layoutShortcut = page
      .locator('#hotkeysReactRoot .command-setting-card')
      .filter({ hasText: 'Switch keyboard layout' })
      .locator('.shortcut-capture')
    // DOM click deliberately does not focus a button: this reproduces macOS
    // WebKit's mouse behavior and must still start shortcut capture.
    await layoutShortcut.evaluate((element) => { (element as HTMLButtonElement).blur(); (element as HTMLButtonElement).click() })
    await expect(layoutShortcut).toBeFocused()
    await expect(layoutShortcut).toContainText('Press shortcut…')
    await layoutShortcut.press('Alt+Space')
    await expect(layoutShortcut).toHaveAttribute('data-accelerator', 'Alt+Space')
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then(
      (info) => info.preferences.shortcutBindings['keyboard.switch-layout']
    ))).toBe('Alt+Space')
    await layoutShortcut.click()
    await layoutShortcut.evaluate((element) => {
      element.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true,
        code: 'ShiftLeft',
        key: 'Shift',
        shiftKey: true
      }))
      element.dispatchEvent(new KeyboardEvent('keydown', {
        altKey: true,
        bubbles: true,
        code: 'AltLeft',
        key: 'Alt',
        shiftKey: true
      }))
    })
    await expect(layoutShortcut).toHaveAttribute('data-accelerator', 'Shift+Alt')
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then(
      (info) => info.preferences.shortcutBindings['keyboard.switch-layout']
    ))).toBe('Shift+Alt')
    await page.getByRole('button', { name: 'Integrations' }).click()
    await expect(page.locator('#integrationsReactRoot').getByText('Do not insert').first()).toBeVisible()
    await page.getByRole('button', { name: 'Exceptions' }).click()
    const abbreviationInput = page.getByRole('textbox', { name: 'Russian and English abbreviations' })
    await abbreviationInput.fill('ЖБЦ ZBC zbc')
    await abbreviationInput.press('Enter')
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then(
      (info) => info.preferences.keyboardCorrectionIgnoredWords
    ))).toEqual(['ЖБЦ', 'ZBC'])
    await page.getByRole('button', { name: 'Templates' }).click()
    await page.getByRole('button', { name: 'Exceptions' }).click()
    await expect(page.locator('#exceptionsReactRoot').getByText('ЖБЦ', { exact: true })).toBeVisible()
    await page.screenshot({ path: 'test-results/luma-liquid-glass-settings.png' })
    await page.getByRole('button', { name: 'Remove ZBC', exact: true }).click()
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then(
      (info) => info.preferences.keyboardCorrectionIgnoredWords
    ))).toEqual(['ЖБЦ'])
    const onlyListed = page.locator('#exceptionsReactRoot').getByRole('radio', { name: /Only in the list/u })
    await onlyListed.click()
    await expect(onlyListed).toHaveAttribute('aria-checked', 'true')
    const applicationInput = page.locator('#exceptionsReactRoot').getByPlaceholder('Search installed applications')
    await applicationInput.fill('LumaDictionaryTest.app')
    await applicationInput.press('Enter')
    await expect(page.locator('#exceptionsReactRoot').getByText('LumaDictionaryTest.app', { exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then(
      (info) => ({
        scope: info.preferences.keyboardCorrectionScope,
        applications: info.preferences.keyboardCorrectionApplicationIds
      })
    ))).toEqual({ scope: 'only', applications: ['LumaDictionaryTest.app'] })
    await page.getByRole('button', { name: 'Templates' }).click()
    await expect(page.locator('#templatesReactRoot').getByPlaceholder('Name')).toBeVisible()
    await page.getByRole('button', { name: 'Clipboard and data' }).click()
    await expect(page.locator('#clipboardReactRoot').getByText('Save dictation history')).toBeVisible()
    await expect(page.locator('#clipboardReactRoot').getByText(
      'Automatic updates', { exact: true }
    )).toBeVisible()
    await expect(page.locator('#clipboardReactRoot').getByText(
      /Automatic updates are available in signed installed builds/u
    )).toBeVisible()
    await expect(page.locator('#clipboardReactRoot').getByRole('button', {
      name: 'Open GitHub Releases'
    })).toBeVisible()
    await page.getByRole('button', { name: 'Diagnostics' }).click()
    await expect(page.locator('#diagnosticsReactRoot').getByText('Version', { exact: true })).toBeVisible()

    await page.locator('#onboarding').evaluate((element) => {
      ;(element as HTMLElement).hidden = false
    })
    await page.locator('#onboarding').getByRole('button', { name: 'Continue' }).click()
    await page.locator('#onboarding').getByRole('button', { name: 'Continue' }).click()
    await page.locator('#onboarding').getByRole('button', { name: 'Continue' }).click()
    await page.locator('#onboarding').getByRole('button', { name: 'Start using Luma' }).click()
    await expect.poll(()=>application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html'))?.isVisible())).toBe(false)
    await expect.poll(() => readOnboardingCompletion(userData)).toBe(true)
  } finally {
    await application.evaluate(({ app }) => app.exit(0)).catch(() => undefined)
    await application.close().catch(() => undefined)
    await rm(userData, { recursive: true, force: true })
  }
})

test('keeps existing settings after rebranding and releases the former hard reload shortcut', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'luma-upgrade-e2e-'))
  await writeFile(path.join(userData, 'settings.json'), JSON.stringify({
    preferences: {
      productMode: 'dictation',
      activationMode: 'toggle',
      onboardingCompleted: true,
      locale: 'en',
      shortcutDefaultsVersion: 2,
      shortcutBindings: { 'selection.transform': 'CommandOrControl+Shift+R' },
      keyboardCorrectionIgnoredWords: ['ЖБЦ', 'ZBC']
    }
  }))
  try {
    for (let launch = 0; launch < 2; launch += 1) {
      const application = await electron.launch({
        args: ['.'],
        env: { ...process.env, CURE_VOICER_E2E: '1', CURE_VOICER_SMOKE_USER_DATA: userData }
      })
      try {
        await application.firstWindow()
        await expect.poll(() => application.windows().some((window) => window.url().includes('/index.html'))).toBe(true)
        const page = application.windows().find((window) => window.url().includes('/index.html'))!
        await expect(page).toHaveTitle('Luma')
        await expect.poll(() => page.evaluate(() => window.cureVoicer?.getAppInfo().then((info) => ({
          words: info.preferences.keyboardCorrectionIgnoredWords,
          transform: info.preferences.shortcutBindings['selection.transform'],
          version: info.preferences.shortcutDefaultsVersion
        })))).toEqual({ words: ['ЖБЦ', 'ZBC'], transform: '', version: 3 })
        expect(await application.evaluate(({ app, globalShortcut }) => ({
          name: app.getName(),
          userData: app.getPath('userData'),
          interceptsReload: globalShortcut.isRegistered('Control+Shift+R')
        }))).toEqual({ name: 'Luma', userData, interceptsReload: false })
      } finally {
        await application.evaluate(({ app }) => app.exit(0)).catch(() => undefined)
        await application.close().catch(() => undefined)
      }
    }
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})

function readOnboardingCompletion(userData: string): boolean {
  const database = new DatabaseSync(path.join(userData, 'cure-voicer.sqlite3'), { readOnly: true })
  try {
    const row = database.prepare("SELECT value FROM settings WHERE key = 'preferences'").get() as { value?: string } | undefined
    if (!row?.value) return false
    return (JSON.parse(row.value) as { onboardingCompleted?: boolean }).onboardingCompleted === true
  } finally {
    database.close()
  }
}

import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JsonHelper, readWav, encodeWav } from './native-lab.mjs'
const config = JSON.parse(await readFile(process.env.LUMA_LAB_CONFIG, 'utf8'))
await mkdir(path.join(config.reportDir, 'profile'), { recursive: true })
app.setPath('userData', path.join(config.reportDir, 'profile'))
app.setName('Luma Electron Lab')
const directory = path.dirname(fileURLToPath(import.meta.url))
let input, asr, sequence = 0
const save = async (name, value) => {
  const temporary = path.join(config.reportDir, `${name}.tmp`)
  await writeFile(temporary, JSON.stringify(value, null, 2))
  await rename(temporary, path.join(config.reportDir, name))
}
app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  ipcMain.handle('lab', async (_event, command, payload = {}) => {
    if (command === 'config') return { backend: 'Electron', autoRun: config.autoRun }
    if (command === 'ready') { await save('ready.json', { pid: process.pid }); return true }
    if (command === 'should_start') return readFile(path.join(config.reportDir, 'go')).then(() => true, () => false)
    if (command === 'samples') {
      if (!['russian', 'english'].includes(payload.fixture)) throw new Error('Unknown fixture')
      return Array.from(readWav(await readFile(path.join(config.fixtureDir, `${payload.fixture}.wav`))))
    }
    if (command === 'context') {
      const start = performance.now()
      input ??= new JsonHelper(path.join(config.helperDir, 'cure-voicer-input'), ['serve'], 'CVINPUT:')
      const response = await input.request({ type: 'keyboard-context' })
      if (!response.context) throw new Error('Missing context response')
      return { elapsedMs: performance.now() - start }
    }
    if (command === 'transcribe') {
      const start = performance.now()
      if (!Array.isArray(payload.samples) || !payload.samples.length || payload.samples.length > 16000 * 120) throw new Error('Invalid audio duration')
      const wav = path.join(config.reportDir, `lab-${sequence++}.wav`)
      await writeFile(wav, encodeWav(payload.samples))
      const prepareMs = performance.now() - start
      try {
        asr ??= new JsonHelper(path.join(config.helperDir, 'cure-voicer-asr'), [], 'CVJSON:')
        await asr.ready
        const infer = performance.now()
        const response = await asr.request({ type: 'transcribe', audioPath: wav })
        return { text: response.text, prepareMs, asrMs: performance.now() - infer, backendMs: performance.now() - start }
      } finally { await rm(wav, { force: true }) }
    }
    if (command === 'report') { await save('complete.json', payload); return true }
    throw new Error('Unknown command')
  })
  const window = new BrowserWindow({ width: 900, height: 640, title: 'Luma Performance Lab', webPreferences: { preload: path.join(directory, 'electron-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  void window.loadFile(path.resolve(directory, '../../prototypes/tauri/dist/index.html'))
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => { input?.close(); asr?.close() })
process.on('SIGTERM', () => { input?.close(); asr?.close(); app.exit(0) })

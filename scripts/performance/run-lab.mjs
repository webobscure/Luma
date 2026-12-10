import { JsonHelper } from './native-lab.mjs'
import { spawn, execFileSync } from 'node:child_process'
import { readFile, writeFile, mkdir, access } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
const root = path.resolve(import.meta.dirname, '../..')
const cache = path.join(root, '.performance-cache')
const electron = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const rust = path.join(root, 'prototypes/tauri/src-tauri/target/release/bundle/macos/Luma Rust Lab.app/Contents/MacOS/luma-rust-lab')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const exists = file => access(file).then(() => true, () => false)
function processes() {
  return execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,command='], { encoding: 'utf8' }).trim().split('\n').map(line => {
    const [pid, ppid, rss, cpu, ...command] = line.trim().split(/\s+/)
    return { pid: +pid, ppid: +ppid, rssKiB: +rss, cpuPercent: +cpu, command: command.join(' ') }
  })
}
function snapshot(main, before) {
  const rows = processes(), selected = new Set([main])
  for (let pass = 0; pass < 6; pass++) for (const row of rows) if (selected.has(row.ppid)) selected.add(row.pid)
  for (const row of rows) if (!before.has(row.pid) && /com\.apple\.WebKit\.(?:WebContent|Networking|GPU)/.test(row.command)) selected.add(row.pid)
  const items = rows.filter(row => selected.has(row.pid)).map(({ command, ...row }) => ({ ...row, role: command.includes('WebKit') ? 'WebKit' : command.includes('cure-voicer-asr') ? 'ASR' : command.includes('cure-voicer-input') ? 'input' : command.includes('Helper') ? 'renderer/GPU' : 'host' }))
  return { aggregateRssMiB: items.reduce((sum, item) => sum + item.rssKiB, 0) / 1024, cpuPercent: items.reduce((sum, item) => sum + item.cpuPercent, 0), processes: items }
}
async function trial(backend, iteration, asr = false) {
  const reportDir = path.join(cache, `trial-${backend}-${iteration}-${Date.now()}`)
  await mkdir(reportDir, { recursive: true })
  const config = { reportDir, fixtureDir: path.join(cache, 'fixtures'), helperDir: path.join(cache, 'native'), autoRun: asr }
  const configuration = path.join(reportDir, 'config.json')
  await writeFile(configuration, JSON.stringify(config))
  const checker = new JsonHelper(path.join(cache, 'native/cure-voicer-input'), ['serve'], 'CVINPUT:')
  const initialContext = (await checker.request({type:'keyboard-context'})).context
  const before = new Set(processes().map(row => row.pid))
  const start = performance.now()
  const child = spawn(backend === 'electron' ? electron : rust, backend === 'electron' ? [path.join(root, 'scripts/performance/electron-lab.mjs')] : [], { env: { ...process.env, LUMA_LAB_CONFIG: configuration }, stdio: ['ignore', 'pipe', 'pipe'] })
  let diagnostics = ''
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-6000) })
  child.stdout.on('data', () => {})
  const waitFor = async (filename, timeout) => {
    const deadline = performance.now() + timeout
    while (!await exists(path.join(reportDir, filename))) {
      if (child.exitCode !== null || performance.now() > deadline) throw new Error(`${backend} failed waiting for ${filename}: ${diagnostics}`)
      await delay(20)
    }
  }
  try {
    await waitFor('ready.json', 40000)
    const startupMs = performance.now() - start
    const oneShot = JSON.parse(execFileSync(path.join(cache, 'native/cure-voicer-input'), ['keyboard-context'], {encoding:'utf8'}))
    const pooled = (await checker.request({type:'keyboard-context'})).context
    if (pooled.processId !== oneShot.processId) throw new Error('Persistent context is stale after focus changed')
    const focusChanged = initialContext.processId !== oneShot.processId
    if (!focusChanged) throw new Error('Foreground freshness check requires an actual app focus change')
    const idle = []
    for (let i = 0; i < 6; i++) { await delay(200); idle.push(snapshot(child.pid, before)) }
    let result, model = []
    if (asr) {
      await writeFile(path.join(reportDir, 'go'), 'start')
      await waitFor('complete.json', 120000)
      result = JSON.parse(await readFile(path.join(reportDir, 'complete.json'), 'utf8'))
      if (result.error) throw new Error(result.error)
      for (let i = 0; i < 4; i++) { await delay(200); model.push(snapshot(child.pid, before)) }
    }
    console.log(JSON.stringify({ backend, iteration, startupMs: +startupMs.toFixed(1), idleRssMiB: +median(idle.map(s => s.aggregateRssMiB)).toFixed(1), modelRssMiB: model.length ? +median(model.map(s => s.aggregateRssMiB)).toFixed(1) : null }))
    return { backend, iteration, startupMs, idle, model, result, foregroundFreshnessVerified: focusChanged }
  } finally {
    checker.close()
    child.kill('SIGTERM')
    for (let i = 0; i < 20 && child.exitCode === null; i++) await delay(100)
    if (child.exitCode === null) child.kill('SIGKILL')
    await delay(300)
  }
}
function median(values) { const sorted = [...values].sort((a,b) => a-b); return sorted.length % 2 ? sorted[(sorted.length-1)/2] : (sorted[sorted.length/2-1] + sorted[sorted.length/2])/2 }
const results = []
const only = process.argv[2]
for (let i = 0; i < 5; i++) {
  for (const backend of (i % 2 ? ['rust', 'electron'] : ['electron', 'rust'])) {
    if (only && only !== backend) continue
    results.push(await trial(backend, i))
  }
}
for (const backend of ['electron', 'rust']) if (!only || only === backend) results.push(await trial(backend, 'asr', true))
await mkdir(path.join(root, 'performance'), { recursive: true })
await writeFile(path.join(root, 'performance', `lab-${only || 'comparison'}.json`), JSON.stringify({ environment: { platform: os.platform(), arch: os.arch(), release: os.release(), cpu: os.cpus()[0].model }, methodology: { iterations: 5, idleSamples: 6, modelSamples: 4, rss: 'Aggregate RSS, includes shared pages; WebKit XPCs attributed by process birth during isolated trial. Not physical footprint.', latency: 'Prepared mono 16 kHz PCM to the same React editor; excludes microphone/hotkey and OS insertion.' }, results }, null, 2))

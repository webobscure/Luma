import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const appPath = process.env.CURE_VOICER_APP_PATH ?? '/Applications/Cure Voicer.app'
const inputBinary = path.join(appPath, 'Contents/Resources/bin/cure-voicer-input')

if (process.platform !== 'darwin') throw new Error('This integration test requires macOS')
await access(inputBinary)

const physicalKeys = {
  q: 12, w: 13, e: 14, r: 15, t: 17, y: 16, u: 32, i: 34, o: 31, p: 35,
  a: 0, s: 1, d: 2, f: 3, g: 5, h: 4, j: 38, k: 40, l: 37,
  z: 6, x: 7, c: 8, v: 9, b: 11, n: 45, m: 46,
  ',': 43, '.': 47, ';': 41, "'": 39, '[': 33, ']': 30, '`': 50,
  ' ': 49
}

const scenarios = [
  { sourceLayout: 'en', typed: 'ghbdtn ', expected: 'привет ', targetLayout: 'ru' },
  { sourceLayout: 'ru', typed: 'hello ', expected: 'hello ', targetLayout: 'en' },
  { sourceLayout: 'en', typed: 'Ntgthm ', expected: 'Теперь ', targetLayout: 'ru' },
  {
    sourceLayout: 'en',
    typed: 'yerf ghjdthbv nt,z ',
    expected: 'нука проверим тебя ',
    targetLayout: 'ru'
  },
  {
    sourceLayout: 'en',
    typed: 'ghbdtn ns djj,ot hf,jnftim ',
    expected: 'привет ты вообще работаешь ',
    targetLayout: 'ru'
  }
]

const originalLayout = await readLayout()
let documentCreated = false
try {
  await runAppleScript([
    'tell application "TextEdit"',
    'activate',
    'make new document',
    'end tell'
  ].join('\n'))
  documentCreated = true
  await wait(500)

  const results = []
  for (const scenario of scenarios) {
    await setTextEditText('')
    await ensureLayout(scenario.sourceLayout)
    await wait(200)
    await typePhysicalText(scenario.typed)
    await correctRecentText(
      Array.from(scenario.typed).length,
      scenario.expected,
      scenario.targetLayout
    )
    await wait(100)
    const actual = await readTextEditText()
    const layout = await readLayout()
    results.push({ ...scenario, actual, layout })
    if (actual !== scenario.expected || layout !== scenario.targetLayout) {
      throw new Error(
        `Correction failed for ${JSON.stringify(scenario.typed)}: ` +
        `expected ${JSON.stringify(scenario.expected)} / ${scenario.targetLayout}, ` +
        `received ${JSON.stringify(actual)} / ${layout}`
      )
    }
  }
  process.stdout.write(`${JSON.stringify({ appPath, results }, null, 2)}\n`)
} finally {
  if (documentCreated) {
    await runAppleScript('tell application "TextEdit" to close front document saving no')
      .catch(() => undefined)
  }
  if (originalLayout === 'en' || originalLayout === 'ru') {
    await ensureLayout(originalLayout).catch(() => undefined)
  }
}

async function readLayout() {
  const { stdout } = await execFileAsync(inputBinary, ['layout'], { timeout: 3_000 })
  return stdout.trim()
}

async function ensureLayout(targetLayout) {
  const response = await sendHelperRequest({ type: 'ensure-layout', targetLayout })
  if (response.layout !== targetLayout) {
    throw new Error(response.error ?? `Could not select ${targetLayout}`)
  }
}

async function correctRecentText(deletionCount, replacement, targetLayout) {
  const response = await sendHelperRequest({
    type: 'correct',
    deletionCount,
    replacement,
    targetLayout
  })
  if (response.error) throw new Error(response.error)
}

async function sendHelperRequest(payload) {
  const id = `integration-${Date.now()}`
  const child = spawn(inputBinary, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdin.end(`${JSON.stringify({ id, ...payload })}\n`)
  const exitCode = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill()
      reject(new Error('Timed out while running the native input operation'))
    }, 5_000)
    child.once('error', reject)
    child.once('exit', (code) => {
      clearTimeout(timeout)
      resolve(code)
    })
  })
  const response = stdout
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('CVINPUT:'))
    .map((line) => JSON.parse(line.slice('CVINPUT:'.length)))
    .find((candidate) => candidate.id === id)
  if (exitCode !== 0 || !response || response.error) {
    throw new Error(response?.error ?? stderr.trim() ?? 'Native input operation failed')
  }
  return response
}

async function typePhysicalText(text) {
  const events = Array.from(text).map((character) => {
    const normalized = character.toLocaleLowerCase('en')
    const keycode = physicalKeys[normalized]
    if (keycode === undefined) throw new Error(`Unsupported integration-test key: ${character}`)
    return `key code ${keycode}${character !== normalized ? ' using shift down' : ''}\ndelay 0.02`
  }).join('\n')
  await runAppleScript([
    'tell application "TextEdit" to activate',
    'delay 0.2',
    'tell application "System Events"',
    events,
    'end tell'
  ].join('\n'))
}

async function setTextEditText(text) {
  if (text !== '') throw new Error('The integration test only clears its temporary document')
  await runAppleScript('tell application "TextEdit" to set text of front document to ""')
}

async function readTextEditText() {
  const { stdout } = await execFileAsync('/usr/bin/osascript', [
    '-e', 'tell application "TextEdit" to return text of front document'
  ], { timeout: 5_000 })
  return stdout.replace(/\r?\n$/u, '')
}

async function runAppleScript(script) {
  await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout: 15_000 })
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const appPath = process.argv[2] ?? path.resolve('release/mac-arm64/Luma.app')
const expectedIdentifier = 'com.curevoicer.desktop'

if (process.platform !== 'darwin') {
  console.info('macOS application signature verification skipped on this platform')
  process.exit(0)
}

await execFileAsync('codesign', [
  '--verify',
  '--deep',
  '--strict',
  '--verbose=2',
  appPath
])
const { stderr } = await execFileAsync('codesign', [
  '--display',
  '--verbose=2',
  appPath
])
const identifier = stderr
  .split(/\r?\n/u)
  .find((line) => line.startsWith('Identifier='))
  ?.slice('Identifier='.length)

if (identifier !== expectedIdentifier) {
  throw new Error(
    `Invalid macOS code identity: expected ${expectedIdentifier}, received ${identifier ?? 'none'}`
  )
}

const { stdout: entitlements } = await execFileAsync('codesign', ['--display', '--entitlements', '-', '--xml', appPath])
if (!/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\s*\/>/u.test(entitlements)) {
  throw new Error('Packaged Luma is missing the audio-input entitlement required by hardened runtime')
}

console.info(`macOS application signature is valid (${identifier})`)

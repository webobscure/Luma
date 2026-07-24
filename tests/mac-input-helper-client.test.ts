import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  MacInputHelperClient,
  MacInputHelperUnavailableError
} from '../src/main/services/mac-input-helper-client'

const fakeHelperSource = String.raw`
const readline = require('node:readline')
process.stdout.write('CVINPUT:{"event":"ready"}\n')
const lines = readline.createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.type === 'layout') {
    process.stdout.write('CVINPUT:' + JSON.stringify({ id: request.id, layout: 'en' }) + '\n')
    return
  }
  process.stdout.write('CVINPUT:' + JSON.stringify({ id: request.id, layout: request.targetLayout }) + '\n')
})
`

describe('MacInputHelperClient', () => {
  it('reuses one validated JSON-lines helper for layout and correction requests', async () => {
    let launches = 0
    const client = new MacInputHelperClient('unused-in-test', () => {
      launches += 1
      return spawn(process.execPath, ['-e', fakeHelperSource], {
        stdio: ['pipe', 'pipe', 'pipe']
      })
    })

    await expect(client.getActiveKeyboardLayout()).resolves.toBe('en')
    await expect(client.ensureKeyboardLayout('ru')).resolves.toBeUndefined()
    await expect(client.correctRecentText(2, 'ru', [
      { keycode: 35, shiftKey: false },
      { keycode: 18, shiftKey: false }
    ])).resolves.toBeUndefined()
    expect(launches).toBe(1)

    client.dispose()
  })

  it('marks only a pre-request startup failure as safe for compatibility fallback', async () => {
    const client = new MacInputHelperClient('unused-in-test', () =>
      spawn(process.execPath, ['-e', 'process.exit(1)'], {
        stdio: ['pipe', 'pipe', 'pipe']
      }))

    await expect(client.getActiveKeyboardLayout()).rejects.toBeInstanceOf(
      MacInputHelperUnavailableError
    )
    client.dispose()
  })
})

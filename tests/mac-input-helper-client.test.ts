import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  MacInputHelperClient,
  MacInputHelperRequestError,
  MacInputHelperUnavailableError
} from '../src/main/services/mac-input-helper-client'

const fakeHelperSource = String.raw`
const readline = require('node:readline')
process.stdout.write('CVINPUT:{"event":"ready"}\n')
const lines = readline.createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.type === 'keyboard-context') {
    process.stdout.write('CVINPUT:' + JSON.stringify({ id: request.id, context: { applicationId: 'com.notproton.game.2124490', processId: 42, isSecureField: false } }) + '\n')
    return
  }
  if (request.type === 'layout') {
    process.stdout.write('CVINPUT:' + JSON.stringify({ id: request.id, layout: 'en' }) + '\n')
    return
  }
  if (request.type === 'toggle-layout') {
    process.stdout.write('CVINPUT:' + JSON.stringify({ id: request.id, layout: 'ru' }) + '\n')
    return
  }
  process.stdout.write('CVINPUT:' + JSON.stringify({ id: request.id, layout: request.targetLayout }) + '\n')
})
`

describe('MacInputHelperClient', () => {
  it('reads foreground context again for every guard instead of caching an app', async () => {
    const source = String.raw`
process.stdout.write('CVINPUT:{"event":"ready"}\n')
let pid = 40
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line)
  process.stdout.write('CVINPUT:' + JSON.stringify({id:request.id,context:{processId:++pid,isSecureField:false}}) + '\n')
})
`
    const client = new MacInputHelperClient('unused-in-test', () => spawn(process.execPath, ['-e', source], { stdio: ['pipe', 'pipe', 'pipe'] }))
    try {
      expect((await client.getKeyboardContext()).processId).toBe(41)
      expect((await client.getKeyboardContext()).processId).toBe(42)
    } finally { client.dispose() }
  })

  it('reuses one validated JSON-lines helper for layout and correction requests', async () => {
    let launches = 0
    const client = new MacInputHelperClient('unused-in-test', () => {
      launches += 1
      return spawn(process.execPath, ['-e', fakeHelperSource], {
        stdio: ['pipe', 'pipe', 'pipe']
      })
    })

    await expect(client.getKeyboardContext()).resolves.toMatchObject({ applicationId: 'com.notproton.game.2124490', processId: 42 })
    await expect(client.getKeyboardContext()).resolves.toMatchObject({ isSecureField: false })
    await expect(client.getActiveKeyboardLayout()).resolves.toBe('en')
    await expect(client.ensureKeyboardLayout('ru')).resolves.toBeUndefined()
    await expect(client.toggleKeyboardLayout()).resolves.toBe('ru')
    await expect(client.correctRecentText(2, 'ру', 'ru')).resolves.toBeUndefined()
    expect(launches).toBe(1)

    client.dispose()
  })

  it('marks a pre-request startup failure as safe for compatibility fallback', async () => {
    const client = new MacInputHelperClient('unused-in-test', () =>
      spawn(process.execPath, ['-e', 'process.exit(1)'], {
        stdio: ['pipe', 'pipe', 'pipe']
      }))

    await expect(client.getActiveKeyboardLayout()).rejects.toBeInstanceOf(
      MacInputHelperUnavailableError
    )
    client.dispose()
  })

  it('marks a preflight Accessibility rejection as safe without hiding its code', async () => {
    const source = String.raw`
process.stdout.write('CVINPUT:{"event":"ready"}\n')
process.stdin.once('data', (chunk) => {
  const request = JSON.parse(String(chunk))
  process.stdout.write('CVINPUT:' + JSON.stringify({
    id: request.id,
    error: 'Permission missing',
    errorCode: 'ACCESSIBILITY_PERMISSION_MISSING'
  }) + '\n')
})
`
    const client = new MacInputHelperClient('unused-in-test', () =>
      spawn(process.execPath, ['-e', source], { stdio: ['pipe', 'pipe', 'pipe'] }))

    const error = await client.correctRecentText(1, 'п', 'ru')
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(MacInputHelperRequestError)
    expect((error as MacInputHelperRequestError).code).toBe('ACCESSIBILITY_PERMISSION_MISSING')
    expect((error as MacInputHelperRequestError).safeToFallback).toBe(true)
    client.dispose()
  })

  it('allows fallback when an older helper rejects the new Unicode request shape', () => {
    const error = new MacInputHelperRequestError('INVALID_REQUEST', 'Old protocol')
    expect(error.safeToFallback).toBe(true)
  })
})

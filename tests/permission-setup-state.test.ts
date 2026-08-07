import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PermissionSetupState } from '../src/main/services/permission-setup-state'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

async function statePath(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'curekey-permission-setup-'))
  directories.push(directory)
  return path.join(directory, 'permission-setup.json')
}

describe('PermissionSetupState', () => {
  it('offers the setup window on a version it has not offered before', async () => {
    const state = new PermissionSetupState(await statePath())

    await expect(state.shouldOffer('1.0.0')).resolves.toBe(true)
  })

  it('offers a version only once, including across restarts', async () => {
    const file = await statePath()
    const state = new PermissionSetupState(file)

    await state.record('1.0.0')
    await expect(state.shouldOffer('1.0.0')).resolves.toBe(false)
    // A restart reads the marker back rather than nagging again.
    await expect(new PermissionSetupState(file).shouldOffer('1.0.0')).resolves.toBe(false)
  })

  it('offers again after an update, which is when a grant is lost', async () => {
    const file = await statePath()
    await new PermissionSetupState(file).record('1.0.0')

    await expect(new PermissionSetupState(file).shouldOffer('1.0.1')).resolves.toBe(true)
  })

  it('offers when the marker is missing or unreadable', async () => {
    const file = await statePath()
    await expect(new PermissionSetupState(file).shouldOffer('1.0.0')).resolves.toBe(true)

    await writeFile(file, 'not json', 'utf8')
    await expect(new PermissionSetupState(file).shouldOffer('1.0.0')).resolves.toBe(true)

    await writeFile(file, JSON.stringify({ offeredVersion: 42 }), 'utf8')
    await expect(new PermissionSetupState(file).shouldOffer('1.0.0')).resolves.toBe(true)
  })

  it('stores only the version and nothing about the user', async () => {
    const file = await statePath()
    await new PermissionSetupState(file).record('1.2.3')

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ offeredVersion: '1.2.3' })
  })

  it('survives an unwritable location without throwing', async () => {
    // A record that cannot be persisted costs one extra window, never a crash.
    const state = new PermissionSetupState('/dev/null/permission-setup.json')

    await expect(state.record('1.0.0')).resolves.toBeUndefined()
    await expect(state.shouldOffer('1.0.0')).resolves.toBe(false)
  })
})

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ProtectedStorageDecryptError,
  ProtectedStorageManager,
  readProtectedSecret,
  type SystemProtectedStoragePort
} from '../src/main/security/protected-storage-manager'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'curekey-protected-storage-'))
  directories.push(directory)
  return directory
}

/** Stands in for Electron `safeStorage` and counts every system probe. */
class FakeSystemStorage implements SystemProtectedStoragePort {
  probes = 0
  decrypts = 0

  constructor(
    private readonly behaviour: {
      available?: boolean
      probeError?: Error
      decryptError?: Error
    } = {}
  ) {}

  isEncryptionAvailable(): boolean {
    this.probes += 1
    if (this.behaviour.probeError) throw this.behaviour.probeError
    return this.behaviour.available ?? true
  }

  encryptString(value: string): Buffer {
    return Buffer.from(Buffer.from(value, 'utf8').map((byte) => byte ^ 0x5a))
  }

  decryptString(value: Buffer): string {
    this.decrypts += 1
    if (this.behaviour.decryptError) throw this.behaviour.decryptError
    return Buffer.from(value.map((byte) => byte ^ 0x5a)).toString('utf8')
  }
}

describe('ProtectedStorageManager', () => {
  it('probes the system keychain at most once per session', async () => {
    const system = new FakeSystemStorage({ available: true })
    const manager = new ProtectedStorageManager(system)
    const vault = manager.createVault(await temporaryDirectory())

    manager.isAvailable()
    manager.isAvailable()
    await vault.set('token', 'value')
    await vault.get('token')
    manager.isAvailable()

    expect(system.probes).toBe(1)
  })

  it('does not probe the keychain until something actually needs it', () => {
    const system = new FakeSystemStorage({ available: true })
    const manager = new ProtectedStorageManager(system)

    manager.createVault('/tmp/curekey-unused')

    expect(system.probes).toBe(0)
    expect(manager.status().state).toBe('unknown')
  })

  it('treats a refused probe as unavailable without retrying', () => {
    const system = new FakeSystemStorage({ probeError: new Error('user denied keychain') })
    const manager = new ProtectedStorageManager(system)

    expect(manager.isAvailable()).toBe(false)
    expect(manager.isAvailable()).toBe(false)
    expect(manager.isAvailable()).toBe(false)

    expect(system.probes).toBe(1)
    expect(manager.status().state).toBe('unavailable')
    expect(manager.status().lastFailure).toBe('Error')
  })

  it('reports a decrypt failure as a named error instead of leaking the cause', async () => {
    const directory = await temporaryDirectory()
    const system = new FakeSystemStorage({ available: true })
    const manager = new ProtectedStorageManager(system)
    const vault = manager.createVault(directory)
    await vault.set('token', 'value')

    const broken = new ProtectedStorageManager(
      new FakeSystemStorage({ available: true, decryptError: new Error('ACL mismatch') })
    )
    await expect(broken.createVault(directory).get('token'))
      .rejects.toBeInstanceOf(ProtectedStorageDecryptError)
  })

  it('reads an undecryptable value as absent and never retries or deletes it', async () => {
    const directory = await temporaryDirectory()
    const system = new FakeSystemStorage({
      available: true,
      decryptError: new Error('cannot decrypt')
    })
    const manager = new ProtectedStorageManager(system)
    const vault = manager.createVault(directory)
    const filePath = path.join(directory, 'legacy.bin')
    await writeFile(filePath, Buffer.from('value written by an older build'))

    await expect(readProtectedSecret(vault, 'legacy')).resolves.toBeNull()
    await expect(readProtectedSecret(vault, 'legacy')).resolves.toBeNull()
    await expect(readProtectedSecret(vault, 'legacy')).resolves.toBeNull()

    // Three reads, three decrypt attempts, and the stored bytes are untouched
    // so a correctly signed build can still recover them.
    expect(system.decrypts).toBe(3)
    await expect(readFile(filePath)).resolves.toEqual(
      Buffer.from('value written by an older build')
    )
  })

  it('never writes a secret in plaintext when protection is unavailable', async () => {
    const directory = await temporaryDirectory()
    const manager = new ProtectedStorageManager(new FakeSystemStorage({ available: false }))
    const vault = manager.createVault(directory)

    await expect(vault.set('token', 'value')).rejects.toThrow('unavailable')
    await expect(vault.get('token')).resolves.toBeNull()
  })

  it('surfaces a missing secret without treating it as a storage failure', async () => {
    const manager = new ProtectedStorageManager(new FakeSystemStorage({ available: true }))
    const vault = manager.createVault(await temporaryDirectory())

    await expect(readProtectedSecret(vault, 'absent')).resolves.toBeNull()
    expect(manager.status().lastFailure).toBeNull()
  })
})

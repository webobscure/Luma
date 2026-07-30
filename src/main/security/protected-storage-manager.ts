import { SecretVault, type ProtectedStoragePort } from './secret-vault'

export class ProtectedStorageDecryptError extends Error {
  override readonly name = 'ProtectedStorageDecryptError'

  constructor(message = 'Protected value could not be decrypted') {
    super(message)
  }
}

export type ProtectedStorageState = 'unknown' | 'available' | 'unavailable'

export interface ProtectedStorageStatus {
  state: ProtectedStorageState
  /** Set when the system refused a probe, encrypt or decrypt request. */
  lastFailure: string | null
}

export interface SystemProtectedStoragePort {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

/**
 * Owns every call into Electron `safeStorage`.
 *
 * On macOS the first call reaches the login Keychain, which may present a
 * blocking system prompt. Two rules keep that prompt bounded: availability is
 * probed at most once per session, and a refusal or an undecryptable value is
 * recorded rather than retried. Nothing here deletes or rewrites a stored
 * value; an incompatible secret is reported to the caller so the user can
 * decide.
 */
export class ProtectedStorageManager {
  private state: ProtectedStorageState = 'unknown'
  private lastFailure: string | null = null

  constructor(private readonly storage: SystemProtectedStoragePort) {}

  /**
   * True when protected storage can be used. The underlying system probe runs
   * only on the first call; later calls reuse its answer so a denied Keychain
   * cannot turn into a prompt loop.
   */
  isAvailable(): boolean {
    if (this.state === 'unknown') {
      try {
        this.state = this.storage.isEncryptionAvailable() ? 'available' : 'unavailable'
      } catch (error) {
        this.state = 'unavailable'
        this.lastFailure = failureName(error)
      }
    }
    return this.state === 'available'
  }

  /** Reports availability without triggering the system probe. */
  status(): ProtectedStorageStatus {
    return { state: this.state, lastFailure: this.lastFailure }
  }

  createVault(directory: string): SecretVault {
    return new SecretVault(directory, this.vaultPort())
  }

  private vaultPort(): ProtectedStoragePort {
    return {
      isAvailable: () => this.isAvailable(),
      encrypt: (value) => this.encryptProtected(value),
      decrypt: (value) => this.decryptProtected(value)
    }
  }

  private encryptProtected(value: string): Buffer {
    try {
      return this.storage.encryptString(value)
    } catch (error) {
      this.lastFailure = failureName(error)
      throw error
    }
  }

  private decryptProtected(value: Buffer): string {
    try {
      return this.storage.decryptString(value)
    } catch (error) {
      // A value written by an older build, or by a bundle whose code signature
      // no longer matches the Keychain ACL, cannot be recovered by retrying.
      this.lastFailure = failureName(error)
      throw new ProtectedStorageDecryptError(
        error instanceof Error ? error.message : 'Protected storage decrypt failed'
      )
    }
  }
}

/**
 * Reads a secret and treats an unreadable value as absent. The stored file is
 * left untouched so a later build with a matching signature can still recover
 * it, and the caller never sees a decrypt loop.
 */
export async function readProtectedSecret(
  vault: SecretVault,
  id: string
): Promise<string | null> {
  try {
    return await vault.get(id)
  } catch (error) {
    if (error instanceof ProtectedStorageDecryptError) return null
    throw error
  }
}

function failureName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError'
}

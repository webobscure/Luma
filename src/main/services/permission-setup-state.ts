import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Remembers which app version already opened the setup window by itself.
 *
 * `AXIsProcessTrusted` cannot tell a refusal from a permission that was never
 * asked for, so without this the window would reopen on every launch for
 * anyone who deliberately said no. Offering once per version still covers the
 * case that matters: an unsigned build loses its Accessibility grant precisely
 * when its version changes.
 */
export class PermissionSetupState {
  private offeredVersion: string | null = null
  private loaded = false

  constructor(private readonly filePath: string) {}

  async shouldOffer(version: string): Promise<boolean> {
    await this.load()
    return this.offeredVersion !== version
  }

  async record(version: string): Promise<void> {
    await this.load()
    if (this.offeredVersion === version) return
    this.offeredVersion = version
    try {
      await mkdir(path.dirname(this.filePath), { recursive: true })
      await writeFile(this.filePath, JSON.stringify({ offeredVersion: version }), 'utf8')
    } catch (error) {
      // Losing the marker only costs one extra window next launch.
      console.warn(
        'Could not record the permission setup version',
        error instanceof Error ? error.name : 'UnknownError'
      )
    }
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const parsed: unknown = JSON.parse(await readFile(this.filePath, 'utf8'))
      const stored = (parsed as { offeredVersion?: unknown }).offeredVersion
      this.offeredVersion = typeof stored === 'string' ? stored : null
    } catch {
      // No marker yet, or it is unreadable: offer the setup window.
      this.offeredVersion = null
    }
  }
}

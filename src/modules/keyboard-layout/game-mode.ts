import type { ActiveApplicationProvider } from '../insertion/ports'
import type { ActiveApplicationContext } from '../../shared/types/insertion'

/** Use application identity, never game names or window titles. */
export function isGamingApplication(context: ActiveApplicationContext): boolean {
  const identifier = context.applicationId?.toLowerCase() ?? ''
  // Both formats are used by installed NotProton game wrappers.
  if (/^com\.notproton\.(?:launcher|game)\.\d+$/u.test(identifier)) return true

  return [context.executablePath, context.processExecutablePath].some((value) => {
    if (!value) return false
    const path = value.replace(/\\/gu, '/').toLowerCase()
    return /(?:^|\/)steamapps\/common\/[^/]+(?:\/|$)/u.test(path) ||
      /(?:^|\/)notproton\/(?:launchers|runners)\//u.test(path)
  })
}

interface KeyboardApplicationProvider extends ActiveApplicationProvider {
  getKeyboardCorrectionApplication?(): Promise<ActiveApplicationContext>
}

/** Fresh foreground check for layout shortcuts and pending word replacement. */
export class GameLayoutGuard {
  constructor(private readonly applications: KeyboardApplicationProvider) {}

  async allowsLayoutChange(expectedProcessId?: number): Promise<boolean> {
    try {
      const context = await (this.applications.getKeyboardCorrectionApplication?.() ??
        this.applications.getActiveApplication())
      if (!context.processId || isGamingApplication(context)) return false
      return expectedProcessId === undefined || context.processId === expectedProcessId
    } catch {
      // When the foreground app cannot be identified, a key gesture must not
      // change the system layout against an unknown target.
      return false
    }
  }

  async run(operation: () => Promise<void>, expectedProcessId?: number): Promise<boolean> {
    if (!await this.allowsLayoutChange(expectedProcessId)) return false
    await operation()
    return true
  }
}

export interface AccessibilityTrustPort {
  /**
   * Mirrors `systemPreferences.isTrustedAccessibilityClient`. Passing `true`
   * asks macOS to show its own Accessibility dialog.
   */
  isTrusted(prompt: boolean): boolean
}

export interface AccessibilityPermissionSnapshot {
  granted: boolean
  /** True once the system dialog has been shown in this session. */
  prompted: boolean
  watching: boolean
}

export interface AccessibilityPermissionOptions {
  platform?: NodeJS.Platform
  pollIntervalMs?: number
}

/**
 * macOS Accessibility lifecycle.
 *
 * Two invariants keep the system dialog bounded:
 *
 * - a status check never prompts, so startup, renderer focus and insertion
 *   attempts can ask as often as they like;
 * - the dialog is shown at most once per session, and only from an explicit
 *   user action such as the onboarding or settings button.
 *
 * `AXIsProcessTrusted` also reports a false negative for a short while after
 * launch even when the permission is granted, so a single negative answer must
 * never be treated as a refusal. Callers observe the real state through
 * `startWatching`, which polls silently and stops as soon as the permission
 * arrives or is no longer required.
 */
export class AccessibilityPermissionService {
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private prompted = false
  private readonly platform: NodeJS.Platform
  private readonly pollIntervalMs: number

  constructor(
    private readonly trust: AccessibilityTrustPort,
    options: AccessibilityPermissionOptions = {}
  ) {
    this.platform = options.platform ?? process.platform
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000
  }

  /** Current trust state. Never shows the system dialog. */
  isGranted(): boolean {
    if (this.platform !== 'darwin') return true
    return this.trust.isTrusted(false)
  }

  /**
   * Shows the system dialog once per session and returns the resulting state.
   * Call this only from an explicit user action; repeated calls after the first
   * one report the current state without prompting again.
   */
  requestPromptOnce(): boolean {
    if (this.platform !== 'darwin') return true
    if (this.isGranted()) return true
    if (this.prompted) return false
    this.prompted = true
    return this.trust.isTrusted(true)
  }

  /**
   * Watches for the permission being granted outside the app, for example when
   * the user returns from System Settings. Idempotent: a second call while a
   * watch is already running does not start a second timer.
   *
   * `shouldContinue` is re-evaluated on every tick so the watch stops by itself
   * once the permission is no longer needed.
   */
  startWatching(onGranted: () => void, shouldContinue: () => boolean = () => true): void {
    if (this.platform !== 'darwin' || this.pollTimer) return
    this.pollTimer = setInterval(() => {
      if (!shouldContinue()) {
        this.stopWatching()
        return
      }
      if (!this.isGranted()) return
      this.stopWatching()
      onGranted()
    }, this.pollIntervalMs)
    this.pollTimer.unref?.()
  }

  stopWatching(): void {
    if (!this.pollTimer) return
    clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  snapshot(): AccessibilityPermissionSnapshot {
    return {
      granted: this.isGranted(),
      prompted: this.prompted,
      watching: this.pollTimer !== null
    }
  }

  dispose(): void {
    this.stopWatching()
  }
}

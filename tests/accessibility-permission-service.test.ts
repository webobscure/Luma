import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccessibilityPermissionService } from '../src/main/services/accessibility-permission-service'

/** Records every trust check and whether it asked macOS to show the dialog. */
class FakeTrust {
  readonly calls: boolean[] = []

  constructor(public granted = false) {}

  isTrusted(prompt: boolean): boolean {
    this.calls.push(prompt)
    return this.granted
  }
}

function createTrust(granted = false): FakeTrust {
  return new FakeTrust(granted)
}

function service(
  trust: { isTrusted(prompt: boolean): boolean },
  pollIntervalMs = 1_000
): AccessibilityPermissionService {
  return new AccessibilityPermissionService(trust, { platform: 'darwin', pollIntervalMs })
}

describe('AccessibilityPermissionService', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('never shows the system dialog for a status check', () => {
    const trust = createTrust(false)
    const permission = service(trust)

    permission.isGranted()
    permission.isGranted()
    permission.isGranted()

    expect(trust.calls).toEqual([false, false, false])
  })

  it('shows the system dialog at most once per session', () => {
    const trust = createTrust(false)
    const permission = service(trust)

    expect(permission.requestPromptOnce()).toBe(false)
    expect(permission.requestPromptOnce()).toBe(false)
    expect(permission.requestPromptOnce()).toBe(false)

    // One status check plus the single prompt for the first call; the later
    // calls only re-check and must not prompt again.
    expect(trust.calls.filter((prompted) => prompted)).toHaveLength(1)
  })

  it('does not prompt when the permission is already granted', () => {
    const trust = createTrust(true)
    const permission = service(trust)

    expect(permission.requestPromptOnce()).toBe(true)
    expect(trust.calls).toEqual([false])
  })

  it('detects a permission granted outside the app and stops watching', () => {
    const trust = createTrust(false)
    const permission = service(trust)
    const onGranted = vi.fn()

    permission.startWatching(onGranted)
    vi.advanceTimersByTime(3_000)
    expect(onGranted).not.toHaveBeenCalled()
    expect(permission.snapshot().watching).toBe(true)

    trust.granted = true
    vi.advanceTimersByTime(1_000)

    expect(onGranted).toHaveBeenCalledTimes(1)
    expect(permission.snapshot().watching).toBe(false)

    // The watch must not keep firing after it reported the grant.
    vi.advanceTimersByTime(10_000)
    expect(onGranted).toHaveBeenCalledTimes(1)
  })

  it('watching never prompts, however long it runs', () => {
    const trust = createTrust(false)
    const permission = service(trust)

    permission.startWatching(() => undefined)
    vi.advanceTimersByTime(60_000)

    expect(trust.calls.some((prompted) => prompted)).toBe(false)
  })

  it('starts only one watch even when asked repeatedly', () => {
    const trust = createTrust(false)
    const permission = service(trust)
    const onGranted = vi.fn()

    permission.startWatching(onGranted)
    permission.startWatching(onGranted)
    permission.startWatching(onGranted)

    vi.advanceTimersByTime(1_000)
    // A single tick of a single timer performs exactly one trust check.
    expect(trust.calls).toHaveLength(1)

    trust.granted = true
    vi.advanceTimersByTime(1_000)
    expect(onGranted).toHaveBeenCalledTimes(1)
  })

  it('stops watching once the caller no longer needs the permission', () => {
    const trust = createTrust(false)
    const permission = service(trust)
    const onGranted = vi.fn()
    let needed = true

    permission.startWatching(onGranted, () => needed)
    vi.advanceTimersByTime(1_000)
    expect(permission.snapshot().watching).toBe(true)

    needed = false
    vi.advanceTimersByTime(1_000)
    expect(permission.snapshot().watching).toBe(false)

    trust.granted = true
    vi.advanceTimersByTime(10_000)
    expect(onGranted).not.toHaveBeenCalled()
  })

  it('releases its timer on dispose', () => {
    const trust = createTrust(false)
    const permission = service(trust)
    const onGranted = vi.fn()

    permission.startWatching(onGranted)
    permission.dispose()

    trust.granted = true
    vi.advanceTimersByTime(10_000)

    expect(onGranted).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports granted without touching the system on other platforms', () => {
    const trust = createTrust(false)
    const permission = new AccessibilityPermissionService(trust, { platform: 'win32' })

    expect(permission.isGranted()).toBe(true)
    expect(permission.requestPromptOnce()).toBe(true)
    permission.startWatching(() => undefined)

    expect(trust.calls).toHaveLength(0)
    expect(permission.snapshot().watching).toBe(false)
  })
})

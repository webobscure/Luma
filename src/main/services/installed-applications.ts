import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { InstalledApplication } from '../../shared/contracts'

const execFileAsync = promisify(execFile)

export interface InstalledApplicationCandidate {
  name: string
  /** Value stored in a keyboard correction rule; matched against the active application. */
  ruleId: string
  /** File used to render the icon: an `.app` bundle or a Windows executable. */
  iconPath: string
}

export type ApplicationIconLoader = (iconPath: string) => Promise<string | undefined>

/**
 * Lists applications a user can pick for keyboard correction rules.
 *
 * On macOS the rule is the bundle identifier, which the active-application
 * provider always reports and which survives renames and moves. On Windows it is
 * the executable name without `.exe`, the value reported as the process name.
 */
export async function listInstalledApplications(
  loadIcon: ApplicationIconLoader
): Promise<InstalledApplication[]> {
  const candidates = process.platform === 'darwin'
    ? await listMacApplications()
    : process.platform === 'win32'
      ? await listWindowsApplications()
      : []
  return Promise.all(candidates.map(async (candidate) => ({
    name: candidate.name,
    ruleId: candidate.ruleId,
    iconDataUrl: await loadIcon(candidate.iconPath).catch(() => undefined)
  })))
}

export async function describeApplicationBundle(
  bundlePath: string
): Promise<InstalledApplicationCandidate | null> {
  if (process.platform === 'darwin') {
    const [candidate] = await describeMacBundles([bundlePath])
    return candidate ?? null
  }
  const name = windowsProcessName(bundlePath)
  return name ? { name, ruleId: name, iconPath: bundlePath } : null
}

async function listMacApplications(): Promise<InstalledApplicationCandidate[]> {
  const roots = [
    '/Applications',
    '/Applications/Utilities',
    '/System/Applications',
    '/System/Applications/Utilities',
    path.join(os.homedir(), 'Applications')
  ]
  const bundles = new Set<string>()
  for (const root of roots) {
    for (const bundle of await findMacBundles(root, 1)) bundles.add(bundle)
  }
  return uniqueApplications(await describeMacBundles([...bundles]))
}

/** Finds `.app` bundles, descending into plain folders such as "Adobe Creative Cloud". */
async function findMacBundles(directory: string, depth: number): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const bundles: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = path.join(directory, entry.name)
    if (entry.name.toLocaleLowerCase().endsWith('.app')) bundles.push(fullPath)
    else if (entry.isDirectory() && depth > 0 && entry.name !== 'Utilities') {
      bundles.push(...await findMacBundles(fullPath, depth - 1))
    }
  }
  return bundles
}

async function describeMacBundles(bundles: string[]): Promise<InstalledApplicationCandidate[]> {
  if (bundles.length === 0) return []
  const { stdout } = await execFileAsync(
    '/usr/bin/mdls',
    ['-raw', '-name', 'kMDItemCFBundleIdentifier', ...bundles],
    { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }
  ).catch(() => ({ stdout: '' }))
  return parseMacBundleIdentifiers(bundles, stdout)
}

/**
 * `mdls -raw` prints one NUL-terminated value per file, or `(null)` when
 * Spotlight has no identifier. Such bundles fall back to their bundle name,
 * which the correction policy also matches.
 */
export function parseMacBundleIdentifiers(
  bundles: readonly string[],
  mdlsOutput: string
): InstalledApplicationCandidate[] {
  const identifiers = mdlsOutput.split('\0')
  return bundles.map((bundle, index) => {
    const name = path.basename(bundle).replace(/\.app$/iu, '')
    const identifier = identifiers[index]?.trim()
    const ruleId = identifier && identifier !== '(null)' ? identifier : name
    return { name, ruleId, iconPath: bundle }
  })
}

async function listWindowsApplications(): Promise<InstalledApplicationCandidate[]> {
  const { shell } = await import('electron')
  const roots = [
    process.env.ProgramData && path.join(process.env.ProgramData, 'Microsoft/Windows/Start Menu/Programs'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs')
  ].filter((value): value is string => Boolean(value))
  const candidates: InstalledApplicationCandidate[] = []
  for (const root of roots) {
    for (const shortcut of await findWindowsShortcuts(root, 3)) {
      try {
        const target = shell.readShortcutLink(shortcut).target
        const processName = windowsProcessName(target)
        if (!processName || /unins|uninstall|setup|update/iu.test(processName)) continue
        candidates.push({
          name: path.basename(shortcut, path.extname(shortcut)),
          ruleId: processName,
          iconPath: target
        })
      } catch {}
    }
  }
  return uniqueApplications(candidates)
}

async function findWindowsShortcuts(directory: string, depth: number): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const shortcuts: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isFile() && entry.name.toLocaleLowerCase().endsWith('.lnk')) shortcuts.push(fullPath)
    else if (entry.isDirectory() && depth > 0) shortcuts.push(...await findWindowsShortcuts(fullPath, depth - 1))
  }
  return shortcuts
}

function windowsProcessName(executablePath: string): string | null {
  if (!/\.exe$/iu.test(executablePath)) return null
  return path.win32.basename(executablePath).replace(/\.exe$/iu, '') || null
}

export function uniqueApplications(
  candidates: readonly InstalledApplicationCandidate[]
): InstalledApplicationCandidate[] {
  const byRule = new Map<string, InstalledApplicationCandidate>()
  for (const candidate of candidates) {
    const key = candidate.ruleId.toLocaleLowerCase()
    if (!byRule.has(key)) byRule.set(key, candidate)
  }
  return [...byRule.values()].sort((left, right) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
}

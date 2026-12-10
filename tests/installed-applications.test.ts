import { describe, expect, it } from 'vitest'
import {
  parseMacBundleIdentifiers,
  uniqueApplications
} from '../src/main/services/installed-applications'

describe('installed applications', () => {
  it('uses bundle identifiers reported by mdls as rule values', () => {
    const bundles = ['/Applications/Safari.app', '/Applications/Visual Studio Code.app']
    expect(parseMacBundleIdentifiers(bundles, 'com.apple.Safari\0com.microsoft.VSCode\0')).toEqual([
      { name: 'Safari', ruleId: 'com.apple.Safari', iconPath: '/Applications/Safari.app' },
      { name: 'Visual Studio Code', ruleId: 'com.microsoft.VSCode', iconPath: '/Applications/Visual Studio Code.app' }
    ])
  })

  it('falls back to the bundle name when Spotlight has no identifier', () => {
    expect(parseMacBundleIdentifiers(['/Applications/Tool.app'], '(null)\0')).toEqual([
      { name: 'Tool', ruleId: 'Tool', iconPath: '/Applications/Tool.app' }
    ])
    expect(parseMacBundleIdentifiers(['/Applications/Tool.app'], '')[0]?.ruleId).toBe('Tool')
  })

  it('drops duplicate rules and sorts by name', () => {
    expect(uniqueApplications([
      { name: 'Zed', ruleId: 'dev.zed.Zed', iconPath: '/a' },
      { name: 'arc', ruleId: 'company.thebrowser.Browser', iconPath: '/b' },
      { name: 'Zed copy', ruleId: 'DEV.ZED.ZED', iconPath: '/c' }
    ]).map((application) => application.name)).toEqual(['arc', 'Zed'])
  })
})

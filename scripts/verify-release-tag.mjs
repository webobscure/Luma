import { readFile } from 'node:fs/promises'

const tag = process.argv[2]
if (!tag) throw new Error('Usage: npm run release:verify -- v<package-version>')

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const packageLock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
const version = packageJson.version
const lockVersion = packageLock.version
const rootLockVersion = packageLock.packages?.['']?.version

if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`Invalid package version: ${String(version)}`)
}
if (lockVersion !== version || rootLockVersion !== version) {
  throw new Error(`package-lock.json version does not match package.json (${version})`)
}
if (tag !== `v${version}`) {
  throw new Error(`Release tag ${tag} must match package version v${version}`)
}

console.log(`Release tag ${tag} matches package metadata`)

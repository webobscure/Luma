import { access, copyFile, mkdir, chmod } from 'node:fs/promises'
import path from 'node:path'
import { projectRoot } from './rust-env.mjs'
const destination = path.join(projectRoot, 'src-tauri/binaries')
await mkdir(destination, { recursive: true })
for (const name of ['cure-voicer-asr', 'cure-voicer-input']) {
  // Release packaging builds Swift first. A local comparison may reuse the
  // already-built optimized helper; never depend on an /Applications symlink.
  const candidates = [path.join(projectRoot, 'native/macos-asr/.build/release', name), path.join(projectRoot, '.performance-cache/native', name)]
  let source
  for (const candidate of candidates) if (await access(candidate).then(() => true, () => false)) { source = candidate; break }
  if (!source) throw new Error(`Build native helpers first: npm run build:macos-asr (${name})`)
  await copyFile(source, path.join(destination, name))
  await chmod(path.join(destination, name), 0o755)
}

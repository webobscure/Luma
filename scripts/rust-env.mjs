import { existsSync } from 'node:fs'
import path from 'node:path'
export const projectRoot = path.resolve(import.meta.dirname, '..')
export function rustEnvironment() {
  const local = path.join(projectRoot, '.tools/rust')
  const env = { ...process.env }
  const cmake = path.join(projectRoot, '.tools/python/cmake/data/bin')
  if (existsSync(path.join(cmake, 'cmake'))) env.PATH = `${cmake}${path.delimiter}${env.PATH}`
  if (process.platform === 'darwin' && !env.MACOSX_DEPLOYMENT_TARGET) env.MACOSX_DEPLOYMENT_TARGET = '14.0'
  if (existsSync(path.join(local, 'cargo/bin/cargo'))) {
    env.CARGO_HOME = path.join(local, 'cargo')
    env.RUSTUP_HOME = path.join(local, 'rustup')
    env.PATH = `${path.join(local, 'cargo/bin')}${path.delimiter}${env.PATH}`
  }
  return env
}

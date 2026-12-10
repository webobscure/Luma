// Prefer the isolated toolchain, but work with a normal Rust installation too.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { projectRoot, rustEnvironment } from '../rust-env.mjs'
const directory = path.join(projectRoot, 'prototypes/tauri')
const child = spawn(process.execPath, [path.join(directory,'node_modules/@tauri-apps/cli/tauri.js'), ...process.argv.slice(2)], { cwd: directory, env: rustEnvironment(), stdio: 'inherit' })
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { projectRoot, rustEnvironment } from './rust-env.mjs'
const candidates = ['node_modules/@tauri-apps/cli/tauri.js', 'prototypes/tauri/node_modules/@tauri-apps/cli/tauri.js']
const cli = candidates.map(file => path.join(projectRoot, file)).find(existsSync)
if (!cli) throw new Error('Install dependencies first: npm install (or npm install --prefix prototypes/tauri).')
const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { cwd: projectRoot, env: rustEnvironment(), stdio: 'inherit' })
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })

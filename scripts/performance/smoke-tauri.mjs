import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { projectRoot } from '../rust-env.mjs'
import { readWav } from './native-lab.mjs'
const directory = path.join(projectRoot, '.performance-cache', `preview-smoke-${Date.now()}`)
await mkdir(directory, { recursive: true })
const samples = readWav(await readFile(path.join(projectRoot, '.performance-cache/fixtures/russian.wav')))
const pcm = Buffer.alloc(samples.length * 4)
samples.forEach((value,i) => pcm.writeFloatLE(value,i*4))
const fixturePath = path.join(directory,'fixture.pcm')
const reportPath = path.join(directory,'report.json')
const config = path.join(directory,'config.json')
await writeFile(fixturePath,pcm)
await writeFile(config,JSON.stringify({fixturePath,reportPath}))
const name=JSON.parse(await readFile(path.join(projectRoot,'src-tauri/tauri.conf.json'),'utf8')).productName
const binary = path.join(projectRoot,'src-tauri/target/release/bundle/macos',`${name}.app/Contents/MacOS/luma-desktop`)
const child = spawn(binary,[],{env:{...process.env,LUMA_PREVIEW_DATA_DIR:path.join(directory,'profile'),LUMA_PREVIEW_SMOKE_CONFIG:config},stdio:['ignore','pipe','pipe']})
let stderr=''
child.stderr.on('data', chunk => {stderr=(stderr+chunk).slice(-6000)})
child.stdout.on('data',()=>{})
const deadline=Date.now()+150000
try {
  while (!await access(reportPath).then(()=>true,()=>false)) {
    if (child.exitCode!==null || Date.now()>deadline) throw new Error(`Tauri smoke failed: ${stderr}`)
    await new Promise(resolve=>setTimeout(resolve,100))
  }
  const report=JSON.parse(await readFile(reportPath,'utf8'))
  if (!report.ok) throw new Error(JSON.stringify(report))
  await writeFile(path.join(projectRoot,'performance/tauri-preview-smoke.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report,null,2))
} finally {
  if(child.exitCode===null) child.kill('SIGTERM')
  setTimeout(()=>{if(child.exitCode===null) child.kill('SIGKILL')},1000).unref()
}

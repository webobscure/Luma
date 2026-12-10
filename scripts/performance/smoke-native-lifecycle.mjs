import { spawn } from 'node:child_process'
import {mkdir,readFile,writeFile,access} from 'node:fs/promises'
import path from 'node:path'
import {projectRoot} from '../rust-env.mjs'
const directory=path.join(projectRoot,'.performance-cache',`native-lifecycle-${Date.now()}`)
await mkdir(directory,{recursive:true})
const pcm=Buffer.alloc(16000*4)
for(let index=0;index<16000;index++)pcm.writeFloatLE(Math.sin(index*2*Math.PI*440/16000)*0.1,index*4)
const fixturePath=path.join(directory,'fixture.pcm'),reportPath=path.join(directory,'report.json'),config=path.join(directory,'config.json')
await writeFile(fixturePath,pcm)
await writeFile(config,JSON.stringify({fixturePath,reportPath,scenario:'native-lifecycle'}))
const name=JSON.parse(await readFile(path.join(projectRoot,'src-tauri/tauri.conf.json'),'utf8')).productName
const binary=path.join(projectRoot,'src-tauri/target/release/bundle/macos',`${name}.app/Contents/MacOS/luma-desktop`)
const child=spawn(binary,[],{env:{...process.env,LUMA_PREVIEW_DATA_DIR:path.join(directory,'profile'),LUMA_PREVIEW_SMOKE_CONFIG:config},stdio:['ignore','pipe','pipe']})
let diagnostics='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-6000)})
const deadline=Date.now()+60000
try{
 while(!await access(reportPath).then(()=>true,()=>false)){
  if(child.exitCode!==null||Date.now()>deadline)throw Error(`Native lifecycle smoke failed: ${diagnostics}`)
  await new Promise(resolve=>setTimeout(resolve,100))
 }
 const report=JSON.parse(await readFile(reportPath,'utf8'));if(!report.ok)throw Error(JSON.stringify(report))
 await writeFile(path.join(projectRoot,'performance/tauri-native-lifecycle.json'),JSON.stringify(report,null,2)+'\n')
 console.log(JSON.stringify(report,null,2))
}finally{
 if(child.exitCode===null)child.kill('SIGTERM')
 setTimeout(()=>{if(child.exitCode===null)child.kill('SIGKILL')},1000).unref()
}

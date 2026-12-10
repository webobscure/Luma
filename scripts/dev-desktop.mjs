import {spawn} from 'node:child_process'
const command=process.platform==='darwin'?'dev:tauri':'dev:electron'
const child=spawn(process.platform==='win32'?'npm.cmd':'npm',['run',command],{stdio:'inherit',shell:process.platform==='win32'})
child.on('exit',code=>{process.exitCode=code??1})
child.on('error',error=>{console.error(error.message);process.exitCode=1})

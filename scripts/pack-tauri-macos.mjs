import {spawn} from 'node:child_process'
import {access,copyFile,mkdir,readFile,rm,cp} from 'node:fs/promises'
import path from 'node:path'
import {projectRoot,rustEnvironment} from './rust-env.mjs'
if(process.platform!=='darwin')throw Error('macOS packaging requires macOS')
const env=rustEnvironment()
// Keep the existing CI secret names while passing Tauri's documented variables.
if(!env.APPLE_CERTIFICATE&&env.CSC_LINK){env.APPLE_CERTIFICATE=await access(env.CSC_LINK).then(async()=>Buffer.from(await readFile(env.CSC_LINK)).toString('base64'),()=>env.CSC_LINK)}
if(!env.APPLE_CERTIFICATE_PASSWORD&&env.CSC_KEY_PASSWORD)env.APPLE_CERTIFICATE_PASSWORD=env.CSC_KEY_PASSWORD
if(env.APPLE_API_KEY_ID){if(env.APPLE_API_KEY)env.APPLE_API_KEY_PATH=env.APPLE_API_KEY;env.APPLE_API_KEY=env.APPLE_API_KEY_ID}
const identity=env.APPLE_SIGNING_IDENTITY||(env.APPLE_CERTIFICATE?'Developer ID Application':'-')
const run=(file,args)=>new Promise((resolve,reject)=>{const child=spawn(file,args,{cwd:projectRoot,env,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`${file} failed (${code})`)))})
await run(process.execPath,['scripts/build-native-text.mjs'])
await run(process.execPath,['scripts/build-native-layout.mjs'])
await run(process.execPath,['scripts/prepare-tauri-native.mjs'])
await run(process.execPath,['scripts/tauri.mjs','build','--bundles','app,dmg','--config',JSON.stringify({bundle:{macOS:{signingIdentity:identity}}})])
const release=path.join(projectRoot,'release');await mkdir(release,{recursive:true})
const app=path.join(projectRoot,'src-tauri/target/release/bundle/macos/Luma.app')
await run(process.execPath,['scripts/verify-macos-app-signature.mjs',app])
const mirror=path.join(release,'mac-arm64/Luma.app');await rm(mirror,{recursive:true,force:true});await cp(app,mirror,{recursive:true})
const {version}=JSON.parse(await readFile(path.join(projectRoot,'package.json'),'utf8'))
const {readdir}=await import('node:fs/promises')
const dmgDirectory=path.join(projectRoot,'src-tauri/target/release/bundle/dmg')
const dmg=(await readdir(dmgDirectory)).find(name=>name.endsWith('.dmg')&&name.includes(version))
if(!dmg)throw Error('Tauri did not produce the expected DMG')
await copyFile(path.join(dmgDirectory,dmg),path.join(release,`Luma-${version}-macos-arm64.dmg`))
await run('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',app,path.join(release,`Luma-${version}-macos-arm64.zip`)])

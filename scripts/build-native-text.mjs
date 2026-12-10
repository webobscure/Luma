import { build } from 'esbuild'
import path from 'node:path'
import {readFile,writeFile} from 'node:fs/promises'
const root=path.resolve(import.meta.dirname,'..')
const result=await build({write:false,entryPoints:[path.join(root,'native/text-runtime/index.ts')],outfile:path.join(root,'native/luma-core/data/text-runtime.js'),bundle:true,format:'iife',globalName:'LumaText',target:'es2022',minify:true,plugins:[{
  name:'native-clock',setup(build){
    build.onResolve({filter:/^node:perf_hooks$/},()=>({path:'clock',namespace:'luma-native'}))
    build.onLoad({filter:/.*/,namespace:'luma-native'},()=>({contents:'export const performance = {now: () => Date.now()};',loader:'js'}))
  }
}]})

const file=path.join(root,'native/luma-core/data/text-runtime.js')
const contents=result.outputFiles[0].text
if(await readFile(file,'utf8').catch(()=>null)!==contents)await writeFile(file,contents)

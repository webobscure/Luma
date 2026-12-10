import { build } from 'esbuild'
import { readFile,writeFile } from 'node:fs/promises'
import path from 'node:path'
const root=path.resolve(import.meta.dirname,'..')
const result=await build({stdin:{resolveDir:root,contents:`
import {commonEnglishWords,commonRussianWords} from './src/modules/keyboard-layout/common-language-words'
import {technicalEnglishWords} from './src/modules/keyboard-layout/technical-dictionary'
import {defaultIgnoredAbbreviations} from './src/shared/keyboard-correction-dictionary'
import {isLetterKey,wordForLayout,findLayoutCorrection} from './src/modules/keyboard-layout/layout-correction'
export const english=[...new Set([...commonEnglishWords,...technicalEnglishWords])]
export const russian=[...commonRussianWords]
export const ignored=defaultIgnoredAbbreviations
export const keys=Object.fromEntries(Array.from({length:128},(_,keycode)=>keycode).filter(isLetterKey).map(keycode=>[keycode,['en','ru'].flatMap(layout=>[false,true].map(shiftKey=>wordForLayout([{keycode,shiftKey}],layout)))]))
export const parity=[]
for(const [words,source] of [[english,'en'],[russian,'ru']]) for(const word of words){
 const offset=source==='en'?0:2
 const strokes=[...word].map(character=>{for(const [key,chars] of Object.entries(keys)){if(chars[offset]===character)return {keycode:Number(key),shiftKey:false};if(chars[offset+1]===character)return {keycode:Number(key),shiftKey:true}}return null})
 if(strokes.some(stroke=>!stroke))continue
 for(const layout of ['en','ru'])parity.push({strokes,layout,expected:findLayoutCorrection(strokes,layout,{allowSingleLetter:true})})
}
`},bundle:true,format:'esm',platform:'node',write:false})
const data=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
const readJson=async file=>JSON.parse(await readFile(path.join(root,file),'utf8'))
const corpus={english:data.english,russian:data.russian,ignored:data.ignored,keys:data.keys,trigrams:{en:await readJson('src/modules/keyboard-layout/trigrams-en.json'),ru:await readJson('src/modules/keyboard-layout/trigrams-ru.json')}}
for(const [name,value]of [['layout.json',corpus],['layout-parity.json',data.parity]]){const file=path.join(root,'native/luma-core/data',name);const bytes=JSON.stringify(value);if(await readFile(file,'utf8').catch(()=>null)!==bytes)await writeFile(file,bytes)}
console.log(`Exported layout corpus and ${data.parity.length} parity cases`)

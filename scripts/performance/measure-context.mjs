import { execFileSync } from 'node:child_process'
import { writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { JsonHelper } from './native-lab.mjs'
const root = path.resolve(import.meta.dirname, '../..')
const binary = path.join(root, '.performance-cache/native/cure-voicer-input')
const oneShot = []
for (let i=0; i<35; i++) {
  const started = performance.now()
  JSON.parse(execFileSync(binary, ['keyboard-context'], {encoding:'utf8'}))
  oneShot.push(performance.now()-started)
}
const client = new JsonHelper(binary, ['serve'], 'CVINPUT:')
const persistent = []
try {
  for (let i=0; i<105; i++) {
    const started = performance.now()
    const response = await client.request({type:'keyboard-context'})
    if (!response.context) throw new Error('Missing context')
    if (i>=5) persistent.push(performance.now()-started)
  }
} finally { client.close() }
const stats = values => {
  const sorted = [...values].sort((a,b)=>a-b)
  return { medianMs: sorted[Math.floor(sorted.length/2)], p95Ms:sorted[Math.ceil(sorted.length*.95)-1] }
}
const report = {oneShot:{...stats(oneShot),samples:oneShot},persistent:{...stats(persistent),samples:persistent},note:'No foreground identities or window titles persisted. Foreground freshness is checked separately by run-lab.mjs across application launches.'}
await mkdir(path.join(root,'performance'),{recursive:true})
await writeFile(path.join(root,'performance/context-comparison.json'),JSON.stringify(report,null,2))
console.log(JSON.stringify({oneShot:stats(oneShot),persistent:stats(persistent)}))

import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { readWav } from './native-lab.mjs'

const directory = path.resolve(import.meta.dirname, '../../.performance-cache/fixtures')
await mkdir(directory, { recursive: true })
for (const [name, voice, rate, text] of [
  ['russian', 'Milena', '165', 'Что ты думаешь о React? Добавь компонент на TypeScript и проверь переключение раскладки.'],
  ['english', 'Samantha', '175', 'Create a React component with TypeScript and test the keyboard layout.']
]) {
  const source = path.join(directory, `${name}.aiff`)
  const destination = path.join(directory, `${name}.wav`)
  execFileSync('/usr/bin/say', ['-v', voice, '-r', rate, '-o', source, text])
  execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', source, destination])
  const samples = readWav(await readFile(destination))
  if (samples.length < 16000) throw new Error(`Empty/short synthetic fixture: ${name}`)
  await rm(source)
  console.log(`${name}: ${(samples.length / 16000).toFixed(2)} seconds`)
}

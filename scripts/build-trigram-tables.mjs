// Builds the character-trigram tables used to judge whether a word looks
// natural in a language. Run it only when the tables need regenerating:
//
//   node scripts/build-trigram-tables.mjs <russian-sentences> <english-sentences>
//
// Input is the plain `-sentences.txt` file of a Leipzig Corpora Collection
// package (https://wortschatz.uni-leipzig.de), which is one sentence per line
// prefixed by an index and a tab. Any corpus in that shape works.
//
// The output holds relative letter-sequence frequencies. Those are facts about
// a language rather than any part of the source text, and no corpus text is
// copied into the repository.

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const outputDirectory = path.join(projectRoot, 'src/modules/keyboard-layout')

// Below this a trigram is noise from typos and foreign names, and keeping it
// would triple the table for no measurable gain.
const MINIMUM_OCCURRENCES = 4

const alphabets = {
  ru: /[а-яё]+/gu,
  en: /[a-z]+/gu
}

async function countTrigrams(sentencesPath, language) {
  const text = await readFile(sentencesPath, 'utf8')
  const counts = new Map()
  let total = 0
  let words = 0

  for (const line of text.split('\n')) {
    // Leipzig prefixes every sentence with "<index>\t".
    const sentence = line.slice(line.indexOf('\t') + 1).toLocaleLowerCase()
    for (const word of sentence.matchAll(alphabets[language])) {
      const padded = ` ${word[0]} `
      words += 1
      for (let index = 0; index + 3 <= padded.length; index += 1) {
        const trigram = padded.slice(index, index + 3)
        counts.set(trigram, (counts.get(trigram) ?? 0) + 1)
        total += 1
      }
    }
  }
  return { counts, total, words }
}

function toLogProbabilities(counts, total) {
  const table = {}
  let kept = 0
  for (const [trigram, count] of counts) {
    if (count < MINIMUM_OCCURRENCES) continue
    // Rounded to four decimals: the margins compared against these are whole
    // numbers, and the full double would double the file for no effect.
    table[trigram] = Number((Math.log(count / total)).toFixed(4))
    kept += 1
  }
  // Everything pruned or unseen scores as if it occurred half a time, so an
  // impossible sequence is punished consistently instead of by a magic number.
  const floor = Number((Math.log(0.5 / total)).toFixed(4))
  return { table, floor, kept }
}

async function build(language, sentencesPath) {
  const { counts, total, words } = await countTrigrams(sentencesPath, language)
  const { table, floor, kept } = toLogProbabilities(counts, total)
  const outputPath = path.join(outputDirectory, `trigrams-${language}.json`)
  // Sorted so regenerating from the same corpus produces an identical file.
  const sorted = Object.fromEntries(Object.entries(table).sort(([a], [b]) => (a < b ? -1 : 1)))
  await writeFile(outputPath, `${JSON.stringify({ floor, trigrams: sorted })}\n`, 'utf8')

  const size = (await readFile(outputPath)).length
  console.log(
    `${language}: ${words.toLocaleString()} words, ${counts.size.toLocaleString()} distinct ` +
    `trigrams, ${kept.toLocaleString()} kept, floor ${floor}, ${(size / 1024).toFixed(0)} KB`
  )
}

const [russianSentences, englishSentences] = process.argv.slice(2)
if (!russianSentences || !englishSentences) {
  throw new Error(
    'Usage: node scripts/build-trigram-tables.mjs <russian-sentences> <english-sentences>'
  )
}

await build('ru', russianSentences)
await build('en', englishSentences)

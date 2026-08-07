import englishTrigrams from './trigrams-en.json'
import russianTrigrams from './trigrams-ru.json'
import type { SupportedKeyboardLayout } from './layout-correction'

interface TrigramTable {
  /** Score for a sequence the corpus never produced. */
  floor: number
  trigrams: Record<string, number>
}

const tables: Readonly<Record<SupportedKeyboardLayout, TrigramTable>> = {
  en: englishTrigrams as TrigramTable,
  ru: russianTrigrams as TrigramTable
}

/**
 * Average log-probability of the word's letter sequences in the given
 * language, built from a news corpus by `scripts/build-trigram-tables.mjs`.
 *
 * The word is padded with spaces so word starts and endings count, which is
 * what separates a real word from a wrong-layout token most reliably. Real
 * words land around -7, gibberish around -12 and below.
 */
export function trigramPlausibility(word: string, layout: SupportedKeyboardLayout): number {
  const table = tables[layout]
  const padded = ` ${word.toLocaleLowerCase(layout)} `
  if (padded.length < 3) return table.floor
  let total = 0
  let count = 0
  for (let index = 0; index + 3 <= padded.length; index += 1) {
    total += table.trigrams[padded.slice(index, index + 3)] ?? table.floor
    count += 1
  }
  return total / count
}

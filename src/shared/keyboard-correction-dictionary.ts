/** Exact tokens only: these abbreviations are valid in their original layout. */
export const defaultIgnoredAbbreviations: readonly string[] = [
  'API', 'SDK', 'HTTP', 'HTTPS', 'URL', 'URI', 'HTML', 'CSS', 'JS', 'TS',
  'JSON', 'XML', 'SQL', 'SSH', 'DNS', 'IP', 'TCP', 'UDP', 'VPN', 'UI', 'UX',
  'QA', 'IT', 'HR', 'CRM', 'ERP', 'SEO', 'SMM', 'KPI', 'OKR', 'SLA',
  'CPU', 'GPU', 'RAM', 'SSD', 'HDD', 'USB', 'PDF', 'CSV', 'SKU', 'BW',
  'ООО', 'ИП', 'АО', 'ПАО', 'ИНН', 'КПП', 'ОГРН', 'НДС', 'РФ', 'СНГ',
  'США', 'ЕС', 'ГОСТ', 'ТУ', 'ТЗ', 'ТЗР', 'ТТХ', 'БД', 'ПО', 'ОС',
  'ПК', 'ИТ', 'ИИ', 'СМИ', 'ЖК', 'ЖКХ', 'ФИО', 'ДР', 'ДТП', 'ВУЗ', 'БВ'
]

export function normalizeIgnoredWords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const unique = new Map<string, string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const word = item.trim()
    if (!word || word.length > 100 || !/^[a-zа-яё0-9-]+$/iu.test(word)) continue
    const key = word.toLocaleLowerCase('ru')
    if (!unique.has(key)) unique.set(key, word)
    if (unique.size >= 1000) break
  }
  return [...unique.values()]
}

const builtInWords = new Set(defaultIgnoredAbbreviations.map((word) => word.toLocaleLowerCase('ru')))

export function isIgnoredCorrectionWord(word: string, customWords: readonly string[] = []): boolean {
  // A final punctuation mark must not cause an otherwise protected token to flip.
  const token = word.replace(/[.,;:!?]+$/u, '').toLocaleLowerCase('ru')
  return builtInWords.has(token) || customWords.some((entry) => entry.toLocaleLowerCase('ru') === token)
}

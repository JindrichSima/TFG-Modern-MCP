import czech from './cs.json'

// The English full-text index can also serve Czech queries offline.
// Keep language-specific input patterns in the dictionary.
const stems = Object.entries(czech.stems)
const phrases = Object.entries(czech.phrases).map(([pattern, term]) => ({
  pattern: new RegExp(pattern, 'g'),
  term,
}))
const makingPattern = new RegExp(czech.making)
const locationPattern = new RegExp(czech.location)
const skip = new Set([
  ...czech.stopWords,
  ...(
    'how to in i do can the of from get is make making where find a can what at which tfg tfc my ' +
    'an are does you me for and by with it mine craft crafting obtain'
  ).split(/\s+/),
])

export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
export function analyzeQuery(input: string) {
  let clean = fold(input)
  for (const { pattern, term } of phrases) clean = clean.replace(pattern, term)
  clean = clean
    .replace(/\b(?:gtceu|gregtech ceu)\b/g, 'gregtech')
    .replace(/\bapplied energistics(?: 2)?\b/g, 'ae2')
    .replace(/\b(?:computercraft|cc:?[ ]*tweaked)\b/g, 'cc tweaked')
    .replace(/\b(to|i|you|we|can) create\b/g, '$1')
    .replace(/terra(firmacraft|firmagreg)/g, '')
  const words = clean.match(/[\p{Letter}\p{Number}]+/gu) || []
  const keys = new Set<string>()
  for (const word of words) {
    if (skip.has(word) || keys.size >= 28) continue
    const match = stems.find(([prefix]) => word.startsWith(prefix))
    keys.add(match?.[1] ?? word)
  }
  const keywords = [...keys]
  const making = /\b(make|making|craft|crafting|create)\b/.test(clean) || makingPattern.test(clean)
  const location = /\b(what height|where|find|locate|spawn\w*)\b/.test(clean) || locationPattern.test(clean)
  return {
    keywords,
    location,
    making,
    expression: keywords
      .map((t) => (t.length >= 3 && !t.endsWith('s') ? '("' + t + '" OR "' + t + 's")' : '"' + t + '"'))
      .join(' OR '),
    technical: /kubejs|worldjs|script|event\.|\.json|datapack|schema/.test(clean),
  }
}
export type Query = ReturnType<typeof analyzeQuery>

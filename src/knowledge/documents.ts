import type { SourceDocument } from '../importers/types'
import { hash } from './cache'

export type Metadata = Omit<SourceDocument, 'images' | 'text' | 'record'> & { id: string }
export type Part = { section: string; text: string }
export type Hit = {
  doc: string
  section: string
  text: string
  vector: string
  image?: string
  position?: number
}

export function metadata(doc: SourceDocument): Metadata {
  const { images, text, record, ...meta } = doc
  return {
    kind: 'article',
    sourcePriority: 'primary',
    ...meta,
    id: hash(doc.source + '/' + doc.key).slice(0, 20),
  }
}

// Split on headings and paragraph boundaries. Re-attach a table header after
// a split so a numeric row never loses the meaning of its columns.
export function chunk(text: string, max = 1700): Part[] {
  const parts: Part[] = [],
    trail: string[] = []
  let current = '',
    section = '',
    fenced = false,
    header = '',
    table = false
  const flush = () => {
    if (current.trim()) parts.push({ section, text: current.trim() })
    current = ''
  }
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced
    const heading = !fenced && /^(#{1,6})\s+(.+)/.exec(raw)
    if (heading) {
      flush()
      const depth = heading[1].length
      trail.length = depth - 1
      trail.push(heading[2].trim())
      section = trail.filter(Boolean).join(' › ')
      table = false
      continue
    }
    const row = !fenced && raw.trimStart().startsWith('|')
    if (row && !table) header = raw
    table = row
    if (!raw.trim() && current.length > max * 0.75 && !fenced) {
      flush()
      continue
    }
    if (current.length + raw.length > max) {
      flush()
      if (row && raw !== header && header.length < 400) current = header + '\n'
    }
    let rest = raw
    while (rest.length > max) {
      const pos = rest.lastIndexOf(' ', max)
      const n = pos > max * 0.6 ? pos : max
      current += rest.slice(0, n)
      flush()
      rest = rest.slice(n)
    }
    current += rest + '\n'
  }
  flush()
  return parts.length ? parts : [{ section: '', text: text.slice(0, max) }]
}
export const idForText = (text: string) => hash('text:' + text)

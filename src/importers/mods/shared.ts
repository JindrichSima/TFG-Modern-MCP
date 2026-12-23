import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'cheerio'
import type { SourceImage } from '../types'

export const categories = [
  'gregtech',
  'create',
  'ae2',
  'computercraft',
  'tfc',
  'transport',
  'nature',
  'items',
] as const
export type Category = (typeof categories)[number]

export interface Page {
  key: string
  title: string
  text: string
  url: string
  images?: SourceImage[]
}

export interface Reader {
  root: string
  revision: string
  get: (url: string) => Promise<Buffer>
  text: (url: string) => Promise<string>
  image: (url: string, caption?: string) => Promise<SourceImage | undefined>
  log: (msg: string) => void
}

export interface Feed {
  mod: string
  category: Category
  name: string
  id?: string
  version?: string
  mcVersion?: string
  repo?: string
  load: (io: Reader) => Promise<Page[]> | Page[]
}

// Never follow symlinks or traverse Git metadata from a checkout.
export function files(root: string, dir = ''): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((f) => {
      if (f.name === '.git') return []
      const key = dir ? dir + '/' + f.name : f.name
      return f.isDirectory() ? files(root, key) : f.isFile() ? [key] : []
    })
    .sort()
}

// Convert the selected article fragment only. Keep heading boundaries for search,
// and protect literal whitespace in Lua examples while collapsing layout markup.
export function htmlText(html: string): string {
  const $ = load(html, null, false)
  $('script,style,svg,noscript,nav,footer,button,iframe,form,[aria-hidden="true"]').remove()
  const code: string[] = []
  $('pre').each((_, el) => {
    code.push($(el).text().trimEnd())
    $(el).replaceWith('\n\n\u0001' + (code.length - 1) + '\u0002\n\n')
  })
  $('br').replaceWith('\n')
  $('tr').each((_, el) => {
    const cells = $(el)
      .children('th,td')
      .toArray()
      .map((c) => $(c).text().trim().replace(/\s+/g, ' '))
    $(el)
      .empty()
      .text('\n| ' + cells.join(' | ') + ' |\n')
  })
  $('h1,h2,h3,h4,h5,h6').each((_, el) => {
    $(el)
      .before('\n\n' + '#'.repeat(Number(el.name.slice(1))) + ' ')
      .after('\n\n')
  })
  $('li').before('\n- ').after('\n')
  $('p,section,div,article,ul,ol,table,dt,dd,blockquote').before('\n').after('\n')
  return $.root()
    .text()
    .replace(/[\t \u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\|\n\n(?=\|)/g, '|\n')
    .replace(/\u0001(\d+)\u0002/g, (_, i) => '\x60\x60\x60\n' + (code[Number(i)] ?? '') + '\n\x60\x60\x60')
    .trim()
}

import { posix } from 'node:path'
import { parse as yaml } from 'yaml'
import type { SourceImage } from '../types'
import type { Page } from './shared'

type Archive = Map<string, Buffer>
type Dictionary = Record<string, string>

const label = (value: string) => value.replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase())
const clean = (text: string) =>
  text
    .replace(/§[a-f0-9klmnor]/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
const decode = (file: Buffer) =>
  file
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')

// Only resolve a path in the supplied archive. Do not fetch arbitrary URLs in a book.
function illustration(files: Archive, images: SourceImage[], path: string, caption: string, url: string) {
  if (!/^assets\/[\w.-]+\/(?:ae2guide|textures)\/.+\.(?:png|jpe?g|gif|webp)$/i.test(path)) return
  const bytes = files.get(path)
  if (bytes && !images.some((img) => img.bytes === bytes))
    images.push({ bytes, caption, url: url + '#' + path })
}

function ae2(files: Archive, key: string, raw: string, url: string, names: Dictionary): Page | undefined {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(raw)
  const meta = match ? yaml(match[1], { schema: 'failsafe', uniqueKeys: false }) : {}
  const namespace = key.split('/')[1]
  const images: SourceImage[] = []
  const ids = new Set<string>((meta?.item_ids ?? []).filter((id: unknown) => typeof id === 'string'))
  const source = raw.slice(match?.[0].length ?? 0)
  const body = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, caption: string, src: string) => {
      const file = src.startsWith('/')
        ? posix.join('assets', namespace, 'ae2guide', src)
        : posix.join(posix.dirname(key), src)
      if (file.startsWith('assets/' + namespace + '/ae2guide/')) {
        illustration(files, images, file, caption || label(posix.basename(file, posix.extname(file))), url)
      }
      return ''
    })
    .replace(
      /<(ItemLink|ItemIcon|ItemImage|BlockImage|Recipes?For|Recipe)\b[^>]*?\bid=["']([^"']+)["'][^>]*>/g,
      (_, tag: string, id: string) => {
        const full = id.includes(':') ? id : namespace + ':' + id
        if (tag === 'Recipe') return '\nRecipe ID ' + full + '\n'
        const item = full.replace(':', '.')
        const name = names['item.' + item] || names['block.' + item]
        // Expanded AE's recipe widget repeats the prefix of exp_energy_cell.
        // Keep the declared ID when the doubled name has no translation.
        if (tag.endsWith('For') && !name && ids.has(full.replace(/:(\w+?)_\1_/, ':$1_'))) return ''
        ids.add(full)
        if (tag !== 'ItemLink' && tag !== 'ItemIcon') return ''
        return name || label(full.split(':').pop()!)
      },
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:[A-Z]\w*|a|div)(?:\s+[^>]*)?\/?>/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[ \t]+$/gm, '')
  const heading = body.match(/^# ([^\n]+)/m)
  const title = clean(heading?.[1] || meta?.navigation?.title || label(posix.basename(key, '.md')))
  // An empty recipe widget does not describe ingredients or crafting steps.
  const text = clean(
    body.replace(/^# [^\n]+$/m, '').replace(/^#{2,6} (?:All )?Recipes?\s*(?=#|(?![\s\S]))/gim, ''),
  )
  // Navigation-only indexes and links to a single other chapter contain no instructions.
  if ((!text || /^See \[[^\]]+\]\([^)]+\)$/.test(source.replace(/^# [^\n]+$/m, '').trim())) && !images.length)
    return
  return {
    key,
    title,
    text:
      [text, ids.size ? 'Referenced items: ' + [...ids].join(', ') : ''].filter(Boolean).join('\n\n') ||
      title,
    images,
    url: url + '#' + key,
  }
}

function patchouli(value: string | undefined, names: Dictionary) {
  if (!value) return ''
  return clean(
    (names[value] ?? value).replaceAll('%%', '%').replace(/\$\(([^)]*)\)/g, (_, tag: string) => {
      if (tag === 'br') return '\n'
      if (tag === 'br2' || tag === 'p') return '\n\n'
      if (/^li\d*$/.test(tag)) return '\n- '
      if (tag.startsWith('k:')) {
        const key = tag.slice(2)
        return (
          names[key] ||
          names['key.' + key] ||
          (key === 'pickItem' ? 'Pick Block' : label(key.split('.').pop()!))
        )
      }
      if (tag.startsWith('t:')) return '(' + tag.slice(2) + ') '
      return ''
    }),
  )
}

interface PatchPage {
  title?: string
  name?: string
  text?: string
  text2?: string
  text3?: string
  text4?: string
  url?: string
  link_text?: string
  item?: string
  entity?: string
  images?: string[]
  recipe?: string
  recipe2?: string
  recipe3?: string
  recipe4?: string
  recipes?: string[]
  multiblock?: { mapping?: Record<string, string>; pattern?: string[][] }
  multiblock_id?: string
}

function entry(files: Archive, key: string, raw: string, url: string, names: Dictionary): Page | undefined {
  const book: { name: string; pages: PatchPage[] } = JSON.parse(raw)
  const title = patchouli(book.name, names) || label(posix.basename(key, '.json'))
  const images: SourceImage[] = []
  const lines: string[] = []
  let heading = title
  for (const page of book.pages) {
    const section = patchouli(page.title || page.name, names)
    if (section && section !== heading) {
      lines.push('## ' + section)
      heading = section
    }
    const text = [page.text, page.text2, page.text3, page.text4]
      .map((t) => patchouli(t, names))
      // Sacks 'N Such intersperses pack customization notes with player instructions.
      .map((t) => t.replace(/^For modpack authors\b[\s\S]*?(?=Do note\b|$)/i, ''))
      .filter(Boolean)
      .join('\n\n')
    if (text) lines.push(text)
    if (page.link_text && /^https?:\/\//.test(page.url ?? '')) {
      lines.push('[' + patchouli(page.link_text, names) + '](' + page.url + ')')
    }
    const items = [page.item, page.entity, page.multiblock_id].filter(Boolean)
    if (items.length) lines.push(items.join(', '))
    const recipes = [page.recipe, page.recipe2, page.recipe3, page.recipe4, ...(page.recipes ?? [])].filter(
      Boolean,
    )
    if (recipes.length) lines.push('Recipe IDs ' + recipes.join(', '))
    if (page.multiblock?.mapping && page.multiblock.pattern) {
      const layers = page.multiblock.pattern.map((layer) => layer.join('\n')).join('\n\n')
      const legend = Object.entries(page.multiblock.mapping)
        .map(([k, v]) => k + ' = ' + v)
        .join(', ')
      lines.push('~~~\n' + layers + '\n~~~\n' + legend)
    }
    for (const id of page.images ?? []) {
      const file = 'assets/' + id.replace(':', '/')
      illustration(files, images, file, (heading + ' ' + text).trim(), url)
    }
  }
  if (!lines.length && !images.length) return
  return { key, title, text: lines.join('\n\n') || title, url: url + '#' + key, images }
}

function ponder(key: string, names: Dictionary, url: string): Page[] {
  const scenes = new Map<string, { title?: string; steps: Map<number, string> }>()
  for (const [id, text] of Object.entries(names)) {
    const match = /^([\w.-]+\.ponder\.[\w./-]+)\.(header|text_(\d+))$/.exec(id)
    if (!match || typeof text !== 'string') continue
    const name = match[1]
    let scene = scenes.get(name)
    if (!scene) {
      scene = { steps: new Map() }
      scenes.set(name, scene)
    }
    if (match[2] === 'header') scene.title = clean(text)
    else scene.steps.set(Number(match[3]), clean(text))
  }
  const pages: Page[] = []
  for (const [id, scene] of scenes) {
    const text = [...scene.steps]
      .sort(([a], [b]) => a - b)
      .map(([, s]) => s)
      .filter(Boolean)
      .join('\n')
    if (!text) continue
    pages.push({
      key: key + '#' + id,
      title: scene.title || label(id.split('.ponder.')[1]),
      text,
      url: url + '#' + key + '/' + id,
    })
  }
  return pages
}

interface Manual {
  general: { name: string }
  booklet: { pages: { title: string; pageText: { defaultText: string }[] }[] }
}

function handbook(key: string, raw: string, url: string): Page {
  const { general, booklet }: Manual = JSON.parse(raw)
  // pageTexture for these two booklets is a blank page background.
  const text = booklet.pages
    .map((page) => {
      const lines = page.pageText.map((t) => clean(t.defaultText)).filter((t) => t && t !== page.title)
      return ['## ' + page.title, ...lines].join('\n\n')
    })
    .join('\n\n')
  return { key, title: general.name.replace(/\s*\(READ ME!\)$/i, ''), text, url: url + '#' + key }
}

/** Read English game documentation as data; no Java, scripts or game engine required. */
export function readBooks(files: Archive, url: string): Page[] {
  const pages: Page[] = []
  const names: Dictionary = Object.create(null)
  const sorted = [...files.keys()].sort()
  for (const key of sorted) {
    if (!/^assets\/[\w.-]+\/lang\/en_us\.json$/.test(key)) continue
    const dict: Dictionary = JSON.parse(decode(files.get(key)!))
    Object.assign(names, dict)
    pages.push(...ponder(key, dict, url))
  }
  for (const key of sorted) {
    let page: Page | undefined
    if (/^assets\/[\w.-]+\/ae2guide\/(?!_[a-z]{2}_[a-z]{2}\/).+\.md$/i.test(key)) {
      page = ae2(files, key, decode(files.get(key)!), url, names)
    } else if (/^assets\/[\w.-]+\/patchouli_books\/[\w.-]+\/en_us\/entries\/.+\.json$/.test(key)) {
      page = entry(files, key, decode(files.get(key)!), url, names)
    } else if (/^assets\/mts\/jsondefs\/items\/handbook_[\w-]+\.json$/.test(key)) {
      page = handbook(key, decode(files.get(key)!), url)
    }
    if (page) pages.push(page)
  }
  return pages
}

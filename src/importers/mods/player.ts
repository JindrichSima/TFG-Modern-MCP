import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { load } from 'cheerio'
import { parse } from 'yaml'
import { files, htmlText, type Category, type Feed, type Page, type Reader } from './shared'
import type { SourceImage } from '../types'

function read(io: Reader, key: string) {
  return readFileSync(join(io.root, key), 'utf8').replace(/\r\n/g, '\n')
}

// Preserve Markdown tables, literal item IDs and the indentation in IPN sorting rules.
// Only resolve local paths present in the regular-file inventory of this checkout.
async function markdown(io: Reader, page: Page, paths = new Set<string>()): Promise<Page> {
  const refs = new Map<string, string>()
  const text = page.text
    .replace(/<svg\b[^>]*>[^]*?<\/svg>/gi, '')
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const img = load(tag)('img')
      const src = img.attr('src')
      if (src) refs.set(src, img.attr('alt') || page.title)
      return img.attr('alt') ?? ''
    })
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, caption, src) => {
      refs.set(src, caption && caption !== 'image' ? caption : page.title)
      return caption === 'image' ? '' : caption
    })
    .replace(/<\/?(?:div|span|a|strong|em|p)\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, ' / ')
    .replace(/ ?\(developer docs\)/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\[([^\]\n]*)\]\((?!\[)[^\n)]*\)/g, '$1')
    .replace(/^\|.*$/gm, (line) =>
      /^[\s|:\-]*$/.test(line) ? '' : line.replace(/ {2,}/g, ' ').replace(/\(\s*\)/g, ''),
    )
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const images: SourceImage[] = page.images ?? []
  for (const [src, caption] of refs) {
    if (paths.has(src)) images.push({ path: join(io.root, src), caption })
    else if (paths.has('docs' + src) && src.startsWith('/assets/'))
      images.push({ path: join(io.root, 'docs', src), caption })
    else if (src.startsWith('https://') && !src.includes('_icon.png') && !src.includes('Heart_%28icon')) {
      const image = await io.image(src, caption)
      if (image) images.push(image)
    }
  }
  return { ...page, text, images }
}

type Select = (slug: string, raw: string) => string | undefined
function wiki(
  mod: string,
  name: string,
  category: Category,
  repo: string,
  include: RegExp,
  select: Select = (_, raw) => raw,
): Feed {
  return {
    mod,
    name,
    category,
    repo: mod,
    async load(io) {
      const paths = new Set(files(io.root))
      const pages: Page[] = []
      for (const key of paths) {
        if (!include.test(key)) continue
        const slug = basename(key, '.md')
        const text = select(slug, read(io, key))
        if (!text?.trim() || /^WIP\s*$/m.test(text)) continue
        const title =
          slug === 'NBT-tags-and-other-features'
            ? 'Movement and lifespan'
            : slug.replace(/^Users-/, '').replaceAll('-', ' ')
        const url = 'https://github.com/' + repo + '/wiki/' + encodeURIComponent(slug)
        const page = await markdown(io, { key, title, text, url }, paths)
        // Some structure articles currently consist of the illustration alone.
        if (!page.text && page.images?.length) page.text = title
        if (page.text) pages.push(page)
      }
      return pages
    },
  }
}

// The modpack replaces upstream recipes for Species, Comforts and Exposure, as well
// as Tumbleweed drops. Remove the conflicting instructions and their illustrations.
function species(_: string, raw: string) {
  return raw
    .split(/^## Related Features/m)[0]
    .split(/(?=^## )/m)
    .filter((section) => !section.startsWith('## Json Formatting'))
    .join('')
    .replace(/!\[image\]\(https:\/\/github\.com\/user-attachments\/assets\/[^)]+\)/g, '')
    .replace(
      /^.*(?:can (?:also )?be crafted|Crafting recipe|images\/game\/recipe\/|\*\*Version\*\*|^### dial).*$/gm,
      '',
    )
    .replace(/<img [^>]*src="images\/game\/(?:custom|advancements)\/[^>]*>/g, '')
}

function comforts(_: string, raw: string) {
  return raw
    .split(/(?=^# )/m)
    .filter((part) => !part.startsWith('# Recipe') && !part.startsWith('# Configuration'))
    .join('')
    .replace(/ The recipe for one is illustrated above\.| \(Legacy Note: [^)]+\)/g, '')
}

function ali(slug: string, raw: string) {
  raw = raw.replace(/^> .*\n> .*Worldgen.*$/gm, '')
  if (slug === 'Users-Getting-Started') return raw.split(/^## First look/m)[1]?.split(/^## /m)[0]
  if (slug === 'Users-Troubleshooting') return raw.split(/^## The game crashes/m)[0]
  return raw.replace(/From\s+26\.[^]*?(?=\n(?:- |\n)|$)/g, '')
}

function lootr(slug: string, raw: string) {
  if (slug === 'FAQs')
    return raw
      .split(/(?=^## )/m)
      .filter((part) => /^## (What happened to the old textures|Why won't|What about Ely)/.test(part))
      .join('')
  if (slug === 'How-Lootr-Works') return raw.split(/^# Conversion Tags/m)[0]
  return raw.split(/^# Configuration/m)[0].replace(/ \(or, if configured on 1\.21[^)]+\)/g, '')
}

async function exposure(io: Reader) {
  const paths = new Set(files(io.root))
  // The upstream backport branch can advance independently of the pack.
  const properties = paths.has('gradle.properties') ? read(io, 'gradle.properties') : ''
  if (!/^mod_version=1\.9\.24$/m.test(properties) || !/^minecraft_version=1\.20\.1$/m.test(properties))
    throw new Error('Exposure checkout does not match 1.9.24 for Minecraft 1.20.1')
  const pages: Page[] = []
  for (const key of paths) {
    if (!/^docs\/(?:content\/.+|faq|commands\/export)\.mdx$/.test(key)) continue
    const front = read(io, key).match(/^---\n([^]*?)\n---\n([^]*)$/)
    if (!front) throw new Error('Missing Exposure front matter in ' + key)
    const { title, id, type } = parse(front[1])
    const images: SourceImage[] = []
    // Parse only known static MDX components. Do not execute JSX or remove
    // literal command arguments such as <size> and <instance>.
    const body =
      key === 'docs/faq.mdx'
        ? front[2]
            .split(/^---$/m)
            .filter((block) => block.includes('/exposure export'))
            .join('\n')
        : front[2]
    const text = body
      .replace(/<Asset\b[^>]*>/g, (tag) => {
        const asset = tag.match(/location="exposure:([\w-]+)"/)?.[1]
        const path = 'docs/.assets/exposure/' + asset + '.png'
        if (asset && paths.has(path))
          images.push({ path: join(io.root, path), caption: tag.match(/title="([^"]+)"/)?.[1] || title })
        return ''
      })
      .replace(/<\w+Icon\b[^>]*>|<br\s*\/>/g, '')
      .replace(/^.*(?:are developed by crafting|customization\/|repaired by crafting).*$/gm, '')
      .replace(/\\\n\s*/g, '\n')
      .replace(/^ +(?=<span\b)/gm, '')
    const url = 'https://github.com/mortuusars/Exposure/blob/' + io.revision + '/' + key
    pages.push(
      await markdown(io, { key, title, text: (id ? type + ' ID: ' + id + '\n\n' : '') + text, url, images }),
    )
  }
  return pages
}

async function profiles(io: Reader) {
  const paths = new Set(files(io.root, 'docs'))
  const pages: Page[] = []
  for (const [path, title] of [
    ['', 'Overview'],
    ['profiles/', 'Profiles'],
    ['custom-rules/add/', 'Add a rule'],
    ['custom-rules/natives/', 'Native rules and parameters'],
  ]) {
    const key = 'docs/' + path + 'index.md'
    if (!paths.has(key)) continue
    const text = read(io, key)
      .split('## Installation')[0]
      .replace(/:fontawesome-[\w-]+:/g, '')
    pages.push(
      await markdown(
        io,
        { key, title, text, url: 'https://inventory-profiles-next.github.io/' + path },
        paths,
      ),
    )
  }
  return pages
}

// AmbientSounds and Carry On have authoring/configuration wikis. The player
// instructions and demonstrations are in the authors' Modrinth descriptions.
function modrinth(mod: string, name: string, category: Category): Feed {
  return {
    mod,
    name,
    category,
    async load(io) {
      const { body } = JSON.parse(await io.text('https://api.modrinth.com/v2/project/' + mod))
      const text = body
        .split(/\*\*Config Options|\[<img/)[0]
        .replace(/<iframe[^]*?<\/iframe>|^- Advanced scripting.*$/gm, '')
        // The large introductory GIF exceeds the image limit. Keep the two smaller demos.
        .replace(/^!\[Carry On Demo\].*carryondemo2\.gif\)$/gm, '')
      return [
        await markdown(io, {
          key: 'description',
          title: 'How it works',
          text,
          url: 'https://modrinth.com/mod/' + mod,
        }),
      ]
    },
  }
}

async function crafting(io: Reader) {
  const pages: Page[] = []
  for (const slug of ['', 'features', 'keybinds', 'config']) {
    const url = 'https://mods.twelveiterations.com/minecraft/crafting-tweaks' + (slug ? '/' + slug : '')
    const $ = load(await io.text(url))
    const h1 = $('main h1').first()
    const article = h1.closest('[class*="lg:col-span"]').children().last().children().first()
    if (!article.text().trim()) throw new Error('Missing Crafting Tweaks article at ' + url)
    const images: SourceImage[] = []
    for (const img of article.find('img[src]').toArray()) {
      const src = $(img).attr('src')!
      const image = await io.image(new URL(src, url).href, basename(src, '.gif'))
      if (image) images.push(image)
    }
    article.find('kbd').after(' ')
    pages.push({
      key: slug || 'index',
      title: slug ? h1.text().trim() : 'Overview',
      text: htmlText(article.html()!),
      url,
      images,
    })
  }
  return pages
}

export const player: Feed[] = [
  wiki('fowlplay', 'Fowl Play', 'nature', 'aqariio/Fowl-Play', /^(?!Config-|_)\w[\w-]*\.md$/, (_, raw) =>
    raw.split('## FAQ')[0].replace(/^\|.*$/gm, ''),
  ),
  wiki(
    'species',
    'Species',
    'nature',
    'Peculiar-Room/Species',
    /^versions\/v\d+\/[^/]+\/[^/]+\.md$/,
    species,
  ),
  wiki(
    'tumbleweed',
    'Tumbleweed',
    'nature',
    'Konwboj/Tumbleweed',
    /^NBT-tags-and-other-features\.md$/,
    (_, raw) => raw.split('Tumbleweed entities can be summoned')[0],
  ),
  modrinth('ambientsounds', 'AmbientSounds', 'nature'),
  wiki(
    'advanced-loot-info',
    'Advanced Loot Info',
    'items',
    'yanny7/AdvancedLootInfo',
    /^Users-(?:Getting-Started|Interface|Loot-Info-Overview|Troubleshooting)\.md$/,
    ali,
  ),
  modrinth('carry-on', 'Carry On', 'items'),
  wiki(
    'comforts',
    'Comforts',
    'items',
    'illusivesoulworks/comforts',
    /^(?:Hammocks|Sleeping-Bags|Rope-and-Nail)\.md$/,
    comforts,
  ),
  { mod: 'crafting-tweaks', name: 'Crafting Tweaks', category: 'items', load: crafting },
  {
    mod: 'exposure',
    repo: 'exposure',
    name: 'Exposure',
    category: 'items',
    version: '1.9.24',
    mcVersion: '1.20.1',
    load: exposure,
  },
  {
    mod: 'inventory-profiles-next',
    repo: 'inventory-profiles-next',
    name: 'Inventory Profiles Next',
    category: 'items',
    load: profiles,
  },
  wiki(
    'lootr',
    'Lootr',
    'items',
    'LootrMinecraft/Lootr',
    /^(?:FAQs|How-Lootr-Works|What-are-Refresh-and-Decay.*)\.md$/,
    lootr,
  ),
  wiki(
    'sophisticated-backpacks',
    'Sophisticated Backpacks',
    'items',
    'P3pp3rF1y/SophisticatedBackpacks',
    /^Description\.md$/,
    (_, raw) => raw.split('## Compatibility')[0].replace(/^.*(?:Banner|img\.shields\.io).*$/gm, ''),
  ),
]

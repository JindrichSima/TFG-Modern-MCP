import { load } from 'cheerio'
import type { Feed, Reader, Page } from './shared'
import type { SourceImage } from '../types'

async function description(io: Reader, slug: string): Promise<string> {
  const { body } = JSON.parse(await io.text('https://api.modrinth.com/v2/project/' + slug))
  return body.replace(/\r/g, '')
}

async function illustrated(io: Reader, title: string, source: string, url: string): Promise<Page[]> {
  const images: SourceImage[] = []
  for (const [, caption, link] of source.matchAll(/!\[([^\]]*)\]\((https:\/\/[^)]+)\)/g)) {
    const image = await io.image(link, caption || title)
    if (image) images.push(image)
  }
  const text = source
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/^Spoiler$/gm, '')
    .trim()
  return text ? [{ key: 'guide', title, text, url, images }] : []
}

// When a mod's wiki explains addon development, select only the author's
// in-game instructions and diagrams from their release or project page.
export const transport: Feed[] = [
  {
    mod: 'copycats',
    category: 'create',
    name: 'Copycats+',
    async load(io) {
      const body = await description(io, this.mod)
      const features = body.match(/^## Features\n([\s\S]*?)(?=^## )/m)?.[1] || ''
      return illustrated(
        io,
        'Building blocks and connected textures',
        features,
        'https://modrinth.com/mod/copycats',
      )
    },
  },
  {
    mod: 'alekiships',
    category: 'transport',
    name: "Aleki's Nifty Ships",
    mcVersion: '1.20.1',
    async load(io) {
      const url = 'https://gitlab.com/alekiponi1/alekiships/-/wikis/1.20'
      const { content } = JSON.parse(
        await io.text('https://gitlab.com/api/v4/projects/alekiponi1%2Falekiships/wikis/1.20'),
      )
      const images: SourceImage[] = []
      for (const boat of ['rowboat', 'sloop']) {
        const image = await io.image(
          url + '/media/' + boat + '_multiblock.png',
          boat + ' multiblock structure',
        )
        if (image) images.push(image)
      }
      const text = content
        .replace(/\r/g, '')
        .replace(/^---\n[^]*?\n---\n/, '')
        .replace(/^(!\[|The following video).*/gm, '')
        .trim()
      return [{ key: 'ships', title: 'Rowboat and Sloop construction', url, text, images }]
    },
  },
  {
    mod: 'immersive-aircraft',
    category: 'transport',
    name: 'Immersive Aircraft',
    async load(io) {
      const $ = load(await description(io, this.mod))
      const pages: Page[] = []
      for (const h of $('h1').toArray().slice(1)) {
        const title = $(h).text().trim()
        if (title === 'Video') break
        const section = $(h).nextUntil('h1')
        const text = section
          .filter('p')
          .toArray()
          .map((p) => $(p).text().trim())
          .filter(Boolean)
          .join('\n\n')
        const images: SourceImage[] = []
        for (const img of section.filter('img').toArray()) {
          const link = $(img)
            .attr('src')
            ?.match(/https:\/\/cdn\.conczin\.net\/immersive-aircraft\/screenshots\/.+$/)?.[0]
          if (!link) continue
          const image = await io.image(link, title)
          if (image) images.push(image)
        }
        if (text)
          pages.push({ key: title, title, text, images, url: 'https://modrinth.com/mod/immersive-aircraft' })
      }
      return pages
    },
  },
  {
    mod: 'timeless-and-classics-zero',
    category: 'transport',
    name: 'Timeless and Classics Zero (TaCZ)',
    async load(io) {
      const body = await description(io, this.mod)
      const content = body.match(/<details>([\s\S]*?)<\/details>/)?.[1] || ''
      return illustrated(
        io,
        'Reloading, attachments, workbenches and scopes',
        content,
        'https://modrinth.com/mod/' + this.mod,
      )
    },
  },
  {
    mod: 'tacz-tweaks',
    category: 'transport',
    name: 'TaCZ Tweaks',
    mcVersion: '1.20.1',
    version: '2.14.2',
    async load(io) {
      const body = await io.text('https://raw.githubusercontent.com/MUKSC/TaCZTweaks/v2.14.2/README.md')
      const section = body.match(/### Shoot \/ Reload[\s\S]*?(?=### Balancing Modifiers)/)?.[0] || ''
      return illustrated(
        io,
        'Sprinting, crawling and unloading',
        section,
        'https://github.com/MUKSC/TaCZTweaks/blob/v2.14.2/README.md#features',
      )
    },
  },
]

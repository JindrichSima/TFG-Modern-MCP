import { readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { load } from 'cheerio'
import type { SourceImage } from '../types'
import { files, htmlText, type Feed, type Page, type Reader } from './shared'

const gt = 'docs/content/Gameplay/'
const createCC = 'src/users/cc-tweaked-integration/'
const addition = '42b6f2d06f0412a7cee787d767449d5b1b3b81b8'
const terminals = 'https://bgamexl.github.io/Gregtech-Terminals/'
const tweaked = 'https://tweaked.cc/'
const tweakedVersion = '1.122.0'

// AP 0.7 spans several Minecraft releases. The new storage API, requester script
// and data components don't exist on 1.20.1. Keep the legacy ME Bridge tab.
function peripherals(key: string, text: string) {
  if (key === 'peripherals/me_bridge') {
    text = text
      .replace(/^=== "1\.21[^\n]*[\s\S]*?(?=^## Examples|(?![\s\S]))/m, '')
      .replace(/^=== "1\.20[^\n]*\n(?:\s*!!! info[\s\S]*?(?=^    <div))?/m, '')
      .replace(/^    /gm, '')
  }
  if (key === 'peripherals/player_detector') {
    text = text
      .replace(/^!!! note "Fields .*only exist in 1\.21.*$|^\| (?:uuid|name): .*$/gm, '')
      .replace(/^!!! info\n +The player detector supports multidimensional spying.*$/m, '')
  }
  if (key === 'peripherals/redstone_integrator') {
    text = text.replace(/^!!! warning\n +The redstone integrator got removed in 1\.21.*$/m, '')
  }
  return text
    .split(/(?=^#{1,3} )/m)
    .filter((part) => !(key === 'guides/filters' && /^### (Types|Data Components)\s*$/m.test(part)))
    .filter((part) => !(key === 'peripherals/me_bridge' && /^### Requester\s*$/m.test(part)))
    .filter((part) => !/^## Mekanism Chemical|^### getRadiation/.test(part))
    .join('')
    .replace(/^\* \[Colony Integrator\].*$/gm, '')
    .replace(/^!!! bug\n +The AR Goggles .*$/gm, '')
    .replace(/^\|.*\| 1\.21\.1 and above\s*\|.*$/gm, '')
    .replace('<br>speedController (1.16)', '')
    .replace(/^## Changelog[\s\S]*/m, '')
}

// Keep optional parameters inside code labels such as [`request([item])`].
// The Markdown filenames and fragments are meaningful only in the source site.
function articleLinks(text: string) {
  return text
    .split(/(^[ \t]*```[^\n]*\n[\s\S]*?^[ \t]*```[^\n]*)/gm)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(
            /\[(`[^`\n]+`|[^\[\]\n]+(?:\n[^\[\]\n]+)?)\]\((?:#|\.{1,2}\/|[\w-]+\.md)[^\s)]*\)/g,
            '$1',
          ),
    )
    .join('')
}

function createIntegration(key: string, text: string) {
  if (key !== 'train/libraries') return text
  return text
    .replace(/The ones below stem from[\s\S]*?(?=^## )/m, '\n\n')
    .replace(/ &bull;\n\[View in Discord\].*$/gm, '')
}

function words(key: string) {
  return key
    .split('/')
    .pop()!
    .replace(/[-_]/g, ' ')
    .replace(/\b[a-z]/g, (s) => s.toUpperCase())
}

type Select = (path: string) => { key: string; url: string; title?: string } | undefined

// Only load files in the original directory walk. Relative image links cannot
// escape the checkout, follow symlinks or read untracked parent directories.
async function markdown(io: Reader, select: Select, transform?: (key: string, text: string) => string) {
  const paths = new Set(files(io.root))
  const pages: Page[] = []
  for (const path of paths) {
    if (!path.endsWith('.md')) continue
    const selected = select(path.slice(0, -3))
    if (!selected) continue
    const { key, url } = selected
    let text = readFileSync(join(io.root, path), 'utf8')
      .replace(/\r/g, '')
      .replace(/^---\n[\s\S]*?\n---\n/, '')
    if (transform) text = transform(key, text)
    const images: SourceImage[] = []
    const media: [string, string][] = []
    // Connected puts a row of item icons in nearly every heading.
    text = text
      .replace(/^#+ .*$/gm, (line) => line.replace(/!\[[^\]]*\]\([^)]+\) */g, ''))
      .replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)(?:\{[^}\n]*\})?/g, (_, alt: string, href: string) => {
        if (!href.includes('/previews/')) media.push([href, alt.replace(/^!/, '')])
        return ''
      })
      .replace(/^https:\/\/github\.com\/[^ \n]+\/assets\/\S+\s*$/gm, '')
      .replace(/<\/?(?:div|center|p|h[1-6])(?: [^>\n]*)?>/gi, '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/[ \t]*\{#[^}\n]+\}/g, '')
      .replace(/^[ \t]*!!! picture.*$/gm, '')
      .replace(/^([ \t]*)!!! (\w+) *"([^"\n]+)"$/gm, '$1**$3**')
      .replace(/^([ \t]*)!!! (\w+) *$/gm, '$1**$2**')
      .replace(/^::: *(?:\w+ *)?(.*)$/gm, '$1')
      .replace(/^\|.*\| *$/gm, (row) => row.replace(/ {2,}/g, ' '))
      .replace(/\n(?:[ \t]*\n){2,}/g, '\n\n')
      .trim()
    text = articleLinks(text)
    const title = selected.title || text.match(/^# (.+)$/m)?.[1]?.trim() || words(key)
    for (const [href, alt] of media) {
      const caption = alt || words(posix.basename(href, posix.extname(href)))
      if (href.startsWith('https://github.com/')) {
        const image = await io.image(href, caption)
        if (image) images.push(image)
      } else {
        const file = posix.join(dirname(path), href)
        if (paths.has(file)) images.push({ path: join(io.root, file), caption })
      }
    }
    if (text && !/^# [^\n]*$/.test(text)) pages.push({ key, title, text, url, images })
  }
  return pages
}

function wiki(repo: string, topics: string[]) {
  return (io: Reader) =>
    markdown(
      io,
      (key) =>
        topics.includes(key)
          ? { key, title: words(key), url: `https://github.com/${repo}/wiki/${key}` }
          : undefined,
      (_, text) =>
        text
          .split(/(?=^## )/m)
          .filter((section) => !/\[REMOVED in v[\d.]+\]/i.test(section))
          .join('')
          .replace(/^> .*Feature Toggle.*$| Cannot be disabled by Feature Toggle.*$/gm, '')
          .replace(/, but it can be enabled in server configs| Customize efficiency via server configs/g, '')
          .replace(/^#+ Recipe *$|^\d+x .*\+.*$|^!\[[^\]]+ recipe\].*$/gim, ''),
    )
}

async function article(io: Reader, base: string, key: string): Promise<Page> {
  const isCC = base === tweaked
  const url = base + key + (isCC ? '.html' : '/')
  const $ = load(await io.text(url))
  const body = $(isCC ? '#content' : 'article').first()
  if (isCC) {
    const revision = body
      .find('.source-link')
      .first()
      .attr('href')
      ?.match(/\/CC-Tweaked\/blob\/([a-f0-9]{40})\//i)?.[1]
    if (revision) {
      if (io.revision && io.revision !== revision)
        throw new Error('Mixed CC: Tweaked documentation revisions')
      io.revision = revision
    }
  }
  body.find('.headerlink, .source-link, .recipe-container, .definition-list').remove()
  const title = body.find('h1').first().text().trim()
  if (!title) throw new Error(`Missing article at ${url}`)
  // The definition index duplicates all the descriptions. Turn the actual
  // method signatures into headings above parameters, returns and examples.
  body.find('dl.definition > dt').each((_, dt) => {
    const name = $(dt).text().trim()
    const prefix =
      key.startsWith('module/') && title !== '_G' && !name.startsWith(title + '.') ? title + '.' : ''
    $(dt).replaceWith($('<h2>').text(prefix + name))
  })
  const images: SourceImage[] = []
  for (const img of body.find('img[src]').toArray()) {
    const href = new URL($(img).attr('src')!, url)
    if (href.origin !== new URL(base).origin || href.pathname.includes('/images/items/')) continue
    const image = await io.image(href.href, $(img).attr('alt') || title)
    if (image) images.push(image)
  }
  return { key, url, title, text: htmlText(body.html()!), images }
}

const excludedCC = new Set([
  'guide/local_ips',
  'module/commands',
  'peripheral/command',
  'event/computer_command',
  'reference/computercraft_command',
  'reference/data_pack',
  'reference/breaking_changes',
])
async function cc(io: Reader) {
  const $ = load(await io.text(tweaked))
  const keys = new Set<string>()
  for (const a of $('a[href]').toArray()) {
    const key = $(a)
      .attr('href')
      ?.match(/^((?:guide|reference|module|library|peripheral|generic_peripheral|event)\/[\w.]+)\.html$/)?.[1]
    if (key && !excludedCC.has(key)) keys.add(key)
  }
  const pages: Page[] = []
  const list = [...keys]
  io.revision = ''
  for (let i = 0; i < list.length; i += 4)
    pages.push(...(await Promise.all(list.slice(i, i + 4).map((key) => article(io, tweaked, key)))))
  // The rendered site follows upstream. A new build must still match the
  // pack before it can replace the last verified snapshot.
  if (!io.revision) throw new Error('Missing CC: Tweaked source revision')
  const properties = await io.text(
    `https://raw.githubusercontent.com/cc-tweaked/CC-Tweaked/${io.revision}/gradle.properties`,
  )
  if (properties.match(/^version=(\S+)/m)?.[1] !== tweakedVersion)
    throw new Error('CC: Tweaked documentation no longer matches ' + tweakedVersion)
  return pages
}

export const tech: Feed[] = [
  {
    mod: 'gregtechceu-modern',
    name: 'GregTech CEu Modern',
    category: 'gregtech',
    repo: 'gregtechceu-modern',
    version: '7.5.3',
    mcVersion: '1.20.1',
    load: (io) =>
      markdown(io, (path) => {
        if (!path.startsWith(gt)) return
        const key = path.slice(gt.length)
        // Stock GT vein locations, vanilla bronze and initial progression
        // conflict with the TFC-based generation and metallurgy in TFG.
        if (['index', 'Ore-Generation', 'Steam/Bronze', 'Steam/index'].includes(key)) return
        return {
          key,
          url:
            'https://gregtechceu.github.io/GregTech-Modern/1.20.1/Gameplay/' +
            key.replace(/\/index$/, '') +
            '/',
        }
      }),
  },
  {
    mod: 'gtceu-terminals',
    name: 'GregTech Terminals',
    category: 'gregtech',
    load: (io) =>
      Promise.all(
        ['multi-structure-manager', 'schematic-interface', 'dismantler', 'energy-analyzer'].map((key) =>
          article(io, terminals, key),
        ),
      ),
  },
  {
    mod: 'create',
    name: 'Create',
    category: 'create',
    repo: 'create-cc',
    id: 'create-cc',
    load: (io) =>
      markdown(
        io,
        (path) => {
          if (!path.startsWith(createCC)) return
          const key = path.slice(createCC.length)
          return {
            key,
            url: 'https://wiki.createmod.net/' + path.slice(4),
            title: 'CC: Tweaked — ' + (key === 'train/libraries' ? 'Train libraries' : words(key)),
          }
        },
        createIntegration,
      ),
  },
  {
    mod: 'create-connected',
    name: 'Create: Connected',
    category: 'create',
    repo: 'create-connected',
    load: wiki('hlysine/create_connected', ['Create-Enhancements', 'New-Features']),
  },
  {
    // The Bogies page only documents the legacy 1.5 menu.
    mod: 'create-steam-n-rails',
    name: "Create: Steam 'n' Rails",
    category: 'create',
    repo: 'create-steam-n-rails',
    load: wiki('Layers-of-Railways/Railway', ['Deco-Blocks', 'Track-Buffer-Stop', 'Track-Switches']),
  },
  {
    mod: 'createaddition',
    name: 'Create Crafts & Additions',
    category: 'create',
    mcVersion: '1.20.1',
    load: async (io) => {
      io.revision = addition
      return [
        {
          key: 'computercraft',
          title: 'ComputerCraft peripherals',
          text: articleLinks(
            await io.text(
              `https://raw.githubusercontent.com/mrh0/createaddition/${addition}/COMPUTERCRAFT.md`,
            ),
          ),
          url: `https://github.com/mrh0/createaddition/blob/${addition}/COMPUTERCRAFT.md`,
        },
      ]
    },
  },
  {
    mod: 'betterp2p',
    name: 'Better P2P',
    category: 'ae2',
    repo: 'betterp2p',
    load: (io) =>
      markdown(
        io,
        (path) => {
          if (!/^src\/Chapter1-[1-5]$/.test(path)) return
          const key = path.slice(4)
          return { key, url: 'https://lasm.dev/BetterP2P-Manual/' + key + '.html' }
        },
        (_, text) =>
          text
            .replace(/^## Acquiring the tool[\s\S]*?(?=^## Select a network)/m, '')
            .replace(/^For details, you can view the code.*$/m, ''),
      ),
  },
  {
    mod: 'advanced-peripherals',
    name: 'Advanced Peripherals',
    category: 'computercraft',
    repo: 'advanced-peripherals',
    version: '0.7',
    mcVersion: '1.20.1',
    load: (io) =>
      markdown(
        io,
        (path) => {
          if (!path.startsWith('docs/')) return
          const key = path.slice(5)
          if (
            !/^(?:(?:peripherals|turtles|items)\/|integrations\/(?:minecraft|create)\/|guides\/(?:objects|filters|cooldowns_and_fuel_consumption)$)/.test(
              key,
            )
          )
            return
          if (['peripherals/rs_bridge', 'peripherals/colony_integrator'].includes(key)) return
          return { key, url: 'https://docs.advanced-peripherals.de/0.7/' + key + '/' }
        },
        peripherals,
      ),
  },
  {
    mod: 'cc-tweaked',
    name: 'CC: Tweaked',
    category: 'computercraft',
    version: tweakedVersion,
    mcVersion: '1.20.1',
    load: cc,
  },
]

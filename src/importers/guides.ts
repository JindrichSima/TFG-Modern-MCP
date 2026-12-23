import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { load, type CheerioAPI } from 'cheerio'
import type { ImportContext, SourceDocument, SourceImage } from './types'

// Field-Guide-Modern is a generator. Its public build for 0.13.21 contains
// untranslated keys, so pair the actual book and dictionaries from that build.
export const PACK = '0.13.21'
export const COMMIT = '151dec3267870115da2d5fd0356741b88f9e2dac'
export const REPO = 'TerraFirmaGreg-Team/Modpack-Modern'
const ASSETS = 'kubejs/assets/tfg/'
const BOOK = 'patchouli_books/field_guide/en_us/entries/'
const LANG = 'lang/en_us/guide/entries/'
const TEXTURES = 'textures/gui/field_guide/'
const RAW = `https://raw.githubusercontent.com/${REPO}/${COMMIT}/${ASSETS}`
const PUBLISHED = 'https://terrafirmagreg-team.github.io/Field-Guide-Modern/'
const cacheDir = (ctx: ImportContext) => join(ctx.storage, 'modern', PACK)

interface BlobInfo {
  path: string
  sha: string
  size: number
}

function isAsset(path: string) {
  if (!/^[\w/-]+\.(?:json|png)$/.test(path)) return false
  if (path.startsWith(TEXTURES)) return path.endsWith('.png')
  return (path.startsWith(BOOK) || path.startsWith(LANG)) && path.endsWith('.json')
}

function save(path: string, data: Uint8Array | string) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.part`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

async function download(url: string, validate?: (b: Buffer) => boolean): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
      const data = Buffer.from(await response.arrayBuffer())
      if (validate && !validate(data)) throw new Error(`Invalid file from ${url}`)
      return data
    } catch (error) {
      if (attempt === 3) throw error
      await delay(500 * 2 ** attempt)
    }
  }
}

async function manifest(root: string): Promise<BlobInfo[]> {
  const file = join(root, 'manifest.json')
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (
      saved.commit === COMMIT &&
      Array.isArray(saved.files) &&
      saved.files.every((b: BlobInfo) => isAsset(b.path))
    )
      return saved.files
  }
  const tree = JSON.parse(
    (await download(`https://api.github.com/repos/${REPO}/git/trees/${COMMIT}?recursive=1`)).toString(),
  )
  if (tree.sha !== COMMIT || tree.truncated) throw new Error('The Modpack-Modern file tree is incomplete.')
  const files: BlobInfo[] = []
  for (const blob of tree.tree) {
    if (blob.type !== 'blob' || !blob.path.startsWith(ASSETS)) continue
    const path = blob.path.slice(ASSETS.length)
    if (isAsset(path)) files.push({ path, sha: blob.sha, size: blob.size })
  }
  const paths = new Set(files.map((b) => b.path))
  const entries = files.filter((b) => b.path.startsWith(BOOK))
  if (entries.length !== 96 || entries.some((b) => !paths.has(LANG + b.path.slice(BOOK.length)))) {
    throw new Error(`Missing articles or translations for TFG ${PACK}`)
  }
  save(file, JSON.stringify({ commit: COMMIT, files }))
  return files
}

/** Explicit sync only. Unchanged blobs are reusable after interruption, even offline. */
export async function syncModern(ctx: ImportContext): Promise<void> {
  const root = cacheDir(ctx)
  const files = await manifest(root)
  let downloaded = 0,
    finished = 0,
    missing = 0
  const errors: string[] = []
  const queue = files.values()
  async function worker() {
    for (const blob of queue) {
      const dest = join(root, blob.path)
      const valid = (bytes: Buffer) =>
        bytes.length === blob.size &&
        createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === blob.sha
      try {
        if (!existsSync(dest) || !valid(readFileSync(dest))) {
          save(dest, await download(RAW + blob.path, valid))
          downloaded++
        }
      } catch (error) {
        if (blob.path.startsWith(TEXTURES)) missing++
        else errors.push(blob.path)
        ctx.log(`TFG ${blob.path}: ${error}`)
      }
      finished++
      if (finished % 25 === 0 || finished === files.length) {
        ctx.log(
          `TFG ${PACK} guide – processed ${finished}/${files.length} files, downloaded ${downloaded}, missing images ${missing}`,
        )
      }
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker))
  if (errors.length)
    throw new Error(
      `Failed to download ${errors.length} TFG files. Run sync again to resume. ${errors.join(', ')}`,
    )
  // The dependencies' GUI illustrations are not in the modpack Git tree.
  const extras = new Set<string>()
  for (const { path } of files.filter((f) => f.path.startsWith(BOOK))) {
    const book: Book = JSON.parse(readFileSync(join(root, path), 'utf8'))
    for (const page of book.pages)
      for (const id of page.images ?? []) {
        const asset = modernImage(id)
        if (asset && !asset.startsWith(TEXTURES) && !existsSync(join(root, asset))) extras.add(asset)
      }
  }
  if (!extras.size) return
  const source = PUBLISHED + 'build.json'
  try {
    if (JSON.parse((await download(source)).toString()).modpack !== PACK) {
      ctx.log(`Skipping images for a different TFG version at ${source}`)
      return
    }
  } catch (error) {
    ctx.log(`Could not verify the version of the supplementary TFG images. ${error}`)
    return
  }
  const extraQueue = extras.values()
  let fetched = 0
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (const path of extraQueue) {
        try {
          const bytes = await download(PUBLISHED + path, (data) => data.subarray(1, 4).toString() === 'PNG')
          save(join(root, path), bytes)
          fetched++
        } catch (error) {
          ctx.log(`TFG ${path}: ${error}`)
        }
      }
    }),
  )
  ctx.log(`TFG ${PACK} guide – downloaded ${fetched}/${extras.size} supplementary images`)
}

function modernImage(id: string) {
  if (!/^[\w]+:textures\/gui\/[\w/-]+\.png$/.test(id)) return
  return id.startsWith('tfg:') ? id.slice(4) : 'assets/' + id.replace(':', '/')
}

interface Book {
  name: string
  pages: BookPage[]
}
interface BookPage {
  type: string
  anchor?: string
  title?: string
  name?: string
  text?: string
  item?: string
  entity?: string
  recipe?: string
  recipe2?: string
  recipes?: string[]
  images?: string[]
  columns?: number
  strings?: { text?: string; fill?: string }[]
  legend?: { text: string; color: string }[]
  multiblock_id?: string
  multiblock?: { mapping: Record<string, string> }
  multiblocks?: (string | { mapping: Record<string, string> })[]
}

function unformat(text: string): string {
  const tips: string[] = []
  const labels: Record<string, string> = {
    br: '\n',
    br2: '\n\n',
    li: '\n- ',
    li2: '\n  - ',
    li3: '\n    - ',
    emi: 'EMI',
    tfg: 'TerraFirmaGreg',
    tfg_short: 'TFG',
    'k:key.use': 'Use (right click)',
    'k:key.attack': 'Attack (left click)',
    'k:key.sneak': 'Sneak',
    'k:key.drop': 'Drop',
  }
  const clean = text
    .replace(/§[0-9a-fklmnor]/gi, '')
    .replaceAll('%%', '%')
    .replace(/\$\(([^)]*)\)/g, (_, tag: string) => {
      if (tag.startsWith('t:')) tips.push(tag.slice(2))
      if (Object.hasOwn(labels, tag)) return labels[tag]
      if (tag.startsWith('k:')) return tag.split('.').pop()!.replace(/^k:|_/g, ' ')
      return ''
    })
  return [clean, ...tips].join('\n').trim()
}

function tableRow(cells: string[]) {
  return '| ' + cells.map((cell) => cell.replaceAll('\n', ' ')).join(' | ') + ' |'
}

function modernArticle(ctx: ImportContext, file: string): SourceDocument {
  const root = cacheDir(ctx)
  const book: Book = JSON.parse(readFileSync(join(root, BOOK, file), 'utf8'))
  const lang: Record<string, string> = JSON.parse(readFileSync(join(root, LANG, file), 'utf8'))
  function translate(key?: string) {
    if (!key) return ''
    if (Object.hasOwn(lang, key)) return unformat(lang[key])
    if (/^guide\.tfg\./.test(key)) {
      ctx.log('Missing TFG translation for ' + key)
      return ''
    }
    return unformat(key)
  }
  const title = translate(book.name) || posix.basename(file, '.json').replaceAll('_', ' ')
  const images: SourceImage[] = []
  const body: string[] = []
  let heading = title
  for (const page of book.pages) {
    if (page.type === 'patchouli:relations') continue
    const label = translate(page.title) || translate(page.name)
    if (label && label !== heading) {
      body.push('## ' + label)
      heading = label
    }
    const text = translate(page.text)
    if (text) body.push(text)
    const details = [
      page.item,
      page.entity,
      page.multiblock_id,
      page.recipe,
      page.recipe2,
      ...(page.recipes ?? []),
    ]
    for (const block of [page.multiblock, ...(page.multiblocks ?? [])]) {
      if (!block) continue
      if (typeof block === 'string') details.push(block)
      else
        for (const value of Object.values(block.mapping)) {
          const name = value.split('[')[0]
          if (name !== 'AIR') details.push(name)
        }
    }
    const ids = [...new Set(details.filter(Boolean))]
    if (ids.length) body.push(ids.join(', '))
    if (page.columns && page.strings) {
      const legend = new Map(page.legend?.map((item) => [item.color, translate(item.text)]))
      const cells = page.strings.map((cell) =>
        cell.fill ? (legend.get(cell.fill) ?? '') : translate(cell.text),
      )
      // Patchouli treats the first column as a row label, outside "columns".
      const width = page.columns + 1
      const rows = []
      for (let i = 0; i < cells.length; i += width) rows.push(tableRow(cells.slice(i, i + width)))
      body.push(rows.join('\n'))
    }
    for (const id of page.images ?? []) {
      const asset = modernImage(id)
      if (!asset || !existsSync(join(root, asset))) continue
      const caption = [heading, text, posix.basename(asset, '.png').replaceAll('_', ' ')].join(' ').trim()
      images.push({
        path: join(root, asset),
        caption,
        url: (asset.startsWith(TEXTURES) ? RAW : PUBLISHED) + asset,
      })
    }
  }
  return {
    source: 'tfg-guide',
    game: 'tfg',
    key: PACK + '/' + file,
    mcVersion: '1.20.1',
    modVersion: PACK,
    revision: COMMIT,
    url: 'https://github.com/' + REPO + '/blob/' + COMMIT + '/' + ASSETS + LANG + file,
    title,
    text: body.join('\n\n'),
    images,
  }
}

function importModern(ctx: ImportContext) {
  const root = cacheDir(ctx)
  const dir = join(root, BOOK)
  if (!existsSync(dir)) {
    ctx.log('The TFG Modern guide is missing. Run sync to download version ' + PACK)
    return
  }
  let added = 0
  for (const file of readdirSync(dir, { encoding: 'utf8', recursive: true }).sort()) {
    if (!file.endsWith('.json') || !existsSync(join(root, LANG, file))) continue
    const doc = modernArticle(ctx, file)
    if (doc.text) {
      ctx.add(doc)
      added++
    }
  }
  ctx.log('TFG ' + PACK + ' guide – ' + added + '/96 articles')
}

const TFC_BASE = 'https://terrafirmacraft.github.io/Field-Guide/'
const articlePath = /^en_us\/[\w-]+\/(?!index\.html$)[\w-]+\.html$/
const imagePath = /^_images\/[\w-]+\.(png|gif)$/
const normalize = (s: string) => s.replace(/\s+/g, ' ').trim()

function prepareRecipes($: CheerioAPI) {
  $('.crafting-recipe').each((_, recipe) => {
    const box = $(recipe)
    const style = box.children('img').attr('src') ?? ''
    const input: string[] = [],
      output: string[] = []
    const grid = style.endsWith('crafting_shaped.png')
    box.find('.crafting-recipe-item').each((_, item) => {
      const slot = $(item)
      const name = slot.find('[title]').attr('title')
      if (!name) return
      const count = slot.find('.crafting-recipe-item-count').text().trim()
      const classes = slot.attr('class') ?? ''
      const xy = classes.match(/crafting-recipe-pos-(\d)-(\d)/)
      const location = xy && grid ? '[' + (+xy[1] + 1) + ',' + (+xy[2] + 1) + '] ' : ''
      const to = /-pos-out|two-recipe-pos-[34]/.test(classes) ? output : input
      to.push(location + (count ? count + ' × ' : '') + name)
    })
    const duration = normalize(box.find('.minecraft-text').text())
    const label = grid ? 'Crafting [column,row] ' : 'Recipe '
    const rule = label + input.join(' + ') + ' → ' + output.join(' + ')
    box.text('\n' + rule + (duration ? ' (' + duration + ')' : '') + '\n')
  })
}

function prepareTables($: CheerioAPI) {
  $('table').each((_, node) => {
    const table = $(node)
    const legend = new Map<string, string>()
    table
      .closest('.row')
      .find('.item-header span[style]')
      .each((_, element) => {
        const color = $(element).css('background-color')
        if (color) legend.set(color, normalize($(element).parent().text()))
      })
    const lines = table
      .find('tr')
      .toArray()
      .map((row) =>
        tableRow(
          $(row)
            .children('th,td')
            .toArray()
            .map(
              (cell) => normalize($(cell).text()) || legend.get($(cell).css('background-color') ?? '') || '',
            ),
        ),
      )
    table.text('\n' + lines.join('\n') + '\n')
  })
}

function tfcArticle(
  key: string,
  html: string,
  revision: string | undefined,
  image: (file: string) => SourceImage | undefined,
): SourceDocument {
  const $ = load(html)
  const content = $('.col-md-9').first()
  const version = html.match(/Version (\d+\.\d+\.\d+) - v([\d.]+)/)
  const title =
    normalize(content.find('h1').first().text()) ||
    normalize(content.find('.item-header h4, h4').first().text()) ||
    normalize(content.find('p > em > a').last().text()) ||
    posix.basename(key, '.html')
  const url = TFC_BASE + key
  const images: SourceImage[] = []
  content.find('nav, button, script, style, footer, h1, .breadcrumb, #comments').remove()
  content.children('p').first().filter(':has(> em > a[href="#"])').remove()
  prepareRecipes($)
  prepareTables($)
  content.find('img.img-fluid, .knapping-recipe-overlay img').each((_, el) => {
    const img = $(el)
    const src = (img.attr('src') ?? '').replaceAll('\\', '/')
    const path = posix.join(posix.dirname(key), src)
    const relative = path.replace(/^(18|20)\//, '')
    if (!imagePath.test(relative)) return
    const alt = img.attr('alt') ?? ''
    const caption = normalize(img.next('div,p').text()).slice(0, 250)
    const asset = image(relative)
    if (asset)
      images.push({
        ...asset,
        url: TFC_BASE + path,
        caption: [alt, caption].filter(Boolean).join(' ') || title,
      })
    if (alt.startsWith('Recipe:')) img.after($('<p>').text(alt))
  })
  content.find('a.anchor[id]').each((_, el) => {
    const anchor = $(el)
    if (!anchor.next().is('h2,h3,h4,h5,h6')) {
      anchor.text('\n## ' + anchor.attr('id')!.replaceAll('_', ' ') + '\n')
    }
  })
  content.find('h2,h3,h4,h5,h6').each((_, el) => {
    const text = normalize($(el).text())
    $(el).text(text && text !== title ? '\n## ' + text + '\n' : '')
  })
  content.find('br').replaceWith('\n')
  content.find('li').prepend('\n- ')
  content.find('p,li,ul,ol').after('\n')
  const text = content.text().split('\n').map(normalize).filter(Boolean).join('\n')
  return {
    source: 'tfc-guide',
    game: 'tfc',
    key,
    title,
    text,
    images,
    revision,
    url,
    mcVersion: version?.[1],
    modVersion: version?.[2],
  }
}

function readGit(repo: string, args: string[], input?: string) {
  return execFileSync('git', ['-c', 'safe.directory=' + repo, '-C', repo, ...args], {
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

function resolveRevision(repo: string, ref: string): string | undefined {
  if (!existsSync(join(repo, '.git'))) return
  try {
    return readGit(repo, ['rev-parse', '--verify', ref]).toString().trim()
  } catch {
    return
  }
}

// Keep the original checkout untouched. The published branch includes copies
// of the legacy guides too, so select ONLY top-level English articles and art.
function readPublished(repo: string, revision: string) {
  const paths = readGit(repo, ['ls-tree', '-r', '--name-only', revision, '--', 'en_us', '_images'])
    .toString()
    .split('\n')
    .filter((p) => articlePath.test(p) || imagePath.test(p))
  const batch = paths.map((p) => revision + ':' + p + '\n').join('')
  const buffer = readGit(repo, ['cat-file', '--batch'], batch)
  const files = new Map<string, Buffer>()
  let offset = 0
  for (const path of paths) {
    const end = buffer.indexOf(10, offset)
    const size = buffer
      .subarray(offset, end)
      .toString()
      .match(/ blob (\d+)$/)?.[1]
    if (!size) throw new Error('Missing published TFC file ' + path)
    files.set(path, buffer.subarray(end + 1, end + 1 + Number(size)))
    offset = end + 2 + Number(size)
  }
  return files
}

export async function importGuides(ctx: ImportContext): Promise<void> {
  const repo = join(ctx.data, 'Field-Guide')
  const head = resolveRevision(repo, 'HEAD')
  for (const version of ['18', '20']) {
    const root = join(repo, 'assets', 'versions', version)
    if (!existsSync(root)) {
      ctx.log('Missing TFC guide at ' + root)
      continue
    }
    const files = readdirSync(root, { encoding: 'utf8', recursive: true })
      .filter((f) => articlePath.test(f))
      .sort()
    for (const file of files) {
      const html = readFileSync(join(root, file), 'utf8')
      ctx.add(
        tfcArticle(version + '/' + file, html, head, (asset) =>
          existsSync(join(root, asset)) ? { path: join(root, asset) } : undefined,
        ),
      )
    }
    ctx.log('TFC 1.' + version + ' guide – ' + files.length + ' articles')
  }
  const published =
    resolveRevision(repo, 'refs/remotes/origin/gh-pages') ?? resolveRevision(repo, 'refs/heads/gh-pages')
  if (published) {
    const files = readPublished(repo, published)
    const articles = [...files.keys()].filter((file) => articlePath.test(file))
    for (const file of articles) {
      ctx.add(
        tfcArticle(file, files.get(file)!.toString(), published, (asset) =>
          files.has(asset) ? { bytes: files.get(asset) } : undefined,
        ),
      )
    }
    ctx.log('Published TFC guide – ' + articles.length + ' articles')
  } else {
    ctx.log('The published TFC guide is unavailable. The local repository has no gh-pages branch.')
  }
  importModern(ctx)
}

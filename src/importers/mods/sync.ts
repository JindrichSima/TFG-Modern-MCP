import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import sharp from 'sharp'
import { hash, pool } from '../../knowledge/cache'
import type { ImportContext, SourceDocument, SourceImage } from '../types'
import { PACK } from '../guides'
import type { Feed, Page, Reader } from './shared'
import { downloader, save } from './download'
import { feeds } from './catalog'

type CachedImage = { hash: string; caption?: string; url?: string }
type CachedPage = Omit<Page, 'images'> & { images: CachedImage[] }
interface Snapshot {
  revision: string
  skippedImages: number
  pages: CachedPage[]
}
export type FeedStatus = {
  id: string
  mod: string
  category: string
  state: 'ready' | 'cached' | 'missing'
  documents: number
  images: number
  version?: string
  mcVersion?: string
  versionVerified: boolean
  skippedImages: number
  error?: string
}

const rootOf = (ctx: ImportContext) => join(ctx.storage, 'mods', PACK)
const feedId = (feed: Feed) => feed.id || feed.mod
const asset = (root: string, id: string) => join(root, 'assets', id)

async function picture(root: string, io: Reader, item: SourceImage): Promise<CachedImage | undefined> {
  let data = item.bytes
  if (!data && item.path && io.root) {
    const file = realpathSync(item.path)
    if (!file.startsWith(realpathSync(io.root) + sep)) return
    data = readFileSync(file)
  }
  if (!data || data.length > 6 * 1024 ** 2) return
  const { width, height, format } = await sharp(data, { limitInputPixels: 32_000_000 }).metadata()
  if (
    !['png', 'gif', 'jpeg', 'webp'].includes(format) ||
    !width ||
    !height ||
    Math.min(width, height) < 70 ||
    width * height < 15000
  )
    return
  const id = hash(data)
  const path = asset(root, id)
  if (!existsSync(path) || hash(readFileSync(path)) !== id) save(path, data)
  return { hash: id, caption: item.caption, url: item.url }
}

async function refresh(
  ctx: ImportContext,
  feed: Feed,
  get: ReturnType<typeof downloader>,
  status: FeedStatus,
): Promise<Snapshot> {
  const root = rootOf(ctx)
  const repo = feed.repo ? join(ctx.data, 'mods', feed.repo) : ''
  const log = (msg: string) => ctx.log(feedId(feed) + ' ' + msg)
  const unavailable = new Set<string>()
  const io: Reader = {
    root: repo,
    revision: repo
      ? execFileSync('git', ['-c', 'safe.directory=' + repo, '-C', repo, 'rev-parse', 'HEAD'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
      : '',
    get,
    text: async (url) => (await get(url, 4 * 1024 ** 2)).toString('utf8'),
    image: async (url, caption) => {
      if (unavailable.has(url)) return
      if (/\.(?:svg|mp4)(?:[?#]|$)|\/(?:icons?|badges?|avatars?)\//i.test(url)) return
      try {
        let bytes = await get(url, 10 * 1024 ** 2, true)
        if (bytes.length > 6 * 1024 ** 2) {
          bytes = await sharp(bytes, { limitInputPixels: 32_000_000 })
            .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
            .png()
            .toBuffer()
        }
        return { bytes, url, caption }
      } catch (error) {
        unavailable.add(url)
        status.skippedImages++
        log('Image skipped: ' + String(error))
        return
      }
    },
    log,
  }
  const pages: CachedPage[] = []
  const seen = new Set<string>()
  for (const entry of await feed.load(io)) {
    if (!entry.title.trim() || !entry.text.trim()) continue
    if (!entry.key || seen.has(entry.key) || !entry.url.startsWith('https://'))
      throw new Error('Invalid page ' + entry.key)
    seen.add(entry.key)
    const images: CachedImage[] = []
    for (const item of entry.images || []) {
      try {
        const saved = await picture(root, io, item)
        if (saved) images.push(saved)
      } catch {
        status.skippedImages++
        log('Invalid illustration in ' + entry.key)
      }
    }
    pages.push({ ...entry, images })
  }
  if (!pages.length) throw new Error('No player guides found')
  return { revision: io.revision || hash(JSON.stringify(pages)), skippedImages: status.skippedImages, pages }
}

function restore(path: string, root: string) {
  const copy: Snapshot = JSON.parse(readFileSync(path, 'utf8'))
  if (!copy.revision || !copy.pages?.length) throw new Error('Invalid saved guide')
  for (const page of copy.pages) {
    if (!page.key || !page.text.trim() || !page.title.trim()) throw new Error('Invalid saved entry')
    for (const image of page.images) {
      if (!/^[a-f0-9]{64}$/.test(image.hash) || hash(readFileSync(asset(root, image.hash))) !== image.hash)
        throw new Error('Damaged illustration')
    }
  }
  return copy
}

// Process the curated catalogue in stable order, regardless of network timing.
// Last-known-good snapshots are separate per feed, so one outage cannot erase
// unrelated books or replace a working wiki with a partially fetched page set.
export async function importMods(
  ctx: ImportContext,
  sync: boolean,
  existing: SourceDocument[],
  catalogue = feeds,
) {
  const root = rootOf(ctx)
  const get = downloader(root)
  const snapshots = new Map<string, Snapshot>()
  const statuses = new Map<string, FeedStatus>()
  await pool(
    catalogue,
    async (feed) => {
      const id = feedId(feed)
      const path = join(root, 'feeds', id + '.json')
      const status: FeedStatus = {
        id,
        mod: feed.mod,
        category: feed.category,
        state: 'missing',
        documents: 0,
        images: 0,
        version: feed.version,
        mcVersion: feed.mcVersion,
        versionVerified: !!feed.version,
        skippedImages: 0,
      }
      statuses.set(id, status)
      if (sync) {
        try {
          const result = await refresh(ctx, feed, get, status)
          save(path, JSON.stringify(result))
          snapshots.set(id, result)
          status.state = 'ready'
          ctx.log(id + ' ' + result.pages.length + ' pages')
          return
        } catch (e) {
          status.error = 'Refresh failed'
          ctx.log(id + ': ' + String(e))
        }
      }
      if (existsSync(path)) {
        try {
          const previous = restore(path, root)
          snapshots.set(id, previous)
          status.skippedImages = previous.skippedImages ?? 0
          status.state = sync ? 'cached' : 'ready'
        } catch {
          status.error = 'Invalid local copy'
        }
      }
      if (status.state === 'missing') ctx.log(id + ': run init.sh and sync to get the player guide')
    },
    4,
  )
  // Dedupe whole articles, plus complete TFC paragraphs already covered by
  // the pack. A wrapped sentence or a line of Lua must never be split here.
  const articles = new Set<string>()
  const primary = new Set<string>()
  const normalize = (text: string) => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  for (const page of existing) {
    if (page.mcVersion !== '1.20.1' || (page.kind && page.kind !== 'article')) continue
    articles.add(normalize(page.text))
    if (page.source === 'tfg-guide' || page.source === 'wiki') {
      for (const part of page.text.split(/\n{2,}/)) if (part.length >= 80) primary.add(normalize(part))
    }
  }
  for (const feed of [...catalogue].sort((a, b) => Number(!!b.version) - Number(!!a.version))) {
    const id = feedId(feed)
    const snapshot = snapshots.get(id)
    if (!snapshot) continue
    const status = statuses.get(id)!
    const images = new Set<string>()
    for (const page of snapshot.pages) {
      const article = normalize(page.text)
      if (articles.has(article) && !page.images.length) continue
      articles.add(article)
      const text =
        feed.category !== 'tfc'
          ? page.text
          : page.text
              .split(/\n{2,}/)
              .filter((para) => !primary.has(normalize(para)))
              .join('\n\n')
              .trim()
      if (!text && !page.images.length) continue
      const versionVerified = !!feed.version
      ctx.add({
        source: 'mod-wiki',
        key: id + '/' + page.key,
        category: feed.category,
        mod: feed.mod,
        title: feed.name + ' — ' + page.title,
        text: text || page.title,
        url: page.url,
        game: feed.category === 'tfc' ? 'both' : 'tfg',
        mcVersion: feed.mcVersion,
        modVersion: feed.version,
        revision: snapshot.revision,
        versionVerified,
        sourcePriority: versionVerified ? 'supplementary' : 'unverified',
        images: page.images.map((img) => {
          images.add(img.hash)
          return { path: asset(root, img.hash), caption: img.caption || page.title, url: img.url || page.url }
        }),
      })
      status.documents++
    }
    status.images = images.size
  }
  return [...statuses.values()]
}

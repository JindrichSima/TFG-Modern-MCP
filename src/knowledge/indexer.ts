import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, renameSync, rmSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Cache, pool, hash } from './cache'
import { type Metadata, type Hit, metadata, chunk, idForText } from './documents'
import { embeddingModel, visionModel, configured, dimensions } from '../ai/api'
import { type ImportContext, type SourceDocument } from '../importers/types'
import { importGuides, syncModern } from '../importers/guides'
import { importMods, type FeedStatus } from '../importers/mods/sync'
import { importSources } from '../importers/sources'
import { getGuides, closeWorkers } from '../outcrop'

type Page = { meta: Metadata; text: string; record?: unknown }
export const storagePath = () => resolve(process.env.STORAGE_DIR || 'storage')
const roots = {
  wiki: 'Wiki',
  notenoughmail: 'notenoughmail.github.io',
  'tfc-guide': 'Field-Guide',
  'tfg-guide': 'Field-Guide-Modern',
  outcrop: 'outcropmap',
}

function getRevision(dir: string) {
  try {
    return execFileSync('git', ['-c', 'safe.directory=' + dir, '-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}

export async function publish(
  ctx: ImportContext,
  docs: SourceDocument[],
  cache: Cache,
  feeds: FeedStatus[] = [],
) {
  const { storage, log } = ctx
  const revisions = new Map(
    Object.entries(roots).map(([id, path]) => [id, getRevision(join(ctx.data, path))]),
  )
  const pages = new Map<string, Page>(),
    assets = new Map<string, Uint8Array>()
  const texts = new Map<string, string>(),
    hits: Hit[] = []
  const links: Hit[] = []
  const paths = new Map<string, string>()
  let missing = 0
  for (const doc of docs) {
    const meta = metadata(doc)
    meta.revision ||= revisions.get(meta.source)
    const id = meta.id
    if (pages.has(id)) throw new Error('Duplicate source key ' + doc.source + '/' + doc.key)
    pages.set(id, { meta, text: doc.text, record: doc.record })
    let cursor = 0
    for (const part of chunk(doc.text)) {
      // The next occurrence matters when several sections use the same text.
      let original = part.text
      let position = doc.text.indexOf(original, cursor)
      if (position < 0 && original.startsWith('|')) {
        original = original.slice(original.indexOf('\n') + 1)
        position = doc.text.indexOf(original, cursor)
      }
      if (position < 0) position = cursor
      cursor = position + original.length
      const input = [doc.title, doc.recordId, part.section, part.text].filter(Boolean).join('\n')
      const key = idForText(input)
      texts.set(key, input)
      hits.push({ doc: id, ...part, position, vector: key })
    }
    const seen = new Set<string>()
    for (const img of doc.images || []) {
      let key = img.path && paths.get(img.path)
      if (!key) {
        try {
          const bytes = img.bytes || readFileSync(img.path!)
          key = hash(bytes)
          if (img.path) paths.set(img.path, key)
          assets.set(key, bytes)
        } catch {
          missing++
          continue
        }
      }
      if (seen.has(key)) continue
      seen.add(key)
      links.push({ doc: id, section: img.url || '', text: img.caption || '', image: key, vector: key })
    }
  }
  if (!pages.size) throw new Error('Cannot publish an empty index.')
  log(
    `${pages.size} documents, ${hits.length} passages, ${assets.size} unique images, ${missing} missing image references`,
  )
  const captions = new Map<string, string>()
  let completed = 0
  await pool([...assets], async ([key, bytes]) => {
    const caption = await cache.picture(bytes)
    if (caption) captions.set(key, caption)
    if (++completed % 200 === 0 || completed === assets.size)
      log(`Images processed ${completed}/${assets.size}`)
  })
  for (const link of links) {
    const caption = captions.get(link.image!)
    link.text = [link.text, caption ? '[AI] ' + caption : ''].filter(Boolean).join('\n')
    hits.push(link)
  }
  await cache.texts(texts, log)

  const stats = {
    created: new Date().toISOString(),
    documents: pages.size,
    passages: hits.length - links.length,
    images: assets.size,
    visionCaptions: captions.size,
    missingImages: missing,
    embeddingModel,
    visionModel,
    dimensions,
    modFeeds: feeds,
    sources: [...new Set([...Object.keys(roots), ...docs.map((doc) => doc.source)])].map((source) => {
      const list = [...pages.values()].filter((p) => p.meta.source === source)
      const unique = (k: keyof Metadata) => [...new Set(list.map((p) => p.meta[k]).filter(Boolean))].sort()
      return {
        source,
        documents: list.length,
        mcVersions: unique('mcVersion'),
        modVersions: unique('modVersion'),
        revisions: unique('revision'),
      }
    }),
    kinds: [...new Set([...pages.values()].map((p) => p.meta.kind))].sort(),
  }

  const next = join(storage, 'knowledge.next.sqlite')
  rmSync(next, { force: true })
  const db = new DatabaseSync(next)
  try {
    db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; BEGIN;
      CREATE TABLE info (value TEXT);
      CREATE TABLE docs(id TEXT PRIMARY KEY, meta TEXT NOT NULL, body TEXT NOT NULL, record TEXT);
      CREATE TABLE assets(id TEXT PRIMARY KEY, bytes BLOB NOT NULL);
      CREATE TABLE vectors(id TEXT PRIMARY KEY, vec BLOB NOT NULL);
      CREATE TABLE hits(doc TEXT NOT NULL, section TEXT, text TEXT, vector TEXT NOT NULL, image TEXT, position INTEGER);
      CREATE VIRTUAL TABLE search USING fts5(title, body, ids, tokenize='unicode61 remove_diacritics 2');`)
    db.prepare('INSERT INTO info VALUES (?)').run(JSON.stringify(stats))
    const page = db.prepare('INSERT INTO docs VALUES(?,?,?,?)')
    for (const [id, p] of pages)
      page.run(id, JSON.stringify(p.meta), p.text, JSON.stringify(p.record) ?? null)
    const asset = db.prepare('INSERT INTO assets VALUES(?,?)')
    for (const [id, bytes] of assets) asset.run(id, bytes)
    const vector = db.prepare('INSERT INTO vectors VALUES(?,?)')
    for (const key of [...assets.keys(), ...texts.keys()]) vector.run(key, cache.get(key)!)
    const hit = db.prepare('INSERT INTO hits VALUES(?,?,?,?,?,?)')
    const fts = db.prepare('INSERT INTO search(rowid,title,body,ids) VALUES(?,?,?,?)')
    for (const h of hits) {
      const meta = pages.get(h.doc)!.meta
      const { lastInsertRowid } = hit.run(
        h.doc,
        h.section,
        h.text,
        h.vector,
        h.image ?? null,
        h.position ?? null,
      )
      fts.run(lastInsertRowid, meta.title + (h.image ? '' : ' ' + h.section), h.text, meta.recordId || '')
    }
    db.exec('CREATE INDEX byDoc ON hits(doc); COMMIT;')
    if (db.prepare('pragma quick_check').get()?.quick_check !== 'ok')
      throw new Error('Index integrity check failed.')
  } finally {
    db.close()
  }
  renameSync(next, join(storage, 'knowledge.sqlite'))
  log('Published the new index. ' + JSON.stringify(stats))
  return stats
}

export async function index(sync = false) {
  if (!configured()) throw new Error('Set AI_URL and AI_KEY before indexing.')
  const storage = storagePath()
  mkdirSync(storage, { recursive: true })
  const locker = new DatabaseSync(join(storage, 'index-lock.sqlite'))
  const docs: SourceDocument[] = []
  const ctx: ImportContext = {
    storage,
    data: resolve(process.env.DATA_DIR || 'Data'),
    log: (msg) => console.error(msg),
    add: (doc) => docs.push(doc),
  }
  let cache: Cache | undefined
  try {
    locker.exec('BEGIN EXCLUSIVE')
    cache = new Cache(storage)
    if (sync) await syncModern(ctx)
    await importGuides(ctx)
    const countModern = docs.filter((doc) => doc.source === 'tfg-guide').length
    if (countModern && countModern !== 96)
      throw new Error('The TFG guide is incomplete. Run sync to refresh it.')
    await importSources(ctx, await getGuides())
    for (const source of Object.keys(roots)) {
      if (!docs.some((d) => d.source === source)) {
        if (source === 'tfg-guide' && !sync && !existsSync(join(storage, 'knowledge.sqlite'))) {
          ctx.log('The TFG guide is missing. Run sync to download it.')
        } else throw new Error('Source unavailable: ' + source + '. Check the Data directory and run sync.')
      }
    }
    const feeds = await importMods(ctx, sync, docs)
    const previous = join(storage, 'knowledge.sqlite')
    if (existsSync(previous) && feeds.some((f) => f.state === 'missing')) {
      const current = new DatabaseSync(previous, { readOnly: true })
      try {
        const info = JSON.parse(String(current.prepare('select value from info').get()?.value))
        for (const feed of feeds) {
          if (
            feed.state === 'missing' &&
            info.modFeeds?.some((old: FeedStatus) => old.id === feed.id && old.documents)
          )
            throw new Error(
              'Missing local guide ' + feed.id + '. Run sync before replacing the current index.',
            )
        }
      } finally {
        current.close()
      }
    }
    return await publish(ctx, docs, cache, feeds)
  } finally {
    await closeWorkers()
    cache?.close()
    locker.close()
  }
}

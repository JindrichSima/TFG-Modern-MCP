import { analyzeQuery, fold, type Query } from './terms'
import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { dimensions, embeddingModel, configured, embed, describe, preparePicture } from '../ai/api'
import { hash } from './cache'
import type { Metadata } from './documents'

export interface Filters {
  game?: 'tfc' | 'tfg'
  source?: string
  mod?: string
  category?: string
  mc_version?: string
  mod_version?: string
  kind?: string
  dimension?: string
  limit?: number
}
type Row = { rowid: number; doc: string; section: string; text: string; vector: string; image?: string }
type Candidate = { rowid: number; doc: string; vector: string; image?: string; section: string }
type Match = { ref: Candidate; score: number }

function accepts(m: Metadata, f: Filters) {
  return (
    (!f.game || f.game === m.game || m.game === 'both') &&
    (!f.source || f.source === m.source) &&
    (!f.mod || f.mod === m.mod) &&
    (!f.category || f.category === m.category) &&
    (!f.mc_version || f.mc_version === m.mcVersion) &&
    (!f.mod_version || f.mod_version === m.modVersion) &&
    (!f.kind || f.kind === m.kind) &&
    (!f.dimension || f.dimension === m.dimension)
  )
}

function boost(doc: Metadata, query: Query, row: Row, mode: string, filters: Filters) {
  if (doc.kind === 'verification' && !filters.kind) return 0.12
  if (!query.keywords.length || mode === 'data') return 1
  const isImage = mode === 'images'
  const isArticle = doc.kind === 'article'
  const heading = fold(
    isArticle ? doc.title + ' ' + (isImage ? row.text.slice(0, 200) : row.section) : doc.recordId || '',
  )
  const words = new Set(heading.split(/[^a-z0-9]+/))
  const matched = query.keywords.filter((k) => words.has(k) || words.has(k + 's')).length
  const coverage = matched / query.keywords.length
  const key = query.keywords.join(' ')
  let weight = 1 + coverage ** 2 * (isImage ? 1.65 : 1)
  if (
    [
      doc.title,
      doc.mod ? doc.title.split(' — ').at(-1)! : '',
      isImage ? '' : row.section.split(' › ').at(-1) || '',
    ].some((h) => [key, key + 's'].includes(fold(h)))
  )
    weight *= 1.6
  if (
    query.keywords.length >= 2 &&
    fold(row.text)
      .replace(/[^a-z0-9]+/g, ' ')
      .includes(key)
  )
    weight *= 1.6
  if (query.making && /(?:make |craft |→ )/i.test(row.text) && isArticle) weight *= 1.25
  if (query.making && isArticle && query.keywords.length && fold(row.text).includes('make the ' + key))
    weight *= 1.65
  if (!filters.kind && !isImage) {
    if (isArticle) weight *= 1.35
    if (doc.kind === 'recipe') {
      if (query.location) weight *= 0.16
      else if (coverage === 1 && query.keywords.length >= 2) {
        if (heading.startsWith(key.replaceAll(' ', '_'))) weight *= 1.55
      } else weight *= 0.44
    }
    if (query.location && doc.kind === 'vein') weight *= 1.22
    if (doc.source === 'notenoughmail' || doc.key.includes('/developer/'))
      weight *= query.technical ? 1.7 : 0.68
  }
  return weight
}

function dot(a: Float32Array, b: Float32Array) {
  let total = 0
  for (let i = 0; i < dimensions; i++) total += a[i] * b[i]
  return total
}

export class Snapshot {
  db: DatabaseSync
  info: any
  docs = new Map<string, Metadata>()
  records = new Map<string, string[]>()
  refs: Candidate[]
  vectors = new Map<string, Float32Array>()
  constructor(path: string) {
    this.db = new DatabaseSync(path, { readOnly: true })
    this.info = JSON.parse(this.db.prepare('select value from info').get()!.value as string)
    for (const row of this.db.prepare('select meta,record from docs').iterate()) {
      const m: Metadata = JSON.parse(String(row.meta))
      m.sourcePriority ??= 'primary'
      this.docs.set(m.id, m)
      if (row.record && m.recordId) {
        const r = JSON.parse(String(row.record))
        this.records.set(
          m.id,
          [m.recordId, r?.recipeId, r?.id, r?.result?.item, r?.ore, r?.biome]
            .filter((t) => typeof t === 'string')
            .map((t) => t.toLowerCase()),
        )
      }
    }
    this.refs = this.db
      .prepare('select rowid,doc,vector,image,section from hits order by rowid')
      .all() as unknown as Candidate[]
    this.db.exec('PRAGMA query_only=ON')
  }

  loadVectors() {
    if (this.vectors.size) return
    for (const row of this.db.prepare('select id,vec from vectors').iterate()) {
      const bytes = row.vec as Uint8Array
      this.vectors.set(String(row.id), new Float32Array(bytes.buffer, bytes.byteOffset, dimensions))
    }
  }

  rank(
    query: string,
    filters: Filters,
    mode: 'text' | 'images' | 'data',
    vectors: Float32Array[],
    exactImage?: string,
  ) {
    const matches = new Map<number, Match>()
    const exactDocs = new Set<string>()
    const picturedDocs = new Set(
      exactImage && mode === 'text' ? this.refs.filter((r) => r.image === exactImage).map((r) => r.doc) : [],
    )
    const valid = (r: Candidate) => {
      if ((mode === 'images') !== !!r.image) return false
      if (mode === 'data' && !this.records.has(r.doc)) return false
      const m = this.docs.get(r.doc)!
      if (m.game === 'both' && filters.game) {
        if (filters.game === 'tfc' && r.section.endsWith('Kaolin in TerraFirmaGreg')) return false
        if (
          filters.game === 'tfg' &&
          (r.section.endsWith('The rules of every TerraFirmaCraft item') || m.key === 'guides/rock-layers')
        )
          return false
      }
      return accepts(m, filters)
    }
    // Fuse independent BM25, text and optional image ranks. Scores only
    // order candidates, they are not probabilities of correct answers.
    const add = (ref: Candidate, score: number) => {
      const m = matches.get(ref.rowid)
      if (m) m.score += score
      else matches.set(ref.rowid, { ref, score })
    }
    const normalized = query.toLowerCase().trim().replace(/\s+/g, '_')
    const intent = analyzeQuery(query)
    const literal = intent.expression
    if (literal) {
      let rank = 0
      const stmt = this.db.prepare(
        'select rowid from search where search match ? order by bm25(search,4,1,8)',
      )
      for (const row of stmt.iterate(literal)) {
        const ref = this.refs[Number(row.rowid) - 1]
        if (!valid(ref)) continue
        add(ref, 1.15 / (24 + rank++))
        if (rank >= 1500) break
      }
    }
    if (vectors.length) this.loadVectors()
    const scored = vectors.map(() => [] as { ref: Candidate; value: number }[])
    const cache = new Map<string, number[]>()
    for (const r of this.refs) {
      if (!valid(r)) continue
      if (exactImage && r.image === exactImage) add(r, 10)
      if (picturedDocs.has(r.doc)) add(r, 0.3)
      if (normalized && this.records.get(r.doc)?.includes(normalized)) {
        const meta = this.docs.get(r.doc)!
        if (meta.kind !== 'verification' || filters.kind) {
          if (mode === 'data') exactDocs.add(r.doc)
          if (mode === 'data' || normalized.includes(':') || normalized.includes('_')) add(r, 1)
        }
      }
      if (!vectors.length) continue
      let values = cache.get(r.vector)
      if (!values) {
        const v = this.vectors.get(r.vector)!
        values = vectors.map((q) => dot(v, q))
        cache.set(r.vector, values)
      }
      values.forEach((value, i) => scored[i].push({ ref: r, value }))
    }
    for (const scores of scored) {
      scores.sort((a, b) => b.value - a.value)
      scores.slice(0, 150).forEach(({ ref }, i) => add(ref, 1 / (24 + i)))
    }
    const fetch = this.db.prepare('select rowid,* from hits where rowid=?')
    const ordered = [...matches.values()].filter((m) => !exactDocs.size || exactDocs.has(m.ref.doc))
    // If the pack documents that exact topic, keep its best matching passage
    // ahead of the generic instructions, even for an especially short wiki page.
    const pack = new Map<string, Match>()
    const topics = new Map<Match, string[]>()
    for (const m of ordered) {
      const row = fetch.get(m.ref.rowid) as unknown as Row
      const meta = this.docs.get(row.doc)!
      const priority =
        meta.sourcePriority === 'supplementary' ? 0.7 : meta.sourcePriority === 'unverified' ? 0.4 : 1
      m.score *= boost(meta, intent, row, mode, filters) * priority
      if (mode === 'data' || filters.mod || filters.category || filters.source || !intent.keywords.length)
        continue
      const keys = [meta.title.split(' — ').at(-1)!, ...row.section.split(' › ')]
        .map((h) =>
          fold(h)
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
            .replace(/^(?:a|an|the) /, ''),
        )
        .filter((h) => intent.keywords.some((k) => h.split(' ').includes(k)))
      if (
        normalized.includes(':') &&
        (row.text.toLowerCase().includes(normalized) || this.records.get(row.doc)?.includes(normalized))
      )
        keys.push(normalized)
      if (meta.source === 'mod-wiki') topics.set(m, keys)
      else if (
        meta.game === 'tfg' &&
        (meta.source === 'wiki' || meta.source === 'tfg-guide' || meta.source === 'outcrop')
      ) {
        for (const key of keys) if ((pack.get(key)?.score ?? 0) < m.score) pack.set(key, m)
      }
    }
    for (const [m, keys] of topics) {
      if (exactImage && m.ref.image === exactImage) continue
      for (const key of keys) {
        const primary = pack.get(key)
        if (primary && primary.score <= m.score) primary.score = m.score + 1e-8
      }
    }
    ordered.sort((a, b) => b.score - a.score)
    const results: any[] = [],
      used = new Set<string>()
    const getRecord = this.db.prepare('select record from docs where id=?')
    for (const { ref } of ordered) {
      const id = ref.image || ref.doc
      if (used.has(id)) continue
      used.add(id)
      const row = fetch.get(ref.rowid) as unknown as Row
      const meta = this.docs.get(row.doc)!
      if (mode === 'data') {
        const record = String(getRecord.get(row.doc)?.record)
        results.push({
          ...meta,
          summary: row.text.slice(0, 850),
          ...(record.length < 12000
            ? { record: JSON.parse(record) }
            : { recordLength: record.length, readWith: 'read_document' }),
        })
      } else if (row.image)
        results.push({ ...meta, imageId: row.image, caption: row.text, imageUrl: row.section || undefined })
      else results.push({ ...meta, section: row.section, excerpt: row.text, passage: row.rowid })
      if (results.length >= (filters.limit || 6)) break
    }
    return results
  }

  read(id: string, offset = 0, length = 6000, passage?: number, raw = false) {
    const meta = this.docs.get(id)
    if (!meta) throw new Error('Unknown document ID.')
    const doc = this.db.prepare('select body,record from docs where id=?').get(id)!
    if (raw && !doc.record) throw new Error('This document has no structured data.')
    const content = String(raw ? doc.record : doc.body)
    if (passage !== undefined) {
      const row = this.db
        .prepare('select position from hits where doc=? and rowid=? and image is null')
        .get(id, passage)
      if (!row || raw) throw new Error('The passage does not belong to this document.')
      offset = Math.max(0, Number(row.position) - Math.min(350, Math.floor(length / 4)))
    }
    const images = this.db
      .prepare(
        'select image as imageId,substr(text,1,200) as caption from hits where doc=? and image is not null',
      )
      .all(id)
    return {
      ...meta,
      offset,
      totalLength: content.length,
      text: content.slice(offset, offset + length),
      nextOffset: offset + length < content.length ? offset + length : null,
      images,
    }
  }

  image(id: string) {
    const bytes = this.db.prepare('select bytes from assets where id=?').get(id)?.bytes as
      Uint8Array | undefined
    if (!bytes) throw new Error('Unknown image ID.')
    const sources = this.db
      .prepare('select doc,section,text from hits where image=? limit 12')
      .all(id)
      .map((row) => ({ ...this.docs.get(String(row.doc)), imageUrl: row.section, caption: row.text }))
    return { bytes, sources }
  }
}

export class Library {
  private snapshot?: Snapshot
  private ino?: number
  private path: string
  constructor(storage: string) {
    this.path = join(storage, 'knowledge.sqlite')
  }
  current() {
    const file = statSync(this.path, { throwIfNoEntry: false })
    if (!file) throw new Error('The index is missing. Run docker compose run --rm indexer sync.')
    if (!this.snapshot || this.ino !== file.ino) {
      const next = new Snapshot(this.path)
      this.snapshot?.db.close()
      this.ino = file.ino
      this.snapshot = next
    }
    return this.snapshot
  }
  status() {
    const info = statSync(this.path, { throwIfNoEntry: false }) ? this.current().info : null
    return {
      ready: !!info,
      index: info,
      aiConfigured: configured(),
      embeddingCompatible: info?.embeddingModel === embeddingModel,
      mapProfiles: {
        'tfc-1.20': ['overworld'],
        tfg: ['overworld', 'nether', 'moon', 'mars', 'venus', 'glacio'],
      },
      mapVersions: { 'tfc-1.20': 'TFC 1.20.x', tfg: 'TFG 0.13.8 (Core 0.9.21)' },
      ...(!info ? { setup: 'docker compose run --rm indexer sync' } : {}),
    }
  }
  close() {
    this.snapshot?.db.close()
    this.snapshot = undefined
  }

  async search(
    query: string,
    filters: Filters,
    mode: 'text' | 'data' | 'images' | 'screenshot',
    picture?: Uint8Array,
  ) {
    const warnings: string[] = []
    const vectors: Float32Array[] = []
    let caption = ''
    const compatible = this.current().info.embeddingModel === embeddingModel
    const visual = picture
      ? (
          await preparePicture(picture).catch(() => {
            throw new Error('Invalid or damaged image. The limit is 32 megapixels.')
          })
        ).thumbnail
      : undefined
    const exact = picture ? hash(picture) : undefined
    if (mode !== 'data' && compatible && configured()) {
      const jobs: Promise<void>[] = []
      const descriptionUnavailable = 'The image description is unavailable.'
      if (visual) {
        jobs.push(
          embed(visual)
            .then((v) => {
              vectors.push(v[0])
            })
            .catch(() => {
              warnings.push('The image embedding is unavailable.')
            }),
        )
        jobs.push(
          describe(visual)
            .then((c) => {
              caption = c
            })
            .catch(() => {
              warnings.push(descriptionUnavailable)
            }),
        )
      }
      await Promise.all(jobs)
      if (visual && !caption && !warnings.includes(descriptionUnavailable))
        warnings.push('The model returned no readable image description.')
      const text = [query, caption].filter(Boolean).join(' ')
      if (text) {
        try {
          vectors.push((await embed([text]))[0])
        } catch {
          warnings.push('The text embedding is unavailable.')
        }
      }
    } else if (mode !== 'data')
      warnings.push(
        'No compatible AI API is available. Only full-text search and exact file matching are available.',
      )
    const index = this.current()
    const input = [query, caption].filter(Boolean).join(' ')
    const effective = { ...filters }
    const mentionTFC = /\b(?:tfc|terrafirmacraft)\b/i.test(query)
    const mentionTFG = /\b(?:tfg|terrafirmagreg)\b/i.test(query)
    if (!filters.game && mode !== 'data' && mentionTFC !== mentionTFG && !/[:/]/.test(query))
      effective.game = mentionTFC ? 'tfc' : 'tfg'
    const results = index.rank(input, effective, mode === 'screenshot' ? 'text' : mode, vectors, exact)
    const images = mode === 'screenshot' ? index.rank(input, effective, 'images', vectors, exact) : undefined
    return { results, images, recognized: caption || undefined, warnings }
  }
}

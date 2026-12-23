import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { embed, describe, preparePicture, embeddingModel, visionModel } from '../ai/api'

export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export const vectorKey = (key: string) => embeddingModel + ':' + key
export const concurrency = Math.min(12, Math.max(1, Number(process.env.INDEX_CONCURRENCY) || 4))

export async function pool<T>(inputs: T[], run: (input: T) => Promise<void>, count = concurrency) {
  const todo = inputs.values()
  let failed: unknown
  await Promise.all(
    Array.from({ length: count }, async () => {
      for (const item of todo) {
        if (failed) break
        try {
          await run(item)
        } catch (error) {
          failed = error
          break
        }
      }
    }),
  )
  if (failed) throw failed
}

// Only the indexer opens this file. Cache entries are committed as each request
// finishes, independently of publishing a whole new searchable snapshot.
export class Cache {
  db: DatabaseSync
  constructor(storage: string) {
    this.db = new DatabaseSync(join(storage, 'cache.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS embeddings (key TEXT PRIMARY KEY, vec BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS captions (key TEXT PRIMARY KEY, text TEXT NOT NULL);`)
  }

  get(key: string) {
    return this.db.prepare('select vec from embeddings where key=?').get(vectorKey(key))?.vec as
      Uint8Array | undefined
  }

  put(key: string, v: Float32Array) {
    this.db
      .prepare('insert or replace into embeddings values(?,?)')
      .run(vectorKey(key), new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
  }

  async picture(bytes: Uint8Array) {
    const id = hash(bytes)
    const key = visionModel + ':v1:' + id
    const saved = this.db.prepare('select text from captions where key=?').get(key)
    if (saved && this.get(id)) return String(saved.text)
    const { thumbnail, width, height } = await preparePicture(bytes)
    if (!this.get(id)) this.put(id, (await embed(thumbnail, true))[0])
    let text = ''
    if (width * height >= 220000 && Math.min(width, height) >= 240) {
      try {
        text = await describe(thumbnail, true)
      } catch {
        return ''
      }
      if (!text) return ''
    }
    this.db.prepare('insert or replace into captions values(?,?)').run(key, text)
    return text
  }

  async texts(pending: Map<string, string>, log: (msg: string) => void) {
    const todo = Array.from(pending).filter(([id]) => !this.get(id))
    const batches: (typeof todo)[] = []
    for (let i = 0; i < todo.length; i += 16) batches.push(todo.slice(i, i + 16))
    log(`Text embeddings needed for ${todo.length} of ${pending.size} unique passages`)
    let completed = 0
    const batch = async (rows: typeof todo): Promise<void> => {
      let vectors: Float32Array[]
      try {
        vectors = await embed(
          rows.map((r) => r[1]),
          true,
        )
      } catch (error) {
        if (rows.length === 1 || !/HTTP (400|413|422)/.test(String(error))) throw error
        const n = Math.floor(rows.length / 2)
        await batch(rows.slice(0, n))
        await batch(rows.slice(n))
        return
      }
      for (const [i, v] of vectors.entries()) this.put(rows[i][0], v)
      completed += rows.length
      if (completed % 320 === 0 || completed === todo.length)
        log('Passages processed ' + completed + '/' + todo.length)
    }
    await pool(batches, batch)
  }

  close() {
    this.db.close()
  }
}

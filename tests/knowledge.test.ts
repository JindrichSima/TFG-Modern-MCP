import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ImportContext, SourceDocument } from '../src/importers/types'
import { Cache } from '../src/knowledge/cache'
import { publish } from '../src/knowledge/indexer'
import { Library } from '../src/knowledge/search'
import { readPicture } from '../src/mcp/server'
import { analyzeQuery } from '../src/knowledge/terms'
import czech from '../src/knowledge/cs.json'
import { dimensions } from '../src/ai/api'

test('English questions reduce to search keywords without network access', () => {
  assert.deepEqual(analyzeQuery('How do I make charcoal?').keywords, ['charcoal'])
  assert.deepEqual(analyzeQuery('How do I make a steel pickaxe?').keywords, ['steel', 'pickaxe'])
  assert.deepEqual(analyzeQuery('Where can I find kaolin?').keywords, ['kaolin'])
})

test('offline search maps Czech word stems to English keywords', () => {
  for (const [stem, term] of Object.entries(czech.stems)) {
    assert.deepEqual(analyzeQuery(stem).keywords, [term], stem)
  }
})

test('incremental embedding cache, atomic replacement, offline search and scoped lookup', async (t) => {
  const storage = mkdtempSync(join(tmpdir(), 'tfc-library-'))
  const ctx: ImportContext = { storage, data: storage, add: () => {}, log: () => {} }
  const cache = new Cache(storage)
  const library = new Library(storage)
  const env = { ...process.env }
  t.after(() => {
    library.close()
    cache.close()
    rmSync(storage, { recursive: true, force: true })
    process.env = env
  })
  process.env.AI_URL = 'https://example.invalid/v1/'
  process.env.AI_KEY = 'example'
  let calls = 0
  let offline = false
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls++
    assert.equal(url, 'https://example.invalid/v1/embeddings')
    if (offline) return new Response('Unavailable', { status: 401 })
    const { input } = JSON.parse(opts.body as string)
    const v = new Float32Array(dimensions)
    v[0] = 1
    return Response.json({
      data: input
        .map((_: unknown, index: number) => ({ index, embedding: Buffer.from(v.buffer).toString('base64') }))
        .reverse(),
    })
  })
  const common = {
    source: 'outcrop' as const,
    game: 'tfg' as const,
    mcVersion: '1.20.1',
    url: 'https://example.invalid/doc',
  }
  const docs: SourceDocument[] = [
    { ...common, key: 'a', title: 'Finding kaolin', text: 'Kaolin requires warm, humid regions.' },
    {
      ...common,
      key: 'b',
      title: 'Kaolin',
      text: 'Kaolin clay',
      recordId: 'kaolin',
      kind: 'kaolin',
      record: { min_y: 75 },
    },
    {
      ...common,
      key: 'c',
      title: 'Kaolin sample',
      text: 'Kaolin',
      recordId: 'kaolin',
      kind: 'verification',
      record: { n: 21 },
    },
    { ...common, key: 'd', title: 'Clay', game: 'tfc', text: 'Kaolin is needed to make fire clay.' },
    {
      ...common,
      key: 'e',
      title: 'Minerals',
      text:
        '## Rock\n| Mineral | Level |\n' +
        Array.from({ length: 400 }, (_, n) => '| Mineral' + n + ' | 43 |').join('\n'),
    },
  ]
  assert.equal(library.status().ready, false)
  await publish(ctx, docs, cache)
  const afterFirst = calls
  assert.ok(afterFirst > 0)
  await publish(ctx, docs, cache)
  assert.equal(calls, afterFirst)
  assert.equal(library.status().index.documents, 5)
  const data = await library.search('kaolin', { game: 'tfg' }, 'data')
  assert.equal(data.results.length, 1)
  assert.equal(data.results[0].record.min_y, 75)
  assert.equal(calls, afterFirst)
  const found = await library.search(
    'Where can I find kaolin?',
    { kind: 'article', game: 'tfg', limit: 1 },
    'text',
  )
  assert.equal(found.results[0].key, 'a')
  assert.deepEqual(found.warnings, [])
  const table = (await library.search('mineral300', { game: 'tfg', limit: 1 }, 'text')).results[0]
  assert.equal(table.key, 'e')
  const excerpt = library.current().read(table.id, 0, 3500, table.passage)
  assert.ok(excerpt.offset > 0)
  assert.match(excerpt.text, /Mineral300/)
  assert.throws(() => library.current().read(found.results[0].id, 0, 100, table.passage))
  offline = true
  await assert.rejects(publish(ctx, [{ ...docs[0], text: 'New material' }], cache), /HTTP 401/)
  assert.equal(library.status().index.documents, 5)
  const fallback = await library.search('kaolin', { game: 'tfc' }, 'text')
  assert.equal(fallback.results.length, 1)
  assert.equal(fallback.results[0].key, 'd')
  assert.ok(fallback.warnings.length)
  offline = false
  await publish(ctx, [docs[0]], cache)
  assert.equal(library.status().index.documents, 1)
  assert.equal((await library.search('kaolin', {}, 'data')).results.length, 0)
})

test('file input rejects path traversal, symlinks, ambiguous input and malformed base64', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tfc-screens-'))
  const env = { ...process.env }
  process.env.SCREENSHOTS_DIR = root
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    process.env = env
  })
  const bytes = Buffer.from('fixture')
  writeFileSync(join(root, 'game.png'), bytes)
  symlinkSync('game.png', join(root, 'link.png'))
  assert.deepEqual(await readPicture({ filename: 'game.png' }), bytes)
  assert.deepEqual(await readPicture({ base64: bytes.toString('base64') }), bytes)
  for (const filename of ['../game.png', 'link.png', '.env', '/usr/game.png', 'missing.png'])
    await assert.rejects(readPicture({ filename }))
  await assert.rejects(readPicture({ filename: 'game.png', base64: 'abcd' }))
  await assert.rejects(readPicture({ base64: '????' }))
})

test('vision retries when the provider gives no visible caption', async (t) => {
  const { describe } = await import('../src/ai/api')
  const env = { ...process.env }
  t.after(() => {
    process.env = env
  })
  process.env.AI_URL = 'https://example.invalid'
  process.env.AI_KEY = 'example'
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++
    const content = attempts === 1 ? '' : 'An anvil'
    return Response.json({ choices: [{ message: { content } }] })
  })
  assert.equal(await describe(Buffer.from('fixture')), 'An anvil')
  assert.equal(attempts, 2)
})

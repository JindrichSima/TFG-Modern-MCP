import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import sharp from 'sharp'
import type { ImportContext, SourceDocument } from '../src/importers/types'
import { categories, type Feed } from '../src/importers/mods/shared'
import { feeds } from '../src/importers/mods/catalog'
import { importMods } from '../src/importers/mods/sync'
import { resources } from '../src/importers/mods/releases'
import { downloader } from '../src/importers/mods/download'
import { Cache } from '../src/knowledge/cache'
import { publish } from '../src/knowledge/indexer'
import { Library } from '../src/knowledge/search'
import { dimensions } from '../src/ai/api'
import { analyzeQuery } from '../src/knowledge/terms'

test('the eight player categories have distinct feeds and use the init.sh checkouts', () => {
  assert.deepEqual(new Set(feeds.map((f) => f.category)), new Set(categories))
  assert.equal(new Set(feeds.map((f) => f.id || f.mod)).size, feeds.length)
  const checkouts = readFileSync('src/importers/mods/repos.txt', 'utf8')
    .trim()
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .map((l) => l.split(' ')[0])
  assert.deepEqual(new Set(feeds.flatMap((f) => (f.repo ? [f.repo] : []))), new Set(checkouts))
  assert.deepEqual(
    feeds
      .filter((f) => f.category === 'tfc')
      .map((f) => f.mod)
      .sort(),
    ['sacks-n-such', 'tfc-casting-with-channels', 'water-flasks'],
  )
  assert.deepEqual(analyzeQuery('Electricity in GTCEu').keywords, ['electricity', 'gregtech'])
  assert.deepEqual(analyzeQuery('Autocrafting in Applied Energistics 2').keywords, ['autocrafting', 'ae2'])
})

test('verified archives extract only static English book resources', () => {
  const entry = 'assets/ae2/ae2guide/test.md'
  const bytes = Buffer.from(
    zipSync({
      [entry]: Buffer.from('Example'),
      'assets/test/lang/ru_ru.json': Buffer.from('{}'),
      'assets/test/lang/../../lang/en_us.json': Buffer.from('forbidden'),
      'a.class': Buffer.from('never execute'),
    }),
  )
  const release = { hashes: { sha1: createHash('sha1').update(bytes).digest('hex') }, size: bytes.length }
  assert.deepEqual([...resources(bytes, release).keys()], [entry])
  bytes[0] ^= 1
  assert.throws(() => resources(bytes, release), /lockfile/)
})

test('redirects must stay on approved documentation hosts', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tfc-redirect-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://localhost/secrets'))
  await assert.rejects(downloader(root)('https://github.com/example/wiki/image'), /Unsupported/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('sync keeps a last-good copy, removes icons and repeated articles, preserves code and offline access', async (t) => {
  const storage = mkdtempSync(join(tmpdir(), 'tfc-guides-'))
  t.after(() => rmSync(storage, { recursive: true, force: true }))
  const out: SourceDocument[] = []
  const ctx: ImportContext = { storage, data: storage, add: (doc) => out.push(doc), log: () => {} }
  const picture = (width: number) =>
    sharp({ create: { width, height: width, channels: 3, background: 'blue' } })
      .png()
      .toBuffer()
  const images = [{ bytes: await picture(16) }, { bytes: await picture(320) }]
  const long =
    'local result = peripheral.wrap("left").getItemDetail(slot) -- preserve this entire example for players'
  let requests = 0
  const feed: Feed = {
    mod: 'create',
    category: 'create',
    name: 'Create',
    load() {
      if (++requests > 1) throw new Error('Connection lost')
      return [
        { key: 'example', title: 'Example', text: long + '\n' + long, images, url: 'https://example.org/a' },
        { key: 'duplicate', title: 'Other name', text: long + '\n' + long, url: 'https://example.org/b' },
      ]
    },
  }
  const report = await importMods(ctx, true, [], [feed])
  assert.equal(report[0].state, 'ready')
  assert.equal(report[0].images, 1)
  assert.equal(out.length, 1)
  assert.equal(out[0].text, long + '\n' + long)
  assert.equal(out[0].sourcePriority, 'unverified')
  assert.equal((await importMods(ctx, true, [], [feed]))[0].state, 'cached')
  assert.deepEqual(out[1], out[0])
  await importMods(ctx, false, [], [feed])
  assert.deepEqual(out[2], out[0])
  assert.equal(requests, 2)
})

test('pack overrides win a shared topic, with separate mod and category filters and a usable fallback', async (t) => {
  const storage = mkdtempSync(join(tmpdir(), 'tfc-ranking-'))
  const ctx: ImportContext = { storage, data: storage, log: () => {}, add: () => {} }
  const library = new Library(storage)
  const cache = new Cache(storage)
  t.after(() => {
    library.close()
    cache.close()
    rmSync(storage, { recursive: true, force: true })
  })
  t.mock.method(cache, 'get', () => new Uint8Array(dimensions * 4))
  const common = { game: 'tfg' as const, mcVersion: '1.20.1', url: 'https://example.org/doc' }
  const supplement = {
    ...common,
    source: 'mod-wiki' as const,
    category: 'tfc' as const,
    mod: 'sacks-n-such',
    title: "Sacks 'N Such — The Leather Sack",
    text: 'Leather Sack. Leather Sack. Leather Sack. Sacks.',
    key: 'sack',
    versionVerified: true,
    sourcePriority: 'supplementary' as const,
  }
  await publish(
    ctx,
    [
      supplement,
      {
        ...supplement,
        key: 'old',
        sourcePriority: 'unverified',
        versionVerified: false,
        mcVersion: undefined,
      },
      {
        ...common,
        key: 'pack',
        title: 'Storage',
        source: 'tfg-guide',
        text: '## Leather Sack\nPack rules for storage.',
      },
      {
        ...supplement,
        mod: 'ad-astra',
        category: 'transport',
        key: 'oxygen',
        title: 'Ad Astra — Oxygen Distributor',
        text: 'Oxygen on the Moon.',
      },
    ],
    cache,
  )
  const db = library.current()
  assert.equal(db.rank('Sacks leather sack', { game: 'tfg', limit: 1 }, 'text', [])[0].source, 'tfg-guide')
  assert.deepEqual(
    db.rank('leather sack', { source: 'mod-wiki' }, 'text', []).map((d) => d.key),
    ['sack', 'old'],
  )
  assert.equal(db.rank('leather sack', { game: 'tfc' }, 'text', []).length, 0)
  assert.equal(db.rank('leather sack', { mod: 'sacks-n-such', mc_version: '1.20.1' }, 'text', []).length, 1)
  assert.equal(db.rank('oxygen', { category: 'tfc' }, 'text', []).length, 0)
  assert.equal(db.rank('oxygen', { game: 'tfg' }, 'text', [])[0].mod, 'ad-astra')
  assert.equal(db.rank('oxygen', {}, 'data', []).length, 0)
})

test('community guides omit stock recipes, preserve operating instructions and identify the article revision', async () => {
  const io = {
    root: '',
    revision: '',
    log: () => {},
    image: async () => undefined,
    get: async () => Buffer.alloc(0),
    text: async () =>
      JSON.stringify({
        parse: {
          title: 'Mechanical Press',
          revid: 17,
          text: {
            '*': '<div class="mw-parser-output"><h2>Obtaining</h2><p>Unrelated stock recipe</p><h2>Usage</h2><p>Use a belt.</p><h2>History</h2><p>Old version.</p></div>',
          },
        },
      }),
  }
  const [page] = await feeds.find((f) => f.id === 'create-community')!.load(io)
  assert.match(page.text, /Use a belt/)
  assert.doesNotMatch(page.text, /stock recipe|Old version/)
  assert.match(page.url, /oldid=17/)
})

test('the ships guide keeps both blueprints and excludes videos', async () => {
  const io = {
    root: '',
    revision: '',
    log: () => {},
    image: async (url: string) => ({ url }),
    get: async () => Buffer.alloc(0),
    text: async () =>
      JSON.stringify({
        content: '---\ntitle: ships\n---\n# Structures\nBuild a sloop.\n![](1.20/media/movie.mp4)',
      }),
  }
  const [page] = await feeds.find((f) => f.mod === 'alekiships')!.load(io)
  assert.match(page.text, /Build a sloop/)
  assert.doesNotMatch(page.text, /movie|title: ships/)
  assert.equal(page.images?.length, 2)
  assert.ok(page.images?.every((i) => i.url?.endsWith('_multiblock.png')))
})

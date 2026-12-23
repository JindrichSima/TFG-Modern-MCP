import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { importGuides, syncModern } from '../src/importers/guides'
import type { ImportContext, SourceDocument } from '../src/importers/types'

const data = resolve('Data')
const storage = resolve('storage')
const enabled = existsSync(join(data, 'Field-Guide', 'assets', 'versions', '20'))

test(
  'English guides preserve profiles, quantities, calendar colors and image provenance',
  { skip: !enabled },
  async () => {
    const docs: SourceDocument[] = []
    await importGuides({ data, storage, add: (doc) => docs.push(doc), log: () => {} })
    assert.equal(new Set(docs.map((doc) => doc.source + '/' + doc.key)).size, docs.length)
    for (const doc of docs) {
      assert.ok(doc.title && doc.text && doc.url && doc.mcVersion && doc.modVersion, doc.key)
      assert.doesNotMatch(doc.text, /Toggle theme|API Docs|guide\.tfg\.field_guide|\$\(/)
      assert.doesNotMatch(doc.key, /\/(index|search)\.html$/)
    }
    const byKey = (key: string) => {
      const doc = docs.find((d) => d.key === key)
      assert.ok(doc, key)
      return doc
    }
    const cheese = byKey('18/en_us/firmalife/cheese.html')
    assert.equal(cheese.title, 'Cheese')
    assert.equal(cheese.mcVersion, '1.18.2')
    assert.match(cheese.text, /#tfc:high_quality_cloth → 8 × Cheesecloth/)
    const barrel = byKey('20/en_us/mechanics/barrels.html')
    assert.equal(barrel.mcVersion, '1.20.1')
    assert.match(barrel.text, /500 mB Water → 500 mB Slaked Lime/)
    assert.match(barrel.text, /1000 mB Tannin \(8000 Ticks\)/)
    assert.ok(barrel.images?.some((i) => i.path && existsSync(i.path) && i.url?.includes('/20/_images/')))
    assert.match(
      byKey('20/en_us/the_world/wild_fruits.html').text,
      /Cherry \| Healthy .* Flowering \| Fruiting/,
    )
    if (
      existsSync(join(data, 'Field-Guide', '.git', 'refs', 'remotes', 'origin', 'gh-pages')) ||
      docs.some((d) => d.key.startsWith('en_us/'))
    ) {
      const latest = byKey('en_us/metalworking/anvils.html')
      assert.equal(latest.mcVersion, '1.21.1')
      assert.match(latest.text, /## Working/)
      assert.equal(Buffer.from(latest.images![0].bytes!).toString('ascii', 1, 4), 'PNG')
    }
    if (existsSync(join(storage, 'modern', '0.13.21', 'patchouli_books'))) {
      const anvils = byKey('0.13.21/craftsmanship/anvils.json')
      assert.equal(anvils.title, 'Anvils')
      assert.equal(anvils.game, 'tfg')
      assert.match(anvils.text, /Anvil Helper Guide/)
      assert.ok(anvils.url.includes(anvils.revision!))
    }
  },
)

test('modern sync resumes verified files, repairs damaged bytes, and never indexes localization keys', async (t) => {
  const storage = mkdtempSync(join(tmpdir(), 'tfc-modern-'))
  t.after(() => rmSync(storage, { recursive: true, force: true }))
  const docPath = 'patchouli_books/field_guide/en_us/entries/game_mechanics/test.json'
  const langPath = 'lang/en_us/guide/entries/game_mechanics/test.json'
  const source = new Map([
    [
      docPath,
      JSON.stringify({
        name: 'guide.tfg.name',
        pages: [
          { type: 'patchouli:text', text: 'guide.tfg.body' },
          { type: 'patchouli:text', text: 'guide.tfg.missing' },
          { type: 'patchouli:crafting', recipe: 'tfc:crafting/example' },
        ],
      }),
    ],
    [
      langPath,
      JSON.stringify({
        'guide.tfg.name': 'Temperature',
        'guide.tfg.body': '$(thing)Heat$()$(br)$(k:key.use) the $(l:game_mechanics/firepit)firepit$().',
      }),
    ],
  ])
  const files = Array.from(source, ([path, data]) => ({
    path,
    size: Buffer.byteLength(data),
    sha: createHash('sha1')
      .update('blob ' + Buffer.byteLength(data) + '\0' + data)
      .digest('hex'),
  }))
  const root = join(storage, 'modern', '0.13.21')
  mkdirSync(root, { recursive: true })
  writeFileSync(
    join(root, 'manifest.json'),
    JSON.stringify({ commit: '151dec3267870115da2d5fd0356741b88f9e2dac', files }),
  )
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = url.split('kubejs/assets/tfg/')[1]
    downloads++
    assert.ok(source.has(path))
    return new Response(source.get(path))
  })
  const docs: SourceDocument[] = []
  const ctx: ImportContext = { data: join(storage, 'Data'), storage, add: (d) => docs.push(d), log: () => {} }
  await syncModern(ctx)
  await syncModern(ctx)
  assert.equal(downloads, 2)
  writeFileSync(join(root, langPath), Buffer.alloc(files[1].size))
  await syncModern(ctx)
  assert.equal(downloads, 3)
  await importGuides(ctx)
  assert.equal(docs.length, 1)
  assert.equal(docs[0].title, 'Temperature')
  assert.match(docs[0].text, /Heat\nUse \(right click\) the firepit\./)
  assert.match(docs[0].text, /tfc:crafting\/example/)
  assert.doesNotMatch(docs[0].text, /guide\.tfg/)
  assert.equal(existsSync(ctx.data), false)
})

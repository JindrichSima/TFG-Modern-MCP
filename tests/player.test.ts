import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { player } from '../src/importers/mods/player'
import type { Reader } from '../src/importers/mods/shared'

function reader(t: TestContext, docs: Record<string, string> = {}): Reader {
  const root = mkdtempSync(join(tmpdir(), 'player-docs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, body] of Object.entries(docs)) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  return {
    root,
    revision: 'abc123',
    log: () => {},
    get: async () => assert.fail('unexpected request'),
    text: async () => assert.fail('unexpected request'),
    image: async (url, caption) => ({ url, caption }),
  }
}
function load(mod: string, io: Reader) {
  return player.find((f) => f.mod === mod)!.load(io)
}

test('Species keeps mob stats and illustrations, dropping wiki templates, placeholders and replaced recipes', async (t) => {
  const io = reader(t, {
    'versions/v1/Birt/Birt.md':
      '<img src="images/game/renders/birt.png"/>\n| Mob ID | `species:birt` |\nBirts flock in birch forests.\n| Crafting recipe |\n| ![crafting](images/game/recipe/dial.png) |\n## Related Features\nOther mobs',
    'versions/v2/other/Unused.md': 'WIP',
    'templates/Template-Mob.md': 'example',
    'images/game/renders/birt.png': '',
    'images/game/recipe/dial.png': '',
  })
  const pages = await load('species', io)
  assert.equal(pages.length, 1)
  assert.match(pages[0].text, /species:birt/)
  assert.doesNotMatch(pages[0].text, /recipe|Other mobs/i)
  assert.deepEqual(
    pages[0].images?.map((x) => x.path),
    [join(io.root, 'images/game/renders/birt.png')],
  )
  assert.equal(pages[0].url, 'https://github.com/Peculiar-Room/Species/wiki/Birt')
})

test('Tumbleweed skips conflicting loot, Comforts preserves placement but skips upstream crafting', async (t) => {
  const io = reader(t, {
    'Drops.md': 'vanilla drops',
    'NBT-tags-and-other-features.md': 'Movement\nTumbleweed entities can be summoned with tags',
    'Hammocks.md':
      '# Overview\nHammock\n# Recipe\nWool\n![](https://example.com/recipe.png)\n# Building a Hammock\nPlace rope.\n![](https://example.com/build.png)',
  })
  assert.deepEqual(
    (await load('tumbleweed', io)).map((page) => page.text),
    ['Movement'],
  )
  const [page] = await load('comforts', io)
  assert.match(page.text, /Place rope/)
  assert.doesNotMatch(page.text, /Wool/)
  assert.deepEqual(
    page.images?.map((x) => x.url),
    ['https://example.com/build.png'],
  )
})

test('Exposure reads static MDX, not JSX, and keeps command arguments and versioned citations', async (t) => {
  const io = reader(t, {
    'gradle.properties': 'mod_version=1.9.24\nminecraft_version=1.20.1',
    'docs/content/camera.mdx':
      '---\ntitle: Camera\ntype: item\nid: exposure:camera\n---\n<Asset location="exposure:controls" title="Controls" />\n<div style={{color:"red"}}>Press F5</div>',
    'docs/.assets/exposure/controls.png': '',
    'docs/polaroid/instant.mdx': 'unrelated addon',
    'docs/commands/debug.mdx': 'admin command',
    'docs/commands/export.mdx': '---\ntitle: Export\n---\n/exposure export id <id> <size> <look>',
  })
  const pages = await load('exposure', io)
  assert.equal(pages.length, 2)
  const camera = pages.find((p) => p.title === 'Camera')!
  assert.match(camera.text, /exposure:camera/)
  assert.match(camera.text, /Press F5/)
  assert.doesNotMatch(camera.text, /style|Asset/)
  assert.equal(camera.images?.[0].caption, 'Controls')
  assert.match(camera.url, /blob\/abc123\/docs\/content\/camera.mdx$/)
  assert.match(pages.find((p) => p.title === 'Export')!.text, /<id> <size> <look>/)
})

test('Inventory Profiles Next keeps rule syntax and resolves absolute site image paths inside docs', async (t) => {
  const io = reader(t, {
    'docs/profiles/index.md': '# <svg><path/></svg>Profiles\n<img src="/assets/save.png">',
    'docs/assets/save.png': '',
    'docs/custom-rules/add/index.md': '    [@|::][rule name]([param] = [arg])',
    'docs/custom-rules/add/index.fr.md': 'French',
  })
  const pages = await load('inventory-profiles-next', io)
  assert.equal(pages.length, 2)
  assert.doesNotMatch(pages[0].text, /svg/)
  assert.equal(pages[0].images?.[0].path, join(io.root, 'docs/assets/save.png'))
  assert.ok(pages[1].text.includes('[rule name]([param] = [arg])'))
})

test('Web sources omit ads and navigation, keeping key combinations, screenshots and controls', async (t) => {
  const io = reader(t)
  io.text = async (url) =>
    url.includes('modrinth')
      ? JSON.stringify({ body: 'Use /ambient-debug\n[<img src="https://example.com/ad.png">](promo)' })
      : '<main><div class="lg:col-span-9"><header><h1>Features</h1></header><div><div><p><kbd>CTRL</kbd><kbd>K</kbd> Compress</p><img src="/spread.gif"></div><div>Navigation</div></div></div></main>'
  const [ambient] = await load('ambientsounds', io)
  assert.equal(ambient.text, 'Use /ambient-debug')
  assert.equal(ambient.images?.length, 0)
  const [crafting] = await load('crafting-tweaks', io)
  assert.equal(crafting.text, 'CTRL K Compress')
  assert.equal(crafting.images?.[0].url, 'https://mods.twelveiterations.com/spread.gif')
})

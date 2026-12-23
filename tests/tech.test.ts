import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Reader } from '../src/importers/mods/shared'
import { tech } from '../src/importers/mods/tech'

function reader(t: TestContext, files: Record<string, string> = {}): Reader {
  const root = mkdtempSync(join(tmpdir(), 'tech-docs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(root, dirname(file)), { recursive: true })
    writeFileSync(join(root, file), body)
  }
  const unexpected = async (url: string): Promise<never> => assert.fail('Unexpected request ' + url)
  return {
    root,
    revision: 'fixture',
    text: unexpected,
    get: unexpected,
    image: async (url, caption) => ({ url, caption }),
    log: () => {},
  }
}

function feed(mod: string) {
  return tech.find((source) => source.mod === mod)!
}

test('GregTech reads gameplay with safe local images, skipping stock ore distribution and developer content', async (t) => {
  const io = reader(t, {
    'docs/content/Gameplay/Ore-Generation.md': '# Veins\nDefault!',
    'docs/content/Gameplay/Steam/Bronze.md': '# Bronze\nUse a mortar.',
    'docs/content/Development/Recipes.md': '# Adding recipes\nDev only.',
    'docs/content/Gameplay/Steam/Steam-Usage.md':
      '---\ntitle: Usage\n---\n# Using steam\nGrinder.\n![Grinder](./assets/example.png)\n![](../../../../../outside.png)',
    'docs/content/Gameplay/Steam/assets/example.png': 'fixture',
  })
  const pages = await feed('gregtechceu-modern').load(io)
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, 'Using steam')
  assert.equal(pages[0].images?.length, 1)
  assert.equal(pages[0].images?.[0].caption, 'Grinder')
  assert.match(pages[0].url, /Gameplay\/Steam\/Steam-Usage\/$/)
})

test('Advanced Peripherals preserves 1.20 Lua, drops incompatible examples, APIs and mods', async (t) => {
  const io = reader(t, {
    'docs/peripherals/me_bridge.md': [
      '# ME Bridge',
      '| meBridge | Below 1.21.1 |',
      '| me_bridge | 1.21.1 and above |',
      '=== "1.20.1-0.7 and older"',
      '    ### craftItem',
      '    ```lua',
      '    local me = peripheral.find("meBridge")',
      '    ```',
      '=== "1.21.1-0.7 and newer"',
      '    ## New API',
      '## Examples',
      '### Requester',
      'New script.',
      '### Automatic Autocrafting',
      'Old script.',
    ].join('\n'),
    'docs/guides/filters.md':
      '# Filters\n### Types\nGeneric.\n### Data Components\nNew.\n### NBT Values\nNBT here.',
    'docs/guides/storage_system_functions.md': '# New system\n1.21 only',
    'docs/peripherals/rs_bridge.md': '# Refined Storage\nNot present.',
    'docs/integrations/mekanism/fusion.md': '# Fusion\nNot present.',
  })
  const pages = await feed('advanced-peripherals').load(io)
  assert.equal(pages.length, 2)
  const text = pages.map((p) => p.text).join('\n')
  assert.match(text, /### craftItem\n```lua\nlocal me = peripheral.find\("meBridge"\)/)
  assert.match(text, /Old script/)
  assert.match(text, /NBT here/)
  assert.doesNotMatch(text, /me_bridge|New API|Requester|Generic|Data Components/)
})

test('CC extraction keeps method signatures, indented Lua and GPS diagrams, omits operator docs', async (t) => {
  const io = reader(t)
  let version = '1.122.0'
  io.text = async (url) => {
    if (url.endsWith('gradle.properties')) return 'version=' + version
    if (url === 'https://tweaked.cc/')
      return ['module/turtle', 'module/turtle', 'module/commands', 'reference/data_pack', 'guide/local_ips']
        .map((h) => '<a href="' + h + '.html"></a>')
        .join('')
    assert.equal(url, 'https://tweaked.cc/module/turtle.html')
    return '<nav>Navigation</nav><section id="content"><h1>turtle</h1><table class="definition-list"><tr><td>Summary copy</td></tr></table><dl class="definition"><dt>forward()<a class="source-link" href="https://github.com/cc-tweaked/CC-Tweaked/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/file.lua">Source</a></dt><dd><p>Move.</p><pre>if ok then\n  turtle.forward()\nend</pre></dd></dl><img src="../gps.png"><img src="/images/items/icon.png"></section>'
  }
  const pages = await feed('cc-tweaked').load(io)
  assert.equal(pages.length, 1)
  assert.match(pages[0].text, /## turtle.forward\(\)/)
  assert.match(pages[0].text, /\n  turtle.forward\(\)\n/)
  assert.doesNotMatch(pages[0].text, /Source|Navigation|Summary copy/)
  assert.deepEqual(
    pages[0].images?.map((i) => i.url),
    ['https://tweaked.cc/gps.png'],
  )
  assert.equal(io.revision, 'a'.repeat(40))
  version = '1.125.0'
  await assert.rejects(async () => feed('cc-tweaked').load(io), /no longer matches/)
})

test('Create Connected retrieves gameplay screenshots without item icons or config pages', async (t) => {
  const io = reader(t, {
    'New-Features.md':
      '## ![old](https://github.com/x/old) ~~Bamboo Window~~\n**[REMOVED in v1.0.0]** Old.\n![Lost](https://github.com/x/lost)\n## ![icon](https://github.com/x/icon) Gearbox\nRotate it.\n![Placement](https://github.com/x/setup)',
    'Configs.md': '# Configs\nServer only',
  })
  const pages = await feed('create-connected').load(io)
  assert.equal(pages.length, 1)
  assert.equal(pages[0].text, '## Gearbox\nRotate it.')
  assert.deepEqual(pages[0].images, [{ url: 'https://github.com/x/setup', caption: 'Placement' }])
})

test('Create preserves optional parameters and fenced Lua while removing internal Markdown links', async (t) => {
  const io = reader(t, {
    'src/users/cc-tweaked-integration/logistics/packager.md': [
      '| [`setRequest([item], ...)`](#setRequest) | [Package](./package-object.md) |',
      '### `setRequest([item], ...)` {#setRequest}',
      '```lua',
      'print("[ref](./file.md)")',
      '```',
    ].join('\n'),
    'src/developers/setup.md': '# Setup\nBuild instructions',
  })
  const [page, ...others] = await feed('create').load(io)
  assert.equal(others.length, 0)
  assert.equal(
    page.text,
    '| `setRequest([item], ...)` | Package |\n### `setRequest([item], ...)`\n```lua\nprint("[ref](./file.md)")\n```',
  )
})

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readBooks } from '../src/importers/mods/books'

const url = 'https://example.org/mod.jar'
const json = (value: unknown) => Buffer.from(JSON.stringify(value))

test('AE2 guidebook extracts English pages and referenced in-archive diagrams only', () => {
  const root = 'assets/addon/ae2guide/'
  const key = root + 'items/filter.md'
  const img = Buffer.from('diagram')
  const md = Buffer.from(
    [
      '---',
      'item_ids: [addon:filter]',
      '---',
      '# Filtering',
      '<GameScene><Block id="addon:cable" /></GameScene>',
      'Install the <ItemLink id="addon:fuzzy_card" /> here.',
      '![Placement](../assets/placement.png)',
      '![External](https://example.org/tracker.png)',
      '![Outside](../../textures/other.png)',
      '<Recipe id="addon:make_filter" />',
    ].join('\n'),
  )
  const pages = readBooks(
    new Map([
      [key, md],
      [root + '_ja_jp/items/filter.md', md],
      [root + 'index.md', Buffer.from('# Contents\n<SubPages />')],
      [root + 'old.md', Buffer.from('# Old name\n\nSee [Filtering](items/filter.md)')],
      ['assets/addon/lang/en_us.json', json({ 'item.addon.fuzzy_card': 'Fuzzy Card' })],
      [root + 'assets/placement.png', img],
      ['assets/addon/textures/other.png', img],
    ]),
    url,
  )
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, 'Filtering')
  assert.match(pages[0].text, /Install the Fuzzy Card here\./)
  assert.match(pages[0].text, /addon:filter/)
  assert.match(pages[0].text, /addon:make_filter/)
  assert.doesNotMatch(pages[0].text, /GameScene|ItemLink|External|Outside|<Recipe/)
  assert.equal(pages[0].url, url + '#' + key)
  assert.deepEqual(pages[0].images, [
    { bytes: img, caption: 'Placement', url: url + '#' + root + 'assets/placement.png' },
  ])
})

test('AE2 recipe widgets do not present item references as a crafting recipe', () => {
  const key = 'assets/expandedae/ae2guide/exp_energy_cell.md'
  const md = Buffer.from(
    [
      '---',
      'item_ids: [expandedae:exp_energy_cell]',
      '---',
      '# Energy Cell',
      'Stores energy.',
      '## Recipes',
      '<Recipe id="expandedae:cell" />',
      '## Recipe',
      '<RecipesFor id="exp_exp_energy_cell" />',
    ].join('\n'),
  )
  const [page] = readBooks(new Map([[key, md]]), url)
  assert.match(page.text, /## Recipes\s+Recipe ID expandedae:cell/)
  assert.match(page.text, /Referenced items: expandedae:exp_energy_cell/)
  assert.doesNotMatch(page.text, /exp_exp|## Recipe\n/)
})

test('Ponder groups steps by scene, orders numerically and ignores labels and translations', () => {
  const lang = json({
    'create.ponder.clutch.text_10': 'Release the signal',
    'create.ponder.clutch.header': 'Using Clutches',
    'create.ponder.clutch.text_2': '§aApply a redstone signal',
    'create.ponder.gear.header': 'No explanation',
    'create.ponder.tag.kinetic': 'Kinetic',
  })
  const pages = readBooks(
    new Map([
      ['assets/create/lang/en_us.json', lang],
      ['assets/create/lang/de_de.json', lang],
    ]),
    url,
  )
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, 'Using Clutches')
  assert.equal(pages[0].text, 'Apply a redstone signal\nRelease the signal')
  assert.ok(pages[0].key.endsWith('#create.ponder.clutch'))
})

test('Patchouli resolves English labels, formatting, recipe IDs and page images', () => {
  const root = 'assets/tfc/patchouli_books/field_guide/'
  const book = json({
    name: 'title.flask',
    pages: [
      { text: '$(bold)Fill$()$(br2)At a river.' },
      { title: 'Crafting', recipe: 'mod:flask', recipe2: 'mod:bucket' },
      { images: ['mod:textures/book/flask.png', 'mod:textures/book/missing.png'] },
    ],
  })
  const img = Buffer.from('flask')
  const pages = readBooks(
    new Map([
      [root + 'en_us/entries/tools/flask.json', book],
      [root + 'de_de/entries/tools/flask.json', book],
      ['assets/mod/lang/en_us.json', json({ 'title.flask': 'Water Flask' })],
      ['assets/mod/textures/book/flask.png', img],
    ]),
    url,
  )
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, 'Water Flask')
  assert.equal(pages[0].text, 'Fill\n\nAt a river.\n\n## Crafting\n\nRecipe IDs mod:flask, mod:bucket')
  assert.equal(pages[0].images?.length, 1)
  assert.deepEqual(pages[0].images?.[0].bytes, img)
})

test('Patchouli renders vanilla and mod keybindings, skipping pack author notes but retaining recipes', () => {
  const key = 'assets/tfc/patchouli_books/field_guide/en_us/entries/sns/lunchbox.json'
  const book = json({
    name: 'Lunchbox',
    pages: [
      { text: '$(k:jump), $(k:pickItem), $(k:sneak), $(k:use), $(k:sns.key.pickup)' },
      { text: 'For modpack authors use custom tags. Do note the item must be food.', recipe: 'sns:lunchbox' },
      { text: 'For modpack authors, tags are available.' },
    ],
  })
  const lang = json({ 'sns.key.pickup': 'Toggle Pickup' })
  const [page] = readBooks(
    new Map([
      [key, book],
      ['assets/sns/lang/en_us.json', lang],
    ]),
    url,
  )
  assert.equal(
    page.text,
    'Jump, Pick Block, Sneak, Use, Toggle Pickup\n\nDo note the item must be food.\n\nRecipe IDs sns:lunchbox',
  )
})

test('TFC addons can have four anvil recipes and text in the last slot', () => {
  const key = 'assets/tfc/patchouli_books/field_guide/en_us/entries/sns/horseshoes.json'
  const book = json({
    name: 'Horseshoes',
    pages: [
      {
        recipe: 'sns:steel',
        recipe2: 'sns:black_steel',
        recipe3: 'sns:blue_steel',
        recipe4: 'sns:red_steel',
        text4: 'For a horse',
      },
    ],
  })
  const [page] = readBooks(new Map([[key, book]]), url)
  assert.equal(
    page.text,
    'For a horse\n\nRecipe IDs sns:steel, sns:black_steel, sns:blue_steel, sns:red_steel',
  )
})

test('Immersive Vehicles includes handbook pages but skips ordinary item JSON', () => {
  const book = json({
    general: { name: "IV Operator's Manual (READ ME!)" },
    booklet: {
      pages: [
        { title: 'Cockpit', pageText: [{ defaultText: 'Cockpit' }, { defaultText: 'Start the engine.' }] },
        { title: 'Landing', pageText: [{ defaultText: 'Extend the flaps.' }] },
      ],
    },
  })
  const dir = 'assets/mts/jsondefs/items/'
  const pages = readBooks(
    new Map([
      [dir + 'handbook_plane.json', book],
      [dir + 'part.json', json({})],
    ]),
    url,
  )
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, "IV Operator's Manual")
  assert.equal(pages[0].text, '## Cockpit\n\nStart the engine.\n\n## Landing\n\nExtend the flaps.')
})

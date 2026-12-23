import { strict as assert } from 'node:assert'
import { before, test } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { importSources } from '../src/importers/sources'
import type { SourceDocument } from '../src/importers/types'
import { closeWorkers, getGuides } from '../src/outcrop'

const data = resolve(process.env.DATA_DIR || 'Data')
const docs: SourceDocument[] = []
function entry(key: string) {
  const match = docs.find((doc) => doc.key === key)
  assert.ok(match, key)
  return match
}
function table(key: string) {
  return JSON.parse(readFileSync(join(data, 'outcropmap/src/data', key + '.json'), 'utf8'))
}

before(async () => {
  try {
    await importSources(
      { data, storage: '', add: (doc) => docs.push(doc), log: console.warn },
      await getGuides(),
    )
  } finally {
    await closeWorkers()
  }
})

test('All source keys are stable, unique and cite a document', () => {
  assert.equal(new Set(docs.map((doc) => doc.source + '/' + doc.key)).size, docs.length)
  for (const doc of docs) {
    assert.ok(doc.title.trim() && doc.text.trim(), doc.key)
    assert.equal(new URL(doc.url).protocol, 'https:')
    assert.ok(!doc.key.includes('..') && !doc.key.includes('.git/'), doc.key)
  }
})

test('Wiki selects English pages, preserves technical syntax, links changes and diagrams', () => {
  const wiki = docs.filter((doc) => doc.source === 'wiki')
  assert.ok(wiki.length >= 25)
  assert.ok(wiki.every((doc) => doc.key.startsWith('docs/modern/en_us/') && !doc.key.endsWith('/index.md')))
  const update = entry('docs/modern/en_us/major-changelogs/0.13.md')
  assert.equal(update.url, 'https://wiki.terrafirmagreg.team/modern/en_us/major-changelogs/0.13')
  assert.equal(update.modVersion, '0.13')
  assert.match(update.text, /208 blocks tall/)
  assert.match(entry('docs/modern/en_us/developer/kubejs-scripts.md').text, /Consumer<ParticleSetBuilder>/)
  const diagrams = entry('docs/modern/en_us/modpack/example_me_resonance_automation.md').images!
  assert.equal(diagrams.length, 2)
  assert.ok(
    diagrams.every(
      (img) => img.path?.startsWith(join(data, 'Wiki/public/MERF Automation Guide')) && existsSync(img.path),
    ),
  )
  assert.ok(wiki.flatMap((doc) => doc.images ?? []).every((img) => img.path && existsSync(img.path)))
})

test('Jekyll imports mod documentation and resolves English fragments, versions and examples', () => {
  const notes = docs.filter((doc) => doc.source === 'notenoughmail')
  assert.ok(notes.every((doc) => !/^(?:test|contact|writing|hidden|_plugins)/.test(doc.key)))
  assert.ok(notes.filter((doc) => doc.key.startsWith('collections/')).length >= 252)
  assert.equal(new Set(notes.flatMap((doc) => doc.images?.map((img) => img.path) ?? [])).size, 17)
  const alloy = entry('collections/_fragments/kubejs_tfc/1.21.1/recipe/tfc/alloy.md')
  assert.equal(alloy.mcVersion, '1.21.1')
  assert.equal(alloy.url, 'https://notenoughmail.github.io/kubejs_tfc/1.21.1/recipes/#alloy')
  assert.match(alloy.text, /event\.recipes\.tfc\.alloy\(/)
  assert.match(alloy.text, /List<AlloyRange>/)
  assert.match(alloy.text, /in the range \[0, 1\]/)
  assert.match(alloy.text, /minecraft:milk/)
  assert.match(entry('kubejs_tfc/1.20.1/recipes.md').text, /event\.recipes\.tfc\.alloy\(/)
  assert.match(
    entry('collections/_fragments/kubejs_tfc/1.21.1/item/fluid_container.md').url,
    /github\.com\/.+\/blob\//,
  )
  assert.equal(entry('precpros/updates/2-0.md').modVersion, '2.0')
  assert.equal(entry('precpros/updates/2-0.md').mcVersion, '1.21.1')
  assert.match(entry('precpros/1.20.1/config.md').text, /2\^31 - 3/)
  assert.ok(notes.every((doc) => !/{%|{{|\[\[\s*\w+\s*\]\]/.test(doc.text)))
})

test('OutCrop distinguishes profiles and keeps full anvil and vein data for exact lookups', () => {
  for (const [profile, game] of [
    ['tfc-1.20', 'tfc'],
    ['tfg', 'tfg'],
  ]) {
    const recipes = docs.filter((doc) => doc.kind === 'recipe' && doc.game === game)
    const source = table(profile + '/anvil-recipes').recipes
    assert.equal(recipes.length, Object.keys(source).length)
    for (const doc of recipes) {
      assert.deepEqual(doc.record, source[doc.recordId!])
      assert.ok(doc.text.includes(source[doc.recordId!].recipeId))
    }
  }
  assert.equal(docs.filter((doc) => doc.kind === 'vein').length, 208)
  const moon = entry('src/data/tfg/veins-moon.json#vein/moon_apatite')
  assert.equal(moon.dimension, 'moon')
  assert.equal(moon.modVersion, '0.13.8')
  assert.deepEqual(moon.record, table('tfg/veins-moon').veins.moon_apatite)
  assert.match(entry('src/data/tfg/veins.json#vein/high_lead').text, /relative to surface/)
  assert.equal(entry('src/data/tfg/veins-nether.json#vein/beneath_gold').dimension, 'nether')
})

test('OutCrop preserves dimension climate regions and structures, excluding verification seeds', () => {
  const venus = table('tfg/dimensions/venus')
  const id = venus.biomes[0].biome
  const parameters = venus.biomes
    .filter((row: { biome: string }) => row.biome === id)
    .map((row: { parameters: unknown }) => row.parameters)
  assert.ok(parameters.length > 1)
  assert.deepEqual(entry('src/data/tfg/dimensions/venus.json#biome/' + id).record, { biome: id, parameters })
  assert.equal(
    entry('src/data/tfg/dimensions/beneath.json#dimension/minecraft:the_nether').dimension,
    'nether',
  )
  assert.equal(entry('src/data/tfg/structures.json#structure/tfg:moon/moonbase').dimension, 'moon')
  assert.equal(entry('src/data/tfg/biome-tags.json#biome_tag/tfg:nether/is_webbed_lair').dimension, 'nether')
  assert.match(entry('src/data/tfg/kaolin.json#kaolin/kaolin').text, /min_rainfall/)
  const verification = docs.filter((doc) => doc.kind === 'verification')
  assert.ok(verification.length > 0 && verification.every((doc) => doc.dimension))
  assert.ok(!JSON.stringify(verification).includes(table('tfg/vein-verification')._meta.seed))
})

test('All seven OutCrop player guides are rendered locally with expanded tables', () => {
  const guides = docs.filter((doc) => doc.source === 'outcrop' && doc.key.startsWith('guides/'))
  assert.equal(guides.length, 7)
  assert.equal(entry('guides/anvil-guide').game, 'both')
  assert.equal(entry('guides/tfc-ore-veins').game, 'tfc')
  const ores = entry('guides/tfg-ore-veins')
  assert.equal(ores.url, 'https://outcropmap.com/tfg-ore-veins.html')
  assert.equal(ores.game, 'tfg')
  assert.match(ores.text, /\|.*apatite.*\|/i)
  assert.doesNotMatch(ores.text, /\{tfgVeinCount\}/)
})

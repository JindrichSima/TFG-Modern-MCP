import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const url = new URL('http://127.0.0.1:8765/mcp')
const seed = '-6696614430994881185' // public parity fixture in OutCrop
async function exercise(transport, reference) {
  const full = !reference
  const client = new Client({ name: 'tfc-mcp-smoke', version: '1.0.0' })
  const call = async (name, args) => {
    const res = await client.callTool({ name, arguments: args })
    assert.ok(!res.isError, name + ' ' + (res.isError ? res.content[0].text : ''))
    assert.ok(res.structuredContent)
    assert.ok(!JSON.stringify(res.structuredContent).includes(seed))
    console.log('OK', name)
    return res
  }
  try {
    await client.connect(transport)
    const tools = (await client.listTools()).tools
    assert.equal(tools.length, 15)
    for (const name of ['read_climate', 'get_plant_requirements', 'plan_farm', 'find_base_sites'])
      assert.ok(
        tools.some((t) => t.name === name),
        name,
      )
    assert.match(client.getInstructions(), /Always write search queries in English/)
    assert.match(client.getInstructions(), /Answer in the user's language\./)
    for (const name of ['search_knowledge', 'lookup_data', 'search_images', 'search_screenshot']) {
      const tool = tools.find((item) => item.name === name)
      assert.match(tool.description, /\bEnglish\b/, name)
      assert.match(tool.inputSchema.properties.query.description, /\bEnglish\b/, name)
    }
    const status = (await call('knowledge_status', { check_ai: full })).structuredContent
    assert.equal(status.ready, true)
    assert.equal(typeof status.imageOutputEnabled, 'boolean')
    if (reference) assert.equal(status.imageOutputEnabled, !reference.imageOutputEnabled)
    const visual = async (name, args) => {
      const { content, structuredContent } = await call(name, args)
      assert.deepEqual(JSON.parse(content[0].text), structuredContent)
      const types = content.map((item) => item.type)
      if (!status.imageOutputEnabled) {
        assert.deepEqual(types, ['text'], name)
        assert.doesNotMatch(content[0].text, /data:image\/|"(?:data|bytes)":"[A-Za-z0-9+/]{100}/)
      } else {
        assert.deepEqual(types, ['text', 'image'], name)
        assert.ok(content[1].data.length > 100)
        if (name !== 'get_image') {
          assert.equal(content[1].mimeType, 'image/png')
          assert.ok(content[1].data.startsWith('iVBOR'))
        }
      }
      return structuredContent
    }
    assert.ok(status.index.sources.some((s) => s.source === 'mod-wiki'))
    assert.ok(status.index.sources.every((s) => s.documents > 0))
    assert.equal(new Set(status.index.modFeeds.filter((f) => f.documents).map((f) => f.category)).size, 8)
    if (full) assert.equal(status.embeddingOnline, true)
    const find = async (query, args = {}) => {
      const r = (await call('search_knowledge', { query, ...args })).structuredContent
      assert.equal(r.warnings.length, 0)
      return r.results
    }
    const lime = (await find('How do I make slaked lime?', { game: 'tfc', mc_version: '1.20.1' }))[0]
    assert.match(lime.excerpt, /500 mB Slaked Lime/)
    assert.equal(lime.mcVersion, '1.20.1')
    const page = (await call('read_document', { id: lime.id, passage: lime.passage })).structuredContent
    assert.match(page.text, /Slaked Lime/)
    const turtle = (await find('turtle.forward()', { mod: 'cc-tweaked', game: 'tfg' }))[0]
    assert.equal(turtle.source, 'mod-wiki')
    assert.equal(turtle.versionVerified, true)
    assert.match(turtle.section, /turtle\.forward/)
    const readings = await visual('render_map', { seed, x: 8128, z: 7104, layer: 'temperature' })
    assert.equal(readings.center.climate.temperature_c, 20.74854278564453)
    assert.equal(readings.grid.values[4][4], readings.center.climate.temperature_c)
    const plants = await visual('get_plant_requirements', { dimension: 'mars' })
    assert.equal(plants.plants.length, 6)
    const measured = { z: -7500, y: 64, average_temperature_c: 15.5, rainfall_mm: 325 }
    const farm = await visual('plan_farm', { ...measured, crops: ['garlic', 'rice'], view: 'calendar' })
    assert.equal(farm.climate.months.length, 12)
    assert.equal(farm.hydration.natural, 39)
    assert.equal(farm.plants[1].natural.status, 'requires_flooding')
    const observed = await visual('find_base_sites', {
      locations: [
        { name: 'Field', observed: measured, rock: 'basalt' },
        { name: 'Hill', average_temperature_c: 15 },
      ],
    })
    assert.equal(observed.sites[0].resources.anvil_rock.status, 'found')
    assert.equal(observed.sites[1].score, null)
    const sites = await visual('find_base_sites', {
      seed,
      x: 8073,
      z: 7548,
      radius: 64,
      resource_radius: 128,
      limit: 2,
      view: 'map',
    })
    assert.equal(sites.sites.length, 2)
    assert.equal(sites.map.markers[0].x, sites.sites[0].x)
    let imageId = reference?.imageId
    if (full) {
      const list = (await call('search_images', { query: 'clay knapping jug' })).structuredContent.results
      imageId = list.find((i) => i.caption.includes('clay_knapping/jug'))?.imageId
      assert.ok(imageId)
    }
    const image = await visual('get_image', { imageId })
    assert.equal(image.imageId, imageId)
    assert.ok(image.width > 0 && image.height > 0 && image.sources.length > 0)
    const calculations = { readings, plants, farm, observed, sites }
    if (!full) {
      assert.deepEqual(calculations, reference.calculations)
      return
    }
    const climate = await call('read_climate', {
      base64: readFileSync(
        'storage/modern/0.13.21/textures/gui/field_guide/screens/climate_screen.png',
      ).toString('base64'),
    })
    assert.equal(climate.structuredContent.observed.average_temperature_c, 16)
    assert.equal(climate.structuredContent.observed.rainfall_mm, 300)
    assert.ok(climate.structuredContent.missing_inputs.includes('z'))
    const incomplete = await call('plan_farm', {
      observed: climate.structuredContent.observed,
      crops: ['wheat'],
      view: 'none',
    })
    assert.ok(!incomplete.structuredContent.climate)
    assert.deepEqual(incomplete.structuredContent.missing_inputs, ['z'])
    assert.deepEqual(
      incomplete.content.map((item) => item.type),
      ['text'],
    )
    for (const [q, mod] of [
      ['How does autocrafting work in AE2?', 'ae2-uelm'],
      ['GregTech voltage cables', 'gregtechceu-modern'],
      ['Ad Astra oxygen distributor', 'ad-astra'],
    ])
      assert.equal((await find(q, { game: 'tfg' }))[0].mod, mod)
    for (const q of ['Sacks leather sack', 'Channel Casting', 'Create logistics packages']) {
      assert.equal((await find(q, { game: 'tfg' }))[0].source, 'tfg-guide', q)
    }
    const unverified = await call('search_knowledge', {
      source: 'mod-wiki',
      category: 'nature',
      query: 'blue jays',
    })
    assert.equal(unverified.structuredContent.results[0].versionVerified, false)
    assert.match(unverified.content[0].text, /Supplementary mod guide, unverified version/)
    const diagrams = (await call('search_images', { query: 'camera', mod: 'exposure' })).structuredContent
      .results
    assert.ok(diagrams.length && diagrams.every((d) => d.mod === 'exposure' && d.imageId))
    assert.match((await find('How do I make bronze?'))[0].excerpt, /88 - 92 %/)
    assert.match((await find('Where do I find copper?', { game: 'tfc' }))[0].excerpt, /Native Copper/i)
    assert.match((await find('How do I make charcoal?', { game: 'tfg' }))[0].title, /charcoal/i)
    const kaolin = await find('Where can I find kaolin?', { game: 'tfg' })
    assert.ok(kaolin.some((x) => x.excerpt.toLowerCase().includes('kaolin') && x.url))
    const both = (await call('lookup_data', { query: 'tfc:anvil/steel_saw_blade' })).structuredContent.results
    assert.equal(both.length, 2)
    assert.equal(both.find((r) => r.game === 'tfg').record.result.item, 'gtceu:steel_saw_head')
    const file = readFileSync(
      'storage/modern/0.13.21/textures/gui/field_guide/anvil_working_guide/anvil_ui_marked.png',
    )
    const screen = (await call('search_screenshot', { base64: file.toString('base64'), game: 'tfg' }))
      .structuredContent
    assert.equal(screen.images[0].imageId, createHash('sha256').update(file).digest('hex'))
    assert.match(screen.results[0].title, /anvil/i)
    assert.ok(screen.recognized?.length, 'Expected visible text from AI-Local')
    assert.deepEqual(screen.warnings, [])
    const solution = (await call('solve_anvil', { profile: 'tfg', recipe: 'steel_saw_blade', seed }))
      .structuredContent
    assert.equal(solution.target, 100)
    assert.equal(solution.total_steps, 9)
    const probe = (await call('probe_world', { seed, x: 8128, z: 7104 })).structuredContent
    assert.equal(probe.biome, 'tfg:earth/canyons')
    const search = { profile: 'tfg', seed, x: 8073, z: 7548, ore: 'kaolin', radius: 64 }
    const near = (await call('find_nearby', search)).structuredContent
    assert.ok(near.markers.some((m) => m.x === 8079 && m.z === 7554 && m.bottomY === 86 && m.topY === 98))
    const map = await visual('render_map', search)
    assert.deepEqual(map.markers, near.markers)
    assert.ok(Number.isFinite(map.markerReadings[0].climate.rainfall_mm))
    const bad = await client.callTool({ name: 'search_screenshot', arguments: { filename: '../fake.png' } })
    assert.ok(bad.isError)
    assert.equal(bad.content[0].text, 'Invalid image filename.')
    return { imageOutputEnabled: status.imageOutputEnabled, imageId, calculations }
  } finally {
    await client.close()
  }
}

const rejected = await fetch(url, { headers: { Origin: 'https://example.com' } })
assert.equal(rejected.status, 403)
console.log('Streamable HTTP')
const http = await exercise(new StreamableHTTPClientTransport(url))
// Exercise the opposite output setting without changing the running service.
const imageSetting = 'MCP_OUTPUT_IMAGES=' + !http.imageOutputEnabled
console.log('Docker Compose stdio', imageSetting)
await exercise(
  new StdioClientTransport({
    command: 'docker',
    args: ['compose', 'run', '--rm', '--no-deps', '-T', '-e', imageSetting, 'mcp', 'stdio'],
  }),
  http,
)
console.log('MCP smoke tests passed')

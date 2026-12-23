import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const url = new URL('http://127.0.0.1:8765/mcp')
const seed = '-6696614430994881185' // public parity fixture in OutCrop
async function exercise(transport, full) {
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
    assert.equal(tools.length, 11)
    assert.match(client.getInstructions(), /Always write search queries in English/)
    assert.match(client.getInstructions(), /Answer in the user's language\./)
    for (const name of ['search_knowledge', 'lookup_data', 'search_images', 'search_screenshot']) {
      const tool = tools.find((item) => item.name === name)
      assert.match(tool.description, /\bEnglish\b/, name)
      assert.match(tool.inputSchema.properties.query.description, /\bEnglish\b/, name)
    }
    const status = (await call('knowledge_status', { check_ai: full })).structuredContent
    assert.equal(status.ready, true)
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
    const temperatures = await call('render_map', { seed, x: 8128, z: 7104, layer: 'temperature' })
    const readings = JSON.parse(temperatures.content.find((item) => item.type === 'text').text)
    assert.deepEqual(readings, temperatures.structuredContent)
    assert.equal(readings.center.climate.temperature_c, 20.74854278564453)
    assert.equal(readings.grid.values[4][4], readings.center.climate.temperature_c)
    assert.ok(temperatures.content.some((item) => item.type === 'image' && item.mimeType === 'image/png'))
    if (!full) return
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
    const list = (await call('search_images', { query: 'clay knapping jug' })).structuredContent.results
    assert.ok(list.some((i) => i.caption.includes('clay_knapping/jug')))
    const image = await call('get_image', { imageId: list[0].imageId })
    assert.ok(image.content.some((i) => i.type === 'image' && i.data.length > 100))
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
    const map = await call('render_map', search)
    assert.deepEqual(map.structuredContent.markers, near.markers)
    assert.deepEqual(JSON.parse(map.content.find((item) => item.type === 'text').text), map.structuredContent)
    assert.ok(Number.isFinite(map.structuredContent.markerReadings[0].climate.rainfall_mm))
    assert.ok(
      map.content.some((i) => i.type === 'image' && i.mimeType === 'image/png' && i.data.startsWith('iVBOR')),
    )
    const bad = await client.callTool({ name: 'search_screenshot', arguments: { filename: '../fake.png' } })
    assert.ok(bad.isError)
    assert.equal(bad.content[0].text, 'Invalid image filename.')
  } finally {
    await client.close()
  }
}

const rejected = await fetch(url, { headers: { Origin: 'https://example.com' } })
assert.equal(rejected.status, 403)
console.log('Streamable HTTP')
await exercise(new StreamableHTTPClientTransport(url), true)
console.log('Docker Compose stdio')
await exercise(
  new StdioClientTransport({
    command: 'docker',
    args: ['compose', 'run', '--rm', '--no-deps', '-T', 'mcp', 'stdio'],
  }),
  false,
)
console.log('MCP smoke tests passed')

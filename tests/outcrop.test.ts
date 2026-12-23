import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { closeWorkers, getGuides, outcropTools } from '../src/outcrop'
import { nearby, world } from '../src/outcrop/world'

after(closeWorkers)

const run = (name: string, args: object) => outcropTools.find((tool) => tool.name === name)!.run(args)
// Same saved-world observations as Data/outcropmap/tests/fixtures/tfg-world-*.json.
const seed = '-6696614430994881185'
const point = { seed, x: 8128, z: 7104 }
const kaolin = { seed, x: 8073, z: 7548, radius: 64, ore: 'kaolin' }
const unique = (values: unknown[]) => new Set(values).size === values.length

test('OutCrop generates all seven local guides including tables and substituted values', async () => {
  const guides = await getGuides()
  assert.equal(guides.length, 7)
  assert.ok(unique(guides.map((g) => g.id)))
  for (const g of guides) {
    assert.ok(g.markdown.includes('https://outcropmap.com/' + g.id + '.html'))
    assert.doesNotMatch(g.markdown, /\{[a-zA-Z]+\}/)
  }
  assert.ok(guides.some((g) => g.markdown.includes('86 to 98')))
})

test('anvil derives exact targets, validates custom rules and keeps work within bounds', async () => {
  for (const [recipe, target] of [
    ['steel_saw_blade', 100],
    ['tfc:anvil/steel_fish_hook', 113],
  ]) {
    const { data } = await run('solve_anvil', { recipe, seed })
    assert.equal(data.target, target)
    assert.equal(data.solved, true)
    assert.equal(data.total_steps, data.steps.length)
    let w = 0
    for (const step of data.steps) {
      w += step.delta
      assert.equal(step.work, w)
      assert.ok(w >= 0 && w <= 149)
    }
    assert.equal(w, target)
    assert.ok(!JSON.stringify(data).includes(seed))
  }
  const { data } = await run('solve_anvil', { start: 5, target: 7, rules: ['punch_last'] })
  assert.deepEqual(data.steps, [{ action: 'punch', delta: 2, work: 7 }])
  await assert.rejects(run('solve_anvil', { recipe: 'steel_saw_blade' }), /target/)
  await assert.rejects(run('solve_anvil', { target: 150, rules: [] }))
  await assert.rejects(run('solve_anvil', { target: 70, rules: ['unknown_last'] }))
})

test('overworld probe agrees with TFG fixture and does not echo the seed', async () => {
  const { data } = await run('probe_world', point)
  assert.equal(data.biome, 'tfg:earth/canyons')
  assert.equal(data.rocks.surface, 'basalt')
  assert.equal(data.climate.temperature_c, 20.74854278564453)
  assert.equal(data.climate.rainfall_mm, 429.1004943847656)
  assert.ok(data.approximate)
  assert.ok(!JSON.stringify(data).includes(seed))
})

test('find_nearby resolves vein products, limits results by distance and combines environmental filters', async () => {
  const { data } = await run('find_nearby', kaolin)
  assert.equal(data.partial, false)
  const first = data.markers[0]
  assert.deepEqual([first.x, first.z, first.bottomY, first.topY], [8079, 7554, 86, 98])
  assert.equal(first.id, 'kaolin_disc@504,471')
  const outside = await run('find_nearby', { ...kaolin, radius: 8 })
  assert.deepEqual(outside.data.markers, [])
  const silver = await run('find_nearby', { ...point, radius: 64, ore: 'silver' })
  assert.ok(silver.data.resolved_veins.includes('deep_galena'))
  const sites = await run('find_nearby', {
    ...point,
    biome: 'canyons',
    rock: 'basalt',
    min_temperature: 20,
    min_rainfall: 400,
    limit: 3,
  })
  assert.equal(sites.data.markers[0].distance, 0)
  assert.ok(sites.data.markers.length <= 3)
  for (const site of sites.data.markers) {
    assert.equal(site.biome, 'tfg:earth/canyons')
    assert.equal(site.rocks.surface, 'basalt')
    assert.ok(site.climate.rainfall_mm >= 400 && site.climate.temperature_c >= 20)
  }
  assert.ok(sites.data.coverage.step > 0)
})

test('map encodes a labelled PNG for every layer and reuses the numbered search results', async () => {
  const search = await run('find_nearby', kaolin)
  const { data: marker } = await run('probe_world', { seed, x: 8079, z: 7554 })
  const { data: corner } = await run('probe_world', {
    seed,
    x: kaolin.x + kaolin.radius,
    z: kaolin.z - kaolin.radius,
  })
  const readings = {
    biome: corner.biome,
    rock: corner.rocks.surface,
    temperature: corner.climate.temperature_c,
    rainfall: corner.climate.rainfall_mm,
    terrain: corner.surfaceY,
  }
  for (const [layer, value] of Object.entries(readings)) {
    const { data, image } = await run('render_map', { ...kaolin, layer })
    assert.equal(image?.mimeType, 'image/png')
    const png = sharp(Buffer.from(image!.data, 'base64'))
    const { width, height, format } = await png.metadata()
    assert.deepEqual([width, height, format], [data.width, data.height, 'png'])
    assert.ok(data.legend.length > 0)
    if (layer === 'biome' || layer === 'rock') {
      assert.equal(
        data.legend.reduce((sum: number, entry: any) => sum + entry.samples, 0),
        384 * 384,
      )
      assert.ok(data.legend.every((entry: any) => entry.id && entry.samples > 0))
    } else {
      assert.ok(data.legend.every((entry: any) => Number.isFinite(entry.value) && entry.unit))
    }
    assert.equal(data.grid.x[8], corner.x)
    assert.equal(data.grid.z[0], corner.z)
    assert.equal(data.grid.values[0][8], value)
    assert.deepEqual(data.markers, search.data.markers)
    assert.equal(data.markers[0].number, 1)
    assert.equal(data.markerReadings.length, data.markers.length)
    const { x, z, biome, surfaceY, rocks, climate } = marker
    assert.deepEqual(data.markerReadings[0], { number: 1, x, z, biome, surfaceY, rocks, climate })
    assert.ok(!JSON.stringify(data).includes(seed))
  }
})

test('unfiltered map supplies numbers and a bounded grid even without any markers', async () => {
  const { data } = await run('render_map', { ...point, layer: 'temperature' })
  assert.deepEqual(data.markers, [])
  assert.deepEqual(data.markerReadings, [])
  assert.equal(data.center.climate.temperature_c, 20.74854278564453)
  assert.equal(data.center.climate.rainfall_mm, 429.1004943847656)
  assert.equal(data.grid.field, 'temperature_c')
  assert.equal(data.grid.x[4], point.x)
  assert.equal(data.grid.z[4], point.z)
  assert.equal(data.grid.values[4][4], data.center.climate.temperature_c)
  assert.equal(data.grid.values.length, 9)
  assert.ok(data.grid.values.every((row: number[]) => row.length === 9 && row.every(Number.isFinite)))
})

test('small planetary maps keep distinct coordinates and mark missing measurements as null', async () => {
  const { data } = await run('render_map', { seed, x: -3, z: -7, radius: 1, dimension: 'moon' })
  assert.deepEqual(data.grid.x, [-4, -3, -2])
  assert.deepEqual(data.grid.z, [-8, -7, -6])
  assert.equal(data.grid.values[1][1], data.center.biome)
  assert.equal(data.center.climate, null)
  assert.equal(data.center.rocks, null)
  assert.equal(data.center.surfaceY, null)
})

test('Beneath tower is centered on the known negative chunk and the planet probe reports missing layers', async () => {
  const { data } = await run('find_nearby', {
    seed,
    dimension: 'nether',
    x: -183,
    z: -442,
    radius: 32,
    structure: 'tower',
  })
  assert.equal(data.markers[0].id, 'tfg:beneath/tower@-12,-28')
  assert.deepEqual([data.markers[0].x, data.markers[0].z], [-184, -440])
  const moon = await run('probe_world', { ...point, dimension: 'moon' })
  assert.equal(moon.data.rocks, null)
  assert.equal(moon.data.surfaceY, null)
  assert.equal(moon.data.climate, null)
})

test('TFC identifies the graded native copper vein by metal and honors specific vein IDs', async () => {
  const args = { profile: 'tfc-1.20', seed: '0', x: 0, z: 0, radius: 32 }
  const { data } = await run('find_nearby', { ...args, ore: 'copper' })
  assert.deepEqual(data.resolved_veins, ['surface_native_copper'])
  const explicit = await run('find_nearby', { ...args, ore: 'normal_native_silver' })
  assert.deepEqual(explicit.data.resolved_veins, ['normal_native_silver'])
})

test('reject invalid combinations, unknown ores and unsafe inputs before an accidental full scan', async () => {
  await assert.rejects(run('probe_world', { ...point, seed: 1 }))
  await assert.rejects(run('probe_world', { ...point, seed: '' }))
  await assert.rejects(
    run('probe_world', { ...point, dimension: 'nether', profile: 'tfc-1.20' }),
    /overworld/,
  )
  await assert.rejects(run('find_nearby', { ...point, ore: 'missing_ore' }), /material/)
  await assert.rejects(
    run('find_nearby', { ...point, structure: '*', profile: 'tfc-1.20' }),
    /Structure searches/,
  )
  await assert.rejects(run('find_nearby', { ...kaolin, dimension: 'glacio' }), /Glacio/)
  await assert.rejects(run('find_nearby', { ...kaolin, radius: 4097 }))
  await assert.rejects(run('find_nearby', point), /Select a deposit/)
  await assert.rejects(run('render_map', { ...point, layer: 'terrain', dimension: 'venus' }), /layer/)
})

test('interrupted scans distinguish a partial search from an empty result', () => {
  const criteria = { ...kaolin, profile: 'tfg', dimension: 'overworld', limit: 1 } as const
  const result = nearby(world(criteria), criteria, 0)
  assert.equal(result.partial, true)
  assert.deepEqual(result.markers, [])
  assert.ok(result.caveats.some((text) => text.includes('limit')))
})

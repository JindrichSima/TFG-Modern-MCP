import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { closeWorkers, outcropTools } from '../src/outcrop'

after(closeWorkers)
const tool = (name: string) => outcropTools.find((tool) => tool.name === name)!.run
const requirements = tool('get_plant_requirements')
const farm = tool('plan_farm')
const bases = tool('find_base_sites')
const seed = '-6696614430994881185'
const site = { average_temperature_c: 15.5, rainfall_mm: 325, z: -7500, y: 64 }

async function png(image?: { mimeType: string; data: string }) {
  assert.ok(image)
  assert.equal(image.mimeType, 'image/png')
  const { format, width, height } = await sharp(Buffer.from(image.data, 'base64')).metadata()
  assert.equal(format, 'png')
  assert.ok(width >= 1000 && height >= 200)
}

test('An annual average alone returns requirements and asks for latitude without guessing a season', async () => {
  const { data, image } = await farm({ average_temperature_c: 15.5, view: 'calendar' })
  assert.equal(data.plants.length, 29)
  assert.deepEqual(data.missing_inputs, ['z', 'rainfall_mm'])
  assert.ok(!data.score && !data.climate && !data.plants[0].managed)
  assert.match(data.notes[0], /monthly_temperatures_c/)
  await png(image)
  const current = await farm({ observed: { current_temperature_c: 5, z: 0, rainfall_mm: 0 }, view: 'none' })
  assert.deepEqual(current.data.missing_inputs, ['average_temperature_c'])
  assert.ok(!current.data.climate && !current.image)
})

test('All PNG views share numeric readings and crop details with JSON-only mode', async () => {
  const a = { ...site, crops: ['garlic', 'rice', 'peppers', 'flax', 'red apple'] }
  const reference = await farm({ ...a, view: 'none' })
  assert.equal(reference.image, undefined)
  assert.equal(reference.data.opportunities.crops.total, 5)
  assert.equal(reference.data.opportunities.fruit.total, 1)
  assert.equal(reference.data.hydration.natural, 39)
  for (const view of ['summary', 'temperature', 'hydration', 'climate', 'calendar', 'comparison']) {
    const { data, image } = await farm({ ...a, view })
    assert.deepEqual(data, reference.data)
    await png(image)
  }
  const catalog = await requirements({ crops: ['garlic'], view: 'hydration' })
  assert.deepEqual(catalog.data.plants[0].temperature_c, reference.data.plants[0].temperature_c)
  await png(catalog.image)
})

test('Beneath and Mars have requirements only, even when supplied with world coordinates', async () => {
  for (const [dimension, count] of [
    ['nether', 9],
    ['mars', 6],
  ]) {
    const { data } = await farm({ dimension, seed, x: 0, z: 0, view: 'none' })
    assert.equal(data.plants.length, count)
    assert.ok(!data.climate && !data.worldgen && !data.score)
    assert.ok(!JSON.stringify(data).includes(seed))
    await assert.rejects(requirements({ profile: 'tfc-1.20', dimension }), /overworld/)
  }
})

test('Seed estimates take lower precedence than observed and explicit measurements, including zero', async () => {
  const point = { seed, x: 8128, z: 7104, crops: ['wheat'], view: 'none' }
  const result = await farm(point)
  assert.equal(result.data.climate.average, 20.74854278564453)
  assert.match(result.data.rules_version, /0\.13\.21/)
  assert.match(JSON.stringify(result.data.worldgen), /0\.13\.8/)
  const { data } = await farm({
    ...point,
    observed: { average_temperature_c: 14, rainfall_mm: 320, z: 8 },
    rainfall_mm: 0,
  })
  assert.equal(data.climate.average, 14)
  assert.equal(data.climate.rainfall, 0)
  assert.equal(data.climate.z, point.z)
  assert.equal(data.input_sources.rainfall_mm, 'manual')
  assert.equal(data.input_sources.average_temperature_c, 'screenshot')
  assert.equal(data.input_sources.y, 'seed')
  assert.ok(!JSON.stringify(data).includes(seed))
  await assert.rejects(farm({ ...point, seed: 1 }))
  await assert.rejects(farm({ seed, x: 0 }), /requires both/)
})

test('A measured year is sufficient for crops while annual readings can be missing for trees', async () => {
  const { data } = await farm({
    crops: ['wheat', 'orange'],
    monthly_temperatures_c: [10, 10, ...Array(10).fill(-20)],
    hydration_pct: 50,
    nutrients_pct: { P: 50 },
    view: 'none',
  })
  assert.deepEqual(data.missing_inputs, ['average_temperature_c', 'rainfall_mm'])
  assert.equal(data.score.fruit, null)
  assert.equal(data.opportunities.fruit.managed.unknown, 1)
  assert.equal(data.opportunities.crops.managed.viable, 1)
  assert.equal(data.plants[0].nutrient_pct_to_add, 17)
  assert.deepEqual(data.plants[0].managed.planting, [1])
  assert.deepEqual(data.plants[0].managed.harvest, [2])
  await assert.rejects(farm({ monthly_temperatures_c: [3] }))
})

test('Irrigation handles water directly under farmland, flooding and unrounded risk limits', async () => {
  const field = { crops: ['wheat'], z: 10000, average_temperature_c: 36.101, rainfall_mm: 100, view: 'none' }
  const { data } = await farm({ ...field, water_distance: 0, water_below: true })
  assert.equal(data.hydration.natural, 72)
  assert.equal(data.plants[0].risk_months.length, 12)
  assert.equal((await farm({ ...field, flooded: true })).data.hydration.natural, 100)
  await assert.rejects(farm({ ...field, water_distance: 0 }), /water_below/)
  await assert.rejects(farm({ ...field, water_below: true }), /water_distance/)
})

test('Observed site comparisons annotate missing readings and distinguish an empty survey', async () => {
  const locations = [
    { name: 'Lake & <peak>', observed: site, rainfall_mm: 250 },
    { name: 'Hill', average_temperature_c: 15, ores: [] },
  ]
  const { data, image } = await bases({ locations, resources: ['iron'] })
  await png(image)
  assert.deepEqual(data.measurements[1].missing_inputs, ['z', 'rainfall_mm'])
  assert.equal(data.measurements[0].input_sources.z, 'screenshot')
  assert.equal(data.sites[0].climate.rainfall_mm, 250)
  assert.equal(data.sites[0].scores.resources, null)
  assert.equal(data.sites[1].scores.resources, 0)
  assert.equal(data.sites[1].scores.farming, null)
  await assert.rejects(bases({ locations, seed }), /either/)
  await assert.rejects(bases({ locations, view: 'map' }), /seed/)
  await assert.rejects(bases({ locations: [locations[0], locations[0]] }), /unique/)
})

test('The site map exposes the same numbered positions and scores as JSON', async () => {
  const { data, image } = await bases({
    seed,
    x: 8073,
    z: 7548,
    radius: 64,
    resource_radius: 64,
    resources: ['anvil_rock'],
    view: 'map',
  })
  assert.ok(data.sites.length)
  assert.equal(data.map.markers.length, data.sites.length)
  for (const site of data.sites) {
    const m = data.map.markers[site.rank - 1]
    assert.equal(m.number, site.rank)
    assert.deepEqual([m.x, m.z], [site.x, site.z])
    assert.ok(m.name.includes(String(site.score)))
  }
  assert.ok(!JSON.stringify(data).includes(seed))
  await png(image)
})

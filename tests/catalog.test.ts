import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogSources, selectPlants } from '../src/farming/catalog'
import { InputError } from '../src/outcrop/world'
import stock from '../Data/outcropmap/src/data/tfc-1.20/climate-ranges.json'

const earth = (...names: string[]) => selectPlants('tfg', 'overworld', names)

test('each version and dimension has separate complete cultivation data', () => {
  for (const [profile, dimension, crops, fruits] of [
    ['tfc-1.20', 'overworld', 23, 20],
    ['tfg', 'overworld', 29, 28],
    ['tfg', 'nether', 5, 4],
    ['tfg', 'mars', 6, 0],
  ] as const) {
    const all = selectPlants(profile, dimension)
    assert.equal(new Set(all.map((p) => p.id)).size, crops + fruits)
    assert.equal(selectPlants(profile, dimension, undefined, 'crops').length, crops)
    if (fruits) assert.equal(selectPlants(profile, dimension, undefined, 'fruit').length, fruits)
    for (const p of all) {
      assert.deepEqual(selectPlants(profile, dimension, [p.name, p.id]), [p])
      assert.ok(p.temperature_c[0] <= p.temperature_c[1])
      const [min, max] = p.hydration_pct
      assert.ok(0 <= min && min <= max && max <= 100)
      assert.equal(p.kind === 'crop', p.nutrient !== null)
      if (p.kind !== 'crop') {
        const months = [...p.growing_months!, ...p.flowering_months!, ...p.fruit_months!]
        assert.ok(p.fruit_months!.length > 0)
        assert.ok(months.every((m) => m >= 1 && m <= 12))
        assert.equal(new Set(months).size, months.length)
      }
    }
  }
  assert.ok(catalogSources('tfg').some((s) => s.includes('0.13.21')))
  assert.ok(catalogSources('tfc-1.20').some((s) => s.includes(stock._meta.git_commit)))
})

test('TFC profile matches all OutCrop climate ranges including tolerance', () => {
  for (const [key, r] of Object.entries(stock.ranges)) {
    const [plant] = selectPlants('tfc-1.20', 'overworld', ['tfc:' + key])
    assert.deepEqual(plant.temperature_c, [r.min_temperature, r.max_temperature], key)
    assert.deepEqual(plant.hydration_pct, [r.min_hydration, r.max_hydration], key)
    assert.equal(plant.temperature_tolerance_c, r.temperature_wiggle_range, key)
    assert.equal(plant.hydration_tolerance_pct, r.hydration_wiggle_range, key)
  }
})

test('crop requirements use cultivation ranges, separately identifying pepper colors', () => {
  const [garlic, lentil, papyrus, maize, canola] = earth(
    'garlic',
    'lentils',
    'Papyrus',
    'corn',
    'tfg:rapeseed',
  )
  assert.deepEqual(garlic.temperature_c, [-20, 18])
  assert.deepEqual(lentil.temperature_c, [-20, 18])
  assert.deepEqual(papyrus.temperature_c, [19, 37])
  assert.deepEqual(maize.hydration_pct, [75, 100])
  assert.equal(canola.id, 'canola')
  assert.deepEqual(canola.hydration_pct, [10, 60])
  assert.equal(canola.temperature_tolerance_c, 1.5)
  assert.equal(canola.hydration_tolerance_pct, 7)
  const peppers = earth('bell peppers', 'tfc:crop/red_bell_pepper', 'Yellow Bell Pepper')
  assert.deepEqual(
    peppers.map((p) => p.id),
    ['red_bell_pepper', 'yellow_bell_pepper'],
  )
  assert.ok(peppers.every((p) => p.temperature_c[0] === 16 && p.temperature_c[1] === 30))
})

test('special watering, supports, lifecycle and modifiers follow release rules', () => {
  assert.deepEqual(
    earth('rice', 'cranberries', 'bananas', 'grapes').map((p) => p.water),
    ['submerged', 'submerged', 'rainfall', 'none', 'none'],
  )
  assert.deepEqual(
    earth('Tomatoes', 'tfc:seeds/green_bean', 'cucumber', 'red grapes').map((p) => p.support),
    ['stick', 'stick', 'stick', 'trellis'],
  )
  const [vine, cherry, coconut, wintergreen] = earth(
    'red grape',
    'Cherry Tree',
    'Coconut Palm',
    'wintergreen',
  )
  assert.deepEqual(vine.flowering_months, [6])
  assert.deepEqual(vine.fruit_months, [7])
  assert.deepEqual(cherry.temperature_c, [-15, 32])
  assert.deepEqual(cherry.growing_months, [1, 2, 3, 12])
  assert.deepEqual(coconut.temperature_c, [15, 45])
  assert.deepEqual(coconut.fruit_months, [5, 6, 7, 10, 11, 12])
  assert.deepEqual(wintergreen.hydration_pct, [10, 80])
  assert.deepEqual(
    earth('flax', 'sunflower', 'barley').map((p) => [p.growth_modifier, p.expiry_modifier]),
    [
      [1.2, 1.2],
      [1.2, 1],
      [1, 1],
    ],
  )
  assert.deepEqual(selectPlants('tfg', 'nether', ['cassava'])[0].hydration_pct, [50, 100])
  assert.equal(selectPlants('tfg', 'mars', ['betterend:shadow_berry'])[0].id, 'nox_berry')
})

test('invalid selectors fail explicitly even alongside valid plants', () => {
  assert.throws(() => earth('rye', 'nonexistent'), InputError)
  assert.throws(() => selectPlants('tfc-1.20', 'nether'), InputError)
  assert.throws(() => selectPlants('tfc-1.20', 'overworld', ['canola']), InputError)
  assert.throws(() => selectPlants('tfg', 'overworld', ['garlic'], 'fruit'), InputError)
  assert.throws(() => selectPlants('tfg', 'mars', undefined, 'fruit'), InputError)
})

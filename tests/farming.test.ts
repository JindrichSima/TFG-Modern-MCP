import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectPlants } from '../src/farming/catalog'
import { evaluateFarm, scoreFarm } from '../src/farming/model'
import type { FarmInput } from '../src/farming/schema'

const defaults: FarmInput = { profile: 'tfg', days_per_month: 8 }
const field: FarmInput = { ...defaults, average_temperature_c: 16, rainfall_mm: 250, z: 10000 }
const plants = (...ids: string[]) => selectPlants('tfg', 'overworld', ids)
const wheat = plants('wheat')
const allMonths = Array.from({ length: 12 }, (_, i) => i + 1)
const plan = (input: Partial<FarmInput>, selection = wheat) => evaluateFarm({ ...field, ...input }, selection)

test('TFG seasonal amplitude changes sign across its equator and TFC uses a different wave', () => {
  const north = plan({ z: -10000 }).climate.months
  const south = plan({ z: 30000 }).climate.months
  assert.deepEqual(north[0], {
    month: 1,
    calendarSeason: 'winter',
    season: 'winter',
    mean: -0.79,
    min: -5.9,
    max: 4.31,
  })
  assert.equal(south[0].mean, north[6].mean)
  assert.equal(south[0].season, 'summer')
  assert.equal(south[0].calendarSeason, 'winter')
  assert.equal(south[11].season, 'summer')
  const equator = plan({}).climate.months
  assert.ok(equator.every((m) => m.season === 'neutral' && m.mean === 16 && m.min === 12.1 && m.max === 19.9))
  const tfc = plan({ profile: 'tfc-1.20', z: 0 }).climate.months
  assert.equal(tfc[0].min, -2.9)
  assert.equal(tfc[6].max, 34.9)
  assert.deepEqual(
    tfc.map((m) => m.month),
    allMonths,
  )
})

test('Crop elevation cools above sea level, attenuates underground and never adjusts local monthly readings twice', () => {
  assert.equal(plan({ y: 73 }).climate.months[0].mean, 14.38)
  assert.equal(plan({ y: 319 }).climate.months[0].mean, -1.82)
  assert.equal(plan({ z: -10000, y: 0 }).climate.months[0].min, 16)
  assert.equal(plan({ z: -10000, y: -64 }).climate.months[0].mean, 15)
  const local = evaluateFarm(
    { ...defaults, y: 250, monthly_temperatures_c: allMonths, hydration_pct: 40 },
    wheat,
  )
  assert.deepEqual(
    local.climate.months.map((m) => m.mean),
    allMonths,
  )
  assert.equal(local.score.farming, 100)
  assert.equal(local.climate.months[0].season, 'unknown')
})

test('Missing readings are distinct from measured zero and never generate a blind season', () => {
  for (const missing of [{ z: undefined }, { average_temperature_c: undefined }]) {
    const result = plan(missing)
    assert.deepEqual(result.climate.months, [])
    assert.deepEqual(result.plants[0].natural.months, Array(12).fill('unknown'))
    assert.equal(result.score.farming, null)
    assert.equal(result.plants[0].nutrient_pct_needed, null)
  }
  assert.equal(plan({ rainfall_mm: undefined }).score.farming, null)
  assert.equal(plan({ rainfall_mm: 0 }).score.natural, 0)
  assert.equal(plan({ rainfall_mm: 0 }).score.managed, 100)
  assert.equal(plan({ rainfall_mm: undefined, hydration_pct: 25 }).score.natural, 100)
  assert.equal(plan({ hydration_pct: 0 }).score.natural, 0)
})

test('Hydration combines truncated rainfall with water cost and recommends feasible distances per crop', () => {
  const water = plan({ rainfall_mm: 249, water_distance: 1, water_below: true }).hydration
  assert.deepEqual(water.by_distance, [100, 89, 69, 49, 29])
  assert.equal(water.natural, 69)
  assert.equal(water.rainfed_soil, 29)
  assert.equal(water.rainfed_fruit, 49)
  assert.equal(plan({ water_distance: 3, water_below: true }).hydration.natural, 30)
  const [barley, maize] = plan({ water_distance: 1 }, plants('barley', 'maize')).plants
  assert.deepEqual(barley.water_distances, [3, 4, 5])
  assert.deepEqual(maize.water_distances, [1, 2])
  assert.equal(barley.natural.status, 'lethal_hydration')
  assert.equal(barley.managed.score, 100)
  assert.equal(maize.natural.score, 100)
  assert.equal(plan({ water_distance: 1, hydration_pct: 24 }).score.natural, 0)
})

test('Growth ranges include both limits, tolerate small deviations and flag lethal weather separately', () => {
  const [plant] = plan({ monthly_temperatures_c: [-10, -9, -5, -4, 0, 10, 35, 36, 40, 41, 20, 20] }).plants
  assert.deepEqual(plant.natural.months, [
    'die',
    'survive',
    'survive',
    'grow',
    'grow',
    'grow',
    'grow',
    'survive',
    'survive',
    'die',
    'grow',
    'grow',
  ])
  assert.deepEqual(plant.risk_months, [1, 2, 9, 10])
  const sunflower = plants('sunflower')
  assert.equal(plan({ hydration_pct: 13 }, sunflower).plants[0].natural.status, 'hydration_stalls_growth')
  assert.equal(plan({ hydration_pct: 12 }, sunflower).plants[0].natural.status, 'lethal_hydration')
})

test('Nutrient thresholds reflect the available warm window and primary nutrient only', () => {
  const monthly_temperatures_c = [10, 10, ...Array(10).fill(-20)]
  const [short] = plan({ monthly_temperatures_c }).plants
  assert.equal(short.natural.score, 0)
  assert.equal(short.nutrient_pct_needed, 67)
  assert.equal(short.managed.score, 5.21)
  assert.deepEqual(short.managed.planting, [1])
  assert.deepEqual(short.managed.harvest, [2])
  assert.deepEqual(short.managed.growth_days, [12, 12])
  assert.equal(plan({ monthly_temperatures_c, nutrients_pct: { N: 100, K: 100, P: 66 } }).score.natural, 0)
  assert.deepEqual(
    plan({ monthly_temperatures_c, nutrients_pct: { P: 67 } }).plants[0].natural.growth_days,
    [16, 16],
  )
  const [flax] = plan({}, plants('flax')).plants
  assert.deepEqual(flax.natural.growth_days, [29, 29])
  assert.deepEqual(flax.managed.growth_days, [15, 15])
})

test('Windows span December and January, and expiry caps a long survival-only pause', () => {
  const wrap = [10, 10, ...Array(9).fill(-20), 10]
  const [crossing] = plan({ monthly_temperatures_c: wrap }).plants
  assert.deepEqual(crossing.natural.planting, [12])
  assert.deepEqual(crossing.natural.harvest, [2])
  const [pause] = plan({ monthly_temperatures_c: [10, -6, 10, 10, ...Array(8).fill(-20)] }).plants
  assert.deepEqual(pause.natural.growth_days, [32, 32])
  const [expired] = plan({
    monthly_temperatures_c: [10, ...Array(6).fill(-6), 10, 10, ...Array(3).fill(-20)],
  }).plants
  assert.equal(expired.natural.score, 0)
  assert.ok(expired.managed.score! > 0)
  const [shortYear] = plan({ days_per_month: 1 }).plants
  assert.deepEqual(shortYear.natural.growth_days, [24, 24])
  assert.deepEqual(shortYear.natural.harvest, allMonths)
})

test('Flooding and support are independent of merely reaching the hydration range', () => {
  const selection = plants('rice', 'tomato', 'cucumber')
  const [rice, tomato, cucumber] = plan({ hydration_pct: 90 }, selection).plants
  assert.equal(rice.natural.status, 'requires_flooding')
  assert.equal(rice.managed.hydration, 100)
  assert.equal(rice.managed.score, 100)
  assert.equal(tomato.natural.status, 'requires_stick')
  assert.equal(cucumber.managed.score, 100)
  assert.equal(plan({ flooded: true }, selection).plants[0].natural.score, 100)
  assert.equal(plan({ support: true, hydration_pct: 90 }, selection).plants[1].natural.score, 100)
})

test('Fruit checks distinguish rainfall, soil, flooding and trellises, without diluting crop scores', () => {
  const selection = plants('wheat', 'orange', 'banana', 'cranberry', 'red_grapes', 'coconut')
  const check = plan({ hydration_pct: 25, monthly_temperatures_c: Array(12).fill(5) }, selection)
  const [, orange, banana, cranberry, grape, palm] = check.plants
  assert.equal(check.score.farming, 100)
  assert.ok(check.score.fruit! < 100)
  assert.equal(orange.natural.hydration, 50)
  assert.deepEqual(orange.natural.harvest, [9])
  assert.deepEqual(banana.natural.harvest, [])
  assert.equal(cranberry.natural.hydration, 0)
  assert.deepEqual(cranberry.managed.harvest, [10])
  assert.equal(grape.natural.status, 'requires_trellis')
  assert.equal(grape.managed.hydration, null)
  assert.deepEqual(grape.managed.harvest, [7])
  assert.deepEqual(palm.natural.harvest, [5, 6, 7, 10, 11, 12])
  const vineyard = plan({ rainfall_mm: undefined }, plants('red_grapes'))
  assert.equal(vineyard.score.farming, 50)
  assert.equal(vineyard.score.fruit, 50)
})

test('Fast site scoring agrees with the full report on both profiles and extreme calendar lengths', () => {
  for (const profile of ['tfc-1.20', 'tfg'] as const) {
    const catalog = selectPlants(profile, 'overworld')
    for (const days_per_month of [1, 8, 96]) {
      const input = { ...field, profile, days_per_month, z: 30000, y: 84, rainfall_mm: 315 }
      const report = evaluateFarm(input, catalog)
      assert.deepEqual(scoreFarm(input, catalog), report.score)
      for (const value of Object.values(report.score)) assert.ok(value !== null && value >= 0 && value <= 100)
      for (const plant of report.plants)
        for (const plot of [plant.natural, plant.managed]) {
          assert.equal(plot.months.length, 12)
          assert.ok(plot.harvest.every((m) => !['dormant', 'die', 'blocked'].includes(plot.months[m - 1])))
        }
    }
  }
})

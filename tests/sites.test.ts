import { test } from 'node:test'
import assert from 'node:assert/strict'
import { farmSchemas } from '../src/farming/schema'
import { selectPlants } from '../src/farming/catalog'
import { scoreFarm } from '../src/farming/model'
import { findBaseSites } from '../src/farming/sites'
import { resourcePlan, survey } from '../src/farming/resources'
import { world } from '../src/outcrop/world'

function search(input: object, deadline = Infinity) {
  const a = farmSchemas.find_base_sites.parse(input)
  const g =
    a.seed === undefined
      ? undefined
      : world({ profile: a.profile, seed: a.seed, x: a.x!, z: a.z!, dimension: 'overworld' })
  return findBaseSites(g, a, selectPlants(a.profile, 'overworld', a.crops), deadline)
}

const field = { average_temperature_c: 11, rainfall_mm: 275, z: 10000 }
const seed = '-6696614430994881185'

test('interrupted resource survey preserves the observed column and leaves unsearched goals unknown', () => {
  const center = { x: 8128, z: 7104 }
  const a = farmSchemas.find_base_sites.parse({ ...center, seed, radius: 0 })
  const g = world({ ...center, profile: a.profile, seed, dimension: 'overworld' })
  const scan = survey(g, center, [center], a, resourcePlan(a), 0)
  const result = scan.evaluate(center, 'basalt')
  assert.equal(scan.partial, true)
  assert.equal(scan.coverage.scanned_tiles, 0)
  assert.equal(result.resources.anvil_rock.status, 'found')
  assert.equal(result.resources.flux_rock.status, 'unknown')
  assert.equal(result.resources.iron.score, null)
  assert.equal(result.resources.bronze.status, 'unknown')
  assert.equal(result.complete, false)
})

test('all bronze routes use the least accessible metal, including mixed veins', () => {
  const [site] = search({
    resource_radius: 100,
    locations: [
      {
        ...field,
        name: 'Valley',
        rock: 'basalt',
        nearby_rocks: [{ rock: 'marble', distance: 30 }],
        ores: [
          { ore: 'malachite', distance: 10 },
          { ore: 'high_tin', distance: 30 },
          { ore: 'sphalerite', distance: 5 },
          { ore: 'bismuth', distance: 40 },
          { ore: 'silver', distance: 8 },
          { ore: 'gold', distance: 4 },
          { ore: 'pyrite', distance: 10 },
        ],
      },
    ],
  }).sites
  assert.equal(site.bronzeRoutes.tin_bronze.score, 73)
  assert.equal(site.bronzeRoutes.bismuth_bronze.score, 64)
  assert.equal(site.bronzeRoutes.black_bronze.score, 91)
  assert.equal(site.resources.bronze.route, 'black_bronze')
  assert.equal(site.resources.iron.score, 91)
  assert.equal(site.resources.flux_rock.score, 73)
  assert.equal(site.resources.anvil_rock.score, 100)
  assert.equal(site.scores.resources, 88.8)
  assert.equal(site.resource_coverage_complete, true)
  assert.equal(site.x, null)
})

test('custom material overrides use profile-specific ore mappings without assuming unreported ores', () => {
  const input = {
    resources: ['copper', 'tin', 'iron', 'silver'],
    locations: [
      {
        name: 'Hill',
        ores: [
          { ore: 'chalcopyrite', distance: 1 },
          { ore: 'cassiterite_sand', distance: 2 },
          { ore: 'pyrite', distance: 3 },
          { ore: 'galena', distance: 4 },
        ],
      },
    ],
  }
  const [tfg] = search(input).sites
  const [tfc] = search({ ...input, profile: 'tfc-1.20' }).sites
  assert.equal(tfg.known_goals, 3)
  assert.equal(tfg.resources.silver.status, 'unknown')
  assert.equal(tfg.scores.farming, null)
  assert.equal(tfg.score, tfg.scores.resources)
  assert.deepEqual(Object.keys(tfg.resources), input.resources)
  assert.equal(tfc.known_goals, 0)
  assert.equal(tfc.score, null)
  const [bronze] = search({
    profile: 'tfc-1.20',
    resources: ['bronze'],
    locations: [
      {
        name: 'Island',
        ores: [
          { ore: 'tfc:ore/poor_native_copper/basalt', distance: 0 },
          { ore: 'rich_bismuthinite', distance: 10 },
          { ore: 'sphalerite', distance: 5 },
        ],
      },
    ],
  }).sites
  assert.equal(bronze.resources.bronze.route, 'bismuth_bronze')
})

test('TFG accepts native metal names from the guide and keeps native copper distinct from malachite', () => {
  const { sites, resources } = search({
    resources: ['black_bronze', 'native copper'],
    locations: [
      {
        name: 'Veins',
        ores: [
          { ore: 'Native Copper', distance: 30 },
          { ore: 'rich_native_silver', distance: 40 },
          { ore: 'tfc:ore/poor_native_gold/basalt', distance: 50 },
        ],
      },
      { name: 'Mine', ores: [{ ore: 'malachite', distance: 5 }] },
    ],
  })
  assert.equal(sites[0].resources.black_bronze.status, 'found')
  assert.equal(sites[0].resources.native_copper.status, 'found')
  assert.equal(sites[1].resources.native_copper.status, 'unknown')
  const veins = resources.find((r) => r.resource === 'native_copper')!.veins
  assert.ok(veins?.includes('surface_native_copper'))
  assert.ok(!veins?.includes('surface_malachite'))
})

test('unknowns, explicit empty surveys and outside observations have separate statuses', () => {
  const result = search({
    resources: ['tin'],
    resource_radius: 50,
    locations: [
      { name: 'Not surveyed' },
      { name: 'Empty', ores: [] },
      { name: 'Outside', ores: [{ ore: 'cassiterite', distance: 51 }] },
      { name: 'Boundary', ores: [{ ore: 'cassiterite', distance: 50 }] },
    ],
  })
  assert.deepEqual(
    result.sites.map((s) => s.resources.tin.status),
    ['found', 'not_found', 'out_of_range', 'unknown'],
  )
  assert.deepEqual(
    result.sites.map((s) => s.score),
    [10, 0, 0, null],
  )
  assert.equal(result.sites[0].resources.tin.evidence?.x, undefined)
  assert.equal(result.sites[0].resources.tin.evidence?.confidence, undefined)
})

test('priority changes ranking without changing the model or input scores', () => {
  const args = {
    resources: ['anvil_rock'],
    crops: ['barley'],
    locations: [
      { name: 'Farm', ...field, nearby_rocks: [] },
      { name: 'Quarry', ...field, rock: 'granite', average_temperature_c: 99 },
    ],
  }
  const farm = search({ ...args, priority: 'farming' }).sites[0]
  const quarry = search({ ...args, priority: 'resources' }).sites[0]
  assert.equal(farm.name, 'Farm')
  assert.equal(quarry.name, 'Quarry')
  assert.equal(farm.score, 75)
  assert.equal(quarry.score, 75)
  const expected = scoreFarm(
    { ...field, profile: 'tfg', days_per_month: 8 },
    selectPlants('tfg', 'overworld', ['barley']),
  )
  assert.equal(farm.scores.farming, expected.farming)
})

test('exact seed site resolves the known kaolin vein once and never returns the seed', () => {
  const result = search({ x: 8073, z: 7548, seed, radius: 0, resource_radius: 64, resources: ['kaolin'] })
  assert.equal(result.partial, false)
  assert.equal(result.sites.length, 1)
  const site = result.sites[0]
  assert.deepEqual([site.x, site.z, site.rank, site.distance], [8073, 7548, 1, 0])
  assert.ok(site.rock)
  assert.equal(site.climate.y, site.surfaceY! + 1)
  const d = site.resources.kaolin.evidence!
  assert.deepEqual([d.x, d.z, d.bottomY, d.topY], [8079, 7554, 86, 98])
  assert.ok(!JSON.stringify(result).includes(seed))
})

test('seed sampling bounds, limit and separation hold, including for interrupted searches', () => {
  const args = { seed, x: 8128, z: 7104, radius: 64, resource_radius: 32, resources: ['basalt'], limit: 3 }
  const interrupted = search(args, 0)
  assert.ok(interrupted.partial)
  assert.equal(interrupted.sites.length, 0)
  const result = search(args)
  assert.ok('grid_points' in result.coverage)
  assert.ok(result.coverage.grid_points <= 613)
  assert.equal(result.coverage.total_tiles, 0)
  assert.equal(result.sites.length, 3)
  for (const [i, s] of result.sites.entries()) {
    assert.ok(s.distance! <= 64)
    assert.equal(s.rank, i + 1)
    for (const p of result.sites.slice(0, i)) {
      assert.ok(Math.hypot(s.x! - p.x!, s.z! - p.z!) >= result.coverage.separation)
      assert.ok(p.score! >= s.score!)
    }
  }
  assert.throws(() => search({ ...args, resources: ['nonexistent_ore'] }), /Unsupported/)
  assert.throws(() => search({ ...args, x: 29_999_980 }), /world border/)
})

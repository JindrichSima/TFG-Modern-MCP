import { environment, InputError, metadata, world } from '../outcrop/world'
import { renderLayer } from '../outcrop/map'
import { catalogSources, selectPlants, type Plant } from './catalog'
import { evaluateFarm } from './model'
import { findBaseSites } from './sites'
import { farmChart, siteChart } from './charts'
import type { CatalogArgs, FarmArgs, FarmInput, ManualLocation, SiteArgs } from './schema'

function rules(profile: FarmInput['profile']) {
  return {
    profile,
    rules_version: profile === 'tfg' ? 'TFG 0.13.21 / Core 0.9.38' : 'TFC 1.20.x',
    minecraft: '1.20.1',
    sources: catalogSources(profile),
  }
}

function prediction(g: ReturnType<typeof world>) {
  const { version, caveats } = metadata(g)
  return {
    source: 'OutCrop',
    version,
    approximate: true,
    caveats:
      g.profile.id === 'tfg'
        ? [
            ...caveats,
            'The map models TFG 0.13.8. Plant rules use TFG 0.13.21. Prefer measurements from the game.',
          ]
        : caveats,
  }
}

export async function plantRequirements(a: CatalogArgs) {
  const plants = selectPlants(a.profile, a.dimension, a.crops, a.group)
  const data = {
    ...rules(a.profile),
    dimension: a.dimension,
    plants,
    notes: [
      'Cultivated ranges are inclusive. Tolerances extend survival limits, not growth limits. Months run from January (1) to December (12).',
    ],
  }
  return { data, image: await farmChart(a.view, data.rules_version, a.dimension, plants) }
}

function fieldChecks(a: ManualLocation | FarmArgs) {
  if (a.water_distance === 0 && !a.water_below)
    throw new InputError('A water distance of zero requires water_below.')
  if (a.water_below && a.water_distance === undefined)
    throw new InputError('Provide water_distance for water below the field.')
}

function provenance(manual: object, observed?: object, predicted?: object) {
  const fields: Record<string, string> = {}
  for (const [object, source] of [
    [predicted, 'seed'],
    [observed, 'screenshot'],
    [manual, 'manual'],
  ] as const) {
    for (const [key, value] of Object.entries(object ?? {})) {
      if (value !== undefined && value !== null) fields[key] = source
    }
  }
  return fields
}

function missing(input: Partial<FarmInput>, plants: Plant[]) {
  const fields: string[] = []
  const annual = plants.some((p) => p.kind === 'tree' || p.kind === 'palm')
  if ((!input.monthly_temperatures_c || annual) && input.average_temperature_c === undefined)
    fields.push('average_temperature_c')
  if (!input.monthly_temperatures_c && input.z === undefined) fields.push('z')
  const needsRain = plants.some(
    (p) => p.water === 'rainfall' || (p.water === 'soil' && input.hydration_pct === undefined),
  )
  if (input.rainfall_mm === undefined && needsRain) fields.push('rainfall_mm')
  return fields
}

function requirementsView(view: FarmArgs['view']) {
  return view === 'none' || view === 'hydration' || view === 'temperature' ? view : 'summary'
}

export async function farmPlan(a: FarmArgs) {
  const {
    profile,
    dimension,
    crops,
    view,
    seed,
    observed,
    days_per_month,
    group = dimension === 'overworld' && !crops ? 'crops' : 'all',
    ...manual
  } = a
  if (dimension !== 'overworld') {
    const result = await plantRequirements({
      profile,
      dimension,
      group,
      crops,
      view: requirementsView(view),
    })
    result.data.notes.push(
      'Only requirements are available in this dimension. No overworld climate or calendar was applied.',
    )
    return result
  }
  fieldChecks(a)
  const plants = selectPlants(profile, dimension, crops, group)
  const { x, z } = { ...observed, ...manual }
  let estimates, worldgen
  if (seed !== undefined) {
    if (x === undefined || z === undefined) throw new InputError('A world seed requires both x and z.')
    const g = world({ profile, seed, x, z, dimension })
    const point = environment(g, x, z)
    estimates = {
      average_temperature_c: point.climate?.temperature_c,
      rainfall_mm: point.climate?.rainfall_mm,
      y: point.surfaceY === null ? undefined : point.surfaceY + 1,
    }
    worldgen = { ...prediction(g), biome: point.biome, surfaceY: point.surfaceY }
  }
  const inputs = { ...estimates, ...observed, ...manual, days_per_month }
  const missing_inputs = missing(inputs, plants)
  const details = {
    ...rules(profile),
    dimension,
    worldgen,
    inputs,
    input_sources: {
      ...provenance(manual, observed, estimates),
      days_per_month: 'calendar setting',
      ...(inputs.y === undefined ? { y: 'sea level default' } : {}),
    },
    missing_inputs,
  }
  if (
    !inputs.monthly_temperatures_c &&
    (inputs.average_temperature_c === undefined || inputs.z === undefined)
  ) {
    return {
      data: {
        ...details,
        plants,
        notes: [
          'Ask for the missing readings or provide twelve local monthly_temperatures_c. Current temperature cannot determine a season.',
        ],
      },
      image: await farmChart(
        requirementsView(view),
        details.rules_version,
        dimension,
        plants,
        undefined,
        inputs.average_temperature_c,
      ),
    }
  }
  const result = evaluateFarm({ ...inputs, profile }, plants)
  const byId = new Map(plants.map((p) => [p.id, p]))
  return {
    data: { ...details, ...result, plants: result.plants.map((p) => ({ ...byId.get(p.id), ...p })) },
    image: await farmChart(view, details.rules_version, dimension, plants, result),
  }
}

export async function baseSites(a: SiteArgs, deadline: number) {
  const { profile, seed, x, z, locations, view } = a
  const plants = selectPlants(profile, 'overworld', a.crops)
  let generator
  if (locations) {
    if (seed !== undefined || x !== undefined || z !== undefined)
      throw new InputError('Use either named locations or a seed and center.')
    if (view === 'map')
      throw new InputError('A map requires a seed and center. Use summary for observed locations.')
    if (new Set(locations.map((p) => p.name)).size !== locations.length)
      throw new InputError('Each observed location needs a unique name.')
  } else {
    if (seed === undefined || x === undefined || z === undefined)
      throw new InputError('Provide a seed with x and z, or supply locations to compare.')
    generator = world({ profile, seed, x, z, dimension: 'overworld' })
  }
  const measurements = locations?.map((location) => {
    fieldChecks(location)
    const { observed, ...manual } = location
    const values = { ...observed, ...manual }
    return { values, input_sources: provenance(manual, observed), missing_inputs: missing(values, plants) }
  })
  const results = findBaseSites(
    generator,
    { ...a, locations: measurements?.map((m) => m.values) },
    plants,
    deadline - (view === 'map' ? 3500 : 500),
  )
  const data = { ...rules(profile), worldgen: generator && prediction(generator), measurements, ...results }
  if (generator && view === 'map' && seed !== undefined && x !== undefined && z !== undefined) {
    const pins = results.sites.map((s) => ({
      x: s.x!,
      z: s.z!,
      number: s.rank,
      name: 'Site ' + s.rank + '  ·  ' + (s.score === null ? 'incomplete' : s.score + ' pts'),
    }))
    const radius = Math.max(a.radius, 1)
    const layer = await renderLayer(
      generator,
      { profile, seed, x, z, dimension: 'overworld', layer: 'biome', radius, limit: a.limit },
      pins,
      results.partial,
      'Base sites',
    )
    return {
      data: { ...data, map: { ...layer.data, center: { x, z }, radius, markers: pins } },
      image: layer.image,
    }
  }
  return {
    data,
    image:
      view === 'none'
        ? undefined
        : await siteChart(data.rules_version, results.sites, results.partial, a.priority),
  }
}

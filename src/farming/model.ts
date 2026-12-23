import type { Plant } from './catalog'
import type { FarmInput } from './schema'
import { farmClimate, farmWater, round } from './climate'
import {
  cropCalendar,
  cropMonths,
  minimumNutrient,
  sowingDays,
  waterState,
  type CropCalendar,
  type MonthState,
  type Windows,
} from './growth'

export type FarmScore = {
  natural: number | null
  managed: number | null
  farming: number | null
  fruit: number | null
}
export type FarmScenario = Windows & {
  score: number | null
  hydration: number | null
  status: string
  months: MonthState[]
  nutrient_pct?: number
}
export type PlantResult = Pick<Plant, 'id' | 'name' | 'kind'> & {
  natural: FarmScenario
  managed: FarmScenario
  nutrient_pct_needed?: number | null
  nutrient_pct_to_add?: number | null
  water_distances?: number[]
  risk_months?: number[]
}
type Climate = ReturnType<typeof farmClimate>
type Water = ReturnType<typeof farmWater>
export type FarmResult = {
  score: FarmScore
  opportunities: ReturnType<typeof opportunities>
  climate: Climate['climate']
  hydration: Water
  plants: PlantResult[]
  assumptions: string[]
}

function opportunities(plants: PlantResult[]) {
  function counts(rows: PlantResult[]) {
    const count = (field: 'natural' | 'managed') => ({
      viable: rows.filter((p) => p[field].harvest.length).length,
      unknown: rows.filter((p) => p[field].score === null).length,
    })
    return { total: rows.length, natural: count('natural'), managed: count('managed') }
  }
  return {
    crops: counts(plants.filter((p) => p.kind === 'crop')),
    fruit: counts(plants.filter((p) => p.kind !== 'crop')),
  }
}

function irrigation(p: Plant, input: FarmInput, field: Water) {
  if (p.water === 'rainfall') return { natural: field.rainfed_fruit, managed: field.rainfed_fruit }
  if (p.water === 'none') return { natural: null, managed: null }
  if (p.water === 'submerged')
    return {
      natural: input.flooded ? 100 : p.kind === 'crop' ? field.natural : 0,
      managed: 100,
    }
  // Prefer known good soil over changing the irrigation. Otherwise select
  // a reachable value closest to the centre of this particular plant's range.
  const [low, high] = p.hydration_pct
  const centre = (low + high) / 2
  let best = field.natural
  if (best === null || best < low || best > high) {
    for (const v of field.by_distance)
      if (v !== null && (best === null || Math.abs(v - centre) < Math.abs(best - centre))) best = v
  }
  return { natural: input.flooded ? 100 : field.natural, managed: best }
}

function obstacle(p: Plant, input: FarmInput) {
  if (p.water === 'submerged' && !input.flooded) return 'requires_flooding'
  if (p.water !== 'submerged' && input.flooded) return 'requires_drainage'
  if (p.support && !input.support) return 'requires_' + p.support
  return undefined
}

function scenario(hydration: number | null): FarmScenario {
  return { hydration, score: null, status: 'unknown', months: [], planting: [], harvest: [] }
}

function crop(
  p: Plant,
  calendar: CropCalendar | null,
  result: FarmScenario,
  nutrient: number,
  block: string | undefined,
  details: boolean,
) {
  const water = waterState(p, result.hydration)
  if (details) {
    result.nutrient_pct = nutrient
    result.months = calendar ? cropMonths(calendar, water, !!block) : Array(12).fill('unknown')
  }
  if (!calendar || (water === 'unknown' && !block)) return
  result.score = 0
  if (block) result.status = block
  else if (water !== 'grow') result.status = water === 'die' ? 'lethal_hydration' : 'hydration_stalls_growth'
  else {
    const days = sowingDays(p, calendar, nutrient, details ? result : undefined)
    result.score = round((100 * days) / calendar.size)
    result.status = days ? 'viable' : 'no_window'
  }
}

function perennial(
  p: Plant,
  profile: Climate,
  result: FarmScenario,
  block: string | undefined,
  details: boolean,
) {
  const { climate, daily } = profile
  const annual = p.kind === 'tree' || p.kind === 'palm'
  const water = waterState(p, result.hydration)
  if (
    !daily ||
    (annual && climate.average === null) ||
    (water === 'unknown' && !block) ||
    !p.fruit_months?.length
  ) {
    if (details) result.months = Array(12).fill('unknown')
    return
  }
  const [min, max] = p.temperature_c
  const days = climate.days_per_month
  let fruitful = 0,
    possible = 0
  // FruitTreeLeavesBlock and palm clusters use the unadjusted annual
  // temperature. Bushes, bananas and grapes use seasonal temperature.
  // Active months are opportunities for established plants. No attempt is
  // made to infer the age, pollination or dormancy history of a live plant.
  for (let m = 1; m <= 12; m++) {
    const fruit = p.fruit_months.includes(m)
    const flowering = p.flowering_months?.includes(m)
    const active = fruit || flowering || p.growing_months?.includes(m)
    if (!active) {
      if (details) result.months.push('dormant')
      continue
    }
    let suitable = 0
    if (!block && water === 'grow') {
      if (annual) suitable = climate.average! >= min && climate.average! <= max ? days : 0
      else
        for (let i = (m - 1) * days; i < m * days; i++) {
          if (daily[i] >= min && daily[i] <= max) suitable++
        }
    }
    if (fruit) {
      possible += days
      fruitful += suitable
      if (details && suitable) result.harvest.push(m)
    }
    if (details) {
      result.months.push(
        block
          ? 'blocked'
          : !suitable
            ? 'dormant'
            : suitable < days
              ? 'mixed'
              : fruit
                ? 'fruit'
                : flowering
                  ? 'flower'
                  : 'grow',
      )
    }
  }
  result.score = round((100 * fruitful) / possible)
  result.status = block ?? (fruitful ? 'fruit_possible' : 'no_fruit_window')
}

function mean(values: (number | null)[]) {
  let total = 0
  for (const v of values) {
    if (v === null) return null
    total += v
  }
  return values.length ? round(total / values.length) : null
}

function calculate(input: FarmInput, plants: Plant[], details: boolean) {
  const profile = farmClimate(input)
  const hydration = farmWater(input)
  const output: PlantResult[] = []
  const crops: FarmScenario[][] = [[], []]
  const fruit: FarmScenario[][] = [[], []]
  for (const p of plants) {
    const water = irrigation(p, input, hydration)
    const natural = scenario(water.natural)
    const managed = scenario(water.managed)
    const block = obstacle(p, input)
    const result: PlantResult = { id: p.id, name: p.name, kind: p.kind, natural, managed }
    if (p.kind === 'crop') {
      const calendar = profile.daily ? cropCalendar(p, profile.daily, !!input.monthly_temperatures_c) : null
      const nutrient = p.nutrient ? (input.nutrients_pct?.[p.nutrient] ?? 0) : 0
      crop(p, calendar, natural, nutrient, block, details)
      crop(p, calendar, managed, p.nutrient ? 100 : 0, undefined, details)
      if (details) {
        result.nutrient_pct_needed =
          calendar && waterState(p, water.managed) === 'grow' ? minimumNutrient(p, calendar) : null
        // Fertilizer can accelerate expiry. Verify a supplied higher percentage
        // still works before recommending no change.
        let target = result.nutrient_pct_needed
        if (calendar && target !== null && nutrient > target)
          target = sowingDays(p, calendar, nutrient, undefined, true)
            ? nutrient
            : minimumNutrient(p, calendar, Math.ceil(nutrient))
        result.nutrient_pct_to_add = target === null ? null : round(target - nutrient)
        const [min, max] = p.temperature_c
        result.risk_months = profile.bounds.flatMap((m, i) =>
          m.min < min - p.temperature_tolerance_c || m.max > max + p.temperature_tolerance_c ? [i + 1] : [],
        )
      }
      crops[0].push(natural)
      crops[1].push(managed)
    } else {
      perennial(p, profile, natural, block, details)
      perennial(p, profile, managed, undefined, details)
      fruit[0].push(natural)
      fruit[1].push(managed)
    }
    if (details) {
      if (p.water === 'soil' && input.rainfall_mm !== undefined)
        result.water_distances = hydration.by_distance.flatMap((v, i) =>
          waterState(p, v) === 'grow' ? [i + 1] : [],
        )
      output.push(result)
    }
  }
  const primary = crops[0].length ? crops : fruit
  const natural = mean(primary[0].map((s) => s.score))
  const managed = mean(primary[1].map((s) => s.score))
  const score: FarmScore = {
    natural,
    managed,
    farming: mean([natural, managed]),
    fruit: mean(fruit.flat().map((s) => s.score)),
  }
  return { score, climate: profile.climate, hydration, plants: output }
}

export function scoreFarm(input: FarmInput, plants: Plant[]): FarmScore {
  return calculate(input, plants, false).score
}

export function evaluateFarm(input: FarmInput, plants: Plant[]): FarmResult {
  const result = calculate(input, plants, true)
  const assumptions = [
    'Months are January (1) through December (12). Planting and harvest list months with at least one viable date. Growth days are the shortest and longest estimates across those starts.',
    'Crop scores are the percentage of days allowing sowing and maturity. Each crop has equal weight and farming averages natural and managed scores. Fruit is separate unless only fruit is selected.',
    'Natural uses the supplied field. Missing inputs default to rain alone, zero primary nutrient, no support and no flooding. Assume adequate light (12 or more), usable soil and space.',
    'Managed assumes separate plots with suitable supports, flooding or drainage and a full initial nutrient supply. The managed field value uses adjacent water when rainfall is known. Each plant uses its own best available hydration.',
    'Water distances use same-level hydrating water. Diagonals count once, water one block below costs two extra, and 5 means no effective water. Measured soil hydration takes precedence.',
    'Estimates use one-day steps at expected temperatures and growth rates. Unused growth advances expiry. Blocked crops cannot mature. Weather may stall growth even outside lethal risk months. Scores are not harvest probabilities.',
    'Temperature bounds include up to ±3.9 °C of daily variation. Risk months may exceed survival limits. Local seasons follow latitude and calendar seasons follow the in-game month.',
    'Nutrient needed is the minimum whole percent of the primary nutrient for at least one viable start with managed water and support. Nutrient to add is the increase in percentage points from the supplied level. Null means unknown or infeasible.',
  ]
  if (!input.monthly_temperatures_c && input.y === undefined)
    assumptions.push('Elevation defaults to sea level at crop Y 63.')
  if (input.monthly_temperatures_c)
    assumptions.push(
      'Local monthly readings are constant within each month. No further elevation or latitude adjustment is applied.',
    )
  if (!result.climate.months.length)
    assumptions.push(
      'Seasonal estimates require annual average temperature and Z, or twelve local monthly temperatures.',
    )
  if (input.rainfall_mm === undefined)
    assumptions.push(
      'Without annual rainfall, irrigation distances and rainfall-dependent hydration are unknown. Managed plots retain any measured soil hydration.',
    )
  if (plants.some((p) => p.kind !== 'crop'))
    assumptions.push(
      'Fruit scores count suitable days during fruiting months of established plants. Trees and palms use annual average temperature. Palms, trees and bananas use rainfall divided by five for hydration. Palm months refer to cluster production. Pollination and first harvest dates are unknown.',
    )
  const hydration = input.flooded ? { ...result.hydration, natural: 100 } : result.hydration
  return { ...result, hydration, opportunities: opportunities(result.plants), assumptions }
}

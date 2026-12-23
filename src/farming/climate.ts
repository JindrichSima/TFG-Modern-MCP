import type { FarmInput } from './schema'

export const round = (value: number) => Math.round(value * 100) / 100

// Month.java and OverworldClimateModel.java, TFC 3.2.25 / TFG Core 0.9.38.
// These are the factors at the *beginning* of a month. The model interpolates
// to the next month, including December to January.
const modifiers = [-1, -0.866, -0.5, 0, 0.5, 0.866, 1, 0.866, 0.5, 0, -0.5, -0.866]
const seasons = ['winter', 'spring', 'summer', 'fall']

export function climateModel(input: FarmInput) {
  if (input.monthly_temperatures_c) return 'Local monthly readings'
  if (input.average_temperature_c === undefined || input.z === undefined) return null
  return input.profile === 'tfg'
    ? 'Default new TFG world (1.21 climate backport)'
    : 'Default TFC 1.20.x world'
}

function amplitude(profile: FarmInput['profile'], z: number) {
  // Default temperature_scale is 20,000. The TFG 1.21 backport changes
  // calculateMonthlyTemperature. Its separate hemisphere flip only applies
  // to getAverageMonthlyTemperature, not the crop's getTemperature check.
  const backport = profile === 'tfg'
  const f = Math.fround
  const p = f(f(backport ? z - 10000 : z) * f(1 / (backport ? 80000 : 40000)))
  const triangle = Math.abs(f(4 * p + 1) - 4 * Math.floor(f(p + 0.75))) - 1
  return backport ? -18 * triangle : 15 - 3 * triangle
}

function temperatureProfile(input: FarmInput, y: number) {
  const local = input.monthly_temperatures_c
  const average = input.average_temperature_c
  // Daily random variation is bounded by 3 °C. The hourly cycle adds
  // another ±0.9 °C. A daily forecast here uses their expectation of zero.
  const weather = 3.9 * Math.max(0, Math.min(1, (3 * y) / 63 - 2))
  if (local) return { weather, start: local, end: local }
  if (average === undefined || input.z === undefined) return null

  const base =
    y < 0
      ? 15 + ((y + 64) / 64) * (average - 15)
      : average - Math.max(0, Math.min(17.822, (y - 63) * 0.16225))
  const swing = amplitude(input.profile, input.z) * Math.max(0, Math.min(1, y / 63))
  const start = modifiers.map((m) => base + m * swing)
  return { weather, start, end: [...start.slice(1), start[0]] }
}

export function farmClimate(input: FarmInput) {
  const y = input.y ?? 63
  const profile = temperatureProfile(input, y)
  const days = input.days_per_month
  const latitude = input.z === undefined ? null : amplitude(input.profile, input.z)
  const shift = latitude !== null && latitude < 0 ? 6 : 0
  const bounds = profile
    ? profile.start.map((start, i) => {
        const end = profile.end[i]
        return {
          min: Math.min(start, end) - profile.weather,
          max: Math.max(start, end) + profile.weather,
          mean: (start + end) / 2,
        }
      })
    : []
  const months = bounds.map(({ min, mean, max }, i) => {
    return {
      month: i + 1,
      calendarSeason: seasons[Math.floor(((i + 1) % 12) / 3)],
      season:
        latitude === null
          ? 'unknown'
          : latitude === 0
            ? 'neutral'
            : seasons[Math.floor(((i + 1 + shift) % 12) / 3)],
      min: round(min),
      mean: round(mean),
      max: round(max),
    }
  })
  const daily = profile ? new Float64Array(12 * days + 1) : null
  if (daily && profile) {
    for (let i = 0; i < daily.length - 1; i++) {
      const m = Math.floor(i / days)
      daily[i] = profile.start[m] + (profile.end[m] - profile.start[m]) * ((i % days) / days)
    }
    daily[daily.length - 1] = daily[0]
  }
  const climate = {
    model: climateModel(input),
    average: input.average_temperature_c ?? null,
    rainfall: input.rainfall_mm ?? null,
    y,
    z: input.z ?? null,
    temperature_unit: '°C',
    rainfall_unit: 'mm',
    days_per_month: days,
    months,
  }
  return { climate, daily, bounds }
}

// FarmlandBlock.getHydration. Distance counts diagonals once and adds a
// penalty of two for a source one block below the level of the farmland.
export function farmWater(input: FarmInput) {
  const rain = input.rainfall_mm
  const baseline =
    rain === undefined ? null : Math.trunc(Math.fround(Math.fround(60 * Math.fround(rain)) / 500))
  const byDistance = [1, 2, 3, 4, 5].map((d) =>
    baseline === null ? null : Math.min(100, baseline + 20 * (5 - d)),
  )
  const cost = Math.min(5, (input.water_distance ?? 5) + (input.water_below ? 2 : 0))
  const natural = input.hydration_pct ?? byDistance[cost - 1]
  return {
    natural,
    managed: byDistance[0] ?? natural,
    rainfed_soil: baseline,
    rainfed_fruit: rain === undefined ? null : Math.trunc(rain / 5),
    by_distance: byDistance,
  }
}

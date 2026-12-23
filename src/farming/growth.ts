import type { Plant } from './catalog'

export type WaterState = 'grow' | 'survive' | 'die' | 'unknown'
export type MonthState = WaterState | 'dormant' | 'flower' | 'fruit' | 'blocked' | 'mixed'

export function waterState(p: Plant, value: number | null): WaterState {
  if (p.water === 'none') return 'grow'
  if (value === null) return 'unknown'
  const [low, high] = p.hydration_pct
  const gap = Math.max(low - value, value - high)
  return gap <= 0 ? 'grow' : gap <= p.hydration_tolerance_pct ? 'survive' : 'die'
}

const GROW = 0,
  SURVIVE = 1,
  DIE = 2
const states = ['grow', 'survive', 'die'] as const

// TFC CropHelpers checks temperature at both ends of each growth step.
// Use deterministic one-day steps. A monthly reading stays constant for
// that month, with the following month taking effect at the next step.
export function cropCalendar(p: Plant, daily: Float64Array, monthly: boolean) {
  const size = daily.length - 1
  const state = new Uint8Array(size)
  const run = new Uint16Array(size)
  const [min, max] = p.temperature_c
  const tolerance = p.temperature_tolerance_c
  for (let i = size - 1; i >= 0; i--) {
    const start = daily[i]
    const end = monthly ? start : daily[i + 1]
    const gap = Math.max(min - Math.min(start, end), Math.max(start, end) - max)
    state[i] = gap <= 0 ? GROW : gap <= tolerance ? SURVIVE : DIE
    // Jump over one continuous stretch of suitable or stalled days at once.
    run[i] = state[i] === state[i + 1] ? run[i + 1] + 1 : 1
  }
  return { state, run, size }
}
export type CropCalendar = ReturnType<typeof cropCalendar>

export function cropMonths(calendar: CropCalendar, water: WaterState, blocked: boolean): MonthState[] {
  const { size, state } = calendar
  const days = size / 12
  const months: MonthState[] = []
  for (let m = 0; m < 12; m++) {
    const start = m * days
    let best = DIE,
      worst = GROW
    for (let i = start; i < start + days; i++) {
      best = Math.min(best, state[i])
      worst = Math.max(worst, state[i])
    }
    const floor = water === 'die' ? DIE : water === 'survive' ? SURVIVE : GROW
    const code = (v: number) =>
      blocked && v === GROW && floor === GROW ? 'blocked' : states[Math.max(v, floor)]
    months.push(water === 'unknown' ? 'unknown' : code(best) === code(worst) ? code(best) : 'mixed')
  }
  return months
}

export type Windows = { planting: number[]; harvest: number[]; growth_days?: [number, number] }

// Expected progress after t days consumes a single initial supply of the
// primary nutrient, even on days when growth stalls. Progress that cannot
// go into growth goes into expiry. Inverting the two linear segments gives
// the maturity date within a growing run without simulating each tick.
export function sowingDays(
  p: Plant,
  calendar: CropCalendar,
  nutrientPct: number,
  detail?: Windows,
  firstOnly = false,
) {
  const { state, run, size } = calendar
  const base = 1 / (24 * p.growth_modifier)
  const enriched = base + 1 / 24
  const supply = nutrientPct / 100
  const nutrientEnd = supply * 12
  const expiryLimit = (2 * p.expiry_modifier) / p.growth_modifier
  // Even with a short custom calendar a crop can span several years.
  // By this bound it must have reached maturity or exhausted expiry.
  const horizon = Math.ceil((1 + expiryLimit) / base) + 1
  let viable = 0,
    first = Infinity,
    last = 0,
    planted = 0,
    harvested = 0
  for (let start = 0; start < size; start++) {
    if (state[start] !== GROW) continue
    let elapsed = 0,
      progress = 0,
      expiry = 0
    while (elapsed < horizon) {
      const offset = (start + elapsed) % size
      if (state[offset] === DIE) break
      elapsed += run[offset]
      const next = base * elapsed + Math.min(elapsed / 12, supply) * 0.5
      if (state[offset] === SURVIVE) {
        expiry += next - progress
        if (expiry >= expiryLimit - 1e-10) break
      } else if (next - expiry >= 1 - 1e-10) {
        const target = 1 + expiry
        const time = target <= enriched * nutrientEnd ? target / enriched : (target - 0.5 * supply) / base
        const duration = Math.ceil(time - 1e-10)
        // The unused fraction of this last step also counts toward expiry.
        if (base * duration + Math.min(duration / 12, supply) * 0.5 - 1 >= expiryLimit - 1e-10) break
        if (firstOnly) return 1
        viable++
        if (detail) {
          first = Math.min(first, duration)
          last = Math.max(last, duration)
          planted |= 1 << Math.floor(start / (size / 12))
          // Use the last growing day, not the next day's potentially lethal climate.
          harvested |= 1 << Math.floor(((start + duration - 1) % size) / (size / 12))
        }
        break
      }
      progress = next
    }
  }
  if (detail && viable) {
    detail.growth_days = [first, last]
    for (let m = 0; m < 12; m++) {
      if (planted & (1 << m)) detail.planting.push(m + 1)
      if (harvested & (1 << m)) detail.harvest.push(m + 1)
    }
  }
  return viable
}

// A larger supply can also accelerate expiry during a climate pause.
// Check whole percentages in order instead of assuming monotonicity.
export function minimumNutrient(p: Plant, calendar: CropCalendar, start = 0) {
  if (!calendar.state.includes(GROW)) return null
  for (let pct = start; pct <= 100; pct++) {
    if (sowingDays(p, calendar, pct, undefined, true)) return pct
  }
  return null
}

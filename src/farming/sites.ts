import type { WorldGenerator } from '../../Data/outcropmap/src/worldgen/api/types'
import { environment, InputError } from '../outcrop/world'
import type { Plant } from './catalog'
import { scoreFarm } from './model'
import { climateModel } from './climate'
import { observedResources, resourcePlan, survey } from './resources'
import type { FarmInput, SiteArgs } from './schema'

type Position = { x: number; z: number }
type Assessment = ReturnType<typeof observedResources>
type Farm = ReturnType<typeof scoreFarm>
type Candidate = {
  x: number | null
  z: number | null
  name: string
  distance: number | null
  biome: string | null
  surfaceY: number | null
  rock: string | null
  climate: {
    model: string | null
    average_temperature_c: number | null
    rainfall_mm: number | null
    y: number | null
    monthly_temperatures_c?: number[]
  }
  farm: Farm
}

const distance = (p: Position, q: Position) => Math.hypot(p.x - q.x, p.z - q.z)
const round = (v: number) => Math.round(v * 10) / 10
function evaluate(candidate: Candidate, resources: Assessment, farmWeight: number) {
  const { farm, ...position } = candidate
  const scores = { ...farm, resources: resources.score }
  const score =
    scores.farming === null
      ? scores.resources
      : scores.resources === null
        ? scores.farming
        : round(scores.farming * farmWeight + scores.resources * (1 - farmWeight))
  const reasons: string[] = []
  if (scores.farming === null) reasons.push('Insufficient climate or crop data to score farming.')
  if (scores.resources === null) reasons.push('No resource goal can be scored from available observations.')
  else if (resources.knownGoals < Object.keys(resources.resources).length)
    reasons.push('The resource score excludes goals with unknown availability.')
  if (resources.resources.bronze?.route)
    reasons.push('The best available route is ' + resources.resources.bronze.route.replaceAll('_', ' ') + '.')
  if (scores.natural !== null && scores.managed !== null && scores.managed > scores.natural)
    reasons.push('Managed conditions improve the farming score.')
  for (const [id, resource] of Object.entries(resources.resources)) {
    if (resource.status === 'not_found')
      reasons.push('No matching ' + id.replaceAll('_', ' ') + ' found within the survey radius.')
    if (resource.status === 'out_of_range')
      reasons.push('Reported ' + id.replaceAll('_', ' ') + ' is outside the resource radius.')
  }
  return {
    ...position,
    score,
    scores,
    resources: resources.resources,
    bronzeRoutes: resources.bronzeRoutes,
    metals: resources.inputs,
    resource_coverage_complete: resources.complete,
    known_goals: resources.knownGoals,
    reasons,
  }
}
type Site = ReturnType<typeof evaluate>

function location(input: FarmInput, plants: Plant[]) {
  return {
    farm: scoreFarm(input, plants),
    climate: {
      model: climateModel(input),
      average_temperature_c: input.average_temperature_c ?? null,
      rainfall_mm: input.rainfall_mm ?? null,
      y: input.y ?? null,
      monthly_temperatures_c: input.monthly_temperatures_c,
    },
  }
}

// At most 613 points (integer lattice inside a radius-14 circle). Compare
// nearby points first so an interrupted search still includes the center.
function candidates(center: Position, radius: number, step: number) {
  const points: Position[] = []
  const edge = Math.floor(radius / step) * step
  for (let dx = -edge; dx <= edge; dx += step)
    for (let dz = -edge; dz <= edge; dz += step) {
      if (dx * dx + dz * dz <= radius * radius) points.push({ x: center.x + dx, z: center.z + dz })
    }
  return points.sort((p, q) => distance(p, center) - distance(q, center))
}

function seeded(
  g: WorldGenerator,
  a: SiteArgs,
  plants: Plant[],
  plan: ReturnType<typeof resourcePlan>,
  weight: number,
  deadline: number,
) {
  if (g.dimension !== 'overworld') throw new InputError('Base site searches require the overworld.')
  if (a.x === undefined || a.z === undefined) throw new InputError('Provide x and z for a seed search.')
  const center = { x: a.x, z: a.z }
  if (Math.max(Math.abs(center.x), Math.abs(center.z)) + a.radius + a.resource_radius > 29_999_984)
    throw new InputError('The site search and resource radius must fit within the world border.')
  const step = Math.max(1, Math.ceil(a.radius / 14))
  const points = candidates(center, a.radius, step)
  const eligible: (Candidate & Position)[] = []
  let scanned = 0,
    water = 0
  for (const p of points) {
    if (performance.now() >= deadline) break
    const e = environment(g, p.x, p.z)
    scanned++
    // Coarse terrain.land can misclassify islands and coastal blocks. Use
    // the actual column and aquatic biome instead. Always assess radius zero.
    const wet =
      (e.surfaceY !== null && e.surfaceY < 63) ||
      /(?:[:/](?:deep_ocean(?:_trench)?|ocean(?:_reef)?|river)|[:/_]lake)$/.test(e.biome ?? '')
    if (wet) {
      water++
      if (a.radius > 0) continue
    }
    const input = {
      profile: a.profile,
      days_per_month: a.days_per_month,
      z: p.z,
      y: e.surfaceY === null ? undefined : e.surfaceY + 1,
      average_temperature_c: e.climate?.temperature_c,
      rainfall_mm: e.climate?.rainfall_mm,
    }
    const name = e.biome?.replace(/^.*[:/]/, '').replaceAll('_', ' ') ?? 'site'
    eligible.push({
      ...p,
      name,
      distance: round(distance(center, p)),
      biome: e.biome,
      surfaceY: e.surfaceY,
      rock: e.rocks?.surface ?? e.rocks?.top ?? null,
      ...location(input, plants),
    })
  }
  const area = eligible.length ? survey(g, center, eligible, a, plan, deadline) : null
  const partial = scanned < points.length || !!area?.partial
  const sites: Site[] = []
  for (const p of eligible) {
    const resources = area!.evaluate({ x: p.x, z: p.z }, p.rock)
    sites.push(evaluate(p, resources, weight))
  }
  // With incomplete coverage, a site missing evidence must not outrank a
  // fully surveyed area merely because unknown goals left its denominator.
  const complete = sites.filter((s) => s.resource_coverage_complete)
  const pool = partial && complete.length ? complete : sites
  const separation = Math.max(step, Math.round(a.radius / 4))
  return {
    pool,
    center,
    partial,
    coverage: {
      sampled_points: scanned,
      grid_points: points.length,
      step,
      separation,
      water_points: water,
      sites_scored: sites.length,
      sites_ranked: pool.length,
      ...area?.coverage,
    },
  }
}

export function findBaseSites(g: WorldGenerator | undefined, a: SiteArgs, plants: Plant[], deadline: number) {
  const plan = resourcePlan(a)
  const weight = { balanced: 0.5, farming: 0.75, resources: 0.25 }[a.priority]
  const caveats = [
    'Accessibility is a planning score. It does not measure ore quantity, travel time or mining difficulty.',
    'Unknown goals are excluded. If only one of farming or resources can be scored, its score stands alone.',
  ]
  let ranked: Site[],
    partial = false,
    center: Position | undefined,
    separation = 0
  let coverage: ReturnType<typeof seeded>['coverage'] | { locations: number }
  if (a.locations) {
    caveats.push(
      'Distances are supplied observations. Unreported resources are unknown. An explicit empty list reports no finds.',
    )
    ranked = a.locations.map((p) => {
      for (const ore of p.ores ?? [])
        if (ore.bottomY !== undefined && ore.topY !== undefined && ore.bottomY > ore.topY)
          throw new InputError('A deposit bottomY cannot exceed its topY.')
      return evaluate(
        {
          name: p.name,
          x: p.x ?? null,
          z: p.z ?? null,
          distance: null,
          surfaceY: null,
          rock: p.rock ?? null,
          biome: null,
          ...location({ ...p, profile: a.profile, days_per_month: a.days_per_month }, plants),
        },
        observedResources(p, a, plan),
        weight,
      )
    })
    coverage = { locations: a.locations.length }
  } else {
    if (!g) throw new InputError('A seed or observed locations are required.')
    const result = seeded(g, a, plants, plan, weight, deadline)
    ranked = result.pool
    coverage = result.coverage
    partial = result.partial
    center = result.center
    separation = coverage.separation
    caveats.push(
      'Surface rock and sites are sampled. Thin bands can be missed. Nearby rock does not guarantee loose stones or an exposed anvil block.',
      'Deposits are predicted vein centers and possible yields. Confidence is empirical when available. Verify the ore and its grade in game.',
    )
    if (a.radius === 0 && coverage.water_points)
      caveats.push('The exact location may be submerged. Check the terrain before farming.')
    if (partial)
      caveats.push(
        'The time limit interrupted sampling. Rankings may change. Fully surveyed sites are used when available.',
      )
    if (!ranked.length && !partial) caveats.push('No dry site was sampled. Try a different center or radius.')
  }
  ranked.sort(
    (p, q) =>
      (q.score ?? -1) - (p.score ?? -1) ||
      q.known_goals - p.known_goals ||
      (p.distance ?? 0) - (q.distance ?? 0),
  )
  const sites: (Site & { rank: number })[] = []
  for (const candidate of ranked) {
    if (
      separation > 0 &&
      sites.some((s) => Math.hypot(s.x! - candidate.x!, s.z! - candidate.z!) < separation)
    )
      continue
    sites.push({ ...candidate, rank: sites.length + 1 })
    if (sites.length === a.limit) break
  }
  return {
    sites,
    center,
    radius: center ? a.radius : undefined,
    resource_radius: a.resource_radius,
    partial,
    coverage,
    caveats,
    priority: a.priority,
    days_per_month: a.days_per_month,
    plants: plants.map((p) => p.id),
    goals: plan.requested,
    resources: plan.summary,
    bronze_recipes: Object.fromEntries(plan.options),
    resource_sources: plan.references,
    scoring: {
      weights: { farming: weight, resources: 1 - weight },
      farming:
        'Average of natural and managed scores, weighting each crop equally by its percentage of sowing days that reach maturity. Fruit is separate unless only fruit is selected.',
      natural:
        'Use reported conditions. Defaults are rain alone, zero primary nutrient, no support, no flooding and crop Y 63 when elevation is unknown.',
      managed:
        'Assume separate plots with suitable water, supports or flooding as needed and full initial primary nutrients.',
      accessibility:
        '100 minus 90 times distance / resource radius. Known depth below the surface reduces that score by up to 20% at 60 blocks. Out-of-range observations score zero.',
      resources:
        'Mean of known goals. Each bronze route uses its least accessible required metal. The bronze goal takes the best route.',
    },
  }
}
